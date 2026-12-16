// Automatic component placement on the board.
//  * connectors / terminal blocks go to the board edge (school rule: power & IO at the edge)
//  * other parts are placed greedily, most-connected first, where their pads are closest to
//    already placed pads of the same nets (short airwires = easier single-sided routing)
//  * all positions on a 0.05" grid, parts keep a gap between each other and from the edge.

import { BBox, xform } from "./geometry.js";

const STEP = 1.27;

export function padWorld(part, padName, place) {
  const p = part.pkg.pads.get(padName);
  return xform(p.x, p.y, place.rot, place.x, place.y);
}

function rotationsFor(part, rules) {
  const smdBottom = rules.singleSided && part.pkg.isSmd && !part.pkg.isTht;
  return smdBottom ? ["MR0", "MR90"] : ["R0", "R90"];
}

/** pads of a part grouped by net: [{pad, net}] */
function partPadsWithNets(part, nets) {
  const out = [];
  for (const n of nets) {
    for (const c of n.conns) {
      if (c.part !== part) continue;
      const con = part.device.connects.find((x) => x.gate === c.gate && x.pin === c.pin);
      if (con) for (const pad of con.pads) out.push({ pad, net: n.name });
    }
  }
  return out;
}

/**
 * @returns {{ placements: Object<string,{x,y,rot}>, warnings: string[] }}
 */
