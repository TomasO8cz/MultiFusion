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
import { routeDesign } from "./router.js";
import { placeAuthor, boardDimensions } from "./boardextras.js";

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
 * opts: { route = true, candidates = 3 (annealed placements tried besides the greedy one), seed = 1,
 *         schematics: Map(file -> .sch text) for designs taken from the user's own schematic }
 * @returns {{ design, ok, errors, warnings, sch?, brd?, bom?, bomCsv?, layout?, placements?, airwires?, routing?, author?, dims?, name }}
 */
export function* generateSteps(text, libraries, opts = {}) {
  const { route = true, candidates = 3, seed = 1 } = opts;
  const design = resolveDesign(parseDesign(text), libraries);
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
  const { placements: greedy, warnings } = autoPlace(design.resolved, design.board, design.rules);
  for (const w of warnings) design.warnings.push({ line: 0, msg: w });
  const allFixed = design.resolved.parts.every((p) => !p.pkg || p.at);
  const cands = [greedy];
  const key = (pl) => JSON.stringify(Object.keys(pl).sort().map((k) => [k, pl[k].x, pl[k].y, pl[k].rot]));
  const seen = new Set([key(greedy)]);
  if (!allFixed) {
    for (let i = 0; i < candidates; i++) {
      yield `Hledám lepší rozmístění (${i + 1}/${candidates})…`;
      const pl = annealPlacement(design.resolved, design.board, design.rules, greedy, { seed: seed + i, iterations: 20000 });
      const k = key(pl);
      if (!seen.has(k)) {
        seen.add(k);
        cands.push(pl);
      }
    }
  }
  let best = null;
  if (route) {
    for (const [i, pl] of cands.entries()) {
      yield `Propojuji spoje (varianta ${i + 1}/${cands.length})…`;
      const author = placeAuthor(design, pl);
      const r = routeDesign(design, pl, design.rules, { tries: 2, iterations: 12, timeMs: 1500, obstacles: obstaclesFor(design, author) });
      const score = [r.unrouted, r.drc.length, r.jumpers.length, r.length];
      if (better(score, best?.score)) best = { pl, author, routing: r, score };
    }
    if (best.routing.unrouted || best.routing.jumpers.length) {
      yield "Dolaďuji spoje nejlepší varianty…";
      const r = routeDesign(design, best.pl, design.rules, { tries: 6, iterations: 30, timeMs: 3000, seed: seed + 7, obstacles: obstaclesFor(design, best.author) });
      const score = [r.unrouted, r.drc.length, r.jumpers.length, r.length];
      if (better(score, best.score)) best = { ...best, routing: r, score };
    }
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
    if (routing.jumpers.length) design.warnings.push({ line: 0, msg: `použito ${routing.jumpers.length} drátových propojek (vrstva Top, rovné)` });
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
  res.brd = writeBoard(design, placements, { texts, dims, routing });
  for (const p of checkConsistency(res.sch, res.brd)) {
    design.errors.push({ line: 0, msg: `vnitřní kontrola schéma ↔ deska: ${p}` });
  }
  res.bom = buildBom(design.resolved);
  res.bomCsv = bomCsv(res.bom);
  res.ok = design.errors.length === 0;
  return res;
}

/** Things tracks must keep away from: the author text and every extra hole (settings > otvory). */
function obstaclesFor(design, author) {
  const out = author ? [author.obstacle] : [];
  for (const h of design.holes || []) out.push({ k: "rr", cx: h.x, cy: h.y, hx: 0, hy: 0, r: h.d / 2 + 0.6 });
  return out;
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
