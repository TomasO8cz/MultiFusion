// Embedding the user's library parts into generated .sch / .brd files.
// Library XML is copied verbatim (URNs, 3D packages and attributes included), so Fusion sees the
// exact same parts as in the user's library.

import { cloneNode, el, kid, kids } from "./xml.js";

export const EAGLE_VERSION = "9.6.2";

const STD_LAYERS = [
  [1, "Top", 4], [2, "Route2", 16, false], [3, "Route3", 17, false], [4, "Route4", 18, false],
  [5, "Route5", 19, false], [6, "Route6", 25, false], [7, "Route7", 26, false], [8, "Route8", 27, false],
  [9, "Route9", 28, false], [10, "Route10", 29, false], [11, "Route11", 30, false], [12, "Route12", 20, false],
  [13, "Route13", 21, false], [14, "Route14", 22, false], [15, "Route15", 23, false], [16, "Bottom", 1],
  [17, "Pads", 2], [18, "Vias", 2], [19, "Unrouted", 6], [20, "Dimension", 24], [21, "tPlace", 7],
  [22, "bPlace", 7], [23, "tOrigins", 15], [24, "bOrigins", 15], [25, "tNames", 7], [26, "bNames", 7],
  [27, "tValues", 7], [28, "bValues", 7], [29, "tStop", 7, false], [30, "bStop", 7, false],
  [31, "tCream", 7, false], [32, "bCream", 7, false], [33, "tFinish", 6, false], [34, "bFinish", 6, false],
  [35, "tGlue", 7, false], [36, "bGlue", 7, false], [37, "tTest", 7, false], [38, "bTest", 7, false],
  [39, "tKeepout", 4], [40, "bKeepout", 1], [41, "tRestrict", 4], [42, "bRestrict", 1], [43, "vRestrict", 2],
  [44, "Drills", 7], [45, "Holes", 7], [46, "Milling", 3], [47, "Measures", 7], [48, "Document", 7],
  [49, "Reference", 7], [51, "tDocu", 7], [52, "bDocu", 7], [88, "SimResults", 9], [89, "SimProbes", 9],
  [90, "Modules", 5], [91, "Nets", 2], [92, "Busses", 1], [93, "Pins", 2], [94, "Symbols", 4],
  [95, "Names", 7], [96, "Values", 7], [97, "Info", 7], [98, "Guide", 6], [99, "SpiceOrder", 5],
];

/** <layers> with the EAGLE defaults plus any extra layers the source libraries define. */
export function layersNode(libraries) {
  const map = new Map();
  for (const [n, name, color, on = true] of STD_LAYERS) {
    map.set(n, el("layer", { number: n, name, color, fill: 1, visible: on ? "yes" : "no", active: on ? "yes" : "no" }));
  }
  for (const lib of libraries) {
    for (const l of lib.sourceLayers || []) {
      const n = parseInt(l.attrs.number, 10);
      if (!map.has(n)) map.set(n, cloneNode(l));
    }
  }
  // any layer referenced by the embedded parts but defined nowhere
  for (const lib of libraries) {
    for (const n of usedLayers(lib.node)) {
      if (!map.has(n)) map.set(n, el("layer", { number: n, name: `Layer${n}`, color: 7, fill: 1, visible: "yes", active: "yes" }));
    }
  }
  return el("layers", {}, [...map.keys()].sort((a, b) => a - b).map((k) => map.get(k)));
}

function usedLayers(node, out = new Set()) {
  if (!node || !node.children) return out;
  if (node.attrs && node.attrs.layer) out.add(parseInt(node.attrs.layer, 10));
  for (const c of node.children) usedLayers(c, out);
  return out;
}

