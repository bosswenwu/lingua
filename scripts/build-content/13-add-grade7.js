/* 步骤 13：把「人教版七年级词汇」并入英语词库
   读 grade7-wordlist.js（七上/七下按课本单元），对 data/en/*.json 与手写课
   js/data-en.js 查重后，为缺失词生成：
     · 释义（LLM，以课本义项为基准，1–2 个常用义项 ≤8 字）
     · 例句（LLM，初中校园/家庭场景，含准确中文译文）
     · 音标（CMUdict → IPA，多词短语逐词拼接）
   生成单元 en-a1-grade7「七年级词汇 · 课本同步」（A1，词汇扩展区），
   每课 6–8 词，写入 data/en/a1.json 并刷新 data/summary.json。
   幂等：重跑时先移除旧 g7 单元再重建（LLM 结果按词缓存，不重复烧钱）。
   用法：node 13-add-grade7.js
   环境变量：LINGUA_LLM_API_KEY 必填；LINGUA_LLM_BASE_URL / LINGUA_LLM_MODEL 可选。
*/
const fs = require("fs");
const path = require("path");
const U = require("./lib/util");
const ZH = require("./lib/zh");
const W = require("./lib/words");
const { loadCmudict } = require("./lib/cmudict");
const { writeSiteSummary } = require("./lib/output");
const WORDLIST = require("./grade7-wordlist");

const KEY = process.env.LINGUA_LLM_API_KEY || "";
const BASE = (process.env.LINGUA_LLM_BASE_URL || "https://api.openai.com/v1").replace(/\/$/, "");
const MODEL = process.env.LINGUA_LLM_MODEL || "gpt-4o-mini";
const CONC = 6;
const BATCH = 20;
const UNIT_ID = "en-a1-grade7";
const PER_LESSON = 7;                 // A1 校验区间 5–8，取 7
const CACHE_FILE = path.join(U.RAW, "build", "g7words-cache.json");

