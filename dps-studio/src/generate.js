// Whole pipeline: text description + libraries -> .sch, .brd (placed + routed), BOM, previews.
//
// generateSteps() is a generator that yields progress messages between the slow phases, so the
// browser can repaint; generate() runs it to the end synchronously (tests, Node).

import { parseDesign, resolveDesign } from "./design.js";
import { autoPlace, annealPlacement, airwires, padWorld } from "./placer.js";
import { layoutSchematic, writeSchematic } from "./schematic.js";
import { writeBoard } from "./board.js";
import { buildBom, bomCsv } from "./bom.js";
import { checkConsistency } from "./verify.js";
import { evaluatePlacement, improvePlacement } from "./optimize.js";
import { placeAuthor, boardDimensions } from "./boardextras.js";
import { placeLabels } from "./labels.js";
import { BBox } from "./geometry.js";

export function fileBaseName(title) {
  const s = String(title || "navrh")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^A-Za-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .toLowerCase();
  return s.slice(0, 40) || "navrh";
}

const better = (a, b) => {
  if (!b) return true;
  for (let i = 0; i < a.length; i++) {
    if (a[i] < b[i] - 1e-9) return true;
    if (a[i] > b[i] + 1e-9) return false;
  }
  return false;
};

/**
 * opts: { route = true, candidates = 4 (annealed placements tried besides the greedy one), seed = 1,
 *         attempts: how many routed placements the local search may try (e.g. 10 … 10000; 0 = by time),
 *         timeMs = 20000 without attempts, 10 min cap with them (stops early when all is routed
 *         without jumpers), shouldStop: () => bool (the user had enough: keep the best so far),
 *         bottomOnly: no Top wire jumpers at all (what does not fit on Bottom stays an airwire),
 *         holes: [{x, y, d}] mounting holes (mm: centre, drill) kept free of parts and copper,
 *         schematics: Map(file -> .sch text) for designs taken from the user's own schematic }
 * @returns {{ design, ok, errors, warnings, sch?, brd?, bom?, bomCsv?, layout?, placements?, airwires?, routing?, author?, dims?, name }}
 */
