// node --test test/
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { parseXml, serialize, kids, path } from "../src/xml.js";
import { loadLibraryFile, buildCatalog, searchCatalog } from "../src/library.js";
import { parseDesign } from "../src/design.js";
import { generate } from "../src/generate.js";
import { checkConsistency } from "../src/verify.js";
import { makeZip, crc32 } from "../src/zip.js";
import { buildPrompt, extractDescription } from "../src/ai.js";
import { parseRot, xform } from "../src/geometry.js";
import { zipEntries, fusionArchiveXml } from "../src/unzip.js";
import { buildF3z, inspectF3z } from "../src/f3z.js";
import { copperPdf, assemblyPdf, schematicPdf } from "../src/pdf.js";
import { routeDesign } from "../src/router.js";
import { resolveDesign } from "../src/design.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const read = (p) => readFileSync(join(HERE, p), "utf8");
const exampleLibs = () => loadLibraryFile("tester555.lbr", read("../examples/tester555.lbr")).libraries;
const multiLibs = () => loadLibraryFile("multigate.lbr", read("fixtures/multigate.lbr")).libraries;

test("xml: parse + serialize round trip keeps entities, attributes and text", () => {
  const src = `<?xml version="1.0"?><!DOCTYPE eagle SYSTEM "eagle.dtd"><a x="1 &amp; 2" y='q"'><!-- c --><b>&lt;p&gt; text</b><c/></a>`;
  const root = parseXml(src);
  assert.equal(root.attrs.x, "1 & 2");
  assert.equal(root.attrs.y, 'q"');
  assert.equal(serialize(root), `<a x="1 &amp; 2" y="q&quot;"><b>&lt;p&gt; text</b><c/></a>`);
  assert.throws(() => parseXml("<a><b></a>"), /XML chyba/);
});

test("geometry: rotations and mirror", () => {
  assert.deepEqual(xform(1, 0, "R90"), [0, 1]);
  assert.deepEqual(xform(1, 0, "MR0"), [-1, 0]);
  assert.deepEqual(parseRot("MR270"), { mirror: true, spin: false, angle: 270 });
});

test("library: loads .lbr, keeps extra layers and finds parts", () => {
  const [lib] = multiLibs();
  assert.equal(lib.name, "multigate");
  assert.equal(lib.devicesets.size, 4);
  const ds = lib.devicesets.get("LM358");
  assert.deepEqual(ds.gates.map((g) => g.name), ["A", "B", "P"]);
  assert.equal(ds.devices[0].connects.length, 8);
  assert.ok(lib.sourceLayers.some((l) => l.attrs.number === "200"));
  const cat = buildCatalog([lib]);
  assert.equal(searchCatalog(cat, "lm358")[0].ds.name, "LM358");
  assert.equal(searchCatalog(cat, "0805")[0].ds.name, "R");
});

test("library: loads libraries embedded in a schematic", () => {
  const sch = read("../examples/tester555.lbr").replace("<library>", '<library name="x">');
  const fake = sch.replace(/<library name="x">([\s\S]*)<\/library>/, '<schematic><libraries><library name="x">$1</library></libraries></schematic>');
  const r = loadLibraryFile("a.sch", fake);
  assert.equal(r.kind, "sch");
  assert.equal(r.libraries[0].name, "x");
  assert.ok(r.libraries[0].devicesets.has("NE555"));
});

test("design: parser reports errors with line numbers", () => {
  const d = parseDesign("title T\nboard 70x50\npart R1\nfoo bar\nrules width=abc");
  assert.equal(d.board.w, 70);
  assert.deepEqual(d.errors.map((e) => e.line), [3, 4, 5]);
});

