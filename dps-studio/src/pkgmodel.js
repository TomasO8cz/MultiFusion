// Package -> 3D model description. Pure functions (used by the app and by tools/gen-models.mjs).
//
// describePackage() reads the footprint exactly as the user's library defines it (pad positions,
// pad sizes, silkscreen/documentation outline) and returns a small JSON "spec" + a stable key.
// The spec is what the Blender generator (tools/blender/gen_models.py) turns into a mesh: leads
// always end exactly at the library's pads, the body follows the footprint outline.

import { kids } from "./xml.js";
import { BBox, arcPoints } from "./geometry.js";

const r2 = (v) => Math.round(v * 20) / 20; // 0.05 mm: coarse enough to share models, fine enough for leads

/** Silkscreen / documentation outline of a package (layers 21 and 51), without texts. */
export function bodyOutline(pkg) {
  const box = new BBox();
  let round = null; // biggest circle on the outline layers
  const straight = []; // straight wires (to find the flat side of a TO-92)
  for (const c of kids(pkg.node)) {
    const a = c.attrs;
    const layer = Number(a.layer || 0);
    if (layer !== 21 && layer !== 51) continue;
    if (c.name === "wire") {
      if (!+a.curve) straight.push([+a.x1, +a.y1, +a.x2, +a.y2]);
      for (const [x, y] of arcPoints(+a.x1, +a.y1, +a.x2, +a.y2, a.curve, 10)) box.add(x, y);
    } else if (c.name === "rectangle") {
      box.add(+a.x1, +a.y1).add(+a.x2, +a.y2);
    } else if (c.name === "circle") {
      const rad = +a.radius;
      box.add(+a.x, +a.y, rad);
      if (!round || rad > round.r) round = { x: +a.x, y: +a.y, r: rad };
    } else if (c.name === "polygon") {
      for (const v of kids(c, "vertex")) box.add(+v.attrs.x, +v.attrs.y);
    }
  }
  if (box.empty || box.w > 80 || box.h > 80) return null;
  // flat side: longest axis-aligned straight wire lying on the outline's edge
  let flat = null, best = 0;
  for (const [x1, y1, x2, y2] of straight) {
    const L = Math.hypot(x2 - x1, y2 - y1);
    const t = 0.15;
    let side = null;
    if (Math.abs(x1 - x2) < 1e-6) side = Math.abs(x1 - box.x1) < t ? "x-" : Math.abs(x1 - box.x2) < t ? "x+" : null;
    else if (Math.abs(y1 - y2) < 1e-6) side = Math.abs(y1 - box.y1) < t ? "y-" : Math.abs(y1 - box.y2) < t ? "y+" : null;
    if (side && L > best) { best = L; flat = side; }
  }
  return { box, round, flat };
}

function padList(pkg) {
  return [...pkg.pads.entries()].map(([n, p]) => ({ n, x: p.x, y: p.y, w: p.w, h: p.h, drill: p.drill, smd: p.kind === "smd" }));
}

const FAMILIES = [
  // order matters: first match wins
  ["terminal", /ARK|WAGO|SVORK|MKDS|PHOENIX|CZM|W237|TERMINAL|^BLOCK/],
  ["to92", /(^|[^A-Z0-9])TO-?92|^TO-?92/],
  ["can", /^TO-?(3|18|39|99|5|46)(\b|$|[^0-9])|^CAN\d|TO-?18|TO-?39/],
  ["power", /TO-?(126|127|218|220|247|202|246|3P|3PN|264)|SOT-?(82|93|32)|^TO220|^TO218|^TO126|PENTAWAT|MULTIWATT|D2PAK|DPAK/],
];

/**
 * @param {Package} pkg    library package (pads Map + node)
 * @param {string} name    package name
 * @param {string} prefix  reference prefix of the deviceset using it ("R", "C", "Q"...)
 */
