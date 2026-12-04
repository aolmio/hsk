"use strict";
const Mirror = (() => {
  const PREFIX = "hsk-hub-ds-";
  const PART = 3 * 1024 * 1024;
  const STROKE_RE = /hanzi-writer-data@[^/]+\/([^/]+)\.json$/;
  const LOCAL_DATA = ["data/semantic.json", "data/function-words.json", "data/lookalikes.json"];
  const api = {};
  const panel = { rows: null, msg: "", progress: 0, busy: false, strokes: false };
  let index = null;
  let strokeMap = null;
  const pending = [];
  let draining = false;

  const sameSite = url => url.startsWith(location.origin);
  const fmt = n => (n >= 1048576 ? (n / 1048576).toFixed(1) + " MB" : n > 0 ? Math.max(1, Math.round(n / 1024)) + " KB" : "0 KB");
  function setMsg(t, pct) {
    panel.msg = t;
    if (typeof pct === "number") panel.progress = pct;
    const el = $("#mir-status");
    if (el) el.textContent = t;
    const bar = $("#mir-bar");
    if (bar) bar.style.width = panel.progress + "%";
  }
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
      const tail = decodeURIComponent(u.pathname.split("/").filter(Boolean).slice(-3).join("/"));
      return (u.origin === location.origin ? "app " : u.hostname.replace(/^raw\.githubusercontent\.com$/, "github").replace(/^cdn\.jsdelivr\.net$/, "jsdelivr") + " ") + tail;
    } catch (e) {
      return String(url).slice(0, 100);
    }
  };
  function niceTitle(text) {
    const t = String(text);
    const app = /(?:^|\/)data\/([\w-]+)\.json/.exec(t);
    if (/^strokes$|Stroke order/i.test(t)) return "Stroke order data";
    if (app) return "App data: " + app[1].replace(/-/g, " ");
    if (/tatoeba/i.test(t)) return "Example sentences (Tatoeba)";
    if (/grammar/i.test(t)) return "Grammar points" + (/(\d)\D*$/.exec(t.replace(/\.[a-z]+$/i, "")) ? " · level " + /(\d)\D*$/.exec(t.replace(/\.[a-z]+$/i, ""))[1] : "");
    if (/phrase|collocation|idiom/i.test(t)) return "Phrases";
    if (/cedict|decomp|makemeahanzi|graphics|dictionary\.txt|radical/i.test(t)) return "Character structure data";
    if (/hsk|vocab/i.test(t)) return "Vocabulary" + (/(\d)(?:\.\w+)?$/.exec(t) ? " · " + /(\d)(?:\.\w+)?$/.exec(t)[1] : "");
    return t.split("/").slice(-2).join("/").slice(0, 60);
  }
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
      const e = map.get(m[1]) || { base: m[1], n: Number(m[3]), enc: m[4], parts: [], size: 0, label: "" };
      e.parts[Number(m[2]) - 1] = { id: f.id, size: Number(f.size) || 0 };
      e.size += Number(f.size) || 0;
      if (f.appProperties && f.appProperties.l) e.label = f.appProperties.l;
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
    idx.set(base, { base, n, enc, parts, size: bytes.length, label });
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
        await put(baseOf(url), labelOf(url), { url, kind, t: Date.now(), data }, sameSite(url)).catch(() => {});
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

  async function refresh() {
    const ready = await Sync.drive.ready();
    const idx = ready ? await loadIndex(true).catch(() => null) : null;
    const keys = (await idb.keys()).filter(u => !STROKE_RE.test(u));
    const rows = [];
    const seen = new Set();
    keys.forEach(url => {
      const base = baseOf(url);
      seen.add(base);
      const e = idx && idx.get(base);
      rows.push({ base, url, title: niceTitle(url), sub: labelOf(url), local: true, drive: !!e, size: e ? e.size : 0 });
    });
    if (idx)
      idx.forEach((e, base) => {
        if (seen.has(base)) return;
        rows.push({ base, url: "", title: niceTitle(e.label || base), sub: e.label || "", local: false, drive: true, size: e.size });
      });
    rows.sort((a, b) => a.title.localeCompare(b.title));
    panel.rows = rows;
    panel.ready = ready;
    Sync.note("dsCount", rows.filter(r => r.drive).length);
  }

  function rowHTML(r) {
    const chip = r.drive && r.local ? ["ok", "On device and in Drive"] : r.drive ? ["info", "In Drive only"] : ["warn", "On device only"];
    const acts = [];
    if (r.drive) acts.push(`<button class="btn sm" data-act="mir-restore-one" data-base="${esc(r.base)}">Restore</button>`);
    if (r.local && !r.drive) acts.push(`<button class="btn sm primary" data-act="mir-put-one" data-url="${esc(r.url)}">Back up</button>`);
    if (r.drive) acts.push(`<button class="btn sm ghost" data-act="mir-del-one" data-base="${esc(r.base)}" aria-label="Delete the Drive copy">${ico("trash")}</button>`);
    return `<div class="gs-ds-row"><div class="grow" style="min-width:0"><b>${esc(r.title)}</b><span class="d" style="word-break:break-all">${esc(r.sub)}${r.size ? " · " + fmt(r.size) : ""}</span></div><span class="gs-chip ${chip[0]}">${chip[1]}</span><div class="row" style="flex-wrap:nowrap">${acts.join("")}</div></div>`;
  }

  api.renderPanel = () => {
    const box = $("#gs-ds");
    if (!box) return;
    if (!panel.rows) {
      box.innerHTML = '<p class="small muted">Reading your datasets…</p>';
      refresh().then(api.renderPanel, () => {
        panel.rows = [];
        api.renderPanel();
      });
      return;
    }
    const rows = panel.rows;
    const inDrive = rows.filter(r => r.drive).length;
    const bytes = rows.reduce((a, r) => a + r.size, 0);
    const pct = rows.length ? Math.round((inDrive / rows.length) * 100) : 0;
    const dis = panel.busy ? "disabled" : "";
    box.innerHTML = `<div class="gs-card"><h3 class="gs-h">Datasets in Google Drive</h3><p class="small muted">Copies of the dictionary, grammar, sentence and stroke data this app downloads. When an original website cannot be reached, the app reads the copy from your Drive by itself. Restore puts the copies back on this device so you can use them without Drive.</p>
<div class="gs-meter" aria-hidden="true"><i style="width:${pct}%"></i></div><p class="small"><b>${inDrive}</b> of <b>${rows.length}</b> datasets are in Drive${bytes ? " · " + fmt(bytes) : ""}</p>
<div class="row"><button class="btn primary" data-act="mir-backup" ${dis}>Back up all datasets</button><button class="btn" data-act="mir-restore" ${dis}>Restore all to this device</button></div>
<label class="gs-check"><input type="checkbox" id="mir-strokes" ${panel.strokes ? "checked" : ""}> Also include stroke-order data for HSK 1–3 characters (larger)</label>
<div class="gs-progress ${panel.busy ? "" : "idle"}"><div class="gs-meter"><i id="mir-bar" style="width:${panel.progress}%"></i></div></div><p class="small" id="mir-status" aria-live="polite">${esc(panel.msg)}</p></div>
<div class="gs-card"><h3 class="gs-h">Behaviour</h3><div class="setting"><div><b>Use Drive copies when a source is unreachable</b><span class="d">If a download fails and nothing is saved on this device, read the Drive copy instead.</span></div><label class="switch"><input type="checkbox" data-setting="mirrorFallback" data-type="bool" ${S.settings.mirrorFallback !== false ? "checked" : ""} aria-label="Use Drive copies when a source is unreachable"><span></span></label></div><div class="setting"><div><b>Copy new downloads to Drive automatically</b><span class="d">Uses extra data, so best on Wi-Fi.</span></div><label class="switch"><input type="checkbox" data-setting="mirrorAuto" data-type="bool" ${S.settings.mirrorAuto ? "checked" : ""} aria-label="Copy new downloads to Drive automatically"><span></span></label></div></div>
<div class="gs-card"><h3 class="gs-h">All datasets (${rows.length})</h3>${rows.map(rowHTML).join("") || '<p class="small muted">Nothing downloaded yet. Tap Back up all datasets to download everything now and copy it to Drive.</p>'}</div>`;
  };

  async function done() {
    panel.busy = false;
    panel.rows = null;
    await refresh().catch(() => {});
    api.renderPanel();
    if (Sync.drive.reloadCloud) Sync.drive.reloadCloud();
  }

  async function backupAll() {
    if (panel.busy) return;
    if (!(await Sync.drive.ready())) return toast("Sign in to Google first");
    const box = $("#mir-strokes");
    panel.strokes = !!(box && box.checked);
    panel.busy = true;
    api.renderPanel();
    const counts = { saved: 0, same: 0, failed: 0 };
    try {
      setMsg("Reading what is already in Drive…", 2);
      await loadIndex(true);
      for (let l = 1; l <= 7; l++) {
        setMsg(`Downloading vocabulary and grammar, level ${l} of 7…`, 4 + l * 5);
        await loadVocabLevel(l).catch(() => {});
        if (l <= 6) await loadGrammar(l).catch(() => {});
      }
      setMsg("Downloading phrases…", 42);
      await loadPhrases().catch(() => {});
      setMsg("Downloading character structure data…", 48);
      try {
        await loadModule("decomp");
        await ensureDecomp();
      } catch (e) {}
      for (const p of LOCAL_DATA) await loadLocalDataset(p, d => d && d.data != null).catch(() => {});
      setMsg("Downloading the example sentences. This is the largest one…", 55);
      await waitCorpus();
      const entries = (await idb.all()).filter(e => !STROKE_RE.test(e.url));
      let n = 0;
      for (const e of entries) {
        n++;
        setMsg(`Copying to Drive ${n} of ${entries.length}: ${niceTitle(e.url)}`, 60 + (n / entries.length) * (panel.strokes ? 20 : 38));
        try {
          const kind = typeof e.rec.v === "string" ? "text" : "json";
          const r = await put(baseOf(e.url), labelOf(e.url), { url: e.url, kind, t: Date.now(), data: e.rec.v }, sameSite(e.url));
          counts[r === "exists" ? "same" : "saved"]++;
        } catch (err) {
          counts.failed++;
        }
      }
      if (panel.strokes) {
        const chars = Array.from(new Set(Array.from(S.dict.keys()).filter(k => (S.levelOf.get(k) || 9) <= 3).join("").split("")))
          .filter(isZh)
          .sort();
        const existing = (await read("strokes").catch(() => null)) || { data: {} };
        const map = Object.assign({}, existing.data);
        const need = chars.filter(c => !map[c]);
        let got = 0;
        await pool(need, 8, async c => {
          const d = await fetchRemote(STROKE_URL(c));
          if (d) map[c] = d;
          got++;
          if (got % 25 === 0 || got === need.length) setMsg(`Downloading stroke data ${got} of ${need.length}…`, 80 + (got / Math.max(1, need.length)) * 15);
        });
        if (need.length || !Object.keys(existing.data || {}).length) {
          setMsg("Copying stroke data to Drive…", 96);
          try {
            await put("strokes", "Stroke order data (HSK 1-3)", { url: "strokes", kind: "json", t: Date.now(), data: map }, true);
            strokeMap = map;
            counts.saved++;
          } catch (err) {
            counts.failed++;
          }
        } else counts.same++;
      }
      setMsg(`Finished. ${counts.saved} copied now, ${counts.same} were already in Drive${counts.failed ? `, ${counts.failed} failed` : ""}.`, 100);
      toast(counts.failed ? "Some datasets could not be copied" : "Datasets are backed up in Drive");
    } catch (e) {
      setMsg("Stopped: " + (e.message || "error"));
    } finally {
      await done();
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
    if (panel.busy) return;
    if (!(await Sync.drive.ready())) return toast("Sign in to Google first");
    panel.busy = true;
    api.renderPanel();
    try {
      setMsg("Reading your Drive copies…", 2);
      const idx = await loadIndex(true);
      const bases = Array.from(idx.keys());
      if (!bases.length) {
        setMsg("There are no dataset copies in Drive yet. Use Back up all datasets first.", 0);
        return;
      }
      let k = 0;
      for (const b of bases) {
        k++;
        setMsg(`Restoring ${k} of ${bases.length}: ${niceTitle(idx.get(b).label || b)}`, (k / bases.length) * 90);
        try {
          await restoreBase(b);
        } catch (e) {}
      }
      setMsg("Applying the restored data…", 95);
      await applyRestored();
      setMsg(`Restored ${bases.length} dataset${bases.length === 1 ? "" : "s"} to this device. They now work without Drive.`, 100);
      toast("Datasets restored to this device");
    } catch (e) {
      setMsg("Stopped: " + (e.message || "error"));
    } finally {
      await done();
    }
  }

  A["mir-backup"] = () => backupAll();
  A["mir-restore"] = () => restoreAll();
  A["mir-restore-one"] = async el => {
    if (panel.busy) return;
    if (!(await Sync.drive.ready())) return toast("Sign in to Google first");
    panel.busy = true;
    try {
      await loadIndex(true);
      const n = await restoreBase(el.dataset.base);
      toast(n ? "Restored to this device" : "Nothing to restore");
      await applyRestored();
    } catch (e) {
      toast("Could not restore: " + (e.message || "error"));
    } finally {
      await done();
    }
  };
  A["mir-put-one"] = async el => {
    if (panel.busy) return;
    if (!(await Sync.drive.ready())) return toast("Sign in to Google first");
    panel.busy = true;
    try {
      const hit = await idb.get(el.dataset.url);
      if (!hit) return toast("That dataset is not on this device");
      await put(baseOf(el.dataset.url), labelOf(el.dataset.url), { url: el.dataset.url, kind: typeof hit.v === "string" ? "text" : "json", t: Date.now(), data: hit.v }, true);
      toast("Copied to Drive");
    } catch (e) {
      toast("Could not copy: " + (e.message || "error"));
    } finally {
      await done();
    }
  };
  A["mir-del-one"] = async el => {
    const ok = await dialogAsk({ title: "Delete the Drive copy?", message: "Only the copy in Google Drive is removed. A copy on this device stays.", okLabel: "Delete", danger: true });
    if (!ok) return;
    try {
      const idx = await loadIndex(true);
      const e = idx.get(el.dataset.base);
      if (e) for (const p of e.parts) await Sync.drive.remove(p.id).catch(() => {});
      toast("Deleted from Drive");
    } catch (err) {
      toast("Could not delete: " + (err.message || "error"));
    }
    await done();
  };

  api.backupAll = backupAll;
  api.restoreAll = restoreAll;
  api.reset = () => {
    index = null;
    strokeMap = null;
    panel.rows = null;
  };
  return api;
})();
