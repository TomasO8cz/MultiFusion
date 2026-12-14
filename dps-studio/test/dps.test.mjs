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
  const r = generate(read("../examples/tester_555_556.txt"), exampleLibs());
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
