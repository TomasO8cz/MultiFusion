#!/usr/bin/env node
// Extract the libraries embedded in a Fusion/EAGLE schematic (.sch) into standalone .lbr files.
// Usage: node tools/extract-lbr.mjs design.sch [outdir]
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join, basename } from "node:path";
import { parseXml, kid, kids, el, cloneNode, serializePretty } from "../src/xml.js";
import { xmlHeader, EAGLE_VERSION } from "../src/embed.js";

const [src, out = "."] = process.argv.slice(2);
if (!src) {
  console.error("usage: node tools/extract-lbr.mjs design.sch [outdir]");
  process.exit(2);
}
const root = parseXml(readFileSync(src, "utf8"));
const drawing = kid(root, "drawing");
const libs = kids(kid(kid(drawing, "schematic"), "libraries"), "library");
mkdirSync(out, { recursive: true });
for (const lib of libs) {
  const l = cloneNode(lib);
  delete l.attrs.name;
  const doc = el("eagle", { version: root.attrs.version || EAGLE_VERSION }, [
    el("drawing", {}, [
      ...["settings", "grid", "layers"].map((n) => kid(drawing, n)).filter(Boolean).map(cloneNode),
      l,
    ]),
  ]);
  const file = join(out, `${lib.attrs.name.replace(/[^A-Za-z0-9_.-]+/g, "_")}.lbr`);
  writeFileSync(file, xmlHeader() + serializePretty(doc) + "\n");
  console.log(`${basename(src)} -> ${file}`);
}
