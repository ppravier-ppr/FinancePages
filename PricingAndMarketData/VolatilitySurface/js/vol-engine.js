/**
 * Bayer AG Equity Volatility Surface Engine (Pedagogical Quant Core)
 *
 * Implements the 5-stage production pipeline used by equity derivatives software:
 *   1. Underlying & Forward Curve Construction (Carry vs. Put-Call Parity Implied)
 *   2. Option Chain Filtering & Wing Selection (Liquidity, Tick Dust, OTM vs ITM)
 *   3. Implied Volatility Inversion (Safeguarded Newton-Raphson on Black-76)
 *   4. Smile Calibration (SVI Parametric, Kernel Smoothing, or Raw Piecewise)
 *   5. Tenor Variance Interpolation & No-Arbitrage Diagnostics (Calendar & Butterfly)
 */
(function (global) {
  'use strict';

  const SQRT_2PI = Math.sqrt(2 * Math.PI);

  /** Standard Normal PDF */
  function normPDF(x) {
    return Math.exp(-0.5 * x * x) / SQRT_2PI;
  }

  /** Standard Normal CDF (Abramowitz & Stegun 7.1.26 rational approximation, |err| < 1.5e-7) */
  function normCDF(x) {
    if (x < -8) return 0;
    if (x > 8) return 1;
    const sign = x < 0 ? -1 : 1;
    const z = Math.abs(x) / Math.SQRT2;
    const t = 1 / (1 + 0.3275911 * z);
    const erf =
      1 -
      (((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t +
        0.254829592) *
        t) *
        Math.exp(-z * z);
    return 0.5 * (1 + sign * erf);
  }

  /** Black-76 European Option Price given Forward F, Strike K, Time T, Discount Factor df, Vol sigma */
  function black76Price(F, K, T, df, sigma, isCall) {
    if (T <= 0 || sigma <= 0) {
      const intrinsic = isCall ? Math.max(0, F - K) : Math.max(0, K - F);
      return df * intrinsic;
    }
    const sqrtT = Math.sqrt(T);
    const volSqrtT = sigma * sqrtT;
    const d1 = (Math.log(F / K) + 0.5 * sigma * sigma * T) / volSqrtT;
    const d2 = d1 - volSqrtT;
    if (isCall) {
      return df * (F * normCDF(d1) - K * normCDF(d2));
    }
    return df * (K * normCDF(-d2) - F * normCDF(-d1));
  }

  /** Black-76 Vega (EUR option price sensitivity per 1.00 = 100% vol; divide by 100 for 1 vol pt) */
  function black76Vega(F, K, T, df, sigma) {
    if (T <= 0 || sigma <= 0) return 0;
    const sqrtT = Math.sqrt(T);
    const d1 = (Math.log(F / K) + 0.5 * sigma * sigma * T) / (sigma * sqrtT);
    return df * F * sqrtT * normPDF(d1);
  }

  /** Black-76 Forward Delta */
  function black76Delta(F, K, T, sigma, isCall) {
    if (T <= 0 || sigma <= 0) return isCall ? (F > K ? 1 : 0) : F < K ? -1 : 0;
    const d1 = (Math.log(F / K) + 0.5 * sigma * sigma * T) / (sigma * Math.sqrt(T));
    return isCall ? normCDF(d1) : normCDF(d1) - 1;
  }

  /**
   * Safeguarded Newton-Raphson + Bisection Implied Volatility Solver
   * Returns { iv, status } where iv is null if quote violates no-arbitrage bounds.
   */
  function solveImpliedVol(marketPrice, F, K, T, df, isCall) {
    if (!Number.isFinite(marketPrice) || marketPrice <= 0 || T <= 0 || F <= 0 || K <= 0) {
      return { iv: null, reason: 'NoValidQuote' };
    }
    const intrinsic = df * (isCall ? Math.max(0, F - K) : Math.max(0, K - F));
    const upperBound = df * (isCall ? F : K);

    if (marketPrice <= intrinsic + 1e-5) {
      return { iv: null, reason: 'BelowIntrinsic' };
    }
    if (marketPrice >= upperBound - 1e-4) {
      return { iv: null, reason: 'AboveUpperBound' };
    }

    let lo = 0.01;
    let hi = 3.5;
    const pLo = black76Price(F, K, T, df, lo, isCall);
    if (marketPrice <= pLo) return { iv: lo, reason: 'OK' };
    const pHi = black76Price(F, K, T, df, hi, isCall);
    if (marketPrice >= pHi) return { iv: hi, reason: 'OK' };

    // Brenner-Subrahmanyam style initial guess clamped to [lo, hi]
    let sigma = Math.min(2.0, Math.max(0.1, Math.sqrt((2 * Math.PI) / T) * (marketPrice / (df * F))));

    for (let iter = 0; iter < 40; iter++) {
      const price = black76Price(F, K, T, df, sigma, isCall);
      const diff = price - marketPrice;
      if (Math.abs(diff) < 1e-7) {
        return { iv: sigma, reason: 'OK' };
      }
      if (diff > 0) {
        hi = sigma;
      } else {
        lo = sigma;
      }
      const vega = black76Vega(F, K, T, df, sigma);
      if (vega > 1e-6) {
        const next = sigma - diff / vega;
        sigma = next > lo && next < hi ? next : 0.5 * (lo + hi);
      } else {
        sigma = 0.5 * (lo + hi);
      }
      if (hi - lo < 1e-7) break;
    }
    return { iv: 0.5 * (lo + hi), reason: 'OK' };
  }

  /**
   * Compute present value of discrete annual Bayer May dividends occurring before expiry T.
   * Bayer AGM / ex-dividend traditionally falls in early May (~0.44y from Dec 1, then +1.0y each year).
   */
  function pvDiscreteDividends(T, r, discreteDivEur) {
    if (!discreteDivEur || discreteDivEur <= 0) return 0;
    const exDivTimes = [0.438, 1.438, 2.438]; // Early May 2027, May 2028, May 2029
    let pv = 0;
    for (let i = 0; i < exDivTimes.length; i++) {
      if (exDivTimes[i] < T) {
        pv += discreteDivEur * Math.exp(-r * exDivTimes[i]);
      }
    }
    return pv;
  }

  /**
   * Estimate Put-Call Parity Implied Forward from near-ATM settlement/market quotes:
   *   C(K) - P(K) = df * (F - K)  =>  F = K + (C(K) - P(K)) / df
   */
  function estimateImpliedForward(quotes, spot, T, r, priceSource) {
    const df = Math.exp(-r * T);
    const candidates = [];
    for (let i = 0; i < quotes.length; i++) {
      const q = quotes[i];
      const cPx =
        priceSource === 'last_mixed' && q.callLast > 0 ? q.callLast : q.callSettle;
      const pPx =
        priceSource === 'last_mixed' && q.putLast > 0 ? q.putLast : q.putSettle;
      if (cPx > 0.05 && pPx > 0.05) {
        const dist = Math.abs(q.strike - spot);
        candidates.push({
          dist,
          F: q.strike + (cPx - pPx) / df,
          oi: q.callOI + q.putOI + 1,
        });
      }
    }
    if (!candidates.length) return spot * Math.exp(r * T);
    candidates.sort((a, b) => a.dist - b.dist);
    const top = candidates.slice(0, 3);
    let wSum = 0;
    let fSum = 0;
    for (let i = 0; i < top.length; i++) {
      const w = 1 / (0.5 + top[i].dist);
      wSum += w;
      fSum += w * top[i].F;
    }
    return Math.max(1, fSum / wSum);
  }

  /** Evaluate Gatheral Raw SVI Total Variance w(k) */
  function evalSVI(params, k) {
    const { a, b, rho, m, s } = params;
    const dk = k - m;
    const w = a + b * (rho * dk + Math.sqrt(dk * dk + s * s));
    return Math.max(1e-6, w);
  }

  /**
   * Calibrate Raw SVI parameters { a, b, rho, m, s } on a single maturity slice
   * using weighted coordinate/pattern search + damped Gauss-Newton refinement.
   * Deterministic, fast (< 1ms per slice), and enforces Gatheral no-butterfly bounds.
   */
  function calibrateSliceSVI(points, T, tweaks) {
    if (!points.length) {
      return { a: 0.12 * T, b: 0.05 * T, rho: -0.35, m: 0, s: 0.15 };
    }

    // Compute weighted ATM variance anchor
    let atmW = 0;
    let bestAtmDist = Infinity;
    for (let i = 0; i < points.length; i++) {
      const d = Math.abs(points[i].k);
      if (d < bestAtmDist) {
        bestAtmDist = d;
        atmW = points[i].iv * points[i].iv * T;
      }
    }

    // Estimate empirical left/right slopes around ATM
    let leftW = atmW;
    let leftK = -0.2;
    let rightW = atmW;
    let rightK = 0.2;
    for (let i = 0; i < points.length; i++) {
      if (points[i].k < -0.12 && points[i].k > -0.45) {
        leftW = points[i].iv * points[i].iv * T;
        leftK = points[i].k;
      }
      if (points[i].k > 0.12 && points[i].k < 0.4) {
        rightW = points[i].iv * points[i].iv * T;
        rightK = points[i].k;
      }
    }
    const slopeLeft = Math.max(0, (leftW - atmW) / Math.abs(leftK)); // positive if downside skew
    const slopeRight = (rightW - atmW) / Math.abs(rightK);

    let bInit = Math.max(0.005, Math.min(0.85, 0.5 * (slopeLeft + Math.max(-0.8 * slopeLeft, slopeRight)) + 0.02 * Math.sqrt(T)));
    let rhoInit = bInit > 1e-4 ? Math.max(-0.92, Math.min(0.85, (slopeRight - slopeLeft) / (2 * bInit))) : -0.45;
    let sInit = Math.max(0.05, Math.min(0.45, 0.16 * Math.sqrt(Math.max(0.15, T))));
    let mInit = 0.0;
    let aInit = Math.max(1e-5, atmW - bInit * sInit);

    function clampParams(p) {
      const bMax = Math.min(1.2, 4 / (1 + Math.abs(p.rho))); // Roger Lee / Gatheral wing bound
      const b = Math.max(0.001, Math.min(bMax, p.b));
      const rho = Math.max(-0.95, Math.min(0.95, p.rho));
      const s = Math.max(0.025, Math.min(0.8, p.s));
      const m = Math.max(-0.45, Math.min(0.45, p.m));
      const minA = -b * s * Math.sqrt(1 - rho * rho) + 1e-4 * T;
      const a = Math.max(minA, Math.min(2.5 * T, p.a));
      return { a, b, rho, m, s };
    }

    function objective(p) {
      let err = 0;
      let wTotal = 0;
      for (let i = 0; i < points.length; i++) {
        const pt = points[i];
        const targetVol = pt.iv;
        const modelW = evalSVI(p, pt.k);
        const modelVol = Math.sqrt(modelW / T);
        const diff = modelVol - targetVol;
        err += pt.weight * diff * diff;
        wTotal += pt.weight;
      }
      // Mild Tikhonov regularization for sparse long-dated slices
      const reg = 1e-4 * (p.m * p.m + 0.2 * (p.s - 0.15) * (p.s - 0.15));
      return (wTotal > 0 ? err / wTotal : err) + reg;
    }

    let best = clampParams({ a: aInit, b: bInit, rho: rhoInit, m: mInit, s: sInit });
    let bestLoss = objective(best);

    // Coordinate pattern refinement (fast & derivative-free robust global lock-in)
    const steps = { a: 0.02 * T, b: 0.04, rho: 0.12, m: 0.04, s: 0.04 };
    const keys = ['a', 'b', 'rho', 'm', 's'];

    for (let round = 0; round < 28; round++) {
      let improved = false;
      for (let ki = 0; ki < keys.length; ki++) {
        const key = keys[ki];
        const delta = steps[key];
        for (let dir = -1; dir <= 1; dir += 2) {
          const cand = clampParams(Object.assign({}, best, { [key]: best[key] + dir * delta }));
          const loss = objective(cand);
          if (loss < bestLoss - 1e-9) {
            best = cand;
            bestLoss = loss;
            improved = true;
          }
        }
      }
      if (!improved) {
        for (let ki = 0; ki < keys.length; ki++) {
          steps[keys[ki]] *= 0.58;
        }
      }
    }

    // Apply optional pedagogical SVI Sandbox Tweaks
    if (tweaks) {
      const volShift = tweaks.atmVolShift || 0; // e.g., +0.02 => +2 vol pts
      const skewTilt = tweaks.skewTilt || 0; // delta on rho
      const wingMult = tweaks.wingScale != null ? tweaks.wingScale : 1.0;
      const curvMult = tweaks.curvatureScale != null ? tweaks.curvatureScale : 1.0;

      const baseAtmVol = Math.sqrt(evalSVI(best, 0) / T);
      const targetAtmVol = Math.max(0.04, baseAtmVol + volShift);
      const newB = best.b * wingMult;
      const newRho = Math.max(-0.96, Math.min(0.96, best.rho + skewTilt));
      const newS = Math.max(0.015, best.s / Math.max(0.25, curvMult));
      // Re-anchor `a` so ATM vol tracks baseAtmVol + volShift cleanly
      const unshiftedAtmW =
        newB * (newRho * -best.m + Math.sqrt(best.m * best.m + newS * newS));
      const newA = targetAtmVol * targetAtmVol * T - unshiftedAtmW;
      best = clampParams({ a: newA, b: newB, rho: newRho, m: best.m, s: newS });
    }

    return best;
  }

  /**
   * Evaluate slice implied volatility sigma(k) for a given calibration method:
   *   - 'svi': Gatheral SVI parametric curve
   *   - 'kernel': Weighted local-linear Gaussian kernel smoothing in log-moneyness
   *   - 'raw': Piecewise linear through market quotes
   */
  function createSliceEvaluator(slice, config, fallbackSlice) {
    const pts = slice.selectedPoints.slice().sort((a, b) => a.k - b.k);
    const T = slice.T;

    if (pts.length < 3 && fallbackSlice && fallbackSlice.evalVolAtK) {
      // If aggressive filtering leaves < 3 quotes on a slice, anchor level to any remaining quote
      // while preserving neighbor smile shape (standard production fallback logic)
      let levelShift = 0;
      if (pts.length > 0) {
        let sumDiff = 0;
        for (let i = 0; i < pts.length; i++) {
          sumDiff += pts[i].iv - fallbackSlice.evalVolAtK(pts[i].k);
        }
        levelShift = sumDiff / pts.length;
      }
      return {
        sviParams: fallbackSlice.sviParams,
        usedFallback: true,
        evalVolAtK: function (k) {
          return Math.max(0.05, fallbackSlice.evalVolAtK(k) + levelShift);
        },
      };
    }

    if (!pts.length) {
      return {
        sviParams: null,
        usedFallback: true,
        evalVolAtK: () => 0.35,
      };
    }

    if (config.fitMethod === 'svi') {
      const sviParams = calibrateSliceSVI(pts, T, config.sviTweaks);
      return {
        sviParams,
        evalVolAtK: function (k) {
          return Math.sqrt(evalSVI(sviParams, k) / T);
        },
      };
    }

    if (config.fitMethod === 'kernel') {
      const h = Math.max(0.025, config.smoothingBandwidth || 0.12);
      const volShift = (config.sviTweaks && config.sviTweaks.atmVolShift) || 0;
      return {
        sviParams: null,
        evalVolAtK: function (k) {
          // Local linear kernel regression (Nadaraya-Watson with linear slope correction)
          let sw = 0;
          let swx = 0;
          let swy = 0;
          let swxx = 0;
          let swxy = 0;
          for (let i = 0; i < pts.length; i++) {
            const dx = pts[i].k - k;
            const kern = Math.exp(-0.5 * (dx / h) * (dx / h)) + 1e-6;
            const w = pts[i].weight * kern;
            const y = pts[i].iv;
            sw += w;
            swx += w * dx;
            swy += w * y;
            swxx += w * dx * dx;
            swxy += w * dx * y;
          }
          const denom = sw * swxx - swx * swx;
          let est;
          if (Math.abs(denom) > 1e-10 && k >= pts[0].k - 0.05 && k <= pts[pts.length - 1].k + 0.05) {
            est = (swxx * swy - swx * swxy) / denom;
          } else {
            est = swy / Math.max(1e-12, sw);
          }
          return Math.max(0.05, Math.min(1.8, est + volShift));
        },
      };
    }

    // 'raw': Piecewise linear interpolation in log-moneyness
    const volShift = (config.sviTweaks && config.sviTweaks.atmVolShift) || 0;
    return {
      sviParams: null,
      evalVolAtK: function (k) {
        if (pts.length === 1) return Math.max(0.05, pts[0].iv + volShift);
        if (k <= pts[0].k) return Math.max(0.05, pts[0].iv + volShift);
        if (k >= pts[pts.length - 1].k) return Math.max(0.05, pts[pts.length - 1].iv + volShift);
        for (let i = 0; i < pts.length - 1; i++) {
          if (k >= pts[i].k && k <= pts[i + 1].k) {
            const span = pts[i + 1].k - pts[i].k;
            const alpha = span > 1e-9 ? (k - pts[i].k) / span : 0;
            const iv = pts[i].iv * (1 - alpha) + pts[i + 1].iv * alpha;
            return Math.max(0.05, iv + volShift);
          }
        }
        return Math.max(0.05, pts[0].iv + volShift);
      },
    };
  }

  /**
   * Full End-to-End Volatility Surface Pipeline Execution
   */
  function buildVolatilitySurface(marketData, userConfig) {
    const config = Object.assign(
      {
        spot: marketData.underlying.spot,
        riskFreeRate: 0.0265, // 2.65% EUR OIS/EURIBOR
        dividendYield: 0.002, // 0.20% continuous dividend / repo adjustment
        discreteDiv: 0.11, // EUR 0.11 Bayer annual May dividend
        forwardMode: 'carry', // 'carry' | 'implied'
        wingRule: 'otm', // 'otm' | 'calls' | 'puts' | 'blend'
        priceSource: 'settle', // 'settle' | 'last_mixed'
        minPrice: 0.08, // EUR minimum option price filter
        minOI: 0, // Minimum Open Interest filter (0 = accept all Eurex market-maker settled series)
        moneynessMin: 0.62,
        moneynessMax: 1.48,
        weightScheme: 'vega', // 'vega' | 'oi' | 'equal'
        fitMethod: 'svi', // 'svi' | 'kernel' | 'raw'
        smoothingBandwidth: 0.11,
        timeInterp: 'total_variance', // 'total_variance' | 'linear_vol'
        sviTweaks: {
          atmVolShift: 0,
          skewTilt: 0,
          wingScale: 1.0,
          curvatureScale: 1.0,
        },
      },
      userConfig || {}
    );

    const S = config.spot;
    const r = config.riskFreeRate;
    const q = config.dividendYield;

    const slices = [];
    let totalRawSeries = 0;
    let totalSelectedQuotes = 0;
    let totalRejectedIntrinsic = 0;
    let totalRejectedPrice = 0;
    let totalRejectedOI = 0;
    let totalRejectedMoneyness = 0;

    // Stages 1, 2, 3, 4 per expiration slice
    for (let ei = 0; ei < marketData.expirations.length; ei++) {
      const exp = marketData.expirations[ei];
      const T = exp.T;
      const df = Math.exp(-r * T);

      const pvDiv = pvDiscreteDividends(T, r, config.discreteDiv);
      const modelForward = Math.max(1.0, (S - pvDiv) * Math.exp((r - q) * T));
      const impliedForward = estimateImpliedForward(
        exp.quotes,
        marketData.underlying.spot,
        T,
        r,
        config.priceSource
      );
      const F = config.forwardMode === 'implied' ? impliedForward : modelForward;

      const processedQuotes = [];
      const selectedPoints = [];

      for (let qi = 0; qi < exp.quotes.length; qi++) {
        const raw = exp.quotes[qi];
        totalRawSeries += 2; // Call + Put

        const K = raw.strike;
        const spotMoneyness = K / S;
        const logMoneyness = Math.log(K / F);

        const callPrice =
          config.priceSource === 'last_mixed' && raw.callLast > 0
            ? raw.callLast
            : raw.callSettle;
        const putPrice =
          config.priceSource === 'last_mixed' && raw.putLast > 0
            ? raw.putLast
            : raw.putSettle;
        const callUsedLast = config.priceSource === 'last_mixed' && raw.callLast > 0;
        const putUsedLast = config.priceSource === 'last_mixed' && raw.putLast > 0;

        const callRes = solveImpliedVol(callPrice, F, K, T, df, true);
        const putRes = solveImpliedVol(putPrice, F, K, T, df, false);

        // Decide which option side(s) the wing selection rule requests
        let chosenSide = 'Put';
        let chosenPrice = putPrice;
        let chosenOI = raw.putOI;
        let chosenIV = putRes.iv;
        let solveReason = putRes.reason;

        if (config.wingRule === 'calls') {
          chosenSide = 'Call';
          chosenPrice = callPrice;
          chosenOI = raw.callOI;
          chosenIV = callRes.iv;
          solveReason = callRes.reason;
        } else if (config.wingRule === 'puts') {
          chosenSide = 'Put';
          chosenPrice = putPrice;
          chosenOI = raw.putOI;
          chosenIV = putRes.iv;
          solveReason = putRes.reason;
        } else if (config.wingRule === 'blend') {
          if (callRes.iv && putRes.iv) {
            // Smooth logistic blend across ATM or average
            const wCall = 1 / (1 + Math.exp(-logMoneyness / 0.05));
            chosenSide = 'Blend';
            chosenPrice = wCall * callPrice + (1 - wCall) * putPrice;
            chosenOI = raw.callOI + raw.putOI;
            chosenIV = wCall * callRes.iv + (1 - wCall) * putRes.iv;
            solveReason = 'OK';
          } else if (callRes.iv) {
            chosenSide = 'Call';
            chosenPrice = callPrice;
            chosenOI = raw.callOI;
            chosenIV = callRes.iv;
            solveReason = callRes.reason;
          } else {
            chosenSide = 'Put';
            chosenPrice = putPrice;
            chosenOI = raw.putOI;
            chosenIV = putRes.iv;
            solveReason = putRes.reason;
          }
        } else {
          // Standard 'otm': Puts below Forward, Calls at/above Forward (tight smooth band within 1% of F)
          if (Math.abs(logMoneyness) < 0.015 && callRes.iv && putRes.iv) {
            chosenSide = 'ATM Avg';
            chosenPrice = 0.5 * (callPrice + putPrice);
            chosenOI = raw.callOI + raw.putOI;
            chosenIV = 0.5 * (callRes.iv + putRes.iv);
            solveReason = 'OK';
          } else if (K < F) {
            chosenSide = 'OTM Put';
            chosenPrice = putPrice;
            chosenOI = raw.putOI;
            chosenIV = putRes.iv;
            solveReason = putRes.reason;
          } else {
            chosenSide = 'OTM Call';
            chosenPrice = callPrice;
            chosenOI = raw.callOI;
            chosenIV = callRes.iv;
            solveReason = callRes.reason;
          }
        }

        // Apply production filtering checks in strict diagnostic order
        let accepted = true;
        let filterStatus = 'SELECTED';

        if (callRes.reason === 'BelowIntrinsic') totalRejectedIntrinsic++;
        if (putRes.reason === 'BelowIntrinsic') totalRejectedIntrinsic++;

        if (spotMoneyness < config.moneynessMin || spotMoneyness > config.moneynessMax) {
          accepted = false;
          filterStatus = 'OUTSIDE_MONEYNESS';
          totalRejectedMoneyness++;
        } else if (chosenPrice < config.minPrice) {
          accepted = false;
          filterStatus = 'BELOW_MIN_PRICE';
          totalRejectedPrice++;
        } else if (chosenOI < config.minOI) {
          accepted = false;
          filterStatus = 'LOW_OPEN_INTEREST';
          totalRejectedOI++;
        } else if (chosenIV === null || !Number.isFinite(chosenIV)) {
          accepted = false;
          filterStatus = solveReason === 'BelowIntrinsic' ? 'BELOW_INTRINSIC' : 'SOLVER_REJECTED';
        }

        const vega =
          chosenIV !== null ? black76Vega(F, K, T, df, chosenIV) / 100 : 0; // EUR per 1 vol pt
        const isCallFlag = chosenSide.indexOf('Call') >= 0;
        const delta =
          chosenIV !== null ? black76Delta(F, K, T, chosenIV, isCallFlag) : 0;

        let weight = 1.0;
        if (config.weightScheme === 'vega') {
          weight = Math.max(0.002, vega);
        } else if (config.weightScheme === 'oi') {
          weight = Math.log1p(Math.max(1, chosenOI));
        }

        const rowRecord = {
          strike: K,
          spotMoneyness,
          k: logMoneyness,
          callPrice,
          putPrice,
          callUsedLast,
          putUsedLast,
          callOI: raw.callOI,
          putOI: raw.putOI,
          callVol: raw.callVol,
          putVol: raw.putVol,
          callIV: callRes.iv,
          putIV: putRes.iv,
          chosenSide,
          chosenPrice,
          chosenOI,
          iv: chosenIV,
          vega,
          delta,
          weight,
          accepted,
          filterStatus,
        };
        processedQuotes.push(rowRecord);

        if (accepted && chosenIV !== null) {
          totalSelectedQuotes++;
          selectedPoints.push(rowRecord);
        }
      }

      const sliceObj = {
        index: ei,
        expiry: exp.expiry,
        label: exp.label,
        days: exp.days,
        T,
        df,
        F,
        modelForward,
        impliedForward,
        forwardGap: modelForward - impliedForward,
        quotes: processedQuotes,
        selectedPoints,
      };

      const prevSlice = slices.length > 0 ? slices[slices.length - 1] : null;
      const evaluator = createSliceEvaluator(sliceObj, config, prevSlice);
      sliceObj.sviParams = evaluator.sviParams;
      sliceObj.usedFallback = Boolean(evaluator.usedFallback);
      sliceObj.evalVolAtK = evaluator.evalVolAtK;
      sliceObj.evalVolAtStrike = function (K) {
        return evaluator.evalVolAtK(Math.log(K / F));
      };

      // Compute fitted IV and residual on every quote in this slice
      for (let qi = 0; qi < processedQuotes.length; qi++) {
        const pq = processedQuotes[qi];
        pq.fittedIV = evaluator.evalVolAtK(pq.k);
        pq.residual = pq.iv !== null ? pq.fittedIV - pq.iv : null;
      }

      slices.push(sliceObj);
    }

    /**
     * Continuous 2D Surface Evaluator sigma(K, T_query)
     * Interpolates between calibrated expiry slices using either:
     *   - 'total_variance' along constant log-forward moneyness k = ln(K / F(T))
     *   - 'linear_vol' along fixed strike K
     */
    function evaluateSurface(K, Tq) {
      if (!slices.length) return { iv: 0.35, totalVar: 0.35 * 0.35 * Tq, F: S };
      if (Tq <= slices[0].T) {
        const s0 = slices[0];
        const ratio = Tq / s0.T;
        const Fq = S + (s0.F - S) * ratio;
        const k = Math.log(K / Fq);
        const iv = s0.evalVolAtK(k);
        return { iv, totalVar: iv * iv * Tq, F: Fq, k };
      }
      const last = slices[slices.length - 1];
      if (Tq >= last.T) {
        const k = Math.log(K / last.F);
        const iv = last.evalVolAtK(k);
        return { iv, totalVar: iv * iv * Tq, F: last.F, k };
      }

      let i0 = 0;
      for (let i = 0; i < slices.length - 1; i++) {
        if (Tq >= slices[i].T && Tq <= slices[i + 1].T) {
          i0 = i;
          break;
        }
      }
      const sA = slices[i0];
      const sB = slices[i0 + 1];
      const alpha = (Tq - sA.T) / (sB.T - sA.T);

      // Log-linear discount / forward interpolation
      const Fq = Math.pow(sA.F, 1 - alpha) * Math.pow(sB.F, alpha);
      const kq = Math.log(K / Fq);

      if (config.timeInterp === 'total_variance') {
        const volA = sA.evalVolAtK(kq);
        const volB = sB.evalVolAtK(kq);
        const wA = volA * volA * sA.T;
        const wB = volB * volB * sB.T;
        const wq = Math.max(1e-6, (1 - alpha) * wA + alpha * wB);
        return { iv: Math.sqrt(wq / Tq), totalVar: wq, F: Fq, k: kq };
      } else {
        // Naive linear volatility interpolation at fixed strike K
        const volA = sA.evalVolAtStrike(K);
        const volB = sB.evalVolAtStrike(K);
        const iv = (1 - alpha) * volA + alpha * volB;
        return { iv, totalVar: iv * iv * Tq, F: Fq, k: kq };
      }
    }

    // Build regular 3D Mesh Grid for Visualization & Arbitrage Scanning
    const strikeMin = 34;
    const strikeMax = 78;
    const nStrikes = 33;
    const tMin = 0.05;
    const tMax = 2.50;
    const nTenors = 26;

    const gridStrikes = [];
    for (let i = 0; i < nStrikes; i++) {
      gridStrikes.push(strikeMin + (i / (nStrikes - 1)) * (strikeMax - strikeMin));
    }
    const gridTenors = [];
    for (let j = 0; j < nTenors; j++) {
      // Slightly denser near the front end where curvature is steepest
      const u = j / (nTenors - 1);
      const tVal = tMin + Math.pow(u, 1.18) * (tMax - tMin);
      gridTenors.push(tVal);
    }

    const mesh = []; // mesh[j][i] = { K, T, iv, totalVar, F, k, butterflyArb, calendarArb }
    for (let j = 0; j < nTenors; j++) {
      const row = [];
      const Tq = gridTenors[j];
      for (let i = 0; i < nStrikes; i++) {
        const K = gridStrikes[i];
        const val = evaluateSurface(K, Tq);
        row.push({
          K,
          spotMoneyness: K / S,
          T: Tq,
          iv: val.iv,
          totalVar: val.totalVar,
          F: val.F,
          k: val.k,
          butterflyArb: false,
          calendarArb: false,
        });
      }
      mesh.push(row);
    }

    // Stage 5: Production Diagnostics & Arbitrage Detection
    let calendarArbCount = 0;
    let butterflyArbCount = 0;

    // 5a. Butterfly Convexity Check: d^2 C / dK^2 >= 0 on each tenor row
    for (let j = 0; j < nTenors; j++) {
      const Tq = gridTenors[j];
      const df = Math.exp(-r * Tq);
      const Fq = mesh[j][0].F;
      const callPrices = mesh[j].map((cell) => black76Price(Fq, cell.K, Tq, df, cell.iv, true));
      const dK = gridStrikes[1] - gridStrikes[0];
      for (let i = 1; i < nStrikes - 1; i++) {
        const secondDiff = (callPrices[i - 1] - 2 * callPrices[i] + callPrices[i + 1]) / (dK * dK);
        if (secondDiff < -1.5e-3) {
          mesh[j][i].butterflyArb = true;
          butterflyArbCount++;
        }
      }
    }

    // 5b. Calendar Spread Check: Total Variance w(k, T) must be non-decreasing in T at constant k = ln(K / F(T))
    for (let j = 0; j < nTenors - 1; j++) {
      const t1 = gridTenors[j];
      const t2 = gridTenors[j + 1];
      for (let i = 1; i < nStrikes - 1; i++) {
        const targetKLog = mesh[j][i].k;
        const K2 = mesh[j + 1][i].F * Math.exp(targetKLog);
        const v2 = evaluateSurface(K2, t2);
        if (v2.totalVar - mesh[j][i].totalVar < -4e-4) {
          mesh[j + 1][i].calendarArb = true;
          calendarArbCount++;
        }
      }
    }

    // 5c. Calibration RMSE & ATM Parity Discrepancy
    let sqErrSum = 0;
    let errCount = 0;
    let maxAbsErr = 0;
    let atmParitySum = 0;
    let atmParityCount = 0;

    for (let s = 0; s < slices.length; s++) {
      const sl = slices[s];
      let bestAtm = null;
      let bestAtmDist = Infinity;
      for (let qi = 0; qi < sl.quotes.length; qi++) {
        const pq = sl.quotes[qi];
        if (pq.accepted && pq.residual !== null) {
          sqErrSum += pq.residual * pq.residual;
          errCount++;
          if (Math.abs(pq.residual) > maxAbsErr) maxAbsErr = Math.abs(pq.residual);
        }
        const dAtm = Math.abs(pq.strike - sl.F);
        if (dAtm < bestAtmDist && pq.callIV !== null && pq.putIV !== null) {
          bestAtmDist = dAtm;
          bestAtm = pq;
        }
      }
      if (bestAtm && sl.T >= 0.15) {
        atmParitySum += Math.abs(bestAtm.callIV - bestAtm.putIV);
        atmParityCount++;
      }
    }

    const rmseVolPts = errCount > 0 ? Math.sqrt(sqErrSum / errCount) * 100 : 0;
    const atmParityGapPts = atmParityCount > 0 ? (atmParitySum / atmParityCount) * 100 : 0;

    // Key Reference Metrics (3M and 1Y ATM Vol + 90%-110% Skew)
    const atm3M = evaluateSurface(S, 0.25).iv * 100;
    const atm1Y = evaluateSurface(S, 1.0).iv * 100;
    const put90_3M = evaluateSurface(0.9 * S, 0.25).iv * 100;
    const call110_3M = evaluateSurface(1.1 * S, 0.25).iv * 100;
    const skew90_110_3M = put90_3M - call110_3M;

    // Plain-English Support Diagnostic Advisory
    const advisories = [];
    if (atmParityGapPts > 0.85) {
      advisories.push({
        level: 'warning',
        title: 'ATM Call/Put IV Discrepancy Detected (' + atmParityGapPts.toFixed(2) + ' vol pts)',
        detail:
          'Model forward F(T) diverges from market Put-Call Parity. Check Spot synchronization, Dividend Yield (q), Risk-Free Rate (r), or switch Forward Mode to "Implied Forward".',
      });
    }
    if (config.wingRule === 'puts') {
      advisories.push({
        level: 'warning',
        title: 'American Early-Exercise Distortion on ITM Puts',
        detail:
          'Bayer Eurex options are American-style. Using high-strike ITM Puts (K > Spot) with a European Black-76 solver inflates the right wing because early-exercise interest value is mistaken for extra volatility.',
      });
    }
    if (butterflyArbCount > 0) {
      advisories.push({
        level: 'error',
        title: butterflyArbCount + ' Butterfly Convexity Violations (Negative Implied Density)',
        detail:
          'Jagged strike interpolation or extreme wing curvature breaks d²C/dK² >= 0. Switch Fit Method to SVI Parametric or increase Min Price / Smoothing.',
      });
    }
    if (calendarArbCount > 0) {
      advisories.push({
        level: 'info',
        title: calendarArbCount + ' Calendar Variance Inversions Across Event Tenors',
        detail:
          'Total variance w(k, T) dips slightly after high-event tenors (e.g., Jun 2027 litigation/dividend window → Sep 2027). Production desks monitor this or enforce monotone total-variance floors.',
      });
    }
    if (totalRejectedIntrinsic > 3) {
      advisories.push({
        level: 'error',
        title: totalRejectedIntrinsic + ' Quotes Violated Intrinsic Value Bounds',
        detail:
          'Market option prices fell below theoretical intrinsic value—a classic symptom of a lagged/unsynchronized Spot price or extreme rate/dividend input.',
      });
    }
    if (advisories.length === 0) {
      advisories.push({
        level: 'ok',
        title: 'Surface Healthy — Production Quality Checks Passed',
        detail:
          'Smooth arbitrage-free strike smiles, aligned ATM Put-Call parity, and tight fit (' +
          rmseVolPts.toFixed(2) +
          ' vol pts RMSE) across ' +
          totalSelectedQuotes +
          ' liquid Bayer Eurex quotes.',
      });
    }

    return {
      config,
      slices,
      gridStrikes,
      gridTenors,
      mesh,
      evaluateSurface,
      diagnostics: {
        totalRawSeries,
        totalSelectedQuotes,
        totalRejectedIntrinsic,
        totalRejectedPrice,
        totalRejectedOI,
        totalRejectedMoneyness,
        rmseVolPts,
        maxAbsErrPts: maxAbsErr * 100,
        atmParityGapPts,
        butterflyArbCount,
        calendarArbCount,
        atm3M,
        atm1Y,
        skew90_110_3M,
        advisories,
      },
    };
  }

  global.VolSurfaceEngine = {
    normCDF,
    normPDF,
    black76Price,
    black76Vega,
    solveImpliedVol,
    buildVolatilitySurface,
  };
})(window);
