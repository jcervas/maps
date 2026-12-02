/* SVG out of the map, for Download SVG (the user, November 30: "download
 * the map extent as a svg with an option to include the legend").
 *
 * Two pieces. svgPath() is a path context for d3.geoPath that writes SVG
 * path data rounded to a tenth of a pixel, in relative steps, dropping steps
 * that round to nothing: a national county map is thousands of shapes, and
 * most of their vertices collapse to a few pixels at that zoom. createSvgCtx()
 * is a stand-in for a canvas 2D context, enough of one for what the map
 * draws in screen pixels over its layers (labels, circles, arrows, the
 * legend): each fill, stroke and text becomes an element, grouped under the
 * names the caller gives (svgGroup), so the file comes apart cleanly in an
 * editor. Colors are written as literal hex, never CSS variables; a canvas
 * pattern made from a small tile (hatching, dots) becomes an SVG pattern
 * holding that tile as an image.
 */

export const FONT_STACK = "'Libre Franklin', 'Franklin Gothic Medium', 'Franklin Gothic', Helvetica, Arial, sans-serif";
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

/** A tenth of a pixel as a short number: 12 -> "1.2", -3 -> "-.3", 40 -> "4". */
function tenth(n) {
  if (n === 0) return "0";
  const neg = n < 0, a = Math.abs(n);
  const i = Math.floor(a / 10), f = a % 10;
  const s = f ? `${i || ""}.${f}` : String(i);
  return neg ? `-${s}` : s;
}
function pair(a, b) {
  const x = tenth(a), y = tenth(b);
  return y[0] === "-" ? x + y : `${x},${y}`;
}

/** A d3.geoPath context writing rounded SVG path data; .done() returns it. */
export function svgPath(m = null) {
  let out = [], cx = 0, cy = 0, sx = 0, sy = 0, last = "";
  const tx = m ? (x, y) => [m.a * x + m.c * y + m.e, m.b * x + m.d * y + m.f] : (x, y) => [x, y];
  const T = (v) => Math.round(v * 10);
  const ctx = {
    moveTo(x, y) {
      [x, y] = tx(x, y);
      const X = T(x), Y = T(y);
      out.push(`M${pair(X, Y)}`);
      cx = sx = X; cy = sy = Y; last = "M";
    },
    lineTo(x, y) {
      [x, y] = tx(x, y);
      const X = T(x), Y = T(y);
      const dx = X - cx, dy = Y - cy;
      if (!dx && !dy) return;
      const p = pair(dx, dy);
      if (last === "l") out.push(p[0] === "-" ? p : ` ${p}`);
      else out.push(`l${p}`);
      cx = X; cy = Y; last = "l";
    },
    closePath() {
      if (last === "z") return;
      out.push("z"); cx = sx; cy = sy; last = "z";
    },
    arc(x, y, r, a0 = 0, a1 = 2 * Math.PI, ccw = false) {
      const sc = m ? Math.hypot(m.a, m.b) : 1;
      [x, y] = tx(x, y);
      r *= sc;
      const full = Math.abs(a1 - a0) >= 2 * Math.PI - 1e-6;
      const p0 = [x + r * Math.cos(a0), y + r * Math.sin(a0)];
      const R = (Math.round(r * 10) / 10) || 0.1;
      const abs = (px, py) => `${(Math.round(px * 10) / 10)},${(Math.round(py * 10) / 10)}`;
      if (out.length && last !== "z" && last !== "") out.push(`L${abs(p0[0], p0[1])}`);
      else out.push(`M${abs(p0[0], p0[1])}`);
      if (full) {
        const mid = [x - r * Math.cos(a0), y - r * Math.sin(a0)];
        out.push(`A${R},${R} 0 1 1 ${abs(mid[0], mid[1])}A${R},${R} 0 1 1 ${abs(p0[0], p0[1])}`);
        cx = T(p0[0]); cy = T(p0[1]);
      } else {
        const p1 = [x + r * Math.cos(a1), y + r * Math.sin(a1)];
        let sweep = a1 - a0;
        if (ccw) sweep = -((2 * Math.PI - (a1 - a0)) % (2 * Math.PI));
        const large = Math.abs(sweep) > Math.PI ? 1 : 0;
        out.push(`A${R},${R} 0 ${large} ${ccw ? 0 : 1} ${abs(p1[0], p1[1])}`);
        cx = T(p1[0]); cy = T(p1[1]);
      }
      last = "A";
    },
    rect(x, y, w, h) {
      ctx.moveTo(x, y); ctx.lineTo(x + w, y); ctx.lineTo(x + w, y + h); ctx.lineTo(x, y + h); ctx.closePath();
    },
    done() { const s = out.join(""); out = []; last = ""; return s; },
    data() { return out.join(""); },
    get empty() { return !out.length; },
  };
  return ctx;
}

