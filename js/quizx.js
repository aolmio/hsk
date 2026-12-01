"use strict";
const QX = {
  cloze: {
    async next(Q) {
      const token = ++Q.tok;
      const pool = Q.pool();
      if (pool.length < 4) {
        Q.cur = null;
        Q.render();
        return;
      }
      Q.cur = { loading: true };
      Q.render();
      startCorpusIfAllowed();
      const cands = shuffle(pool).slice(0, 30);
      const map = await examplesFor(cands.map(w => w.key), { per: 2 });
      if (token !== Q.tok || Q.mode !== "cloze") return;
      let target = null;
      let ex = null;
      for (const w of cands) {
        const e = bestExample(w.key, map.get(w.key), w.level || S.level || 6);
        if (e && e.zh.includes(w.key)) {
          target = w;
          ex = e;
          break;
        }
      }
      if (!target) {
        Q.cur = { empty: true };
        Q.render();
        return;
      }
      const all = Q.onlyWrong ? Q.getPool().filter(w => w.meaning) : pool;
      const len = Array.from(target.hanzi).length;
      const same = shuffle(all.filter(c => c.key !== target.key && Array.from(c.hanzi).length === len && !ex.zh.includes(c.key)));
      const rest = shuffle(all.filter(c => c.key !== target.key && !ex.zh.includes(c.key)));
      const opts = [target];
      const used = new Set([target.key]);
      same.concat(rest).forEach(c => {
        if (opts.length < 4 && !used.has(c.key)) {
          used.add(c.key);
          opts.push(c);
        }
      });
      Q.cur = { target, opts: shuffle(opts), sentence: ex, extra: `${esc(ex.zh)}<br>${esc(ex.en)}` };
      Q.answered = false;
      Q.render();
    },
    render(Q) {
      const r = Q.root;
      const c = Q.cur;
      let inner;
      if (!c) inner = `<div class="empty">Not enough words with definitions to build a quiz. Clear your filters or choose another level.</div>`;
      else if (c.loading) inner = `<div class="empty small">Finding a sentence…</div>`;
      else if (c.empty) inner = `<div class="empty small">No example sentences are available yet${S.corpusState === "loading" ? ". The sentence corpus is still loading, try again in a moment" : ". Connect to the internet once so the sentence corpus can download"}.<div class="mt"><button class="btn" data-act="q-next">Try again</button></div></div>`;
      else {
        const prompt = `<div class="han" style="font-size:1.6rem;line-height:1.6;max-width:460px;margin:0 auto">${esc(blankOut(c.sentence.zh, c.target.key))}</div><div class="small muted mt-s">${esc(c.sentence.en)}</div><div class="hint">Which word completes the sentence?</div>`;
        const body = c.opts.map((o, i) => `<button class="q-opt hz-opt" data-act="q-pick" data-i="${i}"><span class="n">${i + 1}</span>${esc(o.hanzi)}</button>`).join("");
        inner = `<div class="q-prompt">${prompt}</div><div class="q-opts">${body}</div><div class="feedback" id="q-fb" aria-live="polite"></div><div class="center"><button class="btn" data-act="q-next" ${Q.answered ? "" : "hidden"} id="q-next">Next ${ico("right")}</button></div>`;
      }
      r.innerHTML = `<div class="quiz card">${Q.header()}${inner}</div>`;
    }
  },
  write: {
    dispose(Q) {
      Q.wq = null;
    },
    next(Q) {
      Q.tok++;
      Q.wq = null;
      const pool = Q.pool().filter(w => {
        const ch = Array.from(w.hanzi);
        return ch.length >= 1 && ch.length <= 4 && ch.every(isZh);
      });
      if (pool.length < 1) {
        Q.cur = null;
        Q.render();
        return;
      }
      Q.cur = { target: pool[Math.floor(Math.random() * pool.length)], opts: [] };
      Q.answered = false;
      Q.render();
    },
    render(Q) {
      const r = Q.root;
      if (!Q.cur) {
        r.innerHTML = `<div class="quiz card">${Q.header()}<div class="empty">No words with 1 to 4 characters are available for writing practice here.</div></div>`;
        return;
      }
      const t = Q.cur.target;
      r.innerHTML = `<div class="quiz card">${Q.header()}<div class="q-prompt"><div class="py" style="font-size:1.4rem;font-weight:700">${wordPinyinHTML(t.key, t.pinyin)}</div><div class="muted">${esc(shortOpt(t))}</div><button class="btn sm mt-s" data-act="speak" data-t="${esc(t.key)}">${ico("volume")}Listen</button><div class="hint">Write each character stroke by stroke.</div></div>
<div class="stroke-stage" id="wq-stage"></div>
<div class="row mt" style="justify-content:center"><button class="btn" data-act="wq-hint">${ico("info")}Hint</button><button class="btn" data-act="wq-giveup">Show answer</button><button class="btn ghost" data-act="wq-skip">Skip</button></div>
<div class="feedback" id="q-fb" aria-live="polite"></div><div class="center"><button class="btn" data-act="q-next" ${Q.answered ? "" : "hidden"} id="q-next">Next ${ico("right")}</button></div></div>`;
      QX.write.start(Q);
    },
    start(Q) {
      const stage = $("#wq-stage", Q.root);
      const t = Q.cur.target;
      if (typeof HanziWriter === "undefined") {
        stage.innerHTML = '<p class="muted small">Stroke data library could not be loaded. Check your connection.</p>';
        return;
      }
      const chars = Array.from(t.hanzi);
      const size = window.innerWidth < 560 ? (chars.length > 2 ? 110 : 140) : 160;
      const dark = document.documentElement.getAttribute("data-theme") === "dark";
      const state = { writers: [], mistakes: 0, idx: 0, settled: false, broken: false, token: Q.tok };
      Q.wq = state;
      chars.forEach((ch, i) => {
        const div = document.createElement("div");
        div.className = "hz-box";
        div.id = `wq-${i}`;
        div.style.width = div.style.height = size + "px";
        stage.append(div);
        try {
          const w = HanziWriter.create(div.id, ch, {
            charDataLoader: (c, ok, bad) => {
              fetchRemote(STROKE_URL(c)).then(d => (d ? ok(d) : bad()), () => bad());
            },
            onLoadCharDataError: () => {
              state.broken = true;
              $("#q-fb", Q.root).innerHTML = "Stroke data for this word is not available offline. Use Skip.";
            },
            width: size,
            height: size,
            padding: 8,
            showOutline: false,
            showCharacter: false,
            showHintAfterMisses: 3,
            highlightOnComplete: true,
            strokeColor: dark ? "#f2ece0" : "#a82f23",
            outlineColor: dark ? "#3d3529" : "#d8cfba",
            drawingColor: dark ? "#f2ece0" : "#1e1a15",
            highlightColor: "#d9a441"
          });
          state.writers.push(w);
        } catch (e) {}
      });
      const runChar = i => {
        const w = state.writers[i];
        if (!w) return;
        state.idx = i;
        w.quiz({
          onComplete: res => {
            if (Q.wq !== state) return;
            state.mistakes += res.totalMistakes;
            if (i + 1 < state.writers.length) runChar(i + 1);
            else QX.write.finish(Q, false);
          }
        });
      };
      runChar(0);
    },
    finish(Q, gaveUp) {
      const s = Q.wq;
      if (!s || s.settled || Q.answered) return;
      s.settled = true;
      const t = Q.cur.target;
      const n = Array.from(t.hanzi).length;
      const ok = !gaveUp && s.mistakes <= Math.max(1, n);
      s.writers.forEach(w => {
        try {
          w.cancelQuiz();
          w.showCharacter();
        } catch (e) {}
      });
      Q.settle(ok, t, gaveUp ? "" : `${s.mistakes} stroke mistake${s.mistakes === 1 ? "" : "s"}`);
    }
  },
  dictation: {
    async next(Q) {
      const token = ++Q.tok;
      const pool = Q.pool();
      if (pool.length < 4) {
        Q.cur = null;
        Q.render();
        return;
      }
      Q.cur = { loading: true };
      Q.render();
      startCorpusIfAllowed();
      const cands = shuffle(pool).slice(0, 30);
      const map = await examplesFor(cands.map(w => w.key), { per: 3, minLen: 4, maxLen: 18 });
      if (token !== Q.tok || Q.mode !== "dictation") return;
      let pick = null;
      for (const w of cands) {
        const e = bestExample(w.key, map.get(w.key), w.level || S.level || 6);
        if (e) {
          pick = { target: w, sentence: e };
          break;
        }
      }
      if (!pick) {
        Q.cur = { empty: true };
        Q.render();
        return;
      }
      Q.cur = Object.assign(pick, { opts: [] });
      Q.answered = false;
      Q.render();
      speak(pick.sentence.zh);
    },
    render(Q) {
      const c = Q.cur;
      let inner;
      if (!c) inner = `<div class="empty">Not enough words with definitions to build a quiz. Clear your filters or choose another level.</div>`;
      else if (c.loading) inner = `<div class="empty small">Finding a sentence…</div>`;
      else if (c.empty) inner = `<div class="empty small">No example sentences are available yet${S.corpusState === "loading" ? ". The sentence corpus is still loading, try again in a moment" : ". Connect to the internet once so the sentence corpus can download"}.<div class="mt"><button class="btn" data-act="q-next">Try again</button></div></div>`;
      else {
        inner = `<div class="q-prompt"><div class="row" style="justify-content:center"><button class="btn primary lg" data-act="speak" data-t="${esc(c.sentence.zh)}">${ico("volume")}Play sentence</button><button class="btn lg" data-act="speak" data-t="${esc(c.sentence.zh)}" data-slow="1">${ico("volume")}Slow</button></div><div class="hint mt-s">Type what you hear, in Chinese characters or pinyin.</div></div>
<div class="q-opts"><form class="row mt" data-act="q-type" style="flex-wrap:nowrap"><input class="input han" id="q-input" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="你好…  or  ni hao…" aria-label="What you heard"><button class="btn primary" type="submit">Check</button></form></div>
<div class="feedback" id="q-fb" aria-live="polite"></div><div class="center"><button class="btn" data-act="q-next" ${Q.answered ? "" : "hidden"} id="q-next">Next ${ico("right")}</button></div>`;
      }
      Q.root.innerHTML = `<div class="quiz card">${Q.header()}${inner}</div>`;
      const inp = $("#q-input", Q.root);
      if (inp) inp.focus();
    },
    check(Q, value) {
      if (Q.answered || !Q.cur || !Q.cur.sentence) return;
      const s = Q.cur.sentence;
      const clean = x => String(x).replace(/[\s\p{P}\p{S}]/gu, "");
      const want = Array.from(clean(s.zh));
      const got = Array.from(clean(value));
      const pyWant = plainPinyin(tokensPinyinText(analyzeText(s.zh).tokens)).replace(/\s/g, "");
      const pyGot = plainPinyin(String(value)).replace(/\s/g, "");
      const hasZh = got.some(isZh);
      let ok = false;
      let mask = new Set();
      if (hasZh) {
        const m = want.length + 1;
        const n = got.length + 1;
        const dp = Array.from({ length: m }, () => new Array(n).fill(0));
        for (let i = 1; i < m; i++) for (let j = 1; j < n; j++) dp[i][j] = want[i - 1] === got[j - 1] ? dp[i - 1][j - 1] + 1 : Math.max(dp[i - 1][j], dp[i][j - 1]);
        let i = m - 1;
        let j = n - 1;
        while (i > 0 && j > 0) {
          if (want[i - 1] === got[j - 1]) {
            mask.add(i - 1);
            i--;
            j--;
          } else if (dp[i - 1][j] >= dp[i][j - 1]) i--;
          else j--;
        }
        ok = want.length === got.length && mask.size === want.length;
      } else {
        ok = !!pyGot && pyGot === pyWant;
      }
      $$("input,button", $("form", Q.root)).forEach(x => (x.disabled = true));
      const shown = hasZh ? want.map((c, i) => (mask.has(i) ? esc(c) : `<u style="color:var(--seal)">${esc(c)}</u>`)).join("") : esc(s.zh);
      const html = `<span class="han">${shown}</span><br><span class="small py">${sentenceBlockHTML(s.zh).html}</span><br><span class="small">${esc(s.en)}</span>`;
      Q.settle(ok, Q.cur.target, "", { noSrs: true, html });
    }
  }
};
A["wq-hint"] = el => {
  const Q = quizOf(el);
  if (!Q || !Q.wq || Q.answered) return;
  const w = Q.wq.writers[Q.wq.idx];
  if (w) w.showOutline({ duration: 600 });
  if (w) setTimeout(() => w.hideOutline({ duration: 600 }), 1400);
  Q.wq.mistakes++;
};
A["wq-giveup"] = el => {
  const Q = quizOf(el);
  if (Q && Q.wq && !Q.answered) QX.write.finish(Q, true);
};
A["wq-skip"] = el => {
  const Q = quizOf(el);
  if (Q) Q.next();
};