export function autoPlace(resolved, board, rules, { improve = 3, keepouts = [] } = {}) {
  const parts = resolved.parts.filter((p) => p.pkg);
  const W = board.w;
  const H = board.h;
  const edge = rules.edgeMm ?? 2;
  const area = new BBox().add(edge, edge).add(W - edge, H - edge);
  const placements = {};
  const boxes = new Map(); // part name -> placed box
  const netPads = new Map(); // net -> Map(part name -> [[x,y]...])
  const warnings = [];
  keepouts.forEach((k, i) => boxes.set(`\u0000keepout${i}`, k)); // mounting holes etc.
  const padsByPart = new Map(parts.map((p) => [p, partPadsWithNets(p, resolved.nets)]));
  const cx0 = W / 2;
  const cy0 = H / 2;

  const commit = (part, place, box) => {
    placements[part.name] = place;
    boxes.set(part.name, box);
    for (const { pad, net } of padsByPart.get(part)) {
      if (!netPads.has(net)) netPads.set(net, new Map());
      const m = netPads.get(net);
      if (!m.has(part.name)) m.set(part.name, []);
      m.get(part.name).push(padWorld(part, pad, place));
    }
  };
  const uncommit = (part) => {
    delete placements[part.name];
    boxes.delete(part.name);
    for (const m of netPads.values()) m.delete(part.name);
  };
  const fits = (box, gap) => {
    if (!box.inside(area)) return false;
    const b = box.inflate(gap / 2);
    for (const o of boxes.values()) if (b.overlaps(o.inflate(gap / 2))) return false;
    return true;
  };
  // wiring cost of a part at a position: each pad -> nearest pad of the same net on other parts
  const padCost = (localPads, x, y) => {
    let cost = 0;
    for (const { net, xy } of localPads) {
      const m = netPads.get(net);
      const px = xy[0] + x;
      const py = xy[1] + y;
      let best = Infinity;
      if (m) {
        for (const pts of m.values()) {
          for (const [ox, oy] of pts) {
            const d = Math.abs(ox - px) + Math.abs(oy - py);
            if (d < best) best = d;
          }
        }
      }
      cost += best === Infinity ? 0.15 * (Math.abs(px - cx0) + Math.abs(py - cy0)) : best;
    }
    return cost + 0.02 * (Math.abs(x - cx0) + Math.abs(y - cy0)); // slight pull to the centre
  };
  const localPadsOf = (p, rot) =>
    padsByPart.get(p).map(({ pad, net }) => {
      const q = p.pkg.pads.get(pad);
      return { net, xy: xform(q.x, q.y, rot) };
    });
  const bestSpot = (p, gap) => {
    let best = null;
    for (const rot of rotationsFor(p, rules)) {
      const lb = p.pkg.bbox.transformed(rot);
      const localPads = localPadsOf(p, rot);
      const xMin = snapUp(area.x1 - lb.x1);
      const xMax = snapDown(area.x2 - lb.x2);
      const yMin = snapUp(area.y1 - lb.y1);
      const yMax = snapDown(area.y2 - lb.y2);
      for (let x = xMin; x <= xMax + 1e-9; x += STEP) {
        for (let y = yMin; y <= yMax + 1e-9; y += STEP) {
          const box = lb.transformed("R0", x, y);
          if (!fits(box, gap)) continue;
          const cost = padCost(localPads, x, y);
          if (!best || cost < best.cost - 1e-9) best = { cost, place: { x: round(x), y: round(y), rot }, box };
        }
      }
    }
    return best;
  };

  // 1) fixed positions from the description
  for (const p of parts) {
    if (!p.at) continue;
    const place = { x: p.at.x, y: p.at.y, rot: p.at.rot };
    commit(p, place, p.pkg.bbox.transformed(place.rot, place.x, place.y));
  }

  // 2) edge parts: long side along the left edge, then the right edge
  const edgeParts = parts.filter((p) => !p.at && p.edge);
  let side = 0;
  for (const p of edgeParts) {
    let done = false;
    for (let s = 0; s < 2 && !done; s++) {
      const left = (side + s) % 2 === 0;
      const rots = rotationsFor(p, rules)
        .map((rot) => ({ rot, b: p.pkg.bbox.transformed(rot) }))
        .sort((a, b) => (a.b.w - a.b.h) - (b.b.w - b.b.h)); // prefer vertical (narrow)
      for (const { rot, b } of rots) {
        const x = left ? snapUp(area.x1 - b.x1) : snapDown(area.x2 - b.x2);
        for (let k = 0; k < 400 && !done; k++) {
          const y = snap(H / 2) + Math.ceil(k / 2) * STEP * (k % 2 ? 1 : -1); // from the centre outwards
          const box = b.transformed("R0", x, y);
          if (fits(box, rules.gapMm)) {
            commit(p, { x, y, rot }, box);
            done = true;
          }
        }
        if (done) break;
      }
    }
    side++;
  }

  // 3) everything else, most connected first
  const movable = parts.filter((p) => !placements[p.name]);
  const degree = (p) => padsByPart.get(p).length;
  movable.sort((a, b) => degree(b) - degree(a) || b.pkg.bbox.w * b.pkg.bbox.h - a.pkg.bbox.w * a.pkg.bbox.h);
  const parked = new Set();
  for (const p of movable) {
    let best = null;
    for (const gap of [rules.gapMm, Math.min(rules.gapMm, 0.8), 0.3]) {
      best = bestSpot(p, gap);
      if (best) {
        if (gap < rules.gapMm) warnings.push(`${p.name}: málo místa – rozestup zmenšen na ${gap} mm`);
        break;
      }
    }
    if (!best) {
      // does not fit: park it right of the board so the user can see it
      const lb = p.pkg.bbox;
      const right = [...boxes.values()].reduce((m, b) => Math.max(m, b.x2), W);
      const place = { x: round(snapUp(right + 5 - lb.x1)), y: round(snap(H / 2)), rot: rotationsFor(p, rules)[0] };
      warnings.push(`${p.name}: nevešel se na desku ${W} × ${H} mm – je vpravo mimo desku, zvětši desku nebo uber rozestup`);
      best = { place, box: lb.transformed(place.rot, place.x, place.y) };
      parked.add(p);
    }
    commit(p, best.place, best.box);
  }

  // 4) improvement passes: lift each part and drop it where its wiring is shortest
  for (let it = 0; it < improve; it++) {
    let moved = 0;
    for (const p of movable) {
      if (parked.has(p)) continue;
      const cur = placements[p.name];
      const curBox = boxes.get(p.name);
      uncommit(p);
      const curCost = padCost(localPadsOf(p, cur.rot), cur.x, cur.y);
      const best = bestSpot(p, rules.gapMm);
      if (best && best.cost < curCost - 0.5) {
        commit(p, best.place, best.box);
        moved++;
      } else {
        commit(p, cur, curBox);
      }
    }
    if (!moved) break;
  }
  return { placements, warnings };
}