test("tester NE555/556 example: generates a consistent, valid-looking design", () => {
  const r = generate(read("../examples/tester_555_556.txt"), exampleLibs(), { candidates: 1 });
  assert.deepEqual(r.errors, []);
  assert.ok(r.ok);
  assert.equal(r.design.resolved.parts.length, 22);
  assert.equal(r.design.resolved.nets.length, 16);
  assert.deepEqual(checkConsistency(r.sch, r.brd), []);
  // every part on the board, inside the outline, no overlaps
  const boxes = [];
  for (const p of r.design.resolved.parts) {
    const pl = r.placements[p.name];
    assert.ok(pl, p.name);
    const b = p.pkg.bbox.transformed(pl.rot, pl.x, pl.y);
    assert.ok(b.x1 >= 0 && b.y1 >= 0 && b.x2 <= 70 && b.y2 <= 50, `${p.name} outside the board`);
    for (const o of boxes) assert.ok(!b.overlaps(o), `${p.name} overlaps`);
    boxes.push(b);
  }
  // terminal block goes to the board edge
  const x1 = r.placements.X1;
  assert.ok(x1.x < 10, "X1 at the left edge");
  // rules in the board file
  const brd = path(parseXml(r.brd), "drawing/board");
  const params = Object.fromEntries(kids(path(brd, "designrules"), "param").map((p) => [p.attrs.name, p.attrs.value]));
  assert.equal(params.mdWireWire, "40mil");
  assert.equal(params.msWidth, "40mil");
  const pass = kids(path(brd, "autorouter/pass"), "param");
  assert.equal(pass.find((p) => p.attrs.name === "PrefDir.1").attrs.value, "0");
  // BOM groups resistors by value
  const r390 = r.bom.find((x) => x.value === "390");
  assert.deepEqual(r390.refs, ["R3", "R4", "R7", "R8"]);
  assert.ok(r.bomCsv.startsWith("﻿Pol.;Označení"));
});

test("multi-gate part, request power gate, supply symbol, SMD on bottom", () => {
  const text = `title Test
board 50x40
part X1 ARK2 9V
part IC1 LM358:N
part R1 R:0805 10k
part R2 R 1k
part GND1 GND
net VIN: X1.1 R1.1
net INP: R1.2 IC1.A.+IN IC1.B.+IN
net OUT: IC1.A.OUT IC1.A.-IN R2.1
net OUT2: IC1.7 IC1.B.-IN R2.2
net V+: X1.1 IC1.V+
`;
  const r = generate(text, multiLibs());
  assert.equal(r.ok, false);
  assert.match(r.errors[0].msg, /X1\.1 je už v síti VIN/);
  const fixed = text.replace("net V+: X1.1 IC1.V+", "net VIN: IC1.V+\nnet GND: X1.2");
  const ok = generate(fixed, multiLibs());
  assert.deepEqual(ok.errors, []);
  // supply symbol GND (sup) joins net GND; unconnected pwr pin V- gets its own net "V-" (EAGLE rule)
  const gnd = ok.design.resolved.nets.find((n) => n.name === "GND");
  assert.deepEqual(gnd.conns.map((c) => `${c.part.name}.${c.pin}`).sort(), ["GND1.GND", "X1.2"]);
  assert.ok(ok.warnings.some((w) => /IC1\.V- .*automaticky k síti V-/.test(w.msg)));
  assert.ok(ok.warnings.some((w) => /síť V- má jen jeden vývod/.test(w.msg)));
  // power gate P placed because it is connected; supply part not on the board
  assert.ok(ok.layout.instances.some((i) => i.part.name === "IC1" && i.gate === "P"));
  assert.ok(!ok.placements.GND1);
  // SMD resistor mirrored to the bottom side on a single-sided board
  assert.match(ok.placements.R1.rot, /^MR/);
  assert.deepEqual(checkConsistency(ok.sch, ok.brd), []);
  // custom layer 200 from the source library is declared
  assert.ok(ok.sch.includes('number="200" name="MyLayer"'));
});

test("design: resolving mistakes gives helpful errors", () => {
  const r = generate("board 40x30\npart R1 R:0603 1k\npart R2 NOPE\npart IC1 LM358:N\nnet A: IC1.OUT R2.1", multiLibs());
  const msgs = r.errors.map((e) => `${e.line}: ${e.msg}`).join("\n");
  assert.match(msgs, /2: R1: "R" nemá variantu "0603"/);
  assert.match(msgs, /3: součástka "NOPE" není/);
  assert.match(msgs, /5: IC1\.OUT: pin OUT je v několika hradlech \(A, B\)/);
});

test("zip: valid local headers and crc", () => {
  assert.equal(crc32(new TextEncoder().encode("123456789")), 0xcbf43926);
  const z = makeZip([{ name: "a.txt", data: "ahoj" }]);
  const dv = new DataView(z.buffer);
  assert.equal(dv.getUint32(0, true), 0x04034b50);
  assert.equal(dv.getUint32(z.length - 22, true), 0x06054b50);
});

