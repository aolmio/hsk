"use strict";
const Sync = (() => {
  const SCOPE = "https://www.googleapis.com/auth/drive.appdata";
  const MAIN = "hsk-hub-sync.json";
  const BK = "hsk-hub-backup-";
  const BK_FILE = "hsk-hub-backup.json";
  const DEFAULT_WORKER = "https://hsk-hub-auth.mchan448.workers.dev";
  const STATE_KEY = "hsk_hub_sync";
  const CID_KEY = "hsk_hub_gcid";
  const DEV_KEY = "hsk_hub_device";
  const API = "https://www.googleapis.com/drive/v3";
  const UPLOAD = "https://www.googleapis.com/upload/drive/v3";
  const TOMB_TTL = 120 * DAY;
  const KEEP_REMOTE_BACKUPS = 7;
  const BACKUP_GAP = 15 * 60 * 1000;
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
    if (own === "off") return "";
    const cfg = window.HSK_CONFIG && window.HSK_CONFIG.authWorkerUrl ? window.HSK_CONFIG.authWorkerUrl : "";
    return String(own || cfg || DEFAULT_WORKER || "").trim().replace(/\/+$/, "");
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
  let backupInfo = null;
  let infoLoading = false;
  let pointsCache = null;
  let tab = "overview";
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
  const LINK_KINDS = ["synonym", "antonym", "contrast", "related", "goes", "family"];
  const linkSig = l => [num(l.mt), l.del ? 1 : 0, l.hide ? 1 : 0, l.t, l.k || "", l.s || "", l.a, l.b, l.note || ""].join("|");
  function cleanLink(id, l) {
    if (!l || typeof l !== "object" || !LINK_TYPES.includes(l.t) || typeof l.a !== "string" || typeof l.b !== "string" || !l.a || !l.b) return null;
    const o = { id: String(id).slice(0, 48), a: l.a.slice(0, 60), b: l.b.slice(0, 60), t: l.t, note: String(l.note || "").slice(0, 200), mt: num(l.mt) };
    if (LINK_KINDS.includes(l.k)) o.k = l.k;
    if (typeof l.s === "string" && l.s) o.s = l.s.slice(0, 40);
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
      .slice(0, 20000)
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

  async function remoteBackup(payload, manual) {
    const h = await payloadHash(payload);
    const files = await listFiles(`name contains 'hsk-hub-backup' and trashed = false`);
    const mains = files.filter(f => f.name === BK_FILE);
    const legacy = files.filter(f => f.name !== BK_FILE);
    const main = mains[0];
    for (const extra of mains.slice(1)) await deleteFile(extra.id);
    const counts = { s: Object.keys(payload.srs || {}).length, d: Object.keys(payload.deck || {}).length, k: Object.values(payload.links || {}).filter(l => !l.del && !l.hide).length };
    const prev = main && main.appProperties ? main.appProperties : null;
    let result = "saved";
    if (prev && prev.h === h) result = "unchanged";
    else if (prev && !manual && num(prev.s) >= 20 && counts.s < num(prev.s) * 0.5) result = "protected";
    else {
      const props = { h, s: String(counts.s), d: String(counts.d), k: String(counts.k), at: String(Date.now()) };
      if (main) await updateFile(main.id, payload, props);
      else await createFile(BK_FILE, payload, props);
    }
    if (result !== "protected") for (const f of legacy) await deleteFile(f.id);
    st.backupAt = Date.now();
    saveState();
    backupInfo = null;
    return result;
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
          if (Date.now() - num(st.backupAt) > BACKUP_GAP) {
            try {
              await remoteBackup(payload);
              st.backupAt = Date.now();
              saveState();
              await takeSnapshot(todayKey()).catch(() => {});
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
      backupInfo = null;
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

  async function loadBackupInfo() {
    try {
      const files = await listFiles(`name = '${BK_FILE}' and trashed = false`);
      const f = files[0];
      const legacy = (await listFiles(`name contains '${BK}' and trashed = false`)).length;
      backupInfo = f ? { id: f.id, at: num(f.appProperties && f.appProperties.at) || Date.parse(f.modifiedTime) || 0, size: num(f.size), s: num(f.appProperties && f.appProperties.s), d: num(f.appProperties && f.appProperties.d), k: num(f.appProperties && f.appProperties.k), legacy } : { none: true, legacy };
    } catch (e) {
      backupInfo = { error: e.message || "Could not read Drive" };
    }
    render();
  }
  async function localPoints() {
    const out = [];
    const keys = (await DB.kvKeys("snap:")).sort().reverse();
    for (const k of keys) {
      const p = await DB.kvGet(k);
      if (p && p.srs) out.push({ key: k, label: k.slice(5), srs: Object.keys(p.srs).length, deck: Object.keys(p.deck || {}).length });
    }
    pointsCache = out;
    render();
  }
  async function restoreRemoteBackup() {
    if (!backupInfo || !backupInfo.id) return toast("There is no backup in Drive yet");
    const ok = await dialogAsk({ title: "Restore the Drive backup?", message: "Your progress on this device is replaced by the backup, then synced to your other devices. A snapshot of what you have now is kept on this device first.", okLabel: "Restore", danger: true });
    if (!ok) return;
    try {
      const p = await downloadJson(backupInfo.id);
      await takeSnapshot("pre-restore");
      adopt(p);
      toast("Backup restored");
    } catch (e) {
      toast("Could not restore: " + (e.message || "error"));
    }
  }
  async function restoreLocal(key) {
    const ok = await dialogAsk({ title: "Restore this restore point?", message: "Your progress on this device is replaced by this restore point, then synced to your other devices.", okLabel: "Restore", danger: true });
    if (!ok) return;
    const p = await DB.kvGet(key);
    if (!p) return toast("Restore point not found");
    await takeSnapshot("pre-restore");
    adopt(p);
    toast("Restore point applied");
  }
  async function backupNow() {
    if (!st.on) return;
    try {
      setStatus("syncing");
      await getToken(false);
      const r = await remoteBackup(snapshot(), true);
      await takeSnapshot(todayKey());
      setStatus("idle", "");
      toast(r === "unchanged" ? "The Drive backup already matches your progress" : "Drive backup updated");
      await loadBackupInfo();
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

  const fmtSize = n => (n >= 1048576 ? (n / 1048576).toFixed(1) + " MB" : n > 0 ? Math.max(1, Math.round(n / 1024)) + " KB" : "0 KB");
  const when = t => (t ? new Date(t).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "never");
  const statusText = () => ({ idle: "Up to date", syncing: "Syncing…", error: "Problem", offline: "Offline", auth: "Sign-in needed", off: "Not connected" }[status] || "");
  const tone = () => ({ idle: "ok", syncing: "info", error: "bad", offline: "warn", auth: "bad" }[status] || "");
  const tile = (title, value, sub, t) => `<div class="gs-tile ${t || ""}"><span class="gs-k">${title}</span><b class="gs-v">${value}</b><span class="gs-s">${sub}</span></div>`;
  const longOn = () => persistent() && !!store.get(RT_KEY, "");

  function diagHTML() {
    const log = store.get("hsk_hub_dbg", []);
    return `<details class="gs-fold"><summary>Sign-in details</summary><p class="small muted">Stays signed in: ${longOn() ? "yes" : persistent() ? "helper ready, sign in again" : "no helper"} · Method: ${useRedirect() ? "full page" : "pop-up"} · Installed app: ${isStandalone() ? "yes" : "no"} · Version: ${typeof APP_VERSION !== "undefined" ? APP_VERSION : "?"}</p><p class="small muted">Return address: <code>${esc(redirectUri())}</code></p><p class="small muted">Helper: <code>${esc(workerUrl() || "none")}</code></p>${log.map(l => `<p class="tiny muted">${new Date(l.t).toLocaleTimeString()} · ${esc(l.kind)} · ${esc(l.detail)}</p>`).join("")}</details>`;
  }

  function setupHTML() {
    const cid = clientId();
    const own = store.get(WORKER_KEY, "");
    const step = (n, done, title, body) => `<li class="gs-step ${done ? "done" : ""}"><span class="gs-n">${done ? ico("check") : n}</span><div class="grow" style="min-width:0"><b>${title}</b>${body}</div></li>`;
    const s1 = cid
      ? `<span class="d">Saved. ${store.get(CID_KEY, "") ? `<button class="btn sm ghost" data-act="sync-clear-cid">Change</button>` : ""}</span>`
      : `<span class="d">Paste the client ID of your Google Cloud web application.</span><div class="row mt-s"><input class="input grow" id="sync-cid" placeholder="123456789-abc.apps.googleusercontent.com" aria-label="Google client ID" autocomplete="off" spellcheck="false"><button class="btn primary" data-act="sync-save-cid">Save</button></div>`;
    const s2 = `<span class="d">${persistent() ? "Ready. Sign-in will last instead of expiring every hour." : "Optional. Keeps you signed in."}</span><p class="tiny muted" style="word-break:break-all">${esc(workerUrl() || "")}</p><details class="gs-fold"><summary>Use a different helper</summary><div class="row mt-s"><input class="input grow" id="sync-worker" placeholder="https://hsk-hub-auth.yourname.workers.dev" aria-label="Sign-in helper address" autocomplete="off" spellcheck="false"><button class="btn" data-act="sync-save-worker">Check and save</button></div>${own ? `<button class="btn sm ghost mt-s" data-act="sync-clear-worker">Back to the default helper</button>` : ""}${own !== "off" ? `<button class="btn sm ghost mt-s" data-act="sync-off-worker">Do not use a helper</button>` : ""}</details>`;
    const s3 = `<div class="row mt-s"><button class="btn primary" data-act="sync-connect" ${cid ? "" : "disabled"}>${ico("globe")}Sign in with Google</button>${isStandalone() ? "" : `<button class="btn ghost" data-act="sync-mode" data-m="${st.mode === "redirect" ? "popup" : "redirect"}">${st.mode === "redirect" ? "Use pop-up sign-in" : "Use full-page sign-in"}</button>`}</div>`;
    return `<p class="small muted">Keep your progress, saved words and settings in sync on every device, with a backup and copies of the datasets stored in a hidden folder of your own Google Drive. Only HSK Hub can open that folder.</p><ol class="gs-steps">${step(1, !!cid, "Google client ID", s1)}${step(2, persistent(), "Stay-signed-in helper", s2)}${step(3, false, "Sign in", s3)}</ol>${st.err ? `<p class="small mt-s" style="color:var(--seal)">${esc(st.err)}</p>` : ""}<details class="gs-fold"><summary>Google Cloud setup help</summary><p class="small muted">In Google Cloud, create a Web application OAuth client, enable the Google Drive API, and add these under the client. Authorized JavaScript origin: <code>${esc(location.origin)}</code>. Authorized redirect URI: <code>${esc(redirectUri())}</code></p></details>${diagHTML()}`;
  }

  function overviewHTML() {
    const bk = backupInfo && backupInfo.at ? when(backupInfo.at) : st.backupAt ? when(st.backupAt) : "Not yet";
    let alert = "";
    if (status === "auth" || needAuth) alert = `<div class="gs-alert bad"><span>Your Google sign-in expired.</span><button class="btn sm primary" data-act="sync-reauth">Sign in again</button></div>`;
    else if (persistent() && !longOn()) alert = `<div class="gs-alert warn"><span>The stay-signed-in helper is ready. Sign in once more on this device to turn it on.</span><button class="btn sm primary" data-act="sync-reauth">Sign in</button></div>`;
    return `${alert}<div class="gs-tiles">${tile("Sync", statusText(), "Last sync " + ago(st.last), tone())}${tile("Stay signed in", longOn() ? "On" : "Off", longOn() ? "Renews by itself" : "Asks every hour", longOn() ? "ok" : "warn")}${tile("Drive backup", esc(bk), "One file, overwritten", backupInfo && backupInfo.at ? "ok" : "")}${tile("Datasets", (st.dsCount || 0) + " in Drive", st.dsMissing > 0 ? st.dsMissing + " missing, see Datasets" : st.dsMissing === 0 ? "Complete" : "Used if sources fail", st.dsMissing > 0 ? "warn" : st.dsCount ? "ok" : "")}</div>${st.err && !alert ? `<p class="small" style="color:var(--seal)">${esc(st.err)}</p>` : ""}<div class="setting"><div><b>Automatic sync</b><span class="d">A few seconds after changes, when you return to the app, and every few minutes.</span></div><label class="switch"><input type="checkbox" data-act="sync-auto" ${st.auto ? "checked" : ""} aria-label="Automatic sync"><span></span></label></div><div class="row mt"><button class="btn" data-act="sync-disconnect">Sign out of Google</button></div>${diagHTML()}`;
  }

  function backupHTML() {
    const b = backupInfo;
    let facts;
    if (!b) facts = '<p class="small muted">Reading Drive…</p>';
    else if (b.error) facts = `<p class="small" style="color:var(--seal)">${esc(b.error)}</p>`;
    else if (b.none) facts = '<p class="small muted">There is no backup in Drive yet. Tap Back up now.</p>';
    else facts = `<dl class="gs-facts"><div><dt>Last updated</dt><dd>${esc(when(b.at))}</dd></div><div><dt>Review cards</dt><dd>${b.s.toLocaleString()}</dd></div><div><dt>Saved words</dt><dd>${b.d.toLocaleString()}</dd></div><div><dt>Word-map links</dt><dd>${b.k.toLocaleString()}</dd></div><div><dt>File size</dt><dd>${fmtSize(b.size)}</dd></div></dl>`;
    const legacy = b && b.legacy ? `<p class="tiny muted">${b.legacy} older dated backup file${b.legacy === 1 ? "" : "s"} will be removed on the next backup.</p>` : "";
    const pts = pointsCache ? (pointsCache.length ? pointsCache.map(r => `<div class="setting"><div><b>${esc(r.label)}</b><span class="d">${r.srs.toLocaleString()} review cards · ${r.deck.toLocaleString()} saved words</span></div><button class="btn sm" data-act="sync-restore-local" data-key="${esc(r.key)}">Restore</button></div>`).join("") : '<p class="small muted">None yet.</p>') : '<p class="small muted">Loading…</p>';
    return `<div class="gs-card"><h3 class="gs-h">Backup in Google Drive</h3><p class="small muted">There is a single backup file. Each new backup overwrites the old one, so it always holds your latest progress. It updates by itself after changes, at most every 15 minutes. A backup that would suddenly shrink your progress is refused.</p>${facts}${legacy}<div class="row mt"><button class="btn primary" data-act="sync-backup-now">Back up now</button><button class="btn" data-act="sync-restore" ${b && b.id ? "" : "disabled"}>Restore from this backup</button></div></div><details class="gs-fold" ${pointsCache && pointsCache.length ? "" : ""}><summary>Restore points on this device${pointsCache ? ` (${pointsCache.length})` : ""}</summary><p class="tiny muted">Automatic safety copies kept only on this device, one per day for the last ${KEEP_LOCAL_SNAPSHOTS} days.</p>${pts}</details>`;
  }

  function storageHTML() {
    if (!cloudCache) return '<p class="small muted">Reading Drive…</p>';
    const groups = groupFiles(cloudCache.files);
    const total = groups.reduce((a, g) => a + g.size, 0);
    const prog = groups.filter(g => g.kind === "sync");
    const back = groups.filter(g => g.kind === "backup");
    const ds = groups.filter(g => g.kind === "ds");
    const other = groups.filter(g => g.kind === "other");
    const row = (g, label) => `<div class="setting"><div><b>${esc(g.name)}</b><span class="d">${label} · ${fmtSize(g.size)}${g.time ? " · " + esc(new Date(g.time).toLocaleDateString()) : ""}</span></div><button class="btn sm danger" data-act="sync-del-file" data-ids="${esc(g.ids.join(","))}" data-name="${esc(g.name)}">Delete</button></div>`;
    const dsSize = ds.reduce((a, g) => a + g.size, 0);
    return `<p class="small muted">${fmtSize(total)} used in the hidden HSK Hub folder of your Drive.</p>${prog.map(g => row(g, "Synced progress")).join("")}${back.map(g => row(g, "Backup")).join("")}<div class="setting"><div><b>Dataset copies</b><span class="d">${ds.length} dataset${ds.length === 1 ? "" : "s"} · ${fmtSize(dsSize)}</span></div>${ds.length ? `<button class="btn sm danger" data-act="sync-del-group" data-g="ds">Delete all</button>` : ""}</div>${ds.length ? `<details class="gs-fold"><summary>Show datasets</summary>${ds.map(g => row(g, "Dataset")).join("")}</details>` : ""}${other.map(g => row(g, "Other")).join("")}${cloudCache.error ? `<p class="small" style="color:var(--seal)">${esc(cloudCache.error)}</p>` : ""}<div class="row mt"><button class="btn danger" data-act="sync-delete-cloud">Delete everything in Drive</button></div>`;
  }

  function render() {
    const box = $("#sync-card");
    if (!box || box.closest("[hidden]")) return;
    let inner;
    if (!st.on) inner = setupHTML();
    else {
      const avatar = st.picture ? `<img src="${esc(st.picture)}" alt="" width="40" height="40" referrerpolicy="no-referrer">` : `<span class="gs-avatar">${esc((st.name || st.email || "G").slice(0, 1).toUpperCase())}</span>`;
      const tabs = [["overview", "Overview"], ["backup", "Backup"], ["datasets", "Datasets"], ["storage", "Storage"]];
      const body = tab === "backup" ? backupHTML() : tab === "datasets" ? '<div id="gs-ds"><p class="small muted">Loading…</p></div>' : tab === "storage" ? storageHTML() : overviewHTML();
      inner = `<div class="gs-head"><div class="gs-account">${avatar}<div style="min-width:0"><b>${esc(st.name || "Google account")}</b><span class="d">${esc(st.email || "")}</span></div></div><div class="gs-head-actions"><span class="gs-pill ${tone()}">${statusText()}</span><button class="btn sm" data-act="sync-now" ${status === "syncing" ? "disabled" : ""}>${ico("repeat")}Sync now</button></div></div><div class="gs-tabs" role="tablist">${tabs.map(([id, label]) => `<button role="tab" class="gs-tab ${tab === id ? "on" : ""}" aria-selected="${tab === id}" data-act="sync-tab" data-t="${id}">${label}</button>`).join("")}</div><div class="gs-panel" role="tabpanel">${body}</div>`;
    }
    box.innerHTML = `<h2 class="sec">Google sync &amp; backup</h2>${inner}`;
    if (st.on && tab === "datasets") loadModule("mirror").then(() => Mirror.renderPanel(), () => {});
    if (st.on && (tab === "overview" || tab === "backup") && backupInfo === null && !infoLoading) {
      infoLoading = true;
      loadBackupInfo().finally(() => (infoLoading = false));
    }
  }

  function enterTab() {
    if (!st.on) return;
    if (tab === "overview" || tab === "backup") {
      if (!backupInfo) loadBackupInfo();
      if (tab === "backup") localPoints();
    } else if (tab === "storage") loadCloud();
    render();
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
  A["sync-off-worker"] = () => {
    store.set(WORKER_KEY, "off");
    store.remove(RT_KEY);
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
  A["sync-restore-local"] = el => restoreLocal(el.dataset.key);

  let cloudCache = null;
  async function loadCloud() {
    try {
      cloudCache = { files: await listFiles("trashed = false"), error: "" };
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
        const g = ds.get(m[1]) || { kind: "ds", base: m[1], name: f.appProperties && f.appProperties.l ? f.appProperties.l : "Dataset " + m[1], ids: [], size: 0, time: f.modifiedTime };
        g.ids.push(f.id);
        g.size += num(f.size);
        ds.set(m[1], g);
      } else if (f.name === MAIN) groups.push({ kind: "sync", name: "Synced progress", ids: [f.id], size: num(f.size), time: f.modifiedTime });
      else if (f.name === BK_FILE || f.name.startsWith(BK)) groups.push({ kind: "backup", name: f.name === BK_FILE ? "Backup" : "Old backup " + f.name.replace(BK, "").replace(".json", ""), ids: [f.id], size: num(f.size), time: f.modifiedTime });
      else groups.push({ kind: "other", name: f.name, ids: [f.id], size: num(f.size), time: f.modifiedTime });
    });
    return groups.concat(Array.from(ds.values()));
  }
  A["sync-tab"] = el => {
    tab = el.dataset.t;
    enterTab();
  };
  A["sync-restore"] = () => restoreRemoteBackup();
  A["sync-del-file"] = async el => {
    const ok = await dialogAsk({ title: "Delete from Google Drive?", message: `“${el.dataset.name}” will be permanently removed from your Drive app folder. Data on this device is not touched.`, okLabel: "Delete", danger: true });
    if (!ok) return;
    try {
      for (const id of el.dataset.ids.split(",")) await deleteFile(id);
      backupInfo = null;
      if (typeof Mirror !== "undefined") Mirror.reset();
      toast("Deleted");
      await loadCloud();
    } catch (e) {
      toast("Could not delete: " + (e.message || "error"));
    }
  };
  A["sync-del-group"] = async el => {
    const g = el.dataset.g;
    const ok = await dialogAsk({ title: "Delete all dataset copies?", message: "The dataset copies are removed from Drive. The app will fetch them from the original sources as before.", okLabel: "Delete", danger: true });
    if (!ok) return;
    try {
      const groups = groupFiles(cloudCache ? cloudCache.files : await listFiles("trashed = false")).filter(x => x.kind === g);
      for (const x of groups) for (const id of x.ids) await deleteFile(id);
      st.dsCount = 0;
      saveState();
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
    render();
    enterTab();
  };
  api.note = (k, v) => {
    st[k] = v;
    saveState();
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
