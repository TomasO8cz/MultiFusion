// Things the school wants on the board drawing besides parts and tracks:
//  * the author text, e.g. "Tomáš Řezanina" (layer 20, prints on both the copper and the assembly PDF)
//  * dimensions (layer 20): board size, and positions of parts whose position is given (at=)

import { BBox } from "./geometry.js";
import { textWidth } from "./font.js";

export const AUTHOR_SIZE = 1.016;
const DIM_TEXT = 1.778;

/** Part bodies and pads on the board, as boxes (mm). */
function occupied(design, placements) {
  const boxes = [];
  for (const p of design.resolved.parts) {
    const pl = placements[p.name];
    if (!p.pkg || !pl) continue;
    boxes.push(p.pkg.bbox.transformed(pl.rot, pl.x, pl.y));
  }
  return boxes;
}

/**
 * Find a free spot for the author text. Returns {text, x, y, w, h, box, obstacle} or null when the
 * design has no author. The obstacle keeps tracks away from the text (copper-to-dimension rule).
 */
export function placeAuthor(design, placements, clearance = 1.0, routing = null, keepouts = []) {
  const text = (design.author || "").trim();
  if (!text) return null;
  const { w: W, h: H } = design.board;
  const tw = textWidth(text, AUTHOR_SIZE);
  const th = AUTHOR_SIZE * 1.15;
  const boxes = occupied(design, placements).map((b) => b.inflate(clearance));
  for (const k of keepouts || []) boxes.push(k);
  // after routing: keep off the tracks, vias and jumpers as well
  if (routing) {
    const r = (routing.width || 1) / 2 + 0.6;
    for (const w of [...routing.wires, ...routing.jumpers]) boxes.push(new BBox().add(w.a[0], w.a[1]).add(w.b[0], w.b[1]).inflate(r));
    for (const v of routing.vias) boxes.push(new BBox().add(v.x, v.y).inflate((routing.viaDiameter || 2) / 2 + 0.6));
  }
  const margin = 1.0;
  let best = null;
  for (let y = margin; y + th <= H - margin + 1e-9; y += 0.25) {
    for (let x = margin; x + tw <= W - margin + 1e-9; x += 0.25) {
      const b = new BBox().add(x, y - AUTHOR_SIZE * 0.2).add(x + tw, y + th);
      if (boxes.some((o) => o.overlaps(b))) continue;
      // prefer the bottom of the board, then the left side
      const score = y * 3 + x;
      if (!best || score < best.score) best = { score, x, y, b };
    }
  }
  const pos = best || { x: margin, y: margin, b: new BBox().add(margin, margin).add(margin + tw, margin + th) };
  const b = pos.b;
  return {
    text,
    x: round(pos.x),
    y: round(pos.y),
    size: AUTHOR_SIZE,
    layer: 20,
    free: !!best,
    obstacle: { k: "rr", cx: (b.x1 + b.x2) / 2, cy: (b.y1 + b.y2) / 2, hx: (b.x2 - b.x1) / 2 + 0.3, hy: (b.y2 - b.y1) / 2 + 0.3, r: 0 },
  };
}

/**
 * Dimensions in the style of the school samples: overall width above the board, height on the
 * left, and for parts with a fixed position (at=) a chain of distances along their row plus the
 * distance of the row from the nearer board edge.
 */
export function boardDimensions(design, placements) {
  const { w: W, h: H } = design.board;
  const dims = [];
  const fixed = design.resolved.parts.filter((p) => p.pkg && p.at && placements[p.name]);
  const rows = new Map();
  for (const p of fixed) {
    const pl = placements[p.name];
    const key = Math.round(pl.y * 2) / 2;
    if (!rows.has(key)) rows.set(key, { ys: [], xs: [] });
    rows.get(key).ys.push(pl.y);
    rows.get(key).xs.push(pl.x);
  }
  let topLevel = H + 3;
  let bottomLevel = -3;
  let rightLevel = W + 3;
  const usedTop = [];
  for (const [, row] of [...rows.entries()].sort((a, b) => b[0] - a[0])) {
    const y = round(row.ys.reduce((s, v) => s + v, 0) / row.ys.length);
    const xs = [...new Set(row.xs.map((x) => round(x)))].sort((a, b) => a - b);
    const top = y > H / 2;
    const edgeY = top ? H : 0;
    const level = top ? topLevel : bottomLevel;
    if (top) topLevel += 3;
    else bottomLevel -= 3;
    let prev = 0;
    for (const x of xs) {
      if (x - prev > 0.05) dims.push({ x1: prev, y1: edgeY, x2: x, y2: edgeY, x3: (prev + x) / 2, y3: level, dtype: "horizontal", textsize: DIM_TEXT });
      prev = x;
    }
    // row distance from its board edge, on the right side
    if (Math.abs(y - edgeY) > 0.05) {
      dims.push({ x1: W, y1: edgeY, x2: W, y2: y, x3: rightLevel, y3: (edgeY + y) / 2, dtype: "vertical", textsize: DIM_TEXT });
      rightLevel += 3;
    }
    usedTop.push(top);
  }
  // overall size
  dims.push({ x1: 0, y1: H, x2: W, y2: H, x3: W / 2, y3: topLevel + (usedTop.some((t) => t) ? 0.5 : 0), dtype: "horizontal", textsize: DIM_TEXT });
  dims.push({ x1: 0, y1: 0, x2: 0, y2: H, x3: -4, y3: H / 2, dtype: "vertical", textsize: DIM_TEXT });
  return dims;
}

function round(v) {
  return Math.round(v * 1000) / 1000;
}