test("ai: prompt contains the catalog, reply extraction", () => {
  const p = buildPrompt(exampleLibs(), { notes: "max 70x50" });
  assert.match(p, /\ntester555 \| NE555 \| ""=DIL8 \| piny: [A-Z ]*VCC/);
  assert.match(p, /max 70x50/);
  assert.equal(extractDescription("Tady:\n```text\npart R1 R\n```\nhotovo"), "part R1 R\n");
});

// ----------------------------------------------------------------------------- KP 1/2 (school libraries)
const schoolLibs = () => loadLibraryFile("skolni_knihovny.sch", read("fixtures/skolni_knihovny.sch")).libraries;

test("router: a hand placement (KP 1/2) is routed completely on Bottom with clean clearances", () => {
  const d = resolveDesign(parseDesign(read("../examples/semafor_kp.txt")), schoolLibs());
  assert.deepEqual(d.errors, []);
  // the placement a student made for this circuit (x, y, rot)
  const pl = {
    C1: [13.21, 3.42, "R270"], D1: [24.5, 38.22, "R180"], D2: [7.1882, 17.73, "R0"], D3: [21.6118, 17.79, "R0"],
    D4: [12.09, 29.45, "R270"], D5: [16.63, 29.55, "R90"], D6: [33.13, 17.772, "R180"], D7: [40.2688, 41.9912, "R90"],
    K1: [22.561, 4.68, "R180"], LED1: [10.075, 50.47, "R0"], LED2: [23.075, 50.07, "R0"], LED3: [36.225, 49.97, "R0"],
    R1: [4.9, 26.65, "R90"], R2: [21.65, 21.5, "R0"], R3: [33.69, 26.942, "R90"], R4: [40.0188, 16.85, "R90"],
    R5: [40.0188, 30.4388, "R270"], R6: [33.92, 40.15, "R270"], R7: [17.15, 43.92, "R180"], R8: [7.0612, 38.085, "R180"],
    T1: [31.21, 3.8782, "R0"], T2: [37.3518, 3.7782, "R0"], T3: [27.24, 43.89, "R180"],
  };
  const placements = Object.fromEntries(Object.entries(pl).map(([k, [x, y, rot]]) => [k, { x, y, rot }]));
  const r = routeDesign(d, placements, d.rules, { tries: 2, iterations: 20 });
  assert.deepEqual(r.drc, []);
  for (const w of r.wires) assert.ok(Math.abs(w.a[0] - w.b[0]) + Math.abs(w.a[1] - w.b[1]) > 0);
  assert.equal(r.unrouted, 0);
  assert.equal(r.jumpers.length, 0);
});

test("KP 1/2 example: author text, dimensions and routed tracks end up in the board", () => {
  const r = generate(read("../examples/semafor_kp.txt"), schoolLibs(), { candidates: 1 });
  assert.ok(r.ok, JSON.stringify(r.errors));
  assert.equal(r.design.author, "Tomáš Řezanina");
  const brd = parseXml(r.brd);
  const plain = path(brd, "drawing/board/plain");
  const t = kids(plain, "text").find((x) => x.children[0]?.text === "Tomáš Řezanina");
  assert.ok(t && t.attrs.layer === "20", "author text on layer 20");
  const dims = kids(plain, "dimension");
  assert.ok(dims.length >= 5, "board size + LED chain + row distance");
  assert.ok(dims.some((x) => x.attrs.dtype === "horizontal" && Math.abs(parseFloat(x.attrs.x2) - 45) < 1e-6), "overall width");
  const wires = kids(path(brd, "drawing/board/signals"), "signal").flatMap((s) => kids(s, "wire"));
  assert.ok(wires.filter((w) => w.attrs.layer === "16").length > 20, "tracks on Bottom");
  assert.ok(wires.every((w) => w.attrs.layer === "16" || w.attrs.layer === "1"), "only Bottom tracks and Top jumpers");
  assert.deepEqual(checkConsistency(r.sch, r.brd), []);
  // the missing connections are exactly what the router reported
  assert.equal(r.missing.length, r.routing.unrouted);
});

