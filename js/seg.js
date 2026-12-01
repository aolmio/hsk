"use strict";
const SEG_ZH = /[㐀-䶿一-鿿]/;
let SEG_SEGMENTER = null;
function segmentWith(text, has, dictReady) {
  const chars = Array.from(text || "");
  const out = [];
  let i = 0;
  if (SEG_SEGMENTER === null) {
    SEG_SEGMENTER = typeof Intl !== "undefined" && Intl.Segmenter ? new Intl.Segmenter("zh", { granularity: "word" }) : false;
  }
  const segmenter = SEG_SEGMENTER || null;
  const fmm = run => {
    const rc = Array.from(run);
    const res = [];
    let p = 0;
    while (p < rc.length) {
      let m = 0;
      for (let L = Math.min(8, rc.length - p); L >= 2; L--) {
        if (has(rc.slice(p, p + L).join(""))) {
          m = L;
          break;
        }
      }
      if (m) {
        res.push(rc.slice(p, p + m).join(""));
        p += m;
      } else {
        res.push(rc[p]);
        p++;
      }
    }
    return res;
  };
  const splitRun = run => {
    let toks;
    if (segmenter) {
      toks = [];
      for (const part of segmenter.segment(run)) toks.push(part.segment);
    } else {
      return fmm(run);
    }
    if (!dictReady) return toks;
    const merged = [];
    let p = 0;
    while (p < toks.length) {
      let best = 1;
      let acc = toks[p];
      for (let k = 2; k <= 4 && p + k <= toks.length; k++) {
        acc += toks[p + k - 1];
        if (Array.from(acc).length <= 8 && has(acc)) best = k;
      }
      merged.push(toks.slice(p, p + best).join(""));
      p += best;
    }
    const final = [];
    merged.forEach(t => {
      if (Array.from(t).length > 1 && !has(t)) {
        const parts = fmm(t);
        if (parts.every(x => has(x))) final.push(...parts);
        else final.push(t);
      } else {
        final.push(t);
      }
    });
    return final;
  };
  while (i < chars.length) {
    const c = chars[i];
    if (SEG_ZH.test(c)) {
      let j = i;
      while (j < chars.length && SEG_ZH.test(chars[j])) j++;
      splitRun(chars.slice(i, j).join("")).forEach(t => out.push({ text: t, zh: true }));
      i = j;
    } else if (/[A-Za-z0-9]/.test(c)) {
      let j = i;
      while (j + 1 < chars.length && /[A-Za-z0-9.]/.test(chars[j + 1])) j++;
      out.push({ text: chars.slice(i, j + 1).join(""), zh: false });
      i = j + 1;
    } else {
      out.push({ text: c, zh: false });
      i++;
    }
  }
  return out;
}
