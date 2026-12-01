"use strict";
const MK = { phase: "setup", cfg: { level: 3, size: 20, timed: true }, qs: [], i: 0, ans: [], flags: new Set(), deadline: 0, timer: 0, building: false, result: null };
const MK_SEC = { listening: "Listening", reading: "Reading", vocab: "Vocabulary" };

function mkRoot() {
  return $("#mock-root");
}
function mkFmt(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(s / 60)}:${pad2(s % 60)}`;
}
function mkStopTimer() {
  clearInterval(MK.timer);
  MK.timer = 0;
}

function mkSetup() {
  mkStopTimer();
  MK.phase = "setup";
  const hist = (S.misc.mocks || []).slice(0, 6);
  const c = MK.cfg;
  const seg = (name, vals, cur, fmt) => `<div class="seg" role="group">${vals.map(v => `<button data-act="mk-cfg" data-k="${name}" data-v="${v}" class="${String(cur) === String(v) ? "on" : ""}">${fmt(v)}</button>`).join("")}</div>`;
  mkRoot().innerHTML = `<div class="grid g-wide" style="align-items:start"><div class="card"><h2 class="sec">Build your test</h2>
<div class="setting"><div><b>Level</b><span class="d">Questions cover this level plus easier ones.</span></div>${seg("level", [1, 2, 3, 4, 5, 6], c.level, v => "HSK " + v)}</div>
<div class="setting"><div><b>Length</b><span class="d">${c.size} questions</span></div>${seg("size", [20, 40, 60], c.size, v => v)}</div>
<div class="setting"><div><b>Timer</b><span class="d">${Math.round((c.size * 40) / 60)} minutes, auto-submits at zero.</span></div><label class="switch"><input type="checkbox" data-act="mk-timed" ${c.timed ? "checked" : ""} aria-label="Timer"><span></span></label></div>
<p class="small muted">Three parts: Listening (audio, no pinyin), Reading (fill the blank and sentence meaning) and Vocabulary. Answers are revealed at the end. The usual pass mark is 60%.</p>
<div class="row mt"><button class="btn primary lg" data-act="mk-start" ${MK.building ? "disabled" : ""}>${MK.building ? "Building test…" : "Start test"}</button></div></div>
<div class="card"><h2 class="sec">Recent results</h2>${hist.length ? hist.map(h => `<div class="setting"><div><b>HSK ${h.level} · ${h.n} questions</b><span class="d">${new Date(h.ts).toLocaleDateString()} · ${Object.keys(h.sec || {}).map(k => `${MK_SEC[k]} ${Math.round((h.sec[k][0] / Math.max(1, h.sec[k][1])) * 100)}%`).join(" · ")}</span></div><span class="chip ${h.score >= 60 ? "jade" : ""}">${h.score}%</span></div>`).join("") : '<p class="small muted">No tests taken yet.</p>'}</div></div>`;
}

async function mkBuild(cfg) {
  const L = cfg.level;
  const lists = await Promise.all(Array.from({ length: L }, (_, i) => loadVocabLevel(i + 1)));
  const ok = w => w && w.meaning && w.key && Array.from(w.hanzi).length <= 6;
  const top = lists[L - 1].list.filter(ok);
  const low = lists.slice(0, L - 1).flatMap(r => r.list.filter(ok));
  const all = top.concat(low);
  if (all.length < 40) throw new Error("Not enough vocabulary is available yet. Connect to the internet once and try again.");
  const n = cfg.size;
  const nL = Math.round(n * 0.3);
  const nR = Math.round(n * 0.4);
  const nV = n - nL - nR;
  const take = k => {
    const pool = shuffle(top.length ? top.slice() : all.slice());
    const lowPool = shuffle(low.slice());
    const out = [];
    for (let i = 0; i < k; i++) out.push(i % 2 === 0 && pool.length ? pool.pop() : lowPool.length ? lowPool.pop() : pool.pop() || all[Math.floor(Math.random() * all.length)]);
    return out.filter(Boolean);
  };
  let sentMap = new Map();
  try {
    startCorpusIfAllowed();
    if (S.corpusState === "loading") {
      const t0 = Date.now();
      while (S.corpusState === "loading" && Date.now() - t0 < 12000) await new Promise(r => setTimeout(r, 300));
    }
    const probe = shuffle(all).slice(0, 220);
    sentMap = await examplesFor(probe.map(w => w.key), { per: 3, minLen: 5, maxLen: 24 });
  } catch (e) {}
  const withSent = [];
  all.forEach(w => {
    const ex = bestExample(w.key, sentMap.get(w.key), L);
    if (ex && ex.zh.includes(w.key)) withSent.push({ w, ex });
  });
  const sentPool = shuffle(withSent);
  const enPool = withSent.map(x => x.ex.en).filter(Boolean);
  const mcq = (correct, wrongs) => {
    const uniq = [correct];
    wrongs.forEach(x => {
      if (x && !uniq.includes(x) && uniq.length < 4) uniq.push(x);
    });
    const opts = shuffle(uniq);
    return { opts, answer: opts.indexOf(correct) };
  };
  const meaningOf = w => shortMeaning(w.meaning, 2);
  const distractWords = (w, k = 3) => shuffle(all.filter(x => x.key !== w.key && meaningOf(x) !== meaningOf(w))).slice(0, k);
  const qs = [];
  const sentQ = (sec, kind) => {
    const it = sentPool.pop();
    if (!it) return null;
    const wr = shuffle(enPool.filter(e => e !== it.ex.en)).slice(0, 3);
    if (wr.length < 3) return null;
    const m = mcq(it.ex.en, wr);
    return { sec, kind, audio: kind === "listen-sent" ? it.ex.zh : "", text: kind === "listen-sent" ? "" : it.ex.zh, prompt: kind === "listen-sent" ? "Listen. What does the sentence mean?" : "What does this sentence mean?", opts: m.opts, answer: m.answer, word: it.w };
  };
  const clozeQ = () => {
    const it = sentPool.pop();
    if (!it) return null;
    const wr = distractWords(it.w, 12).filter(x => !it.ex.zh.includes(x.key));
    const same = wr.filter(x => Array.from(x.hanzi).length === Array.from(it.w.hanzi).length);
    const m = mcq(it.w.hanzi, same.concat(wr).map(x => x.hanzi));
    if (m.opts.length < 4) return null;
    return { sec: "reading", kind: "cloze", audio: "", text: blankOut(it.ex.zh, it.w.key), sub: it.ex.en, prompt: "Choose the word that fills the blank.", opts: m.opts, answer: m.answer, word: it.w };
  };
  const wordQ = (sec, kind, w) => {
    if (kind === "listen-word") {
      const m = mcq(meaningOf(w), distractWords(w).map(meaningOf));
      return { sec, kind, audio: w.key, text: "", prompt: "Listen. What does the word mean?", opts: m.opts, answer: m.answer, word: w };
    }
    if (kind === "zh-en") {
      const m = mcq(meaningOf(w), distractWords(w).map(meaningOf));
      return { sec, kind, audio: "", text: w.hanzi, prompt: "What does this word mean?", opts: m.opts, answer: m.answer, word: w };
    }
    const m = mcq(w.hanzi, distractWords(w).map(x => x.hanzi));
    return { sec, kind, audio: "", text: meaningOf(w), sub: w.pinyin, prompt: "Which word matches?", opts: m.opts, answer: m.answer, word: w };
  };
  take(nL).forEach((w, i) => qs.push((i % 2 === 1 && sentQ("listening", "listen-sent")) || wordQ("listening", "listen-word", w)));
  take(nR).forEach((w, i) => qs.push((i % 3 !== 2 && clozeQ()) || (i % 3 === 2 && sentQ("reading", "read-sent")) || wordQ("reading", i % 2 ? "zh-en" : "en-zh", w)));
  take(nV).forEach((w, i) => qs.push(wordQ("vocab", i % 2 ? "en-zh" : "zh-en", w)));
  return qs.filter(q => q.opts && q.opts.length >= 3);
}

async function mkStart() {
  if (MK.building) return;
  MK.building = true;
  mkSetup();
  try {
    const qs = await mkBuild(MK.cfg);
    if (qs.length < 8) throw new Error("Could not build enough questions yet. Connect to the internet once and try again.");
    MK.qs = qs;
    MK.i = 0;
    MK.spoken = {};
    MK.ans = new Array(qs.length).fill(-1);
    MK.flags = new Set();
    MK.phase = "run";
    MK.deadline = MK.cfg.timed ? Date.now() + qs.length * 40000 : 0;
    MK.building = false;
    mkStopTimer();
    if (MK.cfg.timed) MK.timer = setInterval(mkTick, 500);
    mkRun();
  } catch (e) {
    MK.building = false;
    mkSetup();
    toast(e.message || "Could not build the test");
  }
}

function mkTick() {
  if (MK.phase !== "run" || S.route.name !== "mock") return;
  const left = MK.deadline - Date.now();
  const el = $("#mk-time");
  if (el) {
    el.textContent = mkFmt(left);
    el.classList.toggle("warn", left < 60000);
  }
  if (left <= 0) mkFinish(true);
}

function mkRun() {
  const q = MK.qs[MK.i];
  const answered = MK.ans.filter(a => a >= 0).length;
  const nav = MK.qs.map((_, i) => `<button class="mk-dot ${i === MK.i ? "cur" : ""} ${MK.ans[i] >= 0 ? "done" : ""} ${MK.flags.has(i) ? "flag" : ""}" data-act="mk-goto" data-i="${i}" aria-label="Question ${i + 1}">${i + 1}</button>`).join("");
  mkRoot().innerHTML = `<div class="card mk-card"><div class="row between"><span class="chip">${MK_SEC[q.sec]} · ${MK.i + 1}/${MK.qs.length}</span><span class="chip" id="mk-time">${MK.cfg.timed ? mkFmt(MK.deadline - Date.now()) : "No timer"}</span></div>