test("pdf: the three prints are valid PDF files with Czech text", () => {
  const r = generate(read("../examples/semafor_kp.txt"), schoolLibs(), { route: false });
  const date = new Date(2026, 11, 14, 9, 5);
  const cu = new TextDecoder("latin1").decode(copperPdf(r.brd, { label: "Kód č.1", date }));
  assert.ok(cu.startsWith("%PDF-1.4"));
  assert.match(cu, /\(14\.12\.2026 09:05 mirrored K\\\d{3}d \\\d{3}\.1\) Tj/, "caption: date, mirror flag, Czech letters as octal codes");
  assert.ok(cu.includes("/oacute") && cu.includes("/ccaron"), "custom encoding has the Czech glyphs");
  assert.match(cu, /startxref\n\d+\n%%EOF\n$/);
  // xref offsets point at objects
  const xref = parseInt(cu.match(/startxref\n(\d+)/)[1], 10);
  assert.ok(cu.slice(xref).startsWith("xref"));
  for (const pdf of [assemblyPdf(r.brd, { date }), schematicPdf(r.sch, { date })]) {
    const s = new TextDecoder("latin1").decode(pdf);
    assert.ok(s.startsWith("%PDF-1.4") && s.endsWith("%%EOF\n"));
    assert.match(s, /\/MediaBox \[0 0 (595\.276 841\.89|841\.89 595\.276)\]/);
  }
});

test("f3z: a template project gets the generated schematic and board, the rest is kept", async () => {
  const inner = (ext, txt) => makeZip([
    { name: "Manifest.dat", data: "m" },
    { name: `Doc Asset[Active]/electron.BlobParts/ExtFile.1234.${ext}`, data: txt },
    { name: "Doc Asset[Active]/Previews/small.png", data: new Uint8Array([1, 2, 3]) },
  ]);
  const tpl = makeZip([
    { name: "Manifest.json", data: '{"root":"p.fprj"}' },
    { name: "p.fprj", data: new Uint8Array([9, 9]) },
    { name: "s.fsch", data: inner("sch", "<old-sch/>") },
    { name: "b.fbrd", data: inner("brd", "<old-brd/>") },
    { name: "DesignDescription.json", data: JSON.stringify({ designDescription: { designGraphs: [{ designObjects: [{ contentType: "fprj", friendlyName: "Old", displayName: "Old", metadata: { rootFileName: "Old.fprj" } }] }] } }) },
  ]);
  const info = await inspectF3z(tpl);
  assert.ok(info.ok);
  assert.equal(info.name, "Old");
  const out = await buildF3z(tpl, { sch: "<eagle>new sch</eagle>", brd: "<eagle>new brd</eagle>", title: "KP 3" });
  const docs = await fusionArchiveXml(out);
  assert.deepEqual(docs.map((d) => [d.name, d.text]), [["ExtFile.1234.sch", "<eagle>new sch</eagle>"], ["ExtFile.1234.brd", "<eagle>new brd</eagle>"]]);
  assert.deepEqual(zipEntries(out).map((e) => e.name), ["Manifest.json", "p.fprj", "s.fsch", "b.fbrd", "DesignDescription.json"]);
  const dd = await fusionArchiveXml(out); // still readable
  assert.equal(dd.length, 2);
});

test("own schematic: parts and nets come from a drawn schematic, which stays the .sch output", async () => {
  const { schematicToDesign, hasDrawnSchematic } = await import("../src/fromsch.js");
  // a drawn schematic: the generated KP 1/2 schematic plays the user's drawing
  const base = generate(read("../examples/semafor_kp.txt"), schoolLibs(), { route: false });
  assert.ok(hasDrawnSchematic(base.sch));
  assert.ok(!hasDrawnSchematic(read("fixtures/skolni_knihovny.sch")));
  const d = schematicToDesign(base.sch, "moje.f3z", { board: "45x55", author: "Novak_ME3A" });
  assert.equal(d.parts, 23);
  const libs = loadLibraryFile("moje.f3z", base.sch).libraries;
  const r = generate(d.text, libs, { schematics: new Map([["moje.f3z", base.sch]]), candidates: 1 });
  assert.ok(r.ok, JSON.stringify(r.errors));
  assert.equal(r.sch, base.sch, "schematic kept byte for byte");
  assert.deepEqual(checkConsistency(r.sch, r.brd), []);
  const missing = generate(d.text, libs, { route: false });
  assert.ok(missing.errors.some((e) => /není nahrané/.test(e.msg)));
});

// ---------------------------------------------------------------------------- library.io
import { libraryIoBookmarklet } from "../src/libraryio.js";

