/* eslint-disable prettier/prettier */
// A COPY of the app's scene runtime (ai-examiner-frontend/@modules/questions/EasyRead/Visualize/sceneRuntime.ts),
// kept here so the server can draw a scene exactly as the app will, for the look check.
// Change the app's file first, then copy it here: sceneFrame.spec.ts fails when the two differ.
import { SceneDocument } from './sceneContract';

type VisualSceneModel = SceneDocument;

/**
 * Visualize: the page that runs inside the player's sandboxed frame.
 *
 * A scene's drawing script was written by the model, so it never runs in the app itself. It runs
 * here, in a frame with no network (the Content-Security-Policy below), no storage and no access
 * to the app (the frame is sandboxed without allow-same-origin). The app sends the time; the frame
 * draws that moment. That is the whole conversation:
 *   app -> frame   { type: "time", t }   { type: "theme", theme }   { type: "hit", x, y }   { type: "hello" }
 *   frame -> app   { type: "ready", stages }   { type: "error", message }   { type: "part", key }
 *
 * Formulas arrive already typeset by the server (plain SVG shapes in `scene.math`, keyed by their
 * TeX); the frame only places them, so it needs no fonts and no maths library.
 *
 * The frame takes no clicks itself: the player sits over it like the surface of any video, and asks
 * the frame what is under a tap ("hit", as fractions of the frame's width and height).
 */

/** A widescreen video frame. Must match the server's sceneContract. */
export const STAGE_W = 640;
export const STAGE_H = 360;
/** Captions cover the picture below this line, so name tags are kept above it. */
const CAPTION_LINE_Y = 300;

const HUES: Record<string, [string, string, string, string, string, string]> = {
  // name: light strong, light soft, light deep, dark strong, dark soft, dark deep
  violet: ["#6d28d9", "#e4dcfd", "#4c1d95", "#b09afb", "#2a2046", "#d9cfff"],
  blue: ["#2563eb", "#d7e6fb", "#1e3a8a", "#7aa7ff", "#16263f", "#b9d1ff"],
  teal: ["#0d9488", "#cdeee9", "#115e59", "#4fd1c5", "#12302d", "#99f0e6"],
  green: ["#0d9f6e", "#d3f1e3", "#086546", "#34d399", "#10291c", "#8ae3b4"],
  amber: ["#d97706", "#fde9c4", "#92400e", "#fbbf24", "#33240a", "#fde68a"],
  orange: ["#f2622a", "#fde0d2", "#c2410c", "#ff8a4c", "#3a1c0f", "#ffb38a"],
  red: ["#e11d48", "#fddde4", "#9f1239", "#fb5a7a", "#47141f", "#ffa3b5"],
  pink: ["#d4648a", "#fbe3ea", "#9d2f57", "#f29bb7", "#3b1f2b", "#ffc4d6"],
  brown: ["#9a3412", "#f2cdbd", "#5a1e0c", "#f3a787", "#5b3226", "#ffe6da"],
  gray: ["#6b7280", "#e8e9ee", "#374151", "#a3a3ad", "#25252c", "#d4d4da"],
};

const palette = (dark: boolean) =>
  Object.entries(HUES)
    .map(([name, v]) => {
      const [strong, soft, deep] = dark ? v.slice(3) : v.slice(0, 3);
      return `--${name}:${strong};--${name}-soft:${soft};--${name}-deep:${deep};`;
    })
    .join("") +
  (dark
    ? "--white:#17171b;--ink:#f3f3f5;--muted:#a3a3ad;--paper:#141418;--paper-edge:#0a0a0d;--edge:#37373f;--spark:#fde047;"
    : "--white:#ffffff;--ink:#0b0b0c;--muted:#6b6b74;--paper:#fdfdfe;--paper-edge:#eceef4;--edge:#e3e3e6;--spark:#f5b800;");