/** A color as #rrggbb plus an opacity (1 when opaque); null for none. */
export function svgColor(c) {
  if (c == null || c === "" || c === "transparent" || c === "none") return null;
  const d = d3.color(String(c));
  if (!d) return { hex: String(c), a: 1 };
  return { hex: d.formatHex(), a: d.opacity == null ? 1 : d.opacity };
}

/* Patterns: a canvas pattern made by view.js's createPattern carries its
 * tile (__src) and, when the map scaled it (setTransform), its scale. */
export function createPatterns() {
  const defs = [];
  const ids = new Map();
  return {
    paint(p) {
      if (!p || typeof p === "string") return null;
      const src = p.__src;
      if (!src || !src.toDataURL) return null;
      let id = ids.get(src);
      if (!id) {
        id = `pattern-${ids.size + 1}`;
        ids.set(src, id);
        defs.push(`<pattern id="${id}" patternUnits="userSpaceOnUse" width="${src.width}" height="${src.height}">` +
          `<image width="${src.width}" height="${src.height}" href="${src.toDataURL("image/png")}"/></pattern>`);
      }
      return `url(#${id})`;
    },
    defs: () => defs.join(""),
  };
}

/** One paint attribute pair: fill="#abc" fill-opacity=".5". */
export function paintAttr(kind, c, pats, alpha = 1) {
  const pat = pats.paint(c);
  if (pat) return ` ${kind}="${pat}"${alpha < 1 ? ` ${kind}-opacity="${+alpha.toFixed(3)}"` : ""}`;
  const v = svgColor(c);
  if (!v) return ` ${kind}="none"`;
  const a = v.a * alpha;
  return ` ${kind}="${v.hex}"${a < 1 ? ` ${kind}-opacity="${+a.toFixed(3)}"` : ""}`;
}

