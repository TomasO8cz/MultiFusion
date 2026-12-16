// Single-sided grid router, school style.
//  * Tracks on Bottom (layer 16) with the school width/clearance (default 40 mil / 40 mil).
//  * Where Bottom cannot get through, a straight wire jumper on Top (layer 1) between two vias of its
//    own: horizontal or vertical, length a multiple of 2.54 mm, never through a component hole,
//    never over a component body (axial R/D excepted), never crossing another jumper.
//  * A* on a 0.635 mm grid, several net orders tried, the best kept
//    (fewest unrouted connections, then fewest jumpers, then shortest).
//  * Finishes with its own clearance check (DRC).

import { BBox, MIL, parseRot } from "./geometry.js";
import { padWorld } from "./placer.js";

const G = 0.635; // routing grid (25 mil)
// cost of a diagonal grid step: tracks are drawn like by hand, horizontal and vertical with 45° only
// where it saves a turn or squeezes past a pad (a true diagonal would be √2)
const DIAG = 2.2;
const EPS = 0.06; // safety margin on top of the clearance (grid discretisation)

// ----------------------------------------------------------------------------- shapes
// rounded rectangle (axis-aligned): {k:"rr", cx, cy, hx, hy, r};  capsule: {k:"seg", ax, ay, bx, by, r}
function segPointDist(px, py, ax, ay, bx, by) {
  const dx = bx - ax;
  const dy = by - ay;
  const L = dx * dx + dy * dy;
  const t = L === 0 ? 0 : Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / L));
  return Math.hypot(px - ax - t * dx, py - ay - t * dy);
}

/** Distance from a point to the copper of a shape (negative inside). */
export function shapeDist(px, py, s) {
  if (s.k === "seg") return segPointDist(px, py, s.ax, s.ay, s.bx, s.by) - s.r;
  const dx = Math.max(Math.abs(px - s.cx) - (s.hx - s.r), 0);
  const dy = Math.max(Math.abs(py - s.cy) - (s.hy - s.r), 0);
  if (dx === 0 && dy === 0) return -Math.min(s.hx - Math.abs(px - s.cx), s.hy - Math.abs(py - s.cy));
  return Math.hypot(dx, dy) - s.r;
}

function shapeBox(s, grow) {
  if (s.k === "seg") {
    return [Math.min(s.ax, s.bx) - s.r - grow, Math.min(s.ay, s.by) - s.r - grow, Math.max(s.ax, s.bx) + s.r + grow, Math.max(s.ay, s.by) + s.r + grow];
  }
  return [s.cx - s.hx - grow, s.cy - s.hy - grow, s.cx + s.hx + grow, s.cy + s.hy + grow];
}

/** Capsule approximation of a shape, for shape-to-shape distances in the DRC. */
function asCapsule(s) {
  if (s.k === "seg") return s;
  const sq = s.r < Math.min(s.hx, s.hy) * 0.5; // square-ish corners
  if (s.hx >= s.hy) {
    const r = sq ? s.hy * 1.12 : s.hy;
    return { k: "seg", ax: s.cx - (s.hx - s.hy), ay: s.cy, bx: s.cx + (s.hx - s.hy), by: s.cy, r };
  }
  const r = sq ? s.hx * 1.12 : s.hx;
  return { k: "seg", ax: s.cx, ay: s.cy - (s.hy - s.hx), bx: s.cx, by: s.cy + (s.hy - s.hx), r };
}

function segSegDist(a, b) {
  const ccw = (px, py, qx, qy, rx, ry) => (ry - py) * (qx - px) - (qy - py) * (rx - px);
  const d1 = ccw(a.ax, a.ay, a.bx, a.by, b.ax, b.ay);
  const d2 = ccw(a.ax, a.ay, a.bx, a.by, b.bx, b.by);
  const d3 = ccw(b.ax, b.ay, b.bx, b.by, a.ax, a.ay);
  const d4 = ccw(b.ax, b.ay, b.bx, b.by, a.bx, a.by);
  if (d1 * d2 < 0 && d3 * d4 < 0) return 0;
  return Math.min(
    segPointDist(a.ax, a.ay, b.ax, b.ay, b.bx, b.by),
    segPointDist(a.bx, a.by, b.ax, b.ay, b.bx, b.by),
    segPointDist(b.ax, b.ay, a.ax, a.ay, a.bx, a.by),
    segPointDist(b.bx, b.by, a.ax, a.ay, a.bx, a.by),
  );
}

function shapeShapeDist(a, b) {
  const ca = asCapsule(a);
  const cb = asCapsule(b);
  return segSegDist(ca, cb) - ca.r - cb.r;
}

/** Copper shape of a placed pad (world coordinates). */
function padShape(part, padName, place) {
  const pad = part.pkg.pads.get(padName);
  const [cx, cy] = padWorld(part, padName, place);
  const r = parseRot(place.rot);
  const swap = r.angle === 90 || r.angle === 270;
  const hx = (swap ? pad.h : pad.w) / 2;
  const hy = (swap ? pad.w : pad.h) / 2;
  const m = Math.min(hx, hy);
  let rr = 0;
  if (pad.kind === "pad") rr = pad.shape === "square" ? 0 : pad.shape === "octagon" ? m * 0.6 : m;
  return { k: "rr", cx, cy, hx, hy, r: rr, drill: pad.drill || 0, smd: pad.kind === "smd" };
}

