/* =====================================================================
   bridge-ai  -  ExtendScript library for Adobe Illustrator 2022
   Runs INSIDE Illustrator via app.DoJavaScript().  ES3 only.
   Every command returns a JSON string (custom serializer below).
   ===================================================================== */

var __AI_BRIDGE_VERSION = "0.3.2";

/* ------------------------------ tiny JSON ------------------------------ */

function __isArray(v) { return v && v.constructor === Array; }

function __esc(s) {
  var out = '"';
  for (var i = 0; i < s.length; i++) {
    var c = s.charCodeAt(i);
    var ch = s.charAt(i);
    if (ch === '"') out += '\\"';
    else if (ch === '\\') out += '\\\\';
    else if (ch === '\n') out += '\\n';
    else if (ch === '\r') out += '\\r';
    else if (ch === '\t') out += '\\t';
    else if (ch === '\b') out += '\\b';
    else if (ch === '\f') out += '\\f';
    else if (c < 32 || c === 0x2028 || c === 0x2029) {
      var h = c.toString(16);
      while (h.length < 4) h = '0' + h;
      out += '\\u' + h;
    } else {
      out += ch;
    }
  }
  return out + '"';
}

function __j(v) {
  if (v === null || v === undefined) return 'null';
  var t = typeof v;
  if (t === 'string') return __esc(v);
  if (t === 'number') return isFinite(v) ? String(v) : 'null';
  if (t === 'boolean') return v ? 'true' : 'false';
  if (__isArray(v)) {
    var a = [];
    for (var i = 0; i < v.length; i++) a.push(__j(v[i]));
    return '[' + a.join(',') + ']';
  }
  if (t === 'object') {
    var props = [];
    for (var k in v) {
      if (v.hasOwnProperty(k)) {
        var val = v[k];
        if (val !== undefined && typeof val !== 'function') {
          props.push(__esc(String(k)) + ':' + __j(val));
        }
      }
    }
    return '{' + props.join(',') + '}';
  }
  return 'null';
}

function __err(e) {
  var msg = String(e && e.message ? e.message : e);
  var line = null;
  try { if (e && e.line) line = e.line; } catch (e0) {}
  return __j({ error: msg, line: line, name: (e && e.name) ? String(e.name) : null });
}

/* ------------------------------ helpers ------------------------------ */

function __num(v, d) {
  var n = Number(v);
  return isNaN(n) ? d : n;
}

function __pt(v, unit) {
  var u = String(unit || "px").toLowerCase();
  var n = __num(v, 0);
  if (u === "mm") return n * 72 / 25.4;
  if (u === "cm") return n * 72 / 2.54;
  if (u === "in" || u === "inch") return n * 72;
  return n; /* px and pt are 1:1 at 72 dpi */
}

/* Ruler unit of an existing document, so append operations use its scale. */
function __docUnit(doc) {
  var u = null;
  try { u = doc.rulerUnits; } catch (e) { return "px"; }
  try {
    if (u === RulerUnits.Millimeters) return "mm";
    if (u === RulerUnits.Centimeters) return "cm";
    if (u === RulerUnits.Inches) return "in";
    if (u === RulerUnits.Points) return "pt";
  } catch (e2) {}
  return "px";
}

function __isNone(v) {
  return v === undefined || v === null || v === false || (typeof v === "string" && v.toLowerCase() === "none");
}

function __getDoc(p) {
  if (p && p.doc !== undefined && p.doc !== null && p.doc !== "") {
    var d = null;
    if (typeof p.doc === "number") {
      d = app.documents[p.doc];
    } else {
      for (var i = 0; i < app.documents.length; i++) {
        if (app.documents[i].name === String(p.doc)) { d = app.documents[i]; break; }
      }
    }
    if (!d) throw new Error("document not found: " + p.doc);
    return d;
  }
  if (app.documents.length === 0) throw new Error("no open document (call ai_new_document first)");
  return app.activeDocument;
}

function __docInfo(d) {
  var full = null;
  try { if (d.fullName) full = String(d.fullName.fsName); } catch (e) {}
  var ab = null;
  var prev = null, switched = false;
  try { prev = app.activeDocument; } catch (eA) {}
  if (prev && prev !== d) {
    try { app.activeDocument = d; switched = true; } catch (eB) {}
  }
  try {
    var r = d.artboards[0].artboardRect;
    ab = [r[0], r[1], r[2], r[3]];
  } catch (e2) {}
  if (switched) {
    try { app.activeDocument = prev; } catch (eC) {}
  }
  return {
    name: d.name,
    width: d.width,
    height: d.height,
    artboardRect: ab,
    pageItems: d.pageItems.length,
    saved: d.saved,
    path: full
  };
}

function __createDoc(w, h, colorSpace, background) {
  var cs = String(colorSpace || "rgb").toLowerCase() === "cmyk"
    ? DocumentColorSpace.CMYK : DocumentColorSpace.RGB;
  var doc = app.documents.add(cs, w, h);
  doc.artboards[0].artboardRect = [0, h, w, 0];
  if (!__isNone(background)) {
    var bg = doc.pathItems.rectangle(h, 0, w, h);
    bg.filled = true;
    bg.fillColor = __color(background);
    bg.stroked = false;
    bg.zOrder(ZOrderMethod.SENDTOBACK);
    bg.name = "__background";
  }
  return doc;
}

/* ------------------------------ colors ------------------------------ */

function __namedColor(name) {
  var map = {
    black: "#000000", white: "#ffffff", red: "#ff0000", green: "#00ff00",
    blue: "#0000ff", yellow: "#ffff00", cyan: "#00ffff", magenta: "#ff00ff",
    gray: "#808080", grey: "#808080", orange: "#ff8800", purple: "#800080",
    pink: "#ffc0cb", brown: "#a52a2a", navy: "#000080", teal: "#008080",
    lime: "#00ff00", maroon: "#800000", olive: "#808000", silver: "#c0c0c0"
  };
  return map[String(name).toLowerCase()] || null;
}

function __color(v) {
  if (v === undefined || v === null) return null;

  if (typeof v === "string") {
    var s = v.replace(/^\s+|\s+$/g, "");
    if (s.charAt(0) === "#") {
      var hex = s.substring(1);
      if (hex.length === 3) {
        hex = hex.charAt(0) + hex.charAt(0) + hex.charAt(1) + hex.charAt(1) + hex.charAt(2) + hex.charAt(2);
      }
      if (hex.length !== 6) throw new Error("bad hex color: " + v);
      var c = new RGBColor();
      c.red = parseInt(hex.substring(0, 2), 16);
      c.green = parseInt(hex.substring(2, 4), 16);
      c.blue = parseInt(hex.substring(4, 6), 16);
      return c;
    }
    var named = __namedColor(s);
    if (named) return __color(named);
    throw new Error("unsupported color string: " + v + " (use #rrggbb or a name)");
  }

  if (__isArray(v)) {
    if (v.length === 3) {
      var r = new RGBColor();
      r.red = __num(v[0], 0); r.green = __num(v[1], 0); r.blue = __num(v[2], 0);
      return r;
    }
    if (v.length === 4) {
      var k = new CMYKColor();
      k.cyan = __num(v[0], 0); k.magenta = __num(v[1], 0);
      k.yellow = __num(v[2], 0); k.black = __num(v[3], 0);
      return k;
    }
    throw new Error("color array must be [r,g,b] or [c,m,y,k]");
  }

  if (typeof v === "object") {
    if (v.hex) return __color(v.hex);
    if (v.rgb) return __color(v.rgb);
    if (v.cmyk) return __color(v.cmyk);
    if (v.r !== undefined || v.g !== undefined || v.b !== undefined) {
      var rr = new RGBColor();
      rr.red = __num(v.r, 0); rr.green = __num(v.g, 0); rr.blue = __num(v.b, 0);
      return rr;
    }
    if (v.c !== undefined || v.m !== undefined || v.y !== undefined || v.k !== undefined) {
      var kk = new CMYKColor();
      kk.cyan = __num(v.c, 0); kk.magenta = __num(v.m, 0);
      kk.yellow = __num(v.y, 0); kk.black = __num(v.k, 0);
      return kk;
    }
  }

  throw new Error("unsupported color value: " + String(v));
}

