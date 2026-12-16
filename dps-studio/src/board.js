// Board (.brd) generator: outline, school design rules, autorouter setup (single-sided:
// Top = N/A, Bottom = any), placed elements and unrouted signals (airwires).
// The .brd is consistent with the generated .sch (same parts, packages, nets), so Fusion links them.

import { el, serializePretty } from "./xml.js";
import { fmt } from "./geometry.js";
import { EAGLE_VERSION, layersNode, libraryNames, librariesNode, netClass, package3dUrn, xmlHeader } from "./embed.js";

export function designRules(rules) {
  const w = `${round(rules.widthMil)}mil`;
  const c = `${round(rules.clearanceMil)}mil`;
  const params = {
    layerSetup: "(1*16)",
    mtCopper: Array(16).fill("0.035mm").join(" "),
    mtIsolate: Array(15).fill("1.5mm").join(" "),
    mdWireWire: c,
    mdWirePad: c,
    mdWireVia: c,
    mdPadPad: "10mil", // pads inside one footprint are often closer than 40 mil
    mdPadVia: "10mil",
    mdViaVia: "10mil",
    mdSmdPad: "10mil",
    mdSmdVia: "10mil",
    mdSmdSmd: "6mil",
    mdCopperDimension: c,
    mdDrill: "10mil",
    msWidth: w,
    msDrill: `${round(rules.drillMinMil)}mil`,
    rvPadTop: "0.25",
    rvPadBottom: "0.25",
    rlMinPadTop: "10mil",
    rlMinPadBottom: "10mil",
    rlMinViaOuter: "10mil",
  };
  const desc = rules.singleSided
    ? `Jednostranná DPS (Bottom), propojky na Top. Spoje ${round(rules.widthMil)} mil, izolační mezera ${round(rules.clearanceMil)} mil.`
    : `Spoje ${round(rules.widthMil)} mil, izolační mezera ${round(rules.clearanceMil)} mil.`;
  return el("designrules", { name: rules.singleSided ? "skola-1vrstva" : "skola" }, [
    el("description", { language: "en" }, [{ text: desc }]),
    ...Object.entries(params).map(([name, value]) => el("param", { name, value })),
  ]);
}

function autorouter(rules) {
  const p = (name, value) => el("param", { name, value });
  return el("autorouter", {}, [
    el("pass", { name: "Default" }, [
      p("RoutingGrid", "25mil"),
      p("tpViaShape", "round"),
      p("PrefDir.1", rules.singleSided ? "0" : "|"),
      p("PrefDir.16", rules.singleSided ? "*" : "-"),
      p("cfVia", rules.singleSided ? "99" : "8"),
      p("cfNonPref", "5"),
      p("cfChangeDir", "2"),
      p("cfOrthStep", "2"),
      p("cfDiagStep", "3"),
      p("cfExtdStep", "0"),
      p("cfBonusStep", "1"),
      p("cfMalusStep", "1"),
      p("cfPadImpact", "4"),
      p("cfSmdImpact", "4"),
      p("cfBusImpact", "0"),
      p("cfHugging", "3"),
      p("cfAvoid", "4"),
      p("cfPolygon", "10"),
      p("cfBase.1", "0"),
      p("cfBase.16", "0"),
      p("mnVias", rules.singleSided ? "0" : "20"),
      p("mnSegments", "9999"),
      p("mnExtdSteps", "9999"),
      p("mnRipupLevel", "10"),
      p("mnRipupSteps", "100"),
      p("mnRipupTotal", "100"),
    ]),
  ]);
}

/**
 * Build the .brd XML text. placements: {PART: {x, y, rot}}
 * extras: { texts: [{text, x, y, size, layer, rot, align}], dims: [{x1,y1,x2,y2,x3,y3,dtype}],
 *           routing: { wires, jumpers, vias, width, viaDiameter, viaDrill } }
 */
