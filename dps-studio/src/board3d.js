// 3D view of the generated board, fully offline (software renderer on a 2D canvas, no libraries,
// no downloads). Every part gets a generated model from its package: DIL/SO ICs, TO-92/TO-126/
// TO-220 transistors, axial resistors and diodes, radial capacitors, LEDs, terminal blocks, pin
// headers, or a plain body of the package outline. The models do not depend on the cloud 3D
// models of the Fusion libraries, so missing or broken library models never leave a hole.

import { padWorld } from "./placer.js";
import { parseRot, xform } from "./geometry.js";
import { modelKeyFor } from "./pkgmodel.js";
import { ensureModelPack, packModel } from "./modelpack.js";

const T = 1.6; // board thickness, mm

/** Which generated model fits a part. Pure: used by tests and by the audit. */
export function modelKind(part) {
  const pk = `${part.pkg?.name || ""}`.toUpperCase();
  const ds = `${part.ds?.name || ""}`.toUpperCase();
  const all = `${pk} ${ds}`;
  if (/SVORK|TERMINAL|W237|ARK|SCREW|KLEMM|AK\d|PHOENIX/.test(all)) return "terminal";
  if (/LED/.test(all)) return "led";
  if (/TO-?92|TO92/.test(pk)) return "to92";
  if (/TO-?(126|220|247|202)|TO-?3\b/.test(pk)) return "to220";
  if (/^(DIL|DIP|SO|TSSOP|SOIC|MSOP)/.test(pk) || /\b(DIL|DIP)\d/.test(pk)) return "ic";
  if (/(^|[^A-Z])(CPOL|E\d+-\d|ELKO|CE\b)|ELYT|^C\d+-\d/.test(all) && /CPOL|E\d|ELKO|ELYT/.test(all)) return "electrolytic";
  if (/0207|0204|0309|0411|0614|0617|AXIAL|R-?EU|^R\d|ODPOR|RESISTOR/.test(all) && !/^C/.test(ds)) return "axial";
  if (/DO-?\d|1N\d|DIODE|\bD\d?\b/.test(all)) return "diode";
  if (/^C|CAP|KERAM|FOLIE|C-EU/.test(ds) || /^C\d/.test(pk)) return "disc";
  if (/PIN|HEADER|LSTA|JUMPER|PINHD/.test(all)) return "header";
  return "box";
}

const COLORS = { ic: "#222428", to92: "#26282c", to220: "#2b2d31", electrolytic: "#1a3d73", axial: "#d9b26f", diode: "#2a2a2a", disc: "#c8782d", led: "#d83b3b", terminal: "#2c8f4e", header: "#1d1d1d", box: "#6f7782", lead: "#c9ccd1", board: "#1f6b4a", copper: "#2f6fdb" };

