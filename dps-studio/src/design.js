// Circuit description ("zapojení") -> resolved design bound to real library parts.
//
// Text format (one statement per line, # at the start of a word starts a comment):
//
//   title Tester NE555 a NE556
//   author Novak_ME3A                   # name + class, printed on the board like the school wants
//   board 70x50                         # board size in mm (school max size)
//   rules width=40mil clearance=40mil   # optional, school defaults otherwise
//   part R1  R-EU_:0207/10  1k          # part <NAME> <deviceset>[:<device or package>] [value] [lib=..] [tech=..] [at=x,y,R90] [edge]
//   part IO1 NE555:DIL8     lib=linear
//   net VCC: R1.1 IO1.VCC IO1.4         # PART.PIN, PART.GATE.PIN or PART.<pad number>
//   schema "KP.f3z"                     # parts/nets come from this drawn schematic, kept as the .sch
//
// Pins are symbol pin names; a pad number of the footprint works too. "GND" matches GND@1, GND@2 ...

import { MIL } from "./geometry.js";

export const SCHOOL_RULES = Object.freeze({
  widthMil: 40, // track width
  clearanceMil: 40, // copper clearance
  drillMinMil: 24,
  gapMm: 1.5, // min. space between parts when auto-placing
  edgeMm: 2.0, // keep parts this far from the board edge
  singleSided: true, // Bottom copper only, Top = straight wire jumpers
});

const EDGE_PREFIXES = /^(X|J|K|CON|SV|ARK|SVORKA|KON)\d*$/i;

export function tokenize(line) {
  const out = [];
  // a token is a run of unquoted and quoted pieces: "a b", lib="! Rezistory", 'x'
  const re = /(?:[^\s"']+|"[^"]*"|'[^']*')+/g;
  let m;
  while ((m = re.exec(line))) out.push(m[0].replace(/"([^"]*)"|'([^']*)'/g, (_, a, b) => (a !== undefined ? a : b)));
  return out;
}

function stripComment(line) {
  let q = null;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) {
      if (c === q) q = null;
    } else if (c === '"' || c === "'") q = c;
    // "#" starts a comment only at the start of a word, so lib=#PaJa_10 (library.io names) still works
    else if ((c === "#" || (c === "/" && line[i + 1] === "/")) && (i === 0 || /\s/.test(line[i - 1]))) return line.slice(0, i);
  }
  return line;
}

function parseLength(v, unitDefault) {
  const m = /^(-?[0-9]*[.,]?[0-9]+)\s*(mm|mil|in|inch)?$/i.exec(String(v).trim());
  if (!m) return NaN;
  const x = parseFloat(m[1].replace(",", "."));
  const u = (m[2] || unitDefault).toLowerCase();
  if (u === "mm") return x;
  if (u === "mil") return x * MIL;
  return x * 25.4;
}

