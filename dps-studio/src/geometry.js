// Geometry helpers for EAGLE coordinates (mm) and rotations ("R90", "MR180", "SR45" ...).

export const INCH = 25.4;
export const MIL = INCH / 1000;
export const GRID = 2.54; // 0.1 inch

export function parseRot(rot) {
  const s = rot || "R0";
  const m = /^(M?)(S?)(M?)R(-?[0-9.]+)$/.exec(s);
  if (!m) return { mirror: false, spin: false, angle: 0 };
  return { mirror: !!(m[1] || m[3]), spin: !!m[2], angle: ((parseFloat(m[4]) % 360) + 360) % 360 };
}

export function rotString({ mirror = false, angle = 0 }) {
  return (mirror ? "M" : "") + "R" + fmt(((angle % 360) + 360) % 360);
}

/** Transform a local point by an EAGLE rotation and translate to (ox, oy). Mirror first, then rotate CCW. */
export function xform(x, y, rot, ox = 0, oy = 0) {
  const r = typeof rot === "string" ? parseRot(rot) : rot;
  let px = r.mirror ? -x : x;
  const py = y;
  const a = (r.angle * Math.PI) / 180;
  const c = cos(a);
  const s = sin(a);
  return [ox + px * c - py * s, oy + px * s + py * c];
}

// exact values for multiples of 90 degrees (keeps coordinates on grid)
function cos(a) {
  const d = Math.round((a * 180) / Math.PI);
  if (Math.abs((a * 180) / Math.PI - d) < 1e-9 && d % 90 === 0) return [1, 0, -1, 0][((d / 90) % 4 + 4) % 4];
  return Math.cos(a);
}
function sin(a) {
  const d = Math.round((a * 180) / Math.PI);
  if (Math.abs((a * 180) / Math.PI - d) < 1e-9 && d % 90 === 0) return [0, 1, 0, -1][((d / 90) % 4 + 4) % 4];
  return Math.sin(a);
}

export function fmt(v) {
  if (typeof v !== "number") return String(v);
  const r = Math.round(v * 10000) / 10000;
  return String(Object.is(r, -0) ? 0 : r);
}

export function snap(v, g = GRID) {
  return Math.round(v / g) * g;
}

export class BBox {
  constructor() {
    this.x1 = Infinity;
    this.y1 = Infinity;
    this.x2 = -Infinity;
    this.y2 = -Infinity;
  }
  add(x, y, r = 0) {
    if (x - r < this.x1) this.x1 = x - r;
    if (y - r < this.y1) this.y1 = y - r;
    if (x + r > this.x2) this.x2 = x + r;
    if (y + r > this.y2) this.y2 = y + r;
    return this;
  }
  addBox(b) {
    if (b.empty) return this;
    this.add(b.x1, b.y1);
    this.add(b.x2, b.y2);
    return this;
  }
  get empty() {
    return this.x1 === Infinity;
  }
  get w() {
    return this.empty ? 0 : this.x2 - this.x1;
  }
  get h() {
    return this.empty ? 0 : this.y2 - this.y1;
  }
  get cx() {
    return (this.x1 + this.x2) / 2;
  }
  get cy() {
    return (this.y1 + this.y2) / 2;
  }
  /** Bounding box of this box transformed by rot and translated. */
  transformed(rot, ox = 0, oy = 0) {
    const b = new BBox();
    if (this.empty) return b;
    for (const [x, y] of [[this.x1, this.y1], [this.x2, this.y1], [this.x2, this.y2], [this.x1, this.y2]]) {
      const [tx, ty] = xform(x, y, rot, ox, oy);
      b.add(tx, ty);
    }
    return b;
  }
  inflate(d) {
    const b = new BBox();
    if (this.empty) return b;
    b.x1 = this.x1 - d;
    b.y1 = this.y1 - d;
    b.x2 = this.x2 + d;
    b.y2 = this.y2 + d;
    return b;
  }
  overlaps(o) {
    return !(o.x1 >= this.x2 || o.x2 <= this.x1 || o.y1 >= this.y2 || o.y2 <= this.y1);
  }
  inside(o) {
    return this.x1 >= o.x1 - 1e-6 && this.y1 >= o.y1 - 1e-6 && this.x2 <= o.x2 + 1e-6 && this.y2 <= o.y2 + 1e-6;
  }
}

/** Point on a wire arc: EAGLE wires may carry curve="angle" (degrees, CCW from p1 to p2). */
export function arcPoints(x1, y1, x2, y2, curve, steps = 8) {
  const c = parseFloat(curve || 0);
  if (!c) return [[x1, y1], [x2, y2]];
  const a = (c * Math.PI) / 180;
  const dx = x2 - x1;
  const dy = y2 - y1;
  const chord = Math.hypot(dx, dy);
  if (chord === 0) return [[x1, y1]];
  const r = chord / (2 * Math.sin(Math.abs(a) / 2));
  // center: midpoint offset perpendicular to chord
  const mx = (x1 + x2) / 2;
  const my = (y1 + y2) / 2;
  const h = Math.sqrt(Math.max(0, r * r - (chord / 2) ** 2)) * (Math.abs(a) > Math.PI ? -1 : 1);
  const sign = a > 0 ? 1 : -1;
  const cx = mx - (sign * h * dy) / chord;
  const cy = my + (sign * h * dx) / chord;
  const a0 = Math.atan2(y1 - cy, x1 - cx);
  const pts = [];
  for (let i = 0; i <= steps; i++) {
    const t = a0 + (a * i) / steps;
    pts.push([cx + r * Math.cos(t), cy + r * Math.sin(t)]);
  }
  return pts;
}

export const PIN_LENGTH = { point: 0, short: 2.54, middle: 5.08, long: 7.62 };
