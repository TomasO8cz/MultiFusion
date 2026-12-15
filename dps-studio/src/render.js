// Drawing model of a .brd / .sch (EAGLE XML) as simple primitives in mm, shared by the on-screen
// previews (SVG) and the printed PDFs. Everything is read back from the generated files, so the
// printouts show exactly what Fusion will open.
//
// Scene item kinds (all coordinates in mm, y up):
//   {t:"line", pts, w, layer}          stroked polyline, round caps
//   {t:"poly", pts, layer, w?}         filled polygon
//   {t:"circle", x, y, r, w, layer}    w = 0 -> filled disc
//   {t:"pad", pts | (x,y,r), layer}    copper of a pad/via (filled), with .hole radius
//   {t:"text", x, y, s, size, angle, mirror, spin, align, layer}

import { parseXml, kid, kids, path, textOf } from "./xml.js";
import { arcPoints, parseRot, xform } from "./geometry.js";
import { textWidth, EM_PER_SIZE, CAP } from "./font.js";

const MIRROR_LAYER = { 1: 16, 16: 1, 21: 22, 22: 21, 25: 26, 26: 25, 27: 28, 28: 27, 29: 30, 30: 29, 31: 32, 32: 31, 35: 36, 36: 35, 39: 40, 40: 39, 41: 42, 42: 41, 51: 52, 52: 51 };
const num = (v, d = 0) => {
  const x = parseFloat(v);
  return Number.isFinite(x) ? x : d;
};
// Fusion's extended-layer files use 304 for Bottom
const normLayer = (l) => (l === 304 ? 16 : l);

// ----------------------------------------------------------------------------- primitives
function prims(node, T, rot, scene, ctx) {
  const mir = rot.mirror;
  const L = (l) => {
    const n = normLayer(num(l, -1));
    return mir && MIRROR_LAYER[n] ? MIRROR_LAYER[n] : n;
  };
  for (const c of kids(node)) {
    const a = c.attrs;
    if (c.name === "wire") {
      const pts = arcPoints(num(a.x1), num(a.y1), num(a.x2), num(a.y2), a.curve, 10).map(([x, y]) => T(x, y));
      scene.push({ t: "line", pts, w: num(a.width), layer: L(a.layer) });
    } else if (c.name === "circle") {
      const [x, y] = T(num(a.x), num(a.y));
      scene.push({ t: "circle", x, y, r: num(a.radius), w: num(a.width), layer: L(a.layer) });
    } else if (c.name === "rectangle") {
      const cx = (num(a.x1) + num(a.x2)) / 2;
      const cy = (num(a.y1) + num(a.y2)) / 2;
      const pts = [[a.x1, a.y1], [a.x2, a.y1], [a.x2, a.y2], [a.x1, a.y2]].map(([x, y]) => {
        const [rx, ry] = xform(num(x) - cx, num(y) - cy, a.rot || "R0", cx, cy);
        return T(rx, ry);
      });
      scene.push({ t: "poly", pts, layer: L(a.layer) });
    } else if (c.name === "polygon") {
      const pts = kids(c, "vertex").map((v) => T(num(v.attrs.x), num(v.attrs.y)));
      if (pts.length > 2) scene.push({ t: "poly", pts, layer: L(a.layer), w: num(a.width) });
    } else if (c.name === "text") {
      const raw = textOf(c);
      const s = ctx.subst ? ctx.subst(raw, a) : raw;
      if (s === null || s === undefined || s === "") continue;
      const [x, y] = T(num(a.x), num(a.y));
      const tr = parseRot(a.rot);
      scene.push({
        t: "text", x, y, s, size: num(a.size, 1.778), layer: L(a.layer), align: a.align || "bottom-left",
        angle: (rot.mirror ? -tr.angle : tr.angle) + rot.angle, mirror: rot.mirror !== tr.mirror, spin: tr.spin, font: a.font,
      });
    } else if (c.name === "pad") {
      const [x, y] = T(num(a.x), num(a.y));
      const drill = num(a.drill, 0.8);
      let d = num(a.diameter, 0);
      if (!d) d = drill + 2 * Math.min(Math.max(drill * 0.25, 0.254), 0.508);
      const pr = parseRot(a.rot).angle + rot.angle;
      scene.push(padItem(x, y, a.shape || "round", d, pr, drill, 17));
    } else if (c.name === "smd") {
      const [x, y] = T(num(a.x), num(a.y));
      const ang = ((parseRot(a.rot).angle + rot.angle) * Math.PI) / 180;
      const dx = num(a.dx) / 2;
      const dy = num(a.dy) / 2;
      const pts = [[-dx, -dy], [dx, -dy], [dx, dy], [-dx, dy]].map(([u, v]) => [x + u * Math.cos(ang) - v * Math.sin(ang), y + u * Math.sin(ang) + v * Math.cos(ang)]);
      scene.push({ t: "pad", pts, layer: L(a.layer || 1), smd: true, hole: 0 });
    } else if (c.name === "hole") {
      const [x, y] = T(num(a.x), num(a.y));
      scene.push({ t: "circle", x, y, r: num(a.drill) / 2, w: 0.1, layer: 45 });
      scene.push({ t: "hole", x, y, r: num(a.drill) / 2, layer: 45 });
    }
  }
}