function __isGradient(v) {
  return v && typeof v === "object" && !__isArray(v) &&
    (v.type === "linear" || v.type === "radial") &&
    (v.stops || v.colors);
}

function __gradient(doc, spec) {
  var g = doc.gradients.add();
  g.type = String(spec.type).toLowerCase() === "radial" ? GradientType.RADIAL : GradientType.LINEAR;

  var stops = spec.stops;
  if (!stops && spec.colors) {
    stops = [];
    var n = spec.colors.length;
    for (var ci = 0; ci < n; ci++) {
      stops.push({ offset: n <= 1 ? 0 : (ci * 100 / (n - 1)), color: spec.colors[ci] });
    }
  }
  if (!stops || !stops.length) {
    stops = [{ offset: 0, color: "#ffffff" }, { offset: 100, color: "#000000" }];
  }
  stops.sort(function (a, b) { return __num(a.offset, 0) - __num(b.offset, 0); });

  while (g.gradientStops.length < stops.length) g.gradientStops.add();

  for (var i = 0; i < g.gradientStops.length; i++) {
    var st = stops[Math.min(i, stops.length - 1)];
    var gs = g.gradientStops[i];
    gs.rampPoint = __num(st.offset, i === 0 ? 0 : 100);
    gs.color = __color(st.color);
    if (st.midPoint !== undefined) gs.midPoint = __num(st.midPoint, 50);
  }

  var gc = new GradientColor();
  gc.gradient = g;
  if (spec.angle !== undefined) gc.angle = __num(spec.angle, 0);
  return gc;
}

function __blend(name) {
  if (name === undefined || name === null || name === "") return null;
  var key = String(name).toLowerCase().replace(/[^a-z0-9]/g, "");
  var fallback = {
    normal: "NORMAL", multiply: "MULTIPLY", screen: "SCREEN", overlay: "OVERLAY",
    darken: "DARKEN", lighten: "LIGHTEN", colordodge: "COLORDODGE", colorburn: "COLORBURN",
    hardlight: "HARDLIGHT", softlight: "SOFTLIGHT", difference: "DIFFERENCE",
    exclusion: "EXCLUSION", hue: "HUE", saturation: "SATURATION", color: "COLOR",
    luminosity: "LUMINOSITY"
  };
  try {
    for (var k in BlendModes) {
      if (String(k).toLowerCase() === key) return BlendModes[k];
    }
  } catch (e0) {}
  if (fallback[key] && BlendModes[fallback[key]] !== undefined) return BlendModes[fallback[key]];
  throw new Error("unknown blendMode: " + name);
}

function __paint(item, el, doc, defaultFill, defaultStroke, unit) {
  var fill = el.fill !== undefined ? el.fill : (defaultFill ? "#000000" : null);
  if (__isNone(fill)) {
    item.filled = false;
  } else {
    item.fillColor = __isGradient(fill) ? __gradient(doc, fill) : __color(fill);
    item.filled = true;
  }

  var stroke = el.stroke !== undefined ? el.stroke : (defaultStroke ? "#000000" : null);
  if (__isNone(stroke)) {
    item.stroked = false;
  } else {
    item.strokeColor = __isGradient(stroke) ? __gradient(doc, stroke) : __color(stroke);
    item.stroked = true;
    item.strokeWidth = __pt(el.strokeWidth === undefined ? 1 : el.strokeWidth, unit);
    if (el.dash && __isArray(el.dash)) item.strokeDashes = el.dash;
  }

  if (el.opacity !== undefined) item.opacity = __num(el.opacity, 100);
  if (el.blendMode) item.blendingMode = __blend(el.blendMode);
  if (el.name) item.name = String(el.name);
}

/* ------------------------------ fonts / text ------------------------------ */

function __font(name) {
  var wanted = name ? String(name) : "MicrosoftYaHei";
  try {
    var f = app.textFonts.getByName(wanted);
    if (f) return f;
  } catch (e0) {}
  var fallbacks = ["MicrosoftYaHei", "MicrosoftYaHei-Bold", "NotoSansSC", "SimHei", "SimSun", "ArialMT", "Arial"];
  for (var i = 0; i < fallbacks.length; i++) {
    try {
      var f2 = app.textFonts.getByName(fallbacks[i]);
      if (f2) return f2;
    } catch (e2) {}
  }
  return app.textFonts[0];
}

function __text(doc, el, W, H, unit) {
  if (el.text === undefined || el.text === null) throw new Error("text element needs 'text'");
  var tf = doc.textFrames.add();
  tf.contents = String(el.text);

  var size = __pt(el.size === undefined ? 24 : el.size, unit);
  tf.textRange.characterAttributes.textFont = __font(el.font);
  tf.textRange.characterAttributes.size = size;

  if (el.letterSpacing !== undefined) {
    /* em units -> Illustrator tracking (1/1000 em) */
    tf.textRange.characterAttributes.tracking = __num(el.letterSpacing, 0) * 1000;
  }
  if (el.lineHeight !== undefined) {
    tf.textRange.characterAttributes.leading = __pt(el.lineHeight, unit);
  }

  var align = String(el.align || "left").toLowerCase();
  var just = Justification.LEFT;
  if (align === "center") just = Justification.CENTER;
  else if (align === "right") just = Justification.RIGHT;
  tf.textRange.paragraphAttributes.justification = just;

  if (el.color !== undefined) {
    tf.textRange.characterAttributes.fillColor = __color(el.color);
  } else {
    tf.textRange.characterAttributes.fillColor = __color("#000000");
  }
  if (el.stroke !== undefined && !__isNone(el.stroke)) {
    tf.textRange.characterAttributes.strokeColor = __color(el.stroke);
    tf.textRange.characterAttributes.strokeWeight = __pt(el.strokeWidth === undefined ? 1 : el.strokeWidth, unit);
  }

  tf.position = [0, 0];
  var tw = tf.width, th = tf.height;
  var x = __pt(el.x === undefined ? 0 : el.x, unit);
  var y = __pt(el.y === undefined ? 0 : el.y, unit);
  var left = x;
  if (align === "center") left = x - tw / 2;
  else if (align === "right") left = x - tw;
  tf.position = [left, H - y];

  if (el.opacity !== undefined) tf.opacity = __num(el.opacity, 100);
  if (el.blendMode) tf.blendingMode = __blend(el.blendMode);
  if (el.rotate) tf.rotate(__num(el.rotate, 0));
  if (el.name) tf.name = String(el.name);

  return tf;
}

/* ------------------------------ shapes ------------------------------ */

function __rect(doc, el, W, H, unit) {
  var x = __pt(el.x === undefined ? 0 : el.x, unit);
  var y = __pt(el.y === undefined ? 0 : el.y, unit);
  var w = __pt(el.width === undefined ? 100 : el.width, unit);
  var h = __pt(el.height === undefined ? 100 : el.height, unit);
  var top = H - y;
  var item;
  if (el.radius !== undefined && el.radius !== null && __num(el.radius, 0) > 0) {
    var r = __pt(el.radius, unit);
    item = doc.pathItems.roundedRectangle(top, x, w, h, r, r);
  } else {
    item = doc.pathItems.rectangle(top, x, w, h);
  }
  __paint(item, el, doc, true, false, unit);
  if (el.rotate) item.rotate(__num(el.rotate, 0));
  return item;
}

