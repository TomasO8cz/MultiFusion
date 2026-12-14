// Minimal XML parser / serializer for EAGLE / Fusion Electronics files (.lbr, .sch, .brd).
// Zero dependencies so the same code runs in the browser and in Node tests.
//
// Element node: { name, attrs: {..} (insertion ordered), children: [node...] }
// Text node:    { text }

const ENTITIES = { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" };

export function decodeEntities(s) {
  if (s.indexOf("&") < 0) return s;
  return s.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);/g, (m, e) => {
    if (e[0] === "#") {
      const code = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : m;
    }
    return Object.prototype.hasOwnProperty.call(ENTITIES, e) ? ENTITIES[e] : m;
  });
}

export function escapeText(s) {
  return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

export function escapeAttr(s) {
  return String(s)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;")
    .replace(/\n/g, "&#10;").replace(/\r/g, "&#13;").replace(/\t/g, "&#9;");
}

export class XmlError extends Error {}

/** Parse an XML document and return its root element. */
export function parseXml(src) {
  let i = 0;
  const n = src.length;
  if (src.charCodeAt(0) === 0xfeff) i = 1;
  const root = { name: "#document", attrs: {}, children: [] };
  const stack = [root];
  const err = (msg) => {
    const line = src.slice(0, i).split("\n").length;
    throw new XmlError(`XML chyba na řádku ${line}: ${msg}`);
  };
  const nameRe = /[A-Za-z_:][-A-Za-z0-9_:.]*/y;
  const attrRe = /\s*([A-Za-z_:][-A-Za-z0-9_:.]*)\s*=\s*("([^"]*)"|'([^']*)')/y;

  while (i < n) {
    const lt = src.indexOf("<", i);
    if (lt < 0) {
      pushText(src.slice(i));
      break;
    }
    if (lt > i) pushText(src.slice(i, lt));
    i = lt;
    if (src.startsWith("<!--", i)) {
      const e = src.indexOf("-->", i + 4);
      if (e < 0) err("neukončený komentář");
      i = e + 3;
    } else if (src.startsWith("<![CDATA[", i)) {
      const e = src.indexOf("]]>", i + 9);
      if (e < 0) err("neukončená CDATA");
      top().children.push({ text: src.slice(i + 9, e) });
      i = e + 3;
    } else if (src.startsWith("<?", i)) {
      const e = src.indexOf("?>", i + 2);
      if (e < 0) err("neukončená instrukce");
      i = e + 2;
    } else if (src.startsWith("<!", i)) {
      // DOCTYPE (may contain an internal subset in [...])
      let depth = 0;
      let j = i + 2;
      for (; j < n; j++) {
        const c = src[j];
        if (c === "[") depth++;
        else if (c === "]") depth--;
        else if (c === ">" && depth <= 0) break;
      }
      i = j + 1;
    } else if (src[i + 1] === "/") {
      nameRe.lastIndex = i + 2;
      const m = nameRe.exec(src);
      if (!m) err("chybný uzavírací tag");
      const el = stack.pop();
      if (!el || el.name !== m[0]) err(`neočekávané </${m[0]}>, čekal jsem </${el ? el.name : "?"}>`);
      const gt = src.indexOf(">", nameRe.lastIndex);
      if (gt < 0) err("neukončený tag");
      i = gt + 1;
    } else {
      nameRe.lastIndex = i + 1;
      const m = nameRe.exec(src);
      if (!m) err("chybný tag");
      const el = { name: m[0], attrs: {}, children: [] };
      let j = nameRe.lastIndex;
      for (;;) {
        attrRe.lastIndex = j;
        const a = attrRe.exec(src);
        if (!a) break;
        el.attrs[a[1]] = decodeEntities(a[3] !== undefined ? a[3] : a[4]);
        j = attrRe.lastIndex;
      }
      while (j < n && /\s/.test(src[j])) j++;
      top().children.push(el);
      if (src[j] === "/" && src[j + 1] === ">") {
        i = j + 2;
      } else if (src[j] === ">") {
        stack.push(el);
        i = j + 1;
      } else {
        err(`chybný zápis atributů v <${el.name}>`);
      }
    }
  }
  if (stack.length !== 1) err(`neukončený element <${top().name}>`);
  const el = root.children.find((c) => c.name);
  if (!el) err("dokument neobsahuje žádný element");
  return el;

  function top() {
    return stack[stack.length - 1];
  }
  function pushText(t) {
    if (stack.length === 1) return; // whitespace outside the root
    top().children.push({ text: decodeEntities(t) });
  }
}

/** Serialize an element (compact: no added whitespace, keeps existing text nodes). */
export function serialize(node) {
  if (node.text !== undefined) return escapeText(node.text);
  let s = "<" + node.name;
  for (const k in node.attrs) {
    const v = node.attrs[k];
    if (v === undefined || v === null) continue;
    s += " " + k + '="' + escapeAttr(v) + '"';
  }
  if (!node.children || node.children.length === 0) return s + "/>";
  s += ">";
  for (const c of node.children) s += serialize(c);
  return s + "</" + node.name + ">";
}

/** Pretty serialization: one element per line for element-only content (EAGLE style). */
export function serializePretty(node, indent = "") {
  if (node.text !== undefined) return escapeText(node.text);
  const kids = node.children || [];
  const hasText = kids.some((c) => c.text !== undefined && c.text.trim() !== "");
  if (hasText || kids.length === 0) return indent + serialize(node);
  let s = indent + "<" + node.name;
  for (const k in node.attrs) {
    const v = node.attrs[k];
    if (v === undefined || v === null) continue;
    s += " " + k + '="' + escapeAttr(v) + '"';
  }
  s += ">\n";
  for (const c of kids) {
    if (c.text !== undefined) continue; // whitespace between elements
    s += serializePretty(c, indent) + "\n";
  }
  return s + indent + "</" + node.name + ">";
}

// ----------------------------------------------------------------------------- helpers
export function el(name, attrs = {}, children = []) {
  const a = {};
  for (const k in attrs) if (attrs[k] !== undefined && attrs[k] !== null && attrs[k] !== "") a[k] = String(attrs[k]);
  return { name, attrs: a, children };
}

export function kids(node, name) {
  if (!node || !node.children) return [];
  return node.children.filter((c) => c.name && (name === undefined || c.name === name));
}

export function kid(node, name) {
  if (!node || !node.children) return null;
  for (const c of node.children) if (c.name === name) return c;
  return null;
}

/** Follow a "a/b/c" path of first-matching children. */
export function path(node, p) {
  let cur = node;
  for (const part of p.split("/")) {
    cur = kid(cur, part);
    if (!cur) return null;
  }
  return cur;
}

export function textOf(node) {
  if (!node) return "";
  if (node.text !== undefined) return node.text;
  return (node.children || []).map(textOf).join("");
}

export function cloneNode(node) {
  if (node.text !== undefined) return { text: node.text };
  return { name: node.name, attrs: { ...node.attrs }, children: (node.children || []).map(cloneNode) };
}
