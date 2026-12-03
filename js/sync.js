"use strict";
const Sync = (() => {
  const SCOPE = "https://www.googleapis.com/auth/drive.appdata";
  const MAIN = "hsk-hub-sync.json";
  const BK = "hsk-hub-backup-";
  const STATE_KEY = "hsk_hub_sync";
  const CID_KEY = "hsk_hub_gcid";
  const DEV_KEY = "hsk_hub_device";
  const API = "https://www.googleapis.com/drive/v3";
  const UPLOAD = "https://www.googleapis.com/upload/drive/v3";
  const TOMB_TTL = 120 * DAY;
  const KEEP_REMOTE_BACKUPS = 7;
  const KEEP_LOCAL_SNAPSHOTS = 5;
  const LOCAL_ONLY_SETTINGS = ["voiceURI"];
  const api = {};
  const TOK_KEY = "hsk_hub_tok";
  const SILENT_KEY = "hsk_hub_silent_t";
  const RD_KEY = "hsk_hub_oauth_state";
  const launchedPwa = /[?&]source=pwa/.test(location.search);
  const isStandalone = () => launchedPwa || (window.matchMedia && (window.matchMedia("(display-mode: standalone)").matches || window.matchMedia("(display-mode: fullscreen)").matches || window.matchMedia("(display-mode: minimal-ui)").matches)) || window.navigator.standalone === true || /^android-app:/.test(document.referrer);
  const redirectUri = () => location.origin + location.pathname.replace(/index\.html$/, "");
  const RT_KEY = "hsk_hub_rt";
  const WORKER_KEY = "hsk_hub_worker";
  const workerUrl = () => {
    const own = store.get(WORKER_KEY, "");
    const cfg = window.HSK_CONFIG && window.HSK_CONFIG.authWorkerUrl ? window.HSK_CONFIG.authWorkerUrl : "";
    return String(own || cfg || "").trim().replace(/\/+$/, "");
  };
  const persistent = () => !!workerUrl();
  const b64url = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  const makeVerifier = () => b64url(crypto.getRandomValues(new Uint8Array(48)));
  const makeChallenge = async v => b64url(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(v)));
  async function workerCall(path, body) {
    let res;
    try {
      res = await fetch(workerUrl() + path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    } catch (e) {
      throw new TypeError("Could not reach the sign-in helper");
    }
    let data = {};
    try {
      data = await res.json();
    } catch (e) {
      data = {};
    }
    if (!res.ok) {
      const err = new Error(data.error_description || data.error || "Sign-in helper error " + res.status);
      err.code = data.error || "";
      err.status = res.status;
      throw err;
    }
    return data;
  }
  function takeCodeResult() {
    const sp = new URLSearchParams(location.search);
    if (!sp.get("state") || !(sp.get("code") || sp.get("error"))) return null;
    const saved = store.get(RD_KEY, null);
    const u = new URL(location.href);
    ["code", "state", "scope", "authuser", "prompt", "hd", "error", "error_description"].forEach(k => u.searchParams.delete(k));
    const back = saved && saved.route && !/(access_token|error)=/.test(saved.route) ? saved.route : "#/settings";
    history.replaceState(null, "", u.pathname + u.search + (saved && saved.silent ? back : "#/settings"));
    if (!saved || saved.state !== sp.get("state")) return null;
    store.remove(RD_KEY);
    if (sp.get("error")) return { error: sp.get("error"), silent: !!saved.silent };
    return { code: sp.get("code"), verifier: saved.verifier, redirectUri: saved.ru || redirectUri(), silent: !!saved.silent };
  }
  function takeRedirectResult() {
    const byCode = takeCodeResult();
    if (byCode) return byCode;
    const h = location.hash || "";
    if (!/(access_token|error)=/.test(h) || !/state=/.test(h)) return null;
    const p = new URLSearchParams(h.replace(/^#\/?/, ""));
    const saved = store.get(RD_KEY, null);
    const back = saved && saved.route && !/(access_token|error)=/.test(saved.route) ? saved.route : "#/settings";
    history.replaceState(null, "", location.pathname + location.search + (saved && saved.silent ? back : "#/settings"));
    if (!saved || saved.state !== p.get("state")) return null;
    store.remove(RD_KEY);
    if (p.get("error")) return { error: p.get("error"), silent: !!saved.silent };
    const scope = p.get("scope") || "";
    return { token: p.get("access_token"), exp: Date.now() + (Number(p.get("expires_in")) || 3600) * 1000 - 90000, scopeOk: !scope || scope.includes("drive.appdata"), silent: !!saved.silent };
  }
  const dbg = (kind, detail) => {
    try {
      const o = store.get("hsk_hub_dbg", []);
      o.unshift({ t: Date.now(), kind, detail: String(detail || "").slice(0, 160) });
      store.set("hsk_hub_dbg", o.slice(0, 6));
    } catch (e) {}
  };
  const redirectResult = takeRedirectResult();
  if (redirectResult) dbg(redirectResult.error ? "return-error" : "return-ok", redirectResult.error || (redirectResult.code ? "authorization code received" : redirectResult.scopeOk ? "token received" : "token without drive scope"));
  let st = Object.assign({ on: false, auto: true, email: "", name: "", picture: "", last: 0, backupDay: "", err: "" }, store.get(STATE_KEY, {}));
  let tokenClient = null;
  let token = null;
  let busy = null;
  let timer = 0;
  let dirty = false;
  let applying = false;
  let needAuth = false;
  let wipe = false;
  let status = "off";
  let armed = false;
  let lastGesture = 0;
  let retryMs = 0;
  let backupsCache = null;
  let e403 = false;
  let scopeMissing = false;

  const saveState = () => store.set(STATE_KEY, st);
  const clientId = () => {
    const own = store.get(CID_KEY, "");
    if (own) return String(own).trim();
    return window.HSK_CONFIG && window.HSK_CONFIG.googleClientId ? String(window.HSK_CONFIG.googleClientId).trim() : "";
  };
  const deviceId = () => {
    let d = store.get(DEV_KEY, "");
    if (!d) {
      d = "d" + Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
      store.set(DEV_KEY, d);
    }
    return d;
  };
  const num = (v, d = 0) => (Number.isFinite(Number(v)) ? Number(v) : d);
  const recTime = r => (r ? num(r.mt) || num(r.last) : 0);
  const deckTime = it => (it ? num(it.upd) || num(it.added) : 0);
  const recSig = r => [num(r.mt), num(r.last), num(r.reps), num(r.iv), num(r.due), num(r.lapses), r.susp ? 1 : 0, r.leech ? 1 : 0].join("|");
  const deckSig = it => [deckTime(it), it.note || "", it.meaning || "", it.pinyin || "", it.level || ""].join("|");
  const todayKey = () => dayKey();

  function cleanRec(k, r) {
    if (!r || typeof r !== "object" || !Number.isFinite(Number(r.due))) return null;
    const o = { k, h: String(r.h || k).slice(0, 300), p: String(r.p || "").slice(0, 400), m: String(r.m || "").slice(0, 600), l: num(r.l), iv: num(r.iv), ease: num(r.ease, 2.5), reps: num(r.reps), lapses: num(r.lapses), due: num(r.due), last: num(r.last), mt: num(r.mt) || num(r.last) };
    if (r.liv) o.liv = num(r.liv);
    if (r.susp) o.susp = true;
    if (r.leech) o.leech = true;
    return o;
  }
  function cleanDeckItem(it) {
    if (!it || typeof it.hanzi !== "string" || !it.hanzi.trim()) return null;
    const o = { hanzi: it.hanzi.trim().slice(0, 300), pinyin: String(it.pinyin || "").slice(0, 400), meaning: String(it.meaning || "").slice(0, 600), level: String(it.level || "Saved").slice(0, 40), note: String(it.note || "").slice(0, 500), added: num(it.added) || Date.now() };
    if (it.upd) o.upd = num(it.upd);
    return o;
  }
  function cleanSettings(s) {
    const out = {};
    if (!s || typeof s !== "object") return out;
    Object.keys(DEFAULT_SETTINGS).forEach(k => {
      if (LOCAL_ONLY_SETTINGS.includes(k)) return;
      if (k in s && typeof s[k] === typeof DEFAULT_SETTINGS[k]) out[k] = s[k];
    });
    return out;
  }
  const LINK_TYPES = ["interact", "intertwine", "contrast"];
  const linkSig = l => [num(l.mt), l.del ? 1 : 0, l.hide ? 1 : 0, l.t, l.a, l.b, l.note || ""].join("|");
  function cleanLink(id, l) {
    if (!l || typeof l !== "object" || !LINK_TYPES.includes(l.t) || typeof l.a !== "string" || typeof l.b !== "string" || !l.a || !l.b) return null;
    const o = { id: String(id).slice(0, 48), a: l.a.slice(0, 60), b: l.b.slice(0, 60), t: l.t, note: String(l.note || "").slice(0, 200), mt: num(l.mt) };
    if (l.del) o.del = true;
    if (l.hide) o.hide = true;
    return o;
  }
  function emptyPayload() {
    return { app: "hsk-hub", v: 2, updated: 0, device: "", srs: {}, deck: {}, links: {}, tomb: { srs: {}, deck: {} }, days: {}, best: 0, settings: {}, smt: 0, misc: { qbest: 0, mocks: [] } };
  }
  async function sha256(text) {
    try {
      const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
      return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, "0")).join("").slice(0, 32);
    } catch (e) {
      let h = 2166136261;
      for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
      return (h >>> 0).toString(16) + text.length.toString(16);
    }
  }
  async function payloadHash(p) {
    const parts = [];
    Object.keys(p.srs || {}).sort().forEach(k => parts.push("s" + k + recSig(p.srs[k])));
    Object.keys(p.deck || {}).sort().forEach(k => parts.push("d" + k + deckSig(p.deck[k])));
    Object.keys(p.links || {}).sort().forEach(k => parts.push("l" + k + linkSig(p.links[k])));
    Object.keys(p.days || {}).sort().forEach(k => parts.push("y" + k + JSON.stringify(p.days[k])));
    parts.push("c" + JSON.stringify(p.settings || {}), "q" + num(p.best) + "m" + JSON.stringify((p.misc && p.misc.mocks || []).map(m => m.id)));
    return sha256(parts.join("\n"));
  }
  function normalize(p) {
    const out = emptyPayload();
    if (!p || typeof p !== "object" || p.app !== "hsk-hub") return out;
    out.updated = num(p.updated);
    out.device = String(p.device || "");
    Object.keys(p.srs || {})
      .slice(0, 30000)
      .forEach(k => {
        const r = cleanRec(k, p.srs[k]);
        if (r) out.srs[k] = r;
      });
    Object.keys(p.deck || {})
      .slice(0, 30000)
      .forEach(k => {
        const it = cleanDeckItem(p.deck[k]);
        if (it) out.deck[it.hanzi] = it;
      });
    const t = p.tomb || {};
    ["srs", "deck"].forEach(w => {
      Object.keys(t[w] || {}).forEach(k => {
        const v = num(t[w][k]);
        if (v) out.tomb[w][k] = v;
      });
    });
    Object.keys(p.days || {}).forEach(d => {
      const e = p.days[d];
      if (e && typeof e === "object") {
        const o = {};
        Object.keys(e).forEach(f => {
          if (Number.isFinite(Number(e[f]))) o[f] = Number(e[f]);
        });
        out.days[d] = o;
      }
    });
    Object.keys(p.links || {})
      .slice(0, 6000)
      .forEach(k => {
        const l = cleanLink(k, p.links[k]);
        if (l) out.links[l.id] = l;
      });
    out.best = num(p.best);
    out.settings = cleanSettings(p.settings);
    out.smt = num(p.smt);
    const m = p.misc || {};
    out.misc.qbest = num(m.qbest);
    out.misc.mocks = Array.isArray(m.mocks) ? m.mocks.filter(x => x && x.id).slice(0, 60) : [];
    return out;
  }

  function snapshot() {
    const srs = {};
    Object.keys(S.srs).forEach(k => {
      const r = cleanRec(k, S.srs[k]);
      if (r) srs[k] = r;
    });
    const deck = {};
    S.deck.forEach((v, k) => {
      const it = cleanDeckItem(v);
      if (it) deck[k] = it;
    });
    const links = {};
    (S.links || []).forEach(l => {
      const c = cleanLink(l.id, l);
      if (c) links[c.id] = c;
    });
    return { app: "hsk-hub", v: 2, updated: Date.now(), device: deviceId(), srs, deck, links, tomb: { srs: {}, deck: {} }, days: JSON.parse(JSON.stringify(S.stats.days || {})), best: num(S.stats.best), settings: cleanSettings(S.settings), smt: num(S.misc.smt), misc: { qbest: num(S.misc.qbest), mocks: Array.isArray(S.misc.mocks) ? S.misc.mocks.slice(0, 60) : [] } };
  }

  function mergeData(localIn, remoteIn, baseIn, opts) {
    const local = localIn;
    const remote = remoteIn || emptyPayload();
    const base = baseIn && baseIn.srs ? baseIn : { srs: {}, deck: {} };
    const force = !!(opts && opts.force);
    const now = (opts && opts.now) || Date.now();
    const res = { srs: {}, deck: {}, links: {}, linksChanged: false, days: {}, best: 0, settings: {}, smt: 0, misc: { qbest: 0, mocks: [] }, tomb: { srs: {}, deck: {} }, push: false, pull: false, srsChanged: [], deckChanged: false, daysChanged: false, settingsPulled: false, miscChanged: false, localDeletes: 0 };
    const guard = (b, l) => !force && ((l === 0 && b > 0) || (b >= 20 && l < b * 0.5));
    const baseSrsKeys = Object.keys(base.srs);
    const baseDeckKeys = Object.keys(base.deck || {});
    const guardSrs = guard(baseSrsKeys.length, Object.keys(local.srs).length);
    const guardDeck = !force && baseDeckKeys.length >= 20 && Object.keys(local.deck).length < baseDeckKeys.length * 0.5;
    const tomb = { srs: Object.assign({}, (remote.tomb || {}).srs), deck: Object.assign({}, (remote.tomb || {}).deck) };
    if (!guardSrs) baseSrsKeys.forEach(k => { if (!local.srs[k] && !tomb.srs[k]) tomb.srs[k] = now; });
    if (!guardDeck) baseDeckKeys.forEach(k => { if (!local.deck[k] && !tomb.deck[k]) tomb.deck[k] = now; });

    const srsKeys = new Set(Object.keys(local.srs).concat(Object.keys(remote.srs)));
    srsKeys.forEach(k => {
      const a = local.srs[k];
      const b = remote.srs[k];
      let win;
      let from;
      if (a && b) {
        const ta = recTime(a);
        const tb = recTime(b);
        if (ta !== tb) from = ta > tb ? "a" : "b";
        else if (num(a.last) !== num(b.last)) from = num(a.last) > num(b.last) ? "a" : "b";
        else if (num(a.reps) !== num(b.reps)) from = num(a.reps) > num(b.reps) ? "a" : "b";
        else from = "a";
        win = from === "a" ? a : b;
      } else if (a) {
        win = a;
        from = "a";
      } else {
        win = b;
        from = "b";
      }
      const t = tomb.srs[k] || 0;
      if (t && recTime(win) <= t) {
        if (a) {
          res.srsChanged.push(k);
          res.localDeletes++;
        }
        if (b) res.push = true;
        res.tomb.srs[k] = t;
        return;
      }
      res.srs[k] = win;
      if (a && b && recSig(a) === recSig(b)) return;
      if (from === "a") res.push = true;
      else {
        res.pull = true;
        res.srsChanged.push(k);
      }
    });
    Object.keys(tomb.srs).forEach(k => {
      if (!res.srs[k] && now - tomb.srs[k] < TOMB_TTL) res.tomb.srs[k] = tomb.srs[k];
    });

    const deckKeys = new Set(Object.keys(local.deck).concat(Object.keys(remote.deck)));
    deckKeys.forEach(k => {
      const a = local.deck[k];
      const b = remote.deck[k];
      let win;
      let from;
      if (a && b) {
        const ta = deckTime(a);
        const tb = deckTime(b);
        from = ta >= tb ? "a" : "b";
        win = from === "a" ? a : b;
      } else if (a) {
        win = a;
        from = "a";
      } else {
        win = b;
        from = "b";
      }
      const t = tomb.deck[k] || 0;
      if (t && deckTime(win) <= t) {
        if (a) res.deckChanged = true;
        if (b) res.push = true;
        res.tomb.deck[k] = t;
        return;
      }
      res.deck[k] = win;
      if (a && b && deckSig(a) === deckSig(b)) return;
      if (from === "a") res.push = true;
      else {
        res.pull = true;
        res.deckChanged = true;
      }
    });
    Object.keys(tomb.deck).forEach(k => {
      if (!res.deck[k] && now - tomb.deck[k] < TOMB_TTL) res.tomb.deck[k] = tomb.deck[k];
    });

    new Set(Object.keys(local.links || {}).concat(Object.keys(remote.links || {}))).forEach(id => {
      const a = (local.links || {})[id];
      const b = (remote.links || {})[id];
      let win;
      let from;
      if (a && b) {
        from = num(a.mt) >= num(b.mt) ? "a" : "b";
        win = from === "a" ? a : b;
      } else if (a) {
        win = a;
        from = "a";
      } else {
        win = b;
        from = "b";
      }
      if (win.del && now - num(win.mt) > TOMB_TTL) return;
      res.links[id] = win;
      if (a && b && linkSig(a) === linkSig(b)) return;
      if (from === "a") res.push = true;
      else {
        res.pull = true;
        res.linksChanged = true;
      }
    });

    const dayKeys = new Set(Object.keys(local.days).concat(Object.keys(remote.days)));
    dayKeys.forEach(d => {
      const a = local.days[d] || {};
      const b = remote.days[d] || {};
      const o = {};
      new Set(Object.keys(a).concat(Object.keys(b))).forEach(f => {
        const va = num(a[f]);
        const vb = num(b[f]);
        o[f] = Math.max(va, vb);
        if (va > vb) res.push = true;
        if (vb > va) {
          res.pull = true;
          res.daysChanged = true;
        }
      });
      res.days[d] = o;
    });
    res.best = Math.max(num(local.best), num(remote.best));
    if (res.best > num(remote.best)) res.push = true;
    if (res.best > num(local.best)) res.daysChanged = true;

    if (num(remote.smt) > num(local.smt) && Object.keys(remote.settings).length) {
      res.settings = Object.assign({}, local.settings, remote.settings);
      res.smt = remote.smt;
      res.settingsPulled = true;
      res.pull = true;
    } else {
      res.settings = local.settings;
      res.smt = num(local.smt);
      if (num(local.smt) > num(remote.smt)) res.push = true;
    }

    res.misc.qbest = Math.max(num(local.misc.qbest), num(remote.misc.qbest));
    if (res.misc.qbest > num(remote.misc.qbest)) res.push = true;
    if (res.misc.qbest > num(local.misc.qbest)) res.miscChanged = true;
    const mocks = new Map();
    (local.misc.mocks || []).concat(remote.misc.mocks || []).forEach(m => {
      if (m && m.id && !mocks.has(m.id)) mocks.set(m.id, m);
    });
    res.misc.mocks = Array.from(mocks.values()).sort((x, y) => num(y.ts) - num(x.ts)).slice(0, 30);
    const lm = new Set((local.misc.mocks || []).map(m => m.id));
    const rm = new Set((remote.misc.mocks || []).map(m => m.id));
    if (res.misc.mocks.some(m => !lm.has(m.id))) res.miscChanged = true;
    if (res.misc.mocks.some(m => !rm.has(m.id))) res.push = true;
    return res;
  }

  function buildPayload(res) {
    return { app: "hsk-hub", v: 2, updated: Date.now(), device: deviceId(), srs: res.srs, deck: res.deck, links: res.links, tomb: res.tomb, days: res.days, best: res.best, settings: res.settings, smt: res.smt, misc: res.misc };
  }

  function applyMerged(res) {
    applying = true;
    try {
      const changed = [];
      Object.keys(S.srs).forEach(k => {
        if (!res.srs[k]) {
          delete S.srs[k];
          changed.push(k);
        }
      });
      Object.keys(res.srs).forEach(k => {
        const cur = S.srs[k];
        if (!cur || recSig(cur) !== recSig(res.srs[k])) {
          S.srs[k] = Object.assign({}, res.srs[k]);
          changed.push(k);
        }
      });
      if (changed.length) {
        if (DB.ok) DB.markSrs(changed.length > 2000 ? null : changed);
        else store.set(K.srs, S.srs);
      }
      let deckDiff = false;
      if (S.deck.size !== Object.keys(res.deck).length) deckDiff = true;
      else
        for (const k of Object.keys(res.deck)) {
          const cur = S.deck.get(k);
          if (!cur || deckSig(cur) !== deckSig(res.deck[k])) {
            deckDiff = true;
            break;
          }
        }
      if (deckDiff) {
        S.deck.clear();
        Object.keys(res.deck).forEach(k => S.deck.set(k, Object.assign({}, res.deck[k])));
        store.set(K.deck, Array.from(S.deck.values()));
      }
      if (res.linksChanged) {
        S.links = Object.values(res.links);
        store.set("hsk_hub_links", S.links);
      }
      if (res.daysChanged) {
        S.stats.days = res.days;
        S.stats.best = Math.max(res.best, num(S.stats.best));
        if (DB.ok) DB.markStats();
        else store.set(K.stats, S.stats);
      }
      if (res.settingsPulled) {
        const keep = {};
        LOCAL_ONLY_SETTINGS.forEach(k => (keep[k] = S.settings[k]));
        S.settings = Object.assign({}, DEFAULT_SETTINGS, S.settings, res.settings, keep);
        S.misc.smt = res.smt;
        store.set(K.settings, S.settings);
      }
      if (res.miscChanged) {
        S.misc.qbest = Math.max(num(S.misc.qbest), res.misc.qbest);
        S.misc.mocks = res.misc.mocks;
      }
      if (res.settingsPulled || res.miscChanged) store.set(K.misc, S.misc);
      return { changed: changed.length, deckDiff, settings: res.settingsPulled, links: res.linksChanged };
    } finally {
      applying = false;
    }
  }

  function refreshUi(info) {
    try {
      refreshBadges();
      if (info.settings) applySettings();
      const n = S.route.name;
      if (["home", "stats", "saved", "settings", "map"].includes(n) && VIEW_ENTER[n]) VIEW_ENTER[n]();
    } catch (e) {}
  }

  function ensureGis() {
    return new Promise((resolve, reject) => {
      if (window.google && window.google.accounts && window.google.accounts.oauth2) return resolve();
      const exist = document.querySelector("script[data-gsi]");
      const done = () => (window.google && window.google.accounts ? resolve() : reject(new Error("Google sign-in did not load")));
      if (exist) {
        exist.addEventListener("load", done);
        exist.addEventListener("error", () => reject(new Error("Google sign-in could not be loaded")));
        return;
      }
      const s = document.createElement("script");
      s.src = "https://accounts.google.com/gsi/client";
      s.async = true;
      s.dataset.gsi = "1";
      s.onload = done;
      s.onerror = () => reject(new Error("Google sign-in could not be loaded"));
      document.head.append(s);
    });
  }
  async function requestToken(interactive) {
    await ensureGis();
    const cid = clientId();
    if (!cid) throw new Error("Add your Google client ID first");
    if (!tokenClient || tokenClient.__cid !== cid) {
      tokenClient = window.google.accounts.oauth2.initTokenClient({ client_id: cid, scope: SCOPE, callback: () => {}, error_callback: () => {} });
      tokenClient.__cid = cid;
    }
    return new Promise((resolve, reject) => {
      let to = 0;
      if (!interactive) to = setTimeout(() => reject(new Error("timeout")), 12000);
      const done = fn => v => {
        clearTimeout(to);
        fn(v);
      };
      const resolveT = done(resolve);
      const rejectT = done(reject);
      tokenClient.callback = r => {
        if (!r || r.error) return rejectT(new Error((r && (r.error_description || r.error)) || "Sign-in failed"));
        try {
          if (window.google.accounts.oauth2.hasGrantedAllScopes && !window.google.accounts.oauth2.hasGrantedAllScopes(r, "https://www.googleapis.com/auth/drive.appdata")) {
            const err = new Error("Drive permission was not granted. Sign in again and allow HSK Hub to store its data in your Google Drive.");
            err.code = "scope";
            return rejectT(err);
          }
        } catch (e) {}
        token = { v: r.access_token, exp: Date.now() + (num(r.expires_in, 3600) - 90) * 1000 };
        resolveT(token.v);
      };
      tokenClient.error_callback = e => rejectT(new Error(e && e.type ? e.type : "popup_failed"));
      const opt = { prompt: interactive ? (st.fixConsent ? "consent" : "") : "none" };
      if (st.email) opt.hint = st.email;
      try {
        tokenClient.requestAccessToken(opt);
      } catch (e) {
        rejectT(e);
      }
    });
  }
  const useRedirect = () => persistent() || isStandalone() || st.mode === "redirect";
  function startCodeRedirect() {
    const cid = clientId();
    if (!cid) throw new Error("Add your Google client ID first");
    const state = Math.random().toString(36).slice(2) + Date.now().toString(36);
    const verifier = makeVerifier();
    makeChallenge(verifier).then(challenge => {
      store.set(RD_KEY, { state, verifier, ru: redirectUri(), silent: false, route: location.hash, t: Date.now() });
      const q = new URLSearchParams({ client_id: cid, redirect_uri: redirectUri(), response_type: "code", scope: SCOPE, state, access_type: "offline", prompt: "consent", include_granted_scopes: "true", code_challenge: challenge, code_challenge_method: "S256" });
      dbg("signin-start", "stay-signed-in " + redirectUri());
      const go = () => location.assign("https://accounts.google.com/o/oauth2/v2/auth?" + q.toString());
      Promise.race([DB.flush(), new Promise(r => setTimeout(r, 400))]).then(go, go);
    });
    return new Promise(() => {});
  }
  let refreshing = null;
  function refreshAccess() {
    if (refreshing) return refreshing;
    const rt = store.get(RT_KEY, "");
    refreshing = workerCall("/refresh", { refresh_token: rt })
      .then(d => {
        token = { v: d.access_token, exp: Date.now() + (Number(d.expires_in) || 3600) * 1000 - 90000 };
        store.set(TOK_KEY, token);
        dbg("refresh-ok", "access token renewed");
        return token.v;
      })
      .catch(e => {
        if (e.code === "invalid_grant") {
          store.remove(RT_KEY);
          store.remove(TOK_KEY);
          dbg("refresh-revoked", "sign in again");
          throw new Error("needs_tap");
        }
        dbg("refresh-failed", e.message);
        throw e;
      })
      .finally(() => {
        refreshing = null;
      });
    return refreshing;
  }
  function startRedirect(silent) {
    if (persistent() && !silent) return startCodeRedirect();
    const cid = clientId();
    if (!cid) throw new Error("Add your Google client ID first");
    const state = Math.random().toString(36).slice(2) + Date.now().toString(36);
    store.set(RD_KEY, { state, silent: !!silent, route: location.hash, t: Date.now() });
    const q = new URLSearchParams({ client_id: cid, redirect_uri: redirectUri(), response_type: "token", scope: SCOPE, state, include_granted_scopes: "true" });
    if (silent) q.set("prompt", "none");
    else if (st.fixConsent) q.set("prompt", "consent");
    store.set(SILENT_KEY, Date.now());
    dbg(silent ? "silent-start" : "signin-start", redirectUri());
    const go = () => location.assign("https://accounts.google.com/o/oauth2/v2/auth?" + q.toString());
    Promise.race([DB.flush(), new Promise(r => setTimeout(r, 400))]).then(go, go);
    return new Promise(() => {});
  }
  async function getToken(interactive) {
    if (token && token.exp > Date.now()) return token.v;
    if (useRedirect()) {
      const saved = store.get(TOK_KEY, null);
      if (saved && saved.exp > Date.now()) {
        token = saved;
        return token.v;
      }
      if (persistent() && store.get(RT_KEY, "")) return refreshAccess();
      if (interactive) return startRedirect(false);
      throw new Error("needs_tap");
    }
    return requestToken(interactive).catch(e => {
      if (interactive && /popup_failed_to_open|popup_closed|popup_failed/.test(e.message || "")) {
        dbg("popup-fallback", e.message);
        st.mode = "redirect";
        saveState();
        return startRedirect(false);
      }
      throw e;
    });
  }

  async function gfetch(url, init, again = true) {
    const tk = await getToken(false);
    const headers = Object.assign({}, (init && init.headers) || {}, { Authorization: "Bearer " + tk });
    const res = await fetch(url, Object.assign({}, init || {}, { headers }));
    if (res.status === 401 && again) {
      token = null;
      store.remove(TOK_KEY);
      return gfetch(url, init, false);
    }
    if (!res.ok) {
      let info = null;
      try {
        info = (await res.json()).error || null;
      } catch (e) {}
      const reason = info && info.errors && info.errors[0] ? info.errors[0].reason : "";
      const raw = info && info.message ? info.message : "";
      let msg = "Drive error " + res.status;
      if (res.status === 403) {
        if (/accessNotConfigured|SERVICE_DISABLED|has not been used|is disabled/i.test(reason + " " + raw)) msg = "Google Drive API is not enabled for this client ID's project. In Google Cloud, open APIs & Services, Library, enable Google Drive API in the SAME project, wait a minute, then Sync now.";
        else if (/insufficient|scope/i.test(reason + " " + raw)) {
          msg = "Drive permission was not granted. Tap Sign in again and allow HSK Hub to store its data in your Google Drive.";
          scopeMissing = true;
        }
        else if (/rateLimit|userRateLimit|quota/i.test(reason + " " + raw)) msg = "Google is rate limiting requests. Sync will retry shortly.";
        else msg = "Drive refused access (403). " + (raw || reason || "Check that the Drive API is enabled and the permission was granted.");
        e403 = true;
      } else if (res.status === 401) msg = "Google sign-in expired. Sign in again.";
      else if (raw) msg += ": " + raw;
      const e = new Error(msg);
      e.status = res.status;
      e.reason = reason;
      throw e;
    }
    return res;
  }
  const q = s => encodeURIComponent(s);
  async function listFiles(query) {
    const out = [];
    let page = "";
    do {
      const res = await gfetch(`${API}/files?spaces=appDataFolder&pageSize=100&orderBy=createdTime&fields=nextPageToken,files(id,name,createdTime,modifiedTime,size,version,appProperties)&q=${q(query)}${page ? "&pageToken=" + page : ""}`);
      const j = await res.json();
      (j.files || []).forEach(f => out.push(f));
      page = j.nextPageToken || "";
    } while (page);
    return out;
  }
  async function downloadJson(id) {
    const res = await gfetch(`${API}/files/${id}?alt=media`);
    return res.json();
  }
  async function getVersion(id) {
    const res = await gfetch(`${API}/files/${id}?fields=version`);
    const j = await res.json();
    return String(j.version || "");
  }
  function multipart(meta, bodyParts, type) {
    const b = "hskhub" + Math.random().toString(36).slice(2);
    const blob = new Blob([`--${b}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n--${b}\r\nContent-Type: ${type}\r\n\r\n`].concat(bodyParts, [`\r\n--${b}--`]));
    return { body: blob, type: `multipart/related; boundary=${b}` };
  }
  async function createFile(name, obj, props) {
    const m = multipart({ name, parents: ["appDataFolder"], appProperties: props || undefined }, [JSON.stringify(obj)], "application/json");
    const res = await gfetch(`${UPLOAD}/files?uploadType=multipart&fields=id,version`, { method: "POST", headers: { "Content-Type": m.type }, body: m.body });
    return res.json();
  }
  async function updateFile(id, obj, props) {
    const m = multipart({ appProperties: props || undefined }, [JSON.stringify(obj)], "application/json");
    const res = await gfetch(`${UPLOAD}/files/${id}?uploadType=multipart&fields=id,version`, { method: "PATCH", headers: { "Content-Type": m.type }, body: m.body });
    return res.json();
  }
  async function createBytes(name, bytes, props) {
    const m = multipart({ name, parents: ["appDataFolder"], appProperties: props || undefined }, [bytes], "application/octet-stream");
    const res = await gfetch(`${UPLOAD}/files?uploadType=multipart&fields=id,version`, { method: "POST", headers: { "Content-Type": m.type }, body: m.body });
    return res.json();
  }
  async function updateBytes(id, bytes, props) {
    const m = multipart({ appProperties: props || undefined }, [bytes], "application/octet-stream");
    const res = await gfetch(`${UPLOAD}/files/${id}?uploadType=multipart&fields=id,version`, { method: "PATCH", headers: { "Content-Type": m.type }, body: m.body });
    return res.json();
  }
  async function downloadBytes(id) {
    const res = await gfetch(`${API}/files/${id}?alt=media`);
    return new Uint8Array(await res.arrayBuffer());
  }
  async function deleteFile(id) {
    try {
      await gfetch(`${API}/files/${id}`, { method: "DELETE" });
    } catch (e) {
      if (e.status !== 404) throw e;
    }
  }

  async function loadRemote() {
    const files = await listFiles(`name = '${MAIN}' and trashed = false`);
    if (!files.length) return { payload: null, id: null, version: "", extras: [] };
    const main = files[0];
    let payload = normalize(await downloadJson(main.id));
    const extras = [];
    for (const f of files.slice(1)) {
      try {
        const other = normalize(await downloadJson(f.id));
        const m = mergeData(payload, other, null, { force: true });
        payload = buildPayload(m);
      } catch (e) {}
      extras.push(f.id);
    }
    return { payload, id: main.id, version: String(main.version || ""), extras };
  }

  async function loadBase() {
    const b = await DB.kvGet("syncBase");
    if (!b || b.email !== st.email) return { srs: {}, deck: {} };
    return b;
  }
  function makeBase(res) {
    const srs = {};
    Object.keys(res.srs).forEach(k => (srs[k] = recTime(res.srs[k])));
    const deck = {};
    Object.keys(res.deck).forEach(k => (deck[k] = deckTime(res.deck[k])));
    return { email: st.email, srs, deck, at: Date.now() };
  }

  async function takeSnapshot(tag) {
    const p = snapshot();
    p._h = await payloadHash(p);
    const dated = /^\d{4}-\d{2}-\d{2}$/.test(tag);
    const keys = (await DB.kvKeys("snap:")).filter(k => /^snap:\d{4}-\d{2}-\d{2}$/.test(k)).sort();
    if (dated && keys.length) {
      const last = await DB.kvGet(keys[keys.length - 1]);
      if (last && last._h === p._h) return false;
    }
    await DB.kvPut("snap:" + tag, p);
    const all = (await DB.kvKeys("snap:")).filter(k => /^snap:\d{4}-\d{2}-\d{2}$/.test(k)).sort();
    while (all.length > KEEP_LOCAL_SNAPSHOTS) await DB.kvDelete(all.shift());
    return true;
  }

  async function remoteBackup(payload) {
    const today = todayKey();
    const name = `${BK}${today}.json`;
    const h = await payloadHash(payload);
    const files = await listFiles(`name contains '${BK}' and trashed = false`);
    const seen = new Set();
    const unique = [];
    for (const f of files) {
      if (seen.has(f.name)) await deleteFile(f.id);
      else {
        seen.add(f.name);
        unique.push(f);
      }
    }
    const sorted = unique.slice().sort((a, b) => (a.name < b.name ? 1 : -1));
    const latest = sorted[0];
    if (latest && latest.appProperties && latest.appProperties.h === h) {
      st.backupDay = today;
      saveState();
      return "unchanged";
    }
    const same = unique.find(f => f.name === name);
    if (same) await updateFile(same.id, payload, { h });
    else await createFile(name, payload, { h });
    const names = new Set(unique.map(f => f.name));
    names.add(name);
    const keep = new Set(Array.from(names).sort().reverse().slice(0, KEEP_REMOTE_BACKUPS));
    for (const f of unique) if (!keep.has(f.name)) await deleteFile(f.id);
    st.backupDay = today;
    saveState();
    backupsCache = null;
    return "saved";
  }

  function setStatus(s, msg) {
    status = s;
    if (msg !== undefined) st.err = msg || "";
    renderPill();
    render();
  }

  async function run(reason) {
    if (!st.on) return null;
    if (busy) {
      dirty = true;
      return busy;
    }
    dirty = false;
    busy = (async () => {
      setStatus("syncing");
      try {
        if (navigator.onLine === false) {
          setStatus("offline");
          return false;
        }
        await STORAGE_READY;
        try {
          await getToken(false);
        } catch (e) {
          if (e instanceof TypeError) throw e;
          needAuth = true;
          setStatus("auth", "");
          armGesture();
          return false;
        }
        needAuth = false;
        let ok = false;
        for (let attempt = 0; attempt < 3 && !ok; attempt++) {
          const remote = await loadRemote();
          const local = snapshot();
          const base = await loadBase();
          const res = mergeData(local, remote.payload, base, { force: wipe });
          const lose = Object.keys(S.srs).length;
          if (res.localDeletes > 20 && res.localDeletes > lose * 0.3) await takeSnapshot("pre-merge");
          const info = applyMerged(res);
          const payload = buildPayload(res);
          if (!remote.payload || res.push || remote.extras.length) {
            const ph = await payloadHash(payload);
            if (remote.id) {
              const cur = await getVersion(remote.id);
              if (remote.version && cur !== remote.version) continue;
              await updateFile(remote.id, payload, { h: ph });
            } else {
              await createFile(MAIN, payload, { h: ph });
            }
            for (const id of remote.extras) await deleteFile(id);
          }
          await DB.kvPut("syncBase", makeBase(res));
          if (info.changed || info.deckDiff || info.settings || info.links) refreshUi(info);
          if (st.backupDay !== todayKey()) {
            try {
              await remoteBackup(payload);
            } catch (e) {}
          }
          ok = true;
        }
        if (!ok) throw new Error("Another device is syncing. Will retry.");
        wipe = false;
        st.last = Date.now();
        st.err = "";
        saveState();
        retryMs = 0;
        setStatus("idle", "");
        return true;
      } catch (e) {
        const offline = navigator.onLine === false || e instanceof TypeError;
        const fatal = e.status === 403 && !/rate limiting/.test(e.message);
        if (fatal) {
          token = null;
          if (scopeMissing) {
            scopeMissing = false;
            needAuth = true;
            setStatus("auth", e.message);
            armGesture();
          } else setStatus("error", e.message);
          return false;
        }
        retryMs = Math.min(300000, (retryMs || 15000) * 2);
        setStatus(offline ? "offline" : "error", offline ? "" : e.message || "Sync failed");
        clearTimeout(timer);
        timer = setTimeout(() => run("retry"), retryMs);
        return false;
      } finally {
        busy = null;
        if (dirty && st.on && status === "idle") {
          clearTimeout(timer);
          timer = setTimeout(() => run("again"), 2500);
        }
      }
    })();
    return busy;
  }

  function armGesture() {
    if (armed) return;
    armed = true;
    if (useRedirect()) return;
    document.addEventListener(
      "click",
      () => {
        armed = false;
        if (!st.on || !needAuth) return;
        if (Date.now() - lastGesture < 120000) return;
        lastGesture = Date.now();
        getToken(true).then(
          () => {
            needAuth = false;
            run("regain");
          },
          () => armGesture()
        );
      },
      { once: true, capture: true }
    );
  }

  api.touch = () => {
    if (applying) return;
    dirty = true;
    if (!st.on || !st.auto) return;
    clearTimeout(timer);
    timer = setTimeout(() => run("change"), 6000);
  };

  async function fetchUser(tk) {
    try {
      const r = await fetch(`${API}/about?fields=user(emailAddress,displayName,photoLink)`, { headers: { Authorization: "Bearer " + tk } });
      if (r.ok) {
        const j = (await r.json()).user || {};
        return { email: j.emailAddress || "", name: j.displayName || "", picture: j.photoLink || "" };
      }
    } catch (e) {}
    return {};
  }

  async function connect() {
    if (!clientId()) {
      toast("Add your Google client ID first");
      return;
    }
    try {
      setStatus("syncing");
      const tk = await getToken(true);
      const u = await fetchUser(tk);
      const prev = st.email;
      st.on = true;
      st.email = u.email || st.email || "";
      st.name = u.name || "";
      st.picture = u.picture || "";
      st.err = "";
      if (prev && prev !== st.email) await DB.kvDelete("syncBase");
      saveState();
      await takeSnapshot("pre-connect");
      toast("Connected to Google. Syncing…");
      await run("connect");
    } catch (e) {
      const msg = e.message === "popup_closed" || e.message === "popup_failed_to_open" ? "The Google sign-in window was closed or blocked. Allow pop-ups for this site and try again." : e.message || "Sign-in failed";
      dbg("popup-error", e.message);
      setStatus(st.on ? "error" : "off", msg);
      toast(msg);
    }
  }
  async function disconnect() {
    const tk = token && token.v;
    const rt = store.get(RT_KEY, "");
    if (rt && persistent()) workerCall("/revoke", { token: rt }).catch(() => {});
    store.remove(RT_KEY);
    st.on = false;
    st.mode = st.mode;
    st.email = "";
    st.name = "";
    st.picture = "";
    st.last = 0;
    saveState();
    token = null;
    store.remove(TOK_KEY);
    needAuth = false;
    clearTimeout(timer);
    await DB.kvDelete("syncBase");
    try {
      if (tk && window.google && window.google.accounts) window.google.accounts.oauth2.revoke(tk, () => {});
    } catch (e) {}
    setStatus("off", "");
    toast("Signed out. Your progress stays on this device.");
  }
  async function deleteCloud() {
    const ok = await dialogAsk({ title: "Delete cloud data?", message: "This permanently deletes the synced progress, every backup and every dataset copy stored in your Google Drive for HSK Hub. Data on this device is not touched.", okLabel: "Delete cloud data", danger: true });
    if (!ok) return;
    try {
      const files = await listFiles("trashed = false");
      for (const f of files) await deleteFile(f.id);
      if (typeof Mirror !== "undefined") Mirror.reset();
      cloudCache = null;
      await DB.kvDelete("syncBase");
      st.backupDay = "";
      saveState();
      backupsCache = null;
      toast("Cloud data deleted");
      render();
    } catch (e) {
      toast("Could not delete cloud data: " + (e.message || "error"));
    }
  }

  function adopt(payloadIn) {
    const p = normalize(payloadIn);
    const now = Date.now();
    applying = true;
    try {
      const srs = {};
      Object.keys(p.srs).forEach(k => (srs[k] = Object.assign({}, p.srs[k], { mt: now })));
      S.srs = srs;
      if (DB.ok) DB.markSrs();
      else store.set(K.srs, S.srs);
      S.links = Object.values(p.links).map(l => Object.assign({}, l, { mt: now }));
      store.set("hsk_hub_links", S.links);
      S.deck.clear();
      Object.keys(p.deck).forEach(k => S.deck.set(k, Object.assign({}, p.deck[k], { upd: now })));
      store.set(K.deck, Array.from(S.deck.values()));
      S.stats = { days: p.days, best: p.best };
      if (DB.ok) DB.markStats();
      else store.set(K.stats, S.stats);
      if (Object.keys(p.settings).length) {
        const keep = {};
        LOCAL_ONLY_SETTINGS.forEach(k => (keep[k] = S.settings[k]));
        S.settings = Object.assign({}, DEFAULT_SETTINGS, p.settings, keep);
      }
      S.misc.smt = now;
      S.misc.qbest = Math.max(num(S.misc.qbest), p.misc.qbest);
      S.misc.mocks = p.misc.mocks;
      store.set(K.settings, S.settings);
      store.set(K.misc, S.misc);
    } finally {
      applying = false;
    }
    wipe = true;
    applySettings();
    refreshBadges();
    if (VIEW_ENTER[S.route.name]) VIEW_ENTER[S.route.name]();
    dirty = true;
    if (st.on) run("restore");
  }

  async function listBackups() {
    const out = { remote: [], local: [], error: "" };
    const keys = (await DB.kvKeys("snap:")).sort().reverse();
    for (const k of keys) {
      const p = await DB.kvGet(k);
      if (p && p.srs) out.local.push({ key: k, label: k.slice(5), srs: Object.keys(p.srs).length, deck: Object.keys(p.deck || {}).length });
    }
    if (st.on) {
      try {
        const files = await listFiles(`name contains '${BK}' and trashed = false`);
        out.remote = files.sort((a, b) => (a.name < b.name ? 1 : -1)).map(f => ({ id: f.id, label: f.name.replace(BK, "").replace(".json", ""), size: num(f.size) }));
      } catch (e) {
        out.error = e.message || "Could not list backups";
      }
    }
    backupsCache = out;
    return out;
  }
  async function restoreRemote(id) {
    const ok = await dialogAsk({ title: "Restore this backup?", message: "Your current progress on this device is replaced by the backup, then synced to your other devices. A local snapshot is kept first.", okLabel: "Restore", danger: true });
    if (!ok) return;
    try {
      const p = await downloadJson(id);
      await takeSnapshot("pre-restore");
      adopt(p);
      toast("Backup restored");
    } catch (e) {
      toast("Could not restore: " + (e.message || "error"));
    }
  }
  async function restoreLocal(key) {
    const ok = await dialogAsk({ title: "Restore this snapshot?", message: "Your current progress on this device is replaced by the snapshot.", okLabel: "Restore", danger: true });
    if (!ok) return;
    const p = await DB.kvGet(key);
    if (!p) return toast("Snapshot not found");
    await takeSnapshot("pre-restore");
    adopt(p);
    toast("Snapshot restored");
  }
  async function backupNow() {
    if (!st.on) return;
    try {
      setStatus("syncing");
      await getToken(false);
      const r = await remoteBackup(snapshot());
      await takeSnapshot(todayKey());
      setStatus("idle", "");
      toast(r === "unchanged" ? "Nothing has changed since the last backup" : "Backup saved to Google Drive");
      backupsCache = null;
      render();
    } catch (e) {
      setStatus("error", e.message || "Backup failed");
    }
  }

  const ago = t => {
    if (!t) return "never";
    const s = Math.round((Date.now() - t) / 1000);
    if (s < 45) return "just now";
    if (s < 3600) return `${Math.round(s / 60)} min ago`;
    if (s < 86400) return `${Math.round(s / 3600)} h ago`;
    return new Date(t).toLocaleDateString();
  };

  function renderPill() {
    const el = $("#sync-pill");
    if (!el) return;
    if (!st.on) {
      el.hidden = true;
      return;
    }
    el.hidden = false;
    const map = { idle: ["Synced", ""], syncing: ["Syncing…", ""], error: ["Sync error", "off"], offline: ["Sync paused", ""], auth: ["Sign in to sync", "off"], off: ["", ""] };
    const m = map[status] || map.idle;
    el.textContent = m[0];
    el.className = "net-pill dict show" + (m[1] ? " bad" : "");
    el.title = st.email ? `Google account: ${st.email}` : "";
  }

  function render() {
    const box = $("#sync-card");
    if (!box || box.closest("[hidden]")) return;
    const cid = clientId();
    let body = "";
    if (!st.on) {
      body = `<p class="small muted">Sign in with Google to keep your progress in sync across phone, tablet and computer. Data is stored in a hidden app folder in your own Google Drive that only HSK Hub can open.</p>`;
      if (!cid) {
        body += `<div class="setting"><div><b>Google client ID</b><span class="d">Create a free OAuth client (Web application) in Google Cloud, add this site's address as an authorized JavaScript origin, then paste the client ID.</span></div></div><div class="row"><input class="input grow" id="sync-cid" placeholder="123456789-abc.apps.googleusercontent.com" aria-label="Google client ID" autocomplete="off" spellcheck="false"><button class="btn primary" data-act="sync-save-cid">Save</button></div>`;
      } else {
        body += `<div class="row mt"><button class="btn primary" data-act="sync-connect">${ico("globe")}Sign in with Google</button>${isStandalone() ? "" : `<button class="btn" data-act="sync-mode" data-m="${st.mode === "redirect" ? "popup" : "redirect"}">${st.mode === "redirect" ? "Use pop-up sign-in" : "Use full-page sign-in"}</button>`}${store.get(CID_KEY, "") ? `<button class="btn ghost" data-act="sync-clear-cid">Change client ID</button>` : ""}</div>`;
      }
      if (cid && !persistent()) body += `<div class="setting"><div><b>Stay-signed-in helper (optional)</b><span class="d">Paste your Cloudflare Worker address so Google sign-in lasts instead of expiring hourly.</span></div></div><div class="row"><input class="input grow" id="sync-worker" placeholder="https://hsk-hub-auth.yourname.workers.dev" aria-label="Sign-in helper address" autocomplete="off" spellcheck="false"><button class="btn" data-act="sync-save-worker">Save</button></div>`;
      if (cid && persistent() && store.get(WORKER_KEY, "")) body += `<p class="small muted mt-s">Stay-signed-in helper is on. <button class="btn sm ghost" data-act="sync-clear-worker">Remove</button></p>`;
      if (cid) body += `<p class="small muted mt-s">Sign-in opens Google in this window and returns here. In Google Cloud, add this exact address under Authorized redirect URIs:</p><p class="small"><code>${esc(redirectUri())}</code></p>`;
      if (st.err) body += `<p class="small mt-s" style="color:var(--seal)">${esc(st.err)}</p>`;
    } else {
      const label = { idle: "Up to date", syncing: "Syncing…", error: "Sync failed, retrying", offline: "Waiting for connection", auth: "Sign in again to resume", off: "" }[status] || "";
      const helperRow = persistent() ? "" : `<div class="setting"><div><b>Stay signed in: off</b><span class="d">Google sign-in expires every hour, so the app asks you to sign in again. Paste your Cloudflare Worker address to fix this.</span></div></div><div class="row"><input class="input grow" id="sync-worker" placeholder="https://hsk-hub-auth.yourname.workers.dev" aria-label="Sign-in helper address" autocomplete="off" spellcheck="false"><button class="btn primary" data-act="sync-save-worker">Save and test</button></div>`;
      body = `${helperRow}<div class="setting"><div style="display:flex;gap:.7rem;align-items:center">${st.picture ? `<img src="${esc(st.picture)}" alt="" width="36" height="36" style="border-radius:50%" referrerpolicy="no-referrer">` : ""}<div><b>${esc(st.name || st.email || "Google account")}</b><span class="d">${esc(st.email)}</span></div></div><span class="chip ${status === "idle" ? "jade" : ""}">${esc(label)}</span></div>
${persistent() && !store.get(RT_KEY, "") && !(status === "auth" || needAuth) ? `<div class="setting"><div><b>Stay signed in</b><span class="d">Sign in once more on this device to keep syncing without hourly sign-ins.</span></div><button class="btn primary" data-act="sync-reauth">Sign in</button></div>` : ""}${status === "auth" || needAuth ? `<div class="setting"><div><b>Sign-in needed</b><span class="d">Your Google sign-in expired. Tap to continue syncing.</span></div><button class="btn primary" data-act="sync-reauth">Sign in again</button></div>` : ""}
<div class="setting"><div><b>Last sync</b><span class="d">${esc(ago(st.last))}${st.err ? ` · ${esc(st.err)}` : ""}</span></div><button class="btn" data-act="sync-now" ${status === "syncing" ? "disabled" : ""}>${ico("repeat")}Sync now</button></div>
<div class="setting"><div><b>Automatic sync</b><span class="d">Sync a few seconds after changes, when you return to the app and every few minutes.</span></div><label class="switch"><input type="checkbox" data-act="sync-auto" ${st.auto ? "checked" : ""} aria-label="Automatic sync"><span></span></label></div>
<div class="setting"><div><b>Backups</b><span class="d">A daily copy is kept in Drive (last ${KEEP_REMOTE_BACKUPS}) and on this device (last ${KEEP_LOCAL_SNAPSHOTS}).</span></div><div class="row"><button class="btn" data-act="sync-backup-now">Back up now</button><button class="btn" data-act="sync-list">Show backups</button></div></div>
<div id="sync-backups">${backupsHTML()}</div>
<div class="setting"><div><b>Datasets in Drive</b><span class="d">Keep copies of the dictionary, grammar and sentence datasets in your Drive so the app still works if the original websites go offline.</span></div><div class="row"><button class="btn" data-act="mir-backup">Back up datasets</button></div></div>
<label class="small muted" style="display:flex;gap:.5rem;align-items:center"><input type="checkbox" id="mir-strokes"> Include stroke-order data for HSK 1–3 characters (larger)</label>
<p class="small muted" id="mir-status" aria-live="polite"></p>
<div class="setting"><div><b>Cloud storage</b><span class="d">See and delete what HSK Hub keeps in your Drive.</span></div><button class="btn" data-act="sync-cloud">Manage</button></div>
<div id="cloud-list">${cloudHTML()}</div>
<div class="row mt"><button class="btn" data-act="sync-disconnect">Sign out</button><button class="btn danger" data-act="sync-delete-cloud">Delete cloud data</button></div>`;
    }
    const log = store.get("hsk_hub_dbg", []);
    const diag = `<details class="mt"><summary class="small muted">Sign-in details</summary><p class="small muted">Stays signed in: ${persistent() ? (store.get(RT_KEY, "") ? "yes" : "helper set, sign in again") : "no helper"} · Method: ${useRedirect() ? "full page" : "pop-up"} · Installed app: ${isStandalone() ? "yes" : "no"} · Version: ${typeof APP_VERSION !== "undefined" ? APP_VERSION : "?"}</p><p class="small muted">Return address: <code>${esc(redirectUri())}</code></p>${log.map(l => `<p class="tiny muted">${new Date(l.t).toLocaleTimeString()} · ${esc(l.kind)} · ${esc(l.detail)}</p>`).join("")}</details>`;
    box.innerHTML = `<h2 class="sec">Google sync &amp; backup</h2>${body}${diag}`;
  }
  function backupsHTML() {
    const b = backupsCache;
    if (!b) return "";
    const rows = [];
    b.remote.forEach(r => rows.push(`<div class="setting"><div><b>Drive · ${esc(r.label)}</b><span class="d">${r.size ? Math.round(r.size / 1024) + " KB" : ""}</span></div><button class="btn sm" data-act="sync-restore" data-id="${esc(r.id)}">Restore</button></div>`));
    b.local.forEach(r => rows.push(`<div class="setting"><div><b>This device · ${esc(r.label)}</b><span class="d">${r.srs} review cards · ${r.deck} saved</span></div><button class="btn sm" data-act="sync-restore-local" data-key="${esc(r.key)}">Restore</button></div>`));
    if (b.error) rows.push(`<p class="small" style="color:var(--seal)">${esc(b.error)}</p>`);
    return rows.length ? rows.join("") : `<p class="small muted">No backups yet.</p>`;
  }

  A["sync-save-cid"] = () => {
    const v = ($("#sync-cid") || {}).value || "";
    if (!/^[\w.-]+\.apps\.googleusercontent\.com$/.test(v.trim())) return toast("That does not look like a Google client ID");
    store.set(CID_KEY, v.trim());
    tokenClient = null;
    render();
  };
  A["sync-save-worker"] = async () => {
    const v = (($("#sync-worker") || {}).value || "").trim().replace(/\/+$/, "");
    if (!/^https:\/\/[\w.-]+(:\d+)?$/.test(v)) return toast("Enter the Worker address, starting with https://");
    try {
      const res = await fetch(v + "/health");
      const d = await res.json();
      if (!d.ok) throw new Error("bad");
      if (!d.configured) return toast("The Worker answered but is missing GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET or ALLOWED_ORIGIN. Add them in Cloudflare, Settings, Variables, then deploy.");
    } catch (e) {
      return toast("Could not reach the Worker from this site. Check the address, and that ALLOWED_ORIGIN is exactly " + location.origin);
    }
    store.set(WORKER_KEY, v);
    dbg("helper-saved", v);
    toast(st.on ? "Helper works. Tap Sign in once more to stay signed in." : "Helper works. Now sign in with Google.");
    render();
  };
  A["sync-clear-worker"] = () => {
    store.remove(WORKER_KEY);
    store.remove(RT_KEY);
    render();
  };
  A["sync-clear-cid"] = () => {
    store.remove(CID_KEY);
    tokenClient = null;
    render();
  };
  A["sync-connect"] = () => connect();
  A["sync-now"] = () => run("manual");
  A["sync-auto"] = el => {
    st.auto = !!el.checked;
    saveState();
    if (st.auto) run("auto-on");
  };
  A["sync-disconnect"] = () => disconnect();
  A["sync-delete-cloud"] = () => deleteCloud();
  A["sync-backup-now"] = () => backupNow();
  A["sync-list"] = async () => {
    await listBackups();
    render();
  };
  A["sync-restore"] = el => restoreRemote(el.dataset.id);
  A["sync-restore-local"] = el => restoreLocal(el.dataset.key);

  let cloudCache = null;
  const fmtSize = n => (n >= 1048576 ? (n / 1048576).toFixed(1) + " MB" : Math.max(1, Math.round(n / 1024)) + " KB");
  async function loadCloud() {
    try {
      const files = await listFiles("trashed = false");
      cloudCache = { files, error: "" };
    } catch (e) {
      cloudCache = { files: [], error: e.message || "Could not read Drive" };
    }
    render();
  }
  function groupFiles(files) {
    const groups = [];
    const ds = new Map();
    files.forEach(f => {
      const m = /^hsk-hub-ds-(.+?)\.(\d+)of(\d+)\./.exec(f.name);
      if (m) {
        const g = ds.get(m[1]) || { kind: "ds", name: f.appProperties && f.appProperties.l ? f.appProperties.l : "Dataset " + m[1], ids: [], size: 0, time: f.modifiedTime };
        g.ids.push(f.id);
        g.size += num(f.size);
        ds.set(m[1], g);
      } else if (f.name === MAIN) groups.push({ kind: "sync", name: "Synced progress", ids: [f.id], size: num(f.size), time: f.modifiedTime });
      else if (f.name.startsWith(BK)) groups.push({ kind: "backup", name: "Backup " + f.name.replace(BK, "").replace(".json", ""), ids: [f.id], size: num(f.size), time: f.modifiedTime });
      else groups.push({ kind: "other", name: f.name, ids: [f.id], size: num(f.size), time: f.modifiedTime });
    });
    return groups.concat(Array.from(ds.values()));
  }
  function cloudHTML() {
    if (!cloudCache) return "";
    const groups = groupFiles(cloudCache.files);
    const total = groups.reduce((a, g) => a + g.size, 0);
    const label = { sync: "Progress", backup: "Backup", ds: "Dataset", other: "Other" };
    const rows = groups.sort((a, b) => (a.kind + a.name < b.kind + b.name ? -1 : 1)).map(g => `<div class="setting"><div><b>${esc(g.name)}</b><span class="d">${label[g.kind]} · ${fmtSize(g.size)}${g.time ? " · " + esc(new Date(g.time).toLocaleDateString()) : ""}</span></div><button class="btn sm danger" data-act="sync-del-file" data-ids="${esc(g.ids.join(","))}" data-name="${esc(g.name)}">Delete</button></div>`);
    const counts = { backup: groups.filter(g => g.kind === "backup").length, ds: groups.filter(g => g.kind === "ds").length };
    return `<p class="small muted mt">${groups.length} item${groups.length === 1 ? "" : "s"} in your Drive app folder, ${fmtSize(total)} in total.</p>${rows.join("") || '<p class="small muted">Nothing stored.</p>'}${cloudCache.error ? `<p class="small" style="color:var(--seal)">${esc(cloudCache.error)}</p>` : ""}<div class="row mt-s">${counts.backup ? `<button class="btn sm" data-act="sync-del-group" data-g="backup">Delete all ${counts.backup} backups</button>` : ""}${counts.ds ? `<button class="btn sm" data-act="sync-del-group" data-g="ds">Delete all datasets</button>` : ""}</div>`;
  }
  A["sync-cloud"] = () => loadCloud();
  A["sync-del-file"] = async el => {
    const ok = await dialogAsk({ title: "Delete from Google Drive?", message: `“${el.dataset.name}” will be permanently removed from your Drive app folder. Data on this device is not touched.`, okLabel: "Delete", danger: true });
    if (!ok) return;
    try {
      for (const id of el.dataset.ids.split(",")) await deleteFile(id);
      backupsCache = null;
      if (typeof Mirror !== "undefined") Mirror.reset();
      toast("Deleted");
      await loadCloud();
    } catch (e) {
      toast("Could not delete: " + (e.message || "error"));
    }
  };
  A["sync-del-group"] = async el => {
    const g = el.dataset.g;
    const ok = await dialogAsk({ title: g === "ds" ? "Delete all datasets?" : "Delete all backups?", message: g === "ds" ? "The dataset copies are removed from Drive. The app will fetch them from the original sources as before." : "All dated backups are removed from Drive. Your synced progress is kept.", okLabel: "Delete", danger: true });
    if (!ok) return;
    try {
      const groups = groupFiles(cloudCache ? cloudCache.files : await listFiles("trashed = false")).filter(x => x.kind === g);
      for (const x of groups) for (const id of x.ids) await deleteFile(id);
      backupsCache = null;
      if (typeof Mirror !== "undefined") Mirror.reset();
      toast("Deleted");
      await loadCloud();
    } catch (e) {
      toast("Could not delete: " + (e.message || "error"));
    }
  };
  api.drive = {
    ready: async () => {
      if (!st.on) return false;
      try {
        await getToken(false);
        return true;
      } catch (e) {
        return false;
      }
    },
    list: listFiles,
    createBytes,
    updateBytes,
    downloadBytes,
    remove: deleteFile,
    reloadCloud: () => (cloudCache ? loadCloud() : null)
  };
  api.render = () => {
    if (!backupsCache) listBackups().then(() => render()).catch(() => {});
    render();
  };
  api.wipeIntent = () => {
    wipe = true;
  };
  api.run = run;
  api.merge = mergeData;
  api.normalize = normalize;
  api.snapshot = snapshot;
  api.redirectUri = redirectUri;
  api.state = () => Object.assign({ status }, st);
  api.takeSnapshot = takeSnapshot;
  api.adopt = adopt;

  async function finishRedirect(r) {
    if (r.code) {
      try {
        const d = await workerCall("/token", { code: r.code, code_verifier: r.verifier, redirect_uri: r.redirectUri });
        if (d.refresh_token) store.set(RT_KEY, d.refresh_token);
        else dbg("no-refresh-token", "Google did not return a long-lived sign-in");
        r = { token: d.access_token, exp: Date.now() + (Number(d.expires_in) || 3600) * 1000 - 90000, scopeOk: !d.scope || d.scope.includes("drive.appdata"), silent: r.silent };
        if (!d.refresh_token) toast("Signed in, but Google did not issue a long-lived sign-in. Remove HSK Hub at myaccount.google.com/permissions and sign in again.");
      } catch (e) {
        dbg("exchange-failed", e.message);
        const msg = "Could not finish sign-in: " + (e.message || "helper error");
        setStatus(st.on ? "error" : "off", msg);
        toast(msg);
        return;
      }
    }
    if (r.error) {
      if (r.silent) {
        needAuth = true;
        if (st.on) setStatus("auth", "Sign in again to resume syncing");
      } else {
        const msg = r.error === "access_denied" ? "Sign-in was cancelled or this Google account is not allowed. If the app is in Testing mode, add your account under Test users." : r.error === "redirect_uri_mismatch" ? "Add " + redirectUri() + " under Authorized redirect URIs for your client ID." : "Google sign-in failed: " + r.error;
        setStatus(st.on ? "error" : "off", msg);
        toast(msg);
      }
      return;
    }
    if (!r.scopeOk) {
      const msg = "Drive permission was not granted. Sign in again and allow HSK Hub to store its data in your Google Drive.";
      st.fixConsent = true;
      saveState();
      setStatus(st.on ? "error" : "off", msg);
      toast(msg);
      return;
    }
    token = { v: r.token, exp: r.exp };
    store.set(TOK_KEY, token);
    if (r.silent && st.on) {
      run("resume");
      return;
    }
    const u = await fetchUser(token.v);
    const prev = st.email;
    st.on = true;
    st.email = u.email || st.email || "";
    st.name = u.name || "";
    st.picture = u.picture || "";
    st.err = "";
    if (prev && prev !== st.email) await DB.kvDelete("syncBase");
    saveState();
    await takeSnapshot("pre-connect");
    toast("Connected to Google. Syncing…");
    run("connect");
  }

  A["sync-reauth"] = () => {
    getToken(true).then(
      () => {
        needAuth = false;
        run("regain");
      },
      e => toast(e.message || "Sign-in failed")
    );
  };
  A["sync-mode"] = el => {
    st.mode = el.dataset.m;
    saveState();
    render();
  };

  api.init = () => {
    HOOKS.change = () => api.touch();
    renderPill();
    if (redirectResult) STORAGE_READY.then(() => finishRedirect(redirectResult));
    else
      STORAGE_READY.then(() => {
        if (!st.on || !useRedirect()) return;
        const saved = store.get(TOK_KEY, null);
        if (saved && saved.exp > Date.now()) return;
        if (persistent()) {
          if (!store.get(RT_KEY, "")) setStatus("auth", "Sign in once more to stay signed in");
          return;
        }
        if (Date.now() - store.get(SILENT_KEY, 0) > 120000) startRedirect(true);
        else setStatus("auth", "Tap Sign in to continue syncing");
      });
    STORAGE_READY.then(() => {
      if (Object.keys(S.srs).length || S.deck.size) setTimeout(() => takeSnapshot(todayKey()).catch(() => {}), 6000);
      if (st.on) {
        status = "idle";
        renderPill();
        setTimeout(() => run("start"), 1500);
      }
    });
    document.addEventListener("visibilitychange", () => {
      if (!st.on) return;
      if (document.visibilityState === "visible") {
        if (Date.now() - st.last > 90000) run("visible");
      } else if (dirty && st.auto) run("hidden");
    });
    window.addEventListener("online", () => st.on && run("online"));
    setInterval(() => {
      if (st.on && st.auto && document.visibilityState === "visible" && navigator.onLine !== false) run("tick");
    }, 300000);
  };

  return api;
})();