test("library.io names: lib=#PaJa_10 is not a comment, quoted names with spaces work", () => {
  const d = parseDesign(`part X1 ARK500/2 9V lib=#PaJa_10   # svorkovnice\npart R1 R 1k lib="! Rezistory"\n# celý řádek je komentář\nnet A: X1.1 R1.1 // poznámka`);
  assert.deepEqual(d.errors, []);
  assert.equal(d.parts[0].lib, "#PaJa_10");
  assert.equal(d.parts[0].value, "9V");
  assert.equal(d.parts[1].lib, "! Rezistory");
  assert.deepEqual(d.nets[0].refs.map((r) => r.ref), ["X1.1", "R1.1"]);
});

test("a plain .zip of .lbr files (library.io download) loads every library", async () => {
  const lbr = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "fixtures/multigate.lbr"), "utf8");
  const zip = makeZip([
    { name: "library_io/#PaJa_10.lbr", data: lbr },
    { name: "library_io/! Rezistory.lbr", data: lbr },
  ]);
  const docs = await fusionArchiveXml(zip);
  assert.deepEqual(docs.map((d) => d.name), ["#PaJa_10.lbr", "! Rezistory.lbr"]);
  for (const d of docs) assert.ok(loadLibraryFile(d.name, d.text).libraries.length >= 1);
});

test("library.io bookmarklet is valid JavaScript", () => {
  const url = libraryIoBookmarklet();
  assert.ok(url.startsWith("javascript:"));
  assert.doesNotThrow(() => new Function(decodeURIComponent(url.slice("javascript:".length))));
});

// ---------------------------------------------------------------------------- board quality
test("generate: bottomOnly gives no Top jumpers, holes stay free, labels are smashed and apart", () => {
  const holes = [{ x: 4, y: 4, d: 3.2 }, { x: 41, y: 51, d: 3.2 }];
  const r = generate(read("../examples/semafor_kp.txt"), schoolLibs(), { attempts: 4, bottomOnly: true, holes, candidates: 1 });
  assert.ok(r.ok, JSON.stringify(r.errors));
  assert.equal(r.routing.jumpers.length, 0);
  const brd = parseXml(r.brd);
  assert.equal(kids(path(brd, "drawing/board/plain"), "hole").length, 2);
  for (const p of r.design.resolved.parts) {
    const pl = r.placements[p.name];
    const b = p.pkg.bbox.transformed(pl.rot, pl.x, pl.y);
    for (const h of holes) assert.ok(!(h.x > b.x1 - 1.6 && h.x < b.x2 + 1.6 && h.y > b.y1 - 1.6 && h.y < b.y2 + 1.6), `${p.name} on a hole`);
  }
  const els = kids(path(brd, "drawing/board/elements"), "element");
  assert.ok(els.every((e) => e.attrs.smashed === "yes" && kids(e, "attribute").some((a) => a.attrs.name === "NAME")));
  // no two labels on top of each other
  const boxes = [...r.labels.values()].flatMap((l) => Object.values(l)).map((t) => [t.x, t.y]);
  for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) assert.ok(Math.hypot(boxes[i][0] - boxes[j][0], boxes[i][1] - boxes[j][1]) > 0.5);
});

test("router: tracks run horizontal/vertical, a jumper's ends are never under a part", () => {
  const r = generate(read("../examples/semafor_kp.txt"), schoolLibs(), { attempts: 4, candidates: 1 });
  const diag = r.routing.wires.filter((w) => Math.abs(w.a[0] - w.b[0]) > 0.01 && Math.abs(w.a[1] - w.b[1]) > 0.01);
  const len = (w) => Math.hypot(w.b[0] - w.a[0], w.b[1] - w.a[1]);
  const total = r.routing.wires.reduce((s, w) => s + len(w), 0);
  assert.ok(diag.reduce((s, w) => s + len(w), 0) < total * 0.25, "mostly orthogonal tracks");
  for (const j of r.routing.jumpers) {
    for (const p of r.design.resolved.parts) {
      const pl = r.placements[p.name];
      const b = p.pkg.bbox.transformed(pl.rot, pl.x, pl.y);
      for (const [x, y] of [j.a, j.b]) assert.ok(!(x > b.x1 && x < b.x2 && y > b.y1 && y < b.y2), `jumper end under ${p.name}`);
    }
  }
});
