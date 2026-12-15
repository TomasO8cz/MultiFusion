// Fusion project archive (.f3z) output.
//
// A .f3z exported from Fusion Electronics is a ZIP with the electronics design (.fprj), the
// schematic (.fsch) and the board (.fbrd). The .fsch/.fbrd are ZIPs again, and the design itself
// sits in them as plain EAGLE XML: "<...> Document Asset[Active]/electron.BlobParts/ExtFile.<id>.sch"
// (or .brd). We take a .f3z the user exported from Fusion as a template, put the generated
// schematic and board in place of those two files and keep everything else byte for byte
// (the template never leaves the browser). Fusion then opens the new design under the new name;
// the 3D board inside the .fprj is the template's until you push the board to 3D again.

import { zipEntries, zipRaw, zipRead, ZipError } from "./unzip.js";
import { makeZip, crc32 } from "./zip.js";

const enc = new TextEncoder();
const dec = new TextDecoder();

async function deflateRaw(bytes) {
  if (typeof CompressionStream === "undefined") return null;
  const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream("deflate-raw"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** entry of a new archive with `bytes` as content (deflated when the platform can) */
async function packed(name, bytes) {
  const z = await deflateRaw(bytes);
  if (!z || z.length >= bytes.length) return { name, data: bytes };
  return { name, raw: { method: 8, crc: crc32(bytes), size: bytes.length, data: z } };
}

const copied = (bytes, e) => ({ name: e.name, raw: { method: e.method, crc: e.crc, size: e.size, data: zipRaw(bytes, e) } });

/** Check a template and describe it: { ok, sch, brd, prj, name } */
export async function inspectF3z(bytes) {
  const b = new Uint8Array(bytes);
  const entries = zipEntries(b);
  const info = { ok: false, sch: null, brd: null, prj: null, name: "" };
  for (const e of entries) {
    if (/\.fsch$/i.test(e.name)) info.sch = e.name;
    else if (/\.fbrd$/i.test(e.name)) info.brd = e.name;
    else if (/\.fprj$/i.test(e.name)) info.prj = e.name;
    else if (e.name === "DesignDescription.json") {
      try {
        const d = JSON.parse(dec.decode(await zipRead(b, e)));
        const objs = d?.designDescription?.designGraphs?.[0]?.designObjects || [];
        info.name = objs.find((o) => o.contentType === "fprj")?.friendlyName || objs[0]?.friendlyName || "";
      } catch {
        // name is only informative
      }
    }
  }
  if (info.sch && info.brd) {
    const inner = async (n, ext) => {
      const e = entries.find((x) => x.name === n);
      return zipEntries(await zipRead(b, e)).some((x) => x.name.toLowerCase().endsWith(ext));
    };
    info.ok = (await inner(info.sch, ".sch")) && (await inner(info.brd, ".brd"));
  }
  return info;
}

async function replaceInner(containerBytes, ext, text) {
  const entries = zipEntries(containerBytes);
  const out = [];
  let replaced = false;
  for (const e of entries) {
    if (!replaced && !e.name.endsWith("/") && e.name.toLowerCase().endsWith(ext) && e.name.includes("ExtFile")) {
      out.push(await packed(e.name, enc.encode(text)));
      replaced = true;
    } else if (e.name.endsWith("/")) out.push({ name: e.name, data: new Uint8Array(0) });
    else out.push(copied(containerBytes, e));
  }
  if (!replaced) throw new ZipError(`v šabloně .f3z chybí ${ext} soubor`);
  return makeZip(out);
}

function renameDescription(json, title) {
  try {
    const d = JSON.parse(json);
    for (const g of d?.designDescription?.designGraphs || []) {
      for (const o of g.designObjects || []) {
        o.friendlyName = title;
        o.displayName = title;
        if (o.metadata && o.metadata.rootFileName) o.metadata.rootFileName = `${title}.${o.contentType || o.metadata.rootFileName.split(".").pop()}`;
      }
    }
    return JSON.stringify(d);
  } catch {
    return json;
  }
}

/**
 * Build a new .f3z from a template .f3z and the generated .sch/.brd XML. sch = null keeps the
 * template's schematic (the user drew it himself and the board was made from it).
 * @returns {Promise<Uint8Array>}
 */
export async function buildF3z(templateBytes, { sch, brd, title }) {
  const b = new Uint8Array(templateBytes);
  const out = [];
  for (const e of zipEntries(b)) {
    if (e.name.endsWith("/")) out.push({ name: e.name, data: new Uint8Array(0) });
    else if (/\.fsch$/i.test(e.name) && sch) out.push(await packed(e.name, await replaceInner(await zipRead(b, e), ".sch", sch)));
    else if (/\.fbrd$/i.test(e.name)) out.push(await packed(e.name, await replaceInner(await zipRead(b, e), ".brd", brd)));
    else if (e.name === "DesignDescription.json" && title) out.push(await packed(e.name, enc.encode(renameDescription(dec.decode(await zipRead(b, e)), title))));
    else out.push(copied(b, e));
  }
  return makeZip(out);
}
