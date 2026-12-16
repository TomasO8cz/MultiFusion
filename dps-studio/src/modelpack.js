// The bundled pack of Blender-made component models (see tools/gen-models.mjs). In the built app the
// pack is embedded (window.DPS_MODEL_PACK = {glb: base64 of deflate-raw}); in Node tests pass bytes.

import { parseGlb } from "./glb.js";

let pack = null; // Map name -> {tris}
let pending = null;

export function setModelPack(bytes) {
  pack = parseGlb(bytes);
  return pack;
}

/** Loads the embedded pack once; resolves to the Map (or null when the build has none). */
export function ensureModelPack() {
  if (pack) return Promise.resolve(pack);
  if (pending) return pending;
  const g = typeof window !== "undefined" ? window.DPS_MODEL_PACK : null;
  if (!g || typeof DecompressionStream === "undefined") return Promise.resolve(null);
  pending = (async () => {
    try {
      const raw = Uint8Array.from(atob(g.glb), (c) => c.charCodeAt(0));
      const stream = new Blob([raw]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
      pack = parseGlb(new Uint8Array(await new Response(stream).arrayBuffer()));
    } catch (e) {
      console.warn("modely součástek", e);
    }
    return pack;
  })();
  return pending;
}

export function packModel(key) {
  return pack ? pack.get(key) || null : null;
}
