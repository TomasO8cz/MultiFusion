// SVG previews of the generated board (placement + airwires) and schematic.

import { kids } from "./xml.js";
import { BBox, arcPoints, parseRot, xform } from "./geometry.js";
import { padWorld } from "./placer.js";
import { boardScene, schematicScene, layoutText, sceneBounds } from "./render.js";
import { EM_PER_SIZE } from "./font.js";

const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const n = (v) => (Math.round(v * 1000) / 1000).toString();

function num(v, d = 0) {
  const x = parseFloat(v);
  return Number.isFinite(x) ? x : d;
}

/** Draw the graphic primitives of a package/symbol node, transformed. Returns SVG elements. */
function drawPrimitives(node, T, layerStyle) {
  let s = "";
  for (const c of kids(node)) {
    const a = c.attrs;
    const st = layerStyle(num(a.layer, -1), c.name);
    if (!st) continue;
    if (c.name === "wire") {
      const pts = arcPoints(num(a.x1), num(a.y1), num(a.x2), num(a.y2), a.curve, 8).map(([x, y]) => T(x, y));
      s += `<polyline points="${pts.map(([x, y]) => `${n(x)},${n(y)}`).join(" ")}" fill="none" stroke="${st}" stroke-width="${n(Math.max(num(a.width), 0.12))}" stroke-linecap="round"/>`;
    } else if (c.name === "circle") {
      const [x, y] = T(num(a.x), num(a.y));
      const w = num(a.width);
      s += w === 0
        ? `<circle cx="${n(x)}" cy="${n(y)}" r="${n(num(a.radius))}" fill="${st}"/>`
        : `<circle cx="${n(x)}" cy="${n(y)}" r="${n(num(a.radius))}" fill="none" stroke="${st}" stroke-width="${n(w)}"/>`;
    } else if (c.name === "rectangle") {
      const cx = (num(a.x1) + num(a.x2)) / 2;
      const cy = (num(a.y1) + num(a.y2)) / 2;
      const pts = [[a.x1, a.y1], [a.x2, a.y1], [a.x2, a.y2], [a.x1, a.y2]].map(([x, y]) => {
        const [rx, ry] = xform(num(x) - cx, num(y) - cy, a.rot || "R0", cx, cy);
        return T(rx, ry);
      });
      s += `<polygon points="${pts.map(([x, y]) => `${n(x)},${n(y)}`).join(" ")}" fill="${st}"/>`;
    } else if (c.name === "polygon") {
      const pts = kids(c, "vertex").map((v) => T(num(v.attrs.x), num(v.attrs.y)));
      s += `<polygon points="${pts.map(([x, y]) => `${n(x)},${n(y)}`).join(" ")}" fill="${st}" fill-opacity="0.8"/>`;
    }
  }
  return s;
}

