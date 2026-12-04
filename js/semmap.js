let SEM_ANTONYMS = [];
let SEM_SYNONYMS = [];
let SEM_TOPICS = [];
let SEM_COLLOC = new Map();
let SEM_COLLOC_REV = new Map();
let SEM_DATA_READY = null;
function semLoadData() {
  if (SEM_DATA_READY) return SEM_DATA_READY;
  SEM_DATA_READY = loadLocalDataset("data/semantic.json", d => d && d.data && Array.isArray(d.data.antonyms)).then(d => {
    const data = d && d.data ? d.data : { antonyms: [], synonyms: [], topics: [], collocations: {} };
    SEM_ANTONYMS = data.antonyms || [];
    SEM_SYNONYMS = data.synonyms || [];
    SEM_TOPICS = data.topics || [];
    SEM_COLLOC = new Map(Object.entries(data.collocations || {}));
    SEM_COLLOC_REV = new Map();
    SEM_COLLOC.forEach((list, h) => list.forEach(o => SEM_COLLOC_REV.set(o, (SEM_COLLOC_REV.get(o) || []).concat([h]))));
    if (!d) SEM_DATA_READY = null;
    return !!d;
  });
  return SEM_DATA_READY;
}
const SEM_STOP = new Set("the a an of to in on for and or with as at by it is are be was were that this one some someone something sb sth etc used make have has get got from into out up down not very more most can may will also than then such other any each about over under after before between during per via his her their its our your my".split(" "));
const SEM_TYPES = [
  { id: "interact", name: "Interact", hint: "words used together" },
  { id: "intertwine", name: "Intertwine", hint: "similar or related" },
  { id: "contrast", name: "Contrast", hint: "opposites" }
];
const SEM_SRC = { curated: "Checked list", topic: "Same topic", sentences: "In sentences", family: "Same character", derived: "Guess", gloss: "Guess", mine: "Mine" };
const SEM = { center: "", off: new Set(), mineOnly: false, guess: false, auto: { interact: [], intertwine: [], contrast: [] }, token: 0, note: "", gloss: null, glossSize: 0, loading: false };

