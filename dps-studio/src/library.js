// Fusion Electronics / EAGLE library model.
// Loads libraries from exported .lbr files, or from the libraries embedded in a .sch (or .brd).
// The original XML nodes are kept untouched so generated designs embed exactly the user's parts
// (same footprints, symbols, URNs and 3D-model links).

import { parseXml, kid, kids, path, textOf } from "./xml.js";
import { BBox, PIN_LENGTH, arcPoints, parseRot, xform } from "./geometry.js";

export class LibraryError extends Error {}

/**
 * Parse one file. Returns { kind, libraries: [Library], note }.
 * kind: "lbr" | "sch" | "brd".
 */
export function loadLibraryFile(fileName, text) {
  const root = parseXml(text);
  if (root.name !== "eagle") throw new LibraryError(`${fileName}: není to soubor EAGLE/Fusion (kořen <${root.name}>)`);
  const drawing = kid(root, "drawing");
  if (!drawing) throw new LibraryError(`${fileName}: chybí <drawing>`);
  // Fusion's own files use "extended layers" (Bottom = 304); the generated files use the classic
  // numbering (Bottom = 16) that Fusion converts on import
  const extended = kids(kid(drawing, "settings"), "setting").some((s) => s.attrs.extendedlayers === "yes");
  if (extended) classicLayers(drawing);
  const base = fileName.replace(/^.*[\\/]/, "").replace(/\.(lbr|sch|brd|xml)$/i, "");
  const sourceLayers = kids(kid(drawing, "layers"), "layer");
  const lib = kid(drawing, "library");
  if (lib) {
    return { kind: "lbr", libraries: [new Library(lib, { name: lib.attrs.name || base, fileName, sourceLayers })] };
  }
  const sch = kid(drawing, "schematic");
  if (sch) {
    const libs = kids(kid(sch, "libraries"), "library").map((l) => new Library(l, { name: l.attrs.name, fileName, sourceLayers }));
    return { kind: "sch", libraries: libs };
  }
  const brd = kid(drawing, "board");
  if (brd) {
    const libs = kids(kid(brd, "libraries"), "library").map((l) => new Library(l, { name: l.attrs.name, fileName, sourceLayers }));
    return {
      kind: "brd",
      libraries: libs,
      note: "Deska (.brd) obsahuje jen pouzdra bez schematických značek – pro návrh nahraj .lbr nebo .sch.",
    };
  }
  throw new LibraryError(`${fileName}: neobsahuje knihovnu, schéma ani desku`);
}

function classicLayers(node) {
  if (node.attrs && node.attrs.layer === "304") node.attrs.layer = "16";
  if (node.attrs && typeof node.attrs.extent === "string") node.attrs.extent = node.attrs.extent.replace(/\b304\b/, "16");
  for (const c of node.children || []) if (c && c.name) classicLayers(c);
}