// ----------------------------------------------------------------------------- binary heap
class Heap {
  constructor() {
    this.k = [];
    this.v = [];
  }
  get size() {
    return this.k.length;
  }
  push(key, val) {
    const k = this.k;
    const v = this.v;
    let i = k.length;
    k.push(key);
    v.push(val);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (k[p] <= key) break;
      k[i] = k[p];
      v[i] = v[p];
      i = p;
    }
    k[i] = key;
    v[i] = val;
  }
  pop() {
    const k = this.k;
    const v = this.v;
    const top = v[0];
    const lk = k.pop();
    const lv = v.pop();
    if (k.length) {
      let i = 0;
      const n = k.length;
      for (;;) {
        let c = 2 * i + 1;
        if (c >= n) break;
        if (c + 1 < n && k[c + 1] < k[c]) c++;
        if (k[c] >= lk) break;
        k[i] = k[c];
        v[i] = v[c];
        i = c;
      }
      k[i] = lk;
      v[i] = lv;
    }
    return top;
  }
}

// ----------------------------------------------------------------------------- model
function buildModel(design, placements, rules, obstacles) {
  const { w: W, h: H } = design.board;
  const parts = design.resolved.parts.filter((p) => p.pkg && placements[p.name]);
  const netIndex = new Map(design.resolved.nets.map((n, i) => [n.name, i]));
  const pads = []; // {part, pad, shape, net}
  const padIdx = new Map();
  for (const p of parts) {
    for (const name of p.pkg.pads.keys()) {
      const shape = padShape(p, name, placements[p.name]);
      padIdx.set(`${p.name}\u0000${name}`, pads.length);
      pads.push({ part: p, pad: name, shape, net: -1 });
    }
  }
  const nets = design.resolved.nets.map((n) => ({ name: n.name, pads: [] }));
  for (const n of design.resolved.nets) {
    const ni = netIndex.get(n.name);
    for (const c of n.conns) {
      if (!c.part.pkg || !placements[c.part.name]) continue;
      const con = c.part.device.connects.find((x) => x.gate === c.gate && x.pin === c.pin);
      if (!con) continue;
      for (const pad of con.pads) {
        const i = padIdx.get(`${c.part.name}\u0000${pad}`);
        if (i === undefined || pads[i].net === ni) continue;
        pads[i].net = ni;
        nets[ni].pads.push(i);
      }
    }
  }
  // component bodies a jumper must not cross (axial two-lead parts are fine: the wire goes under them)
  // and every body: a jumper's via (its wire end) is never under a part
  const bodies = [];
  const allBodies = [];
  for (const p of parts) {
    const ps = [...p.pkg.pads.values()];
    const axial = ps.length === 2 && Math.hypot(ps[0].x - ps[1].x, ps[0].y - ps[1].y) >= 7;
    const pl = placements[p.name];
    const b = p.pkg.bbox.transformed(pl.rot, pl.x, pl.y);
    allBodies.push(b);
    if (!axial) bodies.push(b);
  }
  return { W, H, parts, pads, nets, bodies, allBodies, obstacles: obstacles || [] };
}

// ----------------------------------------------------------------------------- router
class GridRouter {
  constructor(model, rules, opts) {
    this.m = model;
    this.hw = (rules.widthMil * MIL) / 2;
    this.clr = rules.clearanceMil * MIL;
    this.viaR = opts.viaDiameter / 2;
    this.jumperPenalty = opts.jumperPenalty;
    this.allowJumpers = opts.jumpers !== false;
    this.nx = Math.floor(model.W / G + 1e-9) + 1;
    this.ny = Math.floor(model.H / G + 1e-9) + 1;
    const N = this.nx * this.ny;
    this.N = N;
    // static masks
    this.edgeT = new Uint8Array(N);
    this.edgeV = new Uint8Array(N);
    this.jStatic = new Uint8Array(N);
    this.holeV = new Uint8Array(N);
    const edgeClr = this.clr; // copper to board outline
    for (let i = 0; i < this.nx; i++) {
      for (let j = 0; j < this.ny; j++) {
        const x = i * G;
        const y = j * G;
        const e = Math.min(x, model.W - x, y, model.H - y);
        const c = j * this.nx + i;
        if (e < this.hw + edgeClr) this.edgeT[c] = 1;
        if (e < this.viaR + edgeClr) this.edgeV[c] = 1;
      }
    }
    for (const b of model.bodies) this.fillBox(this.jStatic, b.x1 - 0.3, b.y1 - 0.3, b.x2 + 0.3, b.y2 + 0.3);
    for (const b of model.allBodies) this.fillBox(this.holeV, b.x1 - 0.2, b.y1 - 0.2, b.x2 + 0.2, b.y2 + 0.2);
    for (const p of model.pads) {
      // jumper wire (Top) keeps clearance from every pad; vias keep a drill distance from component holes
      this.markMask(this.jStatic, p.shape, this.hw + this.clr + EPS);
      this.markMask(this.holeV, p.shape, this.viaR + 0.35);
    }
    // base owner grids with all pads and obstacles
    this.baseT = new Int32Array(N).fill(-1);
    this.baseV = new Int32Array(N).fill(-1);
    for (const p of model.pads) this.markOwner(this.baseT, this.baseV, p.shape, p.net < 0 ? -3 - model.pads.indexOf(p) : p.net);
    for (const o of model.obstacles) this.markOwner(this.baseT, this.baseV, o, -2);
    // per-pad cells (for start/goal sets)
    this.padCells = model.pads.map((p) => this.cellsInside(p.shape));
  }

  cell(x, y) {
    const i = Math.round(x / G);
    const j = Math.round(y / G);
    if (i < 0 || j < 0 || i >= this.nx || j >= this.ny) return -1;
    return j * this.nx + i;
  }

