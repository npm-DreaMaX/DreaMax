/* Small SVG chart kit for the training report (no dependencies).
   Charts.line(host, {series:[{name, color, x:[], y:[], lo?:[], hi?:[]}], xMode, smoothing, log, refs:[{y,label,color?}],
                      fmt, xFmt, integerX, yMin, yMax, height, legend, emptyText})
   Charts.bars(host, {labels:[], values:[], color, fmt, height})
   Crosshairs are shared between charts with the same xMode. */
(function () {
  "use strict";
  const NS = "http://www.w3.org/2000/svg";
  const listeners = new Set();
  const css = (v) => getComputedStyle(document.documentElement).getPropertyValue(v).trim();
  const svgEl = (tag, attrs, text) => { const e = document.createElementNS(NS, tag); for (const k in attrs) e.setAttribute(k, attrs[k]); if (text != null) e.textContent = text; return e; };
  const palette = () => [1, 2, 3, 4, 5, 6, 7, 8].map((i) => css(`--s${i}`));

  function ema(ys, a) {                       // bias-corrected EMA, as in TensorBoard / W&B; nulls pass through
    if (!a) return ys.slice();
    const out = []; let m = 0, w = 0;
    for (const y of ys) { if (y == null || !isFinite(y)) { out.push(null); continue; } m = a * m + (1 - a) * y; w = a * w + (1 - a); out.push(m / w); }
    return out;
  }
  function niceTicks(lo, hi, n) {
    if (!(hi > lo)) return [lo];
    const span = hi - lo, mag = Math.pow(10, Math.floor(Math.log10(span / n)));
    const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => span / s <= n) || 10 * mag;
    const out = []; for (let v = Math.ceil(lo / step) * step; v <= hi + 1e-12; v += step) out.push(+v.toPrecision(12));
    return out;
  }
  const legendHTML = (series) => `<div class="legend">${series.map((s) => `<span><i style="background:${s.color}"></i>${s.name}</span>`).join("")}</div>`;

  function line(host, opt) {
    host.innerHTML = "";
    const series = (opt.series || []).map((s, i) => ({ ...s, color: s.color || palette()[i % 8], ys: ema(s.y, opt.smoothing || 0) }));
    if (opt.legend !== false && series.length > 1) host.insertAdjacentHTML("beforeend", legendHTML(series));
    const W = Math.max(240, host.clientWidth || 360), H = opt.height || 170;
    const T = 12, B = 24; let R = 12, L = 44;
    const tf = opt.log ? (v) => (v > 0 ? Math.log10(v) : null) : (v) => v;
    const pts = series.flatMap((s) => s.x.map((x, i) => [x, s.ys[i]])).filter((p) => p[1] != null && isFinite(p[1]) && tf(p[1]) != null);
    const refs = (opt.refs || []).filter((r) => r.y != null);
    if (!pts.length) {
      host.insertAdjacentHTML("beforeend", `<div class="nodata" style="height:${H}px">${opt.emptyText || "no data yet"}</div>`);
      return;
    }
    const xs = pts.map((p) => p[0]);
    const ys = pts.map((p) => tf(p[1]));
    for (const s of series) for (const arr of [s.lo, s.hi, opt.smoothing ? s.y : null]) if (arr) for (const v of arr) if (v != null && tf(v) != null) ys.push(tf(v));
    for (const r of refs) ys.push(tf(r.y));
    let x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
    if (opt.yMin != null && !opt.log) y0 = Math.min(y0, opt.yMin);
    if (opt.yMax != null && !opt.log) y1 = Math.max(y1, opt.yMax);
    if (opt.xMin != null) x0 = Math.min(x0, opt.xMin);
    if (opt.xMax != null) x1 = Math.max(x1, opt.xMax);
    if (x1 === x0) { x0 -= 1; x1 += 1; }
    if (y1 === y0) { if (y0 >= 0 && !opt.log) { y0 = 0; y1 = y1 > 0 ? y1 * 1.25 : (opt.flatMax || 1); } else { const d = Math.abs(y0) * 0.1 || 1; y0 -= d; y1 += d; } }
    const pad = (y1 - y0) * 0.07; y1 += pad; if (!(opt.yMin != null && y0 >= opt.yMin && !opt.log && y0 === opt.yMin)) y0 -= pad;
    const fmt = opt.fmt || ((v) => String(+v.toPrecision(3)));
    const yt = niceTicks(y0, y1, 4), yLab = (t) => fmt(opt.log ? Math.pow(10, t) : t);
    L = Math.max(34, Math.min(84, 12 + Math.max(...yt.map((t) => yLab(t).length)) * 6.2));
    const direct = series.length > 1 && series.length <= 4;              // end-of-line labels (relief for low-contrast hues)
    if (direct) R = 52;
    const X = (x) => L + ((x - x0) / (x1 - x0)) * (W - L - R), Y = (y) => T + (1 - (y - y0) / (y1 - y0)) * (H - T - B);
    const svg = svgEl("svg", { width: W, height: H, viewBox: `0 0 ${W} ${H}`, class: "chart", role: "img" });
    const grid = css("--grid"), ink2 = css("--ink-2"), axis = css("--axis");
    const seenY = new Set();
    for (const t of yt) {
      const lab = yLab(t); if (seenY.has(lab)) continue; seenY.add(lab);
      svg.appendChild(svgEl("line", { x1: L, x2: W - R, y1: Y(t), y2: Y(t), stroke: grid }));
      svg.appendChild(svgEl("text", { x: L - 6, y: Y(t) + 3.5, "text-anchor": "end", fill: ink2, class: "tick" }, lab));
    }
    svg.appendChild(svgEl("line", { x1: L, x2: W - R, y1: H - B, y2: H - B, stroke: axis }));
    let xt = niceTicks(x0, x1, Math.max(2, Math.floor((W - L - R) / 80)));
    if (opt.integerX) { xt = [...new Set(xt.map(Math.round))].filter((t) => t >= x0 - 1e-9 && t <= x1 + 1e-9); if (!xt.length) xt = [Math.round(x0)]; }
    if (opt.xTicks) xt = opt.xTicks;                                    // explicit tick positions (categorical axes)
    const seenX = new Set();
    for (const t of xt) {
      const lab = (opt.xFmt || String)(t); if (seenX.has(lab)) continue; seenX.add(lab);
      const px = X(t), anchor = px < L + 14 ? "start" : px > W - R - 14 ? "end" : "middle";
      svg.appendChild(svgEl("text", { x: px, y: H - 7, "text-anchor": anchor, fill: ink2, class: "tick" }, lab));
    }
    for (const r of refs) {
      const yy = Y(tf(r.y)), c = r.color || css("--ref");
      svg.appendChild(svgEl("line", { x1: L, x2: W - R, y1: yy, y2: yy, stroke: c, "stroke-dasharray": "5 4", "stroke-width": 1.2 }));
      svg.appendChild(svgEl("text", { x: L + 4, y: yy - 4, "text-anchor": "start", fill: ink2, class: "tick ref-label" }, r.label || ""));
    }
    const path = (xsA, ysA) => { let d = "", pen = false; xsA.forEach((x, i) => { const v = ysA[i] == null ? null : tf(ysA[i]); if (v == null || !isFinite(v)) { pen = false; return; } d += (pen ? "L" : "M") + X(x).toFixed(1) + "," + Y(v).toFixed(1); pen = true; }); return d; };
    const surface = css("--surface");
    for (const s of series) {
      const n = s.ys.filter((v) => v != null).length;
      if (s.lo && s.hi) s.x.forEach((x, i) => {                         // 95% interval whiskers
        if (s.lo[i] == null || s.hi[i] == null) return;
        const px = X(x);
        svg.appendChild(svgEl("line", { x1: px, x2: px, y1: Y(tf(s.lo[i])), y2: Y(tf(s.hi[i])), stroke: s.color, "stroke-width": 1.5, "stroke-opacity": 0.55 }));
      });
      if (opt.smoothing && n > 2) svg.appendChild(svgEl("path", { d: path(s.x, s.y), fill: "none", stroke: s.color, "stroke-opacity": 0.25, "stroke-width": 1 }));
      if (n >= 2) svg.appendChild(svgEl("path", { d: path(s.x, s.ys), fill: "none", stroke: s.color, "stroke-width": 2, "stroke-linejoin": "round", "stroke-linecap": "round" }));
      if (n <= 24) s.x.forEach((x, i) => { const v = s.ys[i]; if (v != null && tf(v) != null) svg.appendChild(svgEl("circle", { cx: X(x), cy: Y(tf(v)), r: 4, fill: s.color, stroke: surface, "stroke-width": 2 })); });
    }
    if (direct) {                                                       // end labels, nudged apart vertically
      const ends = series.map((s) => { for (let i = s.x.length - 1; i >= 0; i--) if (s.ys[i] != null && tf(s.ys[i]) != null) return { s, y: Y(tf(s.ys[i])), v: s.ys[i] }; return null; }).filter(Boolean).sort((a, b) => a.y - b.y);
      for (let i = 1; i < ends.length; i++) if (ends[i].y - ends[i - 1].y < 12) ends[i].y = ends[i - 1].y + 12;
      const floor = H - B - 2;                                          // keep inside the plot: push back up from the bottom
      for (let i = ends.length - 1; i >= 0; i--) { const cap = i === ends.length - 1 ? floor : ends[i + 1].y - 12; if (ends[i].y > cap) ends[i].y = cap; }
      for (const e of ends) svg.appendChild(svgEl("text", { x: W - R + 6, y: e.y + 3.5, fill: ink2, class: "tick end-label" }, fmt(e.v)));
    }
    if (pts.length === series.length && opt.sparseNote !== false) svg.appendChild(svgEl("text", { x: (L + W - R) / 2, y: T + 10, "text-anchor": "middle", fill: ink2, class: "tick" }, "1 point so far"));
    const cross = svgEl("line", { y1: T, y2: H - B, stroke: ink2, "stroke-opacity": 0, "stroke-width": 1 });
    svg.appendChild(cross);
    const wrap = document.createElement("div"); wrap.className = "plot"; wrap.appendChild(svg); host.appendChild(wrap);
    const tip = document.createElement("div"); tip.className = "tip hidden"; wrap.appendChild(tip);
    const nearest = (xv) => series.map((s) => { let bi = -1, bd = Infinity; s.x.forEach((x, i) => { if (s.ys[i] == null) return; const d = Math.abs(x - xv); if (d < bd) { bd = d; bi = i; } }); return bi < 0 ? null : { s, i: bi }; }).filter(Boolean);
    const show = (xv, local) => {
      if (xv == null || xv < x0 - (x1 - x0) * 0.02 || xv > x1 + (x1 - x0) * 0.02) { cross.setAttribute("stroke-opacity", 0); tip.classList.add("hidden"); return; }
      const hits = nearest(xv); if (!hits.length) return;
      const hx = hits.reduce((b, h) => (Math.abs(h.s.x[h.i] - xv) < Math.abs(b - xv) ? h.s.x[h.i] : b), hits[0].s.x[hits[0].i]);
      cross.setAttribute("x1", X(hx)); cross.setAttribute("x2", X(hx)); cross.setAttribute("stroke-opacity", 0.5);
      if (!local) { tip.classList.add("hidden"); return; }
      const rows = hits.filter(({ s, i }) => s.x[i] === hx);
      tip.innerHTML = `<div class="tip-x">${opt.xLabel || "step"} ${(opt.xFmt || String)(hx)}</div>` + rows.map(({ s, i }) =>
        `<div><i style="background:${s.color}"></i>${s.name ? s.name + " " : ""}<b>${fmt(s.ys[i])}</b>${s.lo && s.lo[i] != null ? ` <span class="muted">[${fmt(s.lo[i])}, ${fmt(s.hi[i])}]</span>` : ""}${opt.smoothing && s.y[i] != null && s.y[i] !== s.ys[i] ? ` <span class="muted">raw ${fmt(s.y[i])}</span>` : ""}</div>`).join("");
      tip.classList.remove("hidden");
      tip.style.left = (X(hx) + 14 + 190 > W ? X(hx) - 204 : X(hx) + 14) + "px"; tip.style.top = "6px";
    };
    const me = { mode: opt.xMode, show };
    listeners.add(me);
    svg.addEventListener("mousemove", (ev) => { const r = svg.getBoundingClientRect(), xv = x0 + ((ev.clientX - r.left - L) / (W - L - R)) * (x1 - x0); for (const l of listeners) if (l.mode === opt.xMode) l.show(xv, l === me); });
    svg.addEventListener("mouseleave", () => { for (const l of listeners) l.show(null, false); });
    host._dispose = () => listeners.delete(me);
  }

  function bars(host, opt) {                                             // single-series bar chart (one hue, rounded data end)
    host.innerHTML = "";
    const W = Math.max(240, host.clientWidth || 360), H = opt.height || 170, T = 12, B = 24, R = 8;
    const vals = opt.values.map((v) => (v == null ? 0 : v)), vmax = Math.max(...vals, 1e-9);
    if (!opt.values.some((v) => v != null)) { host.insertAdjacentHTML("beforeend", `<div class="nodata" style="height:${H}px">${opt.emptyText || "no data yet"}</div>`); return; }
    const fmt = opt.fmt || String, yt = niceTicks(0, vmax * 1.08, 4);
    const L = Math.max(34, 12 + Math.max(...yt.map((t) => fmt(t).length)) * 6.2), y1 = Math.max(vmax * 1.08, yt[yt.length - 1]);
    const Y = (v) => T + (1 - v / y1) * (H - T - B), bw = (W - L - R) / vals.length;
    const svg = svgEl("svg", { width: W, height: H, viewBox: `0 0 ${W} ${H}`, class: "chart", role: "img" });
    const ink2 = css("--ink-2");
    for (const t of yt) { svg.appendChild(svgEl("line", { x1: L, x2: W - R, y1: Y(t), y2: Y(t), stroke: css("--grid") })); svg.appendChild(svgEl("text", { x: L - 6, y: Y(t) + 3.5, "text-anchor": "end", fill: ink2, class: "tick" }, fmt(t))); }
    const wrap = document.createElement("div"); wrap.className = "plot";
    const tip = document.createElement("div"); tip.className = "tip hidden";
    vals.forEach((v, i) => {
      const x = L + i * bw + 1, w = Math.max(2, bw - 2), y = Y(v), h = H - B - y, r = Math.min(4, w / 2, h);
      const d = h <= 0 ? "" : `M${x},${H - B}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${H - B}Z`;
      if (d) svg.appendChild(svgEl("path", { d, fill: opt.color || palette()[0] }));
      const hit = svgEl("rect", { x: L + i * bw, y: T, width: bw, height: H - T - B, fill: "transparent" });
      hit.addEventListener("mouseenter", () => { tip.innerHTML = `<div class="tip-x">${opt.labels[i]}</div><b>${fmt(opt.values[i] ?? 0)}</b>`; tip.classList.remove("hidden"); tip.style.left = Math.min(W - 120, x + w + 6) + "px"; tip.style.top = "6px"; });
      hit.addEventListener("mouseleave", () => tip.classList.add("hidden"));
      svg.appendChild(hit);
      svg.appendChild(svgEl("text", { x: x + w / 2, y: H - 7, "text-anchor": "middle", fill: ink2, class: "tick" }, opt.labels[i]));
    });
    svg.appendChild(svgEl("line", { x1: L, x2: W - R, y1: H - B, y2: H - B, stroke: css("--axis") }));
    wrap.appendChild(svg); wrap.appendChild(tip); host.appendChild(wrap);
  }

  function dispose(host) { if (host && host._dispose) host._dispose(); }
  window.Charts = { line, bars, ema, palette, dispose };
})();