export function* generateSteps(text, libraries, opts = {}) {
  const { route = true, candidates = 4, seed = 1 } = opts;
  const attempts = opts.attempts > 0 ? Math.round(opts.attempts) : 0;
  // with a number of attempts the time is only a safety cap (10 min); otherwise 20 s by default
  const timeMs = opts.timeMs ?? (attempts ? 600000 : 20000);
  const design = resolveDesign(parseDesign(text), libraries);
  // routing options shared by every routing pass (optimize.js reads them from the design)
  const holes = [...(opts.holes || []), ...(design.holes || [])].filter((h) => Number.isFinite(h.x) && Number.isFinite(h.y) && h.d > 0);
  design.routeOpts = { jumpers: !opts.bottomOnly, holes };
  design.keepouts = holes.map((h) => new BBox().add(h.x, h.y).inflate(h.d / 2 + (design.rules.gapMm ?? 1.5)));
  const name = fileBaseName(design.title);
  const res = { design, name, errors: design.errors, warnings: design.warnings, ok: false };
  const own = design.schematic ? opts.schematics?.get(design.schematic) : null;
  if (design.schematic && !own) {
    design.errors.push({ line: 0, msg: `schéma „${design.schematic}“ není nahrané – přetáhni ho znovu do pole Knihovny` });
  }
  if (design.errors.length || !design.resolved.parts.length) {
    if (!design.errors.length) design.errors.push({ line: 0, msg: "popis neobsahuje žádnou součástku (part …)" });
    return res;
  }
  yield "Rozmisťuji součástky…";
  const { placements: greedy, warnings } = autoPlace(design.resolved, design.board, design.rules, { keepouts: design.keepouts });
  for (const w of warnings) design.warnings.push({ line: 0, msg: w });
  const allFixed = design.resolved.parts.every((p) => !p.pkg || p.at);
  const cands = [greedy];
  const key = (pl) => JSON.stringify(Object.keys(pl).sort().map((k) => [k, pl[k].x, pl[k].y, pl[k].rot]));
  const seen = new Set([key(greedy)]);
  if (!allFixed) {
    for (let i = 0; i < candidates; i++) {
      yield `Hledám lepší rozmístění (${i + 1}/${candidates})…`;
      const pl = annealPlacement(design.resolved, design.board, design.rules, greedy, { seed: seed + i, iterations: 20000, crossWeight: [25, 60][i % 2], keepouts: design.keepouts });
      const k = key(pl);
      if (!seen.has(k)) {
        seen.add(k);
        cands.push(pl);
      }
    }
  }
  let best = null;
  if (route) {
    // every candidate is routed; then a local search moves parts around the connections that
    // failed or needed a jumper, routing each change (see optimize.js)
    const deadline = Date.now() + timeMs;
    const evals = [];
    for (const [i, pl] of cands.entries()) {
      yield `Zkouším rozmístění ${i + 1}/${cands.length}…`;
      evals.push(evaluatePlacement(design, pl, { seed: seed + i, quick: true }));
    }
    evals.sort((a, b) => a.cost - b.cost);
    const perfect = (r) => r.routing.unrouted === 0 && r.routing.jumpers.length === 0;
    // the routed result that counts: Bottom only = routed again without any jumper
    const final = (r, k) => {
      const fin = evaluatePlacement(design, r.pl, { tries: 4, iterations: 24, timeMs: 2500, seed: seed + 7 + k });
      return fin.cost < r.cost || !design.routeOpts.jumpers ? fin : r;
    };
    // a few independent searches from different starting placements (the search gets stuck in
    // local optima; several shorter runs beat one long one), each with its share of the budget
    const rounds = allFixed ? 0 : Math.max(1, Math.min(4, attempts ? Math.floor(attempts / 40) : 3));
    let done = 0;
    for (let k = 0; k < rounds && !(best && perfect(best)); k++) {
      if (Date.now() >= deadline || opts.shouldStop?.()) break;
      const start = k < evals.length ? evals[k] : best;
      const share = attempts ? Math.ceil((attempts - done) / (rounds - k)) : 0;
      const it = improvePlacement(design, start.pl, { start, seed: seed + 101 * k, timeMs: Math.max(0, (deadline - Date.now()) / (rounds - k)), attempts: share, iterations: 6, shouldStop: opts.shouldStop });
      let got = start;
      for (;;) {
        const st = it.next();
        if (st.done) {
          got = st.value;
          break;
        }
        const r = st.value.best.routing;
        yield `Ladím rozmístění (běh ${k + 1}/${rounds}, pokus ${done + st.value.step}${attempts ? `/${attempts}` : ""}): ${r.unrouted ? `nepropojeno ${r.unrouted}, ` : "vše propojeno, "}propojek ${r.jumpers.length}`;
      }
      done += share;
      yield "Dolaďuji spoje…";
      const fin = final(got, k);
      if (!best || fin.cost < best.cost) best = fin;
    }
    if (!best) best = final(evals[0], 0);
  } else {
    best = { pl: greedy, author: placeAuthor(design, greedy), routing: null };
  }
  yield "Zapisuji soubory…";
  const placements = best.pl;
  const routing = best.routing;
  const author = best.author;
  const dims = boardDimensions(design, placements);
  if (author && !author.free) design.warnings.push({ line: 0, msg: `pro podpis „${author.text}“ není na desce volné místo, dal jsem ho do levého dolního rohu – posuň ho ve Fusionu` });
  if (routing) {
    if (routing.unrouted) {
      design.warnings.push({ line: 0, msg: `nepropojeno ${routing.unrouted} spojů (signály ${routing.failed.join(", ")}) – zůstaly jako vzdušné čáry (airwires), dotáhni je ve Fusionu ručně nebo uprav rozmístění` });
    }
    if (routing.jumpers.length) design.warnings.push({ line: 0, msg: `použito ${routing.jumpers.length} drátových propojek (vrstva Top, rovné, ${routing.jumpers.map((j) => (Math.abs(j.b[0] - j.a[0]) + Math.abs(j.b[1] - j.a[1])).toFixed(1)).join(" / ")} mm)` });
    for (const e of routing.drc.slice(0, 5)) design.warnings.push({ line: 0, msg: `kontrola izolačních mezer: ${e}` });
  }
  const layout = own ? null : layoutSchematic(design.resolved);
  res.layout = layout;
  res.ownSchematic = !!own;
  res.placements = placements;
  res.routing = routing;
  res.author = author;
  res.dims = dims;
  res.airwires = airwires(design.resolved, placements);
  res.missing = missingAirwires(design, placements, routing);
  res.sch = own || writeSchematic(design, layout);
  const texts = author ? [{ text: author.text, x: author.x, y: author.y, size: author.size, layer: 20 }] : [];
  const ab = author ? [author.obstacle].map((o) => new BBox().add(o.cx - o.hx, o.cy - o.hy).add(o.cx + o.hx, o.cy + o.hy)) : [];
  res.labels = placeLabels(design, placements, routing, ab);
  res.brd = writeBoard(design, placements, { texts, dims, routing, labels: res.labels, holes });
  for (const p of checkConsistency(res.sch, res.brd)) {
    design.errors.push({ line: 0, msg: `vnitřní kontrola schéma ↔ deska: ${p}` });
  }
  res.bom = buildBom(design.resolved);
  res.bomCsv = bomCsv(res.bom);
  res.ok = design.errors.length === 0;
  return res;
}

