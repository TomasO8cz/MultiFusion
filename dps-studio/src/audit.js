// Library audit: finds transistors and checks that every symbol pin is wired to an existing pad of
// the package, that no pad is used twice, that all pads are used, and – for well-known types –
// that the pin order matches the datasheet. Pure functions (used by tools/audit-libraries.mjs and
// by the app's "Kontrola vývodů" button).

const NOT_TRANSISTOR = /^(CNY|PC8|4N\d|TLP|MOC|SFH|LTV|ILD|ILQ|H11|OPTO|FOTO|TCST|CQY|KB|KP)/i;
const TRANSISTOR_NAME = /^(BC|BD|BF|BS|BU|BSS|BSP|BUZ|IRF|IRL|IRLZ|TIP|2N|2SA|2SB|2SC|2SD|2SJ|2SK|KSC|KSA|KTC|KTA|KSP|MPS|PN|MJ|MJE|J\d|SS\d|ZTX|FQP|STP|STD|NDP|BCX|BCW|BCP|MMBT|PMBT|PBSS|DTC|DTA)\d|TRANZ|TRANS|MOSFET|NPN|PNP|\bFET\b|JFET|IGBT|\bT\d?\b/i;
const PINROLE = {
  B: "B", BASE: "B", C: "C", COLLECTOR: "C", E: "E", EMITTER: "E",
  G: "G", GATE: "G", D: "D", DRAIN: "D", S: "S", SOURCE: "S",
};

/** Datasheet pin order of common types in the usual through-hole packages: roles of pads 1,2,3. */
const KNOWN = [
  { re: /^(BC(237|238|239|337|338|327|328|517|546|547|548|549|550|556|557|558|559|560)|BC8(07|08|17|18|37|38|46|47|48|49|50|56|57|58))/i, pkg: /TO-?92/i, order: "CBE", note: "BC… v TO-92: C-B-E (pohled na ploché straně)" },
  { re: /^(2N(3904|3906|2222|2907|4401|4403|5088|5089))|^PN2222|^MPS(A|2)/i, pkg: /TO-?92/i, order: "EBC", note: "2N3904/2N2222… v TO-92: E-B-C" },
  { re: /^BD(135|136|137|138|139|140)/i, pkg: /TO-?126/i, order: "ECB", note: "BD135…BD140 v TO-126: E-C-B (ST, pohled na popisnou stranu)" },
  { re: /^TIP(29|30|31|32|41|42|120|121|122|125|126|127)/i, pkg: /TO-?(220|247)/i, order: "BCE", note: "TIP… v TO-220: B-C-E" },
  { re: /^(IRF|IRL|BUZ|STP|FQP|NDP)/i, pkg: /TO-?(220|247|3)/i, order: "GDS", note: "výkonový MOSFET v TO-220: G-D-S" },
  { re: /^(2N7000|BS170)/i, pkg: /TO-?92/i, order: "SGD2N7000", note: "2N7000 v TO-92: S-G-D (BS170: D-G-S)" },
];

export function isTransistor(ds) {
  if (NOT_TRANSISTOR.test(ds.name)) return false;
  if (TRANSISTOR_NAME.test(ds.name)) return true;
  const pins = new Set();
  for (const p of ds.allPins()) pins.add(String(p.pin).toUpperCase().replace(/\W/g, ""));
  const has = (...a) => a.every((x) => pins.has(x));
  return has("B", "C", "E") || has("G", "D", "S") || has("BASE", "COLLECTOR", "EMITTER");
}

/** @returns {{lib, deviceset, device, package, problems: string[], pins: string}[]} */
export function auditTransistors(libraries) {
  const out = [];
  for (const lib of libraries) {
    for (const ds of lib.devicesets.values()) {
      if (!isTransistor(ds)) continue;
      for (const dev of ds.devices) {
        const problems = [];
        const pkg = dev.package ? lib.packages.get(dev.package) : null;
        if (!dev.package) problems.push("zařízení nemá pouzdro");
        else if (!pkg) problems.push(`pouzdro „${dev.package}“ v knihovně chybí`);
        const symPins = new Set(ds.allPins().map((p) => `${p.gate}\u0000${p.pin}`));
        const wired = new Set();
        const padUse = new Map();
        for (const c of dev.connects) {
          wired.add(`${c.gate}\u0000${c.pin}`);
          if (!symPins.has(`${c.gate}\u0000${c.pin}`)) problems.push(`vývod ${c.pin} neexistuje na symbolu`);
          for (const pad of c.pads) {
            if (pkg && !pkg.pads.has(pad)) problems.push(`ploška ${pad} (vývod ${c.pin}) není v pouzdře`);
            if (padUse.has(pad) && padUse.get(pad) !== c.pin) problems.push(`ploška ${pad} je připojená na dva vývody (${padUse.get(pad)}, ${c.pin})`);
            padUse.set(pad, c.pin);
          }
        }
        for (const k of symPins) if (!wired.has(k)) problems.push(`vývod ${k.split("\u0000")[1]} není připojený na žádnou plošku`);
        // an unused pad is only suspicious when the package has as many pads as the symbol has pins
        // plus none to spare (case/tab pads of TO-3 etc. are normal)
        if (pkg && pkg.pads.size <= 3) for (const pad of pkg.pads.keys()) if (!padUse.has(pad)) problems.push(`ploška ${pad} pouzdra nemá žádný vývod`);
        if (dev.connects.length === 0) problems.push("žádné propojení vývod → ploška");
        if (!dev.package3dUrns.length) problems.push("chybí 3D model (aplikace použije vlastní vygenerovaný)");
        // datasheet order for well-known types (pads 1,2,3 -> roles)
        const role = (pad) => {
          const pin = padUse.get(pad);
          return pin ? PINROLE[String(pin).toUpperCase().replace(/\W/g, "")] || "?" : "-";
        };
        const order = ["1", "2", "3"].map(role).join("");
        const nameForCheck = `${ds.name}${dev.name}`.replace(/[*?]/g, "");
        for (const k of KNOWN) {
          if (!k.re.test(ds.name) && !k.re.test(nameForCheck)) continue;
          if (!pkg || !k.pkg.test(dev.package || "")) continue;
          if (k.order === "SGD2N7000") {
            if (!["SGD", "DGS"].includes(order) && order.length === 3 && !order.includes("?")) problems.push(`pořadí vývodů ${order} nesedí s ${k.note}`);
          } else if (order !== k.order && !order.includes("?") && !order.includes("-")) {
            problems.push(`pořadí vývodů ploška 1-2-3 = ${order.split("").join("-")}, podle katalogu má být ${k.order.split("").join("-")} (${k.note})`);
          }
          break;
        }
        out.push({ lib: lib.name, deviceset: ds.name, device: dev.name, package: dev.package || "", pins: order, problems });
      }
    }
  }
  return out;
}

export function auditSummary(rows) {
  const bad = rows.filter((r) => r.problems.some((p) => !p.startsWith("chybí 3D")));
  return { total: rows.length, bad: bad.length, no3d: rows.filter((r) => r.problems.some((p) => p.startsWith("chybí 3D"))).length, badRows: bad };
}
