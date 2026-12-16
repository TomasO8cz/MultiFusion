import { padWorld } from "./placer.js";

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
