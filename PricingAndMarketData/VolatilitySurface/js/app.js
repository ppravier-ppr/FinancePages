/**
 * Application Controller & Pedagogical Walkthrough Logic
 * Connects Bayer AG Eurex market data, the quantitative surface engine,
 * 3D surface viewer, 2D slice charts, option chain inspector, and support scenarios.
 */
(function () {
  'use strict';

  const PIPELINE_STAGES = [
    {
      step: 'STAGE 01',
      title: 'Underlying & Forward Curve',
      caption: 'Spot S, Rates r, Dividends q → F(T)',
      spotlightGroup: 'group-carry',
      headline: 'Options are priced around the Forward price F(T), not today’s Spot price.',
      explanation:
        'Before touching any option quote, the software builds a forward curve for Bayer across every maturity: it grows Spot (€54.32) by the EUR interest rate (financing cost) and subtracts expected Bayer dividends. Support tip: if a client forgets an upcoming dividend or feeds a bad rate curve, Call implied vols and Put implied vols split apart right at-the-money!',
      formulaLabel: 'Stage 1 Core Equation',
      formulaText: 'F(T) = (S − PV_div) · exp((r − q) · T)   |   Parity: C − P = DF · (F − K)',
    },
    {
      step: 'STAGE 02',
      title: 'Quote Cleaning & Wing Rule',
      caption: 'Discard noise, pick liquid OTM wing',
      spotlightGroup: 'group-filter',
      headline: 'Raw exchange feeds contain illiquid €0.01 dust, stale prints, and American ITM distortions.',
      explanation:
        'For each Bayer expiry, Eurex lists dozens of Call and Put strikes. Production software filters out sub-tick options (where €0.01 rounding is huge in vol terms), stale intraday "Last" trades, and In-The-Money options—keeping liquid Out-of-The-Money Puts (K < F) for the left wing and OTM Calls (K ≥ F) for the right wing.',
      formulaLabel: 'Stage 2 Selection Logic',
      formulaText: 'K < F(T) ⇒ Use Liquid Put   |   K ≥ F(T) ⇒ Use Liquid Call   |   Price ≥ MinTick',
    },
    {
      step: 'STAGE 03',
      title: 'Black-76 Vol Inversion',
      caption: '€ Option Price → % Implied Vol',
      spotlightGroup: 'group-filter',
      headline: 'Exchanges quote options in Euros (€), not volatility—software solves Black-Scholes backwards.',
      explanation:
        'There is no closed-form formula for Implied Volatility. For every surviving Bayer option, a root-finder (Newton-Raphson) guesses σ until theoretical Black-76 € price matches the Eurex € quote. Quotes near ATM have high Vega (large € change per 1% vol), so calibrators weight ATM options more heavily than tiny-Vega far wings.',
      formulaLabel: 'Stage 3 Root-Finder',
      formulaText: 'Find σ_imp such that  Black76(F, K, T, σ_imp) − Price_Eurex = 0   (Weight ∝ Vega)',
    },
    {
      step: 'STAGE 04',
      title: 'Smile Fit & Tenor Variance',
      caption: 'SVI / Smoothing + Total Variance w',
      spotlightGroup: 'group-model',
      headline: 'Discrete strikes are fitted with a smooth curve (SVI) and interpolated in Total Variance.',
      explanation:
        'Clients need volatility at any strike K and maturity T—even between listed Eurex dates. Software fits Gatheral’s 5-parameter SVI curve in log-moneyness k = ln(K/F) on each expiry, then interpolates Total Implied Variance w = σ²·T linearly in time along forward moneyness.',
      formulaLabel: 'Stage 4 Gatheral SVI Model',
      formulaText: 'w(k) = σ²·T = a + b · [ ρ·(k − m) + √((k − m)² + s²) ]   where k = ln(K / F)',
    },
    {
      step: 'STAGE 05',
      title: 'Arbitrage & Health Checks',
      caption: 'Butterfly Convexity & Calendar Monotonicity',
      spotlightGroup: 'group-model',
      headline: 'Before publishing to pricing engines, the surface is scanned for static arbitrage.',
      explanation:
        'Two hard laws govern a valid surface: (1) Butterfly Convexity—call prices must curve upward in strike (d²C/dK² ≥ 0), otherwise implied probabilities go negative; (2) Calendar Spread Monotonicity—total variance w(k, T) cannot decrease with time at constant forward moneyness, otherwise a longer option would be cheaper than a shorter one.',
      formulaLabel: 'Stage 5 No-Arbitrage Conditions',
      formulaText: 'Butterfly: ∂²C / ∂K² ≥ 0   |   Calendar: ∂w(k, T) / ∂T ≥ 0',
    },
  ];

  const SCENARIO_PRESETS = {
    baseline: {
      spot: 54.32,
      riskFreeRate: 0.0265,
      dividendYield: 0.002,
      discreteDiv: 0.11,
      forwardMode: 'carry',
      wingRule: 'otm',
      priceSource: 'settle',
      minPrice: 0.08,
      minOI: 0,
      weightScheme: 'vega',
      fitMethod: 'svi',
      smoothingBandwidth: 0.11,
      timeInterp: 'total_variance',
      sviTweaks: { atmVolShift: 0, skewTilt: 0, wingScale: 1.0, curvatureScale: 1.0 },
      stageIdx: 0,
    },
    dividend_cliff: {
      spot: 54.32,
      riskFreeRate: 0.0265,
      dividendYield: 0.052, // Misconfigured 5.2% yield!
      discreteDiv: 0.85,
      forwardMode: 'carry',
      wingRule: 'otm',
      priceSource: 'settle',
      minPrice: 0.08,
      minOI: 0,
      weightScheme: 'vega',
      fitMethod: 'raw', // Raw makes the ATM cliff crystal clear!
      smoothingBandwidth: 0.06,
      timeInterp: 'total_variance',
      sviTweaks: { atmVolShift: 0, skewTilt: 0, wingScale: 1.0, curvatureScale: 1.0 },
      stageIdx: 0,
    },
    american_puts: {
      spot: 54.32,
      riskFreeRate: 0.0285,
      dividendYield: 0.002,
      discreteDiv: 0.11,
      forwardMode: 'carry',
      wingRule: 'puts', // Using deep ITM American Puts on right wing!
      priceSource: 'settle',
      minPrice: 0.08,
      minOI: 0,
      weightScheme: 'equal',
      fitMethod: 'svi',
      smoothingBandwidth: 0.11,
      timeInterp: 'total_variance',
      sviTweaks: { atmVolShift: 0, skewTilt: 0, wingScale: 1.0, curvatureScale: 1.0 },
      stageIdx: 1,
    },
    stale_ticks: {
      spot: 54.32,
      riskFreeRate: 0.0265,
      dividendYield: 0.002,
      discreteDiv: 0.11,
      forwardMode: 'carry',
      wingRule: 'otm',
      priceSource: 'last_mixed', // Real intraday asynchronous Eurex Last prints!
      minPrice: 0.001, // Allow tiny sub-tick dust
      minOI: 0,
      weightScheme: 'equal',
      fitMethod: 'raw', // Unsmoothed piecewise linear -> Butterfly arbitrage!
      smoothingBandwidth: 0.04,
      timeInterp: 'linear_vol',
      sviTweaks: { atmVolShift: 0, skewTilt: 0, wingScale: 1.0, curvatureScale: 1.0 },
      stageIdx: 4,
    },
    spot_desync: {
      spot: 56.85, // Spot jumped +4.6%, option quotes lagged at 54.32!
      riskFreeRate: 0.0265,
      dividendYield: 0.002,
      discreteDiv: 0.11,
      forwardMode: 'carry',
      wingRule: 'otm',
      priceSource: 'settle',
      minPrice: 0.08,
      minOI: 0,
      weightScheme: 'vega',
      fitMethod: 'svi',
      smoothingBandwidth: 0.11,
      timeInterp: 'total_variance',
      sviTweaks: { atmVolShift: 0, skewTilt: 0, wingScale: 1.0, curvatureScale: 1.0 },
      stageIdx: 2,
    },
  };

  const state = {
    config: JSON.parse(JSON.stringify(SCENARIO_PRESETS.baseline)),
    activeScenario: 'baseline',
    activeStage: 0,
    activeSliceIndex: 4, // Jun 2027 (T = 0.545y) — rich liquidity & event skew
    termChartMode: 'term_vol', // 'term_vol' | 'total_var'
    chainFilter: 'all', // 'all' | 'selected' | 'rejected'
    surfaceResult: null,
    viewer3D: null,
  };

  function init() {
    const marketData = window.BAYER_MARKET_DATA;
    if (!marketData) return;

    // Populate header market metadata
    document.getElementById('hdr-spot').textContent = '€' + marketData.underlying.spot.toFixed(2);
    document.getElementById('hdr-date').textContent = marketData.underlying.asOf;
    document.getElementById('hdr-oi').textContent =
      marketData.underlying.totalOpenInterest.toLocaleString('en-US');

    // Populate Expiration Selector Dropdown
    const sliceSelect = document.getElementById('select-expiry-slice');
    const chainSliceSelect = document.getElementById('select-chain-slice');
    marketData.expirations.forEach((exp, idx) => {
      const opt1 = document.createElement('option');
      opt1.value = String(idx);
      opt1.textContent = `${exp.label} (${exp.expiry}, ${exp.days}d, T=${exp.T.toFixed(2)}y)`;
      if (idx === state.activeSliceIndex) opt1.selected = true;
      sliceSelect.appendChild(opt1);

      const opt2 = opt1.cloneNode(true);
      if (idx === state.activeSliceIndex) opt2.selected = true;
      chainSliceSelect.appendChild(opt2);
    });

    // Initialize 3D Viewer
    const canvas3d = document.getElementById('canvas-surface-3d');
    const tooltip3d = document.getElementById('tooltip-surface-3d');
    state.viewer3D = new window.Surface3DViewer(canvas3d, tooltip3d, {
      activeSliceIndex: state.activeSliceIndex,
    });

    renderPipelineStepper();
    bindControls();
    syncControlsFromState();
    recomputeAndRender();

    window.addEventListener('resize', () => {
      draw2DViews();
    });
  }

  function renderPipelineStepper() {
    const container = document.getElementById('pipeline-stepper');
    container.innerHTML = '';
    PIPELINE_STAGES.forEach((st, idx) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.id = 'btn-stage-' + (idx + 1);
      btn.className = 'step-btn' + (idx === state.activeStage ? ' active' : '');
      btn.innerHTML = `
        <span class="step-num">${st.step}</span>
        <span class="step-title">${st.title}</span>
        <span class="step-caption">${st.caption}</span>
      `;
      btn.addEventListener('click', () => {
        state.activeStage = idx;
        renderPipelineStepper();
        spotlightControlGroup(st.spotlightGroup);
      });
      container.appendChild(btn);
    });

    const cur = PIPELINE_STAGES[state.activeStage];
    document.getElementById('explainer-headline').textContent = cur.headline;
    document.getElementById('explainer-body').textContent = cur.explanation;
    document.getElementById('explainer-formula-label').textContent = cur.formulaLabel;
    document.getElementById('explainer-formula-text').textContent = cur.formulaText;
  }

  function spotlightControlGroup(groupId) {
    document.querySelectorAll('.control-group').forEach((el) => {
      el.classList.remove('spotlight');
    });
    const target = document.getElementById(groupId);
    if (target) {
      target.classList.add('spotlight');
      setTimeout(() => target.classList.remove('spotlight'), 1600);
    }
  }

  function bindControls() {
    // Theme toggle
    document.getElementById('btn-theme-toggle').addEventListener('click', () => {
      const root = document.documentElement;
      const next = root.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
      root.setAttribute('data-theme', next);
      document.getElementById('btn-theme-toggle').textContent =
        next === 'dark' ? 'Light Paper Theme' : 'Dark Slate Theme';
      if (state.viewer3D) state.viewer3D.render();
      draw2DViews();
    });

    // Reset button
    document.getElementById('btn-reset-params').addEventListener('click', () => {
      applyScenario('baseline');
    });

    // Scenario preset buttons
    document.querySelectorAll('[data-scenario]').forEach((btn) => {
      btn.addEventListener('click', () => {
        applyScenario(btn.getAttribute('data-scenario'));
      });
    });

    // Range & Select Parameter bindings
    const bindRange = (id, applyFn) => {
      const el = document.getElementById(id);
      el.addEventListener('input', () => {
        state.activeScenario = 'custom';
        updateScenarioButtons();
        applyFn(parseFloat(el.value));
        updateControlReadouts();
        recomputeAndRender();
      });
    };

    const bindSelect = (id, applyFn) => {
      const el = document.getElementById(id);
      el.addEventListener('change', () => {
        state.activeScenario = 'custom';
        updateScenarioButtons();
        applyFn(el.value);
        updateBandwidthVisibility();
        recomputeAndRender();
      });
    };

    bindRange('input-spot', (v) => (state.config.spot = v));
    bindRange('input-rate', (v) => (state.config.riskFreeRate = v / 100));
    bindRange('input-div-yield', (v) => (state.config.dividendYield = v / 100));
    bindRange('input-discrete-div', (v) => (state.config.discreteDiv = v));
    bindSelect('select-forward-mode', (v) => (state.config.forwardMode = v));

    bindSelect('select-wing-rule', (v) => (state.config.wingRule = v));
    bindSelect('select-price-source', (v) => (state.config.priceSource = v));
    bindRange('input-min-price', (v) => (state.config.minPrice = v));
    bindRange('input-min-oi', (v) => (state.config.minOI = Math.round(v)));
    bindSelect('select-weight-scheme', (v) => (state.config.weightScheme = v));

    bindSelect('select-fit-method', (v) => (state.config.fitMethod = v));
    bindRange('input-bandwidth', (v) => (state.config.smoothingBandwidth = v));
    bindSelect('select-time-interp', (v) => (state.config.timeInterp = v));

    bindRange('input-vol-shift', (v) => (state.config.sviTweaks.atmVolShift = v / 100));
    bindRange('input-skew-tilt', (v) => (state.config.sviTweaks.skewTilt = v));
    bindRange('input-wing-scale', (v) => (state.config.sviTweaks.wingScale = v));
    bindRange('input-curv-scale', (v) => (state.config.sviTweaks.curvatureScale = v));

    // 3D Toolbar Controls
    document.querySelectorAll('[data-cam-preset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('[data-cam-preset]').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        state.viewer3D.setViewPreset(btn.getAttribute('data-cam-preset'));
      });
    });

    document.getElementById('select-3d-xaxis').addEventListener('change', (e) => {
      state.viewer3D.setOptions({ xAxisMode: e.target.value });
    });

    document.getElementById('select-3d-zaxis').addEventListener('change', (e) => {
      state.viewer3D.setOptions({ zAxisMode: e.target.value });
    });

    document.getElementById('chk-show-quotes').addEventListener('change', (e) => {
      state.viewer3D.setOptions({ showQuotes: e.target.checked });
    });

    document.getElementById('chk-show-wire').addEventListener('change', (e) => {
      state.viewer3D.setOptions({ showWireframe: e.target.checked });
    });

    // Synchronized Expiry Slice Selectors
    const onSliceChange = (newIdx) => {
      state.activeSliceIndex = newIdx;
      document.getElementById('select-expiry-slice').value = String(newIdx);
      document.getElementById('select-chain-slice').value = String(newIdx);
      state.viewer3D.setOptions({ activeSliceIndex: newIdx });
      draw2DViews();
      renderOptionChainTable();
    };

    document.getElementById('select-expiry-slice').addEventListener('change', (e) => {
      onSliceChange(parseInt(e.target.value, 10));
    });
    document.getElementById('select-chain-slice').addEventListener('change', (e) => {
      onSliceChange(parseInt(e.target.value, 10));
    });

    // Term Chart Mode Switcher
    document.getElementById('select-term-mode').addEventListener('change', (e) => {
      state.termChartMode = e.target.value;
      draw2DViews();
    });

    // Chain Table Filter
    document.getElementById('select-chain-filter').addEventListener('change', (e) => {
      state.chainFilter = e.target.value;
      renderOptionChainTable();
    });
  }

  function applyScenario(key) {
    const preset = SCENARIO_PRESETS[key];
    if (!preset) return;
    state.activeScenario = key;
    state.config = JSON.parse(JSON.stringify(preset));
    if (typeof preset.stageIdx === 'number') {
      state.activeStage = preset.stageIdx;
      renderPipelineStepper();
    }
    updateScenarioButtons();
    syncControlsFromState();
    recomputeAndRender();
  }

  function updateScenarioButtons() {
    document.querySelectorAll('[data-scenario]').forEach((btn) => {
      btn.classList.toggle('active', btn.getAttribute('data-scenario') === state.activeScenario);
    });
  }

  function syncControlsFromState() {
    const c = state.config;
    document.getElementById('input-spot').value = c.spot;
    document.getElementById('input-rate').value = (c.riskFreeRate * 100).toFixed(2);
    document.getElementById('input-div-yield').value = (c.dividendYield * 100).toFixed(2);
    document.getElementById('input-discrete-div').value = c.discreteDiv.toFixed(2);
    document.getElementById('select-forward-mode').value = c.forwardMode;

    document.getElementById('select-wing-rule').value = c.wingRule;
    document.getElementById('select-price-source').value = c.priceSource;
    document.getElementById('input-min-price').value = c.minPrice;
    document.getElementById('input-min-oi').value = c.minOI;
    document.getElementById('select-weight-scheme').value = c.weightScheme;

    document.getElementById('select-fit-method').value = c.fitMethod;
    document.getElementById('input-bandwidth').value = c.smoothingBandwidth;
    document.getElementById('select-time-interp').value = c.timeInterp;

    document.getElementById('input-vol-shift').value = (c.sviTweaks.atmVolShift * 100).toFixed(1);
    document.getElementById('input-skew-tilt').value = c.sviTweaks.skewTilt.toFixed(2);
    document.getElementById('input-wing-scale').value = c.sviTweaks.wingScale.toFixed(2);
    document.getElementById('input-curv-scale').value = c.sviTweaks.curvatureScale.toFixed(2);

    updateBandwidthVisibility();
    updateControlReadouts();
  }

  function updateBandwidthVisibility() {
    const bwField = document.getElementById('field-bandwidth');
    bwField.style.display = state.config.fitMethod === 'kernel' ? 'block' : 'none';
  }

  function updateControlReadouts() {
    const c = state.config;
    document.getElementById('val-spot').textContent = '€' + c.spot.toFixed(2);
    document.getElementById('val-rate').textContent = (c.riskFreeRate * 100).toFixed(2) + '%';
    document.getElementById('val-div-yield').textContent = (c.dividendYield * 100).toFixed(2) + '%';
    document.getElementById('val-discrete-div').textContent = '€' + c.discreteDiv.toFixed(2);
    document.getElementById('val-min-price').textContent = '€' + c.minPrice.toFixed(2);
    document.getElementById('val-min-oi').textContent = c.minOI + ' contracts';
    document.getElementById('val-bandwidth').textContent = c.smoothingBandwidth.toFixed(2);

    const shiftPts = c.sviTweaks.atmVolShift * 100;
    document.getElementById('val-vol-shift').textContent =
      (shiftPts >= 0 ? '+' : '') + shiftPts.toFixed(1) + ' pts';
    const tilt = c.sviTweaks.skewTilt;
    document.getElementById('val-skew-tilt').textContent =
      (tilt >= 0 ? '+' : '') + tilt.toFixed(2);
    document.getElementById('val-wing-scale').textContent = c.sviTweaks.wingScale.toFixed(2) + 'x';
    document.getElementById('val-curv-scale').textContent =
      c.sviTweaks.curvatureScale.toFixed(2) + 'x';
  }

  function recomputeAndRender() {
    const res = window.VolSurfaceEngine.buildVolatilitySurface(
      window.BAYER_MARKET_DATA,
      state.config
    );
    state.surfaceResult = res;

    renderDiagnostics(res.diagnostics);
    state.viewer3D.setData(res);
    draw2DViews();
    renderOptionChainTable();
  }

  function renderDiagnostics(d) {
    document.getElementById('kpi-quotes').textContent =
      d.totalSelectedQuotes + ' / ' + d.totalRawSeries / 2;
    document.getElementById('kpi-quotes-sub').textContent =
      d.totalRejectedPrice + d.totalRejectedOI + d.totalRejectedMoneyness + ' filtered';

    document.getElementById('kpi-rmse').textContent = d.rmseVolPts.toFixed(2) + ' pts';
    document.getElementById('kpi-rmse-sub').textContent =
      'Max err ' + d.maxAbsErrPts.toFixed(2) + ' pts';

    document.getElementById('kpi-atm').textContent = d.atm3M.toFixed(1) + '%';
    document.getElementById('kpi-atm-sub').textContent = '1Y ATM ' + d.atm1Y.toFixed(1) + '%';

    document.getElementById('kpi-skew').textContent =
      (d.skew90_110_3M >= 0 ? '+' : '') + d.skew90_110_3M.toFixed(2) + '%';
    document.getElementById('kpi-skew-sub').textContent =
      'Parity gap ' + d.atmParityGapPts.toFixed(2) + ' pts';

    const totalArb = d.butterflyArbCount + d.calendarArbCount;
    const arbEl = document.getElementById('kpi-arb');
    arbEl.textContent = totalArb === 0 ? '0 Flags' : totalArb + ' Flags';
    arbEl.style.color = totalArb === 0 ? 'var(--status-ok-ink)' : 'var(--status-err-ink)';
    document.getElementById('kpi-arb-sub').textContent =
      d.butterflyArbCount + ' bfly · ' + d.calendarArbCount + ' cal';

    // Render support advisories
    const stack = document.getElementById('advisory-stack');
    stack.innerHTML = '';
    d.advisories.forEach((adv) => {
      const div = document.createElement('div');
      div.className = 'advisory-banner ' + adv.level;
      div.innerHTML = `<strong>${adv.title}</strong><span>${adv.detail}</span>`;
      stack.appendChild(div);
    });
  }

  function draw2DViews() {
    if (!state.surfaceResult) return;
    const sl = state.surfaceResult.slices[state.activeSliceIndex];
    window.Charts2D.drawSmileChart(
      document.getElementById('canvas-smile-2d'),
      state.surfaceResult,
      state.activeSliceIndex
    );
    window.Charts2D.drawTermChart(
      document.getElementById('canvas-term-2d'),
      state.surfaceResult,
      state.termChartMode,
      state.activeSliceIndex
    );

    // Update SVI / Forward Readout under Smile chart
    const readout = document.getElementById('smile-slice-readout');
    if (sl) {
      const fwdInfo = `<span>Model F: <strong>€${sl.modelForward.toFixed(
        2
      )}</strong></span><span>Parity Implied F: <strong>€${sl.impliedForward.toFixed(
        2
      )}</strong></span><span>Selected Strikes: <strong>${sl.selectedPoints.length}</strong></span>`;

      if (sl.sviParams && state.config.fitMethod === 'svi') {
        const p = sl.sviParams;
        readout.innerHTML =
          fwdInfo +
          `<span>SVI a=${p.a.toFixed(3)}</span><span>b=${p.b.toFixed(
            3
          )}</span><span>ρ=${p.rho.toFixed(2)}</span><span>m=${p.m.toFixed(
            2
          )}</span><span>s=${p.s.toFixed(2)}</span>`;
      } else {
        readout.innerHTML =
          fwdInfo +
          `<span>Fit Mode: <strong>${state.config.fitMethod.toUpperCase()}</strong></span>`;
      }
    }
  }

  function formatStatusBadge(status, chosenSide) {
    if (status === 'SELECTED') {
      return `<span class="status-pill selected">✓ Selected (${chosenSide})</span>`;
    }
    if (status === 'BELOW_INTRINSIC') {
      return `<span class="status-pill error">✗ Below Intrinsic (Arb)</span>`;
    }
    const labels = {
      BELOW_MIN_PRICE: 'Filtered: Sub-Tick Price',
      LOW_OPEN_INTEREST: 'Filtered: Low Open Int.',
      OUTSIDE_MONEYNESS: 'Filtered: Wing Window',
      SOLVER_REJECTED: 'Filtered: No Valid Root',
    };
    return `<span class="status-pill filtered">${labels[status] || status}</span>`;
  }

  function renderOptionChainTable() {
    if (!state.surfaceResult) return;
    const sl = state.surfaceResult.slices[state.activeSliceIndex];
    if (!sl) return;

    const tbody = document.getElementById('tbody-option-chain');
    tbody.innerHTML = '';

    let atmStrike = sl.quotes[0] ? sl.quotes[0].strike : 0;
    let minDiff = Infinity;
    sl.quotes.forEach((q) => {
      const d = Math.abs(q.strike - sl.F);
      if (d < minDiff) {
        minDiff = d;
        atmStrike = q.strike;
      }
    });

    const rows = sl.quotes.filter((q) => {
      if (state.chainFilter === 'selected') return q.accepted;
      if (state.chainFilter === 'rejected') return !q.accepted;
      return true;
    });

    rows.forEach((q) => {
      const tr = document.createElement('tr');
      if (!q.accepted) tr.classList.add('row-rejected');
      if (q.strike === atmStrike) tr.classList.add('row-atm');

      const cIvStr = q.callIV !== null ? (q.callIV * 100).toFixed(2) + '%' : '—';
      const pIvStr = q.putIV !== null ? (q.putIV * 100).toFixed(2) + '%' : '—';
      const fitIvStr = (q.fittedIV * 100).toFixed(2) + '%';
      const resStr =
        q.residual !== null
          ? (q.residual * 100 >= 0 ? '+' : '') + (q.residual * 100).toFixed(2) + '%'
          : '—';

      const cFlag = q.callUsedLast ? ' *' : '';
      const pFlag = q.putUsedLast ? ' *' : '';

      tr.innerHTML = `
        <td>€${q.strike.toFixed(2)}</td>
        <td>${(q.spotMoneyness * 100).toFixed(1)}%</td>
        <td>€${q.callPrice.toFixed(2)}${cFlag}</td>
        <td>${q.callOI.toLocaleString('en-US')}</td>
        <td>${cIvStr}</td>
        <td>€${q.putPrice.toFixed(2)}${pFlag}</td>
        <td>${q.putOI.toLocaleString('en-US')}</td>
        <td>${pIvStr}</td>
        <td>${q.vega > 0 ? '€' + q.vega.toFixed(3) : '—'}</td>
        <td><strong>${fitIvStr}</strong></td>
        <td>${resStr}</td>
        <td>${formatStatusBadge(q.filterStatus, q.chosenSide)}</td>
      `;
      tbody.appendChild(tr);
    });
  }

  document.addEventListener('DOMContentLoaded', init);
})();
