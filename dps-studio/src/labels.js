// Part labels (name and value) placed so they do not collide: the board gets "smashed" NAME/VALUE
// attributes (like after SMASH in Fusion) at positions found here, instead of the library default
// positions, which overlap as soon as parts sit close together (Osazovák).
//
// Greedy: biggest parts first; for each label a set of candidate spots around (and, for big parts,
// inside) the part body, horizontal or along the part; the spot with the least overlap with other
// labels, part bodies, pads and the board edge wins, ties go to the spot nearest the part.

import { BBox } from "./geometry.js";
import { textWidth } from "./font.js";
import { kids, textOf } from "./xml.js";
import { padWorld } from "./placer.js";

const DEFAULT_SIZE = 1.27;

/** Size of the package's own >NAME / >VALUE text (mm), so labels look like the library's. */
function libSize(pkg, which) {
  for (const t of kids(pkg.node, "text")) {
    if (textOf(t).trim().toUpperCase() === `>${which}`) {
      const s = parseFloat(t.attrs.size);
      if (s > 0.3 && s < 4) return s;
    }
  }
  return DEFAULT_SIZE;
}

/** Text box size: the font metric used for previews, but never narrower than Fusion's vector font. */
function textSize(s, size) {
  return { w: Math.max(textWidth(s, size), s.length * size * 0.82), h: size };
}

/**
 * avoid: extra boxes to keep off (the author text).
 * @returns Map(partName -> { NAME?: {x, y, size, rot, layer, align}, VALUE?: {...} })
 */
export function placeLabels(design, placements, routing = null, avoid = []) {
  const parts = design.resolved.parts.filter((p) => p.pkg && placements[p.name]);
  const { w: W, h: H } = design.board;
  const bodies = new Map(parts.map((p) => [p, p.pkg.bbox.transformed(placements[p.name].rot, placements[p.name].x, placements[p.name].y)]));
  const pads = [];
  for (const p of parts) {
    for (const [name, pad] of p.pkg.pads) {
      const [x, y] = padWorld(p, name, placements[p.name]);
      const r = Math.max(pad.w, pad.h) / 2;
      pads.push({ p, b: new BBox().add(x - r, y - r).add(x + r, y + r) });
    }
  }
  const vias = (routing?.vias || []).map((v) => new BBox().add(v.x, v.y).inflate((routing.viaDiameter || 2) / 2));
  const jumpers = (routing?.jumpers || []).map((j) => new BBox().add(j.a[0], j.a[1]).add(j.b[0], j.b[1]).inflate(0.4));
  const placed = avoid.slice(); // boxes of labels already placed (+ e.g. the author text)
  const ovl = (a, b) => Math.max(0, Math.min(a.x2, b.x2) - Math.max(a.x1, b.x1)) * Math.max(0, Math.min(a.y2, b.y2) - Math.max(a.y1, b.y1));
  const out = new Map();
  const order = parts.slice().sort((a, b) => bodies.get(b).w * bodies.get(b).h - bodies.get(a).w * bodies.get(a).h);
  for (const p of order) {
    const body = bodies.get(p);
    const vertical = body.h > body.w * 1.3;
    const labels = [["NAME", p.name], ["VALUE", p.value || ""]].filter(([, s]) => s);
    const res = {};
    for (const [which, s] of labels) {
      const size = libSize(p.pkg, which);
      const { w, h } = textSize(s, size);
      const gap = 0.35;
      const cands = [];
      // horizontal text: above, below, left, right of the body (several shifts along the side)
      for (const f of [0.5, 0.2, 0.8, 0]) {
        const cx = body.x1 + (body.x2 - body.x1) * f;
        cands.push({ x: cx, y: body.y2 + gap + h / 2, rot: "R0", w, h });
        cands.push({ x: cx, y: body.y1 - gap - h / 2, rot: "R0", w, h });
        const cy = body.y1 + (body.y2 - body.y1) * f;
        cands.push({ x: body.x2 + gap + w / 2, y: cy, rot: "R0", w, h });
        cands.push({ x: body.x1 - gap - w / 2, y: cy, rot: "R0", w, h });
        // along a vertical part: text turned by 90° beside it
        if (vertical) {
          cands.push({ x: body.x2 + gap + h / 2, y: cy, rot: "R90", w: h, h: w });
          cands.push({ x: body.x1 - gap - h / 2, y: cy, rot: "R90", w: h, h: w });
        }
      }
      // inside a big body (ICs, terminal blocks): the middle
      if (body.w > w + 1 && body.h > h * 2.5) cands.push({ x: (body.x1 + body.x2) / 2, y: (body.y1 + body.y2) / 2 + (which === "NAME" ? h * 0.7 : -h * 0.7), rot: "R0", w, h, inside: true });
      if (vertical && body.h > w + 1 && body.w > h * 2.5) cands.push({ x: (body.x1 + body.x2) / 2 + (which === "NAME" ? -h * 0.7 : h * 0.7), y: (body.y1 + body.y2) / 2, rot: "R90", w: h, h: w, inside: true });
      let best = null;
      const pcx = (body.x1 + body.x2) / 2;
      const pcy = (body.y1 + body.y2) / 2;
      cands.forEach((c, k) => {
        const b = new BBox().add(c.x - c.w / 2, c.y - c.h / 2).add(c.x + c.w / 2, c.y + c.h / 2);
        let cost = 0;
        for (const o of placed) cost += ovl(b, o) * 60;
        for (const [q, ob] of bodies) if (q !== p || !c.inside) cost += ovl(b, ob) * (q === p ? 30 : 12);
        for (const pd of pads) cost += ovl(b, pd.b) * 25;
        for (const v of vias) cost += ovl(b, v) * 15;
        for (const j of jumpers) cost += ovl(b, j) * 4;
        const outside = Math.max(0, 0.3 - b.x1) + Math.max(0, b.x2 - (W - 0.3)) + Math.max(0, 0.3 - b.y1) + Math.max(0, b.y2 - (H - 0.3));
        cost += outside * 40;
        cost += Math.hypot(c.x - pcx, c.y - pcy) * 0.15 + k * 0.01;
        // a label must read as belonging to its own part, not to the neighbour
        const own = boxDist(b, body);
        let other = Infinity;
        for (const [q, ob] of bodies) if (q !== p) other = Math.min(other, boxDist(b, ob));
        if (other < own + 0.8) cost += (own + 0.8 - other) * 3;
        // NAME and VALUE of one part next to each other read best
        if (which === "VALUE" && res.NAME) cost += Math.hypot(c.x - res.NAME.x, c.y - res.NAME.y) * 0.1;
        if (!best || cost < best.cost) best = { cost, c, b };
      });
      placed.push(best.b);
      res[which] = { x: round(best.c.x), y: round(best.c.y), size, rot: best.c.rot, layer: which === "NAME" ? 25 : 27, align: "center" };
    }
    out.set(p.name, res);
  }
  return out;
}

function boxDist(a, b) {
  const dx = Math.max(0, a.x1 - b.x2, b.x1 - a.x2);
  const dy = Math.max(0, a.y1 - b.y2, b.y1 - a.y2);
  return Math.hypot(dx, dy);
}

function round(v) {
  return Math.round(v * 1000) / 1000;
}