/**
 * Connections the router left open: for every net, the pads/track pieces that are not connected
 * by tracks or jumpers, joined by the shortest airwires. [{net, a:[x,y], b:[x,y]}]
 */
export function missingAirwires(design, placements, routing) {
  if (!routing || !routing.failed.length) return [];
  const out = [];
  for (const net of design.resolved.nets.filter((x) => routing.failed.includes(x.name))) {
    const pads = [];
    for (const c of net.conns) {
      if (!c.part.pkg || !placements[c.part.name]) continue;
      const con = c.part.device.connects.find((x) => x.gate === c.gate && x.pin === c.pin);
      for (const pad of con ? con.pads : []) pads.push(padWorld(c.part, pad, placements[c.part.name]));
    }
    const segs = [...routing.wires, ...routing.jumpers].filter((w) => w.net === net.name);
    // union-find over pads (0..P-1) and segments (P..)
    const parent = [...Array(pads.length + segs.length).keys()];
    const find = (i) => (parent[i] === i ? i : (parent[i] = find(parent[i])));
    const join = (a, b) => {
      parent[find(a)] = find(b);
    };
    const onSeg = ([px, py], w) => {
      const [ax, ay] = w.a;
      const [bx, by] = w.b;
      const dx = bx - ax;
      const dy = by - ay;
      const L = dx * dx + dy * dy;
      const t = L ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / L)) : 0;
      return Math.hypot(px - ax - t * dx, py - ay - t * dy) < 0.02;
    };
    segs.forEach((w, i) => {
      pads.forEach((p, k) => {
        if (onSeg(p, w)) join(k, pads.length + i);
      });
      segs.forEach((v, j) => {
        if (j !== i && (onSeg(w.a, v) || onSeg(w.b, v))) join(pads.length + i, pads.length + j);
      });
    });
    // Kruskal over pad pairs of different components
    const edges = [];
    for (let i = 0; i < pads.length; i++) {
      for (let j = i + 1; j < pads.length; j++) edges.push([Math.hypot(pads[i][0] - pads[j][0], pads[i][1] - pads[j][1]), i, j]);
    }
    edges.sort((a, b) => a[0] - b[0]);
    for (const [, i, j] of edges) {
      if (find(i) === find(j)) continue;
      join(i, j);
      out.push({ net: net.name, a: pads[i], b: pads[j] });
    }
  }
  return out;
}

export function generate(text, libraries, opts = {}) {
  const it = generateSteps(text, libraries, opts);
  for (;;) {
    const s = it.next();
    if (s.done) return s.value;
  }
}