function __ellipse(doc, el, W, H, unit) {
  var x = __pt(el.x === undefined ? 0 : el.x, unit);
  var y = __pt(el.y === undefined ? 0 : el.y, unit);
  var w = __pt(el.width === undefined ? 100 : el.width, unit);
  var h = __pt(el.height === undefined ? 100 : el.height, unit);
  var item = doc.pathItems.ellipse(H - y, x, w, h);
  __paint(item, el, doc, true, false, unit);
  if (el.rotate) item.rotate(__num(el.rotate, 0));
  return item;
}

function __pathPoints(el, unit) {
  var pts = el.points;
  if (!pts || !pts.length) throw new Error("path/polygon needs points [[x,y],...]");
  var out = [];
  for (var i = 0; i < pts.length; i++) {
    var p = pts[i];
    if (__isArray(p)) out.push([__pt(p[0], unit), __pt(p[1], unit)]);
    else out.push([__pt(p.x, unit), __pt(p.y, unit)]);
  }
  return out;
}

function __path(doc, el, W, H, unit) {
  var cssPts = __pathPoints(el, unit);
  var aiPts = [];
  for (var i = 0; i < cssPts.length; i++) aiPts.push([cssPts[i][0], H - cssPts[i][1]]);
  var item = doc.pathItems.add();
  item.setEntirePath(aiPts);
  item.closed = el.closed === undefined ? false : !!el.closed;
  __paint(item, el, doc, !!item.closed, !item.closed, unit);
  if (el.rotate) item.rotate(__num(el.rotate, 0));
  return item;
}

function __regularPoints(el, star) {
  var cx = __num(el.cx === undefined ? el.x : el.cx, 0);
  var cy = __num(el.cy === undefined ? el.y : el.cy, 0);
  var rotation = __num(el.rotation, 0);
  var pts = [];
  var i, a;
  if (!star) {
    var sides = Math.max(3, Math.round(__num(el.sides, 5)));
    var r = __num(el.radius === undefined ? el.r : el.radius, 100);
    for (i = 0; i < sides; i++) {
      a = (-90 + rotation + i * 360 / sides) * Math.PI / 180;
      pts.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
    }
  } else {
    var n = Math.max(3, Math.round(__num(el.pointsCount === undefined ? el.points : el.pointsCount, 5)));
    var outer = __num(el.outer === undefined ? el.radius : el.outer, 100);
    var inner = __num(el.inner === undefined ? outer * 0.45 : el.inner, outer * 0.45);
    for (i = 0; i < n * 2; i++) {
      a = (-90 + rotation + i * 180 / n) * Math.PI / 180;
      var rr = (i % 2 === 0) ? outer : inner;
      pts.push([cx + rr * Math.cos(a), cy + rr * Math.sin(a)]);
    }
  }
  return pts;
}

function __polygon(doc, el, W, H, unit) {
  var pts = __isArray(el.points) ? __pathPoints(el, unit) : __regularPoints(el, false);
  var copy = {};
  for (var k in el) if (el.hasOwnProperty(k)) copy[k] = el[k];
  copy.points = pts;
  copy.closed = true;
  return __path(doc, copy, W, H, unit);
}

function __star(doc, el, W, H, unit) {
  var pts = __isArray(el.points) ? __pathPoints(el, unit) : __regularPoints(el, true);
  var copy = {};
  for (var k in el) if (el.hasOwnProperty(k)) copy[k] = el[k];
  copy.points = pts;
  copy.closed = true;
  return __path(doc, copy, W, H, unit);
}

function __line(doc, el, W, H, unit) {
  var x1 = __pt(el.x1 === undefined ? el.x : el.x1, unit);
  var y1 = __pt(el.y1 === undefined ? el.y : el.y1, unit);
  var x2 = __pt(el.x2 === undefined ? (el.x + el.width) : el.x2, unit);
  var y2 = __pt(el.y2 === undefined ? (el.y + el.height) : el.y2, unit);
  var item = doc.pathItems.add();
  item.setEntirePath([[x1, H - y1], [x2, H - y2]]);
  item.closed = false;
  __paint(item, el, doc, false, true, unit);
  if (el.rotate) item.rotate(__num(el.rotate, 0));
  return item;
}

/* ------------------------------ images ------------------------------ */

function __placeImage(doc, el, W, H, unit) {
  var p = el.path || el.image || el.file;
  if (!p) throw new Error("image element needs 'path'");
  var file = new File(String(p));
  if (!file.exists) throw new Error("image not found: " + p);

  var pi = doc.placedItems.add();
  pi.file = file;
  var nw = pi.width, nh = pi.height;
  if (!nw || !nh) { nw = 100; nh = 100; }

  var bx = __pt(__num(el.x, 0), unit);
  var by = __pt(__num(el.y, 0), unit);
  var bw = el.width !== undefined ? __pt(el.width, unit) : null;
  var bh = el.height !== undefined ? __pt(el.height, unit) : null;
  var w, h;
  if (bw !== null && bh !== null) { w = bw; h = bh; }
  else if (bw !== null) { w = bw; h = nh * (bw / nw); }
  else if (bh !== null) { h = bh; w = nw * (bh / nh); }
  else { w = nw; h = nh; }

  var fit = String(el.fit || "stretch").toLowerCase();
  var left = bx, top = by;
  if (fit === "contain" && bw !== null && bh !== null) {
    var sc = Math.min(bw / nw, bh / nh);
    w = nw * sc; h = nh * sc;
    left = bx + (bw - w) / 2; top = by + (bh - h) / 2;
  } else if (fit === "cover" && bw !== null && bh !== null) {
    var sc2 = Math.max(bw / nw, bh / nh);
    w = nw * sc2; h = nh * sc2;
    left = bx + (bw - w) / 2; top = by + (bh - h) / 2;
  }

  pi.width = w;
  pi.height = h;
  pi.position = [left, H - top];

  if (el.rotate) pi.rotate(__num(el.rotate, 0));
  if (el.opacity !== undefined) pi.opacity = __num(el.opacity, 100);
  if (el.blendMode) pi.blendingMode = __blend(el.blendMode);
  if (el.name) pi.name = String(el.name);

  if (el.embed !== false) {
    try { pi.embed(); } catch (e0) { /* keep it linked if embedding is unavailable */ }
  }

  if (fit === "cover" && bw !== null && bh !== null && el.clip !== false) {
    try {
      var mask = doc.pathItems.rectangle(H - by, bx, bw, bh);
      mask.filled = false;
      mask.stroked = false;
      var grp = doc.groupItems.add();
      pi.move(grp, ElementPlacement.INSIDE);
      mask.move(grp, ElementPlacement.INSIDE);
      mask.zOrder(ZOrderMethod.BRINGTOFRONT);
      mask.clippingMask = true;
      return grp;
    } catch (e1) {}
  }
  return pi;
}

/* ------------------------------ trace / recolor ------------------------------ */

function __presetForColors(n) {
  if (n <= 2) return "黑白";
  if (n <= 3) return "3 色";
  if (n <= 6) return "6 色";
  if (n <= 16) return "16 色";
  return "高色";
}

