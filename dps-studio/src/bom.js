// Bill of materials (rozpiska součástek). CSV uses ";" and a UTF-8 BOM so Czech Excel opens it.

export function buildBom(resolved) {
  const groups = new Map();
  for (const p of resolved.parts) {
    const pkg = p.pkg ? p.pkg.name : "";
    const key = [p.value, p.ds.name, p.device.name, pkg, p.lib.name].join("\u0000");
    if (!groups.has(key)) {
      groups.set(key, {
        refs: [],
        value: p.value,
        deviceset: p.ds.name,
        device: p.device.name,
        package: pkg,
        library: p.lib.name,
        description: p.ds.description,
      });
    }
    groups.get(key).refs.push(p.name);
  }
  const rows = [...groups.values()];
  for (const r of rows) r.refs.sort(naturalCompare);
  rows.sort((a, b) => naturalCompare(a.refs[0], b.refs[0]));
  return rows.map((r, i) => ({ ...r, item: i + 1, qty: r.refs.length }));
}

export function bomCsv(rows) {
  const esc = (v) => {
    const s = String(v ?? "");
    return /[";\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const head = ["Pol.", "Označení", "Počet", "Hodnota", "Součástka", "Pouzdro", "Knihovna", "Popis"];
  const lines = [head.join(";")];
  for (const r of rows) {
    lines.push([r.item, r.refs.join(", "), r.qty, r.value, r.deviceset + (r.device ? ":" + r.device : ""), r.package, r.library, r.description.slice(0, 120)].map(esc).join(";"));
  }
  return "﻿" + lines.join("\r\n") + "\r\n";
}

export function naturalCompare(a, b) {
  return String(a).localeCompare(String(b), "cs", { numeric: true, sensitivity: "base" });
}