function semEntry(key) {
  const e = getEntry(key) || {};
  return { key, pinyin: e.pinyin || "", meaning: e.meaning || "", level: e.level || 0, known: !!getEntry(key) };
}
function semTokens(m) {
  return String(m || "")
    .toLowerCase()
    .split(/[^a-z]+/)
    .filter(t => t.length >= 3 && !SEM_STOP.has(t));
}
function semGloss() {
  if (SEM.gloss && SEM.glossSize === S.dict.size) return SEM.gloss;
  const map = new Map();
  S.dict.forEach((e, k) => {
    semTokens(e.meaning)
      .slice(0, 6)
      .forEach(t => {
        let set = map.get(t);
        if (!set) {
          set = new Set();
          map.set(t, set);
        }
        set.add(k);
      });
  });
  SEM.gloss = map;
  SEM.glossSize = S.dict.size;
  return map;
}
function semHidden(a, b, t) {
  return S.links.some(l => l.hide && !l.del && l.t === t && ((l.a === a && l.b === b) || (l.a === b && l.b === a)));
}
function semManual(center) {
  const out = [];
  S.links.forEach(l => {
    if (l.del || l.hide) return;
    if (l.a === center) out.push({ key: l.b, type: l.t, src: "mine", note: l.note || "", id: l.id });
    else if (l.b === center) out.push({ key: l.a, type: l.t, src: "mine", note: l.note || "", id: l.id });
  });
  return out;
}
const SEM_COLLOC_HAS = (w, k) => (SEM_COLLOC.get(w) || []).includes(k) || (SEM_COLLOC_REV.get(w) || []).includes(k);
const SEM_RANK = { curated: 5, topic: 3, sentences: 2.5, family: 2, derived: 1.2, gloss: 1 };
function semComputeAuto(w) {
  const auto = { interact: SEM.auto.interact.filter(x => x.for === w), intertwine: [], contrast: [] };
  const add = (type, key, src, score, why) => {
    if (!key || key === w) return;
    const list = auto[type];
    const hit = list.find(x => x.key === key);
    const rank = (SEM_RANK[src] || 0) * 10 + score;
    if (hit) {
      if (rank > hit.rank) Object.assign(hit, { src, score, why, rank, guess: src === "derived" || src === "gloss" });
      return;
    }
    list.push({ key, type, src, score, why, rank, guess: src === "derived" || src === "gloss", for: w });
  };
  SEM_ANTONYMS.forEach(([a, b]) => {
    if (a === w) add("contrast", b, "curated", 3, "opposite");
    else if (b === w) add("contrast", a, "curated", 3, "opposite");
  });
  SEM_SYNONYMS.forEach(g => {
    if (g.includes(w)) g.forEach(x => add("intertwine", x, "curated", 3, "near-synonym"));
  });
  SEM_TOPICS.forEach(g => {
    if (g.includes(w)) g.forEach(x => add("intertwine", x, "topic", 1, "same topic"));
  });
  (SEM_COLLOC.get(w) || []).forEach(x => add("interact", x, "curated", 3, `${w} + ${x}`));
  (SEM_COLLOC_REV.get(w) || []).forEach(x => add("interact", x, "curated", 3, `${x} + ${w}`));
  const chars = Array.from(w);
  if (chars.length >= 2) {
    SEM_ANTONYMS.forEach(([a, b]) => {
      if (a.length !== 1 || b.length !== 1) return;
      if (chars.includes(a)) {
        const alt = w.replace(a, b);
        if (alt !== w && S.dict.has(alt)) add("contrast", alt, "derived", 2, `swap ${a} for ${b}`);
      }
      if (chars.includes(b)) {
        const alt = w.replace(b, a);
        if (alt !== w && S.dict.has(alt)) add("contrast", alt, "derived", 2, `swap ${b} for ${a}`);
      }
    });
  }
  const entry = S.dict.get(w);
  if (chars.length === 1) {
    const fam = [];
    S.dict.forEach((e, k) => {
      if (k !== w && k.length <= 3 && k.includes(w)) fam.push(k);
    });
    fam
      .sort((a, b) => (S.levelOf.get(a) || 9) - (S.levelOf.get(b) || 9) || a.length - b.length)
      .slice(0, 6)
      .forEach(k => add("intertwine", k, "family", 1, `contains ${w}`));
  } else {
    chars.forEach(c => {
      if (S.dict.has(c)) add("intertwine", c, "family", 1.2, `part of ${w}`);
    });
    let n = 0;
    S.dict.forEach((e, k) => {
      if (n < 3 && k !== w && k.length > w.length && k.length <= w.length + 2 && k.includes(w)) {
        add("intertwine", k, "family", 1, `contains ${w}`);
        n++;
      }
    });
  }
  if (entry && entry.meaning) {
    const toks = Array.from(new Set(semTokens(entry.meaning))).slice(0, 8);
    if (toks.length) {
      const gl = semGloss();
      const score = new Map();
      toks.forEach(t => (gl.get(t) || new Set()).forEach(k => k !== w && score.set(k, (score.get(k) || 0) + 1)));
      Array.from(score.entries())
        .map(([k]) => {
          const other = new Set(semTokens((S.dict.get(k) || {}).meaning));
          const inter = toks.filter(t => other.has(t)).length;
          return [k, inter / Math.max(1, new Set(toks.concat(Array.from(other))).size)];
        })
        .filter(x => x[1] >= 0.4)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 4)
        .forEach(([k, j]) => add("intertwine", k, "gloss", j, "similar English meaning"));
    }
  }
  Object.keys(auto).forEach(t => {
    auto[t].sort((a, b) => b.rank - a.rank);
    auto[t] = auto[t].slice(0, 14);
  });
  return auto;
}
function semItems() {
  const w = SEM.center;
  const mine = semManual(w);
  const have = new Set(mine.map(m => m.type + "|" + m.key));
  const items = mine.slice();
  if (!SEM.mineOnly) {
    SEM_TYPES.forEach(t => {
      let shown = 0;
      SEM.auto[t.id].forEach(x => {
        if (have.has(t.id + "|" + x.key) || semHidden(w, x.key, t.id)) return;
        if (x.guess && !SEM.guess) return;
        if (shown >= 8) return;
        shown++;
        items.push({ key: x.key, type: t.id, src: x.src, note: x.why || "", guess: x.guess, count: x.n });
      });
    });
  }
  return items.filter(i => !SEM.off.has(i.type));
}

