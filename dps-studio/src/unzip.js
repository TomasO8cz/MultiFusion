// Minimal ZIP reader (stored + deflate) for Fusion archives (.f3z, and the .fsch/.fbrd inside).
// Deflate uses the platform DecompressionStream("deflate-raw") (browsers and Node >= 18).

export class ZipError extends Error {}

const u16 = (b, o) => b[o] | (b[o + 1] << 8);
const u32 = (b, o) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;

/** List entries: [{ name, method, crc, local, csize, size }]. */
export function zipEntries(bytes) {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let eocd = -1;
  for (let i = b.length - 22; i >= Math.max(0, b.length - 22 - 65535); i--) {
    if (u32(b, i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new ZipError("není to ZIP archiv");
  const count = u16(b, eocd + 10);
  let p = u32(b, eocd + 16);
  const out = [];
  const dec = new TextDecoder();
  for (let i = 0; i < count; i++) {
    if (u32(b, p) !== 0x02014b50) throw new ZipError("poškozený ZIP (centrální adresář)");
    const method = u16(b, p + 10);
    const crc = u32(b, p + 16);
    const csize = u32(b, p + 20);
    const size = u32(b, p + 24);
    const nlen = u16(b, p + 28);
    const xlen = u16(b, p + 30);
    const clen = u16(b, p + 32);
    const local = u32(b, p + 42);
    const name = dec.decode(b.subarray(p + 46, p + 46 + nlen));
    out.push({ name, method, crc, local, csize, size });
    p += 46 + nlen + xlen + clen;
  }
  return out;
}

/** An entry's stored (possibly compressed) bytes, as they are in the archive. */
export function zipRaw(bytes, entry) {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const p = entry.local;
  if (u32(b, p) !== 0x04034b50) throw new ZipError("poškozený ZIP (lokální hlavička)");
  const start = p + 30 + u16(b, p + 26) + u16(b, p + 28);
  return b.subarray(start, start + entry.csize);
}

/** Read one entry's bytes. */
export async function zipRead(bytes, entry) {
  const data = zipRaw(bytes, entry);
  if (entry.method === 0) return data.slice();
  if (entry.method !== 8) throw new ZipError(`nepodporovaná komprese ZIP (${entry.method})`);
  if (typeof DecompressionStream === "undefined") throw new ZipError("prohlížeč neumí rozbalit ZIP (chybí DecompressionStream)");
  const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/**
 * Fusion archive (.f3z / .fsch / .fbrd / .fprj) -> EAGLE XML documents inside it.
 * Returns [{ name, text }] for every embedded .sch / .brd / .lbr.
 */
export async function fusionArchiveXml(bytes, depth = 0) {
  const out = [];
  const dec = new TextDecoder("utf-8");
  for (const e of zipEntries(bytes)) {
    if (e.name.endsWith("/")) continue;
    const lower = e.name.toLowerCase();
    if (/\.(sch|brd|lbr)$/.test(lower)) {
      out.push({ name: e.name.replace(/^.*\//, ""), text: dec.decode(await zipRead(bytes, e)) });
    } else if (depth < 2 && /\.(fsch|fbrd|flbr|fprj|f3z|zip)$/.test(lower)) {
      try {
        out.push(...(await fusionArchiveXml(await zipRead(bytes, e), depth + 1)));
      } catch {
        // not a zip container we understand – skip
      }
    }
  }
  return out;
}