/* 例句自检：与 12 同口径（含目标词词根、≤16 词、无敏感词、译文含汉字） */
const BAD = /\b(fuck|shit|bitch|nigger|asshole|dick|whore|slut|rape|naked|porn|beer|wine|vodka|whisky|drunk|cigarette|cigar|gun|blood)\b/i;
function stem(w) {
  /* 定点去尾缀（与 04-validate 的 norm 同口径）：dumpling/dumplings → dumpl */
  let s = w.toLowerCase().replace(/[^a-z]/g, ""), p;
  do {
    p = s;
    s = s.replace(/(ies|ves)$/, "y").replace(/(es|s|ed|ing)$/, "").replace(/e$/, "");
  } while (s !== p);
  return s;
}
function containsTerm(term, text) {
  if (!text) return false;
  const t = term.toLowerCase();
  if (new RegExp("(^|[^A-Za-z])" + term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "([^A-Za-z]|$)", "i").test(text)) return true;
  const words = text.toLowerCase().split(/[^a-z']+/).filter(Boolean);
  const ts = stem(t);
  if (words.some(w => stem(w) === ts && ts.length >= 3)) return true;
  return t.length >= 4 && words.some(w => w.length >= 4 && w.slice(0, 4) === t.slice(0, 4) && Math.abs(w.length - t.length) <= 3);
}
function wordCount(s) { return s.trim().split(/\s+/).length; }

function ipaFor(term, cmu) {
  const parts = String(term).split(/\s+/).map(w => cmu.get(w.toLowerCase().replace(/[^a-z']/g, "")) || "");
  const joined = parts.filter(Boolean).map(s => s.replace(/^\/|\/$/g, "")).join(" ");
  return joined ? "/" + joined + "/" : "";
}

async function chat(user, system) {
  const res = await fetch(BASE + "/chat/completions", {
    method: "POST",
    headers: { "Content-Type": "application/json", "Authorization": "Bearer " + KEY },
    body: JSON.stringify({
      model: MODEL, temperature: 0.3,
      messages: [
        { role: "system", content: "你是中国初中英语教材编写者，输出严格 JSON，不添加多余文字。" },
        { role: "user", content: user }
      ]
    })
  });
  if (!res.ok) throw new Error("HTTP " + res.status + " " + (await res.text()).slice(0, 200));
  const data = await res.json();
  let txt = (data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content) || "";
  txt = txt.trim().replace(/^```(?:json)?/i, "").replace(/```$/, "").trim();
  return JSON.parse(txt);
}

function askMeaningEx(batch) {
  const lines = batch.map((w, i) => (i + 1) + ". " + w.t + "（课本义项：" + w.gloss + "）").join("\n");
  const prompt = "下面是人教版七年级英语单词及课本义项。请为每个词给出：\n" +
    "1) m：最常用的 1–2 个简体中文义项（以课本义项为准，可微调更通用的说法），每个 ≤8 字，用「；」分隔；\n" +
    "2) en：1 个适合初一学生的例句（6–12 词，语法正确，用最常见意思，主题限校园/家庭/朋友/日常活动，不出现成人内容），例句需包含该词（允许规则变形如 studies/running）；\n" +
    "3) zh：例句的准确简体中文译文。\n" +
    "严格按 JSON 数组输出，元素形如 {\"i\":1,\"m\":\"名字；名称\",\"en\":\"My name is Gina.\",\"zh\":\"我的名字是吉娜。\"}，不要输出任何其它内容。\n\n" + lines;
  return chat(prompt);
}

/* 单字释义补救：请模型补一个相关的常用义项（如 茶→茶；茶叶） */
async function askSecondSense(batch) {
  const lines = batch.map((w, i) => (i + 1) + ". " + w.t + "（" + w.m + "）").join("\n");
  const prompt = "下面每行一个英语单词及其只有 1 个汉字的中文释义。请为每个词再补一个**相关但不同说法**的常用义项（如 茶→茶叶、汤→浓汤、树→树木），该义项 2–4 个字，用「；」接在原义后输出。\n" +
    "严格按 JSON 数组输出，元素形如 {\"i\":1,\"m\":\"茶；茶叶\"}，不要输出任何其它内容。\n\n" + lines;
  return chat(prompt);
}

async function main() {
  if (!KEY) { console.error("未设置 LINGUA_LLM_API_KEY"); process.exit(1); }
  U.log("== 13 人教七年级词汇并入（" + MODEL + "）==");

  /* 展开词表 */
  const flat = [];
  for (const book of Object.keys(WORDLIST)) {
    for (const sec of WORDLIST[book]) {
      for (const [t, gloss] of sec.words) flat.push({ t, gloss, book, u: sec.u });
    }
  }
  U.log("词表词条：" + flat.length);

  /* 查重：生成数据 4 级 + 手写课 data-en.js */
  const existing = new Set();
  for (const lv of ["a1", "a2", "b1", "b2"]) {
    const d = JSON.parse(U.readText(path.join(U.DATA, "en", lv + ".json")));
    for (const unit of d.units || []) {
      if (unit.id === UNIT_ID) continue;   // g7 单元自身不参与查重（幂等重建）
      for (const ls of unit.lessons || []) for (const v of ls.vocab || []) existing.add(v.t.toLowerCase());
    }
  }
  const dataEn = U.readText(path.join(U.ROOT, "js", "data-en.js"));
  for (const m of dataEn.matchAll(/\bt:"([^"]+)"/g)) existing.add(m[1].toLowerCase());
  /* g7 单元内自身去重（个别词可能在不同课本单元重复出现） */
  const seenSelf = new Set();
  const fresh = flat.filter(w => {
    const k = w.t.toLowerCase();
    if (existing.has(k) || seenSelf.has(k)) return false;
    seenSelf.add(k);
    return true;
  });
  U.log("库中已有 " + (flat.length - fresh.length) + " 词，待新增 " + fresh.length);

  /* LLM 释义 + 例句（按词缓存） */
  const cache = fs.existsSync(CACHE_FILE) ? JSON.parse(U.readText(CACHE_FILE)) : {};
  const need = fresh.filter(w => !(cache[w.t] && cache[w.t].m && cache[w.t].en && !cache[w.t].rej));
  U.log("待联网生成：" + need.length + "（缓存命中 " + (fresh.length - need.length) + "）");
  const batches = [];
  for (let i = 0; i < need.length; i += BATCH) batches.push(need.slice(i, i + BATCH));
  let bi = 0, done = 0, rej = 0;
  await Promise.all(Array.from({ length: CONC }, async () => {
    for (;;) {
      const my = bi++;
      if (my >= batches.length) return;
      const batch = batches[my];
      try {
        const arr = await askMeaningEx(batch);
        for (const o of arr) {
          const idx = parseInt(o.i, 10) - 1;
          if (!(idx >= 0 && idx < batch.length)) continue;
          const w = batch[idx];
          const m = ZH.normalizeZh(String(o.m || "").trim()).slice(0, 24);
          const en = String(o.en || "").trim(), zh = ZH.normalizeZh(String(o.zh || "").trim());
          const ok = m && !/[A-Za-z<>[\]]/.test(m) && ![...m].every(c => !/[\u3400-\u9fff]/.test(c)) &&
            en && zh && containsTerm(w.t, en) && wordCount(en) <= 16 && !BAD.test(en) && /[\u4e00-\u9fff]/.test(zh);
          if (ok) cache[w.t] = { m, en, zh };
          else { cache[w.t] = { m, en, zh, rej: "自检未过" }; rej++; }
        }
        done++;
        if (done % 4 === 0) { U.writeJson(CACHE_FILE, cache, false); U.log("      进度 " + done + " / " + batches.length + " 批"); }
      } catch (e) { U.log("      批次 " + (my + 1) + " 失败：" + e.message.slice(0, 120)); }
    }
  }));
  U.writeJson(CACHE_FILE, cache, false);

  const cmu = loadCmudict();
  const okWords = fresh.filter(w => cache[w.t] && cache[w.t].m && cache[w.t].en && !cache[w.t].rej);
  for (const w of okWords) {
    const c = cache[w.t];
    let m = c.m;
    /* 课本式「在…后面/在…对面」开头会撞校验 BAD_PREFIX，且单独成义更简洁 */
    if (m.startsWith("在")) m = m.replace(/^在(…)?/, "");
    w._m = m;
  }
  /* 单字释义补救（缓存 m2，重跑免费） */
  const single = okWords.filter(w => [...w._m].length === 1);
  if (single.length) {
    U.log("单字释义补救：" + single.length + " 词");
    for (let i = 0; i < single.length; i += BATCH) {
      const batch = single.slice(i, i + BATCH);
      try {
        const arr = await askSecondSense(batch);
        for (const o of arr) {
          const idx = parseInt(o.i, 10) - 1;
          if (!(idx >= 0 && idx < batch.length)) continue;
          const w = batch[idx], m = ZH.normalizeZh(String(o.m || "").trim()).slice(0, 24);
          if (m && !/[A-Za-z<>[\]]/.test(m) && [...m.split("；")[1] || ""].length >= 2) cache[w.t].m2 = m;
        }
      } catch (e) { U.log("      补救批失败：" + e.message.slice(0, 120)); }
    }
    U.writeJson(CACHE_FILE, cache, false);
  }
  for (const w of okWords) {
    const c = cache[w.t];
    w.m = c.m2 || w._m;
    w.ex = [{ t: c.en, tr: c.zh }];
    w.r = ipaFor(w.t, cmu);
  }
  U.log("可用新词：" + okWords.length + "（拒绝 " + (fresh.length - okWords.length) + "）");

  /* 组课：按课本单元分节，每节切 7 词/课 */
  const bySec = new Map();
  for (const w of okWords) {
    const key = w.book + "|" + w.u;
    if (!bySec.has(key)) bySec.set(key, { book: w.book, u: w.u, words: [] });
    bySec.get(key).words.push(w);
  }
  const lessons = [];
  let carry = [], ln = 0;
  const mk = list => list.map(x => { const v = { t: x.t, m: x.m, ex: x.ex }; if (x.r) v.r = x.r; return v; });
  const emit = (chunk) => {
    ln++;
    lessons.push({
      id: "en-a1-g7-l" + ln,
      title: chunk[0]._sec + " · " + chunk.slice(0, 3).map(x => x.t).join(" "),
      sub: "人教" + chunk[0]._book + "词汇 · 第 " + ln + " 课",
      minutes: 8, xp: 50,
      focus: "初一英语词汇（人教版）",
      vocab: mk(chunk)
    });
  };
  const takeChunk = (pool) => {
    /* 取 k 个使剩余为 0 或 ≥5：优先 7，其次 8/6/5 */
    for (const k of [7, 8, 6, 5]) {
      if (pool.length - k === 0 || pool.length - k >= 5) return k;
    }
    return 0;
  };
  for (const { book, u, words } of bySec.values()) {
    for (const w of words) { w._sec = u; w._book = book; }
    let pool = carry.concat(words);
    if (pool.length < 5) { carry = pool; continue; }
    for (;;) {
      const k = takeChunk(pool);
      if (!k) break;
      emit(pool.slice(0, k));
      pool = pool.slice(k);
      if (pool.length < 5) break;
    }
    carry = pool;                       // 不足 5 词滚入下一节
  }
  if (carry.length && lessons.length) { // 收尾：并入上一课或与上一课对半重切
    const prev = lessons[lessons.length - 1];
    const prevV = prev.vocab.map(v => ({ t: v.t, m: v.m, ex: v.ex, r: v.r, _sec: carry[0]._sec, _book: carry[0]._book }));
    const pool = prevV.concat(carry);
    if (pool.length <= 8) {
      prev.vocab = mk(pool);
    } else {
      const half = Math.ceil(pool.length / 2);
      prev.vocab = mk(pool.slice(0, half));
      emit(pool.slice(half));
    }
  }
  U.log("生成课数：" + lessons.length);

  /* 写入 a1.json（先移除旧 g7 单元，幂等重建） */
  const a1File = path.join(U.DATA, "en", "a1.json");
  const a1 = JSON.parse(U.readText(a1File));
  a1.units = (a1.units || []).filter(u => u.id !== UNIT_ID);
  a1.units.push({ id: UNIT_ID, name: "七年级词汇 · 课本同步", lessons });
  U.writeJson(a1File, a1, true);
  writeSiteSummary(["en", "ja", "ko"]);
  U.log("→ data/en/a1.json 新增单元 " + UNIT_ID + "（" + lessons.length + " 课 " + okWords.length + " 词），summary 已刷新");
}

main().catch(e => { console.error(e); process.exit(1); });
