/* 步骤 14：给「七年级词汇」单元的每节课补句子层内容（课本核心句型）
   为 en-a1-grade7 的每节课生成：
     grammar   1 组句型选择练习（2–3 题，含解析）
     listening 2 题听句子选答案（3 个完整句选项）
     speaking  2 句口语跟读（含译文与读音提示）
   句型以人教课本 Grammar Focus 为基准（grade7-sentences.js）。
   幂等：按课缓存（g7sent-cache.json），重跑覆盖式重建。
   用法：node 14-grade7-sentences.js
   环境变量：LINGUA_LLM_API_KEY 必填。
*/
const fs = require("fs");
const path = require("path");
const U = require("./lib/util");
const ZH = require("./lib/zh");
const WORDLIST = require("./grade7-wordlist");
const SENT = require("./grade7-sentences");

const KEY = process.env.LINGUA_LLM_API_KEY || "";
const BASE = (process.env.LINGUA_LLM_BASE_URL || "https://api.openai.com/v1").replace(/\/$/, "");
const MODEL = process.env.LINGUA_LLM_MODEL || "gpt-4o-mini";
const CONC = 6;
const UNIT_ID = "en-a1-grade7";
const CACHE_FILE = path.join(U.RAW, "build", "g7sent-cache.json");

/* 词 → 所属课本单元（lesson 的句子内容跟首词所在单元走） */
const termSec = new Map();
for (const book of Object.keys(WORDLIST)) {
  for (const sec of WORDLIST[book]) for (const [t] of sec.words) termSec.set(t.toLowerCase(), { book, u: sec.u });
}

async function chat(user) {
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

function checkItems(it) {
  const errs = [];
  const grammar = it.grammar || [];
  for (const g of grammar) {
    if (!g.point || !g.rule || !Array.isArray(g.drills) || !g.drills.length) errs.push("grammar 结构缺字段");
    for (const d of (g.drills || [])) {
      if (!d.q || !Array.isArray(d.opts) || d.opts.length < 3 || new Set(d.opts).size !== d.opts.length ||
          !(d.a >= 0 && d.a < d.opts.length) || !d.why) errs.push("drill 不合格: " + String(d.q).slice(0, 30));
      if (ZH.hasTraditional(String(d.q) + d.opts.join("") + d.why)) errs.push("drill 含繁体");
    }
  }
  for (const li of (it.listening || [])) {
    if (!li.text || !li.tr || !Array.isArray(li.opts) || li.opts.length < 3 || new Set(li.opts).size !== li.opts.length ||
        !(li.a >= 0 && li.a < li.opts.length)) errs.push("listening 不合格: " + String(li.text).slice(0, 30));
    if (li.text && !/^[A-Za-z][^A-Za-z]*$/.test(li.text.slice(0, 1))) errs.push("listening text 非英文");
  }
  for (const sp of (it.speaking || [])) {
    if (!sp.text || !sp.tr || !sp.tip) errs.push("speaking 缺字段");
    if (sp.tip && [...sp.tip].length > 24) errs.push("tip 过长");
  }
  return errs;
}

function buildPrompt(book, u, patterns, vocabSample) {
  return "人教" + book + "课本单元「" + u + "」的核心句型：\n" +
    patterns.map((p, i) => (i + 1) + ". " + p).join("\n") +
    "\n本单元部分词汇：" + vocabSample.join("、") + "\n\n" +
    "请为一节初一英语课生成句子层练习（严格贴合上述句型，语法正确，适合 12–14 岁）：\n" +
    "1. grammar：1 组句型选择题，含 3 道挖空/选句练习。每题：q（句子挖空，用 ___ 标空位，可带简短情景说明）、opts（3 个选项，互不相同）、a（正确项下标）、why（≤24 字解析，讲清语法点）。外加 point（语法点名称 ≤12 字）和 rule（口诀式规则 ≤16 字）。\n" +
    "2. listening：2 题听句选答案。每题：text（要播放的完整句子，取自或紧扣句型，≤12 词）、tr（准确中文译文）、opts（3 个完整英文句子选项，互相只有少量差异如人称/时态/单复数不同）、a（正确项下标）。\n" +
    "3. speaking：2 句跟读。每题：text（完整英文句，≤12 词）、tr（中文译文）、tip（读音提示 ≤14 字，如连读/重音）。\n" +
    "严格按 JSON 对象输出：{\"grammar\":[{\"point\":\"…\",\"rule\":\"…\",\"drills\":[{…3 题…}]}],\"listening\":[{…2 题…}],\"speaking\":[{…2 句…}]}，不要输出任何其它内容。";
}

async function main() {
  if (!KEY) { console.error("未设置 LINGUA_LLM_API_KEY"); process.exit(1); }
  U.log("== 14 七年级句子层内容（" + MODEL + "）==");

  const a1File = path.join(U.DATA, "en", "a1.json");
  const a1 = JSON.parse(U.readText(a1File));
  const unit = (a1.units || []).find(x => x.id === UNIT_ID);
  if (!unit) { console.error("未找到 " + UNIT_ID + "，请先跑 13"); process.exit(1); }

  const lessons = unit.lessons || [];
  const cache = fs.existsSync(CACHE_FILE) ? JSON.parse(U.readText(CACHE_FILE)) : {};

  const need = [];
  for (const ls of lessons) {
    const sec = termSec.get(String(ls.vocab[0].t).toLowerCase());
    if (!sec || !SENT[sec.book] || !SENT[sec.book][sec.u]) { U.log("      跳过（无句型表）：" + ls.id); continue; }
    ls._sec = sec;
    if (!(cache[ls.id] && !cache[ls.id].rej)) need.push(ls);
  }
  U.log("待生成课：" + need.length + " / " + lessons.length);

  let bi = 0, done = 0;
  await Promise.all(Array.from({ length: CONC }, async () => {
    for (;;) {
      const my = bi++;
      if (my >= need.length) return;
      const ls = need[my];
      const { book, u } = ls._sec;
      const vocabSample = ls.vocab.slice(0, 6).map(v => v.t);
      try {
        const it = await chat(buildPrompt(book, u, SENT[book][u], vocabSample));
        const errs = checkItems(it);
        if (errs.length) { cache[ls.id] = { rej: errs.join("; ") }; U.log("      " + ls.id + " 自检未过：" + errs[0]); }
        else {
          cache[ls.id] = it;
          done++;
          if (done % 6 === 0) { U.writeJson(CACHE_FILE, cache, false); U.log("      进度 " + done + " / " + need.length); }
        }
      } catch (e) { U.log("      " + ls.id + " 失败：" + e.message.slice(0, 120)); }
    }
  }));
  U.writeJson(CACHE_FILE, cache, false);

  /* 写入（仅应用通过自检的课） */
  let applied = 0, skipped = 0;
  for (const ls of lessons) {
    const it = cache[ls.id];
    if (it && !it.rej) {
      ls.grammar = it.grammar;
      ls.listening = it.listening;
      ls.speaking = it.speaking;
      applied++;
    } else skipped++;
  }
  U.writeJson(a1File, a1, true);
  U.log("→ 应用 " + applied + " 课（跳过 " + skipped + "），summary 刷新中…");
  const { writeSiteSummary } = require("./lib/output");
  writeSiteSummary(["en", "ja", "ko"]);
  U.log("→ 完成");
}

main().catch(e => { console.error(e); process.exit(1); });