function padItem(x, y, shape, d, angleDeg, drill, layer) {
  const r = d / 2;
  const ang = (angleDeg * Math.PI) / 180;
  const R = (u, v) => [x + u * Math.cos(ang) - v * Math.sin(ang), y + u * Math.sin(ang) + v * Math.cos(ang)];
  let pts = null;
  if (shape === "square") pts = [[-r, -r], [r, -r], [r, r], [-r, r]].map(([u, v]) => R(u, v));
  else if (shape === "octagon") {
    const k = r * Math.tan(Math.PI / 8);
    pts = [[r, -k], [r, k], [k, r], [-k, r], [-r, k], [-r, -k], [-k, -r], [k, -r]].map(([u, v]) => R(u, v));
  } else if (shape === "long" || shape === "offset") {
    const off = shape === "offset" ? r : 0;
    pts = [];
    for (let i = 0; i <= 12; i++) {
      const t = -Math.PI / 2 + (i * Math.PI) / 12;
      pts.push(R(off + r + r * Math.cos(t), r * Math.sin(t)));
    }
    for (let i = 0; i <= 12; i++) {
      const t = Math.PI / 2 + (i * Math.PI) / 12;
      pts.push(R(off - r + r * Math.cos(t), r * Math.sin(t)));
    }
  }
  return pts ? { t: "pad", pts, layer, hole: drill / 2, x, y } : { t: "pad", x, y, r, layer, hole: drill / 2 };
}

// ----------------------------------------------------------------------------- dimensions
function dimension(a, scene) {
  const x1 = num(a.x1);
  const y1 = num(a.y1);
  const x2 = num(a.x2);
  const y2 = num(a.y2);
  const x3 = num(a.x3);
  const y3 = num(a.y3);
  const layer = num(a.layer, 47);
  const ts = num(a.textsize, 1.778);
  const w = num(a.width, 0.13);
  const type = a.dtype || "parallel";
  let p1;
  let p2;
  let dir;
  if (type === "horizontal") {
    p1 = [x1, y3];
    p2 = [x2, y3];
    dir = [Math.sign(x2 - x1) || 1, 0];
  } else if (type === "vertical") {
    p1 = [x3, y1];
    p2 = [x3, y2];
    dir = [0, Math.sign(y2 - y1) || 1];
  } else {
    const L = Math.hypot(x2 - x1, y2 - y1) || 1;
    dir = [(x2 - x1) / L, (y2 - y1) / L];
    const nrm = [-dir[1], dir[0]];
    const off = (x3 - x1) * nrm[0] + (y3 - y1) * nrm[1];
    p1 = [x1 + nrm[0] * off, y1 + nrm[1] * off];
    p2 = [x2 + nrm[0] * off, y2 + nrm[1] * off];
  }
  const len = Math.hypot(p2[0] - p1[0], p2[1] - p1[1]);
  // extension lines (from the measured points to a bit beyond the dimension line)
  for (const [[px, py], [qx, qy]] of [[[x1, y1], p1], [[x2, y2], p2]]) {
    const L = Math.hypot(qx - px, qy - py);
    if (L < 0.05) continue;
    const ux = (qx - px) / L;
    const uy = (qy - py) / L;
    scene.push({ t: "line", pts: [[px + ux * 0.5, py + uy * 0.5], [qx + ux * 1.0, qy + uy * 1.0]], w, layer });
  }
  scene.push({ t: "line", pts: [p1, p2], w, layer });
  const al = Math.min(ts * 0.9, len / 3);
  const aw = al * 0.22;
  const nrm = [-dir[1], dir[0]];
  for (const [p, s] of [[p1, 1], [p2, -1]]) {
    const tip = p;
    const base = [p[0] + dir[0] * al * s, p[1] + dir[1] * al * s];
    scene.push({ t: "poly", pts: [tip, [base[0] + nrm[0] * aw, base[1] + nrm[1] * aw], [base[0] - nrm[0] * aw, base[1] - nrm[1] * aw]], layer });
  }
  // value above the dimension line, readable (angle in (-90°, 90°])
  let angle = (((Math.atan2(dir[1], dir[0]) * 180) / Math.PI) % 360 + 360) % 360;
  if (angle > 90 + 1e-6 && angle <= 270 + 1e-6) angle = (angle + 180) % 360;
  const r = (angle * Math.PI) / 180;
  const up = [-Math.sin(r), Math.cos(r)];
  const mid = [(p1[0] + p2[0]) / 2 + up[0] * ts * 0.25, (p1[1] + p2[1]) / 2 + up[1] * ts * 0.25];
  scene.push({ t: "text", x: mid[0], y: mid[1], s: len.toFixed(2), size: ts, angle, mirror: false, align: "bottom-center", layer, vector: true });
}