function snap(v) {
  return Math.round(v / STEP) * STEP;
}
function snapUp(v) {
  return Math.ceil(v / STEP - 1e-9) * STEP;
}
function snapDown(v) {
  return Math.floor(v / STEP + 1e-9) * STEP;
}
function round(v) {
  return Math.round(v * 10000) / 10000;
}

/** Airwires (minimum spanning tree per net) for previews: [{net, a:[x,y], b:[x,y]}] */
export function airwires(resolved, placements) {
  const out = [];
  for (const n of resolved.nets) {
    const pts = [];
    for (const c of n.conns) {
      const pl = placements[c.part.name];
      if (!pl || !c.part.pkg) continue;
      const con = c.part.device.connects.find((x) => x.gate === c.gate && x.pin === c.pin);
      if (con) for (const pad of con.pads) pts.push(padWorld(c.part, pad, pl));
    }
    if (pts.length < 2) continue;
    const inTree = [0];
    const rest = new Set(pts.map((_, i) => i).slice(1));
    while (rest.size) {
      let best = null;
      for (const i of inTree) {
        for (const j of rest) {
          const d = Math.hypot(pts[i][0] - pts[j][0], pts[i][1] - pts[j][1]);
          if (!best || d < best[0]) best = [d, i, j];
        }
      }
      out.push({ net: n.name, a: pts[best[1]], b: pts[best[2]], len: best[0] });
      inTree.push(best[2]);
      rest.delete(best[2]);
    }
  }
  return out;
}

// ----------------------------------------------------------------------------- annealing
/**
 * Improve a placement by simulated annealing: minimise airwire length plus a penalty for airwires
 * of different nets that cross (crossings are what makes single-sided routing hard). Overlaps are
 * allowed during the search with a growing penalty, then removed by a legalisation pass.
 * Parts given with at= stay where they are; edge parts only slide along their edge.
 */