async function semLoadInteract(w) {
  const token = ++SEM.token;
  if (!NLP.available()) return;
  startCorpusIfAllowed();
  if (S.corpusState === "idle") return;
  try {
    await NLP.flush();
    await NLP.syncDict();
    const r = await NLP.call({ op: "collocates", word: w, limit: 12 });
    if (token !== SEM.token || SEM.center !== w) return;
    const base = SEM.auto.interact.filter(x => x.src !== "sentences");
    r.items.forEach(x => {
      const hit = base.find(b => b.key === x.w);
      if (hit) {
        hit.why += ` · also in ${x.n} sentence${x.n === 1 ? "" : "s"}`;
        hit.rank += 1;
      } else base.push({ key: x.w, type: "interact", src: "sentences", score: x.n, n: x.n, why: `together in ${x.n} of ${r.sentences} sentences`, rank: SEM_RANK.sentences * 10 + Math.min(9, x.n), guess: false, for: w });
    });
    SEM.auto.interact = base.sort((a, b) => b.rank - a.rank);
    SEM.note = r.sentences ? "" : S.corpusState === "loading" ? "Example sentences are still loading. More used-together words will appear when ready." : "No example sentences contain this word yet.";
  } catch (e) {
    SEM.note = "Used-together words from sentences are not available right now.";
  }
  semRender();
}
async function semEnsureLevels() {
  if (SEM.loading) return;
  SEM.loading = true;
  try {
    for (let l = 1; l <= 7; l++) {
      const before = S.dict.size;
      await loadVocabLevel(l).catch(() => {});
      if (S.dict.size !== before && SEM.center) {
        const keep = SEM.auto.interact.filter(x => x.src === "sentences" && !SEM_COLLOC_HAS(SEM.center, x.key));
        SEM.auto = semComputeAuto(SEM.center);
        SEM.auto.interact = SEM.auto.interact.concat(keep.filter(k => !SEM.auto.interact.some(a => a.key === k.key)));
        semRender();
      }
    }
  } finally {
    SEM.loading = false;
    semRender();
  }
}
function semSetCenter(w) {
  SEM.center = w;
  SEM.auto = semComputeAuto(w);
  SEM.note = "";
  semRender();
  semLoadInteract(w);
}