/** "700 11px 'Libre Franklin', sans-serif" as SVG font attributes. */
function fontAttrs(font) {
  const m = /(?:(italic)\s+)?(?:(\d{3}|bold|normal)\s+)?(\d+(?:\.\d+)?)px(?:\/[^\s]+)?\s+(.+)$/.exec(font || "");
  if (!m) return ` font-family="${FONT_STACK}" font-size="10"`;
  // The page's face, then the ones an editor without the web font has.
  const fam = /Libre Franklin/.test(m[4]) ? FONT_STACK : m[4].replace(/"/g, "'");
  return ` font-family="${esc(fam)}" font-size="${+(+m[3]).toFixed(2)}"` +
    (m[2] && m[2] !== "normal" ? ` font-weight="${m[2] === "bold" ? 700 : m[2]}"` : "") +
    (m[1] ? ` font-style="italic"` : "");
}

/** A stand-in canvas 2D context that records into SVG, grouped. */
export function createSvgCtx({ W, H, pats }) {
  const measurer = document.createElement("canvas").getContext("2d");
  const groups = [];          // [{ id, parts: [] }]
  const used = new Map();
  let cur = null;
  function group(id) {
    const n = (used.get(id) || 0) + 1;
    used.set(id, n);
    cur = { id: n > 1 ? `${id}-${n}` : id, parts: [] };
    groups.push(cur);
  }
  const put = (s) => { if (!cur) group("overlay"); cur.parts.push(s); };
  let st = {
    fillStyle: "#000", strokeStyle: "#000", lineWidth: 1, font: "10px sans-serif",
    textAlign: "start", textBaseline: "alphabetic", globalAlpha: 1, lineDash: [], lineDashOffset: 0,
    lineJoin: "miter", lineCap: "butt", m: { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 },
  };
  const stack = [];
  let path = svgPath(st.m);
  const sw = () => st.lineWidth * Math.hypot(st.m.a, st.m.b);
  const strokeExtras = () =>
    (st.lineDash.length ? ` stroke-dasharray="${st.lineDash.map((v) => +(v * Math.hypot(st.m.a, st.m.b)).toFixed(2)).join(" ")}"` +
      (st.lineDashOffset ? ` stroke-dashoffset="${+(st.lineDashOffset * Math.hypot(st.m.a, st.m.b)).toFixed(2)}"` : "") : "") +
    (st.lineJoin !== "miter" ? ` stroke-linejoin="${st.lineJoin}"` : "") +
    (st.lineCap !== "butt" ? ` stroke-linecap="${st.lineCap}"` : "");
  const ctx = {
    canvas: { width: W, height: H },
    svgGroup: group,
    save() { stack.push({ ...st, lineDash: [...st.lineDash], m: { ...st.m } }); },
    restore() { if (stack.length) { st = stack.pop(); } },
    setTransform(a, b, c, d, e, f) {
      if (typeof a === "object") ({ a, b, c, d, e, f } = a);
      st.m = { a, b, c, d, e, f };
    },
    resetTransform() { st.m = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }; },
    translate(x, y) { const m = st.m; m.e += m.a * x + m.c * y; m.f += m.b * x + m.d * y; },
    scale(x, y) { const m = st.m; m.a *= x; m.b *= x; m.c *= y; m.d *= y; },
    rotate(t) {
      const m = st.m, c = Math.cos(t), s = Math.sin(t);
      st.m = { a: m.a * c + m.c * s, b: m.b * c + m.d * s, c: m.c * c - m.a * s, d: m.d * c - m.b * s, e: m.e, f: m.f };
    },
    setLineDash(d) { st.lineDash = [...(d || [])]; },
    getLineDash() { return [...st.lineDash]; },
    beginPath() { path = svgPath(st.m); boundM = st.m; },
    moveTo(x, y) { rebind(); path.moveTo(x, y); },
    lineTo(x, y) { rebind(); path.lineTo(x, y); },
    closePath() { path.closePath(); },
    arc(x, y, r, a0, a1, ccw) { rebind(); path.arc(x, y, r, a0, a1, ccw); },
    rect(x, y, w, h) { rebind(); path.rect(x, y, w, h); },
    roundRect(x, y, w, h, r = 0) {
      rebind();
      const q = Math.min(Number(Array.isArray(r) ? r[0] : r) || 0, w / 2, h / 2);
      if (!q) { path.rect(x, y, w, h); return; }
      path.moveTo(x + q, y); path.lineTo(x + w - q, y); path.arc(x + w - q, y + q, q, -Math.PI / 2, 0);
      path.lineTo(x + w, y + h - q); path.arc(x + w - q, y + h - q, q, 0, Math.PI / 2);
      path.lineTo(x + q, y + h); path.arc(x + q, y + h - q, q, Math.PI / 2, Math.PI);
      path.lineTo(x, y + q); path.arc(x + q, y + q, q, Math.PI, 1.5 * Math.PI); path.closePath();
    },
    fill() {
      const d = pathData();
      if (d) put(`<path d="${d}"${paintAttr("fill", st.fillStyle, pats, st.globalAlpha)}/>`);
    },
    stroke() {
      const d = pathData();
      if (d) put(`<path d="${d}" fill="none"${paintAttr("stroke", st.strokeStyle, pats, st.globalAlpha)} stroke-width="${+sw().toFixed(2)}"${strokeExtras()}/>`);
    },
    fillRect(x, y, w, h) {
      const p = svgPath(st.m); p.rect(x, y, w, h);
      put(`<path d="${p.done()}"${paintAttr("fill", st.fillStyle, pats, st.globalAlpha)}/>`);
    },
    strokeRect(x, y, w, h) {
      const p = svgPath(st.m); p.rect(x, y, w, h);
      put(`<path d="${p.done()}" fill="none"${paintAttr("stroke", st.strokeStyle, pats, st.globalAlpha)} stroke-width="${+sw().toFixed(2)}"${strokeExtras()}/>`);
    },
    clearRect() {},
    clip() {},
    isPointInPath() { return false; },
    measureText(t) { measurer.font = st.font; return measurer.measureText(t); },
    fillText(t, x, y) { text(t, x, y, false); },
    strokeText(t, x, y) { text(t, x, y, true); },
    createPattern() { return null; },
  };
  for (const k of ["fillStyle", "strokeStyle", "lineWidth", "font", "textAlign", "textBaseline", "globalAlpha",
                   "lineDashOffset", "lineJoin", "lineCap"]) {
    Object.defineProperty(ctx, k, { get: () => st[k], set: (v) => { st[k] = v; } });
  }
  // A path is drawn under the transform in force as its points are added;
  // a transform set after beginPath applies to the points that follow.
  let boundM = null;
  function rebind() {
    if (boundM === st.m && path) return;
    const keep = path ? (path.__prefix || "") + (path.empty ? "" : path.done()) : "";
    path = svgPath(st.m);
    path.__prefix = keep;
    boundM = st.m;
  }
  function pathData() { return (path.__prefix || "") + path.data(); }
  function text(t, x, y, outline) {
    const m = st.m;
    const px = m.a * x + m.c * y + m.e, py = m.b * x + m.d * y + m.f;
    const k = Math.hypot(m.a, m.b);
    measurer.font = st.font;
    measurer.textBaseline = "alphabetic";
    const mm = measurer.measureText("Hg");
    const fa = (mm.fontBoundingBoxAscent || mm.actualBoundingBoxAscent || 8) * k;
    const fd = (mm.fontBoundingBoxDescent || mm.actualBoundingBoxDescent || 2) * k;
    // Every baseline as an alphabetic one: editors honor that one alone.
    const b = st.textBaseline;
    const dy = b === "top" ? fa : b === "hanging" ? fa * 0.8 : b === "middle" ? (fa - fd) / 2 : b === "bottom" || b === "ideographic" ? -fd : 0;
    const anchor = { center: "middle", right: "end", end: "end" }[st.textAlign] || "start";
    const scaled = k !== 1 ? st.font.replace(/(\d+(?:\.\d+)?)px/, (_, n) => `${+(n * k).toFixed(2)}px`) : st.font;
    const paint = outline
      ? ` fill="none"${paintAttr("stroke", st.strokeStyle, pats, st.globalAlpha)} stroke-width="${+sw().toFixed(2)}" stroke-linejoin="round"`
      : paintAttr("fill", st.fillStyle, pats, st.globalAlpha);
    put(`<text x="${+px.toFixed(1)}" y="${+(py + dy).toFixed(1)}"${anchor !== "start" ? ` text-anchor="${anchor}"` : ""}` +
      `${fontAttrs(scaled)}${paint}>${esc(t)}</text>`);
  }
  return {
    ctx,
    group,
    markup: () => groups.filter((g) => g.parts.length)
      .map((g) => `<g id="${esc(g.id)}">${g.parts.join("")}</g>`).join(""),
  };
}

export { esc as svgEsc };
