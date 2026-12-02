/**
 * Synchronized 2D Pedagogical Charts for the Bayer Volatility Surface Workbench
 *
 * 1. Smile / Skew Slice Inspector:
 *    Shows Call IV vs Put IV quotes, Selected vs Filtered status, Spot vs Forward markers,
 *    and the calibrated SVI / Kernel / Piecewise curve for the chosen Bayer expiry.
 *
 * 2. Term Structure & Total Variance Inspector:
 *    Shows either ATM / 90% OTM Put / 110% OTM Call volatility term structure across tenors,
 *    or Gatheral Total Implied Variance w(k) slices to verify calendar no-arbitrage.
 */
(function (global) {
  'use strict';

  function setupHiDPICanvas(canvas) {
    const rect = canvas.parentElement.getBoundingClientRect();
    const width = Math.max(260, Math.floor(rect.width));
    const height = Math.max(220, Math.floor(rect.height));
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    if (canvas.width !== width * dpr || canvas.height !== height * dpr) {
      canvas.width = width * dpr;
      canvas.height = height * dpr;
      canvas.style.width = width + 'px';
      canvas.style.height = height + 'px';
    }
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);
    return { ctx, width, height };
  }

  function getPalette() {
    const isDark = document.documentElement.getAttribute('data-theme') === 'dark';
    return {
      isDark,
      ink: isDark ? '#e6edf3' : '#18222c',
      muted: isDark ? '#8b98a5' : '#5c6b7a',
      grid: isDark ? 'rgba(148, 163, 184, 0.14)' : 'rgba(24, 34, 44, 0.09)',
      border: isDark ? 'rgba(148, 163, 184, 0.28)' : 'rgba(24, 34, 44, 0.2)',
      callDot: isDark ? '#38bdf8' : '#0284c7',
      putDot: isDark ? '#fb7185' : '#e11d48',
      selectedFill: '#f59e0b',
      fitLine: isDark ? '#2dd4bf' : '#0f766e',
      spotLine: isDark ? 'rgba(148, 163, 184, 0.6)' : 'rgba(71, 85, 105, 0.55)',
      fwdLine: '#d97706',
    };
  }

  /**
   * Draw 2D Volatility Smile Slice for `sliceIndex`
   */
  function drawSmileChart(canvas, surfaceData, sliceIndex) {
    if (!canvas || !surfaceData || !surfaceData.slices[sliceIndex]) return;
    const { ctx, width, height } = setupHiDPICanvas(canvas);
    const pal = getPalette();
    const sl = surfaceData.slices[sliceIndex];
    const S = surfaceData.config.spot;

    const pad = { top: 22, right: 20, bottom: 38, left: 48 };
    const pw = width - pad.left - pad.right;
    const ph = height - pad.top - pad.bottom;

    const kMin = 32;
    const kMax = 80;

    // Collect Y bounds across curve + visible quotes
    let yMin = Infinity;
    let yMax = -Infinity;
    const curvePts = [];
    const steps = 80;
    for (let i = 0; i <= steps; i++) {
      const K = kMin + (i / steps) * (kMax - kMin);
      const ivPct = sl.evalVolAtStrike(K) * 100;
      curvePts.push({ K, ivPct });
      if (ivPct < yMin) yMin = ivPct;
      if (ivPct > yMax) yMax = ivPct;
    }

    for (let i = 0; i < sl.quotes.length; i++) {
      const q = sl.quotes[i];
      if (q.strike < kMin || q.strike > kMax) continue;
      if (q.callIV && q.callIV * 100 < 95) {
        yMin = Math.min(yMin, q.callIV * 100);
        yMax = Math.max(yMax, q.callIV * 100);
      }
      if (q.putIV && q.putIV * 100 < 95) {
        yMin = Math.min(yMin, q.putIV * 100);
        yMax = Math.max(yMax, q.putIV * 100);
      }
    }

    if (!Number.isFinite(yMin)) {
      yMin = 25;
      yMax = 50;
    }
    const ySpan = Math.max(5, yMax - yMin);
    const yLo = Math.max(5, Math.floor((yMin - ySpan * 0.14) / 2) * 2);
    const yHi = Math.ceil((yMax + ySpan * 0.16) / 2) * 2;

    const xToPx = (K) => pad.left + ((K - kMin) / (kMax - kMin)) * pw;
    const yToPx = (iv) => pad.top + (1 - (iv - yLo) / Math.max(1e-5, yHi - yLo)) * ph;

    // Horizontal grid & Y labels
    ctx.font = '500 11px "JetBrains Mono", monospace';
    ctx.fillStyle = pal.muted;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    const yTicks = 4;
    for (let j = 0; j <= yTicks; j++) {
      const val = yLo + (j / yTicks) * (yHi - yLo);
      const py = yToPx(val);
      ctx.beginPath();
      ctx.moveTo(pad.left, py);
      ctx.lineTo(width - pad.right, py);
      ctx.strokeStyle = pal.grid;
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.fillText(val.toFixed(0) + '%', pad.left - 7, py);
    }

    // Vertical strike grid & X labels
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    for (let K = 35; K <= 80; K += 10) {
      const px = xToPx(K);
      ctx.beginPath();
      ctx.moveTo(px, pad.top);
      ctx.lineTo(px, height - pad.bottom);
      ctx.strokeStyle = pal.grid;
      ctx.stroke();
      ctx.fillText('€' + K, px, height - pad.bottom + 7);
    }

    // Spot S and Forward F(T) vertical markers
    if (S >= kMin && S <= kMax) {
      const sx = xToPx(S);
      ctx.save();
      ctx.setLineDash([4, 4]);
      ctx.strokeStyle = pal.spotLine;
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(sx, pad.top);
      ctx.lineTo(sx, height - pad.bottom);
      ctx.stroke();
      ctx.restore();
      ctx.font = '600 10px "JetBrains Mono", monospace';
      ctx.fillStyle = pal.muted;
      ctx.textAlign = 'left';
      ctx.fillText('S €' + S.toFixed(1), sx + 4, pad.top + 2);
    }

    if (sl.F >= kMin && sl.F <= kMax && Math.abs(sl.F - S) > 0.35) {
      const fx = xToPx(sl.F);
      ctx.save();
      ctx.setLineDash([2, 3]);
      ctx.strokeStyle = pal.fwdLine;
      ctx.lineWidth = 1.3;
      ctx.beginPath();
      ctx.moveTo(fx, pad.top + 14);
      ctx.lineTo(fx, height - pad.bottom);
      ctx.stroke();
      ctx.restore();
      ctx.font = '600 10px "JetBrains Mono", monospace';
      ctx.fillStyle = pal.fwdLine;
      ctx.textAlign = 'left';
      ctx.fillText('F €' + sl.F.toFixed(1), fx + 4, pad.top + 14);
    }

    // Plot Raw Unselected Call & Put IV dots first (context layer: shows ITM wing divergence & parity cliffs)
    for (let i = 0; i < sl.quotes.length; i++) {
      const q = sl.quotes[i];
      if (q.strike < kMin || q.strike > kMax) continue;
      const px = xToPx(q.strike);

      if (q.callIV && q.callIV * 100 >= yLo && q.callIV * 100 <= yHi) {
        const py = yToPx(q.callIV * 100);
        ctx.beginPath();
        ctx.arc(px, py, 3.0, 0, Math.PI * 2);
        ctx.strokeStyle = pal.callDot;
        ctx.globalAlpha = 0.52;
        ctx.lineWidth = 1.3;
        ctx.stroke();
        ctx.globalAlpha = 1.0;
      }

      if (q.putIV && q.putIV * 100 >= yLo && q.putIV * 100 <= yHi) {
        const py = yToPx(q.putIV * 100);
        ctx.beginPath();
        ctx.moveTo(px, py - 3.3);
        ctx.lineTo(px + 3.1, py + 2.5);
        ctx.lineTo(px - 3.1, py + 2.5);
        ctx.closePath();
        ctx.strokeStyle = pal.putDot;
        ctx.globalAlpha = 0.52;
        ctx.lineWidth = 1.3;
        ctx.stroke();
        ctx.globalAlpha = 1.0;
      }
    }

    // Plot Calibrated Smile Curve
    ctx.beginPath();
    for (let i = 0; i < curvePts.length; i++) {
      const px = xToPx(curvePts[i].K);
      const py = yToPx(Math.min(yHi, Math.max(yLo, curvePts[i].ivPct)));
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.strokeStyle = pal.fitLine;
    ctx.lineWidth = 2.5;
    ctx.stroke();

    // Plot Selected Active Calibration Points on top (sized subtly by weight)
    for (let i = 0; i < sl.selectedPoints.length; i++) {
      const pt = sl.selectedPoints[i];
      if (pt.strike < kMin || pt.strike > kMax) continue;
      const ivPct = pt.iv * 100;
      if (ivPct < yLo || ivPct > yHi) continue;
      const px = xToPx(pt.strike);
      const py = yToPx(ivPct);
      const r = Math.min(5.2, Math.max(3.4, 3.2 + pt.vega * 9));

      ctx.beginPath();
      ctx.arc(px, py, r, 0, Math.PI * 2);
      ctx.fillStyle = pal.selectedFill;
      ctx.fill();
      ctx.strokeStyle = pal.isDark ? '#0f172a' : '#ffffff';
      ctx.lineWidth = 1.2;
      ctx.stroke();
    }

    // X-axis caption
    ctx.font = '600 11px "Plus Jakarta Sans", sans-serif';
    ctx.fillStyle = pal.muted;
    ctx.textAlign = 'center';
    ctx.fillText('Option Strike K (€) — Bayer Eurex Chain (' + sl.label + ')', pad.left + pw * 0.5, height - 15);
  }

  /**
   * Draw Term Structure OR Total Variance Fan Chart
   * mode: 'term_vol' | 'total_var'
   */
  function drawTermChart(canvas, surfaceData, mode, activeSliceIndex) {
    if (!canvas || !surfaceData) return;
    const { ctx, width, height } = setupHiDPICanvas(canvas);
    const pal = getPalette();
    const pad = { top: 22, right: 20, bottom: 38, left: 48 };
    const pw = width - pad.left - pad.right;
    const ph = height - pad.top - pad.bottom;
    const S = surfaceData.config.spot;

    if (mode === 'total_var') {
      // Gatheral Total Implied Variance w(k) = sigma^2 * T across log-moneyness k for key expiries
      // Crossing lines = Calendar Spread Arbitrage!
      const kMin = -0.4;
      const kMax = 0.35;
      const sampleSlices = [0, 2, 4, 6, 8, 9].filter((idx) => idx < surfaceData.slices.length);
      const colors = ['#0284c7', '#0d9488', '#16a34a', '#d97706', '#ea580c', '#dc2626'];

      let wMax = 0.05;
      const series = sampleSlices.map((sIdx, cIdx) => {
        const sl = surfaceData.slices[sIdx];
        const pts = [];
        for (let i = 0; i <= 50; i++) {
          const k = kMin + (i / 50) * (kMax - kMin);
          const iv = sl.evalVolAtK(k);
          const w = iv * iv * sl.T;
          if (w > wMax) wMax = w;
          pts.push({ k, w });
        }
        return { label: sl.label, pts, color: colors[cIdx % colors.length], isActive: sIdx === activeSliceIndex };
      });
      wMax *= 1.1;

      const xToPx = (k) => pad.left + ((k - kMin) / (kMax - kMin)) * pw;
      const yToPx = (w) => pad.top + (1 - w / wMax) * ph;

      ctx.font = '500 11px "JetBrains Mono", monospace';
      ctx.fillStyle = pal.muted;
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      for (let j = 0; j <= 4; j++) {
        const val = (j / 4) * wMax;
        const py = yToPx(val);
        ctx.beginPath();
        ctx.moveTo(pad.left, py);
        ctx.lineTo(width - pad.right, py);
        ctx.strokeStyle = pal.grid;
        ctx.stroke();
        ctx.fillText(val.toFixed(2), pad.left - 7, py);
      }

      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      [-0.3, -0.15, 0, 0.15, 0.3].forEach((kv) => {
        const px = xToPx(kv);
        ctx.beginPath();
        ctx.moveTo(px, pad.top);
        ctx.lineTo(px, height - pad.bottom);
        ctx.strokeStyle = pal.grid;
        ctx.stroke();
        ctx.fillText((kv >= 0 ? '+' : '') + kv.toFixed(2), px, height - pad.bottom + 7);
      });

      series.forEach((ser) => {
        ctx.beginPath();
        ser.pts.forEach((pt, idx) => {
          const px = xToPx(pt.k);
          const py = yToPx(pt.w);
          if (idx === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        });
        ctx.strokeStyle = ser.color;
        ctx.lineWidth = ser.isActive ? 2.8 : 1.7;
        ctx.stroke();

        const endPt = ser.pts[0];
        ctx.font = '600 10px "JetBrains Mono", monospace';
        ctx.fillStyle = ser.color;
        ctx.textAlign = 'left';
        ctx.fillText(ser.label, xToPx(endPt.k) + 4, yToPx(endPt.w) - 10);
      });

      ctx.font = '600 11px "Plus Jakarta Sans", sans-serif';
      ctx.fillStyle = pal.muted;
      ctx.textAlign = 'center';
      ctx.fillText('Log-Forward Moneyness k = ln(K/F) — Non-Crossing Slices = No Calendar Arbitrage', pad.left + pw * 0.5, height - 15);
      return;
    }

    // Default: Term Structure of Implied Volatility across Tenors (90% OTM Put, 100% ATM, 110% OTM Call)
    const tMin = 0.04;
    const tMax = 2.55;
    const strikes = [
      { label: '90% Put', K: 0.9 * S, color: '#e11d48' },
      { label: '100% ATM', K: 1.0 * S, color: pal.fitLine },
      { label: '110% Call', K: 1.1 * S, color: '#0284c7' },
    ];

    let yMin = Infinity;
    let yMax = -Infinity;
    const curves = strikes.map((st) => {
      const pts = [];
      for (let i = 0; i <= 60; i++) {
        const T = tMin + (i / 60) * (tMax - tMin);
        const ivPct = surfaceData.evaluateSurface(st.K, T).iv * 100;
        if (ivPct < yMin) yMin = ivPct;
        if (ivPct > yMax) yMax = ivPct;
        pts.push({ T, ivPct });
      }
      return Object.assign({}, st, { pts });
    });

    const ySpan = Math.max(4, yMax - yMin);
    const yLo = Math.max(5, Math.floor((yMin - ySpan * 0.18) / 2) * 2);
    const yHi = Math.ceil((yMax + ySpan * 0.18) / 2) * 2;

    const xToPx = (T) => pad.left + ((T - tMin) / (tMax - tMin)) * pw;
    const yToPx = (iv) => pad.top + (1 - (iv - yLo) / Math.max(1e-5, yHi - yLo)) * ph;

    ctx.font = '500 11px "JetBrains Mono", monospace';
    ctx.fillStyle = pal.muted;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (let j = 0; j <= 4; j++) {
      const val = yLo + (j / 4) * (yHi - yLo);
      const py = yToPx(val);
      ctx.beginPath();
      ctx.moveTo(pad.left, py);
      ctx.lineTo(width - pad.right, py);
      ctx.strokeStyle = pal.grid;
      ctx.stroke();
      ctx.fillText(val.toFixed(0) + '%', pad.left - 7, py);
    }

    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    [0.25, 0.5, 1.0, 1.5, 2.0, 2.5].forEach((tv) => {
      const px = xToPx(tv);
      ctx.beginPath();
      ctx.moveTo(px, pad.top);
      ctx.lineTo(px, height - pad.bottom);
      ctx.strokeStyle = pal.grid;
      ctx.stroke();
      ctx.fillText(tv.toFixed(2).replace(/\.00$/, '.0') + 'y', px, height - pad.bottom + 7);
    });

    // Active slice vertical marker
    const activeSl = surfaceData.slices[activeSliceIndex];
    if (activeSl && activeSl.T >= tMin && activeSl.T <= tMax) {
      const ax = xToPx(activeSl.T);
      ctx.save();
      ctx.setLineDash([3, 3]);
      ctx.strokeStyle = '#f59e0b';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(ax, pad.top);
      ctx.lineTo(ax, height - pad.bottom);
      ctx.stroke();
      ctx.restore();
    }

    // Draw curves
    curves.forEach((c) => {
      ctx.beginPath();
      c.pts.forEach((pt, idx) => {
        const px = xToPx(pt.T);
        const py = yToPx(pt.ivPct);
        if (idx === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      ctx.strokeStyle = c.color;
      ctx.lineWidth = c.label.indexOf('ATM') >= 0 ? 2.5 : 1.8;
      ctx.stroke();
    });

    // Plot ATM slice anchor nodes
    surfaceData.slices.forEach((sl, idx) => {
      if (sl.T < tMin || sl.T > tMax) return;
      const atmIv = sl.evalVolAtStrike(S) * 100;
      const px = xToPx(sl.T);
      const py = yToPx(atmIv);
      ctx.beginPath();
      ctx.arc(px, py, idx === activeSliceIndex ? 4.8 : 3.2, 0, Math.PI * 2);
      ctx.fillStyle = idx === activeSliceIndex ? '#f59e0b' : pal.fitLine;
      ctx.fill();
    });

    ctx.font = '600 11px "Plus Jakarta Sans", sans-serif';
    ctx.fillStyle = pal.muted;
    ctx.textAlign = 'center';
    ctx.fillText('Time to Maturity T (Years) — Term Structure Across Moneyness Levels', pad.left + pw * 0.5, height - 15);
  }

  global.Charts2D = {
    drawSmileChart,
    drawTermChart,
  };
})(window);