function __loadPreset(opts, name) {
  if (!name) return null;
  var tries = [String(name)];
  var en = {
    "高色": ["High", "High Fidelity Photo"],
    "低色": ["Low", "Low Fidelity Photo"],
    "灰度": ["Grayscale"],
    "黑白": ["Black and White"],
    "轮廓": ["Silhouettes"],
    "自动颜色": ["Auto Color"],
    "默认": ["Default"],
    "3 色": ["3 Colors"],
    "6 色": ["6 Colors"],
    "16 色": ["16 Colors"]
  };
  if (en[String(name)]) tries = tries.concat(en[String(name)]);
  for (var i = 0; i < tries.length; i++) {
    try { opts.loadFromPreset(tries[i]); return tries[i]; } catch (e) {}
  }
  throw new Error("unknown trace preset: " + name + " (use ai_status help for the list)");
}

function __collectPaths(item, arr) {
  if (!item) return;
  var t = item.typename;
  if (t === "PathItem") { arr.push(item); return; }
  if (t === "CompoundPathItem") {
    if (item.pathItems) for (var c = 0; c < item.pathItems.length; c++) arr.push(item.pathItems[c]);
    return;
  }
  if (t === "GroupItem" || t === "Document" || t === "Layer") {
    for (var i = 0; i < item.pageItems.length; i++) __collectPaths(item.pageItems[i], arr);
  }
}

function __toRGB(color) {
  if (!color) return null;
  var t = color.typename;
  try {
    if (t === "RGBColor") return [color.red, color.green, color.blue];
    if (t === "CMYKColor") {
      return [
        255 * (1 - color.cyan / 100) * (1 - color.black / 100),
        255 * (1 - color.magenta / 100) * (1 - color.black / 100),
        255 * (1 - color.yellow / 100) * (1 - color.black / 100)
      ];
    }
    if (t === "GrayColor") {
      var g = 255 * (1 - color.gray / 100);
      return [g, g, g];
    }
    if (t === "SpotColor") return __toRGB(color.spot ? color.spot.color : null);
    if (t === "GradientColor") return null;
  } catch (e0) {}
  return null;
}

function __nearest(rgb, palette) {
  var best = 0, bestD = Infinity;
  for (var i = 0; i < palette.length; i++) {
    var d = 0;
    for (var c = 0; c < 3; c++) {
      var diff = rgb[c] - palette[i][c];
      d += diff * diff;
    }
    if (d < bestD) { bestD = d; best = i; }
  }
  return best;
}

function __preserveList(list) {
  if (!list || !list.length) return null;
  var out = [];
  for (var i = 0; i < list.length; i++) {
    var rgb = __toRGB(__color(list[i]));
    if (rgb) out.push(rgb);
  }
  return out.length ? out : null;
}

function __isPreserved(rgb, preserve, tolerance) {
  if (!preserve) return false;
  var tol = tolerance === undefined ? 12 : __num(tolerance, 12);
  var maxD = tol * tol * 3;
  for (var i = 0; i < preserve.length; i++) {
    var p = preserve[i], d = 0;
    for (var c = 0; c < 3; c++) { var diff = rgb[c] - p[c]; d += diff * diff; }
    if (d <= maxD) return true;
  }
  return false;
}

function __recolorItem(item, palette, mode, includeStroke, unit, preserve, preserveTolerance) {
  var paths = [];
  __collectPaths(item, paths);
  var before = {}, beforeCount = 0;
  var i, j;

  for (i = 0; i < paths.length; i++) {
    var p = paths[i];
    try {
      if (p.filled && p.fillColor) {
        var rgb = __toRGB(p.fillColor);
        if (rgb) {
          var key = Math.round(rgb[0]) + "," + Math.round(rgb[1]) + "," + Math.round(rgb[2]);
          if (!before[key]) { before[key] = true; beforeCount++; }
        }
      }
    } catch (e0) {}
  }

  for (i = 0; i < paths.length; i++) {
    var path = paths[i];
    try {
      if (path.filled && path.fillColor) {
        var cur = __toRGB(path.fillColor);
        if (cur) {
          if (__isPreserved(cur, preserve, preserveTolerance)) continue;
          var idx;
          if (String(mode || "nearest").toLowerCase() === "index") {
            var lum = 0.299 * cur[0] + 0.587 * cur[1] + 0.114 * cur[2];
            idx = Math.round((255 - lum) / 255 * (palette.length - 1));
          } else {
            idx = __nearest(cur, palette);
          }
          path.fillColor = __color(palette[idx]);
        }
      }
      if (includeStroke && path.stroked && path.strokeColor) {
        var curS = __toRGB(path.strokeColor);
        if (curS) {
          if (!__isPreserved(curS, preserve, preserveTolerance)) path.strokeColor = __color(palette[__nearest(curS, palette)]);
        }
      }
    } catch (e1) {}
  }

  return { paths: paths.length, colorsBefore: beforeCount, colorsAfter: palette.length };
}

/* ------------------------------ commands ------------------------------ */

function __status(p) {
  var docs = [];
  for (var i = 0; i < app.documents.length; i++) {
    try { docs.push(__docInfo(app.documents[i])); }
    catch (e) { docs.push({ name: app.documents[i].name }); }
  }
  return __j({
    ok: true,
    app: "Adobe Illustrator",
    version: String(app.version),
    documents: docs,
    active: app.documents.length ? app.activeDocument.name : null,
    libVersion: __AI_BRIDGE_VERSION
  });
}

function __newDoc(p) {
  var w = __pt(p.width === undefined ? 800 : p.width, p.unit);
  var h = __pt(p.height === undefined ? 600 : p.height, p.unit);
  var doc = __createDoc(w, h, p.colorSpace, p.background);
  return __j({
    ok: true,
    document: __docInfo(doc),
    width: w,
    height: h,
    unit: p.unit || "px"
  });
}

function __draw(p) {
  var scene = p.scene || p;
  var canvas = scene.canvas || {};
  var unit = canvas.unit || p.unit || null;
  var W, H, doc;

  if (p.doc !== undefined && p.doc !== null && p.doc !== "") {
    doc = __getDoc(p);
    if (!unit) unit = __docUnit(doc);
    W = doc.width;
    H = doc.height;
  } else if (canvas.width !== undefined && canvas.height !== undefined) {
    if (!unit) unit = "px";
    W = __pt(canvas.width, unit);
    H = __pt(canvas.height, unit);
    doc = __createDoc(W, H, canvas.colorSpace, canvas.background);
  } else {
    doc = __getDoc(p);
    if (!unit) unit = __docUnit(doc);
    W = doc.width;
    H = doc.height;
  }

  var elements = scene.elements || [];
  var counts = {};
  var names = [];
  for (var i = 0; i < elements.length; i++) {
    var el = elements[i];
    var t = String(el.type || "").toLowerCase();
    counts[t] = (counts[t] || 0) + 1;
    if (t === "rect") __rect(doc, el, W, H, unit);
    else if (t === "ellipse" || t === "circle") __ellipse(doc, el, W, H, unit);
    else if (t === "line") __line(doc, el, W, H, unit);
    else if (t === "path") __path(doc, el, W, H, unit);
    else if (t === "polygon") __polygon(doc, el, W, H, unit);
    else if (t === "star") __star(doc, el, W, H, unit);
    else if (t === "text") __text(doc, el, W, H, unit);
    else if (t === "image") __placeImage(doc, el, W, H, unit);
    else throw new Error("unknown element type: " + el.type + " (rect|ellipse|line|path|polygon|star|text|image)");
    if (el.name) names.push(String(el.name));
  }

  return __j({
    ok: true,
    document: __docInfo(doc),
    canvas: { width: W, height: H, unit: unit },
    elements: elements.length,
    counts: counts,
    named: names
  });
}