export function stripHtml(s) {
  return String(s || "")
    .replace(/<br\s*\/?>/gi, " ")
    .replace(/<[^>]*>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export class Library {
  constructor(node, { name, fileName, sourceLayers = [] }) {
    this.node = node;
    this.sourceLayers = sourceLayers;
    this.name = name;
    this.urn = node.attrs.urn || "";
    this.fileName = fileName || "";
    this.description = stripHtml(textOf(kid(node, "description")));
    this.packages = new Map();
    this.packages3d = new Map();
    this.symbols = new Map();
    this.devicesets = new Map();
    for (const p of kids(kid(node, "packages"), "package")) this.packages.set(p.attrs.name, new Package(p));
    for (const p of kids(kid(node, "packages3d"), "package3d")) this.packages3d.set(p.attrs.urn, p);
    for (const s of kids(kid(node, "symbols"), "symbol")) this.symbols.set(s.attrs.name, new SymbolDef(s));
    for (const d of kids(kid(node, "devicesets"), "deviceset")) this.devicesets.set(d.attrs.name, new DeviceSet(d, this));
  }

  get id() {
    return `${this.fileName}#${this.name}`;
  }
}

export class Package {
  constructor(node) {
    this.node = node;
    this.name = node.attrs.name;
    this.description = stripHtml(textOf(kid(node, "description")));
    this.pads = new Map(); // name -> {x, y, kind, w, h, drill, layer, shape}
    for (const c of kids(node)) {
      const a = c.attrs;
      if (c.name === "pad") {
        const drill = num(a.drill, 0.8);
        let dia = num(a.diameter, 0);
        if (!dia) dia = Math.max(drill + 0.5, drill * 1.5);
        const long = a.shape === "long" || a.shape === "offset";
        const r = parseRot(a.rot);
        let w = long ? dia * 2 : dia;
        let h = dia;
        if (r.angle === 90 || r.angle === 270) [w, h] = [h, w];
        this.pads.set(a.name, { x: num(a.x), y: num(a.y), kind: "pad", w, h, drill, layer: 0, shape: a.shape || "round" });
      } else if (c.name === "smd") {
        const r = parseRot(a.rot);
        let w = num(a.dx);
        let h = num(a.dy);
        if (r.angle === 90 || r.angle === 270) [w, h] = [h, w];
        this.pads.set(a.name, { x: num(a.x), y: num(a.y), kind: "smd", w, h, drill: 0, layer: num(a.layer, 1), shape: "rect" });
      }
    }
    this.isSmd = [...this.pads.values()].some((p) => p.kind === "smd");
    this.isTht = [...this.pads.values()].some((p) => p.kind === "pad");
    this._bbox = null;
  }

  /** Body + pads bounding box in package coordinates (ignores >NAME/>VALUE texts). */
  get bbox() {
    if (this._bbox) return this._bbox;
    const b = new BBox();
    for (const p of this.pads.values()) {
      b.add(p.x - p.w / 2, p.y - p.h / 2);
      b.add(p.x + p.w / 2, p.y + p.h / 2);
    }
    const body = new BBox();
    for (const c of kids(this.node)) {
      const a = c.attrs;
      const layer = num(a.layer, 0);
      if (![1, 16, 21, 22, 51, 52].includes(layer) && c.name !== "hole") continue;
      addShape(body, c);
    }
    // ignore absurd silkscreen (e.g. board-size outlines in some libraries)
    if (!body.empty && body.w < 200 && body.h < 200) b.addBox(body);
    if (b.empty) b.add(0, 0, 1);
    this._bbox = b;
    return b;
  }
}

export class SymbolDef {
  constructor(node) {
    this.node = node;
    this.name = node.attrs.name;
    this.pins = new Map(); // name -> {x, y, rot, length, direction, visible}
    for (const p of kids(node, "pin")) {
      const a = p.attrs;
      this.pins.set(a.name, {
        name: a.name,
        x: num(a.x),
        y: num(a.y),
        rot: a.rot || "R0",
        length: PIN_LENGTH[a.length || "long"] ?? 7.62,
        direction: a.direction || "io",
        visible: a.visible || "both",
      });
    }
    this._bbox = null;
  }

  /** Direction pointing away from the body at a pin, as a unit vector. */
  outward(pinName) {
    const p = this.pins.get(pinName);
    const [x, y] = xform(1, 0, p.rot);
    return [-Math.round(x), -Math.round(y)];
  }

  get bbox() {
    if (this._bbox) return this._bbox;
    const b = new BBox();
    for (const c of kids(this.node)) {
      if (c.name === "pin") {
        const p = this.pins.get(c.attrs.name);
        const [ex, ey] = xform(p.length, 0, p.rot, p.x, p.y);
        b.add(p.x, p.y);
        b.add(ex, ey);
      } else if (c.name !== "text") {
        addShape(b, c);
      }
    }
    if (b.empty) b.add(0, 0, 2.54);
    this._bbox = b;
    return b;
  }
}

export class DeviceSet {
  constructor(node, lib) {
    const a = node.attrs;
    this.node = node;
    this.lib = lib;
    this.name = a.name;
    this.prefix = a.prefix || "";
    this.uservalue = a.uservalue === "yes";
    this.description = stripHtml(textOf(kid(node, "description")));
    this.gates = kids(kid(node, "gates"), "gate").map((g) => ({
      name: g.attrs.name,
      symbol: g.attrs.symbol,
      x: num(g.attrs.x),
      y: num(g.attrs.y),
      addlevel: g.attrs.addlevel || "next",
    }));
    this.devices = kids(kid(node, "devices"), "device").map((d) => {
      const connects = kids(kid(d, "connects"), "connect").map((c) => ({
        gate: c.attrs.gate,
        pin: c.attrs.pin,
        pads: (c.attrs.pad || "").split(/\s+/).filter(Boolean),
      }));
      const technologies = kids(kid(d, "technologies"), "technology").map((t) => t.attrs.name);
      const pkg3d = kids(kid(d, "package3dinstances"), "package3dinstance").map((p) => p.attrs.package3d_urn);
      return {
        name: d.attrs.name || "",
        package: d.attrs.package || null,
        connects,
        technologies: technologies.length ? technologies : [""],
        package3dUrns: pkg3d,
        node: d,
      };
    });
  }

  symbolOf(gateName) {
    const g = this.gates.find((x) => x.name === gateName);
    return g ? this.lib.symbols.get(g.symbol) : null;
  }

  /** All pins of all gates: [{gate, pin, direction}] */
  allPins() {
    const out = [];
    for (const g of this.gates) {
      const s = this.lib.symbols.get(g.symbol);
      if (!s) continue;
      for (const p of s.pins.values()) out.push({ gate: g.name, pin: p.name, direction: p.direction });
    }
    return out;
  }

  /** Default part value for uservalue="no" devicesets (EAGLE rule: * = technology, ? = device). */
  fullName(device, technology) {
    let n = this.name;
    const hasStar = n.includes("*");
    const hasQ = n.includes("?");
    n = hasStar ? n.replace("*", technology) : n + technology;
    n = hasQ ? n.replace("?", device) : n + device;
    return n;
  }
}

function num(v, d = 0) {
  const x = parseFloat(v);
  return Number.isFinite(x) ? x : d;
}

function addShape(b, c) {
  const a = c.attrs;
  const w2 = num(a.width) / 2;
  switch (c.name) {
    case "wire":
      for (const [x, y] of arcPoints(num(a.x1), num(a.y1), num(a.x2), num(a.y2), a.curve, 6)) b.add(x, y, w2);
      break;
    case "circle":
      b.add(num(a.x), num(a.y), num(a.radius) + w2);
      break;
    case "rectangle": {
      const cx = (num(a.x1) + num(a.x2)) / 2;
      const cy = (num(a.y1) + num(a.y2)) / 2;
      for (const [x, y] of [[a.x1, a.y1], [a.x2, a.y1], [a.x2, a.y2], [a.x1, a.y2]]) {
        const [tx, ty] = xform(num(x) - cx, num(y) - cy, a.rot || "R0", cx, cy);
        b.add(tx, ty);
      }
      break;
    }
    case "polygon":
      for (const v of kids(c, "vertex")) b.add(num(v.attrs.x), num(v.attrs.y), w2);
      break;
    case "hole":
      b.add(num(a.x), num(a.y), num(a.drill) / 2);
      break;
    case "frame":
      b.add(num(a.x1), num(a.y1));
      b.add(num(a.x2), num(a.y2));
      break;
    default:
      break;
  }
}

// ----------------------------------------------------------------------------- catalog / search
/**
 * Flatten libraries into catalog entries (one per deviceset) for search and the AI prompt.
 */
export function buildCatalog(libraries) {
  const out = [];
  for (const lib of libraries) {
    for (const ds of lib.devicesets.values()) {
      const pins = ds.allPins();
      out.push({
        lib,
        ds,
        key: `${lib.name}:${ds.name}`,
        devices: ds.devices.map((d) => ({ name: d.name, package: d.package, technologies: d.technologies })),
        pins,
        hasPackage: ds.devices.some((d) => d.package),
        search: [lib.name, ds.name, ds.prefix, ds.description, ...ds.devices.map((d) => `${d.name} ${d.package || ""} ${d.technologies.join(" ")}`)]
          .join(" ")
          .toLowerCase(),
      });
    }
  }
  return out;
}

export function searchCatalog(catalog, query, limit = 60) {
  const q = query.toLowerCase().trim();
  if (!q) return catalog.slice(0, limit);
  const toks = q.split(/\s+/);
  const scored = [];
  for (const e of catalog) {
    let score = 0;
    let ok = true;
    for (const t of toks) {
      const i = e.search.indexOf(t);
      if (i < 0) {
        ok = false;
        break;
      }
      const dsn = e.ds.name.toLowerCase();
      if (dsn === t) score += 100;
      else if (dsn.startsWith(t)) score += 40;
      else if (dsn.includes(t)) score += 20;
      else score += 5;
    }
    if (ok) scored.push([score - e.ds.name.length * 0.01, e]);
  }
  scored.sort((a, b) => b[0] - a[0]);
  return scored.slice(0, limit).map((x) => x[1]);
}

export { path };
