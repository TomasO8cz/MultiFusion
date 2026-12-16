// Placement improvement with the router in the loop.
//
// The placer's own cost (airwire length + crossings) is only a guess at how well a single-sided board
// routes. Here every candidate placement is actually routed (a quick routing pass), and a local
// search moves / rotates / swaps parts next to the connections that failed or needed a Top jumper,
// keeping a change when the routed result gets better:
//   unrouted connections  >>  number of jumpers  >>  jumper wire length  >>  track length.
// Deterministic for a given seed (own PRNG, the router is seeded too).

import { BBox } from "./geometry.js";
import { routeDesign } from "./router.js";
import { placeAuthor } from "./boardextras.js";
import { missingAirwires } from "./airwires.js";

const STEP = 1.27;

/** One number for a routing result (smaller is better). */
export function routingCost(r) {
  if (!r) return Infinity;
  const jl = r.jumpers.reduce((s, j) => s + Math.abs(j.b[0] - j.a[0]) + Math.abs(j.b[1] - j.a[1]), 0);
  return r.unrouted * 1e5 + r.drc.length * 1e4 + r.jumpers.length * 400 + jl * 8 + r.length;
}

/**
 * Routing of one placement. The author text goes where nothing is after routing; only when the
 * board has no such spot it is placed first and the tracks are routed around it.
 */
export function evaluatePlacement(design, pl, opts = {}) {
  const ro = {
    tries: opts.tries ?? 1,
    iterations: opts.iterations ?? 10,
    timeMs: opts.timeMs ?? 600,
    seed: opts.seed ?? 1,
    // a quick pass (the local search) gives up sooner on hopeless connections
    maxExpand: opts.quick ? 40000 : 150000,
    cleanTries: opts.quick ? 2 : 6,
    dropMs: opts.quick ? 150 : 400,
    repairMs: opts.quick ? 120 : 1500,
  };
  const ro2 = design.routeOpts || {};
  ro.jumpers = ro2.jumpers !== false;
  const holes = (ro2.holes || []).map((h) => ({ k: "rr", cx: h.x, cy: h.y, hx: h.d / 2, hy: h.d / 2, r: h.d / 2 }));
  let routing = routeDesign(design, pl, design.rules, { ...ro, obstacles: holes });
  let author = placeAuthor(design, pl, 1.0, routing, design.keepouts);
  if (author && !author.free) {
    author = placeAuthor(design, pl, 1.0, null, design.keepouts);
    routing = routeDesign(design, pl, design.rules, { ...ro, obstacles: [...holes, author.obstacle] });
  }
  let cost = routingCost(routing);
  // a smooth guide: how far apart the still open connections are (closer = nearer to a solution)
  if (routing.unrouted) cost += missingAirwires(design, pl, routing).reduce((t, w) => t + Math.hypot(w.a[0] - w.b[0], w.a[1] - w.b[1]), 0) * 20;
  return { pl, author, routing, cost };
}

/**
 * Local search from a placement, routing every step. A generator: yields between steps (for the UI)
 * and returns the best {pl, author, routing, cost} found.
 * opts: { timeMs = 12000, attempts (max routed tries, 0 = by time only), seed = 1, start: an already evaluated result, iterations: router passes,
 *         shouldStop: () => bool }
 */