function __place(p) {
  var doc = p.doc !== undefined && p.doc !== null && p.doc !== ""
    ? __getDoc(p)
    : (app.documents.length ? app.activeDocument : __createDoc(
        __pt(p.canvas && p.canvas.width || 800, p.unit),
        __pt(p.canvas && p.canvas.height || 600, p.unit),
        null, null));
  var W = doc.width, H = doc.height;
  var unit = p.unit || __docUnit(doc);
  var pi = __placeImage(doc, p, W, H, unit);
  var info = {
    ok: true,
    document: __docInfo(doc),
    image: {
      width: pi.width,
      height: pi.height,
      position: pi.position ? [pi.position[0], pi.position[1]] : null,
      typename: pi.typename
    }
  };
  return __j(info);
}

function __trace(p) {
  var doc;
  var unit = p.unit || "px";
  if (p.doc !== undefined && p.doc !== null && p.doc !== "") {
    doc = __getDoc(p);
  } else if (p.canvas && p.canvas.width && p.canvas.height) {
    doc = __createDoc(__pt(p.canvas.width, unit), __pt(p.canvas.height, unit), null, p.canvas.background);
  } else if (app.documents.length) {
    doc = app.activeDocument;
  } else {
    doc = __createDoc(__pt(p.width || 800, unit), __pt(p.height || 600, unit), null, null);
  }
  var W = doc.width, H = doc.height;

  var el = {
    path: p.image || p.path,
    x: p.x === undefined ? 0 : p.x,
    y: p.y === undefined ? 0 : p.y,
    width: p.width,
    height: p.height,
    fit: "stretch",
    embed: false
  };
  var pi = __placeImage(doc, el, W, H, unit);
  if (pi.typename !== "PlacedItem" && pi.typename !== "RasterItem") throw new Error("trace source is not a placed or raster item: " + pi.typename);
  var placedW = pi.width, placedH = pi.height;

  var plugin = pi.trace();
  var tr = plugin.tracing;
  var opts = tr.tracingOptions;
  var preset = p.preset;
  if (!preset && p.colors) preset = __presetForColors(__num(p.colors, 8));
  var usedPreset = __loadPreset(opts, preset);

  if (p.threshold !== undefined) opts.threshold = __num(p.threshold, 128);
  if (p.pathFidelity !== undefined) opts.pathFidelity = __num(p.pathFidelity, 50);
  if (p.cornerFidelity !== undefined) opts.cornerFidelity = __num(p.cornerFidelity, 50);
  if (p.noiseFidelity !== undefined) opts.noiseFidelity = __num(p.noiseFidelity, 50);
  if (p.ignoreWhite !== undefined) opts.ignoreWhite = !!p.ignoreWhite;

  var paths = 0, group = null, recolor = null;
  if (p.expand !== false) {
    group = tr.expandTracing();
    var arr = [];
    __collectPaths(group, arr);
    paths = arr.length;
    if (p.palette && p.palette.length) {
      var pal = [];
      for (var i = 0; i < p.palette.length; i++) {
        var c = __toRGB(__color(p.palette[i]));
        if (c) pal.push(c);
      }
      if (pal.length) recolor = __recolorItem(group, pal, p.recolorMode || "nearest", !!p.recolorStroke, unit, __preserveList(p.preserve), p.preserveTolerance);
    }
  }

  return __j({
    ok: true,
    document: __docInfo(doc),
    preset: usedPreset,
    expanded: p.expand !== false,
    paths: paths,
    recolor: recolor,
    preserve: p.preserve || null,
    preserveTolerance: p.preserveTolerance === undefined ? null : p.preserveTolerance,
    image: { width: placedW, height: placedH }
  });
}

function __findByName(doc, name) {
  try { var it = doc.pageItems.getByName(String(name)); if (it) return it; } catch (e0) {}
  function walk(items) {
    for (var i = 0; i < items.length; i++) {
      var it = items[i];
      try { if (it.name === String(name)) return it; } catch (e1) {}
      if (it.typename === "GroupItem") {
        var found = walk(it.pageItems);
        if (found) return found;
      }
    }
    return null;
  }
  return walk(doc.pageItems);
}

function __recolor(p) {
  var doc = __getDoc(p);
  var target = p.target ? __findByName(doc, p.target) : doc;
  if (!target) throw new Error("target not found: " + p.target);
  if (!p.palette || !p.palette.length) throw new Error("palette array required");

  var pal = [];
  for (var i = 0; i < p.palette.length; i++) {
    var rgb = __toRGB(__color(p.palette[i]));
    if (rgb) pal.push(rgb);
  }
  if (!pal.length) throw new Error("palette must contain valid colors");

  var preserve = __preserveList(p.preserve);
  var res = __recolorItem(target, pal, p.mode || "nearest", !!p.stroke, p.unit || "px", preserve, p.preserveTolerance);
  return __j({ ok: true, document: __docInfo(doc), target: p.target || "all", result: res });
}

function __crop(p) {
  var doc = __getDoc(p);
  var W = doc.width, H = doc.height;
  var x, y, w, h;
  if (String(p.to || "").toLowerCase() === "content") {
    var minL = Infinity, minT = -Infinity, maxR = -Infinity, maxB = Infinity;
    for (var i = 0; i < doc.pageItems.length; i++) {
      try {
        var it = doc.pageItems[i];
        if (it.hidden || it.locked) continue;
        var b = it.geometricBounds; /* [left, top, right, bottom] */
        if (b[0] < minL) minL = b[0];
        if (b[1] > minT) minT = b[1];
        if (b[2] > maxR) maxR = b[2];
        if (b[3] < maxB) maxB = b[3];
      } catch (e0) {}
    }
    if (!isFinite(minL) || !isFinite(maxR)) throw new Error("nothing to crop");
    x = minL; y = H - minT; w = maxR - minL; h = minT - maxB;
  } else {
    x = __pt(p.x === undefined ? 0 : p.x, p.unit);
    y = __pt(p.y === undefined ? 0 : p.y, p.unit);
    w = __pt(p.width === undefined ? W : p.width, p.unit);
    h = __pt(p.height === undefined ? H : p.height, p.unit);
  }
  if (w <= 0 || h <= 0) throw new Error("crop width/height must be positive");
  doc.artboards[0].artboardRect = [x, H - y, x + w, H - y - h];
  return __j({
    ok: true,
    document: __docInfo(doc),
    artboardRect: doc.artboards[0].artboardRect,
    crop: { x: x, y: y, width: w, height: h }
  });
}

