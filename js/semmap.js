"use strict";
const SEM_KINDS = [
  { id: "synonym", sym: "=", name: "Synonym", hint: "same or very close meaning", group: "intertwine" },
  { id: "antonym", sym: "≠", name: "Antonym", hint: "opposite meaning", group: "contrast" },
  { id: "contrast", sym: "⇄", name: "Contrast", hint: "looks alike but differs in nuance or use", group: "contrast" },
  { id: "related", sym: "~", name: "Related", hint: "connected in topic or feeling", group: "intertwine" },
  { id: "goes", sym: "⋈", name: "Goes with", hint: "used together (collocation)", group: "interact" },
  { id: "family", sym: "→", name: "Word family", hint: "grows from or turns into", group: "intertwine" }
];
const SEM_KIND = {};
SEM_KINDS.forEach(k => (SEM_KIND[k.id] = k));
const SEM_OPS = { "!=": "antonym", "≠": "antonym", "<>": "antonym", "⇄": "contrast", "⇆": "contrast", "↔": "contrast", "/": "contrast", "=": "synonym", "==": "synonym", "~": "related", "⋈": "goes", "|": "goes", "→": "family", "->": "family", "⟶": "family", ">": "family" };
const SEM_OP_RE = "!=|<>|->|==|≠|⇄|⇆|↔|=|~|⋈|→|⟶|\\||\\/|>";
const SEM_STOP = new Set("the a an of to in on for and or with as at by it is are be was were that this one some someone something sb sth etc used make have has get got from into out up down not very more most can may will also than then such other any each about over under after before between during per via his her their its our your my".split(" "));
const SEM_SRC = { curated: "Checked list", topic: "Same topic", sentences: "In sentences", family: "Same character", derived: "Guess", gloss: "Guess", mine: "Mine", imported: "Imported" };
const SEM_MAX_LINKS = 8000;
const SEM = { center: "", off: new Set(), mineOnly: false, guess: false, auto: {}, token: 0, note: "", gloss: null, glossSize: 0, eng: null, engSize: 0, loading: false, importPreview: "" };
SEM_KINDS.forEach(k => (SEM.auto[k.id] = []));

let SEM_ANTONYMS = [];
let SEM_SYNONYMS = [];
let SEM_TOPICS = [];
let SEM_CONTRASTS = [];
let SEM_COLLOC = new Map();
let SEM_COLLOC_REV = new Map();
let SEM_DATA_READY = null;
function semLoadData() {
  if (SEM_DATA_READY) return SEM_DATA_READY;
  SEM_DATA_READY = loadLocalDataset("data/semantic.json", d => d && d.data && Array.isArray(d.data.antonyms)).then(d => {
    const data = d && d.data ? d.data : {};
    SEM_ANTONYMS = data.antonyms || [];
    SEM_SYNONYMS = data.synonyms || [];
    SEM_TOPICS = data.topics || [];
    SEM_CONTRASTS = data.contrasts || [];
    SEM_COLLOC = new Map(Object.entries(data.collocations || {}));
    SEM_COLLOC_REV = new Map();
    SEM_COLLOC.forEach((list, h) => list.forEach(o => SEM_COLLOC_REV.set(o, (SEM_COLLOC_REV.get(o) || []).concat([h]))));
    if (!d) SEM_DATA_READY = null;
    return !!d;
  });
  return SEM_DATA_READY;
}

const SEM_COLLOC_HAS = (w, k) => (SEM_COLLOC.get(w) || []).includes(k) || (SEM_COLLOC_REV.get(w) || []).includes(k);
const SEM_RANK = { curated: 5, topic: 3, sentences: 2.5, family: 2, derived: 1.2, gloss: 1 };
const semHasZh = s => /[㐀-鿿]/.test(s);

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
function semEnglishIndex() {
  if (SEM.eng && SEM.engSize === S.dict.size) return SEM.eng;
  const map = new Map();
  S.dict.forEach((e, k) => {
    String(e.meaning || "")
      .split(/[;,]/)
      .forEach(g => {
        const t = g
          .toLowerCase()
          .replace(/\([^)]*\)/g, "")
          .replace(/^(to|a|an|the)\s+/, "")
          .trim();
        if (!t) return;
        let set = map.get(t);
        if (!set) {
          set = new Set();
          map.set(t, set);
        }
        set.add(k);
      });
  });
  SEM.eng = map;
  SEM.engSize = S.dict.size;
  return map;
}

