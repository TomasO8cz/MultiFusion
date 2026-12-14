// Schematic (.sch) generator: places every gate on one sheet and connects pins with short net
// stubs + net labels (exact connectivity, no hand-drawn wiring needed). Fusion then shows the
// labels; the user may tidy the drawing, the connections stay correct.

import { el, serializePretty } from "./xml.js";
import { BBox, GRID, fmt, snap, xform } from "./geometry.js";
import { EAGLE_VERSION, layersNode, libraryNames, librariesNode, netClass, package3dUrn, xmlHeader } from "./embed.js";

const STUB = 2 * GRID;
const LABEL_SIZE = 1.778;
const ROW_WIDTH = 260;
const SPACING = 2 * GRID;

export function labelWidth(name, size = LABEL_SIZE) {
  return name.length * size * 0.9 + 0.6;
}

/** Which gates get placed: all, except "request" gates (e.g. power gate) without connections. */
function placedGates(part, connected) {
  return part.ds.gates.filter((g) => g.addlevel !== "request" || connected.has(`${part.name}\u0000${g.name}`));
}

/**
 * Compute instance positions and net stubs.
 * Returns { instances: [{part, gate, symbol, x, y, rot, box}], stubs: [{net, part, gate, pin, x1,y1,x2,y2, label}] }
 */
export function layoutSchematic(resolved) {
  const pinNet = new Map();
  const connectedGates = new Set();
  for (const n of resolved.nets) {
    for (const c of n.conns) {
      pinNet.set(`${c.part.name}\u0000${c.gate}\u0000${c.pin}`, n.name);
      connectedGates.add(`${c.part.name}\u0000${c.gate}`);
    }
  }
  // gate boxes (local coordinates, R0) including stubs and labels
  const items = [];
  for (const part of resolved.parts) {
    for (const g of placedGates(part, connectedGates)) {
      const sym = part.lib.symbols.get(g.symbol);
      const box = new BBox().addBox(sym.bbox);
      const stubs = [];
      for (const pin of sym.pins.values()) {
        const net = pinNet.get(`${part.name}\u0000${g.name}\u0000${pin.name}`);
        if (!net) continue;
        const [ux, uy] = sym.outward(pin.name);
        const x2 = pin.x + ux * STUB;
        const y2 = pin.y + uy * STUB;
        const w = labelWidth(net);
        let label;
        if (ux > 0) label = { x: x2 + 0.5, y: y2 + 0.4, rot: "R0", box: [x2, y2, x2 + 0.5 + w, y2 + 0.4 + LABEL_SIZE] };
        else if (ux < 0) label = { x: x2 - 0.5 - w, y: y2 + 0.4, rot: "R0", box: [x2 - 0.5 - w, y2, x2, y2 + 0.4 + LABEL_SIZE] };
        else if (uy > 0) label = { x: x2 - 0.4, y: y2 + 0.5, rot: "R90", box: [x2 - 0.4 - LABEL_SIZE, y2, x2, y2 + 0.5 + w] };
        else label = { x: x2 - 0.4, y: y2 - 0.5 - w, rot: "R90", box: [x2 - 0.4 - LABEL_SIZE, y2 - 0.5 - w, x2, y2] };
        box.add(label.box[0], label.box[1]).add(label.box[2], label.box[3]);
        stubs.push({ net, pin: pin.name, x1: pin.x, y1: pin.y, x2, y2, label });
      }
      // room for >NAME / >VALUE texts above the symbol
      box.add(box.x1, box.y2 + 2 * GRID);
      items.push({ part, gate: g.name, symbol: sym, box, stubs });
    }
  }
  // shelf packing, rows top -> bottom, positions on the 0.1" grid
  const instances = [];
  const allStubs = [];
  let cx = 0;
  let rowTop = 0;
  let rowH = 0;
  for (const it of items) {
    const w = it.box.w;
    if (cx > 0 && cx + w > ROW_WIDTH) {
      rowTop -= rowH + SPACING;
      cx = 0;
      rowH = 0;
    }
    const x = snap(cx - it.box.x1 + GRID / 2, GRID);
    const y = snap(rowTop - it.box.y2 - GRID / 2, GRID);
    const placedBox = it.box.transformed("R0", x, y);
    instances.push({ part: it.part, gate: it.gate, symbol: it.symbol, x, y, rot: "R0", box: placedBox });
    for (const s of it.stubs) {
      const [x1, y1] = xform(s.x1, s.y1, "R0", x, y);
      const [x2, y2] = xform(s.x2, s.y2, "R0", x, y);
      allStubs.push({ net: s.net, part: it.part.name, gate: it.gate, pin: s.pin, x1, y1, x2, y2,
        label: { x: s.label.x + x, y: s.label.y + y, rot: s.label.rot } });
    }
    cx = placedBox.x2 - 0 + SPACING;
    rowH = Math.max(rowH, rowTop - placedBox.y1);
  }
  return { instances, stubs: allStubs };
}

