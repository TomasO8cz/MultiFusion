// Persistence in the browser: uploaded libraries in IndexedDB (they can be large),
// the description and settings in localStorage. Nothing leaves the computer.

const DB = "dps-studio";
const STORE = "libs";

function open() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") return reject(new Error("IndexedDB není k dispozici"));
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: "fileName" });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function tx(mode, fn) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const t = db.transaction(STORE, mode);
    const st = t.objectStore(STORE);
    const res = fn(st);
    t.oncomplete = () => resolve(res && "result" in res ? res.result : undefined);
    t.onerror = () => reject(t.error);
  });
}

export async function listStoredLibs() {
  try {
    return (await tx("readonly", (st) => st.getAll())) || [];
  } catch {
    return [];
  }
}

export async function putStoredLib(fileName, text) {
  try {
    await tx("readwrite", (st) => st.put({ fileName, text, added: Date.now() }));
  } catch {
    /* private mode etc. – libraries stay for this session only */
  }
}

export async function deleteStoredLib(fileName) {
  try {
    await tx("readwrite", (st) => st.delete(fileName));
  } catch {
    /* ignore */
  }
}

export function getSetting(key, def = null) {
  try {
    const v = localStorage.getItem("dps." + key);
    return v === null ? def : v;
  } catch {
    return def;
  }
}

export function setSetting(key, value) {
  try {
    if (value === null || value === undefined) localStorage.removeItem("dps." + key);
    else localStorage.setItem("dps." + key, value);
  } catch {
    /* ignore */
  }
}