function __export(p) {
  var doc = __getDoc(p);
  if (!p.path) throw new Error("export path required");
  var f = new File(String(p.path));
  if (!f.parent.exists) f.parent.create();

  var ext = String(f.name).toLowerCase();
  ext = ext.substring(ext.lastIndexOf(".") + 1);
  var fmt = String(p.format || ext).toLowerCase();
  if (fmt === "jpg") fmt = "jpeg";
  if (fmt === "png24") fmt = "png";

  var scale = 1;
  if (p.scale !== undefined) scale = __num(p.scale, 1);
  else if (p.width !== undefined) scale = __num(p.width, doc.width) / doc.width;
  else if (p.height !== undefined) scale = __num(p.height, doc.height) / doc.height;
  if (!isFinite(scale) || scale <= 0) scale = 1;

  if (fmt === "png") {
    var o = new ExportOptionsPNG24();
    o.antiAliasing = true;
    o.transparency = !!p.transparent;
    o.artBoardClipping = true;
    o.horizontalScale = scale * 100;
    o.verticalScale = scale * 100;
    doc.exportFile(f, ExportType.PNG24, o);
  } else if (fmt === "jpeg") {
    var oj = new ExportOptionsJPEG();
    oj.antiAliasing = true;
    oj.artBoardClipping = true;
    oj.qualitySetting = __num(p.quality, 90);
    oj.horizontalScale = scale * 100;
    oj.verticalScale = scale * 100;
    doc.exportFile(f, ExportType.JPEG, oj);
  } else if (fmt === "svg") {
    var os = new ExportOptionsSVG();
    os.embedRasterImages = p.embedImages !== false;
    try { os.artBoardClipping = true; } catch (e1) {}
    doc.exportFile(f, ExportType.SVG, os);
  } else if (fmt === "pdf") {
    var op = new PDFSaveOptions();
    try { op.artBoardClipping = true; } catch (e2) {}
    doc.saveAs(f, op);
  } else if (fmt === "ai") {
    doc.saveAs(f);
  } else {
    throw new Error("unsupported export format: " + fmt + " (png|jpeg|svg|pdf|ai)");
  }

  return __j({
    ok: true,
    document: __docInfo(doc),
    file: String(f.fsName),
    format: fmt,
    bytes: f.length,
    scale: scale,
    width: Math.round(doc.width * scale),
    height: Math.round(doc.height * scale)
  });
}

function __save(p) {
  var doc = __getDoc(p);
  if (!p.path) throw new Error("save path required");
  var f = new File(String(p.path));
  if (!f.parent.exists) f.parent.create();
  var ext = String(f.name).toLowerCase();
  ext = ext.substring(ext.lastIndexOf(".") + 1);
  if (ext === "pdf") {
    var op = new PDFSaveOptions();
    try { op.artBoardClipping = true; } catch (e) {}
    doc.saveAs(f, op);
  } else {
    doc.saveAs(f);
  }
  return __j({ ok: true, document: __docInfo(doc), file: String(f.fsName), bytes: f.length });
}

function __open(p) {
  if (!p.path) throw new Error("open path required");
  var f = new File(String(p.path));
  if (!f.exists) throw new Error("file not found: " + p.path);
  var d = app.open(f);
  return __j({ ok: true, document: __docInfo(d) });
}

function __close(p) {
  var names = [];
  var rawSave = (p.saveOpt !== undefined && p.saveOpt !== null) ? p.saveOpt : p.save;
  var sSave = String(rawSave).toLowerCase();
  var saveOpt = (rawSave === true || sSave === "save" || sSave === "true") ? SaveOptions.SAVECHANGES : SaveOptions.DONOTSAVECHANGES;
  if (p.all) {
    for (var i = app.documents.length - 1; i >= 0; i--) {
      names.push(app.documents[i].name);
      app.documents[i].close(saveOpt);
    }
    return __j({ ok: true, closed: names, all: true });
  }
  var d = __getDoc(p);
  names.push(d.name);
  d.close(saveOpt);
  return __j({ ok: true, closed: names, all: false });
}

function __findItem(doc, p) {
  if (p.name !== undefined && p.name !== null && p.name !== "") {
    var it = __findByName(doc, p.name);
    if (!it) throw new Error("item not found: " + p.name);
    return it;
  }
  if (p.index !== undefined && p.index !== null) {
    var idx = __num(p.index, -1);
    if (idx < 0 || idx >= doc.pageItems.length) throw new Error("item index out of range: " + idx);
    return doc.pageItems[idx];
  }
  throw new Error("name or index required");
}

function __itemInfo(it, H, index) {
  var info = { id: index + 1, index: index, name: "", typename: it.typename, position: [0, 0], size: [0, 0], selected: false };
  try { info.name = String(it.name); } catch (eN) {}
  try {
    var b = it.geometricBounds;
    info.position = [b[0], H - b[1]];
    info.size = [b[2] - b[0], b[1] - b[3]];
  } catch (eB) {}
  return info;
}

function __select(p) {
  var doc = __getDoc(p);
  var H = doc.height;
  if (p.deselect) {
    try { doc.selection = null; } catch (eD) {}
    return __j({ ok: true, count: 0, items: [], deselected: true });
  }

  if (p.names && p.names.length) {
    var multi = [];
    var infos = [];
    for (var n = 0; n < p.names.length; n++) {
      var found = __findByName(doc, p.names[n]);
      if (!found) throw new Error("item not found: " + p.names[n]);
      multi.push(found);
    }
    try { doc.selection = multi; } catch (eSelMulti) {}
    for (var q = 0; q < multi.length; q++) {
      var qi = 0;
      for (var qk = 0; qk < doc.pageItems.length; qk++) { if (doc.pageItems[qk] === multi[q]) { qi = qk; break; } }
      var qinfo = __itemInfo(multi[q], H, qi);
      qinfo.selected = true;
      infos.push(qinfo);
    }
    return __j({ ok: true, count: infos.length, items: infos });
  }

  var target = null;
  if ((p.name !== undefined && p.name !== null && p.name !== "") || (p.index !== undefined && p.index !== null)) {
    target = __findItem(doc, p);
  }
  if (target) {
    try { doc.selection = [target]; } catch (eSel) {}
    var idx = 0;
    for (var k = 0; k < doc.pageItems.length; k++) {
      if (doc.pageItems[k] === target) { idx = k; break; }
    }
    var one = __itemInfo(target, H, idx);
    one.selected = true;
    return __j({ ok: true, count: 1, items: [one] });
  }

  var out = [];
  var matched = [];
  var wantType = p.typename === undefined || p.typename === null ? null : String(p.typename);
  for (var i = 0; i < doc.pageItems.length; i++) {
    var it = doc.pageItems[i];
    if (wantType && it.typename !== wantType) continue;
    matched.push(it);
    out.push(__itemInfo(it, H, i));
  }
  if (wantType) {
    try { doc.selection = matched; } catch (eSelAll) {}
    for (var m = 0; m < out.length; m++) out[m].selected = true;
  }
  return __j({ ok: true, count: out.length, items: out });
}

