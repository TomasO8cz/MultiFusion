// Minimal GLB (binary glTF 2.0) reader: triangle meshes + flat base colours, nothing else.
// The model pack (models/pack.glb, made by tools/gen-models.mjs with Blender) is read with this,
// so the app needs no 3D library and works offline.

function srgb(c) {
  const f = (v) => Math.round(255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055));
  return "#" + [c[0], c[1], c[2]].map((v) => Math.max(0, Math.min(255, f(v))).toString(16).padStart(2, "0")).join("");
}

const COMP = { 5120: [1, Int8Array], 5121: [1, Uint8Array], 5122: [2, Int16Array], 5123: [2, Uint16Array], 5125: [4, Uint32Array], 5126: [4, Float32Array] };
const NCOMP = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 };

/**
 * @returns {Map<string, {tris: {p:number[][], color:string}[]}>}  name -> triangles in OUR axes
 * (x right, y up the board, z up from the board; glTF is Y-up: (x, y, z) -> (x, -z, y)).
 */
export function parseGlb(buf) {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (dv.getUint32(0, true) !== 0x46546c67) throw new Error("není GLB");
  let off = 12, json = null, bin = null;
  while (off < bytes.length) {
    const len = dv.getUint32(off, true), type = dv.getUint32(off + 4, true);
    const data = bytes.subarray(off + 8, off + 8 + len);
    if (type === 0x4e4f534a) json = JSON.parse(new TextDecoder().decode(data));
    else if (type === 0x004e4942) bin = data;
    off += 8 + len;
  }
  if (!json || !bin) throw new Error("GLB bez JSON/BIN");
  const readAcc = (i) => {
    const a = json.accessors[i], bv = json.bufferViews[a.bufferView];
    const [size, Arr] = COMP[a.componentType];
    const n = NCOMP[a.type];
    const stride = bv.byteStride || size * n;
    const base = bin.byteOffset + (bv.byteOffset || 0) + (a.byteOffset || 0);
    const view = new DataView(bin.buffer);
    const out = new Array(a.count * n);
    const get = { 1: (o) => (Arr === Int8Array ? view.getInt8(o) : view.getUint8(o)), 2: (o) => (Arr === Int16Array ? view.getInt16(o, true) : view.getUint16(o, true)), 4: (o) => (Arr === Float32Array ? view.getFloat32(o, true) : view.getUint32(o, true)) }[size];
    for (let k = 0; k < a.count; k++) for (let c = 0; c < n; c++) out[k * n + c] = get(base + k * stride + c * size);
    return out;
  };
  const colors = (json.materials || []).map((m) => srgb(m.pbrMetallicRoughness?.baseColorFactor || [0.5, 0.5, 0.5, 1]));
  const models = new Map();
  for (const node of json.nodes || []) {
    if (node.mesh == null) continue;
    const tris = [];
    for (const prim of json.meshes[node.mesh].primitives) {
      if (prim.mode != null && prim.mode !== 4) continue;
      const pos = readAcc(prim.attributes.POSITION);
      const idx = prim.indices != null ? readAcc(prim.indices) : [...pos.keys()].slice(0, pos.length / 3);
      const color = colors[prim.material] || "#888888";
      const P = (i) => [+pos[i * 3].toFixed(3), +(-pos[i * 3 + 2]).toFixed(3), +pos[i * 3 + 1].toFixed(3) || 0];
      for (let t = 0; t + 2 < idx.length; t += 3) tris.push({ p: [P(idx[t]), P(idx[t + 1]), P(idx[t + 2])], color });
    }
    models.set(node.name, { tris });
  }
  return models;
}
