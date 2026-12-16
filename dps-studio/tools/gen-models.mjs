#!/usr/bin/env node
// Regenerates models/pack.glb (3D models of every footprint in the bundled libraries) with Blender.
//   node tools/gen-models.mjs [--blender /path/to/blender] [--libs knihovny.zip] [--only family]
// Blender is only needed here (at build time) - the app itself stays offline and Blender-free.
import { writeFileSync, mkdirSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { buildPlan } from "./model-plan.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const arg = (n) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : null; };
const blender = arg("--blender") || process.env.BLENDER || "blender";
const zip = arg("--libs") || join(ROOT, "examples/library_io_knihovny.zip");
const only = arg("--only");
const out = arg("--out") || join(ROOT, "models/pack.glb");
const specs = [...(await buildPlan(zip)).values()].map((e) => e.spec).filter((s) => !only || s.f === only);
const planFile = join(tmpdir(), `dps-model-plan-${process.pid}.json`);
writeFileSync(planFile, JSON.stringify(specs));
mkdirSync(dirname(out), { recursive: true });
const r = spawnSync(blender, ["-b", "--factory-startup", "-P", join(ROOT, "tools/blender/gen_models.py"), "--", planFile, out], { stdio: "inherit" });
if (r.status !== 0) { console.error("Blender failed"); process.exit(1); }
console.log(`${specs.length} models -> ${out}`);