function __modify(p) {
  var doc = __getDoc(p);
  var it = __findItem(doc, p);
  var unit = p.unit;
  var H = doc.height;
  if (p.newName !== undefined && p.newName !== null) { try { it.name = String(p.newName); } catch (eR) {} }
  if (p.visible !== undefined) { try { it.hidden = !p.visible; } catch (eV) {} }
  if (p.locked !== undefined) { try { it.locked = p.locked; } catch (eL) {} }
  var isText = it.typename === "TextFrame";
  if (p.fillColor !== undefined && p.fillColor !== null) {
    if (__isNone(p.fillColor)) {
      try { it.filled = false; } catch (eF0) {}
    } else if (isText) {
      try { it.textRange.characterAttributes.fillColor = __color(p.fillColor); } catch (eFT) {}
    } else {
      it.filled = true;
      it.fillColor = __isGradient(p.fillColor) ? __gradient(doc, p.fillColor) : __color(p.fillColor);
    }
  }
  if (p.strokeColor !== undefined && p.strokeColor !== null) {
    if (__isNone(p.strokeColor)) {
      if (isText) { try { it.textRange.characterAttributes.strokeColor = __color("#ffffff"); } catch (eS0) {} }
      else { try { it.stroked = false; } catch (eS0b) {} }
    } else if (isText) {
      try { it.textRange.characterAttributes.strokeColor = __color(p.strokeColor); } catch (eST) {}
    } else {
      it.stroked = true;
      it.strokeColor = __color(p.strokeColor);
    }
  }
  if (p.strokeWeight !== undefined) {
    try { if (isText) it.textRange.characterAttributes.strokeWeight = __pt(p.strokeWeight, unit); else it.strokeWeight = __pt(p.strokeWeight, unit); } catch (eW) {}
  }
  if (p.opacity !== undefined) { try { it.opacity = __num(p.opacity, 100); } catch (eO) {} }
  if (p.blendMode !== undefined && p.blendMode !== null) { try { it.blendingMode = __blend(p.blendMode); } catch (eBm) {} }
  if (p.x !== undefined) { try { it.left = __pt(p.x, unit); } catch (eX) {} }
  if (p.y !== undefined) { try { it.top = H - __pt(p.y, unit); } catch (eY) {} }
  if (p.width !== undefined || p.height !== undefined) {
    try {
      var b = it.geometricBounds;
      var cw = b[2] - b[0];
      var ch = b[1] - b[3];
      var tw = p.width !== undefined ? __pt(p.width, unit) : cw;
      var th = p.height !== undefined ? __pt(p.height, unit) : ch;
      it.resize((cw > 0 ? tw / cw : 1) * 100, (ch > 0 ? th / ch : 1) * 100, true, true, true, true);
    } catch (eSz) {}
  }
  if (p.rotate !== undefined) { try { it.rotate(__num(p.rotate, 0)); } catch (eRot) {} }
  if (p.z !== undefined && p.z !== null) {
    var z = String(p.z).toLowerCase();
    try {
      if (z === "front") it.zOrder(ZOrderMethod.BRINGTOFRONT);
      else if (z === "back") it.zOrder(ZOrderMethod.SENDTOBACK);
      else if (z === "forward") it.zOrder(ZOrderMethod.BRINGFORWARD);
      else if (z === "backward") it.zOrder(ZOrderMethod.SENDBACKWARD);
    } catch (eZ) {}
  }
  return __j({ ok: true, modified: true });
}

function __delete(p) {
  var doc = __getDoc(p);
  var it = __findItem(doc, p);
  var name = "";
  try { name = String(it.name); } catch (eN) {}
  it.remove();
  return __j({ ok: true, deleted: name || undefined });
}

function __duplicate(p) {
  var doc = __getDoc(p);
  var it = __findItem(doc, p);
  var c = it.duplicate();
  var unit = p.unit;
  if (p.dx !== undefined || p.dy !== undefined) {
    try {
      c.left = it.left + __pt(p.dx, unit);
      c.top = it.top - __pt(p.dy, unit);
    } catch (eM) {}
  }
  if (p.newName !== undefined && p.newName !== null) { try { c.name = String(p.newName); } catch (eN) {} }
  return __j({ ok: true, duplicated: true });
}

function __transform(p) {
  var doc = __getDoc(p);
  var it = __findItem(doc, p);
  if (p.rotate !== undefined) { try { it.rotate(__num(p.rotate, 0)); } catch (eRot) {} }
  var sx = p.sx !== undefined ? __num(p.sx, 100) : __num(p.scale, 100);
  var sy = p.sy !== undefined ? __num(p.sy, 100) : __num(p.scale, 100);
  if (sx !== 100 || sy !== 100) {
    try { it.resize(sx, sy, true, true, true, true); }
    catch (eSz) { try { it.resize(sx, sy); } catch (eSz2) {} }
  }
  if (p.dx !== undefined || p.dy !== undefined) {
    try { it.translate(__pt(p.dx, p.unit), -__pt(p.dy, p.unit)); } catch (eTr) {}
  }
  return __j({ ok: true, transformed: true });
}

function __layers(p) {
  var doc = __getDoc(p);
  if (p.name !== undefined && p.name !== null && p.name !== "") {
    var lay = null;
    for (var i = 0; i < doc.layers.length; i++) {
      if (String(doc.layers[i].name) === String(p.name)) { lay = doc.layers[i]; break; }
    }
    if (!lay) throw new Error("layer not found: " + p.name);
    if (p.visible !== undefined) { try { lay.visible = p.visible; } catch (eV) {} }
    if (p.locked !== undefined) { try { lay.locked = p.locked; } catch (eL) {} }
    if (p.newName !== undefined && p.newName !== null && p.newName !== "") {
      try { lay.name = String(p.newName); } catch (eRn) {}
    }
    return __j({ ok: true, name: String(lay.name), visible: lay.visible, locked: lay.locked });
  }
  var out = [];
  for (var j = 0; j < doc.layers.length; j++) {
    var l = doc.layers[j];
    out.push({ name: String(l.name), visible: l.visible, locked: l.locked });
  }
  return __j({ ok: true, count: out.length, layers: out });
}

function __group(p) {
  var doc = __getDoc(p);
  var names = [];
  if (p.name !== undefined && p.name !== null && p.name !== "") {
    names.push(String(p.name));
  } else if (p.items && p.items.length) {
    for (var i = 0; i < p.items.length; i++) names.push(String(p.items[i]));
  } else {
    throw new Error("name or items required");
  }
  var targets = [];
  for (var k = 0; k < names.length; k++) {
    var t = __findByName(doc, names[k]);
    if (t) targets.push(t);
  }
  if (!targets.length) throw new Error("no matching items found");
  var grp = doc.groupItems.add();
  try { grp.name = "group_" + (new Date()).getTime(); } catch (eGn) {}
  if (p.groupName !== undefined && p.groupName !== null) { try { grp.name = String(p.groupName); } catch (eGn2) {} }
  for (var m = 0; m < targets.length; m++) {
    targets[m].move(grp, ElementPlacement.INSIDE);
  }
  return __j({ ok: true, group: String(grp.name), count: targets.length });
}

function __ungroup(p) {
  var doc = __getDoc(p);
  var grp = __findItem(doc, p);
  if (grp.typename !== "GroupItem") throw new Error("item is not a group: " + grp.typename);
  var moved = 0;
  while (grp.pageItems.length > 0) {
    grp.pageItems[0].move(grp.parent, ElementPlacement.PLACEATEND);
    moved++;
  }
  grp.remove();
  return __j({ ok: true, ungrouped: moved });
}

function __effect(p) {
  var doc = __getDoc(p);
  var it = __findItem(doc, p);
  var type = String(p.type || p.effect || "").toLowerCase();
  if (type === "shadow" || type === "dropshadow") {
    var sh = it.duplicate();
    try {
      if (sh.typename === "CompoundPathItem" || sh.typename === "GroupItem") {
        /* complex item: only offset */
      } else {
        sh.filled = true;
        sh.fillColor = __color(p.color || "#808080");
        sh.stroked = false;
      }
    } catch (eF) {}
    var dx = __num(p.dx, 8);
    var dy = __num(p.dy, 8);
    try { sh.left = it.left + __pt(dx, p.unit); sh.top = it.top - __pt(dy, p.unit); } catch (eM) {}
    try { sh.zOrder(ZOrderMethod.SENDTOBACK); } catch (eZ) {}
    return __j({ ok: true, effect: "shadow-simulated" });
  }
  if (type === "outline" || type === "outlinestroke") {
    try {
      it.selected = true;
      app.executeMenuCommand("Outline Stroke");
      doc.selection = null;
      return __j({ ok: true, effect: "outlineStroke" });
    } catch (eO) {
      try { doc.selection = null; } catch (eD) {}
      throw new Error("Outline Stroke failed: " + eO.message);
    }
  }
  throw new Error("unknown effect type: " + (type || "(empty)") + " (supported: shadow, outlineStroke)");
}

