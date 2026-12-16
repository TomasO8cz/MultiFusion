// Plan of 3D models: every distinct footprint (+ reference prefix) used by the bundled libraries.
import { readFileSync } from "node:fs";
import { loadLibraryFile } from "../src/library.js";
import { fusionArchiveXml } from "../src/unzip.js";
import { describePackage } from "../src/pkgmodel.js";

export async function buildPlan(zipPath) {
  const libs = [];
  for (const d of await fusionArchiveXml(new Uint8Array(readFileSync(zipPath)))) {
    if (!/\.(lbr|sch)$/i.test(d.name)) continue;
    try { libs.push(...loadLibraryFile(d.name, d.text).libraries); } catch { /* skip */ }
  }
  const specs = new Map();
  for (const l of libs) for (const ds of l.devicesets.values()) for (const dv of ds.devices) {
    const pkg = dv.package && l.packages.get(dv.package);
    if (!pkg) continue;
    const s = describePackage(pkg, dv.package, ds.prefix);
    if (!s) continue;
    const e = specs.get(s.key) || { spec: s, names: new Set() };
    e.names.add(dv.package);
    specs.set(s.key, e);
  }
  return specs;
}
if (process.argv[1] && process.argv[1].endsWith("model-plan.mjs")) {
  const specs = await buildPlan(process.argv[2] || new URL("../examples/library_io_knihovny.zip", import.meta.url).pathname);
  const fam = {};
  for (const { spec } of specs.values()) fam[spec.f] = (fam[spec.f] || 0) + 1;
  console.log(specs.size, fam);
}
