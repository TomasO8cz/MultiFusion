// library.io (Autodesk's library cloud for Fusion Electronics / EAGLE): download ALL libraries of
// a managed folder ("hub") as one .zip of .lbr files, which DPS Studio then loads in one drop.
//
// library.io has no public API and its API server does not allow other sites to read it (CORS),
// so DPS Studio cannot fetch it directly. Instead this runs ON library.io as a bookmarklet, with
// the user's own signed-in session, and saves "library_io_knihovny.zip" to Downloads.
// Endpoints (same as the library.io site uses):
//   GET {api}/libraries/search?&hub=<hub>&start=<n>     -> {numberOfResults, results:[{id,name}]} (20 per page)
//   GET {api}/libraries/<id>/import/download?original=true  -> the .lbr as uploaded

/** Runs in the library.io page. Must stay self-contained (it is serialized with toString()). */
export function libraryIoDownloadAll() {
  (async () => {
    const API = "https://api.library.io/123D-Circuits";
    const m = location.pathname.match(/\/hubs\/(\d+)/);
    if (!/library\.io$/.test(location.hostname) || !m) {
      alert("Otevři library.io, přihlas se a jdi na Dashboard (seznam tvých knihoven). Pak klikni na záložku znovu.");
      return;
    }
    const hub = m[1];
    const libs = new Map();
    for (let start = 0; start < 5000; start += 20) {
      const r = await fetch(`${API}/libraries/search?&hub=${hub}&start=${start}`, { credentials: "include" });
      if (!r.ok) throw new Error(`seznam knihoven: HTTP ${r.status}`);
      const j = await r.json();
      for (const x of j.results || []) libs.set(x.id, x.name);
      if (!(j.results || []).length || start + 20 >= j.numberOfResults) break;
    }
    if (!libs.size) {
      alert("V této složce library.io nejsou žádné knihovny.");
      return;
    }
    const crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[n] = c >>> 0;
    }
    const crc32 = (d) => {
      let c = 0xffffffff;
      for (let i = 0; i < d.length; i++) c = crcTable[(c ^ d[i]) & 255] ^ (c >>> 8);
      return (c ^ 0xffffffff) >>> 0;
    };
    const u16 = (v) => [v & 255, (v >> 8) & 255];
    const u32 = (v) => [v & 255, (v >> 8) & 255, (v >> 16) & 255, (v >>> 24) & 255];
    const enc = new TextEncoder();
    const used = new Set();
    const parts = [];
    const central = [];
    let offset = 0;
    const failed = [];
    let i = 0;
    for (const [id, name] of libs) {
      document.title = `library.io → zip ${++i}/${libs.size}`;
      try {
        const r = await fetch(`${API}/libraries/${id}/import/download?original=true`, { credentials: "include" });
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        const data = new Uint8Array(await r.arrayBuffer());
        let base = String(name).replace(/[\\/:*?"<>|]/g, "_").trim() || String(id);
        while (used.has(base.toLowerCase())) base += "_";
        used.add(base.toLowerCase());
        const fn = enc.encode(`library_io/${base}.lbr`);
        const crc = crc32(data);
        const head = [...u16(20), ...u16(0x0800), ...u16(0), ...u16(0), ...u16(0x21), ...u32(crc), ...u32(data.length), ...u32(data.length), ...u16(fn.length), ...u16(0)];
        parts.push(new Uint8Array([...u32(0x04034b50), ...head]), fn, data);
        central.push(new Uint8Array([...u32(0x02014b50), ...u16(20), ...head, ...u16(0), ...u16(0), ...u16(0), ...u32(0), ...u32(offset)]), fn);
        offset += 30 + fn.length + data.length;
      } catch (e) {
        failed.push(`${name} (${e.message})`);
      }
    }
    const count = central.length / 2;
    const cdSize = central.reduce((s, b) => s + b.length, 0);
    const end = new Uint8Array([...u32(0x06054b50), ...u16(0), ...u16(0), ...u16(count), ...u16(count), ...u32(cdSize), ...u32(offset), ...u16(0)]);
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([...parts, ...central, end], { type: "application/zip" }));
    a.download = "library_io_knihovny.zip";
    document.body.appendChild(a);
    a.click();
    document.title = "library.io";
    alert(`Staženo ${count} knihoven do library_io_knihovny.zip.` + (failed.length ? `\nNepovedlo se: ${failed.join(", ")}` : "") + "\nPřetáhni ho do DPS Studia.");
  })().catch((e) => alert("Stažení z library.io selhalo: " + e.message));
}

/** The bookmarklet URL (drag the link to the bookmarks bar, click it on library.io). */
export function libraryIoBookmarklet() {
  return "javascript:" + encodeURIComponent(`(${libraryIoDownloadAll.toString()})()`);
}
