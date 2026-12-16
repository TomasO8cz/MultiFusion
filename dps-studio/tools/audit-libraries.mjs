#!/usr/bin/env node
// node tools/audit-libraries.mjs [knihovny.zip] [--json]  – kontrola vývodů všech tranzistorů v knihovnách
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { loadLibraryFile } from "../src/library.js";
import { fusionArchiveXml } from "../src/unzip.js";
import { auditTransistors, auditSummary } from "../src/audit.js";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const arg = process.argv.slice(2).filter((a) => !a.startsWith("--"))[0] || join(ROOT, "examples/library_io_knihovny.zip");
const libs = [];
let files = 0;
for (const d of await fusionArchiveXml(new Uint8Array(readFileSync(arg)))) {
  if (!/\.(lbr|sch)$/i.test(d.name)) continue;
  try { libs.push(...loadLibraryFile(d.name, d.text).libraries); files++; } catch (e) { console.error(`přeskočeno ${d.name}: ${e.message}`); }
}
const rows = auditTransistors(libs);
const sum = auditSummary(rows);
if (process.argv.includes("--json")) console.log(JSON.stringify({ sum, rows }, null, 1));
else {
  console.log(`Knihoven: ${libs.length} (${files} souborů), tranzistorových zařízení: ${sum.total}, s chybou vývodů: ${sum.bad}, bez 3D modelu: ${sum.no3d}`);
  for (const r of sum.badRows) console.log(`\n[${r.lib}] ${r.deviceset}${r.device ? " / " + r.device : ""} (${r.package}) ploška 1-2-3: ${r.pins}\n  - ${r.problems.filter((p) => !p.startsWith("chybí 3D")).join("\n  - ")}`);
}