<div class="prog mt-s"><i style="width:${(answered / MK.qs.length) * 100}%"></i></div>
<div class="q-prompt mt"><div class="muted small">${esc(q.prompt)}</div>${q.audio ? `<div class="row mt-s" style="justify-content:center"><button class="btn primary lg" data-act="speak" data-t="${esc(q.audio)}">${ico("volume")}Play</button><button class="btn lg" data-act="speak" data-t="${esc(q.audio)}" data-slow="1">Slow</button></div>` : ""}${q.text ? `<div class="han" style="font-size:${q.kind === "zh-en" ? "2.4rem" : "1.5rem"};line-height:1.6;margin-top:.5rem">${esc(q.text)}</div>` : ""}${q.sub ? `<div class="small muted">${esc(q.sub)}</div>` : ""}</div>
<div class="q-opts">${q.opts.map((o, i) => `<button class="q-opt ${MK.ans[MK.i] === i ? "picked" : ""}" data-act="mk-pick" data-i="${i}"><span class="n">${i + 1}</span><span class="${q.kind === "cloze" || q.kind === "en-zh" ? "han" : ""}">${esc(o)}</span></button>`).join("")}</div>
<div class="row between mt"><button class="btn" data-act="mk-prev" ${MK.i === 0 ? "disabled" : ""}>Back</button><button class="btn ghost" data-act="mk-flag">${MK.flags.has(MK.i) ? "Unflag" : "Flag for review"}</button>${MK.i < MK.qs.length - 1 ? `<button class="btn primary" data-act="mk-next">Next</button>` : `<button class="btn primary" data-act="mk-finish">Finish</button>`}</div>
<div class="mk-nav mt">${nav}</div></div>`;
  if (q.audio && !MK.spoken[MK.i]) {
    MK.spoken[MK.i] = true;
    speak(q.audio);
  }
}
MK.spoken = {};

async function mkFinish(auto) {
  if (MK.phase !== "run") return;
  const left = MK.ans.filter(a => a < 0).length;
  if (!auto && left) {
    const ok = await dialogAsk({ title: "Submit test?", message: `${left} question${left === 1 ? " is" : "s are"} unanswered and will count as wrong.`, okLabel: "Submit" });
    if (!ok) return;
  }
  mkStopTimer();
  MK.phase = "result";
  const sec = {};
  const missed = new Map();
  const byLevel = {};
  MK.qs.forEach((q, i) => {
    const ok = MK.ans[i] === q.answer;
    const s = sec[q.sec] || (sec[q.sec] = [0, 0]);
    s[1]++;
    if (ok) s[0]++;
    const lv = q.word.level || 0;
    const b = byLevel[lv] || (byLevel[lv] = [0, 0]);
    b[1]++;
    if (ok) b[0]++;
    if (MK.ans[i] >= 0) trackActivity("qz", ok);
    if (!ok) missed.set(q.word.key, q.word);
  });
  const right = MK.qs.filter((q, i) => MK.ans[i] === q.answer).length;
  const score = Math.round((right / MK.qs.length) * 100);
  MK.result = { score, sec, missed: Array.from(missed.values()), byLevel };
  const rec = { id: "m" + Date.now().toString(36), ts: Date.now(), level: MK.cfg.level, n: MK.qs.length, score, sec };
  S.misc.mocks = [rec].concat(S.misc.mocks || []).slice(0, 30);
  persist.misc();
  mkResult();
}

function mkResult() {
  const R = MK.result;
  const band = R.score >= 80 ? ["Strong pass", "You are ready for this level."] : R.score >= 60 ? ["Pass", "Above the usual 60% pass mark. Tidy up the weak spots below."] : R.score >= 40 ? ["Borderline", "Review the missed words and try again soon."] : ["More study needed", "Work through this level's flashcards, then retake the test."];
  const secRows = Object.keys(R.sec).map(k => {
    const p = Math.round((R.sec[k][0] / R.sec[k][1]) * 100);
    return `<div><div class="row between small"><b>${MK_SEC[k]}</b><span>${R.sec[k][0]}/${R.sec[k][1]} · ${p}%</span></div><div class="prog"><i style="width:${p}%"></i></div></div>`;
  }).join("");
  const lvRows = Object.keys(R.byLevel).filter(l => Number(l) > 0).map(l => {
    const [a, b] = R.byLevel[l];
    return `<div><div class="row between small"><b>Words from HSK ${l}</b><span>${a}/${b}</span></div><div class="prog"><i style="width:${(a / b) * 100}%"></i></div></div>`;
  }).join("");
  const review = MK.qs.map((q, i) => ({ q, i })).filter(x => MK.ans[x.i] !== x.q.answer).slice(0, 40).map(({ q, i }) => `<div class="setting"><div><b class="han">${esc(q.word.hanzi)}</b> <span class="muted small">${esc(q.word.pinyin)}</span><span class="d">${esc(q.prompt)} ${q.text ? esc(q.text) : ""}</span><span class="d">Answer: <b>${esc(q.opts[q.answer])}</b>${MK.ans[i] >= 0 ? ` · You chose: ${esc(q.opts[MK.ans[i]])}` : " · Unanswered"}</span></div><button class="btn sm" data-act="open-word" data-key="${esc(q.word.key)}">Details</button></div>`).join("");
  mkRoot().innerHTML = `<div class="grid g-wide" style="align-items:start"><div class="card"><div class="center"><div class="stat-big" style="font-size:3rem;font-weight:800">${R.score}%</div><h2 class="sec" style="margin:.2rem 0">${band[0]}</h2><p class="muted small">${band[1]}</p></div><div class="stack-s mt">${secRows}</div><h3 class="sub mt">By word level</h3><div class="stack-s">${lvRows}</div>