// ----------------------------------------------------------------------------- board
export function boardScene(brdText) {
  const root = parseXml(brdText);
  const board = path(root, "drawing/board");
  const scene = [];
  const libs = new Map();
  for (const l of kids(kid(board, "libraries"), "library")) {
    const pk = new Map(kids(kid(l, "packages"), "package").map((p) => [p.attrs.name, p]));
    libs.set(l.attrs.name, pk);
  }
  const ID = { mirror: false, angle: 0 };
  const plain = kid(board, "plain");
  prims(plain, (x, y) => [x, y], ID, scene, {});
  for (const d of kids(plain, "dimension")) dimension(d.attrs, scene);
  for (const e of kids(kid(board, "elements"), "element")) {
    const a = e.attrs;
    const pkg = libs.get(a.library)?.get(a.package);
    if (!pkg) continue;
    const rot = parseRot(a.rot);
    const ex = num(a.x);
    const ey = num(a.y);
    const T = (x, y) => xform(x, y, rot, ex, ey);
    const attrs = new Map(kids(e, "attribute").map((x) => [String(x.attrs.name).toUpperCase(), x.attrs]));
    const smashed = (k) => attrs.has(k) && attrs.get(k).x !== undefined;
    prims(pkg, T, rot, scene, {
      subst: (raw) => {
        if (/^>NAME$/i.test(raw)) return smashed("NAME") ? null : a.name;
        if (/^>VALUE$/i.test(raw)) return smashed("VALUE") ? null : a.value || "";
        if (raw.startsWith(">")) return null;
        return raw;
      },
    });
    for (const [k, at] of attrs) {
      if (at.x === undefined || at.display === "off" || (k !== "NAME" && k !== "VALUE")) continue;
      const tr = parseRot(at.rot);
      const s = k === "NAME" ? a.name : a.value || "";
      scene.push({
        t: "text", x: num(at.x), y: num(at.y), s: at.display === "name" ? k : at.display === "both" ? `${k} = ${s}` : s,
        size: num(at.size, 1.778), layer: normLayer(num(at.layer, 25)), angle: tr.angle, mirror: tr.mirror, spin: tr.spin, align: at.align || "bottom-left",
      });
    }
    // origin cross (tOrigins)
    scene.push({ t: "line", pts: [[ex - 0.5, ey], [ex + 0.5, ey]], w: 0.05, layer: 23 });
    scene.push({ t: "line", pts: [[ex, ey - 0.5], [ex, ey + 0.5]], w: 0.05, layer: 23 });
  }
  for (const s of kids(kid(board, "signals"), "signal")) {
    for (const c of kids(s)) {
      const a = c.attrs;
      if (c.name === "wire") {
        const pts = arcPoints(num(a.x1), num(a.y1), num(a.x2), num(a.y2), a.curve, 10);
        scene.push({ t: "line", pts, w: num(a.width), layer: normLayer(num(a.layer)), net: s.attrs.name });
      } else if (c.name === "via") {
        const drill = num(a.drill, 0.6);
        let d = num(a.diameter, 0);
        if (!d) d = drill + 2 * Math.min(Math.max(drill * 0.25, 0.2), 0.508);
        scene.push(padItem(num(a.x), num(a.y), a.shape || "round", d, 0, drill, 18));
      }
    }
  }
  return scene;
}