/** Faces of a part in world coordinates: [{pts:[[x,y,z]…], color, shade?}] */
export function partFaces(part, pl, boardColor) {
  const faces = [];
  // Blender-made model of exactly this footprint (leads end at the library's pads)
  const spec = part.pkg ? modelKeyFor(part.pkg, part.pkg.name || part.ds?.name || "", part.ds?.prefix || part.name || "") : null;
  const m = spec && packModel(spec.key);
  if (m) {
    for (const t of m.tris) {
      if (t.p[0][2] < 0 && t.p[1][2] < 0 && t.p[2][2] < 0) continue; // below the board (lead ends) is never seen from above
      faces.push({ pts: t.p.map(([x, y, z]) => { const [wx, wy] = xform(x, y, pl.rot, pl.x, pl.y); return [wx, wy, T + Math.max(z, -0.4)]; }), color: t.color });
    }
    return faces;
  }
  const r = parseRot(pl.rot);
  const bb = part.pkg.bbox.transformed(pl.rot, pl.x, pl.y);
  const kind = modelKind(part);
  const cx = bb.cx, cy = bb.cy;
  const bw = Math.max(bb.w, 1), bh = Math.max(bb.h, 1);
  const pads = [...part.pkg.pads.keys()].map((n) => padWorld(part, n, pl));
  // leads: thin posts through the board at every through-hole pad
  for (const [i, [x, y]] of pads.entries()) {
    if ([...part.pkg.pads.values()][i].kind === "pad") addBox(faces, x, y, T - 1.2, 0.5, 0.5, 1.2 + 2.2, COLORS.lead);
  }
  const base = T;
  const horiz = bw >= bh;
  const dia = Math.min(bw, bh);
  switch (kind) {
    case "ic": {
      const [w, h] = horiz ? [bw * 0.9, bh * 0.62] : [bw * 0.62, bh * 0.9];
      addBox(faces, cx, cy, base + 0.4, w, h, 3.2, COLORS.ic);
      // pin-1 notch
      addBox(faces, horiz ? cx - w / 2 + 0.6 : cx, horiz ? cy : cy + h / 2 - 0.6, base + 3.6, 0.9, 0.9, 0.02, "#555a60");
      break;
    }
    case "to92": addCylinder(faces, cx, cy, base + 0.3, Math.min(bw, bh) / 2 * 0.95, 4.5, COLORS.to92, 10, true); break;
    case "to220": addBox(faces, cx, cy, base + 0.5, bw * 0.85, bh * 0.45, 9, COLORS.to220); addBox(faces, cx, cy + bh * 0.2, base + 6, bw * 0.85, 0.7, 4, "#9aa0a8"); break;
    case "electrolytic": addCylinder(faces, cx, cy, base, dia / 2 * 0.98, 11, COLORS.electrolytic, 20); addCylinder(faces, cx, cy, base + 11, dia / 2 * 0.9, 0.05, "#9fb2d0", 20); break;
    case "axial": {
      const L = horiz ? bw : bh;
      const body = Math.max(L * 0.7, 3), thick = Math.min(Math.min(bw, bh), 2.6);
      addBox(faces, cx, cy, base + 0.3, horiz ? body : thick, horiz ? thick : body, thick, COLORS.axial);
      for (const k of [-0.22, -0.1, 0.02, 0.2]) addBox(faces, horiz ? cx + body * k : cx, horiz ? cy : cy + body * k, base + 0.3, horiz ? 0.35 : thick + 0.05, horiz ? thick + 0.05 : 0.35, thick + 0.05, k === 0.2 ? "#c9a227" : ["#7a3b0c", "#111", "#b03a2e"][Math.abs(Math.round(k * 10)) % 3]);
      break;
    }
    case "diode": {
      const L = horiz ? bw : bh;
      const body = Math.max(L * 0.55, 3), thick = Math.min(Math.min(bw, bh), 2.4);
      addBox(faces, cx, cy, base + 0.3, horiz ? body : thick, horiz ? thick : body, thick, COLORS.diode);
      addBox(faces, horiz ? cx + body * 0.38 : cx, horiz ? cy : cy + body * 0.38, base + 0.3, horiz ? 0.5 : thick + 0.05, horiz ? thick + 0.05 : 0.5, thick + 0.05, "#d9d9d9");
      break;
    }
    case "disc": addBox(faces, cx, cy, base + 1, Math.min(bw, 5) * 0.9, 2.2, Math.min(bh, 6), COLORS.disc); break;
    case "led": {
      const rr = dia / 2 * 0.95;
      addCylinder(faces, cx, cy, base, rr, 5, COLORS.led, 20);
      addCylinder(faces, cx, cy, base + 5, rr * 0.8, 0.9, COLORS.led, 20);
      addCylinder(faces, cx, cy, base + 5.9, rr * 0.45, 0.6, "#ff9a9a", 20);
      break;
    }
    case "terminal": addBox(faces, cx, cy, base, bw * 0.97, bh * 0.97, 9, COLORS.terminal); break;
    case "header": addBox(faces, cx, cy, base, bw * 0.97, bh * 0.97, 2.5, COLORS.header); break;
    default: addBox(faces, cx, cy, base, bw * 0.9, bh * 0.9, Math.min(Math.max(Math.min(bw, bh) * 0.6, 1.5), 8), COLORS.box);
  }
  void r; void boardColor;
  return faces;
}