// ----------------------------------------------------------------------------- board
export function boardSvg(result, opts = {}) {
  const { design, placements, airwires } = result;
  const { w, h } = design.board;
  const parts = design.resolved.parts.filter((p) => p.pkg && placements[p.name]);
  const box = new BBox().add(0, 0).add(w, h);
  for (const p of parts) {
    const pl = placements[p.name];
    box.addBox(p.pkg.bbox.transformed(pl.rot, pl.x, pl.y));
  }
  const m = 3;
  const vb = [box.x1 - m, -(box.y2 + m), box.w + 2 * m, box.h + 2 * m];
  const Y = (y) => -y;
  let s = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vb.map(n).join(" ")}" class="board-svg" font-family="sans-serif">`;
  s += `<rect x="${n(vb[0])}" y="${n(vb[1])}" width="${n(vb[2])}" height="${n(vb[3])}" fill="#f4f1ea"/>`;
  s += `<rect x="0" y="${n(-h)}" width="${n(w)}" height="${n(h)}" fill="#e8f0e0" stroke="#333" stroke-width="0.3"/>`;
  // grid every 10 mm
  for (let x = 10; x < w; x += 10) s += `<line x1="${x}" y1="0" x2="${x}" y2="${n(-h)}" stroke="#cdd9c3" stroke-width="0.1"/>`;
  for (let y = 10; y < h; y += 10) s += `<line x1="0" y1="${-y}" x2="${n(w)}" y2="${-y}" stroke="#cdd9c3" stroke-width="0.1"/>`;
  for (const p of parts) {
    const pl = placements[p.name];
    const r = parseRot(pl.rot);
    const T = (x, y) => {
      const [tx, ty] = xform(x, y, r, pl.x, pl.y);
      return [tx, Y(ty)];
    };
    const silk = r.mirror ? "#7a6aa8" : "#444";
    s += `<g data-part="${esc(p.name)}">`;
    s += drawPrimitives(p.pkg.node, T, (layer) => (layer === 21 || layer === 22 ? silk : layer === 51 || layer === 52 ? "#9a9a9a" : null));
    for (const [name, pad] of p.pkg.pads) {
      const [x, y] = padWorld(p, name, pl);
      const swap = r.angle === 90 || r.angle === 270;
      const pw = swap ? pad.h : pad.w;
      const ph = swap ? pad.w : pad.h;
      const col = pad.kind === "smd" ? (r.mirror ? "#3b6fd1" : "#c8553d") : "#b87333";
      if (pad.kind === "pad" && pad.shape === "round" && Math.abs(pw - ph) < 1e-6) {
        s += `<circle cx="${n(x)}" cy="${n(Y(y))}" r="${n(pw / 2)}" fill="${col}"/>`;
      } else {
        const rx = pad.kind === "pad" && pad.shape !== "square" ? Math.min(pw, ph) / 2 : 0;
        s += `<rect x="${n(x - pw / 2)}" y="${n(Y(y) - ph / 2)}" width="${n(pw)}" height="${n(ph)}" rx="${n(rx)}" fill="${col}"/>`;
      }
      if (pad.drill) s += `<circle cx="${n(x)}" cy="${n(Y(y))}" r="${n(pad.drill / 2)}" fill="#fff"/>`;
    }
    const bb = p.pkg.bbox.transformed(pl.rot, pl.x, pl.y);
    const fs = Math.max(0.9, Math.min(1.6, Math.min(bb.w, bb.h) * 0.45));
    s += `<text x="${n(bb.cx)}" y="${n(Y(bb.cy) + fs * 0.35)}" font-size="${n(fs)}" text-anchor="middle" fill="#123" font-weight="bold" paint-order="stroke" stroke="#ffffffcc" stroke-width="0.25">${esc(p.name)}</text>`;
    s += `</g>`;
  }
  if (opts.airwires !== false) {
    for (const a of airwires) {
      s += `<line x1="${n(a.a[0])}" y1="${n(Y(a.a[1]))}" x2="${n(a.b[0])}" y2="${n(Y(a.b[1]))}" stroke="#d4a017" stroke-width="0.15" data-net="${esc(a.net)}"/>`;
    }
  }
  s += `<text x="0" y="${n(-h - 1)}" font-size="2" fill="#333">${esc(`${w} × ${h} mm`)}</text>`;
  return s + "</svg>";
}

