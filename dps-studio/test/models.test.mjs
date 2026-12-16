import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { parseGlb } from "../src/glb.js";
import { verifyPack } from "../tools/verify-models.mjs";

const PACK = new URL("../models/pack.glb", import.meta.url);

test("pack.glb: parsable, every footprint has a model with a lead on every pad", { skip: !existsSync(PACK) }, async () => {
  const m = parseGlb(new Uint8Array(readFileSync(PACK)));
  assert.ok(m.size > 1000);
  const r = await verifyPack();
  assert.equal(r.models, r.total);
  assert.deepEqual(r.bad.slice(0, 5), []);
});
