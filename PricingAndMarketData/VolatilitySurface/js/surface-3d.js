/**
 * Interactive 3D Volatility Surface Renderer (Zero-Dependency High-DPI Canvas Engine)
 *
 * Features:
 *  - Smooth turntable yaw/pitch orbit + wheel zoom + touch gestures
 *  - Back-to-front shaded surface polygons with directional lighting & mesh contours
 *  - Choice of X-axis (Strike EUR, Spot Moneyness K/S, Log-Forward Moneyness ln(K/F))
 *  - Choice of Z-axis (Implied Volatility % vs Total Implied Variance w = sigma^2 * T)
 *  - 3D Market Quote pins with vertical calibration residual stems
 *  - Highlighted ribbon for currently inspected Bayer expiration slice
 *  - Arbitrage cell highlighting (Butterfly & Calendar violations)
 *  - Live hover vertex inspector with projected floor drop-lines
 */
(function (global) {
  'use strict';

  /** Scientific perceptual color ramp: Deep Slate-Teal -> Seafoam -> Warm Sand -> Amber -> Terracotta */
  function volColorRGB(t) {
    const u = Math.max(0, Math.min(1, t));
    const stops = [
      [21, 76, 104],   // 0.00 Low vol: deep marine teal
      [34, 126, 138],  // 0.28 Mid-low: ocean cyan-teal
      [92, 168, 136],  // 0.52 Mid: sage seafoam
      [214, 174, 88],  // 0.76 High-mid: warm ochre-gold
      [209, 92, 58],   // 1.00 High skew/vol: burnt terracotta
    ];
    const scaled = u * (stops.length - 1);
    const idx = Math.min(stops.length - 2, Math.floor(scaled));
    const frac = scaled - idx;
    const c0 = stops[idx];
    const c1 = stops[idx + 1];
    return [
      Math.round(c0[0] + (c1[0] - c0[0]) * frac),
      Math.round(c0[1] + (c1[1] - c0[1]) * frac),
      Math.round(c0[2] + (c1[2] - c0[2]) * frac),
    ];
  }

  class Surface3DViewer {
    constructor(canvas, tooltipEl, options) {
      this.canvas = canvas;
      this.ctx = canvas.getContext('2d');
      this.tooltipEl = tooltipEl;
      this.options = Object.assign(
        {
          xAxisMode: 'strike', // 'strike' | 'moneyness' | 'log_moneyness'
          zAxisMode: 'iv', // 'iv' | 'variance'
          showQuotes: true,
          showWireframe: true,
          highlightArb: true,
          activeSliceIndex: 4, // Default Jun 2027
          onSelectSlice: null,
        },
        options || {}
      );

      // Camera state
      this.yaw = -0.68; // radians
      this.pitch = 0.46; // radians
      this.zoom = 1.04;
      this.isDragging = false;
      this.lastX = 0;
      this.lastY = 0;
      this.hoverScreen = null;
      this.hoveredVertex = null;
      this.surfaceData = null;
      this.projectedVertices = [];

      this._bindEvents();
    }

    setViewPreset(preset) {
      if (preset === 'isometric') {
        this.yaw = -0.68;
        this.pitch = 0.46;
        this.zoom = 1.04;
      } else if (preset === 'smile') {
        this.yaw = 0.0;
        this.pitch = 0.16;
        this.zoom = 1.08;
      } else if (preset === 'term') {
        this.yaw = -Math.PI / 2;
        this.pitch = 0.18;
        this.zoom = 1.06;
      } else if (preset === 'top') {
        this.yaw = -0.35;
        this.pitch = 1.28;
        this.zoom = 1.02;
      }
      this.render();
    }

    setOptions(patch) {
      Object.assign(this.options, patch);
      this.render();
    }

    setData(surfaceData) {
      this.surfaceData = surfaceData;
      this.render();
    }

    _bindEvents() {
      const c = this.canvas;

      c.addEventListener('mousedown', (e) => {
        this.isDragging = true;
        this.lastX = e.clientX;
        this.lastY = e.clientY;
        c.style.cursor = 'grabbing';
      });

      window.addEventListener('mouseup', () => {
        if (this.isDragging) {
          this.isDragging = false;
          c.style.cursor = 'grab';
        }
      });

      window.addEventListener('mousemove', (e) => {
        const rect = c.getBoundingClientRect();
        if (this.isDragging) {
          const dx = e.clientX - this.lastX;
          const dy = e.clientY - this.lastY;
          this.lastX = e.clientX;
          this.lastY = e.clientY;
          this.yaw += dx * 0.0085;
          this.pitch = Math.max(0.06, Math.min(1.42, this.pitch + dy * 0.0075));
          this.hoverScreen = null;
          this._hideTooltip();
          this.render();
          return;
        }

        if (
          e.clientX >= rect.left &&
          e.clientX <= rect.right &&
          e.clientY >= rect.top &&
          e.clientY <= rect.bottom
        ) {
          this.hoverScreen = {
            x: e.clientX - rect.left,
            y: e.clientY - rect.top,
            clientX: e.clientX,
            clientY: e.clientY,
          };
          this.render();
        } else if (this.hoverScreen) {
          this.hoverScreen = null;
          this._hideTooltip();
          this.render();
        }
      });

      c.addEventListener(
        'wheel',
        (e) => {
          e.preventDefault();
          const factor = e.deltaY > 0 ? 0.93 : 1.075;
          this.zoom = Math.max(0.68, Math.min(1.65, this.zoom * factor));
          this.render();
        },
        { passive: false }
      );

      // Touch orbit support
      c.addEventListener(
        'touchstart',
        (e) => {
          if (e.touches.length === 1) {
            this.isDragging = true;
            this.lastX = e.touches[0].clientX;
            this.lastY = e.touches[0].clientY;
          }
        },
        { passive: true }
      );

      c.addEventListener(
        'touchmove',
        (e) => {
          if (!this.isDragging || e.touches.length !== 1) return;
          e.preventDefault();
          const dx = e.touches[0].clientX - this.lastX;
          const dy = e.touches[0].clientY - this.lastY;
          this.lastX = e.touches[0].clientX;
          this.lastY = e.touches[0].clientY;
          this.yaw += dx * 0.009;
          this.pitch = Math.max(0.06, Math.min(1.42, this.pitch + dy * 0.008));
          this.render();
        },
        { passive: false }
      );

      c.addEventListener('touchend', () => {
        this.isDragging = false;
      });

      window.addEventListener('resize', () => this.render());
    }

    _hideTooltip() {
      if (this.tooltipEl) {
        this.tooltipEl.style.opacity = '0';
        this.tooltipEl.style.pointerEvents = 'none';
      }
    }

    _getThemePalette() {
      const cs = getComputedStyle(document.documentElement);
      const isDark = document.documentElement.getAttribute('data-theme') === 'dark';
      return {
        isDark,
        text: cs.getPropertyValue('--ink-primary').trim() || (isDark ? '#e6edf3' : '#18222c'),
        muted: cs.getPropertyValue('--ink-muted').trim() || (isDark ? '#8b98a5' : '#5c6b7a'),
        grid: isDark ? 'rgba(148, 163, 184, 0.16)' : 'rgba(24, 34, 44, 0.11)',
        axis: isDark ? 'rgba(203, 213, 225, 0.42)' : 'rgba(24, 34, 44, 0.34)',
        floorFill: isDark ? 'rgba(15, 23, 32, 0.45)' : 'rgba(241, 239, 233, 0.65)',
        wire: isDark ? 'rgba(10, 15, 22, 0.36)' : 'rgba(255, 255, 255, 0.34)',
      };
    }

    /** Project normalized box coordinates nx, ny, nz in [-1, 1] to 2D canvas coordinates */
    _project(nx, ny, nz, width, height) {
      // nx: Strike / Moneyness [-1, 1]
      // ny: Maturity T [-1, 1] (depth)
      // nz: Volatility / Variance height [-0.85, 0.85]
      const cosY = Math.cos(this.yaw);
      const sinY = Math.sin(this.yaw);
      const cosP = Math.cos(this.pitch);
      const sinP = Math.sin(this.pitch);

      // Rotate in horizontal (nx, ny) plane
      const rx = nx * cosY - ny * sinY;
      const ry = nx * sinY + ny * cosY;

      // Tilt by pitch (nz is vertical up)
      const camX = rx;
      const camY = nz * cosP - ry * sinP;
      const camZ = nz * sinP + ry * cosP; // depth towards viewer

      const fov = 4.2;
      const dist = fov / (fov - camZ * 0.55);
      const scale = Math.min(width, height) * 0.33 * this.zoom * dist;

      return {
        sx: width * 0.5 + camX * scale,
        sy: height * 0.54 - camY * scale,
        depth: camZ,
        rx,
        ry,
      };
    }

    _extractXValue(cell, spot) {
      if (this.options.xAxisMode === 'moneyness') return cell.K / spot;
      if (this.options.xAxisMode === 'log_moneyness') return cell.k;
      return cell.K;
    }

    _extractZValue(cell) {
      return this.options.zAxisMode === 'variance' ? cell.totalVar : cell.iv * 100;
    }

    render() {
      const data = this.surfaceData;
      if (!data) return;

      const rect = this.canvas.parentElement.getBoundingClientRect();
      const width = Math.max(300, Math.floor(rect.width));
      const height = Math.max(320, Math.floor(rect.height));
      const dpr = Math.min(2, window.devicePixelRatio || 1);

      if (this.canvas.width !== width * dpr || this.canvas.height !== height * dpr) {
        this.canvas.width = width * dpr;
        this.canvas.height = height * dpr;
        this.canvas.style.width = width + 'px';
        this.canvas.style.height = height + 'px';
      }

      const ctx = this.ctx;
      ctx.save();
      ctx.scale(dpr, dpr);
      ctx.clearRect(0, 0, width, height);

      const palette = this._getThemePalette();
      const S = data.config.spot;
      const mesh = data.mesh;
      const nT = mesh.length;
      const nK = mesh[0].length;

      // Compute coordinate bounds
      let xMin = Infinity;
      let xMax = -Infinity;
      let zMin = Infinity;
      let zMax = -Infinity;
      const tMin = data.gridTenors[0];
      const tMax = data.gridTenors[nT - 1];

      for (let j = 0; j < nT; j++) {
        for (let i = 0; i < nK; i++) {
          const xv = this._extractXValue(mesh[j][i], S);
          const zv = this._extractZValue(mesh[j][i]);
          if (xv < xMin) xMin = xv;
          if (xv > xMax) xMax = xv;
          if (zv < zMin) zMin = zv;
          if (zv > zMax) zMax = zv;
        }
      }

      // Pad Z slightly for visual breathing room and quote stems
      const zSpanRaw = Math.max(this.options.zAxisMode === 'variance' ? 0.04 : 4.0, zMax - zMin);
      const zFloor = Math.max(0, zMin - zSpanRaw * 0.16);
      const zCeil = zMax + zSpanRaw * 0.18;
      const xSpan = Math.max(1e-6, xMax - xMin);
      const tSpan = Math.max(1e-6, tMax - tMin);
      const zSpan = Math.max(1e-6, zCeil - zFloor);

      const normX = (x) => ((x - xMin) / xSpan) * 2 - 1;
      const normY = (t) => ((t - tMin) / tSpan) * 2 - 1;
      const normZ = (z) => ((z - zFloor) / zSpan) * 1.35 - 0.68;

      // 1. Draw Floor Plane & Reference Grid
      const floorZ = -0.68;
      const corners = [
        this._project(-1, -1, floorZ, width, height),
        this._project(1, -1, floorZ, width, height),
        this._project(1, 1, floorZ, width, height),
        this._project(-1, 1, floorZ, width, height),
      ];

      ctx.beginPath();
      ctx.moveTo(corners[0].sx, corners[0].sy);
      for (let i = 1; i < 4; i++) ctx.lineTo(corners[i].sx, corners[i].sy);
      ctx.closePath();
      ctx.fillStyle = palette.floorFill;
      ctx.fill();
      ctx.strokeStyle = palette.axis;
      ctx.lineWidth = 1;
      ctx.stroke();

      // Floor grid lines & X/Y ticks
      ctx.strokeStyle = palette.grid;
      ctx.lineWidth = 1;
      const xTicks = 5;
      for (let i = 0; i <= xTicks; i++) {
        const u = -1 + (2 * i) / xTicks;
        const p0 = this._project(u, -1, floorZ, width, height);
        const p1 = this._project(u, 1, floorZ, width, height);
        ctx.beginPath();
        ctx.moveTo(p0.sx, p0.sy);
        ctx.lineTo(p1.sx, p1.sy);
        ctx.stroke();
      }
      const yTicks = 5;
      for (let j = 0; j <= yTicks; j++) {
        const v = -1 + (2 * j) / yTicks;
        const p0 = this._project(-1, v, floorZ, width, height);
        const p1 = this._project(1, v, floorZ, width, height);
        ctx.beginPath();
        ctx.moveTo(p0.sx, p0.sy);
        ctx.lineTo(p1.sx, p1.sy);
        ctx.stroke();
      }

      // Back vertical Z-axis wall & ticks (choose furthest corner so surface never occludes axis)
      const cornerCandidates = [
        [-1, -1],
        [1, -1],
        [1, 1],
        [-1, 1],
      ];
      let backCorner = cornerCandidates[0];
      let minCornerDepth = Infinity;
      for (let i = 0; i < cornerCandidates.length; i++) {
        const pr = this._project(cornerCandidates[i][0], cornerCandidates[i][1], 0, width, height);
        if (pr.depth < minCornerDepth) {
          minCornerDepth = pr.depth;
          backCorner = cornerCandidates[i];
        }
      }

      // Pick left-most corner for clean Z-scale labels
      let zAxisCorner = cornerCandidates[0];
      let minScreenX = Infinity;
      for (let i = 0; i < cornerCandidates.length; i++) {
        const pr = this._project(cornerCandidates[i][0], cornerCandidates[i][1], 0, width, height);
        if (pr.sx < minScreenX) {
          minScreenX = pr.sx;
          zAxisCorner = cornerCandidates[i];
        }
      }

      const zBot = this._project(zAxisCorner[0], zAxisCorner[1], floorZ, width, height);
      const zTop = this._project(zAxisCorner[0], zAxisCorner[1], 0.67, width, height);
      ctx.beginPath();
      ctx.moveTo(zBot.sx, zBot.sy);
      ctx.lineTo(zTop.sx, zTop.sy);
      ctx.strokeStyle = palette.axis;
      ctx.lineWidth = 1.2;
      ctx.stroke();

      ctx.font = '500 11px "JetBrains Mono", monospace';
      ctx.fillStyle = palette.muted;
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      const zTickCount = 4;
      for (let k = 0; k <= zTickCount; k++) {
        const val = zFloor + (k / zTickCount) * zSpan;
        const nz = normZ(val);
        const pt = this._project(zAxisCorner[0], zAxisCorner[1], nz, width, height);
        ctx.beginPath();
        ctx.moveTo(pt.sx - 4, pt.sy);
        ctx.lineTo(pt.sx, pt.sy);
        ctx.strokeStyle = palette.axis;
        ctx.stroke();
        const label =
          this.options.zAxisMode === 'variance' ? val.toFixed(2) : val.toFixed(0) + '%';
        ctx.fillText(label, pt.sx - 7, pt.sy);
      }

      // Spot ATM reference line on floor
      const spotXVal =
        this.options.xAxisMode === 'moneyness'
          ? 1.0
          : this.options.xAxisMode === 'log_moneyness'
          ? 0.0
          : S;
      if (spotXVal >= xMin && spotXVal <= xMax) {
        const nxSpot = normX(spotXVal);
        const sp0 = this._project(nxSpot, -1, floorZ, width, height);
        const sp1 = this._project(nxSpot, 1, floorZ, width, height);
        ctx.save();
        ctx.setLineDash([4, 4]);
        ctx.strokeStyle = palette.isDark ? 'rgba(56, 189, 248, 0.5)' : 'rgba(13, 110, 128, 0.55)';
        ctx.lineWidth = 1.3;
        ctx.beginPath();
        ctx.moveTo(sp0.sx, sp0.sy);
        ctx.lineTo(sp1.sx, sp1.sy);
        ctx.stroke();
        ctx.restore();
      }

      // 2. Project all 3D Surface Vertices
      const projGrid = [];
      const flatVerts = [];
      for (let j = 0; j < nT; j++) {
        const row = [];
        for (let i = 0; i < nK; i++) {
          const cell = mesh[j][i];
          const xv = this._extractXValue(cell, S);
          const zv = this._extractZValue(cell);
          const nx = normX(xv);
          const ny = normY(cell.T);
          const nz = normZ(zv);
          const p = this._project(nx, ny, nz, width, height);
          const vObj = {
            i,
            j,
            cell,
            xv,
            zv,
            nx,
            ny,
            nz,
            sx: p.sx,
            sy: p.sy,
            depth: p.depth,
          };
          row.push(vObj);
          flatVerts.push(vObj);
        }
        projGrid.push(row);
      }
      this.projectedVertices = flatVerts;

      // 3. Build Quads + Market Quote Pins in a unified depth-sorted Painter's queue
      const drawItems = [];

      for (let j = 0; j < nT - 1; j++) {
        for (let i = 0; i < nK - 1; i++) {
          const v00 = projGrid[j][i];
          const v10 = projGrid[j][i + 1];
          const v11 = projGrid[j + 1][i + 1];
          const v01 = projGrid[j + 1][i];

          const avgDepth = 0.25 * (v00.depth + v10.depth + v11.depth + v01.depth);
          const avgZ = 0.25 * (v00.zv + v10.zv + v11.zv + v01.zv);

          // Approximate surface normal in normalized 3D box for subtle directional shading
          const ux = v10.nx - v00.nx;
          const uy = v10.ny - v00.ny;
          const uz = v10.nz - v00.nz;
          const vx = v01.nx - v00.nx;
          const vy = v01.ny - v00.ny;
          const vz = v01.nz - v00.nz;
          let nxN = uy * vz - uz * vy;
          let nyN = uz * vx - ux * vz;
          let nzN = ux * vy - uy * vx;
          const nLen = Math.hypot(nxN, nyN, nzN) || 1;
          nxN /= nLen;
          nyN /= nLen;
          nzN /= nLen;
          if (nzN < 0) {
            nxN = -nxN;
            nyN = -nyN;
            nzN = -nzN;
          }
          // Directional light from (-0.45, -0.35, 0.82)
          const lightDot = Math.max(0, -0.45 * nxN - 0.35 * nyN + 0.82 * nzN);
          const shade = 0.78 + 0.34 * lightDot;

          const hasArb =
            this.options.highlightArb &&
            (v00.cell.butterflyArb ||
              v10.cell.butterflyArb ||
              v11.cell.butterflyArb ||
              v01.cell.butterflyArb ||
              v00.cell.calendarArb ||
              v01.cell.calendarArb);

          drawItems.push({
            type: 'quad',
            depth: avgDepth,
            v00,
            v10,
            v11,
            v01,
            colorNorm: (avgZ - zMin) / Math.max(1e-5, zMax - zMin),
            shade,
            hasArb,
          });
        }
      }

      // Add 3D Market Quote Pins if enabled
      if (this.options.showQuotes) {
        for (let si = 0; si < data.slices.length; si++) {
          const sl = data.slices[si];
          if (sl.T < tMin - 0.01 || sl.T > tMax + 0.05) continue;
          const ny = normY(Math.min(tMax, Math.max(tMin, sl.T)));
          const isActiveSlice = si === this.options.activeSliceIndex;

          for (let qi = 0; qi < sl.selectedPoints.length; qi++) {
            const pt = sl.selectedPoints[qi];
            const xv =
              this.options.xAxisMode === 'moneyness'
                ? pt.strike / S
                : this.options.xAxisMode === 'log_moneyness'
                ? pt.k
                : pt.strike;
            if (xv < xMin || xv > xMax) continue;

            const mktZ =
              this.options.zAxisMode === 'variance' ? pt.iv * pt.iv * sl.T : pt.iv * 100;
            const fitZ =
              this.options.zAxisMode === 'variance'
                ? pt.fittedIV * pt.fittedIV * sl.T
                : pt.fittedIV * 100;

            const nx = normX(xv);
            const pMkt = this._project(nx, ny, normZ(mktZ), width, height);
            const pFit = this._project(nx, ny, normZ(fitZ), width, height);

            drawItems.push({
              type: 'quote',
              depth: pMkt.depth + 0.012, // slightly bias forward when right on surface
              pMkt,
              pFit,
              pt,
              sliceLabel: sl.label,
              isActiveSlice,
            });
          }
        }
      }

      // Sort back-to-front
      drawItems.sort((a, b) => a.depth - b.depth);

      // 4. Render Painter's Queue
      for (let d = 0; d < drawItems.length; d++) {
        const item = drawItems[d];
        if (item.type === 'quad') {
          let r, g, b;
          if (item.hasArb) {
            r = 218;
            g = 56;
            b = 62;
          } else {
            const base = volColorRGB(item.colorNorm);
            r = Math.min(255, Math.round(base[0] * item.shade));
            g = Math.min(255, Math.round(base[1] * item.shade));
            b = Math.min(255, Math.round(base[2] * item.shade));
          }

          ctx.beginPath();
          ctx.moveTo(item.v00.sx, item.v00.sy);
          ctx.lineTo(item.v10.sx, item.v10.sy);
          ctx.lineTo(item.v11.sx, item.v11.sy);
          ctx.lineTo(item.v01.sx, item.v01.sy);
          ctx.closePath();

          ctx.fillStyle = `rgba(${r}, ${g}, ${b}, 0.91)`;
          ctx.fill();

          if (this.options.showWireframe) {
            ctx.strokeStyle = palette.wire;
            ctx.lineWidth = 0.65;
            ctx.stroke();
          }
        } else if (item.type === 'quote') {
          const absResPts = Math.abs(item.pt.residual || 0) * 100;
          const stemColor =
            absResPts > 1.2
              ? 'rgba(220, 68, 55, 0.85)'
              : item.isActiveSlice
              ? 'rgba(255, 255, 255, 0.9)'
              : palette.isDark
              ? 'rgba(226, 232, 240, 0.55)'
              : 'rgba(15, 23, 42, 0.45)';

          // Residual stem between surface & raw market quote
          ctx.beginPath();
          ctx.moveTo(item.pFit.sx, item.pFit.sy);
          ctx.lineTo(item.pMkt.sx, item.pMkt.sy);
          ctx.strokeStyle = stemColor;
          ctx.lineWidth = item.isActiveSlice ? 1.5 : 1.0;
          ctx.stroke();

          // Quote dot
          const radius = item.isActiveSlice ? 3.6 : 2.4;
          ctx.beginPath();
          ctx.arc(item.pMkt.sx, item.pMkt.sy, radius, 0, Math.PI * 2);
          ctx.fillStyle =
            absResPts > 1.2
              ? '#ef4444'
              : item.isActiveSlice
              ? '#f59e0b'
              : palette.isDark
              ? '#f8fafc'
              : '#0f172a';
          ctx.fill();
          if (item.isActiveSlice) {
            ctx.strokeStyle = '#0f172a';
            ctx.lineWidth = 1;
            ctx.stroke();
          }
        }
      }

      // 5. Highlight Active Maturity Ribbon on the 3D Surface
      const activeSlice = data.slices[this.options.activeSliceIndex];
      if (activeSlice && activeSlice.T >= tMin - 0.02 && activeSlice.T <= tMax + 0.05) {
        const nySlice = normY(Math.min(tMax, Math.max(tMin, activeSlice.T)));
        ctx.beginPath();
        let started = false;
        for (let i = 0; i < nK; i++) {
          const K = data.gridStrikes[i];
          const surfVal = data.evaluateSurface(K, activeSlice.T);
          const cellLike = {
            K,
            k: surfVal.k,
            iv: surfVal.iv,
            totalVar: surfVal.totalVar,
          };
          const xv = this._extractXValue(cellLike, S);
          const zv = this._extractZValue(cellLike);
          if (xv < xMin || xv > xMax) continue;
          const pt = this._project(normX(xv), nySlice, normZ(zv), width, height);
          if (!started) {
            ctx.moveTo(pt.sx, pt.sy);
            started = true;
          } else {
            ctx.lineTo(pt.sx, pt.sy);
          }
        }
        ctx.strokeStyle = '#f59e0b';
        ctx.lineWidth = 2.8;
        ctx.stroke();
      }

      // 6. Front Edge Axis Labels (Strike/Moneyness & Maturity T)
      this._drawAxisLabels(ctx, width, height, floorZ, xMin, xMax, tMin, tMax, palette);

      // 7. Hover Nearest Vertex & Crosshair
      if (this.hoverScreen && !this.isDragging) {
        let bestV = null;
        let bestDist = 26; // px snap threshold
        for (let i = 0; i < flatVerts.length; i++) {
          const v = flatVerts[i];
          const d = Math.hypot(v.sx - this.hoverScreen.x, v.sy - this.hoverScreen.y);
          if (d < bestDist) {
            bestDist = d;
            bestV = v;
          }
        }
        this.hoveredVertex = bestV;

        if (bestV) {
          const pFloor = this._project(bestV.nx, bestV.ny, floorZ, width, height);
          ctx.save();
          ctx.setLineDash([3, 3]);
          ctx.strokeStyle = palette.isDark ? '#38bdf8' : '#0f766e';
          ctx.lineWidth = 1.4;
          ctx.beginPath();
          ctx.moveTo(bestV.sx, bestV.sy);
          ctx.lineTo(pFloor.sx, pFloor.sy);
          ctx.stroke();
          ctx.restore();

          ctx.beginPath();
          ctx.arc(bestV.sx, bestV.sy, 5, 0, Math.PI * 2);
          ctx.fillStyle = '#f59e0b';
          ctx.fill();
          ctx.strokeStyle = '#ffffff';
          ctx.lineWidth = 1.6;
          ctx.stroke();

          this._updateTooltip(bestV, this.hoverScreen, rect);
        } else {
          this._hideTooltip();
        }
      }

      ctx.restore();
    }

    _drawAxisLabels(ctx, width, height, floorZ, xMin, xMax, tMin, tMax, palette) {
      ctx.font = '500 11px "JetBrains Mono", monospace';
      ctx.fillStyle = palette.muted;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';

      // Choose visible front Y edge for X-axis labels
      const frontYEdge =
        this._project(0, -1, floorZ, width, height).sy >
        this._project(0, 1, floorZ, width, height).sy
          ? -1
          : 1;

      const xStepCount = 4;
      for (let i = 0; i <= xStepCount; i++) {
        const u = i / xStepCount;
        const val = xMin + u * (xMax - xMin);
        const nx = -1 + 2 * u;
        const p = this._project(nx, frontYEdge, floorZ, width, height);
        let txt;
        if (this.options.xAxisMode === 'strike') txt = '€' + val.toFixed(0);
        else if (this.options.xAxisMode === 'moneyness') txt = (val * 100).toFixed(0) + '%';
        else txt = (val >= 0 ? '+' : '') + val.toFixed(2);
        ctx.fillText(txt, p.sx, p.sy + 6);
      }

      // Choose visible front X edge for Maturity T labels
      const frontXEdge =
        this._project(-1, 0, floorZ, width, height).sx >
        this._project(1, 0, floorZ, width, height).sx
          ? -1
          : 1;

      const tenorStops = [0.1, 0.5, 1.0, 1.75, 2.5];
      ctx.textAlign = frontXEdge > 0 ? 'left' : 'right';
      const offsetX = frontXEdge > 0 ? 8 : -8;
      for (let j = 0; j < tenorStops.length; j++) {
        const tv = tenorStops[j];
        if (tv < tMin || tv > tMax) continue;
        const ny = ((tv - tMin) / (tMax - tMin)) * 2 - 1;
        const p = this._project(frontXEdge, ny, floorZ, width, height);
        ctx.fillText(tv.toFixed(1) + 'y', p.sx + offsetX, p.sy + 2);
      }

      // Axis titles in corners
      ctx.font = '600 11px "Plus Jakarta Sans", system-ui, sans-serif';
      ctx.fillStyle = palette.text;
      const pMidX = this._project(0, frontYEdge, floorZ, width, height);
      const xTitle =
        this.options.xAxisMode === 'strike'
          ? 'Strike Price K (€)'
          : this.options.xAxisMode === 'moneyness'
          ? 'Spot Moneyness (K / S)'
          : 'Log-Forward Moneyness ln(K / F)';
      ctx.textAlign = 'center';
      ctx.fillText(xTitle, pMidX.sx, pMidX.sy + 22);

      const pMidY = this._project(frontXEdge, 0, floorZ, width, height);
      ctx.textAlign = frontXEdge > 0 ? 'left' : 'right';
      ctx.fillText('Maturity T (Years)', pMidY.sx + (frontXEdge > 0 ? 28 : -28), pMidY.sy + 18);
    }

    _updateTooltip(v, hoverScreen, rect) {
      if (!this.tooltipEl) return;
      const c = v.cell;
      const arbBadge =
        c.butterflyArb || c.calendarArb
          ? `<div class="tt-arb">${
              c.butterflyArb ? 'Butterfly Convexity Warning' : 'Calendar Variance Warning'
            }</div>`
          : '';

      this.tooltipEl.innerHTML = `
        <div class="tt-head">Surface Grid Node</div>
        <div class="tt-row"><span>Strike (K)</span><strong>€${c.K.toFixed(2)} (${(
        c.spotMoneyness * 100
      ).toFixed(1)}%)</strong></div>
        <div class="tt-row"><span>Maturity (T)</span><strong>${c.T.toFixed(2)} yrs (${Math.round(
        c.T * 365.25
      )}d)</strong></div>
        <div class="tt-row"><span>Forward F(T)</span><strong>€${c.F.toFixed(2)} (k=${
        c.k >= 0 ? '+' : ''
      }${c.k.toFixed(3)})</strong></div>
        <div class="tt-row"><span>Implied Vol σ</span><strong>${(c.iv * 100).toFixed(
          2
        )}%</strong></div>
        <div class="tt-row"><span>Total Var w=σ²T</span><strong>${c.totalVar.toFixed(
          4
        )}</strong></div>
        ${arbBadge}
      `;

      const left = Math.min(rect.width - 225, Math.max(10, hoverScreen.x + 14));
      const top = Math.min(rect.height - 145, Math.max(10, hoverScreen.y - 24));
      this.tooltipEl.style.transform = `translate(${left}px, ${top}px)`;
      this.tooltipEl.style.opacity = '1';
    }
  }

  global.Surface3DViewer = Surface3DViewer;
})(window);