export function writeBoard(design, placements, extras = {}) {
  const texts = extras.texts || [];
  const routing = extras.routing || null;
  const { parts, nets } = design.resolved;
  const boardParts = parts.filter((p) => p.pkg);
  const names = libraryNames(parts); // same names as the schematic
  const { w, h } = design.board;
  const outline = [[0, 0, w, 0], [w, 0, w, h], [w, h, 0, h], [0, h, 0, 0]].map(([x1, y1, x2, y2]) =>
    el("wire", { x1: fmt(x1), y1: fmt(y1), x2: fmt(x2), y2: fmt(y2), width: 0, layer: 20 }));
  for (const d of extras.dims || []) {
    outline.push(el("dimension", {
      x1: fmt(d.x1), y1: fmt(d.y1), x2: fmt(d.x2), y2: fmt(d.y2), x3: fmt(d.x3), y3: fmt(d.y3),
      textsize: d.textsize || 1.778, layer: d.layer || 20, dtype: d.dtype || undefined,
    }));
  }
  for (const hl of extras.holes || []) outline.push(el("hole", { x: fmt(hl.x), y: fmt(hl.y), drill: fmt(hl.d) }));
  for (const t of texts) {
    outline.push(el("text", { x: fmt(t.x), y: fmt(t.y), size: t.size || 1.778, layer: t.layer || 21, ratio: t.ratio || undefined, rot: t.rot || undefined, align: t.align || undefined }, [{ text: t.text }]));
  }
  const elements = boardParts.map((p) => {
    const pl = placements[p.name] || { x: 0, y: 0, rot: "R0" };
    const e = el("element", {
      name: p.name,
      library: names.get(p.lib),
      library_urn: p.lib.urn || undefined,
      package: p.pkg.name,
      package3d_urn: package3dUrn(p),
      value: p.value,
      x: fmt(pl.x),
      y: fmt(pl.y),
      rot: pl.rot && pl.rot !== "R0" ? pl.rot : undefined,
    });
    if (!("value" in e.attrs)) e.attrs.value = "";
    // labels placed by labels.js: smashed NAME / VALUE (absolute positions, like after SMASH)
    const lab = extras.labels?.get(p.name);
    if (lab && (lab.NAME || lab.VALUE)) {
      const bottom = String(pl.rot || "").startsWith("M");
      e.attrs.smashed = "yes";
      for (const k of ["NAME", "VALUE"]) {
        const t = lab[k];
        if (!t) continue;
        const layer = bottom ? t.layer + 1 : t.layer;
        const rot = bottom ? `M${t.rot}` : t.rot;
        e.children.push(el("attribute", { name: k, x: fmt(t.x), y: fmt(t.y), size: fmt(t.size), layer, rot: rot !== "R0" ? rot : undefined, align: t.align || undefined }));
      }
    }
    return e;
  });
  const signals = [];
  for (const n of nets) {
    const refs = [];
    const seen = new Set();
    for (const c of n.conns) {
      if (!c.part.pkg) continue;
      const con = c.part.device.connects.find((x) => x.gate === c.gate && x.pin === c.pin);
      if (!con) continue;
      for (const pad of con.pads) {
        const k = `${c.part.name}\u0000${pad}`;
        if (seen.has(k)) continue;
        seen.add(k);
        refs.push(el("contactref", { element: c.part.name, pad }));
      }
    }
    if (routing) {
      const w = fmt(routing.width);
      for (const x of routing.wires) if (x.net === n.name) refs.push(el("wire", { x1: fmt(x.a[0]), y1: fmt(x.a[1]), x2: fmt(x.b[0]), y2: fmt(x.b[1]), width: w, layer: 16 }));
      for (const x of routing.jumpers) if (x.net === n.name) refs.push(el("wire", { x1: fmt(x.a[0]), y1: fmt(x.a[1]), x2: fmt(x.b[0]), y2: fmt(x.b[1]), width: w, layer: 1 }));
      for (const v of routing.vias) {
        if (v.net === n.name) refs.push(el("via", { x: fmt(v.x), y: fmt(v.y), extent: "1-16", drill: fmt(routing.viaDrill), diameter: fmt(routing.viaDiameter) }));
      }
    }
    if (refs.length) signals.push(el("signal", { name: n.name, class: 0 }, refs));
  }
  // board libraries: only the packages used (EAGLE convention)
  const boardLibs = librariesNode(boardParts, names, true);
  const doc = el("eagle", { version: EAGLE_VERSION }, [
    el("drawing", {}, [
      el("settings", {}, [el("setting", { alwaysvectorfont: "no" }), el("setting", { verticaltext: "up" })]),
      el("grid", { distance: 0.05, unitdist: "inch", unit: "mm", style: "lines", multiple: 1, display: "yes", altdistance: 0.025, altunitdist: "inch", altunit: "mm" }),
      layersNode([...names.keys()]),
      el("board", {}, [
        el("plain", {}, outline),
        boardLibs,
        el("attributes"),
        el("variantdefs"),
        netClass(design.rules),
        designRules(design.rules),
        autorouter(design.rules),
        el("elements", {}, elements),
        el("signals", {}, signals),
      ]),
    ]),
  ]);
  return xmlHeader() + serializePretty(doc) + "\n";
}

function round(v) {
  return Math.round(v * 100) / 100;
}