/** The part of the frame that is ours: clock, camera, name tags, helpers. Plain ES5-safe JS. */
const RUNTIME = `
(function () {
  var NS = 'http://www.w3.org/2000/svg';
  var stage = document.getElementById('stage'), world = document.getElementById('world');
  var defs = document.getElementById('defs'), tags = document.getElementById('tags');
  var W = DATA.w, H = DATA.h, CAPTION_LINE = ${CAPTION_LINE_Y};
  var say = function (m) { try { parent.postMessage(m, '*'); } catch (e) {} };
  var fail = function (e) { say({ type: 'error', message: String(e && e.message ? e.message : e).slice(0, 300) }); };
  var clamp = function (x, a, b) { a = a === undefined ? 0 : a; b = b === undefined ? 1 : b; return Math.min(b, Math.max(a, x)); };
  var lerp = function (a, b, p) { return a + (b - a) * p; };
  var seg = function (t, start, dur) { return clamp((t - start) / dur); };
  var eOut = function (p) { return 1 - Math.pow(1 - p, 3); };
  var eInOut = function (p) { return p < 0.5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2; };
  var eBack = function (p) { return 1 + 2.70158 * Math.pow(p - 1, 3) + 1.70158 * Math.pow(p - 1, 2); };
  var bump = function (p) { return Math.sin(Math.PI * clamp(p)); };
  var set = function (el, attrs) { for (var k in attrs) el.setAttribute(k, attrs[k]); return el; };
  var mk = function (tag, attrs, parent) {
    var el = document.createElementNS(NS, String(tag));
    if (attrs) set(el, attrs);
    (parent && parent.appendChild ? parent : world).appendChild(el);
    return el;
  };
  var clean = function (v) { return String(v).toLowerCase().replace(/[^a-z0-9]+/g, ''); };
  var beats = DATA.beats;
  var at = function (index, word) {
    var beat = beats[Math.max(0, Math.min(beats.length - 1, Math.floor(index) || 0))];
    if (!beat) return 0;
    var targets = String(word || '').split(/\\s+/).map(clean).filter(Boolean);
    if (!targets.length) return beat.s;
    var spoken = beat.words.map(function (w) { return clean(w.w); });
    for (var i = 0; i + targets.length <= spoken.length; i++) {
      var ok = true;
      for (var k = 0; k < targets.length; k++) if (spoken[i + k].indexOf(targets[k]) !== 0) { ok = false; break; }
      if (ok) return beat.words[i].s;
    }
    for (var j = 0; j < spoken.length; j++) if (spoken[j].indexOf(targets[0]) !== -1) return beat.words[j].s;
    return beat.s;
  };
  // Figures on the stage: digits and symbols only, never words.
  var FIGURE = /^[\\d\\s.,:%+\\-\\u2212\\u00d7\\u00f7=\\/()<>~kKmM$\\u00a3\\u20ac\\u20a6#x]*$/;
  var figure = function (v) { v = String(v === undefined || v === null ? '' : v); return v.length <= 12 && FIGURE.test(v) ? v : ''; };
  var setNum = function (el, v) { if (el) el.textContent = figure(v); return el; };
  var num = function (x, y, v, o) {
    o = o && typeof o === 'object' ? o : {};
    var el = mk('text', { x: x, y: y, 'class': 'num', 'text-anchor': o.anchor === 'start' || o.anchor === 'end' ? o.anchor : 'middle',
      fill: typeof o.color === 'string' && o.color.indexOf('var(--') === 0 ? o.color : 'var(--ink)' }, o.parent);
    // As a style, not an attribute: the .num rule would win over a font-size attribute.
    el.style.fontSize = clamp(isFinite(o.size) ? o.size : 22, 11, 64) + 'px';
    return setNum(el, v);
  };
  // Depth: a two-colour fill (lit from the top left) and a soft shadow for things that sit on a surface.
  var isVar = function (c) { return typeof c === 'string' && c.indexOf('var(--') === 0 && c.length < 40; };
  var grads = 0;
  var grad = function (a, b, o) {
    if (!isVar(a) || !isVar(b) || grads >= 40) return isVar(a) ? a : 'var(--white)';
    o = o && typeof o === 'object' ? o : {};
    var id = 'g' + (++grads), el;
    if (o.radial) el = mk('radialGradient', { id: id, cx: 0.36, cy: 0.3, r: 0.85 }, defs);
    else {
      var ang = (isFinite(o.angle) ? o.angle : 90) * Math.PI / 180;
      el = mk('linearGradient', { id: id, x1: 0.5 - Math.cos(ang) / 2, y1: 0.5 - Math.sin(ang) / 2, x2: 0.5 + Math.cos(ang) / 2, y2: 0.5 + Math.sin(ang) / 2 }, defs);
    }
    mk('stop', { offset: 0, 'stop-color': a }, el);
    mk('stop', { offset: 1, 'stop-color': b }, el);
    return 'url(#' + id + ')';
  };
  var shadow = function (cx, cy, rx, ry, parent) {
    return mk('ellipse', { cx: cx, cy: cy, rx: Math.max(1, rx), ry: Math.max(1, isFinite(ry) ? ry : rx / 4), fill: 'var(--ink)', opacity: 0.1 }, parent);
  };
  // Formulas: typeset on the server, placed here. (x, y) is a point on the formula's baseline.
  var MATH = DATA.math || {};
  var mathSize = function (tex, size) {
    var m = MATH[String(tex)]; size = clamp(isFinite(size) ? size : 22, 10, 56);
    return m ? { w: m.w * size, h: m.h * size, d: m.d * size } : { w: 0, h: 0, d: 0 };
  };
  var math = function (tex, x, y, o) {
    o = o && typeof o === 'object' ? o : {};
    var m = MATH[String(tex)], s = mathSize(tex, o.size), g = mk('g', { 'class': 'math' }, o.parent);
    g.style.color = isVar(o.color) ? o.color : 'var(--ink)';
    if (!m) return g;
    var left = o.anchor === 'start' ? x : o.anchor === 'end' ? x - s.w : x - s.w / 2;
    mk('svg', { x: left, y: y + s.d - s.h, width: s.w, height: s.h, viewBox: m.vb, overflow: 'visible' }, g).innerHTML = m.body;
    return g;
  };
  // A column of working: one formula to a line, spaced by their real heights, top line starting at y.
  var work = function (x, y, lines, o) {
    o = o && typeof o === 'object' ? o : {};
    var size = clamp(isFinite(o.size) ? o.size : 22, 10, 56), gap = isFinite(o.gap) ? o.gap : size * 0.5, out = [], top = y;
    for (var i = 0; i < (lines || []).length && i < 12; i++) {
      var s = mathSize(lines[i], size);
      out.push(math(lines[i], x, top + s.h - s.d, { size: size, color: o.color, anchor: o.anchor || 'start', parent: o.parent }));
      top += s.h + gap;
    }
    out.bottom = top - gap;
    return out;
  };
  // An arrow (a force, a velocity, a direction). setArrow moves it, so it can grow, turn or travel.
  var setArrow = function (a, x1, y1, x2, y2) {
    if (!a || !a.firstChild || !a.lastChild) return a;
    var dx = x2 - x1, dy = y2 - y1, L = Math.sqrt(dx * dx + dy * dy) || 1, ux = dx / L, uy = dy / L;
    var hd = Math.min(parseFloat(a.getAttribute('data-head')) || 12, L * 0.6), bx = x2 - ux * hd, by = y2 - uy * hd, hw = hd * 0.5;
    set(a.firstChild, { x1: x1, y1: y1, x2: bx, y2: by });
    a.lastChild.setAttribute('points', x2 + ',' + y2 + ' ' + (bx - uy * hw) + ',' + (by + ux * hw) + ' ' + (bx + uy * hw) + ',' + (by - ux * hw));
    return a;
  };
  var arrow = function (x1, y1, x2, y2, o) {
    o = o && typeof o === 'object' ? o : {};
    var c = isVar(o.color) ? o.color : 'var(--ink)', wd = clamp(isFinite(o.width) ? o.width : 4, 1.5, 10);
    var g = mk('g', { 'data-head': wd * 3.2 }, o.parent);
    mk('line', { stroke: c, 'stroke-width': wd, 'stroke-linecap': 'round' }, g);
    mk('polygon', { fill: c, stroke: c, 'stroke-width': 1, 'stroke-linejoin': 'round' }, g);
    return setArrow(g, x1, y1, x2, y2);
  };
  // A graph: axes with numbered ticks and labels. X and Y turn the graph's own units into stage points.
  var graphs = 0;
  var axes = function (o) {
    o = o && typeof o === 'object' ? o : {};
    var x0 = isFinite(o.x) ? o.x : 60, y0 = isFinite(o.y) ? o.y : 36, w = o.w > 20 ? o.w : 300, h = o.h > 20 ? o.h : 220;
    var xa = isFinite(o.xMin) ? o.xMin : 0, xb = isFinite(o.xMax) && o.xMax > xa ? o.xMax : xa + 10;
    var ya = isFinite(o.yMin) ? o.yMin : 0, yb = isFinite(o.yMax) && o.yMax > ya ? o.yMax : ya + 10;
    var X = function (v) { return x0 + (v - xa) / (xb - xa) * w; }, Y = function (v) { return y0 + h - (v - ya) / (yb - ya) * h; };
    var g = mk('g', {}, o.parent), ink = 'var(--ink)', ox = X(clamp(0, xa, xb)), oy = Y(clamp(0, ya, yb)), id = 'ax' + (++graphs);
    var fmt = function (v) { return String(Math.round(v * 1000) / 1000).replace('-', '\u2212'); };
    var each = function (a, b, step, fn) { if (!(step > 0)) return; for (var n = 0, v = Math.ceil(a / step - 1e-9) * step; v <= b + 1e-9 && n < 30; v += step, n++) fn(Math.abs(v) < 1e-9 ? 0 : v); };
    if (o.grid !== false) {
      each(xa, xb, o.xStep, function (v) { mk('line', { x1: X(v), y1: y0, x2: X(v), y2: y0 + h, stroke: 'var(--edge)', 'stroke-width': 1 }, g); });
      each(ya, yb, o.yStep, function (v) { mk('line', { x1: x0, y1: Y(v), x2: x0 + w, y2: Y(v), stroke: 'var(--edge)', 'stroke-width': 1 }, g); });
    }
    mk('line', { x1: x0, y1: oy, x2: x0 + w, y2: oy, stroke: ink, 'stroke-width': 2.5, 'stroke-linecap': 'round' }, g);
    mk('line', { x1: ox, y1: y0, x2: ox, y2: y0 + h, stroke: ink, 'stroke-width': 2.5, 'stroke-linecap': 'round' }, g);
    if (o.numbers !== false) {
      each(xa, xb, o.xStep, function (v) { if (v === 0 && ya < 0) return; mk('line', { x1: X(v), y1: oy, x2: X(v), y2: oy + 5, stroke: ink, 'stroke-width': 1.5 }, g); num(X(v), oy + 18, fmt(v), { size: 11.5, color: 'var(--muted)', parent: g }); });
      each(ya, yb, o.yStep, function (v) { if (v === 0) return; mk('line', { x1: ox - 5, y1: Y(v), x2: ox, y2: Y(v), stroke: ink, 'stroke-width': 1.5 }, g); num(ox - 9, Y(v) + 4, fmt(v), { size: 11.5, color: 'var(--muted)', anchor: 'end', parent: g }); });
    }
    if (o.xLabel) math(o.xLabel, x0 + w, oy + (o.numbers !== false && o.xStep > 0 ? 36 : 20), { size: 16, anchor: 'end', parent: g });
    if (o.yLabel) math(o.yLabel, ox, y0 - 12, { size: 16, parent: g });
    mk('rect', { x: x0 - 2, y: y0 - 2, width: w + 4, height: h + 4 }, mk('clipPath', { id: id }, defs));
    var d = function (fn, a, b) {
      a = isFinite(a) ? a : xa; b = isFinite(b) ? b : xb;
      for (var s = '', pen = false, i = 0; i <= 96; i++) {
        var vx = a + (b - a) * i / 96, vy = fn(vx);
        if (!isFinite(vy)) { pen = false; continue; }
        s += (pen ? 'L' : 'M') + X(vx).toFixed(1) + ' ' + Y(vy).toFixed(1); pen = true;
      }
      return s || 'M0 0';
    };
    var plot = function (fn, p) {
      p = p && typeof p === 'object' ? p : {};
      return mk('path', { d: d(fn, p.from, p.to), fill: 'none', stroke: isVar(p.color) ? p.color : 'var(--blue)', 'stroke-width': clamp(isFinite(p.width) ? p.width : 3.5, 1, 8),
        'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'clip-path': 'url(#' + id + ')' }, g);
    };
    return { g: g, X: X, Y: Y, d: d, plot: plot };
  };
  var reduced = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  var api = {
    B: beats.map(function (b) { return { s: b.s, e: b.e, text: b.text }; }), total: DATA.totalMs, at: at,
    mk: mk, set: set, world: world, defs: defs, num: num, setNum: setNum, math: math, mathSize: mathSize, work: work, arrow: arrow, setArrow: setArrow, axes: axes, grad: grad, shadow: shadow, clamp: clamp, lerp: lerp, seg: seg, eOut: eOut, eInOut: eInOut, eBack: eBack, bump: bump,
    len: function (el) { return el && el.getTotalLength ? el.getTotalLength() : 0; },
    along: function (el, d) { return el && el.getPointAtLength ? el.getPointAtLength(d) : { x: 0, y: 0 }; },
    reduced: reduced
  };

  var made = null;
  try {
    if (typeof scene !== 'function') throw new Error('The drawing script did not load.');
    made = scene(api);
    if (!made || typeof made.draw !== 'function') throw new Error('The drawing script returned no draw function.');
  } catch (e) { fail(e); return; }

  var WIDE = { cx: W / 2, cy: H / 2, s: 1 };
  // The view never leaves the picture: zoom is limited, and the centre is held so that no edge of
  // the view can pass an edge of the stage. A scene cannot slide or zoom its own drawing out of sight.
  var MAX_ZOOM = 1.3;
  var fit = function (c) {
    var s = clamp(c.s, 1, MAX_ZOOM), hw = W / (2 * s), hh = H / (2 * s);
    return { cx: clamp(c.cx, hw, W - hw), cy: clamp(c.cy, hh, H - hh), s: s };
  };
  var cam = (made.camera || []).filter(function (k) { return k && isFinite(k.t) && isFinite(k.cx) && isFinite(k.cy) && isFinite(k.s); })
    .map(function (k) { var f = fit(k); f.t = k.t; return f; })
    .sort(function (a, b) { return a.t - b.t; });
  var cameraAt = function (t) {
    if (reduced || !cam.length) return WIDE;
    var k = -1;
    while (k + 1 < cam.length && t >= cam[k + 1].t) k++;
    if (k < 0) return WIDE;
    var a = k === 0 ? WIDE : cam[k - 1], b = cam[k], p = eInOut(seg(t, b.t, 1000));
    return fit({ cx: lerp(a.cx, b.cx, p), cy: lerp(a.cy, b.cy, p), s: lerp(a.s, b.s, p) });
  };

  // Name tags: drawn in screen space, so they stay one size whatever the zoom.
  var labels = (made.labels || []).slice(0, 6).filter(function (l) { return l && typeof l.text === 'string' && isFinite(l.x) && isFinite(l.y) && isFinite(l.from) && isFinite(l.to); })
    .map(function (l) {
      var g = mk('g', { opacity: 0 }, tags), w = l.text.length * 10.2 + 28;
      var line = mk('line', { 'class': 'tag-line' }, g), dot = mk('circle', { 'class': 'tag-dot', r: 3.5 }, g);
      var box = mk('rect', { 'class': 'tag-box', width: w, height: 34, rx: 17 }, g);
      var text = mk('text', { 'class': 'tag-text', 'text-anchor': 'middle' }, g);
      text.textContent = l.text;
      return { l: l, g: g, line: line, dot: dot, box: box, text: text, w: w };
    });

  var failed = false;
  var render = function (t) {
    if (failed) return;
    try {
      var c = cameraAt(t);
      world.setAttribute('transform', 'translate(' + (W / 2 - c.cx * c.s) + ' ' + (H / 2 - c.cy * c.s) + ') scale(' + c.s + ')');
      made.draw(t);
      for (var i = 0; i < labels.length; i++) {
        var L = labels[i], l = L.l, o = seg(t, l.from, 220) * (1 - seg(t, l.to, 260));
        L.g.setAttribute('opacity', o);
        if (o <= 0) continue;
        var ax = W / 2 + (l.x - c.cx) * c.s, ay = H / 2 + (l.y - c.cy) * c.s;
        // Keep the tag on the stage, whatever offset the scene asked for.
        var lx = clamp(ax + (isFinite(l.dx) ? l.dx : 40), L.w / 2 + 6, W - L.w / 2 - 6);
        var ly = clamp(ay + (isFinite(l.dy) ? l.dy : -40), 23, Math.min(H - 23, CAPTION_LINE - 21));
        L.dot.setAttribute('cx', ax); L.dot.setAttribute('cy', ay);
        set(L.line, { x1: ax, y1: ay, x2: lx, y2: ly });
        set(L.box, { x: lx - L.w / 2, y: ly - 17 });
        set(L.text, { x: lx, y: ly + 6.5 });
      }
    } catch (e) { failed = true; fail(e); }
  };

  window.addEventListener('message', function (e) {
    var m = e.data;
    if (!m || typeof m !== 'object') return;
    if (m.type === 'time' && isFinite(m.t)) render(m.t);
    if (m.type === 'theme') document.documentElement.setAttribute('data-theme', m.theme === 'dark' ? 'dark' : 'light');
    if (m.type === 'hit' && isFinite(m.x) && isFinite(m.y)) {
      var under = document.elementFromPoint(m.x * window.innerWidth, m.y * window.innerHeight);
      var el = under && under.closest ? under.closest('[data-part]') : null;
      say({ type: 'part', key: el ? el.getAttribute('data-part') : null });
    }
  });
  render(0);
  var ready = function () { say({ type: 'ready', stages: (made.stages || []).filter(function (s) { return isFinite(s); }).slice(0, 8) }); };
  // The app asks again if it was not listening yet when this first went out.
  window.addEventListener('message', function (e) { if (e.data && e.data.type === 'hello') ready(); });
  ready();
})();
`;