function addBox(faces, cx, cy, z0, w, h, d, color) {
  const x0 = cx - w / 2, x1 = cx + w / 2, y0 = cy - h / 2, y1 = cy + h / 2, z1 = z0 + d;
  const P = (x, y, z) => [x, y, z];
  faces.push({ pts: [P(x0, y0, z1), P(x1, y0, z1), P(x1, y1, z1), P(x0, y1, z1)], color });
  faces.push({ pts: [P(x0, y0, z0), P(x1, y0, z0), P(x1, y0, z1), P(x0, y0, z1)], color });
  faces.push({ pts: [P(x1, y0, z0), P(x1, y1, z0), P(x1, y1, z1), P(x1, y0, z1)], color });
  faces.push({ pts: [P(x1, y1, z0), P(x0, y1, z0), P(x0, y1, z1), P(x1, y1, z1)], color });
  faces.push({ pts: [P(x0, y1, z0), P(x0, y0, z0), P(x0, y0, z1), P(x0, y1, z1)], color });
  faces.push({ pts: [P(x0, y1, z0), P(x1, y1, z0), P(x1, y0, z0), P(x0, y0, z0)], color });
}

function addCylinder(faces, cx, cy, z0, rad, d, color, n = 16, half = false) {
  const z1 = z0 + d;
  const a0 = half ? -Math.PI * 0.5 : 0;
  const span = half ? Math.PI : Math.PI * 2;
  const pt = (i, z) => [cx + rad * Math.cos(a0 + (span * i) / n), cy + rad * Math.sin(a0 + (span * i) / n), z];
  const top = [];
  for (let i = 0; i <= n; i++) top.push(pt(i, z1));
  faces.push({ pts: top, color });
  for (let i = 0; i < n; i++) faces.push({ pts: [pt(i, z0), pt(i + 1, z0), pt(i + 1, z1), pt(i, z1)], color });
  if (half) faces.push({ pts: [pt(0, z0), pt(n, z0), pt(n, z1), pt(0, z1)], color });
}

/** The whole scene: board slab, copper tracks (Bottom, blue), holes, and every part. */
export function sceneFaces(result, colors = {}) {
  const { w, h } = result.design.board;
  const faces = [];
  faces.push({ pts: [[0, 0, T], [w, 0, T], [w, h, T], [0, h, T]], color: "#2d8a62", board: true });
  faces.push({ pts: [[0, 0, 0], [0, h, 0], [w, h, 0], [w, 0, 0]], color: "#276f50", board: true });
  for (const [a, b, c, d] of [[[0, 0], [w, 0]], [[w, 0], [w, h]], [[w, h], [0, h]], [[0, h], [0, 0]]].map((s) => [s[0], s[1]])) {
    faces.push({ pts: [[a[0], a[1], 0], [b[0], b[1], 0], [b[0], b[1], T], [a[0], a[1], T]], color: "#d9c27a", board: true });
    void c; void d;
  }
  const rt = result.routing;
  if (rt) {
    const tw = rt.width || 1;
    for (const s of rt.wires) strip(faces, s.a, s.b, tw, -0.02, colors.bottom || "#2f6fdb");
    for (const s of rt.jumpers) strip(faces, s.a, s.b, tw, T + 0.02, colors.top || "#d8452f");
  }
  for (const p of result.design.resolved.parts) {
    const pl = result.placements[p.name];
    if (!p.pkg || !pl) continue;
    faces.push(...partFaces(p, pl));
  }
  return faces;
}

function strip(faces, a, b, w, z, color) {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const L = Math.hypot(dx, dy) || 1;
  const nx = (-dy / L) * (w / 2), ny = (dx / L) * (w / 2);
  faces.push({ pts: [[a[0] + nx, a[1] + ny, z], [b[0] + nx, b[1] + ny, z], [b[0] - nx, b[1] - ny, z], [a[0] - nx, a[1] - ny, z]], color, track: true });
}

function shade(hex, k) {
  const n = parseInt(hex.slice(1), 16);
  const c = (v) => Math.max(0, Math.min(255, Math.round(v * k)));
  return `rgb(${c(n >> 16)},${c((n >> 8) & 255)},${c(n & 255)})`;
}