  fillBox(mask, x1, y1, x2, y2) {
    const i0 = Math.max(0, Math.ceil(x1 / G));
    const i1 = Math.min(this.nx - 1, Math.floor(x2 / G));
    const j0 = Math.max(0, Math.ceil(y1 / G));
    const j1 = Math.min(this.ny - 1, Math.floor(y2 / G));
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) mask[j * this.nx + i] = 1;
  }

  forCells(shape, grow, fn) {
    const [x1, y1, x2, y2] = shapeBox(shape, grow);
    const i0 = Math.max(0, Math.ceil(x1 / G));
    const i1 = Math.min(this.nx - 1, Math.floor(x2 / G));
    const j0 = Math.max(0, Math.ceil(y1 / G));
    const j1 = Math.min(this.ny - 1, Math.floor(y2 / G));
    for (let j = j0; j <= j1; j++) {
      for (let i = i0; i <= i1; i++) fn(j * this.nx + i, shapeDist(i * G, j * G, shape));
    }
  }

  markMask(mask, shape, rad) {
    this.forCells(shape, rad, (c, d) => {
      if (d < rad) mask[c] = 1;
    });
  }

  markOwner(ownT, ownV, shape, net) {
    const rt = this.hw + this.clr + EPS;
    const rv = this.viaR + this.clr + EPS;
    this.forCells(shape, Math.max(rt, rv), (c, d) => {
      if (d < rt) ownT[c] = ownT[c] === -1 || ownT[c] === net ? net : -2;
      if (d < rv) ownV[c] = ownV[c] === -1 || ownV[c] === net ? net : -2;
    });
  }

  cellsInside(shape) {
    const out = [];
    this.forCells(shape, 0, (c, d) => {
      if (d <= 1e-9) out.push(c);
    });
    const cc = this.cell(shape.cx, shape.cy);
    if (cc >= 0 && !out.includes(cc)) out.push(cc);
    return out;
  }

  /**
   * Negotiated-congestion routing (PathFinder style): every net is routed, overlaps with other nets
   * are allowed but get more expensive each iteration, until no net violates another's clearance.
   * Pads and the board edge are hard obstacles. Leftover conflicts are ripped up and re-routed with
   * hard obstacles; what still does not fit stays unrouted (airwire in Fusion).
   */
  run(order, iterations = 30) {
    const N = this.N;
    const ctx = {
      cntT: new Int32Array(N), // how many routed nets' copper is too close for a track centre here
      cntV: new Int32Array(N), // ... for a via centre
      cntJ: new Int32Array(N), // ... for a Top jumper wire
      hist: new Float32Array(N),
      pres: this.presStart ?? 0.6,
      hard: false,
      stampT: new Int32Array(N),
      stampV: new Int32Array(N),
      stampJ: new Int32Array(N),
      stampId: 0,
      dist: new Float64Array(N),
      prev: new Int32Array(N),
      how: new Int8Array(N),
      stamp: new Int32Array(N),
      run: 0,
      goalStamp: new Int32Array(N),
      goalOf: new Int32Array(N),
      closed: new Int32Array(N),
      epoch: 0,
    };
    const routes = new Array(this.m.nets.length).fill(null);
    let conflicted = order.slice();
    for (let it = 0; it < iterations; it++) {
      // rip up and re-route every net (frozen nets would otherwise wall the others in)
      for (const ni of order) {
        if (routes[ni]) this.claim(ctx, routes[ni], -1);
        routes[ni] = this.routeNet(ni, ctx);
        this.claim(ctx, routes[ni], +1);
      }
      conflicted = this.conflicts(ctx, routes, order);
      if (this.debug) console.log("it", it, "conflicted", conflicted.length, conflicted.map((n) => this.m.nets[n].name).join(","), "unrouted", routes.reduce((s, r) => s + (r ? r.unrouted : 0), 0));
      if (!conflicted.length) break;
      ctx.pres *= 1.7;
    }
    if (this.debug && conflicted.length) {
      const sets = routes.map((r) => (r ? { t: new Set(r.cT), v: new Set(r.cV), j: new Set(r.cJ) } : null));
      for (const ni of conflicted.slice(0, 4)) {
        const r = routes[ni];
        const rep = [];
        for (const c of r.cellsT) if (ctx.cntT[c] > 1) rep.push(["T", (c % this.nx) * G, Math.floor(c / this.nx) * G, routes.map((x, k) => (k !== ni && sets[k] && sets[k].t.has(c) ? this.m.nets[k].name : null)).filter(Boolean).join("/"), sets[ni].t.has(c)]);
        for (const c of r.cellsV) if (ctx.cntV[c] > 1) rep.push(["V", (c % this.nx) * G, Math.floor(c / this.nx) * G, routes.map((x, k) => (k !== ni && sets[k] && sets[k].v.has(c) ? this.m.nets[k].name : null)).filter(Boolean).join("/")]);
        for (const c of r.cellsJ) if (ctx.cntJ[c] > 1) rep.push(["J", (c % this.nx) * G, Math.floor(c / this.nx) * G]);
        console.log(this.m.nets[ni].name, JSON.stringify(rep.slice(0, 6)));
      }
    }
    // clean-up: rip up the most conflicting nets until the rest is clean, then route the ripped
    // nets again with hard obstacles (several orders, best kept)
    if (conflicted.length && !this.noClean) {
      const ripped = [];
      for (;;) {
        let worst = -1;
        let worstN = 0;
        for (const ni of order) {
          const n = this.conflictCount(ctx, routes[ni]);
          if (n > worstN) {
            worstN = n;
            worst = ni;
          }
        }
        if (worst < 0) break;
        this.claim(ctx, routes[worst], -1);
        routes[worst] = null;
        ripped.push(worst);
      }
      ctx.hard = true;
      const snap = { T: ctx.cntT.slice(), V: ctx.cntV.slice(), J: ctx.cntJ.slice() };
      let bestTry = null;
      for (let a = 0; a < this.cleanTries && ripped.length; a++) {
        ctx.cntT.set(snap.T);
        ctx.cntV.set(snap.V);
        ctx.cntJ.set(snap.J);
        const ord = a === 0 ? ripped.slice() : ripped.slice().sort(() => Math.random() - 0.5);
        const got = new Map();
        let un = 0;
        for (const ni of ord) {
          const r = this.routeNet(ni, ctx);
          this.claim(ctx, r, +1);
          got.set(ni, r);
          un += r.unrouted;
        }
        if (!bestTry || un < bestTry.un) bestTry = { un, got, T: ctx.cntT.slice(), V: ctx.cntV.slice(), J: ctx.cntJ.slice() };
        if (!un) break;
      }
      if (bestTry) {
        for (const [ni, r] of bestTry.got) routes[ni] = r;
        ctx.cntT.set(bestTry.T);
        ctx.cntV.set(bestTry.V);
        ctx.cntJ.set(bestTry.J);
      }
    }
    if (!this.noClean) this.repairFailed(ctx, routes, order);
    if (this.allowJumpers && !this.noClean) this.dropJumpers(ctx, routes, order);
    const out = { wires: [], jumpers: [], vias: [], failed: [], unrouted: 0, length: 0 };
    for (const ni of order) {
      const r = routes[ni];
      if (!r) continue;
      for (const s of r.segs) {
        if (s.k === "w") {
          out.wires.push({ net: ni, a: s.a, b: s.b });
          out.length += Math.hypot(s.b[0] - s.a[0], s.b[1] - s.a[1]);
        } else {
          out.jumpers.push({ net: ni, a: s.a, b: s.b });
          out.vias.push({ net: ni, x: s.a[0], y: s.a[1] }, { net: ni, x: s.b[0], y: s.b[1] });
        }
      }
      out.unrouted += r.unrouted;
      if (r.unrouted) out.failed.push(this.m.nets[ni].name);
    }
    return out;
  }

  /**
   * Rip-up and retry for connections that are still open: for every unrouted net, one neighbour net
   * at a time is ripped up (nearest first), the open net is routed through the gap (hard
   * obstacles), the neighbour is routed again around it. Kept only when both are complete, or the
   * number of open connections goes down.
   */
  repairFailed(ctx, routes, order) {
    const open = (r) => (r ? r.unrouted : 0);
    const failedNets = () => order.filter((ni) => open(routes[ni]));
    if (!failedNets().length) return;
    const hard = ctx.hard;
    ctx.hard = true;
    const budget = Date.now() + (this.repairMs ?? 1500);
    const centre = (ni) => {
      const ps = this.m.nets[ni].pads.map((pi) => this.m.pads[pi].shape);
      return [ps.reduce((a, p) => a + p.cx, 0) / ps.length, ps.reduce((a, p) => a + p.cy, 0) / ps.length];
    };
    for (let round = 0; round < 3 && failedNets().length && Date.now() < budget; round++) {
      let progress = false;
      for (const fi of failedNets()) {
        const [fx, fy] = centre(fi);
        const nbs = order.filter((n) => n !== fi && routes[n]).sort((a, b) => {
          const [ax, ay] = centre(a);
          const [bx, by] = centre(b);
          return Math.hypot(ax - fx, ay - fy) - Math.hypot(bx - fx, by - fy);
        });
        for (const nb of nbs) {
          if (Date.now() > budget) break;
          if (!open(routes[fi])) break;
          const o1 = routes[fi];
          const o2 = routes[nb];
          this.claim(ctx, o1, -1);
          this.claim(ctx, o2, -1);
          const r1 = this.routeNet(fi, ctx);
          this.claim(ctx, r1, +1);
          const r2 = this.routeNet(nb, ctx);
          const before = open(o1) + open(o2);
          const after = open(r1) + open(r2);
          if (after < before) {
            this.claim(ctx, r2, +1);
            routes[fi] = r1;
            routes[nb] = r2;
            progress = true;
          } else {
            this.claim(ctx, r1, -1);
            this.claim(ctx, o1, +1);
            this.claim(ctx, o2, +1);
          }
        }
      }
      if (!progress) break;
    }
    ctx.hard = hard;
  }

  /**
   * Jumper clean-up on a finished (conflict-free) routing: every net that uses a Top jumper is ripped
   * up and routed again around everything else, first without jumpers at all, then with jumpers made
   * dearer (fewer / shorter). A new route is kept only when it is complete and has fewer jumpers or
   * shorter jumper wire. Then the same with one blocking neighbour net ripped up too.
   */
  dropJumpers(ctx, routes, order) {
    const jumps = (r) => (r ? r.segs.filter((s) => s.k === "j") : []);
    const jlen = (r) => jumps(r).reduce((s, x) => s + Math.abs(x.b[0] - x.a[0]) + Math.abs(x.b[1] - x.a[1]), 0);
    const cost = (r) => (r ? r.unrouted * 1e6 + jumps(r).length * 1000 + jlen(r) * 10 + r.length * 0.01 : 0);
    const hard = ctx.hard;
    const pres = ctx.pres;
    ctx.hard = true;
    const penalty = this.jumperPenalty;
    const tryNet = (ni) => {
      const old = routes[ni];
      if (!old || old.unrouted || !jumps(old).length) return false;
      this.claim(ctx, old, -1);
      let best = old;
      for (const mode of ["none", "dear"]) {
        this.allowJumpers = mode !== "none";
        this.jumperPenalty = mode === "dear" ? penalty * 3 : penalty;
        const r = this.routeNet(ni, ctx);
        if (!r.unrouted && cost(r) < cost(best) - 1e-6) best = r;
        if (best !== old && !jumps(best).length) break;
      }
      this.allowJumpers = true;
      this.jumperPenalty = penalty;
      routes[ni] = best;
      this.claim(ctx, best, +1);
      return best !== old;
    };
    for (const ni of order) tryNet(ni);
    // a neighbour in the way: rip it up as well, route the jumper net without jumpers, re-route the
    // neighbour; kept only when the total (jumpers, then length) gets better and nothing is lost
    const budget = Date.now() + (this.dropMs ?? 400);
    for (const ni of order) {
      if (!routes[ni] || !jumps(routes[ni]).length) continue;
      for (const nb of order) {
        if (Date.now() > budget) break;
        if (nb === ni || !routes[nb] || !jumps(routes[ni]).length) continue;
        const before = cost(routes[ni]) + cost(routes[nb]);
        const o1 = routes[ni];
        const o2 = routes[nb];
        this.claim(ctx, o1, -1);
        this.claim(ctx, o2, -1);
        this.allowJumpers = false;
        const r1 = this.routeNet(ni, ctx);
        this.allowJumpers = true;
        let ok = !r1.unrouted;
        let r2 = null;
        if (ok) {
          this.claim(ctx, r1, +1);
          r2 = this.routeNet(nb, ctx);
          ok = !r2.unrouted && cost(r1) + cost(r2) < before - 1e-6;
          if (!ok) this.claim(ctx, r1, -1);
        }
        if (ok) {
          this.claim(ctx, r2, +1);
          routes[ni] = r1;
          routes[nb] = r2;
        } else {
          this.claim(ctx, o1, +1);
          this.claim(ctx, o2, +1);
        }
      }
    }
    ctx.hard = hard;
    ctx.pres = pres;
  }

  /** Add (+1) or remove (-1) a route's clearance claims. */
  claim(ctx, route, sign) {
    if (!route) return;
    if (sign > 0) {
      const id = ++ctx.stampId;
      const rt = this.hw + this.clr + EPS;
      const rv = this.viaR + this.clr + EPS;
      route.cT = [];
      route.cV = [];
      route.cJ = [];
      const add = (shape) => {
        this.forCells(shape, Math.max(rt, rv), (c, d) => {
          if (d < rt && ctx.stampT[c] !== id) {
            ctx.stampT[c] = id;
            route.cT.push(c);
          }
          if (d < rv && ctx.stampV[c] !== id) {
            ctx.stampV[c] = id;
            route.cV.push(c);
          }
        });
      };
      for (const s of route.segs) {
        if (s.k === "w") add({ k: "seg", ax: s.a[0], ay: s.a[1], bx: s.b[0], by: s.b[1], r: this.hw });
        else {
          for (const v of [s.a, s.b]) add({ k: "rr", cx: v[0], cy: v[1], hx: this.viaR, hy: this.viaR, r: this.viaR });
          this.forCells({ k: "seg", ax: s.a[0], ay: s.a[1], bx: s.b[0], by: s.b[1], r: this.hw }, this.hw + 0.6, (c, d) => {
            if (d < this.hw + 0.6 && ctx.stampJ[c] !== id) {
              ctx.stampJ[c] = id;
              route.cJ.push(c);
            }
          });
        }
      }
    }
    for (const c of route.cT) ctx.cntT[c] += sign;
    for (const c of route.cV) ctx.cntV[c] += sign;
    for (const c of route.cJ) ctx.cntJ[c] += sign;
  }

  netConflicts(ctx, r) {
    if (!r) return false;
    let bad = false;
    for (const c of r.cellsT) if (ctx.cntT[c] > 1) {
      ctx.hist[c] += 0.5;
      bad = true;
    }
    for (const c of r.cellsV) if (ctx.cntV[c] > 1) {
      ctx.hist[c] += 0.5;
      bad = true;
    }
    for (const c of r.cellsJ) if (ctx.cntJ[c] > 1) bad = true;
    return bad;
  }

  conflictCount(ctx, r) {
    if (!r) return 0;
    let n = 0;
    for (const c of r.cellsT) if (ctx.cntT[c] > 1) n++;
    for (const c of r.cellsV) if (ctx.cntV[c] > 1) n++;
    for (const c of r.cellsJ) if (ctx.cntJ[c] > 1) n++;
    return n;
  }

  conflicts(ctx, routes, order) {
    return order.filter((ni) => this.netConflicts(ctx, routes[ni]));
  }

  /** Route one net (tree of all its pads). */
  routeNet(ni, ctx) {
    const net = this.m.nets[ni];
    const nx = this.nx;
    const route = { segs: [], cellsT: [], cellsV: [], cellsJ: [], unrouted: 0, length: 0 };
    if (net.pads.length < 2) return route;
    const padCenter = (pi) => [this.m.pads[pi].shape.cx, this.m.pads[pi].shape.cy];
    const hardT = (c) => this.edgeT[c] === 1 || (this.baseT[c] !== -1 && this.baseT[c] !== ni) || (ctx.hard && ctx.cntT[c] > 0);
    const treePads = [net.pads[0]];
    const treeCells = [];
    let todo = net.pads.slice(1);
    while (todo.length) {
      let bestK = 0;
      let bestD = Infinity;
      todo.forEach((pi, k) => {
        const [x, y] = padCenter(pi);
        for (const ti of treePads) {
          const [tx, ty] = padCenter(ti);
          const d = Math.hypot(x - tx, y - ty);
          if (d < bestD) {
            bestD = d;
            bestK = k;
          }
        }
        for (const c of treeCells) {
          const d = Math.hypot(x - (c % nx) * G, y - Math.floor(c / nx) * G);
          if (d < bestD) {
            bestD = d;
            bestK = k;
          }
        }
      });
      const target = todo[bestK];
      todo = todo.filter((_, k) => k !== bestK);
      const epoch = ++ctx.epoch;
      // cells of a pad a track may start/end in: legal ones; the centre cell only when the pad
      // centre is on the grid (an off-grid centre snapped towards a neighbour would break clearance)
      const padStart = (pi) => {
        const [px, py] = padCenter(pi);
        const cc = this.cell(px, py);
        const onGrid = Math.hypot((cc % nx) * G - px, Math.floor(cc / nx) * G - py) < 0.05;
        const cells = this.padCells[pi].filter((c) => !hardT(c) || (c === cc && onGrid));
        return cells.length ? cells : [cc];
      };
      for (const ti of treePads) {
        for (const c of padStart(ti)) {
          {
            ctx.goalStamp[c] = epoch;
            ctx.goalOf[c] = ti;
          }
        }
      }
      for (const c of treeCells) {
        if (ctx.goalStamp[c] !== epoch) {
          ctx.goalStamp[c] = epoch;
          ctx.goalOf[c] = -1;
        }
      }
      const startCells = padStart(target);
      const path = this.astar(ni, startCells, epoch, ctx, hardT);
      if (!path) {
        if (this.debug) {
          const tp = this.m.pads[target];
          let goals = 0;
          for (let c = 0; c < this.N; c++) if (ctx.goalStamp[c] === epoch) goals++;
          console.log("  FAIL", net.name, tp.part.name + "." + tp.pad, "start cells", startCells.length, "goals", goals, "hard", ctx.hard, "tree", treePads.map((t) => this.m.pads[t].part.name + "." + this.m.pads[t].pad).join(" "));
        }
        route.unrouted++;
        continue;
      }
      if (this.debug) {
        const bad = path.cells.filter((c, k) => k > 0 && k < path.cells.length - 1 && ctx.cntT[c] > 0);
        if (bad.length) console.log("  path of", net.name, "uses", bad.length, "claimed cells, pres", ctx.pres, "kinds", path.kinds.filter((x) => x === "j").length, "first", bad.slice(0, 3).map((c) => [(c % nx) * G, Math.floor(c / nx) * G, ctx.cntT[c]]));
      }
      const pts = path.cells.map((c) => [(c % nx) * G, Math.floor(c / nx) * G]);
      const segs = [];
      const [sx, sy] = padCenter(target);
      if (Math.hypot(pts[0][0] - sx, pts[0][1] - sy) > 1e-6) segs.push({ k: "w", a: [sx, sy], b: pts[0] });
      for (let k = 1; k < pts.length; k++) segs.push({ k: path.kinds[k], a: pts[k - 1], b: pts[k] });
      const last = path.cells[path.cells.length - 1];
      const gi = ctx.goalOf[last];
      if (gi >= 0) {
        const [gx, gy] = padCenter(gi);
        const lp = pts[pts.length - 1];
        if (Math.hypot(lp[0] - gx, lp[1] - gy) > 1e-6) segs.push({ k: "w", a: lp, b: [gx, gy] });
      }
      for (const s of segs) {
        const p = route.segs[route.segs.length - 1];
        if (p && p.k === "w" && s.k === "w" && p.b[0] === s.a[0] && p.b[1] === s.a[1] && collinear(p.a, p.b, s.b)) p.b = s.b;
        else route.segs.push({ ...s });
      }
      // cells used as track centres / via centres / jumper path (for conflict checks)
      for (let k = 0; k < path.cells.length; k++) {
        const c = path.cells[k];
        treeCells.push(c);
        if (path.kinds[k] === "j" || path.kinds[k + 1] === "j") route.cellsV.push(c);
        else route.cellsT.push(c);
      }
      for (const s of segs) {
        if (s.k !== "j") continue;
        const i0 = Math.round(s.a[0] / G);
        const j0 = Math.round(s.a[1] / G);
        const i1 = Math.round(s.b[0] / G);
        const j1 = Math.round(s.b[1] / G);
        const n = Math.max(Math.abs(i1 - i0), Math.abs(j1 - j0));
        // the jumper line plus its side neighbours: two bare wires must not cross or touch
        const si = Math.sign(i1 - i0);
        const sj = Math.sign(j1 - j0);
        for (let t = 0; t <= n; t++) {
          const ci = i0 + si * t;
          const cj = j0 + sj * t;
          route.cellsJ.push(cj * nx + ci);
          for (const q of [-1, 1]) {
            const ni2 = ci + q * Math.abs(sj);
            const nj2 = cj + q * Math.abs(si);
            if (ni2 >= 0 && nj2 >= 0 && ni2 < nx && nj2 < this.ny) route.cellsJ.push(nj2 * nx + ni2);
          }
        }
      }
      treePads.push(target);
    }
    route.length = route.segs.reduce((s, x) => s + Math.hypot(x.b[0] - x.a[0], x.b[1] - x.a[1]), 0);
    return route;
  }

  astar(ni, startCells, epoch, ctx, hardT) {
    const nx = this.nx;
    const ny = this.ny;
    const { goalStamp, dist, prev, how, stamp, cntT, cntV, cntJ, hist } = ctx;
    const pres = ctx.pres;
    let gx1 = Infinity;
    let gy1 = Infinity;
    let gx2 = -Infinity;
    let gy2 = -Infinity;
    for (let c = 0; c < this.N; c++) {
      if (goalStamp[c] !== epoch) continue;
      const i = c % nx;
      const j = (c - i) / nx;
      if (i < gx1) gx1 = i;
      if (i > gx2) gx2 = i;
      if (j < gy1) gy1 = j;
      if (j > gy2) gy2 = j;
    }
    const h = (c) => {
      const i = c % nx;
      const j = (c - i) / nx;
      const dx = i < gx1 ? gx1 - i : i > gx2 ? i - gx2 : 0;
      const dy = j < gy1 ? gy1 - j : j > gy2 ? j - gy2 : 0;
      return (Math.max(dx, dy) + (DIAG - 1) * Math.min(dx, dy)) * G;
    };
    const cellCost = (c) => 1 + hist[c] + pres * cntT[c] * 3;
    const viaOk = (c) => this.edgeV[c] === 0 && this.holeV[c] === 0 && (this.baseV[c] === -1 || this.baseV[c] === ni) && !(ctx.hard && cntV[c] > 0);
    const run = ++ctx.run;
    const heap = new Heap();
    for (const c of startCells) {
      if (goalStamp[c] === epoch) return { cells: [c], kinds: [null] };
      stamp[c] = run;
      dist[c] = (cellCost(c) - 1) * G; // an off-centre start cell next to another net costs too
      prev[c] = -1;
      how[c] = -1;
      heap.push(h(c), c);
    }
    const turn = this.turnCost * G;
    const jmax = Math.min(32, Math.max(nx, ny)); // wire jumpers at most ~20 mm
    const closed = ctx.closed;
    let expanded = 0;
    while (heap.size) {
      const c = heap.pop();
      if (closed[c] === run) continue;
      closed[c] = run;
      if (goalStamp[c] === epoch) return this.backtrack(c, prev, how);
      if (++expanded > this.maxExpand) {
        if (this.debug) console.log("  EXPANSION LIMIT");
        return null;
      }
      const i = c % nx;
      const j = (c - i) / nx;
      const d0 = dist[c];
      const hc = how[c];
      for (let m = 0; m < 8; m++) {
        const [di, dj, w] = MOVES[m];
        const ii = i + di;
        const jj = j + dj;
        if (ii < 0 || jj < 0 || ii >= nx || jj >= ny) continue;
        const n = jj * nx + ii;
        const isGoal = goalStamp[n] === epoch;
        if (!isGoal && hardT(n)) continue;
        if (di && dj && !isGoal && (hardT(j * nx + ii) || hardT(jj * nx + i))) continue;
        const nd = d0 + w * G * cellCost(n) + (hc >= 0 && hc !== m ? turn : 0);
        if (stamp[n] !== run || nd < dist[n] - 1e-9) {
          stamp[n] = run;
          dist[n] = nd;
          prev[n] = c;
          how[n] = m;
          closed[n] = 0;
          heap.push(nd + h(n), n);
        }
      }
      // straight wire jumper on Top from this cell (vias on the 1.27 mm grid, 5.08 mm and longer)
      // (not right after another jumper: two wires in one via hole / an L-shaped wire)
      if (!this.allowJumpers || hc >= 8 || !viaOk(c) || this.jStatic[c]) continue;
      if (ctx.hard && cntJ[c] > 0) continue;
      const vc = pres * cntV[c] * 4 * G;
      for (let m = 0; m < 4; m++) {
        const [di, dj] = MOVES[m];
        let jc = 0;
        for (let k = 1; k <= jmax; k++) {
          const ii = i + di * k;
          const jj = j + dj * k;
          if (ii < 0 || jj < 0 || ii >= nx || jj >= ny) break;
          const n = jj * nx + ii;
          if (this.jStatic[n] || (ctx.hard && cntJ[n] > 0)) break;
          jc += cntJ[n];
          if (k % 2 || k < 8) continue;
          if (!viaOk(n)) continue;
          const nd = d0 + k * G * 2.5 + this.jumperPenalty + vc + pres * (jc * 2 + cntV[n] * 4) * G;
          if (stamp[n] !== run || nd < dist[n] - 1e-9) {
            stamp[n] = run;
            dist[n] = nd;
            prev[n] = c;
            how[n] = 8 + m;
            closed[n] = 0;
            heap.push(nd + h(n), n);
          }
        }
      }
    }
    return null;
  }

  backtrack(c, prev, how) {
    const cells = [];
    const kinds = [];
    while (c !== -1) {
      cells.push(c);
      kinds.push(how[c] >= 8 ? "j" : "w");
      c = prev[c];
    }
    cells.reverse();
    kinds.reverse();
    kinds[0] = null; // kinds[k] = the step INTO cells[k]
    return { cells, kinds };
  }
}