export function* improvePlacement(design, startPl, opts = {}) {
  const { resolved, board, rules } = design;
  const timeMs = opts.timeMs ?? 12000;
  const t0 = Date.now();
  const parts = resolved.parts.filter((p) => p.pkg && startPl[p.name]);
  const movable = parts.filter((p) => !p.at && startPl[p.name].x <= board.w && startPl[p.name].y <= board.h);
  let cur = opts.start || evaluatePlacement(design, startPl, { quick: true });
  let best = cur;
  if (!movable.length) return best;
  let rnd = ((opts.seed ?? 1) * 2246822519) >>> 0 || 1;
  const rand = () => {
    rnd ^= rnd << 13;
    rnd ^= rnd >>> 17;
    rnd ^= rnd << 5;
    return (rnd >>> 0) / 4294967296;
  };
  const edge = rules.edgeMm ?? 2;
  const gap = Math.min(rules.gapMm ?? 1.5, 1.0);
  const area = new BBox().add(edge, edge).add(board.w - edge, board.h - edge);
  const boxOf = (p, pl) => p.pkg.bbox.transformed(pl.rot, pl.x, pl.y);
  const keepouts = design.keepouts || [];
  const legal = (pl, moved) => {
    for (const p of moved) {
      const b = boxOf(p, pl[p.name]);
      if (!b.inside(area)) return false;
      const bi = b.inflate(gap / 2);
      if (keepouts.some((k) => bi.overlaps(k))) return false;
      for (const q of parts) {
        if (q === p || moved.includes(q) && parts.indexOf(q) < parts.indexOf(p)) continue;
        if (bi.overlaps(boxOf(q, pl[q.name]).inflate(gap / 2))) return false;
      }
    }
    return true;
  };
  // parts next to trouble: pads of failed nets / jumper nets, and parts under a jumper or airwire
  const trouble = (res) => {
    const nets = new Set([...res.routing.failed, ...res.routing.jumpers.map((j) => j.net)]);
    const pts = res.routing.jumpers.flatMap((j) => [j.a, j.b]);
    const out = [];
    for (const p of movable) {
      const inNet = resolved.nets.some((n) => nets.has(n.name) && n.conns.some((c) => c.part === p));
      const b = boxOf(p, res.pl[p.name]).inflate(4);
      const near = pts.some(([x, y]) => x >= b.x1 && x <= b.x2 && y >= b.y1 && y <= b.y2);
      if (inNet || near) out.push(p);
    }
    return out.length ? out : movable;
  };
  const rots = (p) => (rules.singleSided && p.pkg.isSmd && !p.pkg.isTht ? ["MR0", "MR90", "MR180", "MR270"] : ["R0", "R90", "R180", "R270"]);
  const same = (a, b) => a.pkg === b.pkg;
  let hot = trouble(cur);
  let step = 0;
  let sinceBest = 0;
  const attempts = opts.attempts || 0;
  // progress 0..1: by attempts when given, else by time
  let tried = 0;
  const progress = () => Math.max(attempts ? Math.max(tried / attempts, step / (attempts * 20)) : 0, (Date.now() - t0) / timeMs);
  while (progress() < 1) {
    if (best.routing.unrouted === 0 && best.routing.jumpers.length === 0 && sinceBest > 25) break;
    if (opts.shouldStop && opts.shouldStop()) break;
    step++;
    const pl = { ...cur.pl };
    const p = rand() < 0.8 ? hot[Math.floor(rand() * hot.length)] : movable[Math.floor(rand() * movable.length)];
    const old = pl[p.name];
    const r = rand();
    let moved = [p];
    if (r < 0.1 && !p.edge) {
      // jump to a random spot (free room elsewhere on the board)
      const b = p.pkg.bbox.transformed(old.rot);
      const x = area.x1 - b.x1 + rand() * Math.max(0, area.x2 - area.x1 - b.w);
      const y = area.y1 - b.y1 + rand() * Math.max(0, area.y2 - area.y1 - b.h);
      pl[p.name] = { ...old, x: round(Math.round(x / STEP) * STEP), y: round(Math.round(y / STEP) * STEP) };
    } else if (r < 0.55 || p.edge) {
      const span = 1 + Math.floor(rand() * 4);
      const dx = p.edge ? 0 : Math.round((rand() * 2 - 1) * span) * STEP;
      const dy = Math.round((rand() * 2 - 1) * span) * STEP;
      if (!dx && !dy) continue;
      pl[p.name] = { ...old, x: round(old.x + dx), y: round(old.y + dy) };
    } else if (r < 0.8) {
      const rs = rots(p).filter((x) => x !== old.rot);
      pl[p.name] = { ...old, rot: rs[Math.floor(rand() * rs.length)] };
    } else {
      // swap places with another part: same footprint (keeps the layout) or any movable part
      const pool = movable.filter((q) => q !== p && !q.edge && (rand() < 0.6 ? same(p, q) : true));
      if (!pool.length || p.edge) continue;
      const q = pool[Math.floor(rand() * pool.length)];
      const oq = pl[q.name];
      pl[p.name] = { ...old, x: oq.x, y: oq.y };
      pl[q.name] = { ...oq, x: old.x, y: old.y };
      moved = [p, q];
    }
    if (!legal(pl, moved)) continue;
    tried++;
    const res = evaluatePlacement(design, pl, { seed: step, iterations: opts.iterations ?? 10, quick: true });
    sinceBest++;
    // accept equal-or-better, and slightly worse now and then (plateaus are common)
    const T0 = opts.T0 ?? 60;
    const T = T0 * Math.pow(0.05, progress());
    if (res.cost <= cur.cost || rand() < Math.exp((cur.cost - res.cost) / Math.max(T, 1e-3))) {
      cur = res;
      hot = trouble(cur);
      if (res.cost < best.cost) {
        best = res;
        sinceBest = 0;
      }
    }
    if (tried % 4 === 0) yield { step: tried, best };
  }
  return best;
}

function round(v) {
  return Math.round(v * 10000) / 10000;
}