export function annealPlacement(resolved, board, rules, start, { seed = 1, iterations = 30000, crossWeight = 25, channelWeight = 0, keepouts = [], gap = rules.gapMm ?? 1.5 } = {}) {
  const parts = resolved.parts.filter((p) => p.pkg && start[p.name]);
  const W = board.w;
  const H = board.h;
  const edge = rules.edgeMm ?? 2;
  const area = new BBox().add(edge, edge).add(W - edge, H - edge);
  let rnd = (seed * 2654435761) >>> 0 || 1;
  const rand = () => {
    rnd ^= rnd << 13;
    rnd ^= rnd >>> 17;
    rnd ^= rnd << 5;
    return (rnd >>> 0) / 4294967296;
  };
  const place = {};
  for (const p of parts) place[p.name] = { ...start[p.name] };
  const movable = parts.filter((p) => !p.at && place[p.name].x <= W && place[p.name].y <= H);
  if (!movable.length) return place;
  const pinsOf = new Map(parts.map((p) => [p, partPadsWithNets(p, resolved.nets)]));
  const netsOfPart = new Map(parts.map((p) => [p, [...new Set(pinsOf.get(p).map((x) => x.net))]]));
  const netNames = resolved.nets.map((n) => n.name);
  const netParts = new Map(netNames.map((n) => [n, []]));
  for (const p of parts) for (const n of netsOfPart.get(p)) netParts.get(n).push(p);
  const boxOf = (p) => p.pkg.bbox.transformed(place[p.name].rot, place[p.name].x, place[p.name].y).inflate(gap / 2);
  const boxes = new Map(parts.map((p) => [p, boxOf(p)]));
  const ovl = (a, b) => Math.max(0, Math.min(a.x2, b.x2) - Math.max(a.x1, b.x1)) * Math.max(0, Math.min(a.y2, b.y2) - Math.max(a.y1, b.y1));
  const outside = (b) => {
    const inner = b.inflate(-gap / 2);
    return Math.max(0, area.x1 - inner.x1) + Math.max(0, inner.x2 - area.x2) + Math.max(0, area.y1 - inner.y1) + Math.max(0, inner.y2 - area.y2);
  };
  const overlapCost = () => {
    let o = 0;
    for (let i = 0; i < parts.length; i++) {
      const a = boxes.get(parts[i]);
      o += outside(a) * 20;
      for (const k of keepouts) o += ovl(a, k) * 4;
      for (let j = i + 1; j < parts.length; j++) o += ovl(a, boxes.get(parts[j]));
    }
    return o;
  };
  const netEdges = (n) => {
    const pts = [];
    for (const p of netParts.get(n)) {
      for (const { pad, net } of pinsOf.get(p)) if (net === n) pts.push(padWorld(p, pad, place[p.name]));
    }
    const out = [];
    if (pts.length < 2) return { len: 0, edges: out };
    const inT = new Uint8Array(pts.length);
    const best = new Float64Array(pts.length).fill(Infinity);
    const from = new Int32Array(pts.length).fill(-1);
    inT[0] = 1;
    let cur = 0;
    let len = 0;
    for (let k = 1; k < pts.length; k++) {
      for (let j = 0; j < pts.length; j++) {
        if (inT[j]) continue;
        const d = Math.hypot(pts[j][0] - pts[cur][0], pts[j][1] - pts[cur][1]);
        if (d < best[j]) {
          best[j] = d;
          from[j] = cur;
        }
      }
      let bj = -1;
      for (let j = 0; j < pts.length; j++) if (!inT[j] && (bj < 0 || best[j] < best[bj])) bj = j;
      inT[bj] = 1;
      len += best[bj];
      out.push([pts[from[bj]], pts[bj]]);
      cur = bj;
    }
    return { len, edges: out };
  };
  const cross = (a, b) => {
    const [p1, p2] = a;
    const [p3, p4] = b;
    const d = (p, q, r) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
    return d(p3, p4, p1) * d(p3, p4, p2) < -1e-9 && d(p1, p2, p3) * d(p1, p2, p4) < -1e-9;
  };
  // routing channels: pads of different parts (and nets) closer than `channel` leave no room for a
  // track between them on a single-sided board, so a part gets walled in
  const padList = [];
  for (const p of parts) {
    const netOf = new Map(pinsOf.get(p).map((x) => [x.pad, x.net]));
    for (const [name, pad] of p.pkg.pads) padList.push({ p, name, net: netOf.get(name) ?? null, r: Math.max(pad.w || 0, pad.h || 0, pad.drill || 0) / 2 });
  }
  const clr = (rules.clearanceMil ?? 40) * 0.0254;
  const tw = (rules.widthMil ?? 40) * 0.0254;
  const padXY = new Map();
  const updPads = (p) => {
    for (const q of padList) if (q.p === p) padXY.set(q, padWorld(p, q.name, place[p.name]));
  };
  const channelCost = () => {
    if (!channelWeight) return 0;
    let c = 0;
    for (let i = 0; i < padList.length; i++) {
      const a = padList[i];
      const [ax, ay] = padXY.get(a);
      for (let j = i + 1; j < padList.length; j++) {
        const b = padList[j];
        if (a.p === b.p || (a.net && a.net === b.net)) continue;
        const need = a.r + b.r + 2 * clr + tw;
        const [bx, by] = padXY.get(b);
        const dx = Math.abs(ax - bx);
        if (dx >= need) continue;
        const d = Math.hypot(dx, ay - by);
        if (d < need) c += need - d;
      }
    }
    return c * channelWeight;
  };
  for (const p of parts) updPads(p);
  const cache = new Map(netNames.map((n) => [n, netEdges(n)]));
  const wiring = () => {
    let len = 0;
    const all = [];
    for (const [n, e] of cache) {
      len += e.len;
      for (const s of e.edges) all.push([n, s]);
    }
    let x = 0;
    for (let i = 0; i < all.length; i++) {
      for (let j = i + 1; j < all.length; j++) if (all[i][0] !== all[j][0] && cross(all[i][1], all[j][1])) x++;
    }
    return len + crossWeight * x + channelCost();
  };
  let ow = 2;
  let wcost = wiring();
  let ocost = overlapCost();
  let best = null;
  let bestCost = Infinity;
  const rots = (p) => (rules.singleSided && p.pkg.isSmd && !p.pkg.isTht ? ["MR0", "MR90", "MR180", "MR270"] : ["R0", "R90", "R180", "R270"]);
  const T0 = 20;
  const T1 = 0.05;
  for (let it = 0; it < iterations; it++) {
    const f = it / iterations;
    const T = T0 * Math.pow(T1 / T0, f);
    ow = 2 * Math.pow(400, f);
    const p = movable[Math.floor(rand() * movable.length)];
    const old = place[p.name];
    const r = rand();
    let moved = [p];
    let olds = [old];
    if (r < 0.6) {
      const span = Math.max(1, Math.round((1 - f) * 12));
      const dx = Math.round((rand() * 2 - 1) * span) * STEP;
      const dy = Math.round((rand() * 2 - 1) * span) * STEP;
      if (dx === 0 && dy === 0) continue;
      place[p.name] = p.edge ? { ...old, y: round(old.y + dy) } : { ...old, x: round(old.x + dx), y: round(old.y + dy) };
    } else if (r < 0.8 && !p.edge) {
      const rs = rots(p);
      place[p.name] = { ...old, rot: rs[Math.floor(rand() * rs.length)] };
    } else if (!p.edge) {
      const q = movable[Math.floor(rand() * movable.length)];
      if (q === p || q.edge) continue;
      const oq = place[q.name];
      place[p.name] = { ...old, x: oq.x, y: oq.y };
      place[q.name] = { ...oq, x: old.x, y: old.y };
      moved = [p, q];
      olds = [old, oq];
    } else continue;
    const savedBoxes = moved.map((m) => boxes.get(m));
    for (const m of moved) {
      boxes.set(m, boxOf(m));
      updPads(m);
    }
    const touched = new Set(moved.flatMap((m) => netsOfPart.get(m)));
    const saved = new Map([...touched].map((n) => [n, cache.get(n)]));
    for (const n of touched) cache.set(n, netEdges(n));
    const w2 = wiring();
    const o2 = overlapCost();
    const c1 = wcost + ow * ocost;
    const c2 = w2 + ow * o2;
    if (c2 <= c1 || rand() < Math.exp((c1 - c2) / T)) {
      wcost = w2;
      ocost = o2;
      if (o2 < 1e-9 && w2 < bestCost) {
        bestCost = w2;
        best = JSON.parse(JSON.stringify(place));
      }
    } else {
      moved.forEach((m, k) => {
        place[m.name] = olds[k];
        boxes.set(m, savedBoxes[k]);
        updPads(m);
      });
      for (const [n, e] of saved) cache.set(n, e);
    }
  }
  if (best) return best;
  for (const g of [gap, Math.min(gap, 1.0), 0.5]) {
    const l = legalize(parts, place, area, g, keepouts);
    if (l) return l;
  }
  return start;
}

