#!/usr/bin/env node
// Checks the model pack against the libraries: every pad of every footprint must be reached by the model
// (through-hole: a lead vertex within 0.5 mm of the pad centre below the board; SMD: geometry on the pad).
//   node tools/verify-models.mjs [--verbose]
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseGlb } from "../src/glb.js";
import { buildPlan } from "./model-plan.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export async function verifyPack(zip = join(ROOT, "examples/library_io_knihovny.zip"), glb = join(ROOT, "models/pack.glb")) {
  const pack = parseGlb(new Uint8Array(readFileSync(glb)));
  const plan = await buildPlan(zip);
  const bad = [];
  let padsChecked = 0, models = 0;
  for (const [key, { spec, names }] of plan) {
    const m = pack.get(key);
    if (!m) { bad.push({ key, names: [...names], why: "model chybí" }); continue; }
    models++;
    const verts = m.tris.flatMap((t) => t.p);
    for (const [x, y, w, h, , smd] of spec.pads) {
      padsChecked++;
      let ok;
      if (smd) ok = verts.some((v) => v[2] < 0.6 && Math.abs(v[0] - x) <= w / 2 + 0.3 && Math.abs(v[1] - y) <= h / 2 + 0.3);
      else ok = verts.some((v) => v[2] < -1 && Math.hypot(v[0] - x, v[1] - y) <= 0.5);
      if (!ok) { bad.push({ key, names: [...names], why: `vývod (${x}; ${y}) nemá ve modelu pin` }); break; }
    }
  }
  return { models, padsChecked, bad, total: plan.size };
}
if (process.argv[1] && process.argv[1].endsWith("verify-models.mjs")) {
  const r = await verifyPack();
  console.log(`modelů ${r.models}/${r.total}, zkontrolováno vývodů ${r.padsChecked}, chyb ${r.bad.length}`);
  for (const b of r.bad.slice(0, process.argv.includes("--verbose") ? 1e9 : 15)) console.log(" -", b.key, b.names.slice(0, 3).join(","), b.why);
  process.exit(r.bad.length ? 1 : 0);
}