function semLayout(items) {
  const cx = 200;
  const cy = 200;
  const centers = { intertwine: -90, interact: 30, contrast: 150 };
  const groups = { interact: [], intertwine: [], contrast: [] };
  items.forEach(i => groups[i.type].push(i));
  const nodes = [];
  Object.keys(groups).forEach(t => {
    const g = groups[t];
    const k = g.length;
    const step = k <= 1 ? 0 : Math.min(k <= 3 ? 34 : 26, 112 / (k - 1));
    g.forEach((it, i) => {
      const a = (centers[t] + (k <= 1 ? 0 : -((k - 1) * step) / 2 + i * step)) * (Math.PI / 180);
      const r = step < 30 && i % 2 ? 176 : 124;
      nodes.push(Object.assign({ x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) }, it));
    });
  });
  return nodes;
}
function semSVG(items) {
  const nodes = semLayout(items);
  const w = SEM.center;
  const boxW = k => Math.min(92, 22 + 15 * Array.from(k).length);
  const edges = nodes.map(n => `<line class="sem-edge e-${n.type} ${n.src === "mine" ? "mine" : ""} ${n.guess ? "guess" : ""}" x1="200" y1="200" x2="${n.x.toFixed(1)}" y2="${n.y.toFixed(1)}"/>`).join("");
  const boxes = nodes
    .map(n => {
      const bw = boxW(n.key);
      return `<g class="sem-node n-${n.type} ${n.src === "mine" ? "mine" : ""} ${n.guess ? "guess" : ""}" data-act="map-open" data-key="${esc(n.key)}" role="button" tabindex="0" aria-label="${esc(n.key)}, ${n.type}"><rect x="${(n.x - bw / 2).toFixed(1)}" y="${(n.y - 17).toFixed(1)}" width="${bw}" height="34" rx="12"/><text x="${n.x.toFixed(1)}" y="${(n.y + 6).toFixed(1)}" text-anchor="middle" class="han">${esc(n.key)}</text></g>`;
    })
    .join("");
  const cw = boxW(w) + 14;
  return `<svg class="semmap-svg" viewBox="0 0 400 400" role="img" aria-label="Word map for ${esc(w)}">${edges}${boxes}<g class="sem-center"><rect x="${200 - cw / 2}" y="178" width="${cw}" height="44" rx="16"/><text x="200" y="208" text-anchor="middle" class="han">${esc(w)}</text></g></svg>`;
}
function semRow(it) {
  const e = semEntry(it.key);
  const t = SEM_TYPES.find(x => x.id === it.type);
  const tag = SEM_SRC[it.src] || "Auto";
  const acts =
    it.src === "mine"
      ? `<button class="btn sm ghost" data-act="map-remove" data-id="${esc(it.id)}">Remove</button>`
      : `<button class="btn sm ghost" data-act="map-pin" data-key="${esc(it.key)}" data-type="${it.type}" data-note="${esc(it.note || "")}">Pin</button><button class="btn sm ghost" data-act="map-hide" data-key="${esc(it.key)}" data-type="${it.type}">Hide</button>`;
  return `<div class="sem-row"><button class="sem-w" data-act="map-open" data-key="${esc(it.key)}"><span class="han">${esc(it.key)}</span><span class="py small">${esc(e.pinyin)}</span></button><div class="grow" style="min-width:0"><div class="small">${esc(shortMeaning(e.meaning, 2))}</div><div class="tiny muted"><span class="chip ${t.id}">${tag}</span> ${esc(it.note || "")}${e.known ? "" : " · not in the loaded HSK dictionary"}</div></div><div class="row" style="flex-wrap:nowrap">${acts}</div></div>`;
}
function semSuggest(q) {
  const s = String(q || "").trim().toLowerCase();
  if (!s) return [];
  const out = [];
  const hz = /[㐀-鿿]/.test(s);
  S.dict.forEach((e, k) => {
    if (out.length >= 40) return;
    if (hz ? k.includes(s) : (e.pn || "").startsWith(s.replace(/\s/g, "")) || String(e.meaning || "").toLowerCase().includes(s)) out.push(k);
  });
  return out.sort((a, b) => (S.levelOf.get(a) || 9) - (S.levelOf.get(b) || 9) || a.length - b.length).slice(0, 8);
}
function semRender() {
  const root = $("#map-root");
  if (!root) return;
  const w = SEM.center;
  if (!w) {
    root.innerHTML = `<div class="card"><h2 class="sec">Pick a word</h2><div class="row"><input class="input grow" id="map-q" placeholder="汉字, pinyin or English" aria-label="Search a word" autocomplete="off"><button class="btn primary" data-act="map-go">Show map</button></div><div id="map-sug" class="row mt-s"></div><p class="small muted mt">Start from any word. The map shows words used together with it, words that are similar or related, and its opposites. Links come from checked word lists and real example sentences. Weaker automatic guesses are hidden until you tap Show guesses. Add your own links too.</p></div>`;
    return;
  }
  const e = semEntry(w);
  const all = semItems();
  const counts = { interact: 0, intertwine: 0, contrast: 0 };
  semManual(w).forEach(m => counts[m.type]++);
  const autoAll = [];
  SEM_TYPES.forEach(t => SEM.auto[t.id].forEach(x => autoAll.push(x)));
  const chips = SEM_TYPES.map(t => {
    const n = all.filter(i => i.type === t.id).length;
    return `<button class="chip sem-chip ${t.id} ${SEM.off.has(t.id) ? "off" : "on"}" data-act="map-toggle" data-t="${t.id}" aria-pressed="${!SEM.off.has(t.id)}">${t.name} · ${n}<span class="tiny"> ${t.hint}</span></button>`;
  }).join("");
  const lists = SEM_TYPES.map(t => {
    const rows = all.filter(i => i.type === t.id).map(semRow).join("");
    return rows ? `<h3 class="sub sem-h ${t.id}">${t.name} <span class="small muted">${t.hint}</span></h3>${rows}` : "";
  }).join("");
  root.innerHTML = `<div class="grid g-wide" style="align-items:start"><div class="stack">
<div class="card"><div class="row" style="flex-wrap:nowrap"><input class="input grow" id="map-q" placeholder="Another word…" aria-label="Search a word" autocomplete="off"><button class="btn primary" data-act="map-go">Go</button></div><div id="map-sug" class="row mt-s"></div>
<div class="row between mt"><div><div class="han" style="font-size:2.2rem;line-height:1.1">${esc(w)}</div><div class="py">${esc(e.pinyin)}</div><div class="small">${esc(shortMeaning(e.meaning, 3)) || '<span class="muted">Not found in the loaded dictionary</span>'}</div></div><div class="row"><button class="btn sm" data-act="speak" data-t="${esc(w)}" aria-label="Listen">${ico("volume")}</button><button class="btn sm" data-act="open-word" data-key="${esc(w)}">Details</button><button class="btn sm" data-act="learn" data-key="${esc(w)}">Review</button></div></div></div>
<div class="card"><div class="row">${chips}<button class="chip sem-chip ${SEM.guess ? "on" : "off"}" data-act="map-guess" aria-pressed="${SEM.guess}">Show guesses</button><button class="chip sem-chip ${SEM.mineOnly ? "on" : "off"}" data-act="map-mine" aria-pressed="${SEM.mineOnly}">My links only</button></div>${SEM.loading ? '<p class="tiny muted mt-s">Loading more vocabulary so the map can find more words…</p>' : ""}${SEM.note ? `<p class="tiny muted mt-s">${esc(SEM.note)}</p>` : ""}${all.length ? semSVG(all) : '<div class="empty small">No links found yet. Add your own below.</div>'}</div></div>
<div class="stack"><div class="card"><h2 class="sec">Links</h2>${lists || '<p class="small muted">Nothing here yet.</p>'}</div>
<div class="card"><h2 class="sec">Add your own link</h2><div class="row"><select class="input" id="map-type" aria-label="Link type">${SEM_TYPES.map(t => `<option value="${t.id}">${t.name} (${t.hint})</option>`).join("")}</select></div><div class="row mt-s" style="flex-wrap:nowrap"><input class="input grow" id="map-target" placeholder="Word to link with ${esc(w)}" aria-label="Word to link" autocomplete="off"></div><div id="map-tsug" class="row mt-s"></div><div class="row mt-s" style="flex-wrap:nowrap"><input class="input grow" id="map-note" placeholder="Note (optional)" aria-label="Note" maxlength="200"><button class="btn primary" data-act="map-add">Add</button></div></div></div></div>`;
}