/** Give every used library a unique output name. Returns Map(lib -> name). */
export function libraryNames(parts) {
  const names = new Map();
  const taken = new Set();
  for (const p of parts) {
    if (names.has(p.lib)) continue;
    let base = (p.lib.name || "lib").replace(/\s+/g, "_");
    let n = base;
    for (let i = 2; taken.has(n.toLowerCase()); i++) n = `${base}_${i}`;
    taken.add(n.toLowerCase());
    names.set(p.lib, n);
  }
  return names;
}

/**
 * Collect what each library must contribute: devicesets (whole), their symbols and the packages /
 * 3D packages of all their devices. board=true -> only packages actually placed.
 */
export function collectUsage(parts, board = false) {
  const usage = new Map(); // lib -> {devicesets:Set, symbols:Set, packages:Set, p3d:Set}
  for (const p of parts) {
    let u = usage.get(p.lib);
    if (!u) {
      u = { devicesets: new Set(), symbols: new Set(), packages: new Set(), p3d: new Set() };
      usage.set(p.lib, u);
    }
    if (board) {
      if (p.pkg) {
        u.packages.add(p.pkg.name);
        for (const urn of p.device.package3dUrns) if (p.lib.packages3d.has(urn)) u.p3d.add(urn);
      }
      continue;
    }
    u.devicesets.add(p.ds.name);
    for (const g of p.ds.gates) u.symbols.add(g.symbol);
    for (const d of p.ds.devices) {
      if (d.package) u.packages.add(d.package);
      for (const urn of d.package3dUrns) if (p.lib.packages3d.has(urn)) u.p3d.add(urn);
    }
  }
  // packages referenced by included 3D packages
  for (const [lib, u] of usage) {
    for (const urn of u.p3d) {
      const p3 = lib.packages3d.get(urn);
      for (const pi of kids(kid(p3, "packageinstances"), "packageinstance")) {
        if (lib.packages.has(pi.attrs.name)) u.packages.add(pi.attrs.name);
      }
    }
  }
  return usage;
}

/** Build the <libraries> node for a schematic or board. */
export function librariesNode(parts, names, board = false) {
  const usage = collectUsage(parts, board);
  const out = [];
  for (const [lib, u] of usage) {
    const children = [];
    const desc = kid(lib.node, "description");
    if (desc) children.push(cloneNode(desc));
    const pk = [...lib.packages.values()].filter((p) => u.packages.has(p.name)).map((p) => cloneNode(p.node));
    if (pk.length) children.push(el("packages", {}, pk));
    const p3 = [...lib.packages3d.entries()].filter(([urn]) => u.p3d.has(urn)).map(([, n]) => cloneNode(n));
    if (p3.length) children.push(el("packages3d", {}, p3));
    if (!board) {
      const sy = [...lib.symbols.values()].filter((s) => u.symbols.has(s.name)).map((s) => cloneNode(s.node));
      if (sy.length) children.push(el("symbols", {}, sy));
      const ds = [...lib.devicesets.values()].filter((d) => u.devicesets.has(d.name)).map((d) => cloneNode(d.node));
      if (ds.length) children.push(el("devicesets", {}, ds));
    }
    out.push(el("library", { name: names.get(lib), urn: lib.urn || undefined }, children));
  }
  return el("libraries", {}, out);
}

/** URN of the part's 3D model (first package3dinstance that the library actually contains). */
export function package3dUrn(part) {
  return part.device.package3dUrns.find((u) => part.lib.packages3d.has(u)) || undefined;
}

export function netClass(rules) {
  const w = round((rules.widthMil || 40) * 0.0254);
  const c = round((rules.clearanceMil || 40) * 0.0254);
  return el("classes", {}, [
    el("class", { number: 0, name: "default", width: w, drill: 0 }, [el("clearance", { class: 0, value: c })]),
  ]);
}

function round(v) {
  return Math.round(v * 10000) / 10000;
}

export function xmlHeader() {
  return '<?xml version="1.0" encoding="utf-8"?>\n<!DOCTYPE eagle SYSTEM "eagle.dtd">\n';
}