/** Parse the text into an unresolved design. */
export function parseDesign(text) {
  const d = {
    title: "",
    author: "", // "Příjmení_TŘÍDA" – written on the board (copper side) and the schematic
    schematic: "", // file of the user's own schematic: used as the .sch output instead of a generated one
    board: { w: 70, h: 50, explicit: false },
    holes: [], // {x, y, d} mounting / extra holes (mm); tracks and parts keep away from them
    rules: { ...SCHOOL_RULES },
    parts: [],
    nets: [],
    errors: [],
    warnings: [],
  };
  const netIndex = new Map();
  const lines = String(text || "").split(/\r?\n/);
  lines.forEach((raw, idx) => {
    const line = idx + 1;
    const s = stripComment(raw).trim();
    if (!s) return;
    const kw = s.split(/\s+/)[0].toLowerCase();
    const rest = s.slice(s.indexOf(kw) + kw.length).trim();
    try {
      if (kw === "title" || kw === "název" || kw === "nazev") {
        d.title = rest.replace(/^"(.*)"$/, "$1");
      } else if (/^(schema|schéma|schematic)$/.test(kw)) {
        d.schematic = rest.replace(/^"(.*)"$/, "$1");
      } else if (/^(author|autor|jmeno|jméno|podpis)$/.test(kw)) {
        d.author = rest.replace(/^"(.*)"$/, "$1");
      } else if (kw === "board" || kw === "deska") {
        const m = /^([0-9.,]+)\s*[x×*]\s*([0-9.,]+)\s*(mm)?$/i.exec(rest);
        if (!m) throw new Error('rozměr desky zapiš jako "board 70x50"');
        d.board = { w: parseFloat(m[1].replace(",", ".")), h: parseFloat(m[2].replace(",", ".")), explicit: true };
      } else if (kw === "hole" || kw === "dira" || kw === "díra") {
        // hole 5,5 3.2   (x,y in mm from the lower left corner, diameter in mm)
        const m = rest.match(/^(-?[\d.,]+)\s*[,; ]\s*(-?[\d.,]+)\s+([\d.,]+)\s*(?:mm)?$/i);
        if (!m) throw new Error('otvor zapiš jako "hole 5,5 3.2" (x,y v mm a průměr v mm)');
        const f = (v) => parseFloat(v.replace(",", "."));
        d.holes.push({ x: f(m[1]), y: f(m[2]), d: f(m[3]) });
      } else if (kw === "rules" || kw === "pravidla") {
        for (const t of tokenize(rest)) {
          if (/^(school|skola|škola)$/i.test(t)) {
            Object.assign(d.rules, SCHOOL_RULES);
            continue;
          }
          const [k, v] = t.split("=");
          const key = k.toLowerCase();
          if (key === "width" || key === "sirka" || key === "šířka") d.rules.widthMil = parseLength(v, "mil") / MIL;
          else if (key === "clearance" || key === "mezera" || key === "izolace") d.rules.clearanceMil = parseLength(v, "mil") / MIL;
          else if (key === "gap" || key === "rozestup") d.rules.gapMm = parseLength(v, "mm");
          else if (key === "edge" || key === "okraj") d.rules.edgeMm = parseLength(v, "mm");
          else if (key === "drill" || key === "vrtani") d.rules.drillMinMil = parseLength(v, "mil") / MIL;
          else if (key === "sides" || key === "strany") d.rules.singleSided = String(v) === "1";
          else throw new Error(`neznámé pravidlo "${k}"`);
        }
        for (const k of ["widthMil", "clearanceMil", "gapMm", "edgeMm", "drillMinMil"]) {
          if (!Number.isFinite(d.rules[k])) throw new Error(`chybná hodnota pravidla ${k}`);
        }
      } else if (kw === "part" || kw === "soucastka" || kw === "součástka") {
        d.parts.push(parsePart(tokenize(rest), line));
      } else if (kw === "net" || kw === "sit" || kw === "síť") {
        const m = /^("[^"]+"|[^\s:=]+)\s*[:=]?\s*(.*)$/.exec(rest);
        if (!m) throw new Error('síť zapiš jako "net VCC: R1.1 IO1.8"');
        const name = normName(m[1].replace(/"/g, ""));
        let net = netIndex.get(name);
        if (!net) {
          net = { name, refs: [], line };
          netIndex.set(name, net);
          d.nets.push(net);
        }
        for (const t of tokenize(m[2])) net.refs.push({ ref: t, line });
      } else {
        throw new Error(`neznámý příkaz "${kw}" (povolené: title, author, board, hole, rules, part, net, schema)`);
      }
    } catch (e) {
      d.errors.push({ line, msg: e.message });
    }
  });
  return d;
}

function normName(s) {
  return String(s).trim().replace(/\s+/g, "_").toUpperCase();
}

function parsePart(toks, line) {
  if (toks.length < 2) throw new Error('součástku zapiš jako "part R1 R-EU_:0207/10 1k"');
  const p = { name: normName(toks[0]), spec: toks[1], value: null, lib: null, tech: null, at: null, edge: false, line };
  const ci = p.spec.indexOf(":");
  p.deviceset = ci >= 0 ? p.spec.slice(0, ci) : p.spec;
  p.device = ci >= 0 ? p.spec.slice(ci + 1).replace(/^"(.*)"$/, "$1") : null;
  for (const t of toks.slice(2)) {
    const eq = t.indexOf("=");
    const k = eq > 0 ? t.slice(0, eq).toLowerCase() : "";
    const v = eq > 0 ? t.slice(eq + 1) : "";
    if (k === "lib" || k === "knihovna") p.lib = v;
    else if (k === "tech") p.tech = v;
    else if (k === "value" || k === "hodnota") p.value = v;
    else if (k === "at" || k === "pozice") {
      const a = v.split(",");
      const x = parseFloat(a[0]);
      const y = parseFloat(a[1]);
      const rot = (a[2] || "R0").toUpperCase();
      if (!Number.isFinite(x) || !Number.isFinite(y) || !/^M?R(0|90|180|270)$/.test(rot)) {
        throw new Error(`chybná pozice "${v}" (např. at=10,20,R90)`);
      }
      p.at = { x, y, rot };
    } else if (/^(edge|okraj)$/i.test(t)) p.edge = true;
    else if (p.value === null) p.value = t;
    else throw new Error(`nadbytečný údaj "${t}" u ${p.name}`);
  }
  return p;
}

// ----------------------------------------------------------------------------- resolution
/**
 * Bind a parsed design to library parts. `libraries` is an array of Library objects.
 * Returns the same design object, extended with resolved parts/nets and errors/warnings.
 */
export function resolveDesign(design, libraries) {
  const d = design;
  const byName = new Map();
  const resolvedParts = [];
  for (const p of d.parts) {
    if (byName.has(p.name)) {
      d.errors.push({ line: p.line, msg: `součástka ${p.name} je definovaná dvakrát` });
      continue;
    }
    try {
      const r = resolvePart(p, libraries, d.warnings);
      byName.set(p.name, r);
      resolvedParts.push(r);
    } catch (e) {
      d.errors.push({ line: p.line, msg: e.message });
    }
  }

  const pinNet = new Map(); // "PART\u0000GATE\u0000PIN" -> net name
  const nets = [];
  for (const n of d.nets) {
    const conns = [];
    for (const { ref, line } of n.refs) {
      try {
        for (const c of resolvePinRef(ref, byName)) {
          const key = `${c.part.name}\u0000${c.gate}\u0000${c.pin}`;
          const prev = pinNet.get(key);
          if (prev && prev !== n.name) throw new Error(`${ref} je už v síti ${prev}`);
          if (prev === n.name) continue;
          pinNet.set(key, n.name);
          conns.push({ part: c.part, gate: c.gate, pin: c.pin, line });
        }
      } catch (e) {
        d.errors.push({ line, msg: e.message });
      }
    }
    nets.push({ name: n.name, conns, line: n.line });
  }

  // implicit connections: supply ("sup") and power ("pwr") pins join the net with their name
  const netByName = new Map(nets.map((n) => [n.name, n]));
  for (const p of resolvedParts) {
    for (const { gate, pin, direction } of p.ds.allPins()) {
      const key = `${p.name}\u0000${gate}\u0000${pin}`;
      if (pinNet.has(key)) {
        if (direction === "sup" && pinNet.get(key) !== baseName(pin)) {
          d.warnings.push({ line: p.line, msg: `napájecí značka ${p.name} (${baseName(pin)}) je v síti ${pinNet.get(key)} – Fusion síť přejmenuje` });
        }
        continue;
      }
      if (direction === "pwr" || direction === "sup") {
        const name = normName(baseName(pin));
        let net = netByName.get(name);
        if (!net) {
          net = { name, conns: [], line: p.line, implicit: true };
          netByName.set(name, net);
          nets.push(net);
        }
        net.conns.push({ part: p, gate, pin, implicit: true });
        pinNet.set(key, name);
        if (direction === "pwr") {
          d.warnings.push({ line: p.line, msg: `${p.name}.${pin} (napájecí pin) připojen automaticky k síti ${name}` });
        }
      }
    }
  }

  // diagnostics
  for (const n of nets) {
    const padCount = n.conns.reduce((s, c) => s + padsOf(c.part, c.gate, c.pin).length, 0);
    if (n.conns.length === 1) d.warnings.push({ line: n.line, msg: `síť ${n.name} má jen jeden vývod (${n.conns[0].part.name}.${n.conns[0].pin})` });
    else if (n.conns.length > 1 && padCount === 0) d.warnings.push({ line: n.line, msg: `síť ${n.name} nemá žádnou plošku na desce` });
  }
  for (const p of resolvedParts) {
    const free = p.ds.allPins().filter(({ gate, pin }) => !pinNet.has(`${p.name}\u0000${gate}\u0000${pin}`) && padsOf(p, gate, pin).length);
    if (free.length) {
      const multi = p.ds.gates.length > 1;
      d.warnings.push({ line: p.line, msg: `${p.name}: nezapojené vývody ${free.map((f) => (multi ? `${f.gate}.${f.pin}` : f.pin)).join(", ")}` });
    }
  }
  if (!d.board.explicit) d.warnings.push({ line: 0, msg: `chybí "board ŠxV" – použita deska ${d.board.w} × ${d.board.h} mm` });

  d.resolved = { parts: resolvedParts, nets: nets.filter((n) => n.conns.length), byName };
  return d;
}

function baseName(pin) {
  const i = pin.indexOf("@");
  return i > 0 ? pin.slice(0, i) : pin;
}

function libMatches(lib, want) {
  if (!want) return true;
  const w = want.toLowerCase();
  const fileBase = lib.fileName.replace(/^.*[\\/]/, "").replace(/\.[^.]*$/, "").toLowerCase();
  return lib.name.toLowerCase() === w || fileBase === w;
}

export function resolvePart(p, libraries, warnings = []) {
  const libs = libraries.filter((l) => libMatches(l, p.lib));
  if (p.lib && !libs.length) throw new Error(`knihovna "${p.lib}" není nahraná`);
  let hits = [];
  for (const l of libs) if (l.devicesets.has(p.deviceset)) hits.push(l.devicesets.get(p.deviceset));
  if (!hits.length) {
    const lc = p.deviceset.toLowerCase();
    for (const l of libs) for (const ds of l.devicesets.values()) if (ds.name.toLowerCase() === lc) hits.push(ds);
  }
  if (!hits.length) throw new Error(`součástka "${p.deviceset}" není v nahraných knihovnách${p.lib ? ` (${p.lib})` : ""} – najdi ji v hledání vlevo`);
  // identical copies (same library loaded twice, e.g. from .lbr and a .sch) are not ambiguous
  const libNames = [...new Set(hits.map((h) => h.lib.name))];
  const ds = hits[0];
  if (libNames.length > 1) {
    warnings.push({ line: p.line, msg: `${p.name}: "${p.deviceset}" je v knihovnách ${libNames.join(", ")} – použita ${ds.lib.name} (upřesni lib=…)` });
  }
  let device = null;
  if (p.device !== null) {
    device = ds.devices.find((x) => x.name === p.device)
      || ds.devices.find((x) => x.name.toLowerCase() === p.device.toLowerCase())
      || ds.devices.find((x) => (x.package || "").toLowerCase() === p.device.toLowerCase());
    if (!device) {
      throw new Error(`${p.name}: "${ds.name}" nemá variantu "${p.device}" (má: ${ds.devices.map((x) => x.name || '""').join(", ")})`);
    }
  } else if (ds.devices.length === 1) {
    device = ds.devices[0];
  } else {
    device = ds.devices.find((x) => x.package) || ds.devices[0];
    warnings.push({
      line: p.line,
      msg: `${p.name}: "${ds.name}" má víc pouzder (${ds.devices.map((x) => x.name || '""').join(", ")}) – použito "${device.name}"; zapiš ${ds.name}:<pouzdro>`,
    });
  }
  let technology = device.technologies[0];
  if (p.tech !== null) {
    if (!device.technologies.includes(p.tech)) {
      throw new Error(`${p.name}: technologie "${p.tech}" neexistuje (má: ${device.technologies.join(", ")})`);
    }
    technology = p.tech;
  }
  const pkg = device.package ? ds.lib.packages.get(device.package) : null;
  if (device.package && !pkg) throw new Error(`${p.name}: knihovna neobsahuje pouzdro ${device.package}`);
  let value = p.value;
  // A part without a user value still accepts an explicit one (Fusion asks "change anyway?",
  // the school designs do it, e.g. a zener "BZX85/10V"); the value is then written explicitly.
  const valueForced = !ds.uservalue && !!value && value !== ds.fullName(device.name, technology);
  if (!value) value = ds.fullName(device.name, technology);
  for (const g of ds.gates) {
    if (!ds.lib.symbols.get(g.symbol)) throw new Error(`${p.name}: knihovna neobsahuje značku ${g.symbol}`);
  }
  const edge = p.edge || (!p.at && EDGE_PREFIXES.test(p.name.replace(/\d+$/, "")) && pkg && pkg.pads.size <= 6);
  return { name: p.name, line: p.line, lib: ds.lib, ds, device, technology, value, valueForced, pkg, at: p.at, edge };
}

/** Resolve "PART.PIN" / "PART.GATE.PIN" / "PART.PAD" to [{part, gate, pin}]. */
export function resolvePinRef(ref, byName) {
  const dot = ref.indexOf(".");
  if (dot <= 0) throw new Error(`"${ref}" – čekám PART.PIN (např. R1.1)`);
  const partName = ref.slice(0, dot).toUpperCase();
  const rest = ref.slice(dot + 1);
  const part = byName.get(partName);
  if (!part) throw new Error(`${ref}: součástka ${partName} není definovaná (nebo má chybu)`);
  const pins = part.ds.allPins();
  // GATE.PIN
  const d2 = rest.indexOf(".");
  if (d2 > 0) {
    const g = rest.slice(0, d2);
    const pn = rest.slice(d2 + 1);
    const hit = pins.filter((x) => x.gate === g && x.pin === pn);
    if (hit.length) return hit.map((h) => ({ part, gate: h.gate, pin: h.pin }));
  }
  let hit = pins.filter((x) => x.pin === rest);
  if (!hit.length) hit = pins.filter((x) => x.pin.toLowerCase() === rest.toLowerCase());
  if (hit.length > 1) {
    throw new Error(`${ref}: pin ${rest} je v několika hradlech (${hit.map((h) => h.gate).join(", ")}) – zapiš ${partName}.<hradlo>.${rest}`);
  }
  if (!hit.length) hit = pins.filter((x) => baseName(x.pin).toLowerCase() === rest.toLowerCase());
  if (!hit.length) {
    // pad number of the footprint
    const c = part.device.connects.find((x) => x.pads.includes(rest));
    if (c) hit = [{ gate: c.gate, pin: c.pin }];
  }
  if (!hit.length) {
    const names = pins.map((x) => x.pin);
    throw new Error(`${ref}: ${partName} (${part.ds.name}) nemá pin "${rest}" – piny: ${names.slice(0, 40).join(", ")}${names.length > 40 ? " …" : ""}`);
  }
  return hit.map((h) => ({ part, gate: h.gate, pin: h.pin }));
}

export function padsOf(part, gate, pin) {
  const c = part.device.connects.find((x) => x.gate === gate && x.pin === pin);
  return c ? c.pads : [];
}

/** Next free part name for a prefix (R -> R1, R2, ...). */
export function nextPartName(text, prefix) {
  const used = new Set();
  const re = /^\s*part\s+(\S+)/gim;
  let m;
  while ((m = re.exec(text))) used.add(m[1].toUpperCase());
  const p = (prefix || "U").toUpperCase();
  for (let i = 1; ; i++) if (!used.has(p + i)) return p + i;
}