// ----------------------------------------------------------------------------- schematic
export function schematicSvg(result) {
  const { layout } = result;
  const box = new BBox();
  for (const i of layout.instances) box.addBox(i.box);
  if (box.empty) box.add(0, 0, 10);
  const m = 5;
  const vb = [box.x1 - m, -(box.y2 + m), box.w + 2 * m, box.h + 2 * m];
  let s = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vb.map(n).join(" ")}" class="sch-svg" font-family="sans-serif">`;
  s += `<rect x="${n(vb[0])}" y="${n(vb[1])}" width="${n(vb[2])}" height="${n(vb[3])}" fill="#fffdf7"/>`;
  for (const inst of layout.instances) {
    const T = (x, y) => {
      const [tx, ty] = xform(x, y, inst.rot, inst.x, inst.y);
      return [tx, -ty];
    };
    s += `<g data-part="${esc(inst.part.name)}">`;
    s += drawPrimitives(inst.symbol.node, T, (layer) => (layer === 94 ? "#8b1a1a" : layer === 93 || layer === 95 || layer === 96 ? null : "#8b1a1a"));
    for (const pin of inst.symbol.pins.values()) {
      const [x1, y1] = T(pin.x, pin.y);
      const [ex, ey] = xform(pin.length, 0, pin.rot, pin.x, pin.y);
      const [x2, y2] = T(ex, ey);
      s += `<line x1="${n(x1)}" y1="${n(y1)}" x2="${n(x2)}" y2="${n(y2)}" stroke="#8b1a1a" stroke-width="0.15"/>`;
    }
    // >NAME / >VALUE texts from the symbol
    for (const t of kids(inst.symbol.node, "text")) {
      const raw = t.children.map((c) => c.text || "").join("");
      let str = raw;
      if (/^>NAME$/i.test(raw)) str = inst.part.ds.gates.length > 1 ? inst.part.name + inst.gate : inst.part.name;
      else if (/^>VALUE$/i.test(raw)) str = inst.part.value;
      else if (raw.startsWith(">")) continue;
      const [x, y] = T(num(t.attrs.x), num(t.attrs.y));
      const size = num(t.attrs.size, 1.778);
      const rot = parseRot(t.attrs.rot).angle;
      const tr = rot === 90 || rot === 270 ? ` transform="rotate(-90 ${n(x)} ${n(y)})"` : "";
      s += `<text x="${n(x)}" y="${n(y)}" font-size="${n(size)}" fill="#333"${tr}>${esc(str)}</text>`;
    }
    s += `</g>`;
  }
  for (const st of layout.stubs) {
    s += `<line x1="${n(st.x1)}" y1="${n(-st.y1)}" x2="${n(st.x2)}" y2="${n(-st.y2)}" stroke="#1a7f37" stroke-width="0.25"/>`;
    const rot = st.label.rot === "R90" ? ` transform="rotate(-90 ${n(st.label.x)} ${n(-st.label.y)})"` : "";
    s += `<text x="${n(st.label.x)}" y="${n(-st.label.y)}" font-size="1.778" fill="#1a5fb4"${rot}>${esc(st.net)}</text>`;
  }
  return s + "</svg>";
}

// ----------------------------------------------------------------------------- routed board
const BOARD_COLORS = {
  16: "#2f6fdb", 1: "#d8452f", 17: "#1f9d55", 18: "#1f9d55", 20: "#444", 21: "#222", 51: "#8a8a8a",
  25: "#555", 27: "#777", 23: "#999",
};

/**
 * The board as it is in the generated .brd (tracks, jumpers, pads, outline, dimensions, author
 * text), plus (optionally, solid) lines for the connections the router could not make.
 * unrouted: [{a:[x,y], b:[x,y]}]
 */
export function routedBoardSvg(brdText, unrouted = [], opts = {}) {
  const col = opts.colors || {};
  const COLORS = { ...BOARD_COLORS };
  if (col.bottom) COLORS[16] = col.bottom;
  if (col.top) COLORS[1] = col.top;
  if (col.pads) COLORS[17] = COLORS[18] = col.pads;
  if (col.silk) COLORS[21] = col.silk;
  if (col.dims) COLORS[20] = col.dims;
  const bg = col.board || "#fbfaf7";
  const scene = boardScene(brdText).filter((it) => BOARD_COLORS[it.layer] || it.t === "hole");
  const [x1, y1, x2, y2] = sceneBounds(scene);
  const m = 2;
  const vb = [x1 - m, -(y2 + m), x2 - x1 + 2 * m, y2 - y1 + 2 * m];
  const P = (pts) => pts.map(([x, y]) => `${n(x)},${n(-y)}`).join(" ");
  const order = (it) => ({ 21: 1, 51: 1, 20: 2, 16: 3, 17: 4, 18: 4, 1: 5, 25: 6, 27: 6, 23: 7 })[it.layer] || 3;
  let s = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vb.map(n).join(" ")}" class="board-svg" font-family="Helvetica, Arial, sans-serif">`;
  s += `<rect x="${n(vb[0])}" y="${n(vb[1])}" width="${n(vb[2])}" height="${n(vb[3])}" fill="${bg}"/>`;
  for (const it of scene.slice().sort((a, b) => order(a) - order(b))) {
    const c = COLORS[it.layer] || "#000";
    if (it.t === "line") {
      const w = it.layer === 1 ? 0.6 : Math.max(it.w, 0.1);
      s += `<polyline points="${P(it.pts)}" fill="none" stroke="${c}" stroke-width="${n(w)}" stroke-linecap="round" stroke-linejoin="round"${it.layer === 1 ? ' opacity="0.85"' : ""}/>`;
    } else if (it.t === "poly") s += `<polygon points="${P(it.pts)}" fill="${c}"/>`;
    else if (it.t === "circle" && it.layer !== 45) {
      s += it.w > 0 ? `<circle cx="${n(it.x)}" cy="${n(-it.y)}" r="${n(it.r)}" fill="none" stroke="${c}" stroke-width="${n(it.w)}"/>` : `<circle cx="${n(it.x)}" cy="${n(-it.y)}" r="${n(it.r)}" fill="${c}"/>`;
    } else if (it.t === "pad") {
      s += it.pts ? `<polygon points="${P(it.pts)}" fill="${c}"/>` : `<circle cx="${n(it.x)}" cy="${n(-it.y)}" r="${n(it.r)}" fill="${c}"/>`;
      if (it.hole > 0) s += `<circle cx="${n(it.x)}" cy="${n(-it.y)}" r="${n(it.hole)}" fill="${bg}"/>`;
    } else if (it.t === "hole") s += `<circle cx="${n(it.x)}" cy="${n(-it.y)}" r="${n(it.r)}" fill="${bg}" stroke="#444" stroke-width="0.1"/>`;
    else if (it.t === "text") {
      const L = layoutText(it);
      const fs = it.size * EM_PER_SIZE;
      // SVG y points down: matrix maps text space (x right, y down) to board space
      s += `<text transform="matrix(${n(L.gx)} ${n(-L.gy)} ${n(-L.vx)} ${n(L.vy)} ${n(L.x)} ${n(-L.y)})" font-size="${n(fs)}" fill="${c}">${esc(it.s)}</text>`;
    }
  }
  // unrouted connections: only when asked for in the settings, and never as dashed lines
  if (opts.showUnrouted) {
    for (const a of unrouted) {
      s += `<line x1="${n(a.a[0])}" y1="${n(-a.a[1])}" x2="${n(a.b[0])}" y2="${n(-a.b[1])}" stroke="#e0a100" stroke-width="0.2"/>`;
    }
  }
  return s + "</svg>";
}