export function describePackage(pkg, name, prefix = "") {
  const pads = padList(pkg);
  if (!pads.length) return null;
  const upper = String(name).toUpperCase();
  const pre = (String(prefix).toUpperCase().match(/^[A-Z]+/) || [""])[0];
  const out = bodyOutline(pkg);
  const smd = pads.every((p) => p.smd);
  const tht = pads.some((p) => !p.smd);
  const nrm = (p) => [r2(p.x), r2(p.y), r2(p.w), r2(p.h), r2(p.drill), p.smd ? 1 : 0];
  const spec = { pads: pads.map(nrm), pre: pre.startsWith("LED") ? "LD" : pre.slice(0, 1) };
  if (out) {
    spec.body = [r2(out.box.x1), r2(out.box.y1), r2(out.box.x2), r2(out.box.y2)];
    if (out.round && out.round.r * 2 > 0.8 * Math.max(out.box.w, out.box.h) && Math.abs(out.box.w - out.box.h) < 0.35 * Math.max(out.box.w, out.box.h)) {
      spec.round = [r2(out.round.x), r2(out.round.y), r2(out.round.r)];
    }
  }
  const [minx, maxx, miny, maxy] = [Math.min(...pads.map((p) => p.x)), Math.max(...pads.map((p) => p.x)), Math.min(...pads.map((p) => p.y)), Math.max(...pads.map((p) => p.y))];
  const spanX = maxx - minx, spanY = maxy - miny;
  const rowsX = new Set(pads.map((p) => Math.round(p.x * 10))).size; // distinct columns
  const rowsY = new Set(pads.map((p) => Math.round(p.y * 10))).size;
  const n = pads.length;

  let fam = null;
  if (smd) {
    if (n === 2) fam = /MELF|SOD-?80|SOD-?87|DO-?213|LL-?34|LL-?41/.test(upper) ? "melf" : /^(SM[ABC]\b|SMA|SMB|SMC|DO-?21[4-9])|SOD-?(123|323|106)/.test(upper) ? "smdiode" : "chip";
    else fam = "gull";
  } else {
    for (const [f, re] of FAMILIES) if (re.test(upper)) { fam = f; break; }
    if (!fam) {
      const twoRows = (rowsX === 2 && rowsY > 2 && n >= 4 && spanX >= 4.5) || (rowsY === 2 && rowsX > 2 && n >= 4 && spanY >= 4.5) || (rowsX === 2 && rowsY === 2 && n === 4 && Math.min(spanX, spanY) >= 4.5);
      if (twoRows && !/CAP|^C|LED|RELE|REL_|^R_?\d|TRIM|CONN|ARK|PSH|CZM/.test(upper)) fam = "dip";
    }
    if (!fam && n >= 3 && (rowsX === 1 || rowsY === 1)) fam = /ARK|WAGO|SVORK|TERM|MKDS|PHOENIX|CZM|W237/.test(upper) ? "terminal" : /^(SIL|SIP|PIN|PSH|PH|S\dG|JUM|HDR|MLW|LSTA|PWRCON|POJ)/.test(upper) || n >= 3 ? "header" : null;
    if (!fam && n === 2) {
      const round = !!spec.round;
      if (/LED|^L-|HDSP/.test(upper) || pre === "LED") fam = "led";
      else if (/^C_?EL|^C-EL|ELKO|^E\d|^EB|^EU|^UD-|CPOL|^TT\d|^SANYO|^PANASONIC|^CAN\d/.test(upper) || (pre === "C" && round)) fam = "radial";
      else if (/0204|0207|0309|0411|0414|0516|0613|0617|0922|^P0\d|DO-?\d|^DO\d|^R_?[0-9_.,]+W?$|^R\d|^0?\d+W|R_{1,2}\d|^R-|^R_|SOD-?\d|^D\d|^D-|^TO-?3\b|RDH|TFI|^SF|^VTA|^MBS|^MA\d/.test(upper) && !/^C/.test(upper)) fam = "axial";
      else if (round && pre !== "R" && pre !== "D") fam = "radial";
      else fam = pre === "R" || pre === "D" ? "axial" : "box";
    }
    if (!fam) fam = "box";
  }
  spec.f = fam;
  if (fam === "radial" && (/ELEKTRO|ELYT|^C_?EL|^C-EL|ELKO|CPOL|^E\d|^UD-|^EB\d|^EU\d|^TT\d|SANYO|PANASONIC/.test(upper) || (pre === "C" && spec.round))) spec.el = 1;
  const p1 = pads.find((p) => p.n === "1") || pads[0];
  spec.p1 = [r2(p1.x), r2(p1.y)];
  const pk = pads.find((p) => /^(K|C|CATH)/i.test(p.n)) || pads[pads.length - 1];
  spec.pk = [r2(pk.x), r2(pk.y)]; // cathode-ish pad (diode band)
  if (out?.flat) spec.flat = out.flat;
  // height hints that need the package name
  if (fam === "radial" || fam === "led") {
    const m = upper.match(/(?:^|[^0-9])(\d{1,2}(?:[.,]\d)?)\s*X\s*(\d{1,2}(?:[.,]\d)?)|E[0-9,]+-(\d{1,2}(?:,\d)?)$/);
    if (m) { const h = m[2] || m[3]; if (h) spec.hh = r2(parseFloat(h.replace(",", "."))); }
  }
  spec.span = [r2(spanX), r2(spanY)];
  // power / dip etc: which way do the pads run (leads side) - derived in Blender from pads
  // key: stable hash of the spec
  const json = JSON.stringify(spec);
  spec.key = `${fam}-${hash(json)}`;
  return spec;
}

function hash(s) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; }
  return h.toString(36);
}

/** Model key for a package (cached on the package object). */
export function modelKeyFor(pkg, name, prefix = "") {
  const c = (pkg._modelSpec ||= new Map());
  const p = (String(prefix).toUpperCase().match(/^[A-Z]+/) || [""])[0].slice(0, 2);
  if (!c.has(p)) c.set(p, describePackage(pkg, name, p));
  return c.get(p);
}