/** Interactive viewer on a canvas. Returns {draw, destroy}. */
export function mount3d(canvas, result, colors = {}) {
  let faces = sceneFaces(result, colors);
  let dead = false;
  ensureModelPack().then((p) => { if (p && !dead) { faces = sceneFaces(result, colors); draw(); } });
  const { w, h } = result.design.board;
  const st = { yaw: -0.5, pitch: 0.9, zoom: 1 };
  const ctx = canvas.getContext("2d");
  function draw() {
    const dpr = window.devicePixelRatio || 1;
    const W = canvas.clientWidth || 640, H = canvas.clientHeight || 420;
    canvas.width = W * dpr; canvas.height = H * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = "#0f1413"; ctx.fillRect(0, 0, W, H);
    const cy = Math.cos(st.yaw), sy = Math.sin(st.yaw), cp = Math.cos(st.pitch), sp = Math.sin(st.pitch);
    const scale = (Math.min(W, H) / Math.max(w, h, 20)) * 0.8 * st.zoom;
    const proj = ([x, y, z]) => {
      const X = x - w / 2, Y = y - h / 2, Z = z - T / 2;
      const x1 = X * cy - Y * sy, y1 = X * sy + Y * cy;
      const y2 = y1 * cp - Z * sp, z2 = y1 * sp + Z * cp;
      return [W / 2 + x1 * scale, H / 2 - y2 * scale, z2];
    };
    const light = [0.35, -0.4, 0.85];
    const out = [];
    for (const f of faces) {
      const p = f.pts.map(proj);
      let area = 0;
      for (let i = 0; i < p.length; i++) { const a = p[i], b = p[(i + 1) % p.length]; area += a[0] * b[1] - b[0] * a[1]; }
      let depth = p.reduce((s, q) => s + q[2], 0) / p.length;
      // the board and its tracks are always behind the parts standing on them (a big slab face would else
      // be sorted in front of parts near its front edge)
      if (f.board) depth -= 1e9; else if (f.track) depth -= 5e8;
      // face normal in world space for light
      const [a, b, c] = f.pts;
      const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
      let nx = u[1] * v[2] - u[2] * v[1], ny = u[2] * v[0] - u[0] * v[2], nz = u[0] * v[1] - u[1] * v[0];
      const nl = Math.hypot(nx, ny, nz) || 1; nx /= nl; ny /= nl; nz /= nl;
      const lam = Math.abs(nx * light[0] + ny * light[1] + nz * light[2]);
      out.push({ p, depth, k: 0.55 + 0.6 * lam, color: f.color, area });
    }
    out.sort((q, r) => q.depth - r.depth);
    for (const o of out) {
      ctx.beginPath();
      o.p.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
      ctx.closePath();
      ctx.fillStyle = shade(o.color, o.k);
      ctx.fill();
    }
  }
  let drag = null;
  const down = (e) => { drag = [e.clientX, e.clientY]; canvas.setPointerCapture?.(e.pointerId); };
  const move = (e) => { if (!drag) return; st.yaw += (e.clientX - drag[0]) * 0.01; st.pitch = Math.max(-0.1, Math.min(1.55, st.pitch + (e.clientY - drag[1]) * 0.01)); drag = [e.clientX, e.clientY]; draw(); };
  const up = () => { drag = null; };
  const wheel = (e) => { e.preventDefault(); st.zoom = Math.max(0.4, Math.min(4, st.zoom * (e.deltaY < 0 ? 1.1 : 0.9))); draw(); };
  canvas.addEventListener("pointerdown", down); canvas.addEventListener("pointermove", move);
  canvas.addEventListener("pointerup", up); canvas.addEventListener("wheel", wheel, { passive: false });
  draw();
  return { draw, destroy() { dead = true; canvas.removeEventListener("pointerdown", down); canvas.removeEventListener("pointermove", move); canvas.removeEventListener("pointerup", up); canvas.removeEventListener("wheel", wheel); } };
}
export { xform };