<div class="row mt"><button class="btn primary" data-act="mk-add-missed" ${R.missed.length ? "" : "disabled"}>Add ${R.missed.length} missed words to review</button><button class="btn" data-act="mk-again">New test</button></div></div>
<div class="card"><h2 class="sec">Mistakes</h2>${review || '<p class="small muted">No mistakes. Excellent!</p>'}</div></div>`;
}

A["mk-cfg"] = el => {
  MK.cfg[el.dataset.k] = Number(el.dataset.v);
  mkSetup();
};
A["mk-timed"] = el => {
  MK.cfg.timed = !!el.checked;
  mkSetup();
};
A["mk-start"] = () => mkStart();
A["mk-pick"] = el => {
  MK.ans[MK.i] = Number(el.dataset.i);
  mkRun();
};
A["mk-next"] = () => {
  if (MK.i < MK.qs.length - 1) MK.i++;
  mkRun();
};
A["mk-prev"] = () => {
  if (MK.i > 0) MK.i--;
  mkRun();
};
A["mk-goto"] = el => {
  MK.i = Number(el.dataset.i);
  mkRun();
};
A["mk-flag"] = () => {
  if (MK.flags.has(MK.i)) MK.flags.delete(MK.i);
  else MK.flags.add(MK.i);
  mkRun();
};
A["mk-finish"] = () => mkFinish(false);
A["mk-again"] = () => mkSetup();
A["mk-add-missed"] = () => {
  let n = 0;
  const keys = [];
  MK.result.missed.forEach(w => {
    if (!S.srs[w.key]) {
      S.srs[w.key] = newSrsRec(w);
      keys.push(w.key);
      n++;
    }
  });
  persist.srs(keys);
  refreshBadges();
  toast(n ? `Added ${n} words to your review` : "Those words are already in your review");
};

document.addEventListener("keydown", e => {
  if (S.route.name !== "mock" || MK.phase !== "run" || e.target.closest("input,textarea,select,dialog[open]")) return;
  if (/^[1-4]$/.test(e.key) && MK.qs[MK.i] && MK.qs[MK.i].opts[Number(e.key) - 1] !== undefined) A["mk-pick"]({ dataset: { i: Number(e.key) - 1 } });
  else if (e.key === "ArrowRight") A["mk-next"]();
  else if (e.key === "ArrowLeft") A["mk-prev"]();
});
window.addEventListener("hashchange", () => {
  if (S.route.name !== "mock") mkStopTimer();
});
VIEW_ENTER.mock = () => {
  if (MK.phase === "run") {
    if (MK.cfg.timed && !MK.timer) MK.timer = setInterval(mkTick, 500);
    mkRun();
  } else if (MK.phase === "result" && MK.result) mkResult();
  else mkSetup();
};