/** Push overlapping parts to the nearest free spot (spiral search on the placement grid). */
function legalize(parts, place, area, gap, keepouts = []) {
  const fixed = keepouts.slice();
  const out = {};
  const order = parts.slice().sort((a, b) => (a.at || a.edge ? -1 : 0) - (b.at || b.edge ? -1 : 0));
  for (const p of order) {
    const pl = place[p.name];
    const fits = (x, y) => {
      const b = p.pkg.bbox.transformed(pl.rot, x, y);
      if (!b.inside(area) && !p.at) return false;
      const bi = b.inflate(gap / 2);
      return fixed.every((o) => !bi.overlaps(o));
    };
    let spot = null;
    if (p.at || fits(pl.x, pl.y)) spot = [pl.x, pl.y];
    for (let r = 1; !spot && r < 80; r++) {
      for (let dx = -r; dx <= r && !spot; dx++) {
        for (const dy of [-r, r]) {
          if (fits(pl.x + dx * STEP, pl.y + dy * STEP)) {
            spot = [pl.x + dx * STEP, pl.y + dy * STEP];
            break;
          }
          if (fits(pl.x + dy * STEP, pl.y + dx * STEP)) {
            spot = [pl.x + dy * STEP, pl.y + dx * STEP];
            break;
          }
        }
      }
    }
    if (!spot) return null;
    out[p.name] = { ...pl, x: round(spot[0]), y: round(spot[1]) };
    fixed.push(p.pkg.bbox.transformed(pl.rot, spot[0], spot[1]).inflate(gap / 2));
  }
  return out;
}