function semOpen(key) {
  const k = String(key || "").trim();
  if (!k) return;
  if (S.route.name === "map" && S.route.args[0] === k) semSetCenter(k);
  else location.hash = "#/map/" + encodeURIComponent(k);
}
function semAddLink(a, b, t, note) {
  const now = Date.now();
  const dup = S.links.find(l => !l.del && !l.hide && l.t === t && ((l.a === a && l.b === b) || (l.a === b && l.b === a)));
  if (dup) return toast("That link already exists");
  const hid = S.links.find(l => l.hide && !l.del && l.t === t && ((l.a === a && l.b === b) || (l.a === b && l.b === a)));
  if (hid) {
    hid.del = true;
    hid.mt = now;
  }
  S.links.push({ id: "l" + now.toString(36) + Math.random().toString(36).slice(2, 6), a, b, t, note: String(note || "").slice(0, 200), mt: now });
  persist.links();
  semRender();
}

A["map-open"] = el => {
  const d = $("#dlg-word");
  if (d && d.open) d.close();
  semOpen(el.dataset.key);
};
A["map-go"] = () => {
  const v = ($("#map-q") || {}).value || "";
  const hit = S.dict.has(v.trim()) ? v.trim() : semSuggest(v)[0];
  if (hit) semOpen(hit);
  else toast("No matching word found. Try 汉字, pinyin or English.");
};
A["map-toggle"] = el => {
  const t = el.dataset.t;
  if (SEM.off.has(t)) SEM.off.delete(t);
  else SEM.off.add(t);
  semRender();
};
A["map-guess"] = () => {
  SEM.guess = !SEM.guess;
  semRender();
};
A["map-mine"] = () => {
  SEM.mineOnly = !SEM.mineOnly;
  semRender();
};
A["map-add"] = () => {
  const raw = (($("#map-target") || {}).value || "").trim();
  const t = ($("#map-type") || {}).value || "interact";
  const note = ($("#map-note") || {}).value || "";
  const b = S.dict.has(raw) ? raw : /[㐀-鿿]/.test(raw) ? raw : semSuggest(raw)[0];
  if (!b) return toast("Type a Chinese word, or pinyin or English to find one");
  if (b === SEM.center) return toast("Choose a different word");
  semAddLink(SEM.center, b, t, note);
};
A["map-pin"] = el => semAddLink(SEM.center, el.dataset.key, el.dataset.type, el.dataset.note || "");
A["map-hide"] = el => {
  const now = Date.now();
  S.links.push({ id: "h" + now.toString(36) + Math.random().toString(36).slice(2, 5), a: SEM.center, b: el.dataset.key, t: el.dataset.type, note: "", hide: true, mt: now });
  persist.links();
  semRender();
  toast("Hidden from this map", {
    label: "Undo",
    run: () => {
      const l = S.links[S.links.length - 1];
      if (l && l.hide) {
        l.del = true;
        l.mt = Date.now();
        persist.links();
        semRender();
      }
    }
  });
};
A["map-remove"] = el => {
  const l = S.links.find(x => x.id === el.dataset.id);
  if (!l) return;
  l.del = true;
  l.mt = Date.now();
  persist.links();
  semRender();
  toast("Link removed", {
    label: "Undo",
    run: () => {
      l.del = false;
      delete l.del;
      l.mt = Date.now();
      persist.links();
      semRender();
    }
  });
};
A["map-sug"] = el => {
  const target = el.dataset.for === "target" ? $("#map-target") : $("#map-q");
  if (target) target.value = el.dataset.key;
  const box = el.dataset.for === "target" ? $("#map-tsug") : $("#map-sug");
  if (box) box.innerHTML = "";
  if (el.dataset.for !== "target") A["map-go"]();
};
document.addEventListener("input", e => {
  const id = e.target && e.target.id;
  if (id !== "map-q" && id !== "map-target") return;
  const box = id === "map-q" ? $("#map-sug") : $("#map-tsug");
  if (!box) return;
  box.innerHTML = semSuggest(e.target.value)
    .map(k => `<button class="chip" data-act="map-sug" data-key="${esc(k)}" data-for="${id === "map-q" ? "q" : "target"}"><span class="han">${esc(k)}</span> <span class="tiny">${esc(shortMeaning((S.dict.get(k) || {}).meaning, 1))}</span></button>`)
    .join("");
});
document.addEventListener("keydown", e => {
  if (e.key === "Enter" && e.target && e.target.id === "map-q") A["map-go"]();
  else if (e.key === "Enter" && e.target && e.target.id === "map-target") A["map-add"]();
  else if ((e.key === "Enter" || e.key === " ") && e.target && e.target.classList && e.target.classList.contains("sem-node")) {
    e.preventDefault();
    A["map-open"](e.target);
  }
});
document.addEventListener("corpus-ready", () => {
  if (S.route.name === "map" && SEM.center) semLoadInteract(SEM.center);
});

VIEW_ENTER.map = async () => {
  const root = $("#map-root");
  if (!SEM_ANTONYMS.length) {
    if (root) root.innerHTML = '<div class="card"><p class="small muted">Loading word links…</p></div>';
    const ok = await semLoadData();
    if (S.route.name !== "map") return;
    if (!ok) {
      root.innerHTML = '<div class="card"><p class="small">The word-link data could not be loaded. Check your connection and reload. If you saved dataset copies to Google Drive, use Settings, Restore datasets.</p></div>';
      return;
    }
  }
  const w = (S.route.args[0] || "").trim();
  if (w) {
    if (w !== SEM.center || !$("#map-root").children.length) semSetCenter(w);
    else semRender();
  } else semRender();
  semEnsureLevels();
};
