// Independent consistency check of a generated .sch/.brd pair (what Fusion's forward/back
// annotation compares): same parts/elements, packages, values and the same pads in every net.
// Works on the XML text only, so it also catches bugs in the writers.

import { parseXml, kid, kids, path } from "./xml.js";

export function checkConsistency(schText, brdText) {
  const problems = [];
  const sch = path(parseXml(schText), "drawing/schematic");
  const brd = path(parseXml(brdText), "drawing/board");
  if (!sch || !brd) return ["chybí <schematic> nebo <board>"];

  // library lookup in the schematic: lib -> deviceset -> device -> {package, connects}
  const libs = new Map();
  for (const l of kids(kid(sch, "libraries"), "library")) {
    const ds = new Map();
    for (const d of kids(kid(l, "devicesets"), "deviceset")) {
      const devs = new Map();
      for (const dv of kids(kid(d, "devices"), "device")) {
        const con = new Map();
        for (const c of kids(kid(dv, "connects"), "connect")) con.set(`${c.attrs.gate}\u0000${c.attrs.pin}`, c.attrs.pad.split(/\s+/));
        devs.set(dv.attrs.name || "", { package: dv.attrs.package || null, con });
      }
      ds.set(d.attrs.name, { devs, uservalue: d.attrs.uservalue === "yes" });
    }
    libs.set(l.attrs.name, ds);
  }
  const brdPkgs = new Set();
  for (const l of kids(kid(brd, "libraries"), "library")) {
    for (const p of kids(kid(l, "packages"), "package")) brdPkgs.add(`${l.attrs.name}\u0000${p.attrs.name}`);
  }

  const parts = new Map();
  for (const p of kids(kid(sch, "parts"), "part")) {
    const ds = libs.get(p.attrs.library)?.get(p.attrs.deviceset);
    const dev = ds?.devs.get(p.attrs.device || "");
    if (!dev) {
      problems.push(`součástka ${p.attrs.name}: ${p.attrs.library}/${p.attrs.deviceset}/${p.attrs.device} není v knihovně schématu`);
      continue;
    }
    parts.set(p.attrs.name, { attrs: p.attrs, dev });
  }
  const elements = new Map(kids(kid(brd, "elements"), "element").map((e) => [e.attrs.name, e.attrs]));
  for (const [name, p] of parts) {
    if (!p.dev.package) {
      if (elements.has(name)) problems.push(`${name} nemá pouzdro, ale je na desce`);
      continue;
    }
    const e = elements.get(name);
    if (!e) {
      problems.push(`${name} chybí na desce`);
      continue;
    }
    if (e.package !== p.dev.package) problems.push(`${name}: pouzdro ${e.package} ≠ ${p.dev.package}`);
    if (e.library !== p.attrs.library) problems.push(`${name}: knihovna ${e.library} ≠ ${p.attrs.library}`);
    if ((e.library_urn || "") !== (p.attrs.library_urn || "")) problems.push(`${name}: library_urn se liší`);
    if (p.attrs.value !== undefined && e.value !== p.attrs.value) problems.push(`${name}: hodnota ${e.value} ≠ ${p.attrs.value}`);
    if (!brdPkgs.has(`${e.library}\u0000${e.package}`)) problems.push(`${name}: pouzdro ${e.package} chybí v knihovně desky`);
  }
  for (const name of elements.keys()) if (!parts.has(name)) problems.push(`${name} je na desce, ale ne ve schématu`);

  // nets -> pad sets
  const schNets = new Map();
  for (const sheet of kids(kid(sch, "sheets"), "sheet")) {
    for (const n of kids(kid(sheet, "nets"), "net")) {
      const set = schNets.get(n.attrs.name) || new Set();
      for (const seg of kids(n, "segment")) {
        for (const pr of kids(seg, "pinref")) {
          const p = parts.get(pr.attrs.part);
          if (!p) {
            problems.push(`síť ${n.attrs.name}: neznámá součástka ${pr.attrs.part}`);
            continue;
          }
          const pads = p.dev.con.get(`${pr.attrs.gate}\u0000${pr.attrs.pin}`);
          if (!pads && p.dev.package) problems.push(`síť ${n.attrs.name}: ${pr.attrs.part}.${pr.attrs.pin} nemá plošku`);
          for (const pad of pads || []) set.add(`${pr.attrs.part}.${pad}`);
        }
      }
      schNets.set(n.attrs.name, set);
    }
  }
  const brdNets = new Map();
  for (const s of kids(kid(brd, "signals"), "signal")) {
    brdNets.set(s.attrs.name, new Set(kids(s, "contactref").map((c) => `${c.attrs.element}.${c.attrs.pad}`)));
  }
  for (const [name, set] of schNets) {
    if (!set.size) continue;
    const b = brdNets.get(name);
    if (!b) {
      problems.push(`síť ${name} chybí na desce`);
      continue;
    }
    for (const x of set) if (!b.has(x)) problems.push(`síť ${name}: ${x} chybí na desce`);
    for (const x of b) if (!set.has(x)) problems.push(`síť ${name}: ${x} je navíc na desce`);
  }
  for (const name of brdNets.keys()) if (!schNets.has(name)) problems.push(`signál ${name} není ve schématu`);
  return problems;
}
