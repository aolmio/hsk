"use strict";
const DB = (() => {
  const NAME = "hsk_hub_data";
  const dirty = new Set();
  let db = null;
  let openP = null;
  let all = false;
  let statsDirty = false;
  let kvDirty = new Map();
  let timer = 0;
  let chain = Promise.resolve();
  const api = { ok: false, onWrite: null };
  let disabled = false;
  api.disable = () => {
    disabled = true;
    api.ok = false;
  };
  const req = r => new Promise((res, rej) => {
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
  const done = tx => new Promise((res, rej) => {
    tx.oncomplete = () => res(true);
    tx.onerror = () => rej(tx.error);
    tx.onabort = () => rej(tx.error);
  });
  api.open = () => {
    if (openP) return openP;
    openP = new Promise(resolve => {
      try {
        if (typeof indexedDB === "undefined") return resolve(false);
        const rq = indexedDB.open(NAME, 1);
        rq.onupgradeneeded = () => {
          const d = rq.result;
          if (!d.objectStoreNames.contains("srs")) d.createObjectStore("srs", { keyPath: "k" });
          if (!d.objectStoreNames.contains("kv")) d.createObjectStore("kv");
        };
        rq.onsuccess = () => {
          if (disabled) {
            try {
              rq.result.close();
            } catch (e) {}
            return resolve(false);
          }
          db = rq.result;
          db.onversionchange = () => db.close();
          api.ok = true;
          resolve(true);
        };
        rq.onerror = () => resolve(false);
        rq.onblocked = () => resolve(false);
      } catch (e) {
        resolve(false);
      }
    });
    return openP;
  };
  api.loadAll = async () => {
    if (!(await api.open())) return null;
    try {
      const tx = db.transaction(["srs", "kv"], "readonly");
      const srsStore = tx.objectStore("srs");
      const kvStore = tx.objectStore("kv");
      const [rows, keys, vals] = await Promise.all([req(srsStore.getAll()), req(kvStore.getAllKeys()), req(kvStore.getAll())]);
      const kv = {};
      keys.forEach((k, i) => (kv[k] = vals[i]));
      const srs = {};
      rows.forEach(r => {
        if (r && r.k) srs[r.k] = r;
      });
      return { srs, kv };
    } catch (e) {
      return null;
    }
  };
  api.kvGet = async key => {
    if (!(await api.open())) return null;
    try {
      const v = await req(db.transaction("kv", "readonly").objectStore("kv").get(key));
      return v === undefined ? null : v;
    } catch (e) {
      return null;
    }
  };
  api.kvSet = (key, value) => {
    kvDirty.set(key, value);
    schedule();
  };
  api.kvKeys = async prefix => {
    if (!(await api.open())) return [];
    try {
      const keys = await req(db.transaction("kv", "readonly").objectStore("kv").getAllKeys());
      return keys.filter(k => String(k).startsWith(prefix));
    } catch (e) {
      return [];
    }
  };
  api.kvDelete = async key => {
    if (!(await api.open())) return;
    try {
      const tx = db.transaction("kv", "readwrite");
      tx.objectStore("kv").delete(key);
      await done(tx);
    } catch (e) {}
  };
  api.kvPut = async (key, value) => {
    if (!(await api.open())) return false;
    try {
      const tx = db.transaction("kv", "readwrite");
      tx.objectStore("kv").put(value, key);
      await done(tx);
      return true;
    } catch (e) {
      return false;
    }
  };
  api.markSrs = keys => {
    if (keys && keys.length) keys.forEach(k => dirty.add(k));
    else all = true;
    schedule();
  };
  api.markStats = () => {
    statsDirty = true;
    schedule();
  };
  function schedule() {
    clearTimeout(timer);
    timer = setTimeout(api.flush, 350);
  }
  api.pending = () => all || statsDirty || dirty.size > 0 || kvDirty.size > 0;
  api.flush = () => {
    clearTimeout(timer);
    chain = chain.then(run).catch(() => {});
    return chain;
  };
  async function run() {
    if (!db || !api.pending()) return;
    const doAll = all;
    const keys = Array.from(dirty);
    const doStats = statsDirty;
    const kvs = kvDirty;
    all = false;
    statsDirty = false;
    kvDirty = new Map();
    dirty.clear();
    try {
      const tx = db.transaction(["srs", "kv"], "readwrite");
      const st = tx.objectStore("srs");
      const kv = tx.objectStore("kv");
      if (doAll) {
        st.clear();
        Object.keys(S.srs).forEach(k => st.put(S.srs[k]));
      } else {
        keys.forEach(k => {
          if (S.srs[k]) st.put(S.srs[k]);
          else st.delete(k);
        });
      }
      if (doStats) kv.put(S.stats, "stats");
      kvs.forEach((v, k) => kv.put(v, k));
      await done(tx);
      if (api.onWrite) api.onWrite({ srs: doAll || keys.length > 0, stats: doStats });
    } catch (e) {
      if (doAll) all = true;
      keys.forEach(k => dirty.add(k));
      if (doStats) statsDirty = true;
      kvs.forEach((v, k) => {
        if (!kvDirty.has(k)) kvDirty.set(k, v);
      });
      timer = setTimeout(api.flush, 5000);
    }
  }
  api.clearAll = async () => {
    if (!(await api.open())) return;
    try {
      const tx = db.transaction(["srs", "kv"], "readwrite");
      tx.objectStore("srs").clear();
      tx.objectStore("kv").clear();
      await done(tx);
    } catch (e) {}
  };
  if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden") api.flush();
    });
    window.addEventListener("pagehide", () => api.flush());
  }
  return api;
})();