const LINE_BREAKS = new RegExp("[" + String.fromCharCode(0x2028, 0x2029) + "]", "g");
const safeJson = (value: unknown) =>
  JSON.stringify(value).replace(/</g, "\\u003c").replace(LINE_BREAKS, "");

/** The whole frame document for one scene. */
export const buildSceneFrame = (scene: VisualSceneModel, theme: "light" | "dark") => {
  const script = scene.script.replace(/<\/script/gi, "<\\/script").replace(/<!--/g, "<\\!--");
  const w = Number(scene.stage?.w) > 0 ? Number(scene.stage?.w) : STAGE_W;
  const h = Number(scene.stage?.h) > 0 ? Number(scene.stage?.h) : STAGE_H;
  return `<!doctype html>
<html data-theme="${theme}">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'">
<style>
:root{${palette(false)}}
:root[data-theme="dark"]{${palette(true)}}
html,body{margin:0;height:100%;background:#000;overflow:hidden}
svg{display:block;width:100%;height:100%;user-select:none;-webkit-user-select:none}
.paper{fill:url(#paper-light)}
.tag-line{stroke:var(--ink);stroke-width:1.75}
.tag-dot{fill:var(--ink)}
.tag-box{fill:var(--white);stroke:var(--edge);stroke-width:1}
.num{font:700 22px ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif;font-variant-numeric:tabular-nums}
.tag-text{fill:var(--ink);font:600 18px ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif}
</style>
</head>
<body>
<svg id="stage" viewBox="0 0 ${w} ${h}" preserveAspectRatio="xMidYMid meet"><defs><clipPath id="frame-edge"><rect width="${w}" height="${h}"/></clipPath><radialGradient id="paper-light" cx="0.42" cy="0.36" r="0.8"><stop offset="0" stop-color="var(--paper)"/><stop offset="1" stop-color="var(--paper-edge)"/></radialGradient></defs><defs id="defs"></defs><rect class="paper" width="${w}" height="${h}"/><g clip-path="url(#frame-edge)"><g id="world"></g><g id="tags"></g></g></svg>
<script>var DATA = ${safeJson({ beats: scene.beats, totalMs: scene.totalMs, w, h, math: scene.math || {} })};</script>
<script>${script}</script>
<script>${RUNTIME}</script>
</body>
</html>`;
};
