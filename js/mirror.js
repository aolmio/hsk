"use strict";
const Mirror = (() => {
  const PREFIX = "hsk-hub-ds-";
  const PART = 3 * 1024 * 1024;
  const STROKE_RE = /hanzi-writer-data@[^/]+\/([^/]+)\.json$/;
  const api = {};
  let index = null;
  let running = false;
  let strokeMap = null;
  const pending = [];
  let draining = false;

  const setMsg = t => {
    const el = $("#mir-status");
    if (el) el.textContent = t;
  };
  function h64(s) {
    let a = 2166136261;
    let b = 5381;
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      a = Math.imul(a ^ c, 16777619);
      b = Math.imul(b, 33) ^ c;
    }
    return (a >>> 0).toString(16).padStart(8, "0") + (b >>> 0).toString(16).padStart(8, "0");
  }
  const baseOf = url => "u-" + h64(url);
  const labelOf = url => {
    try {
      const u = new URL(url);
      const tail = decodeURIComponent(u.pathname.split("/").filter(Boolean).slice(-2).join("/"));
      return (u.hostname.replace(/^raw\.githubusercontent\.com$/, "github").replace(/^cdn\.jsdelivr\.net$/, "jsdelivr") + " " + tail).slice(0, 100);
    } catch (e) {
      return url.slice(0, 100);
    }
  };
  async function gzip(text) {
    if (typeof CompressionStream === "undefined") return { bytes: new TextEncoder().encode(text), enc: "raw" };
    const stream = new Blob([text]).stream().pipeThrough(new CompressionStream("gzip"));
    return { bytes: new Uint8Array(await new Response(stream).arrayBuffer()), enc: "gz" };
  }
  async function gunzip(bytes, enc) {
    if (enc === "raw") return new TextDecoder().decode(bytes);
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
    return new Response(stream).text();
  }

  async function loadIndex(force) {
    if (index && !force) return index;
    const files = await Sync.drive.list(`name contains '${PREFIX}' and trashed = false`);
    const map = new Map();
    const seen = new Set();
    for (const f of files) {
      if (seen.has(f.name)) {
        await Sync.drive.remove(f.id).catch(() => {});
        continue;
      }
      seen.add(f.name);
      const m = /^hsk-hub-ds-(.+?)\.(\d+)of(\d+)\.(gz|raw)$/.exec(f.name);
      if (!m) continue;
      const e = map.get(m[1]) || { base: m[1], n: Number(m[3]), enc: m[4], parts: [], size: 0 };
      e.parts[Number(m[2]) - 1] = { id: f.id, size: Number(f.size) || 0 };
      e.size += Number(f.size) || 0;
      map.set(m[1], e);
    }
    map.forEach((e, k) => {
      if (e.parts.length !== e.n || e.parts.some(p => !p)) map.delete(k);
    });
    index = map;
    return index;
  }

  async function put(base, label, obj, force) {
    const idx = await loadIndex();
    const have = idx.get(base);
    if (have && !force) return "exists";
    const { bytes, enc } = await gzip(JSON.stringify(obj));
    const n = Math.max(1, Math.ceil(bytes.length / PART));
    const parts = [];
    for (let i = 0; i < n; i++) {
      const chunk = bytes.slice(i * PART, (i + 1) * PART);
      const name = `${PREFIX}${base}.${i + 1}of${n}.${enc}`;
      const props = { l: label.slice(0, 100), k: "ds" };
      const prev = have && have.n === n && have.enc === enc ? have.parts[i] : null;
      if (prev) {
        await Sync.drive.updateBytes(prev.id, chunk, props);
        parts.push({ id: prev.id, size: chunk.length });
      } else {
        const r = await Sync.drive.createBytes(name, chunk, props);
        parts.push({ id: r.id, size: chunk.length });
      }
    }
    if (have && (have.n !== n || have.enc !== enc)) for (const p of have.parts) await Sync.drive.remove(p.id).catch(() => {});
    idx.set(base, { base, n, enc, parts, size: bytes.length });
    return have ? "updated" : "saved";
  }

  async function read(base) {
    const idx = await loadIndex();
    const e = idx.get(base);
    if (!e) return null;
    const chunks = [];
    let total = 0;
    for (const p of e.parts) {
      const c = await Sync.drive.downloadBytes(p.id);
      chunks.push(c);
      total += c.length;
    }
    const all = new Uint8Array(total);
    let off = 0;
    chunks.forEach(c => {
      all.set(c, off);
      off += c.length;
    });
    return JSON.parse(await gunzip(all, e.enc));
  }

  async function strokeLookup(ch) {
    if (!strokeMap) {
      const obj = await read("strokes").catch(() => null);
      strokeMap = obj && obj.data ? obj.data : {};
    }
    return strokeMap[ch] || null;
  }

  api.get = async (url, kind) => {
    if (!(await Sync.drive.ready())) return null;
    const sm = STROKE_RE.exec(url);
    if (sm) return strokeLookup(decodeURIComponent(sm[1]));
    const obj = await read(baseOf(url)).catch(() => null);
    if (!obj || obj.url !== url || obj.data == null) return null;
    return kind === "text" ? String(obj.data) : obj.data;
  };

  async function drain() {
    if (draining) return;
    draining = true;
    try {
      while (pending.length) {
        const [url, kind, data] = pending.shift();
        if (!(await Sync.drive.ready())) break;
        await put(baseOf(url), labelOf(url), { url, kind, t: Date.now(), data }).catch(() => {});
        await new Promise(r => setTimeout(r, 1500));
      }
    } finally {
      draining = false;
    }
  }
  api.queue = (url, kind, data) => {
    if (pending.some(p => p[0] === url)) return;
    pending.push([url, kind, data]);
    setTimeout(drain, 4000);
  };

  async function waitCorpus() {
    ensureCorpus();
    const t0 = Date.now();
    while (S.corpusState === "loading" && Date.now() - t0 < 240000) await new Promise(r => setTimeout(r, 500));
  }
  async function pool(items, size, fn) {
    let i = 0;
    await Promise.all(
      Array.from({ length: size }, async () => {
        while (i < items.length) {
          const mine = items[i++];
          await fn(mine);
        }
      })
    );
  }

  async function backupAll(withStrokes) {
    if (running) return;
    if (!(await Sync.drive.ready())) {
      toast("Sign in to Google first");
      return;
    }
    running = true;
    const counts = { saved: 0, exists: 0, failed: 0 };
    try {
      setMsg("Reading what is already in Drive…");
      await loadIndex(true);
      for (let l = 1; l <= 7; l++) {
        setMsg(`Downloading vocabulary level ${l} of 7…`);
        await loadVocabLevel(l).catch(() => {});
        if (l <= 6) await loadGrammar(l).catch(() => {});
      }
      setMsg("Downloading phrases…");
      await loadPhrases().catch(() => {});
      setMsg("Downloading the sentence corpus…");
      await waitCorpus();
      const entries = (await idb.all()).filter(e => !STROKE_RE.test(e.url));
      let n = 0;
      for (const e of entries) {
        n++;
        setMsg(`Copying to Drive ${n} of ${entries.length}: ${labelOf(e.url)}`);
        try {
          const kind = typeof e.rec.v === "string" ? "text" : "json";
          const r = await put(baseOf(e.url), labelOf(e.url), { url: e.url, kind, t: Date.now(), data: e.rec.v }, e.url.startsWith(location.origin));
          counts[r === "exists" ? "exists" : "saved"]++;
        } catch (err) {
          counts.failed++;
        }
      }
      if (withStrokes) {
        const chars = Array.from(new Set(Array.from(S.dict.keys()).filter(k => (S.levelOf.get(k) || 9) <= 3).join("").split("")))
          .filter(isZh)
          .sort();
        const existing = (await read("strokes").catch(() => null)) || { data: {} };
        const map = Object.assign({}, existing.data);
        const need = chars.filter(c => !map[c]);
        let done = 0;
        await pool(need, 8, async c => {
          const d = await fetchRemote(STROKE_URL(c));
          if (d) map[c] = d;
          done++;
          if (done % 25 === 0 || done === need.length) setMsg(`Downloading stroke data ${done} of ${need.length}…`);
        });
        if (need.length || !existing.data || !Object.keys(existing.data).length) {
          setMsg("Copying stroke data to Drive…");
          try {
            await put("strokes", "Stroke order data (HSK 1-3)", { url: "strokes", kind: "json", t: Date.now(), data: map }, true);
            strokeMap = map;
            counts.saved++;
          } catch (err) {
            counts.failed++;
          }
        } else counts.exists++;
      }
      setMsg(`Done. ${counts.saved} copied, ${counts.exists} already in Drive${counts.failed ? `, ${counts.failed} failed` : ""}.`);
      toast(counts.failed ? "Some datasets could not be copied" : "Datasets are backed up in Drive");
      if (Sync.drive.reloadCloud) Sync.drive.reloadCloud();
    } catch (e) {
      setMsg("Stopped: " + (e.message || "error"));
    } finally {
      running = false;
    }
  }

  async function restoreBase(base) {
    const obj = await read(base);
    if (!obj || obj.data == null) return 0;
    if (base === "strokes") {
      strokeMap = obj.data;
      let n = 0;
      for (const ch of Object.keys(obj.data)) {
        await idb.set(STROKE_URL(ch), { t: Date.now(), v: obj.data[ch] });
        n++;
      }
      return n;
    }
    if (!obj.url) return 0;
    await idb.set(obj.url, { t: Date.now(), v: obj.data });
    return 1;
  }
  async function applyRestored() {
    try {
      for (let l = 1; l <= 7; l++) {
        await loadVocabLevel(l).catch(() => {});
        if (l <= 6) await loadGrammar(l).catch(() => {});
      }
      await loadPhrases().catch(() => {});
      if (S.corpusState === "idle") ensureCorpus();
    } catch (e) {}
  }
  async function restoreAll() {
    if (running) return;
    if (!(await Sync.drive.ready())) {
      toast("Sign in to Google first");
      return;
    }
    running = true;
    try {
      setMsg("Reading your Drive copies…");
      const idx = await loadIndex(true);
      const bases = Array.from(idx.keys());
      if (!bases.length) {
        setMsg("No dataset copies found in Drive. Use Back up datasets first.");
        return;
      }
      let done = 0;
      for (const b of bases) {
        done++;
        setMsg(`Restoring ${done} of ${bases.length}…`);
        try {
          await restoreBase(b);
        } catch (e) {}
      }
      setMsg("Applying restored data…");
      await applyRestored();
      setMsg(`Restored ${bases.length} dataset${bases.length === 1 ? "" : "s"} from Drive. They are now saved on this device.`);
      toast("Datasets restored from Drive");
    } catch (e) {
      setMsg("Stopped: " + (e.message || "error"));
    } finally {
      running = false;
    }
  }
  A["mir-restore"] = () => restoreAll();
  A["mir-restore-one"] = async el => {
    if (running) return;
    if (!(await Sync.drive.ready())) return toast("Sign in to Google first");
    running = true;
    try {
      await loadIndex(true);
      const n = await restoreBase(el.dataset.base);
      toast(n ? "Restored from Drive" : "Nothing to restore");
      await applyRestored();
    } catch (e) {
      toast("Could not restore: " + (e.message || "error"));
    } finally {
      running = false;
    }
  };
  api.restoreAll = restoreAll;
  A["mir-backup"] = () => {
    const box = $("#mir-strokes");
    backupAll(!!(box && box.checked));
  };
  api.backupAll = backupAll;
  api.reset = () => {
    index = null;
    strokeMap = null;
  };
  return api;
})();