// ----------------------------------------------------------------------------- schematic
export function schematicScene(schText) {
  const root = parseXml(schText);
  const sch = path(root, "drawing/schematic");
  const scene = [];
  const libs = new Map();
  for (const l of kids(kid(sch, "libraries"), "library")) {
    libs.set(l.attrs.name, {
      symbols: new Map(kids(kid(l, "symbols"), "symbol").map((s) => [s.attrs.name, s])),
      devicesets: new Map(kids(kid(l, "devicesets"), "deviceset").map((d) => [d.attrs.name, d])),
    });
  }
  const parts = new Map(kids(kid(sch, "parts"), "part").map((p) => [p.attrs.name, p.attrs]));
  const sheet = kids(kid(sch, "sheets"), "sheet")[0];
  if (!sheet) return scene;
  const ID = { mirror: false, angle: 0 };
  prims(kid(sheet, "plain"), (x, y) => [x, y], ID, scene, {});
  for (const inst of kids(kid(sheet, "instances"), "instance")) {
    const ia = inst.attrs;
    const part = parts.get(ia.part);
    if (!part) continue;
    const lib = libs.get(part.library);
    const ds = lib?.devicesets.get(part.deviceset);
    if (!ds) continue;
    const gates = kids(kid(ds, "gates"), "gate");
    const gate = gates.find((g) => g.attrs.name === ia.gate);
    const sym = gate && lib.symbols.get(gate.attrs.symbol);
    if (!sym) continue;
    const device = kids(kid(ds, "devices"), "device").find((d) => (d.attrs.name || "") === (part.device || ""));
    const pads = new Map();
    if (device) {
      for (const c of kids(kid(device, "connects"), "connect")) if (c.attrs.gate === ia.gate) pads.set(c.attrs.pin, c.attrs.pad);
    }
    const value = part.value !== undefined ? part.value : defaultValue(ds.attrs.name, part.device || "", part.technology || "");
    const name = gates.length > 1 && gates.filter((g) => g.attrs.addlevel !== "request").length > 1 ? ia.part + ia.gate : ia.part;
    const rot = parseRot(ia.rot);
    const ix = num(ia.x);
    const iy = num(ia.y);
    const T = (x, y) => xform(x, y, rot, ix, iy);
    const attrs = new Map(kids(inst, "attribute").map((x) => [String(x.attrs.name).toUpperCase(), x.attrs]));
    const smashed = (k) => attrs.has(k) && attrs.get(k).x !== undefined;
    prims(sym, T, rot, scene, {
      subst: (raw) => {
        if (/^>NAME$/i.test(raw)) return smashed("NAME") ? null : name;
        if (/^>VALUE$/i.test(raw)) return smashed("VALUE") ? null : value;
        if (/^>PART$/i.test(raw)) return smashed("PART") ? null : ia.part;
        if (/^>GATE$/i.test(raw)) return smashed("GATE") ? null : ia.gate;
        if (raw.startsWith(">")) return null;
        return raw;
      },
    });
    for (const [k, at] of attrs) {
      if (at.x === undefined || at.display === "off") continue;
      const val = { NAME: name, VALUE: value, PART: ia.part, GATE: ia.gate }[k];
      if (val === undefined) continue;
      const tr = parseRot(at.rot);
      scene.push({
        t: "text", x: num(at.x), y: num(at.y), s: at.display === "name" ? k : at.display === "both" ? `${k} = ${val}` : val, size: num(at.size, 1.778),
        layer: num(at.layer, 95), angle: tr.angle, mirror: tr.mirror, spin: tr.spin, align: at.align || "bottom-left",
      });
    }
    for (const pin of kids(sym, "pin")) {
      const pa = pin.attrs;
      const len = { point: 0, short: 2.54, middle: 5.08, long: 7.62 }[pa.length || "long"] ?? 7.62;
      const pr = parseRot(pa.rot);
      const px = num(pa.x);
      const py = num(pa.y);
      const [ex, ey] = xform(len, 0, pr, px, py);
      if (len > 0) scene.push({ t: "line", pts: [T(px, py), T(ex, ey)], w: 0.1524, layer: 94 });
      if (pa.function === "dot" || pa.function === "dotclk") {
        const [cx, cy] = xform(len - 0.6, 0, pr, px, py);
        const [wx, wy] = T(cx, cy);
        scene.push({ t: "circle", x: wx, y: wy, r: 0.4, w: 0.1524, layer: 94 });
      }
      const vis = pa.visible || "both";
      const pinAngle = (rot.mirror ? 180 - pr.angle : pr.angle) + rot.angle;
      if (vis === "pin" || vis === "both") {
        const [nx, ny] = T(...xform(len + 1.0, 0, pr, px, py));
        scene.push({ t: "text", x: nx, y: ny, s: pa.name.replace(/@.*$/, ""), size: 1.524, layer: 95, angle: pinAngle, mirror: false, align: "center-left" });
      }
      if ((vis === "pad" || vis === "both") && pads.get(pa.name)) {
        const [qx, qy] = T(...xform(len * 0.45, 0.35, pr, px, py));
        scene.push({ t: "text", x: qx, y: qy, s: pads.get(pa.name), size: 1.27, layer: 95, angle: pinAngle, mirror: false, align: "bottom-center" });
      }
    }
  }
  for (const net of kids(kid(sheet, "nets"), "net")) {
    for (const seg of kids(net, "segment")) {
      for (const c of kids(seg)) {
        const a = c.attrs;
        if (c.name === "wire") scene.push({ t: "line", pts: [[num(a.x1), num(a.y1)], [num(a.x2), num(a.y2)]], w: num(a.width, 0.1524), layer: 91 });
        else if (c.name === "junction") scene.push({ t: "circle", x: num(a.x), y: num(a.y), r: 0.5, w: 0, layer: 91 });
        else if (c.name === "label") {
          const tr = parseRot(a.rot);
          scene.push({ t: "text", x: num(a.x), y: num(a.y), s: net.attrs.name, size: num(a.size, 1.778), layer: 95, angle: tr.angle, mirror: tr.mirror, spin: tr.spin, align: a.align || "bottom-left" });
        }
      }
    }
  }
  return scene;
}