/** The schematic as it is in the .sch file (generated or the user's own drawing). */
export function schematicFileSvg(schText) {
  const colors = { 91: "#1a7f37", 94: "#8b1a1a", 95: "#333", 96: "#333", 97: "#555", 98: "#555" };
  const scene = schematicScene(schText).filter((it) => colors[it.layer]);
  const [x1, y1, x2, y2] = sceneBounds(scene);
  const m = 4;
  const vb = [x1 - m, -(y2 + m), x2 - x1 + 2 * m, y2 - y1 + 2 * m];
  const P = (pts) => pts.map(([x, y]) => `${n(x)},${n(-y)}`).join(" ");
  let s = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vb.map(n).join(" ")}" class="sch-svg" font-family="Helvetica, Arial, sans-serif">`;
  s += `<rect x="${n(vb[0])}" y="${n(vb[1])}" width="${n(vb[2])}" height="${n(vb[3])}" fill="#fffdf7"/>`;
  for (const it of scene) {
    const c = colors[it.layer];
    if (it.t === "line") s += `<polyline points="${P(it.pts)}" fill="none" stroke="${c}" stroke-width="${n(Math.max(it.w, 0.15))}" stroke-linecap="round"/>`;
    else if (it.t === "poly") s += `<polygon points="${P(it.pts)}" fill="${c}"/>`;
    else if (it.t === "circle") s += it.w > 0 ? `<circle cx="${n(it.x)}" cy="${n(-it.y)}" r="${n(it.r)}" fill="none" stroke="${c}" stroke-width="${n(it.w)}"/>` : `<circle cx="${n(it.x)}" cy="${n(-it.y)}" r="${n(it.r)}" fill="${c}"/>`;
    else if (it.t === "text") {
      const L = layoutText(it);
      let { x, y, gx, gy, vx, vy } = L;
      if (gx * vy - gy * vx < 0) {
        x += gx * L.w;
        y += gy * L.w;
        gx = -gx;
        gy = -gy;
      }
      s += `<text transform="matrix(${n(gx)} ${n(-gy)} ${n(-vx)} ${n(vy)} ${n(x)} ${n(-y)})" font-size="${n(it.size * EM_PER_SIZE)}" fill="${c}">${esc(it.s)}</text>`;
    }
  }
  return s + "</svg>";
}
