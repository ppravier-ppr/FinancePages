# FinancePages — Bayer AG Equity Volatility Surface Workbench

An interactive pedagogical web application demonstrating **how financial software builds an equity implied volatility surface** from public market option prices on **Bayer AG (`BAYN.DE` / Eurex `BAY`, ISIN `DE000BAY0017`)**.

Designed specifically for **derivatives software support engineers** and new analysts to understand the end-to-end calculation logic, parameter sensitivities, and common production support issues.

## Key Features

1. **Real Public Bayer AG Option Data (Eurex Exchange)**
   - Uses official daily settlement prices, intraday last prints, volumes, and open interest across 10 standard maturities (`Dec 2026` through `Jun 2029`, 602 Call & Put option series).
   - Includes [`scripts/fetch_bayer_eurex.py`](scripts/fetch_bayer_eurex.py) to refresh the dataset directly from Eurex's public statistics endpoint.

2. **Interactive 3D Volatility Surface Viewer**
   - Zero-dependency HTML5 Canvas 3D renderer with orbit rotation, zoom, camera presets (*3D Skew View*, *Smile Front*, *Term Side*, *Top Map*), and vertex hover crosshairs.
   - Switch horizontal coordinates between **Strike (`€K`)**, **Spot Moneyness (`K/S`)**, and **Log-Forward Moneyness (`ln(K/F)`)**, and vertical coordinates between **Implied Volatility (`%`)** and **Total Variance (`w = σ²T`)**.
   - Toggle **3D Market Quote Pins** with vertical calibration residual stems and static arbitrage alerts.

3. **5-Stage Software Pipeline Walkthrough & Support Ticket Simulator**
   - Step-by-step interactive walkthrough of Forward Carry (`F(T)`), Quote Filtering & Wing Selection, Black-76 Newton-Raphson Inversion, Gatheral SVI / Kernel Calibration, and Butterfly/Calendar Arbitrage Scanning.
   - One-click presets reproducing classic client support tickets:
     - *Wrong Dividend / Carry (ATM Put-Call Cliff)*
     - *ITM American Put Early-Exercise Trap*
     - *Stale Intraday "Last" Prints & Tick-Dust Arbitrage*
     - *Lagged Underlying Spot Feed Desynchronization*

## Project Structure

- `index.html` — Main semantic pedagogical workbench and troubleshooting cheat-sheet
- `styles.css` — Light & Dark editorial quantitative design system (Vanilla CSS)
- `js/bayer-data.js` — Embedded Eurex Bayer AG option chain snapshot
- `js/vol-engine.js` — Black-76 implied vol solver, forward parity estimator, SVI/Kernel/Piecewise calibrator, and arbitrage scanner
- `js/surface-3d.js` — Interactive 3D volatility surface canvas renderer
- `js/charts-2d.js` — Synchronized 2D Strike Smile and Term Structure / Total Variance charts
- `js/app.js` — UI state controller, pipeline walkthrough, and support ticket presets
- `data/` — Raw structured JSON export from Eurex Exchange
- `scripts/fetch_bayer_eurex.py` — Standalone Python 3 script to pull fresh Bayer AG option statistics from Eurex

## Running Locally or on GitHub Pages

No build step or external runtime dependencies are required. Open `index.html` directly in any modern browser, serve locally with:

```bash
python3 -m http.server 8080
```

or enable **GitHub Pages** on the `main` branch (`/` root) of this repository.
