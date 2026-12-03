"use strict";
importScripts("seg.js");
const dict = new Set();
const corpus = [];
const seen = new Set();
const sources = new Map();
const isZhChar = c => SEG_ZH.test(c);

function addRows(rows) {
  for (const r of rows) {
    const zh = r[0];
    if (!zh || seen.has(zh)) continue;
    seen.add(zh);
    corpus.push({ zh, en: r[1] || "", src: r[2], py: r[3] || "" });
    sources.set(r[2], (sources.get(r[2]) || 0) + 1);
  }
}
function search(q, source, limit, minLen, maxLen) {
  const query = String(q || "").trim();
  if (!query) return { items: [], total: 0 };
  const hasZh = Array.from(query).some(isZhChar);
  const low = query.toLowerCase();
  const out = [];
  for (let i = 0; i < corpus.length; i++) {
    const it = corpus[i];
    if (source && it.src !== source) continue;
    if (minLen && it.zh.length < minLen) continue;
    if (maxLen && it.zh.length > maxLen) continue;
    if (hasZh ? it.zh.includes(query) : it.en.toLowerCase().includes(low)) out.push(it);
  }
  if (hasZh) out.sort((a, b) => a.zh.length - b.zh.length);
  return { items: out.slice(0, limit || 3000), total: out.length };
}
function examples(words, per, minLen, maxLen) {
  const res = {};
  words.forEach(w => (res[w] = []));
  for (let i = 0; i < corpus.length; i++) {
    const it = corpus[i];
    const n = it.zh.length;
    if (n < minLen || n > maxLen) continue;
    for (const w of words) {
      const list = res[w];
      if (list.length < 40 && it.zh.includes(w)) list.push(it);
    }
  }
  words.forEach(w => {
    res[w].sort((a, b) => a.zh.length - b.zh.length);
    res[w] = res[w].slice(0, Math.max(per, 12));
  });
  return res;
}

const STOP = new Set("的 了 是 在 我 你 他 她 它 们 不 也 都 和 有 就 吗 呢 吧 很 这 那 个 一 什么 没 要 会 能 可以 把 被 对 从 到 给 着 过 还 又 才 但 而 与 或 如果 因为 所以 但是 我们 你们 他们 她们 自己 这个 那个 一个 没有 不是 还是 已经".split(" "));
function collocates(word, limit) {
  const counts = new Map();
  let sentences = 0;
  const has = k => dict.has(k);
  for (let i = 0; i < corpus.length && sentences < 800; i++) {
    const it = corpus[i];
    if (!it.zh.includes(word)) continue;
    sentences++;
    const seenHere = new Set();
    segmentWith(it.zh, has, dict.size > 500).forEach(t => {
      if (!t.zh || t.text === word || STOP.has(t.text) || seenHere.has(t.text)) return;
      if (word.includes(t.text) || t.text.includes(word)) return;
      if (t.text.length === 1 && !dict.has(t.text)) return;
      seenHere.add(t.text);
      counts.set(t.text, (counts.get(t.text) || 0) + 1);
    });
  }
  const items = Array.from(counts.entries())
    .filter(([w]) => dict.has(w))
    .sort((a, b) => b[1] - a[1] || b[0].length - a[0].length)
    .slice(0, limit || 16)
    .map(([w, n]) => ({ w, n }));
  return { items, sentences };
}

self.onmessage = e => {
  const m = e.data || {};
  let out = { id: m.id, ok: true };
  try {
    if (m.op === "dict") {
      if (m.replace) dict.clear();
      for (const k of m.keys) dict.add(k);
    } else if (m.op === "corpus") {
      addRows(m.rows);
      out.count = corpus.length;
      out.sources = Array.from(sources.entries());
    } else if (m.op === "segment") {
      out.tokens = segmentWith(m.text, k => dict.has(k), dict.size > 500);
    } else if (m.op === "search") {
      Object.assign(out, search(m.q, m.source, m.limit, m.minLen, m.maxLen));
    } else if (m.op === "examples") {
      out.map = examples(m.words, m.per || 3, m.minLen || 4, m.maxLen || 30);
    } else if (m.op === "collocates") {
      Object.assign(out, collocates(m.word, m.limit));
    } else if (m.op === "stats") {
      out.count = corpus.length;
      out.sources = Array.from(sources.entries());
    }
  } catch (err) {
    out = { id: m.id, ok: false, error: String(err && err.message ? err.message : err) };
  }
  self.postMessage(out);
};