function semKindOf(l) {
  if (l.k && SEM_KIND[l.k]) return l.k;
  return { interact: "goes", intertwine: "related", contrast: "antonym" }[l.t] || "related";
}
const semDirectional = kind => kind === "family";
function semSame(l, a, b, kind) {
  if (semKindOf(l) !== kind) return false;
  if (l.a === a && l.b === b) return true;
  return !semDirectional(kind) && l.a === b && l.b === a;
}
function semHidden(a, b, kind) {
  return S.links.some(l => l.hide && !l.del && semSame(l, a, b, kind));
}
function semManual(center) {
  const out = [];
  S.links.forEach(l => {
    if (l.del || l.hide) return;
    const kind = semKindOf(l);
    if (l.a === center) out.push({ key: l.b, kind, src: l.s ? "imported" : "mine", note: l.note || "", id: l.id, set: l.s || "", dir: "out" });
    else if (l.b === center) out.push({ key: l.a, kind, src: l.s ? "imported" : "mine", note: l.note || "", id: l.id, set: l.s || "", dir: semDirectional(kind) ? "in" : "out" });
  });
  return out;
}
function semActiveLinks() {
  return S.links.filter(l => !l.del && !l.hide).length;
}

function semComputeAuto(w) {
  const auto = {};
  SEM_KINDS.forEach(k => (auto[k.id] = k.id === "goes" ? SEM.auto.goes.filter(x => x.for === w && x.src === "sentences") : []));
  const add = (kind, key, src, score, why) => {
    if (!key || key === w) return;
    const list = auto[kind];
    const hit = list.find(x => x.key === key);
    const rank = (SEM_RANK[src] || 0) * 10 + score;
    const guess = src === "derived" || src === "gloss";
    if (hit) {
      if (rank > hit.rank) Object.assign(hit, { src, score, why, rank, guess });
      return;
    }
    list.push({ key, kind, src, score, why, rank, guess, for: w });
  };
  SEM_ANTONYMS.forEach(([a, b]) => {
    if (a === w) add("antonym", b, "curated", 3, "opposite");
    else if (b === w) add("antonym", a, "curated", 3, "opposite");
  });
  SEM_CONTRASTS.forEach(([a, b]) => {
    if (a === w) add("contrast", b, "curated", 3, "easy to mix up");
    else if (b === w) add("contrast", a, "curated", 3, "easy to mix up");
  });
  SEM_SYNONYMS.forEach(g => {
    if (g.includes(w)) g.forEach(x => add("synonym", x, "curated", 3, "near-synonym"));
  });
  SEM_TOPICS.forEach(g => {
    if (g.includes(w)) g.forEach(x => add("related", x, "topic", 1, "same topic"));
  });
  (SEM_COLLOC.get(w) || []).forEach(x => add("goes", x, "curated", 3, `${w} + ${x}`));
  (SEM_COLLOC_REV.get(w) || []).forEach(x => add("goes", x, "curated", 3, `${x} + ${w}`));
  const chars = Array.from(w);
  if (chars.length >= 2) {
    SEM_ANTONYMS.forEach(([a, b]) => {
      if (a.length !== 1 || b.length !== 1) return;
      if (chars.includes(a)) {
        const alt = w.replace(a, b);
        if (alt !== w && S.dict.has(alt)) add("antonym", alt, "derived", 2, `swap ${a} for ${b}`);
      }
      if (chars.includes(b)) {
        const alt = w.replace(b, a);
        if (alt !== w && S.dict.has(alt)) add("antonym", alt, "derived", 2, `swap ${b} for ${a}`);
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
      .forEach(k => add("family", k, "family", 1, `contains ${w}`));
  } else {
    chars.forEach(c => {
      if (S.dict.has(c)) add("family", c, "family", 1.2, `part of ${w}`);
    });
    let n = 0;
    S.dict.forEach((e, k) => {
      if (n < 3 && k !== w && k.length > w.length && k.length <= w.length + 2 && k.includes(w)) {
        add("family", k, "family", 1, `contains ${w}`);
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
        .forEach(([k, j]) => add("synonym", k, "gloss", j, "similar English meaning"));
    }
  }
  SEM_KINDS.forEach(k => {
    auto[k.id].sort((a, b) => b.rank - a.rank);
    auto[k.id] = auto[k.id].slice(0, 14);
  });
  return auto;
}
function semItems() {
  const w = SEM.center;
  const mine = semManual(w);
  const have = new Set(mine.map(m => m.kind + "|" + m.key));
  const items = mine.slice();
  if (!SEM.mineOnly) {
    SEM_KINDS.forEach(k => {
      let shown = 0;
      SEM.auto[k.id].forEach(x => {
        if (have.has(k.id + "|" + x.key) || semHidden(w, x.key, k.id)) return;
        if (x.guess && !SEM.guess) return;
        if (shown >= 8) return;
        shown++;
        items.push({ key: x.key, kind: k.id, src: x.src, note: x.why || "", guess: x.guess, dir: "out" });
      });
    });
  }
  return items.filter(i => !SEM.off.has(i.kind));
}

async function semLoadGoes(w) {
  const token = ++SEM.token;
  if (!NLP.available()) return;
  startCorpusIfAllowed();
  if (S.corpusState === "idle") return;
  try {
    await NLP.flush();
    await NLP.syncDict();
    const r = await NLP.call({ op: "collocates", word: w, limit: 12 });
    if (token !== SEM.token || SEM.center !== w) return;
    const base = SEM.auto.goes.filter(x => x.src !== "sentences");
    r.items.forEach(x => {
      const hit = base.find(b => b.key === x.w);
      if (hit) {
        hit.why += ` · also in ${x.n} sentence${x.n === 1 ? "" : "s"}`;
        hit.rank += 1;
      } else base.push({ key: x.w, kind: "goes", src: "sentences", score: x.n, n: x.n, why: `together in ${x.n} of ${r.sentences} sentences`, rank: SEM_RANK.sentences * 10 + Math.min(9, x.n), guess: false, for: w });
    });
    SEM.auto.goes = base.sort((a, b) => b.rank - a.rank);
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
        const keep = SEM.auto.goes.filter(x => x.src === "sentences" && !SEM_COLLOC_HAS(SEM.center, x.key));
        SEM.auto = semComputeAuto(SEM.center);
        SEM.auto.goes = SEM.auto.goes.concat(keep.filter(k => !SEM.auto.goes.some(a => a.key === k.key)));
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
  semLoadGoes(w);
}

function semBoxW(k) {
  const cjk = Array.from(k).filter(c => semHasZh(c)).length;
  const lat = Array.from(k).length - cjk;
  return Math.min(112, 24 + cjk * 16 + lat * 7.4);
}
const semLabel = k => (Array.from(k).length > 14 ? Array.from(k).slice(0, 13).join("") + "…" : k);
function semLayout(items) {
  const groups = {};
  SEM_KINDS.forEach(k => (groups[k.id] = []));
  items.forEach(i => groups[i.kind].push(i));
  const list = [];
  SEM_KINDS.forEach(k => groups[k.id].slice(0, 4).forEach(it => list.push(it)));
  const N = list.length;
  const rings = N <= 9 ? 1 : N <= 22 ? 2 : 3;
  const radii = [128, 190, 252];
  const nodes = list.map((it, i) => {
    const a = (((i + 0.5) / N) * 360 - 90) * (Math.PI / 180);
    const r = radii[i % rings];
    return Object.assign({ x: 200 + r * Math.cos(a), y: 200 + r * Math.sin(a) }, it);
  });
  return { nodes, extent: radii[rings - 1] + 64, hidden: items.length - N };
}
function semSVG(items) {
  const { nodes, extent, hidden } = semLayout(items);
  const w = SEM.center;
  const edges = nodes
    .map(n => {
      const sym = n.kind === "family" && n.dir === "in" ? "←" : SEM_KIND[n.kind].sym;
      const mx = 200 + (n.x - 200) * 0.46;
      const my = 200 + (n.y - 200) * 0.46;
      return `<line class="sem-edge sem-k-${n.kind} ${n.src === "mine" || n.src === "imported" ? "mine" : ""} ${n.guess ? "guess" : ""}" x1="200" y1="200" x2="${n.x.toFixed(1)}" y2="${n.y.toFixed(1)}"/><g class="sem-sym sem-k-${n.kind}"><circle cx="${mx.toFixed(1)}" cy="${my.toFixed(1)}" r="9"/><text x="${mx.toFixed(1)}" y="${(my + 4).toFixed(1)}" text-anchor="middle">${sym}</text></g>`;
    })
    .join("");
  const boxes = nodes
    .map(n => {
      const bw = semBoxW(semLabel(n.key));
      const latin = !semHasZh(n.key);
      return `<g class="sem-node sem-k-${n.kind} ${n.src === "mine" || n.src === "imported" ? "mine" : ""} ${n.guess ? "guess" : ""}" data-act="map-open" data-key="${esc(n.key)}" role="button" tabindex="0" aria-label="${esc(n.key)}, ${SEM_KIND[n.kind].name}"><title>${esc(n.key)}</title><rect x="${(n.x - bw / 2).toFixed(1)}" y="${(n.y - 16).toFixed(1)}" width="${bw.toFixed(1)}" height="32" rx="11"/><text x="${n.x.toFixed(1)}" y="${(n.y + (latin ? 5 : 6)).toFixed(1)}" text-anchor="middle" class="${latin ? "lat" : "han"}">${esc(semLabel(n.key))}</text></g>`;
    })
    .join("");
  const cw = semBoxW(semLabel(w)) + 16;
  const lo = 200 - extent;
  return `<svg class="semmap-svg" viewBox="${lo} ${lo} ${extent * 2} ${extent * 2}" role="img" aria-label="Word map for ${esc(w)}">${edges}${boxes}<g class="sem-center"><rect x="${(200 - cw / 2).toFixed(1)}" y="178" width="${cw.toFixed(1)}" height="44" rx="16"/><text x="200" y="208" text-anchor="middle" class="${semHasZh(w) ? "han" : "lat"}">${esc(semLabel(w))}</text></g></svg>${hidden > 0 ? `<p class="tiny muted">The diagram shows the first 4 links of each kind. ${hidden} more ${hidden === 1 ? "is" : "are"} in the list.</p>` : ""}`;
}
function semRow(it) {
  const e = semEntry(it.key);
  const kd = SEM_KIND[it.kind];
  const tag = it.src === "imported" ? "Imported" : SEM_SRC[it.src] || "Auto";
  const acts = it.id
    ? `<button class="btn sm ghost" data-act="map-remove" data-id="${esc(it.id)}">Remove</button>`
    : `<button class="btn sm ghost" data-act="map-pin" data-key="${esc(it.key)}" data-kind="${it.kind}" data-note="${esc(it.note || "")}">Pin</button><button class="btn sm ghost" data-act="map-hide" data-key="${esc(it.key)}" data-kind="${it.kind}">Hide</button>`;
  const arrow = it.kind === "family" && it.dir === "in" ? ` · ${esc(it.key)} → ${esc(SEM.center)}` : "";
  return `<div class="sem-row"><button class="sem-w" data-act="map-open" data-key="${esc(it.key)}"><span class="han">${esc(it.key)}</span><span class="py small">${esc(e.pinyin)}</span></button><div class="grow" style="min-width:0"><div class="small">${esc(shortMeaning(e.meaning, 2))}</div><div class="tiny muted"><span class="chip sem-k-${it.kind}">${kd.sym} ${kd.name}</span> ${esc(tag)} ${esc(it.note || "")}${arrow}${e.known || !semHasZh(it.key) ? "" : " · not in the loaded HSK dictionary"}</div></div><div class="row" style="flex-wrap:nowrap">${acts}</div></div>`;
}
function semSuggest(q) {
  const s = String(q || "").trim().toLowerCase();
  if (!s) return [];
  const out = [];
  const hz = semHasZh(s);
  S.dict.forEach((e, k) => {
    if (out.length >= 40) return;
    if (hz ? k.includes(s) : (e.pn || "").startsWith(s.replace(/\s/g, "")) || String(e.meaning || "").toLowerCase().includes(s)) out.push(k);
  });
  return out.sort((a, b) => (S.levelOf.get(a) || 9) - (S.levelOf.get(b) || 9) || a.length - b.length).slice(0, 8);
}

function semParse(text) {
  const rels = [];
  const skipped = [];
  const spaced = new RegExp(`^(.+?)\\s+(${SEM_OP_RE})\\s+(.+)$`);
  const tight = new RegExp(`^([^\\s,，、;；]+?)\\s*(${SEM_OP_RE})\\s*(.+)$`);
  String(text || "")
    .replace(/\r/g, "")
    .split("\n")
    .forEach((raw, i) => {
      let line = raw.trim();
      if (!line) return;
      if (/^(#|\/\/)/.test(line) || /^relations?\s*$/i.test(line)) return;
      if (new RegExp(`^(?:${SEM_OP_RE})(?:\\s|$)`).test(line)) return;
      line = line.replace(/^(?:[-*•·]|\d+[.)])\s+/, "").replace(/^(?:eg|e\.g\.|example|examples)\s*[:：]\s*/i, "");
      let m = spaced.exec(line);
      if (!m && (semHasZh(line) || /[≠⇄⇆↔⋈→⟶]/.test(line))) m = tight.exec(line);
      if (!m) {
        skipped.push({ line: i + 1, text: raw.trim().slice(0, 80) });
        return;
      }
      const heads = m[1].split(/[,，、;；]+/).map(x => x.trim()).filter(Boolean);
      if (!heads.length) return;
      const kind = SEM_OPS[m[2]];
      const targets = [];
      m[3].split(/[,，、;；]+/).forEach(t => {
        let word = t.trim().replace(/[.。]+$/, "").replace(/^["'“”‘’]+|["'“”‘’]+$/g, "");
        let note = "";
        const p = /^(.*?)\s*[（(]([^)）]*)[)）]\s*$/.exec(word);
        if (p) {
          word = p[1].trim();
          note = p[2].trim();
        }
        if (word && word.length <= 60) targets.push({ word, note });
      });
      if (!targets.length) {
        skipped.push({ line: i + 1, text: raw.trim().slice(0, 80) });
        return;
      }
      heads.forEach(h => rels.push({ head: h, kind, targets, line: i + 1 }));
    });
  return { rels, skipped };
}
function semResolve(token, useDict) {
  if (!useDict || semHasZh(token)) return token;
  const t = token
    .toLowerCase()
    .replace(/^(to|a|an|the)\s+/, "")
    .trim();
  const set = semEnglishIndex().get(t);
  return set && set.size === 1 ? Array.from(set)[0] : token;
}
function semPlan(parsed, useDict) {
  const links = [];
  const seen = new Set();
  const have = new Set();
  S.links.forEach(l => {
    if (l.del || l.hide) return;
    const kind = semKindOf(l);
    have.add(semDirectional(kind) ? `${kind}|${l.a}|${l.b}` : `${kind}|${[l.a, l.b].sort().join("|")}`);
  });
  let dup = 0;
  const count = {};
  parsed.rels.forEach(r => {
    const a = semResolve(r.head, useDict);
    r.targets.forEach(t => {
      const b = semResolve(t.word, useDict);
      if (!a || !b || a === b) return;
      const key = semDirectional(r.kind) ? `${r.kind}|${a}|${b}` : `${r.kind}|${[a, b].sort().join("|")}`;
      if (seen.has(key) || have.has(key)) {
        dup++;
        return;
      }
      seen.add(key);
      links.push({ a, b, kind: r.kind, note: t.note });
      count[r.kind] = (count[r.kind] || 0) + 1;
    });
  });
  return { links, dup, count };
}
function semPreviewHTML(text, useDict) {
  if (!String(text || "").trim()) return '<p class="small muted">Paste your word relations, or choose a text file.</p>';
  const parsed = semParse(text);
  const plan = semPlan(parsed, useDict);
  const chips = SEM_KINDS.filter(k => plan.count[k.id]).map(k => `<span class="chip sem-k-${k.id}">${k.sym} ${k.name} · ${plan.count[k.id]}</span>`).join(" ");
  const room = SEM_MAX_LINKS - semActiveLinks();
  return `<p class="small"><b>${plan.links.length}</b> new link${plan.links.length === 1 ? "" : "s"} from <b>${parsed.rels.length}</b> relation line${parsed.rels.length === 1 ? "" : "s"}${plan.dup ? `, ${plan.dup} already exist` : ""}${parsed.skipped.length ? `, ${parsed.skipped.length} line${parsed.skipped.length === 1 ? "" : "s"} not understood` : ""}.</p><div class="row">${chips}</div>${parsed.skipped.length ? `<details class="gs-fold"><summary>Lines not understood</summary>${parsed.skipped.slice(0, 8).map(s => `<p class="tiny muted">Line ${s.line}: ${esc(s.text)}</p>`).join("")}</details>` : ""}${plan.links.length > room ? `<p class="small" style="color:var(--seal)">Only ${Math.max(0, room)} more links fit. The rest will be skipped.</p>` : ""}`;
}
function semSets() {
  const m = new Map();
  S.links.forEach(l => {
    if (l.del || l.hide || !l.s) return;
    m.set(l.s, (m.get(l.s) || 0) + 1);
  });
  return Array.from(m.entries()).sort((a, b) => a[0].localeCompare(b[0]));
}
function semImportHTML() {
  const sets = semSets();
  return `<div class="card"><h2 class="sec">Import and export links</h2><p class="small muted">One relation per line: <code>word symbol word, word, word</code>. Imported links sync to your other devices and are included in backups.</p>
<div class="sem-legend">${SEM_KINDS.map(k => `<span class="chip sem-k-${k.id}" title="${esc(k.hint)}">${k.sym} ${k.name}</span>`).join(" ")}</div>
<details class="gs-fold"><summary>Format and examples</summary><div class="small"><p class="muted">${SEM_KINDS.map(k => `<b>${esc(k.sym)}</b> ${k.name}: ${esc(k.hint)}`).join("<br>")}</p><pre class="sem-pre">高兴 = 开心, 快乐, 愉快\n高兴 ≠ 难过, 伤心\n高兴 ⇄ 满足\n高兴 ~ 笑, 微笑\n高兴 | 感到, 使\n高兴 > 高兴地\nhappy = glad, joyful  (English words also work)</pre><p class="muted">You can also use <code>!=</code> for ≠, <code>/</code> for ⇄, <code>|</code> for ⋈ and <code>&gt;</code> for →. Lines starting with # are ignored.</p></div></details>
<label class="small" for="map-import-text"><b>Relations</b></label><textarea class="input" id="map-import-text" rows="7" spellcheck="false" placeholder="高兴 = 开心, 快乐&#10;高兴 ≠ 难过" style="width:100%;font-family:inherit">${esc(SEM.importPreview)}</textarea>
<div class="row mt-s"><input type="file" id="map-file" accept=".txt,.md,.csv,text/plain" aria-label="Choose a text file"><input class="input grow" id="map-set" placeholder="Name for this set (optional)" maxlength="40" aria-label="Name for this set"></div>
<label class="gs-check mt-s"><input type="checkbox" id="map-resolve"> Swap an English word for the Chinese word from the dictionary when exactly one matches</label>
<div id="map-import-preview" class="mt-s">${semPreviewHTML(SEM.importPreview, false)}</div>
<div class="row mt-s"><button class="btn primary" data-act="map-import">Import</button><button class="btn" data-act="map-export">Export my links</button><button class="btn ghost" data-act="map-clear-text">Clear</button></div>
${sets.length ? `<h3 class="sub mt">Imported sets</h3>${sets.map(([n, c]) => `<div class="setting"><div><b>${esc(n)}</b><span class="d">${c} link${c === 1 ? "" : "s"}</span></div><button class="btn sm danger" data-act="map-set-remove" data-s="${esc(n)}">Remove set</button></div>`).join("")}` : ""}</div>`;
}
function semRender() {
  const root = $("#map-root");
  if (!root) return;
  const imp = semImportHTML();
  const w = SEM.center;
  if (!w) {
    root.innerHTML = `<div class="stack"><div class="card"><h2 class="sec">Pick a word</h2><div class="row"><input class="input grow" id="map-q" placeholder="汉字, pinyin or English" aria-label="Search a word" autocomplete="off"><button class="btn primary" data-act="map-go">Show map</button></div><div id="map-sug" class="row mt-s"></div><p class="small muted mt">Start from any word. The map shows six kinds of links: synonyms, antonyms, contrasts, related words, words that go together, and word families. Links come from checked word lists and real example sentences. Weaker automatic guesses stay hidden until you tap Show guesses. You can add your own links or import a list.</p></div>${imp}</div>`;
    return;
  }
  const e = semEntry(w);
  const all = semItems();
  const chips = SEM_KINDS.map(k => {
    const n = all.filter(i => i.kind === k.id).length;
    return `<button class="chip sem-chip sem-k-${k.id} ${SEM.off.has(k.id) ? "off" : "on"}" data-act="map-toggle" data-t="${k.id}" aria-pressed="${!SEM.off.has(k.id)}" title="${esc(k.hint)}">${k.sym} ${k.name} · ${n}</button>`;
  }).join("");
  const lists = SEM_KINDS.map(k => {
    const rows = all.filter(i => i.kind === k.id).map(semRow).join("");
    return rows ? `<h3 class="sub sem-h sem-k-${k.id}">${k.sym} ${k.name} <span class="small muted">${k.hint}</span></h3>${rows}` : "";
  }).join("");
  root.innerHTML = `<div class="grid g-wide" style="align-items:start"><div class="stack">
<div class="card"><div class="row" style="flex-wrap:nowrap"><input class="input grow" id="map-q" placeholder="Another word…" aria-label="Search a word" autocomplete="off"><button class="btn primary" data-act="map-go">Go</button></div><div id="map-sug" class="row mt-s"></div>
<div class="row between mt"><div><div class="han" style="font-size:2.2rem;line-height:1.1">${esc(w)}</div><div class="py">${esc(e.pinyin)}</div><div class="small">${esc(shortMeaning(e.meaning, 3))}</div></div><div class="row"><button class="btn sm" data-act="speak" data-t="${esc(w)}" aria-label="Listen">${ico("volume")}</button><button class="btn sm" data-act="open-word" data-key="${esc(w)}">Details</button><button class="btn sm" data-act="learn" data-key="${esc(w)}">Review</button></div></div></div>
<div class="card"><div class="row">${chips}<button class="chip sem-chip ${SEM.guess ? "on" : "off"}" data-act="map-guess" aria-pressed="${SEM.guess}">Show guesses</button><button class="chip sem-chip ${SEM.mineOnly ? "on" : "off"}" data-act="map-mine" aria-pressed="${SEM.mineOnly}">My links only</button></div>${SEM.loading ? '<p class="tiny muted mt-s">Loading more vocabulary so the map can find more words…</p>' : ""}${SEM.note ? `<p class="tiny muted mt-s">${esc(SEM.note)}</p>` : ""}${all.length ? semSVG(all) : '<div class="empty small">No links found yet. Add your own below, or import a list.</div>'}</div></div>
<div class="stack"><div class="card"><h2 class="sec">Links</h2>${lists || '<p class="small muted">Nothing here yet.</p>'}</div>
<div class="card"><h2 class="sec">Add your own link</h2><div class="row"><select class="input" id="map-kind" aria-label="Link kind">${SEM_KINDS.map(k => `<option value="${k.id}">${k.sym} ${k.name}: ${k.hint}</option>`).join("")}<option value="family-rev">← Word family: the other word grows into ${esc(w)}</option></select></div><div class="row mt-s" style="flex-wrap:nowrap"><input class="input grow" id="map-target" placeholder="Word to link with ${esc(w)}" aria-label="Word to link" autocomplete="off"></div><div id="map-tsug" class="row mt-s"></div><div class="row mt-s" style="flex-wrap:nowrap"><input class="input grow" id="map-note" placeholder="Note (optional)" aria-label="Note" maxlength="200"><button class="btn primary" data-act="map-add">Add</button></div></div>${imp}</div></div>`;
}

function semOpen(key) {
  const k = String(key || "").trim();
  if (!k) return;
  if (S.route.name === "map" && S.route.args[0] === k) semSetCenter(k);
  else location.hash = "#/map/" + encodeURIComponent(k);
}
function semNewLink(a, b, kind, note, set) {
  const now = Date.now();
  const l = { id: "l" + now.toString(36) + Math.random().toString(36).slice(2, 7), a, b, t: SEM_KIND[kind].group, k: kind, note: String(note || "").slice(0, 200), mt: now };
  if (set) l.s = String(set).slice(0, 40);
  return l;
}
function semAddLink(a, b, kind, note) {
  if (semActiveLinks() >= SEM_MAX_LINKS) return toast("You have reached the limit of " + SEM_MAX_LINKS + " links");
  if (S.links.some(l => !l.del && !l.hide && semSame(l, a, b, kind))) return toast("That link already exists");
  const hid = S.links.find(l => l.hide && !l.del && semSame(l, a, b, kind));
  if (hid) {
    hid.del = true;
    hid.mt = Date.now();
  }
  S.links.push(semNewLink(a, b, kind, note, ""));
  persist.links();
  semRender();
}
function semImport(text, setName, useDict) {
  const plan = semPlan(semParse(text), useDict);
  if (!plan.links.length) return toast(plan.dup ? "Those links already exist" : "No relations found to import");
  const room = SEM_MAX_LINKS - semActiveLinks();
  const take = plan.links.slice(0, Math.max(0, room));
  if (!take.length) return toast("You have reached the limit of " + SEM_MAX_LINKS + " links");
  const name = (setName || "").trim() || "Import " + new Date().toLocaleDateString();
  const created = take.map(x => semNewLink(x.a, x.b, x.kind, x.note, name));
  S.links.push(...created);
  persist.links();
  SEM.importPreview = "";
  toast(`Imported ${created.length} link${created.length === 1 ? "" : "s"}${take.length < plan.links.length ? ` (${plan.links.length - take.length} skipped, limit reached)` : ""}`, {
    label: "Undo",
    run: () => {
      const ids = new Set(created.map(c => c.id));
      const now = Date.now();
      S.links.forEach(l => {
        if (ids.has(l.id)) {
          l.del = true;
          l.mt = now;
        }
      });
      persist.links();
      semRender();
    }
  });
  const first = created[0].a;
  if (!SEM.center) semOpen(first);
  else semRender();
}
function semExport() {
  const groups = new Map();
  S.links.forEach(l => {
    if (l.del || l.hide) return;
    const kind = semKindOf(l);
    const key = kind + "\u0000" + l.a;
    if (!groups.has(key)) groups.set(key, { kind, a: l.a, bs: [] });
    groups.get(key).bs.push(l.note ? `${l.b} (${l.note})` : l.b);
  });
  const lines = ["# HSK Hub word links: word symbol word, word, ..."];
  SEM_KINDS.forEach(k => {
    Array.from(groups.values())
      .filter(g => g.kind === k.id)
      .sort((x, y) => x.a.localeCompare(y.a))
      .forEach(g => lines.push(`${g.a} ${k.sym} ${g.bs.join(", ")}`));
  });
  return lines.join("\n") + "\n";
}

A["map-open"] = el => {
  const d = $("#dlg-word");
  if (d && d.open) d.close();
  semOpen(el.dataset.key);
};
A["map-go"] = () => {
  const v = (($("#map-q") || {}).value || "").trim();
  const hit = S.dict.has(v) ? v : semHasZh(v) ? v : semSuggest(v)[0];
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
  let kind = ($("#map-kind") || {}).value || "goes";
  const note = ($("#map-note") || {}).value || "";
  const b = S.dict.has(raw) || semHasZh(raw) ? raw : semSuggest(raw)[0];
  if (!b) return toast("Type a Chinese word, or pinyin or English to find one");
  if (b === SEM.center) return toast("Choose a different word");
  if (kind === "family-rev") semAddLink(b, SEM.center, "family", note);
  else semAddLink(SEM.center, b, kind, note);
};
A["map-pin"] = el => semAddLink(SEM.center, el.dataset.key, el.dataset.kind, el.dataset.note || "");
A["map-hide"] = el => {
  const now = Date.now();
  const kind = el.dataset.kind;
  S.links.push({ id: "h" + now.toString(36) + Math.random().toString(36).slice(2, 6), a: SEM.center, b: el.dataset.key, t: SEM_KIND[kind].group, k: kind, note: "", hide: true, mt: now });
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
      delete l.del;
      l.mt = Date.now();
      persist.links();
      semRender();
    }
  });
};
A["map-set-remove"] = async el => {
  const name = el.dataset.s;
  const ok = await dialogAsk({ title: "Remove this set?", message: `All links imported as “${name}” are removed here and on your other devices after the next sync.`, okLabel: "Remove", danger: true });
  if (!ok) return;
  const now = Date.now();
  const hit = S.links.filter(l => l.s === name && !l.del);
  hit.forEach(l => {
    l.del = true;
    l.mt = now;
  });
  persist.links();
  semRender();
  toast(`Removed ${hit.length} link${hit.length === 1 ? "" : "s"}`, {
    label: "Undo",
    run: () => {
      const t = Date.now();
      hit.forEach(l => {
        delete l.del;
        l.mt = t;
      });
      persist.links();
      semRender();
    }
  });
};
A["map-import"] = () => {
  const text = ($("#map-import-text") || {}).value || "";
  const name = ($("#map-set") || {}).value || "";
  semImport(text, name, !!($("#map-resolve") && $("#map-resolve").checked));
};
A["map-export"] = async () => {
  const text = semExport();
  const box = $("#map-import-text");
  if (box) {
    box.value = text;
    SEM.importPreview = text;
    const pv = $("#map-import-preview");
    if (pv) pv.innerHTML = '<p class="small muted">These are all your links in the import format. Copy them or save the file.</p><div class="row"><button class="btn" data-act="map-copy">Copy</button><button class="btn" data-act="map-download">Save as file</button></div>';
  }
};
A["map-copy"] = async () => {
  const text = ($("#map-import-text") || {}).value || semExport();
  try {
    await navigator.clipboard.writeText(text);
    toast("Copied");
  } catch (e) {
    toast("Could not copy. Select the text and copy it by hand.");
  }
};
A["map-download"] = () => {
  const blob = new Blob([($("#map-import-text") || {}).value || semExport()], { type: "text/plain;charset=utf-8" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = "hsk-hub-word-links.txt";
  document.body.append(a);
  a.click();
  setTimeout(() => {
    URL.revokeObjectURL(a.href);
    a.remove();
  }, 500);
};
A["map-clear-text"] = () => {
  SEM.importPreview = "";
  const box = $("#map-import-text");
  if (box) box.value = "";
  const pv = $("#map-import-preview");
  if (pv) pv.innerHTML = semPreviewHTML("", false);
};
A["map-sug"] = el => {
  const target = el.dataset.for === "target" ? $("#map-target") : $("#map-q");
  if (target) target.value = el.dataset.key;
  const box = el.dataset.for === "target" ? $("#map-tsug") : $("#map-sug");
  if (box) box.innerHTML = "";
  if (el.dataset.for !== "target") A["map-go"]();
};
let semPreviewTimer = 0;
document.addEventListener("input", e => {
  const id = e.target && e.target.id;
  if (id === "map-import-text" || id === "map-resolve") {
    clearTimeout(semPreviewTimer);
    semPreviewTimer = setTimeout(() => {
      const box = $("#map-import-text");
      SEM.importPreview = box ? box.value : "";
      const pv = $("#map-import-preview");
      if (pv) pv.innerHTML = semPreviewHTML(SEM.importPreview, !!($("#map-resolve") && $("#map-resolve").checked));
    }, 250);
    return;
  }
  if (id !== "map-q" && id !== "map-target") return;
  const box = id === "map-q" ? $("#map-sug") : $("#map-tsug");
  if (!box) return;
  box.innerHTML = semSuggest(e.target.value)
    .map(k => `<button class="chip" data-act="map-sug" data-key="${esc(k)}" data-for="${id === "map-q" ? "q" : "target"}"><span class="han">${esc(k)}</span> <span class="tiny">${esc(shortMeaning((S.dict.get(k) || {}).meaning, 1))}</span></button>`)
    .join("");
});
document.addEventListener("change", e => {
  if (!e.target || e.target.id !== "map-file" || !e.target.files || !e.target.files[0]) return;
  const f = e.target.files[0];
  if (f.size > 2 * 1024 * 1024) return toast("That file is too large. Use a text file under 2 MB.");
  const rd = new FileReader();
  rd.onload = () => {
    const box = $("#map-import-text");
    if (box) {
      box.value = String(rd.result || "");
      box.dispatchEvent(new Event("input", { bubbles: true }));
    }
    const nm = $("#map-set");
    if (nm && !nm.value) nm.value = f.name.replace(/\.[^.]+$/, "").slice(0, 40);
  };
  rd.readAsText(f);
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
  if (S.route.name === "map" && SEM.center) semLoadGoes(SEM.center);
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