function __pathfinder(p) {
  var doc = __getDoc(p);
  var map = {
    unite: "Live Pathfinder Add",
    add: "Live Pathfinder Add",
    minus: "Live Pathfinder Subtract",
    minusfront: "Live Pathfinder Subtract",
    subtract: "Live Pathfinder Subtract",
    intersect: "Live Pathfinder Intersect",
    exclude: "Live Pathfinder Exclude",
    divide: "Live Pathfinder Divide",
    outline: "Live Pathfinder Outline"
  };
  var op = String(p.operation || p.mode || "unite").toLowerCase().replace(/[^a-z]/g, "");
  var menu = map[op];
  if (!menu) throw new Error("unknown pathfinder operation: " + op);

  var targets = [];
  if (p.items && p.items.length) {
    for (var i = 0; i < p.items.length; i++) {
      var t = __findByName(doc, p.items[i]);
      if (!t) throw new Error("item not found: " + p.items[i]);
      targets.push(t);
    }
  } else {
    try { for (var s = 0; s < doc.selection.length; s++) targets.push(doc.selection[s]); } catch (eSel) {}
  }
  if (!targets.length) throw new Error("items or current selection required (run ai_select first)");

  var gp = doc.groupItems.add();
  try { gp.name = "pathfinder_" + op + "_" + (new Date()).getTime(); } catch (eGn) {}
  for (var m = 0; m < targets.length; m++) targets[m].move(gp, ElementPlacement.PLACEATEND);
  try {
    gp.selected = true;
    app.executeMenuCommand(menu);
    app.executeMenuCommand("expandStyle");
    app.executeMenuCommand("ungroup");
    try { doc.selection = null; } catch (eD) {}
  } catch (ePf) {
    try { doc.selection = null; } catch (eD2) {}
    throw new Error("pathfinder failed: " + ePf.message);
  }
  return __j({ ok: true, operation: op, count: targets.length });
}

function __gradientCmd(p) {
  var doc = __getDoc(p);
  var it = __findItem(doc, p);
  var spec = p.gradient;
  if (!spec && p.colors) spec = { colors: p.colors };
  if (!spec) throw new Error("gradient or colors required");
  it.filled = true;
  it.fillColor = __gradient(doc, spec);
  return __j({ ok: true, gradientApplied: true });
}

function __mask(p) {
  var doc = __getDoc(p);
  var it = __findItem(doc, p);
  var H = doc.height;
  var b = it.geometricBounds;
  var left = p.x !== undefined ? __pt(p.x, p.unit) : b[0];
  var top = p.y !== undefined ? H - __pt(p.y, p.unit) : b[1];
  var w = p.width !== undefined ? __pt(p.width, p.unit) : b[2] - b[0];
  var h = p.height !== undefined ? __pt(p.height, p.unit) : b[1] - b[3];
  var rect = doc.paths.add();
  rect.filled = false;
  rect.stroked = false;
  rect.geometricBounds = [left, top, left + w, top - h];
  var grp = doc.groupItems.add();
  it.move(grp, ElementPlacement.INSIDE);
  rect.move(grp, ElementPlacement.INSIDE);
  rect.zOrder(ZOrderMethod.BRINGTOFRONT);
  rect.clippingMask = true;
  grp.clipped = true;
  return __j({ ok: true, masked: true, group: String(grp.name) });
}

function __textStyle(p) {
  var doc = __getDoc(p);
  var tf = __findItem(doc, p);
  if (tf.typename !== "TextFrame") throw new Error("item is not a TextFrame: " + tf.typename);
  if (p.text !== undefined && p.text !== null) tf.contents = String(p.text);
  var ca = tf.textRange.characterAttributes;
  if (p.font !== undefined && p.font !== null) { try { ca.textFont = __font(p.font); } catch (eF) {} }
  if (p.size !== undefined) { try { ca.size = __pt(p.size, p.unit); } catch (eS) {} }
  if (p.fillColor !== undefined && p.fillColor !== null && !__isNone(p.fillColor)) {
    try { ca.fillColor = __color(p.fillColor); } catch (eC) {}
  }
  if (p.strokeColor !== undefined && p.strokeColor !== null && !__isNone(p.strokeColor)) {
    try { ca.strokeColor = __color(p.strokeColor); } catch (eS2) {}
  }
  if (p.strokeWeight !== undefined && p.strokeWeight !== null) {
    try { ca.strokeWeight = __pt(p.strokeWeight, p.unit); } catch (eS3) {}
  }
  if (p.leading !== undefined) {
    try { ca.autoLeading = false; ca.leading = __pt(p.leading, p.unit); } catch (eL) {}
  }
  if (p.tracking !== undefined) { try { ca.tracking = Math.round(__num(p.tracking, 0)); } catch (eT) {} }
  if (p.kerning !== undefined) { try { ca.kerning = Math.round(__num(p.kerning, 0)); } catch (eK) {} }
  return __j({ ok: true, textStyleApplied: true });
}

function __help() {
  return __j({
    ok: true,
    libVersion: __AI_BRIDGE_VERSION,
    commands: [
      "status", "newDoc", "draw", "place", "trace", "recolor",
      "crop", "export", "save", "open", "close",
      "select", "modify", "delete", "duplicate", "transform",
      "layers", "group", "ungroup", "effect", "pathfinder",
      "gradient", "mask", "textStyle", "help"
    ],
    tracingPresets: [
      "高色", "低色", "灰度", "黑白", "轮廓", "自动颜色", "默认",
      "高保真度照片", "低保真度照片", "3 色", "6 色", "16 色",
      "灰阶", "黑白徽标", "素描图稿", "剪影", "线稿图", "技术绘图"
    ],
    colorFormats: ["#rrggbb", "#rgb", "red", "[r,g,b]", "[c,m,y,k]", "{r,g,b}", "{c,m,y,k}"],
    elementTypes: ["rect", "ellipse", "line", "path", "polygon", "star", "text", "image"],
    blendModes: ["normal", "multiply", "screen", "overlay", "darken", "lighten", "colorDodge", "colorBurn", "hardLight", "softLight", "difference", "exclusion", "hue", "saturation", "color", "luminosity"]
  });
}

/* ------------------------------ dispatch ------------------------------ */

function __dispatch(cmd, p) {
  try { app.userInteractionLevel = UserInteractionLevel.DONTDISPLAYALERTS; } catch (eU) {}
  p = p || {};
  if (cmd === "status") return __status(p);
  if (cmd === "newDoc") return __newDoc(p);
  if (cmd === "draw") return __draw(p);
  if (cmd === "place") return __place(p);
  if (cmd === "trace") return __trace(p);
  if (cmd === "recolor") return __recolor(p);
  if (cmd === "crop") return __crop(p);
  if (cmd === "export") return __export(p);
  if (cmd === "save") return __save(p);
  if (cmd === "open") return __open(p);
  if (cmd === "close") return __close(p);
  if (cmd === "select") return __select(p);
  if (cmd === "modify") return __modify(p);
  if (cmd === "delete") return __delete(p);
  if (cmd === "duplicate") return __duplicate(p);
  if (cmd === "transform") return __transform(p);
  if (cmd === "layers") return __layers(p);
  if (cmd === "group") return __group(p);
  if (cmd === "ungroup") return __ungroup(p);
  if (cmd === "effect") return __effect(p);
  if (cmd === "pathfinder") return __pathfinder(p);
  if (cmd === "gradient") return __gradientCmd(p);
  if (cmd === "mask") return __mask(p);
  if (cmd === "textStyle") return __textStyle(p);
  if (cmd === "help") return __help(p);
  throw new Error("unknown command: " + cmd);
}