function defaultValue(ds, device, tech) {
  let s = ds;
  s = s.includes("*") ? s.replace("*", tech) : s + tech;
  s = s.includes("?") ? s.replace("?", device) : s + device;
  return s;
}

// ----------------------------------------------------------------------------- text layout
const ALIGN = {
  "bottom-left": [0, 0], "bottom-center": [0.5, 0], "bottom-right": [1, 0],
  "center-left": [0, 0.5], center: [0.5, 0.5], "center-right": [1, 0.5],
  "top-left": [0, 1], "top-center": [0.5, 1], "top-right": [1, 1],
};

/**
 * Resolve a text item into its box: baseline start (x, y), glyph advance direction g, glyph up
 * direction v (g × v < 0 means mirrored glyphs), width w and height h, in mm. EAGLE's
 * "keep texts readable" rule is applied first (texts turned more than 90° and up to 270° are
 * shown turned by 180°, unless spin). pageMirror then mirrors the whole result (x -> -x), as a
 * mirrored printout does.
 */
export function layoutText(it, pageMirror = false) {
  let angle = ((it.angle % 360) + 360) % 360;
  let [ax, ay] = ALIGN[it.align] || ALIGN["bottom-left"];
  if (!it.spin && angle > 90 + 1e-6 && angle <= 270 + 1e-6) {
    angle = (angle + 180) % 360;
    ax = 1 - ax;
    ay = 1 - ay;
  }
  const w = textWidth(it.s, it.size);
  const h = it.size;
  const r = (angle * Math.PI) / 180;
  const ux = Math.cos(r);
  const uy = Math.sin(r);
  const sg = it.mirror ? -1 : 1; // mirrored glyphs run towards -u
  let gx = sg * ux;
  let gy = sg * uy;
  let vx = -uy;
  let vy = ux;
  let x = it.x - ax * w * gx - ay * h * vx;
  let y = it.y - ax * w * gy - ay * h * vy;
  if (pageMirror) {
    x = -x;
    gx = -gx;
    vx = -vx;
  }
  return { x, y, gx, gy, vx, vy, w, h, em: it.size * EM_PER_SIZE, cap: CAP };
}

/** Bounding box of a scene: [x1, y1, x2, y2] */
export function sceneBounds(scene, layers) {
  let x1 = Infinity;
  let y1 = Infinity;
  let x2 = -Infinity;
  let y2 = -Infinity;
  const add = (x, y, r = 0) => {
    x1 = Math.min(x1, x - r);
    y1 = Math.min(y1, y - r);
    x2 = Math.max(x2, x + r);
    y2 = Math.max(y2, y + r);
  };
  for (const it of scene) {
    if (layers && !layers.has(it.layer)) continue;
    if (it.pts) for (const [x, y] of it.pts) add(x, y, (it.w || 0) / 2);
    else if (it.t === "text") {
      const L = layoutText(it);
      add(L.x, L.y);
      add(L.x + L.gx * L.w, L.y + L.gy * L.w);
      add(L.x + L.vx * L.h, L.y + L.vy * L.h);
      add(L.x + L.gx * L.w + L.vx * L.h, L.y + L.gy * L.w + L.vy * L.h);
    } else if (it.r !== undefined) add(it.x, it.y, it.r + (it.w || 0) / 2);
  }
  return [x1, y1, x2, y2];
}