/** Build the .sch XML text. */
export function writeSchematic(design, layout = layoutSchematic(design.resolved)) {
  const { parts, nets } = design.resolved;
  const names = libraryNames(parts);
  const partEls = parts.map((p) =>
    el("part", {
      name: p.name,
      library: names.get(p.lib),
      library_urn: p.lib.urn || undefined,
      deviceset: p.ds.name,
      device: p.device.name,
      package3d_urn: p.pkg ? package3dUrn(p) : undefined,
      technology: p.technology || undefined,
      value: p.ds.uservalue || p.valueForced ? p.value : undefined,
    }),
  );
  // EAGLE keeps device="" as an explicit attribute
  for (const pe of partEls) if (!("device" in pe.attrs)) pe.attrs.device = "";
  const instEls = layout.instances.map((i) => el("instance", { part: i.part.name, gate: i.gate, x: fmt(i.x), y: fmt(i.y) }));
  const byNet = new Map();
  for (const s of layout.stubs) {
    if (!byNet.has(s.net)) byNet.set(s.net, []);
    byNet.get(s.net).push(s);
  }
  const netEls = nets.map((n) =>
    el("net", { name: n.name, class: 0 }, (byNet.get(n.name) || []).map((s) =>
      el("segment", {}, [
        el("pinref", { part: s.part, gate: s.gate, pin: s.pin }),
        el("wire", { x1: fmt(s.x1), y1: fmt(s.y1), x2: fmt(s.x2), y2: fmt(s.y2), width: 0.1524, layer: 91 }),
        el("label", { x: fmt(s.label.x), y: fmt(s.label.y), size: LABEL_SIZE, layer: 95, rot: s.label.rot === "R0" ? undefined : s.label.rot }),
      ]),
    )),
  );
  const plain = [];
  if (design.title) {
    const top = layout.instances.reduce((m, i) => Math.max(m, i.box.y2), 0);
    plain.push(el("text", { x: 0, y: fmt(snap(top + 2 * GRID)), size: 3.81, layer: 97 }, [{ text: design.title }]));
  }
  const doc = el("eagle", { version: EAGLE_VERSION }, [
    el("drawing", {}, [
      el("settings", {}, [el("setting", { alwaysvectorfont: "no" }), el("setting", { verticaltext: "up" })]),
      el("grid", { distance: 0.1, unitdist: "inch", unit: "inch", style: "lines", multiple: 1, display: "no", altdistance: 0.01, altunitdist: "inch", altunit: "inch" }),
      layersNode([...names.keys()]),
      el("schematic", { xreflabel: "%F%N/%S.%C%R", xrefpart: "/%S.%C%R" }, [
        librariesNode(parts, names, false),
        el("attributes"),
        el("variantdefs"),
        netClass(design.rules),
        el("parts", {}, partEls),
        el("sheets", {}, [
          el("sheet", {}, [el("plain", {}, plain), el("instances", {}, instEls), el("busses"), el("nets", {}, netEls)]),
        ]),
      ]),
    ]),
  ]);
  return xmlHeader() + serializePretty(doc) + "\n";
}