const MOVES = [
  [1, 0, 1], [-1, 0, 1], [0, 1, 1], [0, -1, 1],
  [1, 1, DIAG], [1, -1, DIAG], [-1, 1, DIAG], [-1, -1, DIAG],
];


function collinear(a, b, c) {
  const cross = (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]);
  const dot = (b[0] - a[0]) * (c[0] - b[0]) + (b[1] - a[1]) * (c[1] - b[1]);
  return Math.abs(cross) < 1e-9 && dot >= 0;
}

// ----------------------------------------------------------------------------- DRC
export function checkRouting(model, routing, rules, viaDiameter) {
  const hw = (rules.widthMil * MIL) / 2;
  const clr = rules.clearanceMil * MIL;
  const items = [];
  for (const p of model.pads) items.push({ net: p.net, s: p.shape, kind: "pad", part: p.part.name });
  for (const w of routing.wires) items.push({ net: w.net, s: { k: "seg", ax: w.a[0], ay: w.a[1], bx: w.b[0], by: w.b[1], r: hw }, kind: "wire" });
  for (const v of routing.vias) items.push({ net: v.net, s: { k: "rr", cx: v.x, cy: v.y, hx: viaDiameter / 2, hy: viaDiameter / 2, r: viaDiameter / 2 }, kind: "via" });
  // a track that starts in the centre of its pad is as close to the neighbouring pad as the
  // footprint itself allows (e.g. a 2 mm pitch capacitor): that is not a routing error
  const ownPads = model.pads;
  const atOwnPad = (W, P, d) => {
    if (W.kind !== "wire") return false;
    for (const [x, y] of [[W.s.ax, W.s.ay], [W.s.bx, W.s.by]]) {
      const own = ownPads.find((p) => p.net === W.net && shapeDist(x, y, p.shape) <= 1e-6);
      if (!own) continue;
      const de = shapeShapeDist({ k: "seg", ax: x, ay: y, bx: x, by: y, r: W.s.r }, P.s);
      if (de <= d + 0.01) return true;
    }
    return false;
  };
  const inherent = (A, B, d) =>
    (A.kind === "pad" && atOwnPad(B, A, d)) || (B.kind === "pad" && atOwnPad(A, B, d)) || (atOwnPad(A, B, d) && atOwnPad(B, A, d));
  const errors = [];
  for (let a = 0; a < items.length; a++) {
    for (let b = a + 1; b < items.length; b++) {
      const A = items[a];
      const B = items[b];
      if (A.kind === "pad" && B.kind === "pad") continue; // footprint geometry, not routing
      if (A.net === B.net && A.net >= 0) continue;
      const d = shapeShapeDist(A.s, B.s);
      if (d < clr - 0.03 && !inherent(A, B, d)) errors.push({ d, a: A, b: B });
    }
  }
  for (const it of items) {
    if (it.kind === "pad") continue;
    const [x1, y1, x2, y2] = shapeBox(it.s, 0);
    const e = Math.min(x1, y1, model.W - x2, model.H - y2);
    if (e < clr - 0.03) errors.push({ d: e, a: it, b: { kind: "edge", net: -1 } });
  }
  const jumpers = routing.jumpers.map((j) => ({ net: j.net, s: { k: "seg", ax: j.a[0], ay: j.a[1], bx: j.b[0], by: j.b[1], r: 0.3 } }));
  for (let a = 0; a < jumpers.length; a++) {
    for (let b = a + 1; b < jumpers.length; b++) {
      if (jumpers[a].net === jumpers[b].net) continue;
      const d = shapeShapeDist(jumpers[a].s, jumpers[b].s);
      if (d < 0.3) errors.push({ d, a: { kind: "jumper", net: jumpers[a].net }, b: { kind: "jumper", net: jumpers[b].net } });
    }
  }
  return errors;
}

// ----------------------------------------------------------------------------- entry
/**
 * Route a placed design.
 * @returns {{ wires:[{net,a,b}], jumpers:[{net,a,b}], vias:[{net,x,y}], failed:string[], unrouted, length, tries, drc, netNames }}
 */
export function routeDesign(design, placements, rules, opts = {}) {
  const o = {
    viaDiameter: 1.9304,
    viaDrill: 0.8128,
    jumperPenalty: 14,
    tries: 6,
    iterations: 30,
    timeMs: 5000,
    seed: 1,
    ...opts,
  };
  const model = buildModel(design, placements, rules, o.obstacles);
  const router = new GridRouter(model, rules, o);
  router.debug = !!o.debug;
  router.noClean = !!o.noClean;
  router.maxExpand = o.maxExpand ?? 150000;
  router.turnCost = o.turnCost ?? 1.0;
  router.cleanTries = o.cleanTries ?? 6;
  router.dropMs = o.dropMs ?? 400;
  router.repairMs = o.repairMs ?? 1500;
  if (o.presStart) router.presStart = o.presStart;
  const netOrder = model.nets.map((_, i) => i).filter((i) => model.nets[i].pads.length >= 2);
  const span = (i) => {
    const b = new BBox();
    for (const pi of model.nets[i].pads) b.add(model.pads[pi].shape.cx, model.pads[pi].shape.cy);
    return b.w + b.h;
  };
  let rnd = o.seed >>> 0 || 1;
  const rand = () => {
    rnd ^= rnd << 13;
    rnd ^= rnd >>> 17;
    rnd ^= rnd << 5;
    return (rnd >>> 0) / 4294967296;
  };
  const base = netOrder.slice().sort((a, b) => span(a) - span(b));
  const t0 = Date.now();
  let best = null;
  let tries = 0;
  for (let t = 0; t < o.tries; t++) {
    let order;
    if (t === 0) order = base;
    else {
      const failed = best ? best.failed.map((n) => model.nets.findIndex((x) => x.name === n)) : [];
      const rest = netOrder.filter((i) => !failed.includes(i)).sort((a, b) => span(a) * (0.4 + rand() * 1.4) - span(b) * (0.4 + rand() * 1.4));
      order = rand() < 0.7 ? [...failed.sort(() => rand() - 0.5), ...rest] : netOrder.slice().sort((a, b) => span(a) * (0.4 + rand() * 1.4) - span(b) * (0.4 + rand() * 1.4));
    }
    const r = router.run(order, o.iterations);
    tries++;
    const score = [r.unrouted, r.jumpers.length, r.length];
    if (!best || score[0] < best.score[0] || (score[0] === best.score[0] && (score[1] < best.score[1] || (score[1] === best.score[1] && score[2] < best.score[2])))) {
      best = { ...r, score };
    }
    if (best.unrouted === 0 && best.jumpers.length === 0) break;
    if (Date.now() - t0 > o.timeMs) break;
  }
  const what = (x) => {
    const kind = { pad: "ploška", wire: "spoj", via: "průchod", edge: "okraj desky", jumper: "propojka" }[x.kind] || x.kind;
    const net = x.net >= 0 ? ` ${model.nets[x.net].name}` : "";
    return `${kind}${x.part ? " " + x.part : ""}${net}`;
  };
  const drc = checkRouting(model, best, rules, o.viaDiameter).map((e) => `${what(e.a)} ↔ ${what(e.b)}: mezera ${Math.max(0, e.d).toFixed(2)} mm`);
  return {
    wires: best.wires.map((w) => ({ ...w, net: model.nets[w.net].name })),
    jumpers: best.jumpers.map((w) => ({ ...w, net: model.nets[w.net].name })),
    vias: best.vias.map((v) => ({ ...v, net: model.nets[v.net].name })),
    failed: best.failed,
    unrouted: best.unrouted,
    length: best.length,
    tries,
    drc,
    viaDiameter: o.viaDiameter,
    viaDrill: o.viaDrill,
    width: rules.widthMil * MIL,
  };
}
