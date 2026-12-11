/* ==========================================================================
   Lingua · 应用控制器
   路由 / 事件 / 学习会话
   ========================================================================== */
(function () {
  var App = document.getElementById("app");
  var LC = null; // 当前学习会话
  var CH = null; // 限时挑战会话
  var RV = null; // 错题重练会话
  var chTimer = null;
  var CH_SETUP = { lang: "all", secs: 60 };
  var glQ = "";  // 词汇库搜索词

  /* ---------------- Toast ---------------- */
  function toast(msg, type) {
    var host = document.getElementById("toast-host");
    if (!host) return;
    var el = document.createElement("div");
    el.className = "toast " + (type || "");
    el.innerHTML = '<span class="t-ico">' + (type === "good" ? "✓" : type === "bad" ? "!" : "★") + "</span><span>" + Views.esc(msg) + "</span>";
    host.appendChild(el);
    setTimeout(function () {
      el.style.transition = "opacity .3s ease,transform .3s ease";
      el.style.opacity = "0"; el.style.transform = "translateY(10px)";
      setTimeout(function () { el.remove(); }, 320);
    }, 2800);
  }

  /* ---------------- 路由 ---------------- */
  var PROTECTED = {}; // 纯本机档案：游客可浏览全部页面，互动类操作在页面内再提示创建档案

  function parse() {
    var h = (location.hash || "").replace(/^#/, "");
    var parts = h.split("/").filter(Boolean);
    return { page: parts[0] || "", arg: parts[1] || "" };
  }
  function go(hash) { location.hash = hash; }

  /* ---------------- 懒加载数据编排 ----------------
     课程数据按需加载：手写课程（js/data-{lang}.js）+ 生成级别（data/{lang}/{level}.json） */
  var navSeq = 0; // 导航序号，避免慢请求覆盖新页面

  function showLoading() {
    App.innerHTML = '<div class="shell"><div class="main"><div class="content fade-in" ' +
      'style="padding:48px;text-align:center;color:var(--muted,#8a8f9c)">加载中…</div></div></div>';
  }

  function showLoadError() {
    App.innerHTML = '<div class="sheet-error" style="padding:48px;text-align:center">' +
      "<p class=\"muted\">课程数据加载失败，请检查网络后重试。</p>" +
      '<button class="btn btn-primary" data-action="reload" style="margin-top:16px">重新加载</button></div>';
  }

  /* 渲染各页面前需要确保的数据：只加载该页真正用到的部分 */
  function targetLangs() {
    var u = Store.actor();
    var list = (u && u.targetLangs && u.targetLangs.length) ? u.targetLangs : ["en"];
    list = list.filter(function (c) { return DATA.langIndex[c]; });
    if (!list.length) list = [DATA.languages[0] ? DATA.languages[0].code : "en"];
    return list;
  }

  /* 某语言的「全部级别」：课程地图与目标语言页面需要完整目录 */
  function ensureLangLevels(code) {
    return DATA.ensureLang(code).then(function () {
      return Promise.all(DATA.levelIds(code).map(function (id) { return DATA.ensureLevel(code, id); }));
    });
  }
  function ensureAllLevels() {
    return Promise.all(["en", "ja", "ko"].map(ensureLangLevels));
  }
  function courseCode(arg) {
    if (arg && DATA.langIndex[arg]) return arg;
    return targetLangs()[0];
  }

  /* 页面 → 所需数据。首页/登录/注册只加载摘要（约 2KB），不碰课程文件 */
  function prepare(page, arg) {
    var summary = DATA.ensureSummary();
    if (page === "" || page === "login" || page === "register") return summary;
    if (page === "achievements") return Promise.resolve();          // 无需课程数据
    if (page === "learn") return summary.then(function () { return DATA.ensureLesson(arg); });
    if (page === "courses") return summary.then(function () { return ensureLangLevels(courseCode(arg)); });
    if (page === "glossary") return summary.then(function () { return ensureAllLevels(); });
    return summary.then(function () { return Promise.all(targetLangs().map(ensureLangLevels)); });
  }

  function render() {
    var user = Store.currentUser();
    var r = parse(), page = r.page;

    if (PROTECTED[page] && !user) { go("#/login"); return; }
    if (!page && user) { go("#/dashboard"); return; }

    Speech.stop();
    REC = null;
    if (chTimer) { clearInterval(chTimer); chTimer = null; }
    if (page !== "learn") LC = null;
    if (page !== "challenge") CH = null;
    if (page !== "review") RV = null;

    var token = ++navSeq;
    showLoading();
    prepare(page, r.arg).then(function () {
      if (token !== navSeq) return;   // 已被更新的导航取代
      paintPage(page, r.arg, user);
    }).catch(function (e) {
      if (token !== navSeq) return;
      if (window.console && console.error) console.error("[lingua] 页面渲染失败：", e && (e.stack || e.message) || e);
      showLoadError();
    });
  }

  function paintPage(page, arg, user) {
    switch (page) {
      case "":
        /* 无档案首次进入：一屏引导（选语言 → 选水平），完成后直达第一课 */
        if (!user && !Store.profiles().length && !onboardDismissed()) {
          App.innerHTML = Views.onboarding();
        } else {
          App.innerHTML = Views.landing();
        }
        break;
      case "login":
        App.innerHTML = Views.auth("login"); break;
      case "register":
        App.innerHTML = Views.auth("register"); break;
      case "dashboard":
        App.innerHTML = Views.dashboard(); break;
      case "courses":
        App.innerHTML = Views.courses(arg); break;
      case "path":
        App.innerHTML = Views.pathPage(); break;
      case "progress":
        App.innerHTML = Views.progressPage(); break;
      case "community":
        App.innerHTML = Views.community(arg || "all"); break;
      case "achievements":
        App.innerHTML = Views.achievements(); break;
      case "profile":
        App.innerHTML = Views.profile(); break;
      case "review":
        if (RV) paintReview(); else App.innerHTML = Views.reviewPage(); break;
      case "challenge":
        if (CH && CH.playing) paintChallenge(); else App.innerHTML = Views.challengeSetup(CH_SETUP); break;
      case "glossary":
        App.innerHTML = Views.glossary(arg || "", glQ); break;
      case "learn":
        startLesson(arg); break;
      default:
        App.innerHTML = user ? Views.dashboard() : Views.landing();
    }
    postRender();
  }

  /* ---- 首次引导：本机标记（跳过后不再弹出） ---- */
  function onboardDismissed() {
    try { return localStorage.getItem("lingua.v1.onboarded") === "1"; } catch (e) { return true; }
  }
  function markOnboarded() {
    try { localStorage.setItem("lingua.v1.onboarded", "1"); } catch (e) {}
  }

  /* 「立即试学第一课」：进入当前档案语言的第一课（未加载先 loadLang），失败回落课程目录 */
  function goFirstLesson() {
    var u = Store.actor();
    var code = (u && u.targetLangs && u.targetLangs[0] && DATA.langIndex[u.targetLangs[0]]) ? u.targetLangs[0] : "en";
    DATA.ensureLang(code).then(function () {
      var id = DATA.firstLessonOfLang(code);
      go(id ? "#/learn/" + id : "#/courses");
    }).catch(function () { go("#/courses"); });
  }

  function postRender() {
    window.scrollTo(0, 0);
    var bars = App.querySelectorAll(".bar-fill[data-target]");
    var rings = App.querySelectorAll(".ring-fg[data-ring]");
    var cols = App.querySelectorAll(".bcol[data-target-h]");
    requestAnimationFrame(function () {
      Array.prototype.forEach.call(bars, function (b) { b.style.width = b.getAttribute("data-target") + "%"; });
      Array.prototype.forEach.call(rings, function (g) { g.style.strokeDashoffset = g.getAttribute("data-ring"); });
      Array.prototype.forEach.call(cols, function (c) { c.style.height = Math.max(4, +c.getAttribute("data-target-h")) + "%"; });
    });
  }

  /* ======================================================================
     学习会话
     ====================================================================== */
  /* 确定性洗牌：以课 id 为种子，同一课每次进入题序一致（多邻国式稳定体验） */
  function seedShuffle(arr, seedStr) {
    var s = 2166136261;
    for (var k = 0; k < seedStr.length; k++) { s ^= seedStr.charCodeAt(k); s = (s * 16777619) >>> 0; }
    var a = arr.slice();
    for (var i = a.length - 1; i > 0; i--) {
      s = (s * 1664525 + 1013904223) >>> 0;
      var j = s % (i + 1);
      var t = a[i]; a[i] = a[j]; a[j] = t;
    }
    return a;
  }
  function countWords(s) { return String(s || "").trim().split(/\s+/).filter(Boolean).length; }
  function exOf(v) {
    var e = v && v.ex;
    if (!e) return null;
    if (typeof e === "string") return { t: e, tr: "" };
    return e[0] || null;
  }

  function buildSession(lessonId) {
    var info = DATA.lessonOf(lessonId);
    if (!info) return null;
    var l = info.lesson;
    /* 手写题目优先；课程没带题目时由 Exercise 依词条即时生成 */
    var gen = window.Exercise ? Exercise.generate(l, info.lang) : { grammar: [], listening: [], speaking: [] };
    var grammarItems = [];
    var handwrittenGrammar = (l.grammar || []).length > 0;
    if (handwrittenGrammar) {
      (l.grammar || []).forEach(function (g) {
        (g.drills || []).forEach(function (d) {
          grammarItems.push({ type: "choice", point: g.point, rule: g.rule, q: d.q, opts: d.opts, a: d.a, why: d.why });
        });
      });
    } else {
      grammarItems = gen.grammar;
    }
    /* 自动课没有语法内容：词义题改名「巩固练习」，避免与手写语法课混淆 */
    var grammarLabel = handwrittenGrammar ? null : "巩固练习";
    /* 干扰项池：整个级别的全部释义（去重），快速验证与巩固题共用 */
    var levelMeanings = [];
    var lmSeen = {};
    ((info.level && info.level.units) || []).forEach(function (u) {
      (u.lessons || []).forEach(function (ls) {
        (ls.vocab || []).forEach(function (v) {
          var m = v && v.m;
          if (m && !lmSeen[m]) { lmSeen[m] = 1; levelMeanings.push(m); }
        });
      });
    });
    var items = {
      vocab: (l.vocab || []).slice(),
      grammar: grammarItems,
      listening: (l.listening || []).length ? (l.listening || []).slice() : gen.listening,
      speaking: (l.speaking || []).length ? (l.speaking || []).slice() : gen.speaking
    };
    /* 多邻国式题型（仅英语）：词义配对 + 点词组句，按课种子确定性生成 */
    if (info.lang.code === "en") {
      var vp = [];
      (l.vocab || []).forEach(function (v) {
        if (v.m && vp.length < 4 && !vp.some(function (x) { return x.m === v.m; })) vp.push(v);
      });
      if (vp.length === 4) {
        var matchItem = { type: "match", point: "词义配对", pairs: vp.map(function (v) { return { t: v.t, m: v.m }; }) };
        matchItem.right = seedShuffle([0, 1, 2, 3], lessonId + "#match");
        grammarItems.unshift(matchItem);
      }
      var sents = [], sSeen = {};
      (l.listening || []).forEach(function (li) {
        if (li && li.text && li.tr && countWords(li.text) >= 4 && countWords(li.text) <= 10 && !sSeen[li.text]) { sSeen[li.text] = 1; sents.push({ t: li.text, tr: li.tr }); }
      });
      (l.vocab || []).forEach(function (v) {
        if (sents.length >= 2) return;
        var e = exOf(v);
        if (e && e.tr && countWords(e.t) >= 4 && countWords(e.t) <= 10 && !sSeen[e.t]) { sSeen[e.t] = 1; sents.push(e); }
      });
      sents.slice(0, 2).forEach(function (s, i) {
        var tokens = s.t.trim().split(/\s+/);
        var words = seedShuffle(tokens, lessonId + "#order" + i);
        if (words.join(" ") === tokens.join(" ") && tokens.length > 1) words = words.slice(1).concat(words.slice(0, 1));
        grammarItems.push({ type: "order", point: "组句", q: s.tr, words: words, answer: tokens, answerText: s.t });
      });
    }
    var total = {}, pending = {}, done = {}, correct = {};
    DATA.MODES.forEach(function (m) {
      total[m.key] = items[m.key].length;
      pending[m.key] = items[m.key].map(function (_, i) { return i; });
      done[m.key] = 0;
      correct[m.key] = 0;
    });
    return {
      id: lessonId, info: info, lang: info.lang, items: items,
      total: total, pending: pending, done: done, correct: correct,
      grammarLabel: grammarLabel, levelMeanings: levelMeanings,
      vocabSeen: 0,
      active: DATA.MODES.filter(function (m) { return items[m.key].length > 0; })[0].key,
      revealed: false, answering: null, speakFx: null, said: "", repeats: {}, finished: false,
      dictate: { active: false, result: null, draft: "" }
    };
  }

  function startLesson(lessonId) {
    var s = buildSession(lessonId);
    if (!s) { toast("没有找到这一课", "bad"); go("#/courses"); return; }
    LC = s;
    App.innerHTML = Views.lessonShell(lessonId);
    paintLesson();
  }

  function nextIncompleteMode(exceptKey) {
    var found = null;
    DATA.MODES.forEach(function (m) {
      if (!found && m.key !== exceptKey && LC.pending[m.key].length) found = m.key;
    });
    if (!found) DATA.MODES.forEach(function (m) { if (!found && LC.pending[m.key].length) found = m.key; });
    return found;
  }

  function allDone() {
    return DATA.MODES.every(function (m) { return LC.pending[m.key].length === 0; });
  }

  function updateLessonProgress() {
    var sumT = 0, sumD = 0;
    DATA.MODES.forEach(function (m) { sumT += LC.total[m.key]; sumD += LC.done[m.key]; });
    var pct = sumT ? Math.round(sumD / sumT * 100) : 100;
    var bar = document.querySelector("#lp-bar .bar-fill");
    var lbl = document.getElementById("lp-pct");
    if (bar) bar.style.width = pct + "%";
    if (lbl) lbl.textContent = pct + "%";
  }

  function paintLesson() {
    var body = document.getElementById("lesson-body");
    if (!body || !LC) return;

    if (LC.finished) {
      body.innerHTML = Views.stageResult(LC.resultCtx);
      var b = document.querySelector("#lp-bar .bar-fill");
      if (b) b.style.width = "100%";
      var lb = document.getElementById("lp-pct"); if (lb) lb.textContent = "100%";
      return;
    }

    var totals = {}, dones = {}, labels = null;
    DATA.MODES.forEach(function (m) { totals[m.key] = LC.total[m.key]; dones[m.key] = LC.done[m.key]; });
    if (LC.grammarLabel) labels = { grammar: LC.grammarLabel };

    var mode = LC.active;
    var stage;
    if (!LC.pending[mode].length) {
      stage = Views.stageModeDone(mode, LC.correct[mode], LC.total[mode], nextIncompleteMode(mode), labels);
    } else {
      var cur = LC.pending[mode][0];
      var useIdx = LC.answering ? LC.answering.idx : LC.done[mode];
      var item = LC.answering && LC.answering.mode === mode ? LC.answering.item : LC.items[mode][cur];
      var ctx = { lessonId: LC.id, idx: useIdx, total: LC.total[mode], item: item };
      if (mode === "vocab") {
        if (LC.quiz) {
          var quizCtx = { lessonId: LC.id, total: LC.total[mode], seen: LC.vocabSeen, mastered: LC.correct[mode], item: LC.items[mode][LC.quiz.idx], quiz: LC.quiz, quizFb: LC.quizFb || null };
          stage = Views.stageVocabQuiz(quizCtx);
        } else {
          var vctx = { lessonId: LC.id, idx: useIdx, total: LC.total[mode], seen: LC.vocabSeen, mastered: LC.correct[mode], item: item };
          stage = LC.revealed ? Views.stageVocabRevealed(vctx) : Views.stageVocab(vctx);
        }
      }
      else if (mode === "grammar") { ctx.label = LC.grammarLabel; ctx.match = LC.matchState; ctx.order = LC.orderState; stage = Views.stageGrammar(ctx, LC.answering && LC.answering.mode === mode ? LC.answering : null); }
      else if (mode === "listening") stage = Views.stageListening(ctx, LC.revealed, LC.answering && LC.answering.mode === mode ? LC.answering : null, LC.dictate);
      else stage = Views.stageSpeaking(ctx, LC.speakFx || "");
    }

    body.innerHTML = Views.modeToggle(mode, totals, dones, labels) + '<div class="stage">' + stage + "</div>";
    updateLessonProgress();
  }

  /* ---- 作答处理 ---- */
  function handleAnswer(opt) {
    var mode = LC.active;
    if (LC.answering) return;
    var cur = LC.pending[mode][0];
    var item = LC.items[mode][cur];
    var correct = opt === item.a;
    LC.answering = { mode: mode, idx: LC.done[mode], item: item, opt: opt, correct: correct, isLast: LC.pending[mode].length === 1 };
    var p = Store.progress();
    Store.recordSkill(p, mode, correct);
    if (!correct) {
      /* 词义类题（Exercise 生成，qtype:"meaning"）记「词汇」；手写语法题保持「语法」 */
      Store.recordMistake(p, {
        lang: LC.lang.code, mode: mode === "grammar" && item.qtype === "meaning" ? "vocab" : mode, lessonId: LC.id,
        prompt: item.q, opts: item.opts || [], answer: item.a,
        why: item.why || (item.text ? item.text + " —— " + item.tr : ""),
        text: mode === "listening" ? item.text : "",
        tr: mode === "listening" ? item.tr : ""
      });
    }
    Store.saveProgress(p);
    paintLesson();
  }

  function handleContinue() {
    var a = LC.answering;
    if (!a) return;
    LC.done[a.mode] += 1;
    if (a.correct) LC.correct[a.mode] += 1;
    LC.pending[a.mode].shift();
    LC.answering = null;
    LC.revealed = false;
    LC.dictate = { active: false, result: null, draft: "" };
    LC.matchState = null;
    LC.orderState = null;
    if (allDone()) return finishLesson(a.mode);
    questPulse();
    paintLesson();
  }

  function handleVocab(known) {
    var mode = "vocab";
    var cur = LC.pending[mode][0];
    /* known=true 时先出一道快速检验题（本 lesson 词汇够 4 个才出） */
    if (known && !LC.quiz) {
      var allV = LC.items[mode];
      if (allV.length >= 4) {
        var ans = allV[cur];
        /* 干扰项：优先从整个级别的词库抽，按释义文本去重，并排除与正确答案同释义的词 */
        var pool = (LC.levelMeanings && LC.levelMeanings.length >= 6) ? LC.levelMeanings : [];
        var dist = [];
        var distSeen = {};
        distSeen[ans.m] = 1;
        var guard = 0;
        while (dist.length < 3 && guard < pool.length * 4 + 60) {
          guard++;
          var dm = pool[Math.floor(Math.random() * pool.length)];
          if (!dm || distSeen[dm]) continue;
          distSeen[dm] = 1; dist.push(dm);
        }
        /* 级别池不够时回退本课词汇 */
        for (var di = 0; di < allV.length && dist.length < 3; di++) {
          var om = allV[di].m;
          if (di !== cur && !distSeen[om]) { distSeen[om] = 1; dist.push(om); }
        }
        /* 不够 3 个不同释义，跳过检验 */
        if (dist.length >= 2) {
          var rawOpts = [{ m: ans.m, cur: true, idx: cur }];
          dist.forEach(function (dmm) { rawOpts.push({ m: dmm, cur: false }); });
          /* Fisher–Yates shuffle */
          for (var i = rawOpts.length - 1; i > 0; i--) {
            var j = Math.floor(Math.random() * (i + 1));
            var tmp = rawOpts[i]; rawOpts[i] = rawOpts[j]; rawOpts[j] = tmp;
          }
          var answerIdx = rawOpts.findIndex(function (o) { return o.cur; });
          LC.quiz = { idx: cur, opts: rawOpts.map(function (o) { return { label: o.m, isAns: o.cur }; }), answerIdx: answerIdx };
          LC.quizFb = null;
          paintLesson();
          return;
        }
      }
    }
    commitVocabStep(known);
  }

  function commitVocabStep(known) {
    var mode = "vocab";
    var cur = LC.pending[mode][0];
    var p = Store.progress();
    Store.updateVocabBox(p, LC.id, cur, known);
    Store.recordSkill(p, mode, known);
    /* 快速验证答错的词义题进入错题本，类型标「词汇」 */
    if (LC.quiz && LC.quizFb && !LC.quizFb.correct) {
      var qv = LC.items.vocab[LC.quiz.idx];
      if (qv) {
        Store.recordMistake(p, {
          lang: LC.lang.code, mode: "vocab", lessonId: LC.id,
          prompt: qv.t,
          opts: LC.quiz.opts.map(function (o) { return o.label; }),
          answer: LC.quiz.answerIdx,
          why: qv.m + (qv.r ? "（" + qv.r + "）" : "")
        });
      }
    }
    Store.saveProgress(p);
    var idx = LC.pending[mode].shift();
    if (known) {
      LC.done[mode] += 1; LC.correct[mode] += 1;
    } else if (!LC.repeats[idx]) {
      LC.repeats[idx] = true;
      LC.pending[mode].push(idx);
    } else {
      LC.done[mode] += 1;
    }
    LC.vocabSeen += 1;
    LC.quiz = null;
    LC.quizFb = null;
    LC.revealed = false;
    if (allDone()) return finishLesson(mode);
    questPulse();
    paintLesson();
  }

  function handleVocabQuiz(choiceIdx) {
    if (!LC.quiz || LC.quizFb) return;      // 已作答，等「继续」
    LC.quizFb = { choice: choiceIdx, correct: choiceIdx === LC.quiz.answerIdx };
    paintLesson();
  }

  function handleVocabQuizContinue() {
    if (!LC.quizFb) return;
    commitVocabStep(LC.quizFb.correct);
  }

  /* ---- 词义配对（多邻国式） ---- */
  function handleMatchPick(side, idx) {
    if (!LC || LC.answering) return;
    var cur = LC.pending.grammar[0];
    var item = LC.items.grammar[cur];
    if (!item || item.type !== "match") return;
    if (!LC.matchState) LC.matchState = { matched: {}, pickT: -1, wrong: null, wrongT: -1, last: null };
    var st = LC.matchState;
    if (st.matched[idx]) return;
    if (side === "t") { st.pickT = st.pickT === idx ? -1 : idx; st.wrong = null; paintLesson(); return; }
    if (st.pickT < 0) { toast("先点左边的单词", ""); return; }
    if (item.pairs[st.pickT].m === item.pairs[idx].m) {
      st.matched[st.pickT] = true; st.matched[idx] = true;
      st.last = { t: st.pickT, m: idx };
      st.pickT = -1; st.wrong = null; st.wrongT = -1;
    } else {
      st.wrong = { side: "m", i: idx }; st.wrongT = st.pickT;
      setTimeout(function () {
        if (LC && LC.matchState === st && !LC.answering) { st.wrong = null; st.wrongT = -1; paintLesson(); }
      }, 450);
    }
    paintLesson();
  }
  function handleMatchDone() {
    if (!LC || LC.answering) return;
    var cur = LC.pending.grammar[0];
    var item = LC.items.grammar[cur];
    if (!item || item.type !== "match") return;
    LC.answering = { mode: "grammar", idx: LC.done.grammar, item: item, correct: true, isLast: LC.pending.grammar.length === 1 };
    handleContinue();
  }

  /* ---- 点词组句（多邻国式） ---- */
  function ensureOrderState() {
    if (!LC.orderState) LC.orderState = { picked: [], fb: null };
    return LC.orderState;
  }
  function handleOrderPick(idx) {
    if (!LC || LC.answering) return;
    var st = ensureOrderState();
    if (st.fb || st.picked.indexOf(idx) >= 0) return;
    st.picked.push(idx);
    paintLesson();
  }
  function handleOrderUnpick(slot) {
    if (!LC || LC.answering) return;
    var st = ensureOrderState();
    if (st.fb) return;
    st.picked.splice(slot, 1);
    paintLesson();
  }
  function handleOrderCheck() {
    if (!LC || LC.answering) return;
    var cur = LC.pending.grammar[0];
    var item = LC.items.grammar[cur];
    if (!item || item.type !== "order") return;
    var st = ensureOrderState();
    if (st.picked.length !== item.words.length) { toast("先把所有词块用完", "bad"); return; }
    var correct = st.picked.every(function (wi, slot) { return item.words[wi] === item.answer[slot]; });
    st.fb = { correct: correct, isLast: LC.pending.grammar.length === 1 };
    LC.answering = { mode: "grammar", idx: LC.done.grammar, item: item, correct: correct };
    var p = Store.progress();
    Store.recordSkill(p, "grammar", correct);
    Store.saveProgress(p);
    paintLesson();
  }

  /* ---- 拼写题（键盘输入） ---- */
  function normSpell(s) {
    return String(s || "").trim().toLowerCase().replace(/[.!,;:?]+$/g, "");
  }
  function submitSpell() {
    if (!LC || LC.answering) return;
    var mode = "grammar";
    var cur = LC.pending[mode][0];
    var item = LC.items[mode][cur];
    var el = document.getElementById("spell-input");
    var val = el ? el.value : "";
    if (!normSpell(val)) { toast("先输入答案再检查", "bad"); if (el) el.focus(); return; }
    var correct = normSpell(val) === normSpell(item.answer);
    LC.answering = { mode: mode, idx: LC.done[mode], item: item, correct: correct, typed: val.trim(), isLast: LC.pending[mode].length === 1 };
    var p = Store.progress();
    Store.recordSkill(p, mode, correct);
    if (!correct) {
      /* 转成选择题存入错题本，重练时仍可用；拼写为词义类，标「词汇」 */
      var ropts = DATA.shuffle([item.answer].concat(item.distract || []));
      Store.recordMistake(p, {
        lang: LC.lang.code, mode: mode === "grammar" && item.qtype === "meaning" ? "vocab" : mode, lessonId: LC.id,
        prompt: "拼写：" + (item.hint || ""), opts: ropts, answer: ropts.indexOf(item.answer),
        why: item.why || ""
      });
    }
    Store.saveProgress(p);
    paintLesson();
  }
  function giveUpSpell() {
    if (!LC || LC.answering) return;
    var mode = "grammar";
    var cur = LC.pending[mode][0];
    var item = LC.items[mode][cur];
    LC.answering = { mode: mode, idx: LC.done[mode], item: item, correct: false, typed: "", isLast: LC.pending[mode].length === 1 };
    var p = Store.progress();
    Store.recordSkill(p, mode, false);
    Store.saveProgress(p);
    paintLesson();
  }

  /* ---- 口语 ---- */
  /* 无 ASR / 识别服务不可达时的降级：听原音 → 录音回放 → 自评 */
  var REC = null;
  function speakPractice() {
    if (LC) { LC.speakFx = Views.speakPractice(""); paintLesson(); }
  }
  function recToggle() {
    if (REC && REC.mr && REC.recording) {
      try { REC.mr.stop(); } catch (e) {}
      return;
    }
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || !window.MediaRecorder) {
      toast("当前浏览器不支持录音回放，可点「听原音」跟读后继续", "bad");
      return;
    }
    navigator.mediaDevices.getUserMedia({ audio: true }).then(function (stream) {
      var chunks = [];
      var mr = new window.MediaRecorder(stream);
      mr.ondataavailable = function (e) { if (e.data && e.data.size) chunks.push(e.data); };
      mr.onstop = function () {
        stream.getTracks().forEach(function (t) { t.stop(); });
        var url = "";
        try { url = URL.createObjectURL(new Blob(chunks, { type: mr.mimeType || "audio/webm" })); } catch (e) {}
        REC = { recorded: true, url: url };
        if (LC) { LC.speakFx = Views.speakPractice("recorded"); paintLesson(); }
      };
      REC = { mr: mr, recording: true };
      mr.start();
      if (LC) { LC.speakFx = Views.speakPractice("recording"); paintLesson(); }
    }).catch(function () { toast("无法访问麦克风，请允许权限后重试", "bad"); });
  }
  function recPlay() {
    if (REC && REC.url) { try { new Audio(REC.url).play(); } catch (e) {} }
  }

  function handleMic() {
    if (!LC) return;
    var mode = "speaking";
    if (!LC.pending[mode].length) return;
    var btn = document.getElementById("mic-btn");
    var hint = document.getElementById("mic-hint");
    if (!Speech.asrAvailable()) {
      speakPractice();
      return;
    }
    var cur = LC.pending[mode][0];
    var item = LC.items[mode][cur];
    LC.said = "";
    if (btn) btn.classList.add("rec");
    if (hint) hint.textContent = "正在聆听…请朗读上面的句子";
    LC.rec = Speech.listen(LC.lang.locale, {
      onPartial: function (t) { if (hint) hint.textContent = "听到：" + t; },
      onResult: function (t) { LC.said = t; },
      onError: function (msg) {
        if (btn) btn.classList.remove("rec");
        if (msg) toast(msg, "bad");
        // 识别服务不可达 → 立即降级为录音回放练习
        if (!Speech.asrAvailable()) { speakPractice(); return; }
        if (hint) hint.textContent = msg || "识别失败，请重试";
      },
      onEnd: function () {
        if (btn) btn.classList.remove("rec");
        if (!Speech.asrAvailable()) { speakPractice(); return; }
        evaluateSpeech(item);
      }
    });
  }

  function evaluateSpeech(item) {
    var mode = "speaking";
    var said = LC.said || "";
    var sc = Speech.score(item.text, said, LC.lang.code, item.r);
    var marks = Speech.mark(item.text, said, LC.lang.code, item.r);
    var ok = sc >= 70;
    LC.speakFxScore = { score: sc, ok: ok, said: said, marks: marks };
    LC.speakFx = Views.speakResult(sc, marks, said, ok);
    if (hintEl()) hintEl().textContent = "识别完成，可重录或继续下一句";
    paintLesson();
  }
  function hintEl() { return document.getElementById("mic-hint"); }

  function commitSpeaking(manual) {
    var mode = "speaking";
    var fx = LC.speakFxScore;
    var p = Store.progress();
    if (manual) {
      // 无识别能力的兜底：不计入正确率，只记完成次数
      p.skills.speaking.total += 1;
      Store.saveProgress(p);
      LC.done[mode] += 1;
    } else {
      var ok = fx ? fx.ok : false;
      Store.recordSkill(p, mode, ok);
      p.skills.speaking.scoreSum += fx ? fx.score : 0;
      Store.saveProgress(p);
      LC.done[mode] += 1;
      if (ok) LC.correct[mode] += 1;
    }
    LC.pending[mode].shift();
    LC.speakFx = null; LC.speakFxScore = null; LC.said = "";
    if (allDone()) return finishLesson(mode);
    paintLesson();
  }

  /* ---- 完成 ---- */
  function finishLesson(lastMode) {
    var total = 0, correct = 0, modes = {};
    DATA.MODES.forEach(function (m) {
      total += LC.total[m.key];
      correct += LC.correct[m.key];
      modes[m.key] = LC.total[m.key] ? Math.round(LC.correct[m.key] / LC.total[m.key] * 100) : 0;
    });
    var res = Store.completeLesson(LC.id, { total: total, correct: correct, perfect: correct === total, modes: modes });
    LC.finished = true;
    var learnedVocab = (LC.items.vocab || []).map(function (v, i) { return { idx: i, t: v.t, m: v.m }; });
    var learnedSentences = [];
    (LC.items.speaking || []).forEach(function (v, i) { learnedSentences.push({ idx: i, kind: "speaking", text: v.text, tr: v.tr }); });
    (LC.items.listening || []).forEach(function (v, i) { learnedSentences.push({ idx: i, kind: "listening", text: v.text, tr: v.tr }); });
    LC.resultCtx = {
      lessonId: LC.id, result: res,
      perfectLabel: correct === total ? "全对" : Math.round(correct / Math.max(1, total) * 100) + "%",
      learnedVocab: learnedVocab, learnedSentences: learnedSentences
    };
    paintLesson();
    if (res.badges && res.badges.length) {
      res.badges.forEach(function (b, i) {
        setTimeout(function () { toast("解锁成就：" + b.name, "good"); }, 400 + i * 420);
      });
    }
    questToasts(res.quests, 1200);
  }

  /* ======================================================================
     听写模式
     ====================================================================== */
  function dictateItem() {
    return LC && LC.active === "listening" ? LC.items.listening[LC.pending.listening[0]] : null;
  }
  function toggleDictate() {
    if (!LC || LC.active !== "listening") return;
    var ta = document.getElementById("dictate-input");
    if (ta) LC.dictate.draft = ta.value;
    LC.dictate.active = !LC.dictate.active;
    LC.dictate.result = null;
    paintLesson();
  }
  function submitDictate() {
    var it = dictateItem();
    var ta = document.getElementById("dictate-input");
    if (!it || !ta) return;
    var val = ta.value.trim();
    LC.dictate.draft = val;
    if (!val) { toast("先输入你听到的内容", "bad"); return; }
    var score = Speech.score(it.text, val, LC.lang.code, it.r);
    var marks = Speech.mark(it.text, val, LC.lang.code, it.r);
    LC.dictate.result = { score: score, marks: marks };
    if (score >= 85) {
      var p = Store.progress();
      p.xp += 3;
      var t = Store._util.todayKey();
      p.days[t] = (p.days[t] || 0) + 3;
      Store.saveProgress(p);
      toast("听写优秀，+3 XP", "good");
    }
    questPulse();
    paintLesson();
    var nt = document.getElementById("dictate-input");
    if (nt) nt.focus();
  }

  /* ======================================================================
     错题重练 / 单词间隔复习
     ====================================================================== */
  function startReview() {
    var list = Store.mistakes();
    if (!list.length) { toast("错题本是空的", "good"); return; }
    RV = { items: list, idx: 0, fixed: 0, fb: null };
    paintReview();
  }
  function startWordReview() {
    var due = Store.vocabDue(20);
    if (!due.length) { toast("暂时没有到期的单词，先去学几课吧", "good"); return; }
    var pool = {};
    var items = due.map(function (d) {
      var v = d.vocab, lang = d.lang;
      if (!pool[lang]) {
        var seen = {};
        pool[lang] = DATA.glossary(lang).map(function (g) { return g.m; }).filter(function (m) {
          if (seen[m]) return false; seen[m] = 1; return true;
        });
      }
      var distract = DATA.shuffle(pool[lang].filter(function (m) { return m !== v.m; })).slice(0, 2);
      var opts = DATA.shuffle([v.m].concat(distract));
      return {
        srs: true, key: d.key, lang: lang, mode: "vocab",
        prompt: v.t, sub: (v.r ? v.r + " · " : "") + "选出正确释义",
        speakText: v.t, opts: opts, answer: opts.indexOf(v.m), why: DATA.exText(v)
      };
    });
    RV = { items: items, idx: 0, fixed: 0, fb: null, words: true };
    paintReview();
  }
  function paintReview() {
    if (!RV) return;
    App.innerHTML = Views.reviewStage(RV.items[RV.idx], RV.idx, RV.items.length, RV.fb);
    window.scrollTo(0, 0);
  }
  function reviewAnswer(opt) {
    if (!RV || RV.fb) return;
    var m = RV.items[RV.idx];
    var correct = opt === m.answer;
    RV.fb = { opt: opt, correct: correct };
    var p = Store.progress();
    Store.recordSkill(p, m.mode, correct);
    Store.saveProgress(p);
    if (m.srs) {
      Store.reviewVocab(m.key, correct);
      if (correct) RV.fixed += 1;
    } else if (correct) {
      RV.fixed += 1;
      var out = Store.resolveMistake(m.id);
      ((out && out.badges) || []).forEach(function (b, i) { setTimeout(function () { toast("解锁成就：" + b.name, "good"); }, 400 + i * 420); });
      if (out && out.heartBack) setTimeout(function () { toast("错题攻克 3 题，回复 1 颗红心", "good"); }, 250);
      questToasts(out && out.quests, 900);
    }
    paintReview();
  }
  function reviewNext() {
    if (!RV) return;
    RV.idx += 1;
    RV.fb = null;
    if (RV.idx >= RV.items.length) {
      var fixed = RV.fixed, total = RV.items.length, words = !!RV.words;
      RV = null;
      App.innerHTML = Views.reviewResult(fixed, total, words);
      window.scrollTo(0, 0);
      return;
    }
    paintReview();
  }

  /* ======================================================================
     限时挑战
     ====================================================================== */
  function startChallenge() {
    var codes = CH_SETUP.lang === "all" ? null : [CH_SETUP.lang];
    var pool = DATA.challengePool(codes);
    if (!pool.length) { toast("题库为空", "bad"); return; }
    CH = {
      playing: true, pool: pool,
      total: CH_SETUP.secs * 1000, left: CH_SETUP.secs * 1000,
      gain: 0, combo: 0, bestCombo: 0, n: 0, correct: 0,
      q: null, answering: null
    };
    nextChallengeQ();
    paintChallenge();
    chTimer = setInterval(chTick, 200);
  }
  function chTick() {
    if (!CH || !CH.playing) { clearInterval(chTimer); chTimer = null; return; }
    CH.left -= 200;
    var fill = document.getElementById("ch-timer-fill");
    var t = document.getElementById("ch-time");
    if (fill) fill.style.width = Math.max(0, CH.left / CH.total * 100) + "%";
    if (t) t.textContent = Math.ceil(Math.max(0, CH.left) / 1000) + "s";
    if (CH.left <= 0) endChallenge();
  }
  function nextChallengeQ() {
    CH.q = CH.pool[Math.floor(Math.random() * CH.pool.length)];
    CH.answering = null;
  }
  function paintChallenge() {
    App.innerHTML = Views.challengeStage(CH);
  }
  function challengeAnswer(opt) {
    if (!CH || !CH.playing || CH.answering) return;
    var q = CH.q;
    var correct = opt === q.a;
    var gain = 0;
    CH.n += 1;
    if (correct) {
      CH.combo += 1;
      CH.bestCombo = Math.max(CH.bestCombo, CH.combo);
      CH.correct += 1;
      gain = 5 + Math.min(CH.combo - 1, 10);
      CH.gain += gain;
    } else {
      CH.combo = 0;
    }
    CH.answering = { opt: opt, correct: correct, gain: gain };
    var p = Store.progress();
    Store.recordSkill(p, q.kind, correct);
    if (!correct) {
      Store.recordMistake(p, {
        lang: q.lang, mode: q.kind, prompt: q.prompt,
        opts: q.opts, answer: q.a, why: q.why,
        text: q.kind === "listening" ? q.speakText : ""
      });
    }
    Store.saveProgress(p);
    paintChallenge();
    setTimeout(function () {
      if (!CH || !CH.playing || CH.left <= 0) return;
      nextChallengeQ();
      paintChallenge();
    }, correct ? 550 : 1100);
  }
  function endChallenge() {
    if (!CH) return;
    clearInterval(chTimer); chTimer = null;
    var res = Store.saveChallengeResult(CH.gain, CH.bestCombo);
    var out = { gain: CH.gain, correct: CH.correct, n: CH.n, bestCombo: CH.bestCombo, best: res.best, isRecord: res.isRecord };
    CH.playing = false;
    CH = null;
    App.innerHTML = Views.challengeResult(out);
    window.scrollTo(0, 0);
    (res.badges || []).forEach(function (b, i) { setTimeout(function () { toast("解锁成就：" + b.name, "good"); }, 400 + i * 420); });
    questToasts(res.quests, 1000);
  }

  /* ---- 任务 辅助 ---- */
  function questToasts(list, base) {
    (list || []).forEach(function (q, i) {
      setTimeout(function () {
        toast(q.allBonus ? "今日任务全部完成，恭喜！" : "任务完成：" + q.label + "（+15 XP）", "good");
      }, (base || 300) + i * 500);
    });
  }
  function questPulse(base) { questToasts(Store.checkQuests(), base); }

  /* ======================================================================
     事件
     ====================================================================== */
  document.addEventListener("click", function (ev) {
    var t = ev.target;

    // 落地页锚点平滑滚动
    var anchor = t.closest && t.closest('a[href^="#"]');
    if (anchor) {
      var href = anchor.getAttribute("href");
      if (href && href.indexOf("#/") !== 0) {
        ev.preventDefault();
        var node = document.querySelector(href);
        if (node) node.scrollIntoView({ behavior: "smooth", block: "start" });
        return;
      }
      return; // 交由 hash 路由处理
    }

    // 朗读
    var sp = t.closest && t.closest("[data-speak]");
    if (sp) {
      if (!Speech.ttsSupported) { toast("当前浏览器不支持语音朗读", "bad"); return; }
      Speech.speak(sp.getAttribute("data-speak"), sp.getAttribute("data-locale"), { rate: 0.9 });
      return;
    }

    // 路由跳转
    var link = t.closest && t.closest("[data-link]");
    if (link) { go(link.getAttribute("data-link")); return; }

    // 行为
    var act = t.closest && t.closest("[data-action]");
    if (!act) return;
    var action = act.getAttribute("data-action");

    switch (action) {
      case "try-first-lesson":
        goFirstLesson();
        break;
      case "onboard-skip":
        markOnboarded();
        render();
        break;
      case "logout":
        Store.logout(); toast("已退出，当前为游客模式"); go("#/"); break;
      case "pick-profile": {
        var pr = Store.pickProfile(act.getAttribute("data-id"));
        if (pr.error) { toast(pr.error, "bad"); break; }
        toast("已切换到 " + pr.user.name, "good");
        if (location.hash === "#/dashboard") render(); else go("#/dashboard");
        break;
      }
      case "reset":
        if (confirm("确定要清空本机保存的全部数据吗？此操作不可恢复。")) Store.resetAll();
        break;
      case "reload": location.reload(); break;
      case "post": doPost(); break;
      case "like":
        if (Store.actor().guest) { toast("创建本机档案后即可点赞", "bad"); break; }
        Store.toggleLike(act.getAttribute("data-id")); render(); break;
      case "toggle-comments": {
        var post = act.closest(".post");
        var box = post && post.querySelector(".comments");
        if (box) box.style.display = box.style.display === "none" ? "flex" : "none";
        break;
      }
      case "comment": doComment(act.getAttribute("data-id")); break;
      case "del-post":
        if (confirm("删除这条动态？")) { Store.deletePost(act.getAttribute("data-id")); render(); }
        break;
      case "mode": if (LC) { LC.active = act.getAttribute("data-mode"); LC.answering = null; LC.revealed = false; LC.speakFx = null; LC.speakFxScore = null; LC.dictate = { active: false, result: null, draft: "" }; paintLesson(); } break;
      case "reveal": if (LC) { LC.revealed = true; paintLesson(); } break;
      case "known": if (LC) handleVocab(true); break;
      case "unknown": if (LC) handleVocab(false); break;
      case "quiz-opt": if (LC && LC.quiz) handleVocabQuiz(+act.getAttribute("data-opt")); break;
      case "quiz-continue": if (LC) handleVocabQuizContinue(); break;
      case "speak-vocab":
        if (LC) { var cv = LC.items.vocab[LC.pending.vocab[0]]; if (cv) Speech.speak(cv.t, LC.lang.locale); }
        break;
      case "answer": if (LC) handleAnswer(+act.getAttribute("data-opt")); break;
      case "spell-submit": submitSpell(); break;
      case "spell-giveup": giveUpSpell(); break;
      case "match-pick": handleMatchPick(act.getAttribute("data-side"), parseInt(act.getAttribute("data-idx"), 10)); break;
      case "match-done": handleMatchDone(); break;
      case "order-pick": handleOrderPick(parseInt(act.getAttribute("data-idx"), 10)); break;
      case "order-unpick": handleOrderUnpick(parseInt(act.getAttribute("data-slot"), 10)); break;
      case "order-check": handleOrderCheck(); break;
      case "continue": if (LC) handleContinue(); break;
      case "play": playAudio(1); break;
      case "play-slow": playAudio(0.65); break;
      case "toggle-script":
        if (LC) { LC.revealed = !LC.revealed; paintLesson(); }
        break;
      case "dictate":
        toggleDictate();
        break;
      case "dictate-submit":
        submitDictate();
        break;
      case "speak-target":
        if (LC) { var sp2 = LC.items.speaking[LC.pending.speaking[0]]; if (sp2) Speech.speak(sp2.text, LC.lang.locale); }
        break;
      case "mic": handleMic(); break;
      case "speak-skip":
        if (LC && LC.active === "speaking") commitSpeaking(true);
        break;
      case "rec": recToggle(); break;
      case "rec-play": recPlay(); break;
      case "next":
        if (LC && LC.active === "speaking") commitSpeaking(!LC.speakFxScore);
        break;
      case "redo": if (LC) { startLesson(LC.id); } break;
      case "add-review": {
        var lid2 = act.getAttribute("data-lesson-id");
        var info2 = DATA.lessonOf(lid2);
        if (!info2) break;
        var added = 0;
        if (info2.lesson.vocab) {
          info2.lesson.vocab.forEach(function (_, i) { Store.reviewVocab(lid2 + "#" + i, false); added++; });
        }
        if (added) toast("已把 " + added + " 个词加入复习队列，到期时自动提醒", "good");
        break;
      }
      /* 错题本 / 单词复习 */
      case "rv-start": startReview(); break;
      case "rv-words": startWordReview(); break;
      case "rv-clear":
        if (confirm("确定要清空错题本吗？全部错题记录将被删除。")) Store.clearMistakes();
        render();
        break;
      case "rv-remove": Store.removeMistake(act.getAttribute("data-id")); render(); break;
      case "rv-answer":
        if (RV) reviewAnswer(+act.getAttribute("data-opt"));
        break;
      case "rv-next": reviewNext(); break;
      /* 限时挑战 */
      case "ch-start": startChallenge(); break;
      case "ch-again":
        go("#/challenge");
        setTimeout(function () { startChallenge(); }, 80);
        break;
      case "ch-answer":
        if (CH) challengeAnswer(+act.getAttribute("data-opt"));
        break;
      case "ch-play":
        if (CH && CH.q && CH.q.speakText) Speech.speak(CH.q.speakText, CH.q.locale, { rate: 0.9 });
        break;
      case "locked":
        toast("先完成前面的课程来解锁这一课", "bad");
        break;
    }
  });

  function playAudio(rate) {
    if (!LC || LC.active !== "listening") return;
    var item = LC.items.listening[LC.pending.listening[0]];
    if (!item) return;
    var big = document.getElementById("play-big");
    if (big) big.classList.add("playing");
    Speech.speak(item.text, LC.lang.locale, { rate: rate }).then(function () {
      var b = document.getElementById("play-big");
      if (b) b.classList.remove("playing");
    });
  }

  function doPost() {
    if (Store.actor().guest) { toast("创建本机档案后即可发布动态", "bad"); return; }
    var ta = document.getElementById("post-text");
    if (!ta || !ta.value.trim()) { toast("写点什么再发布吧", "bad"); return; }
    var sel = document.querySelector('input[name="post-lang"]:checked');
    var res = Store.addPost(ta.value, sel ? sel.value : "all", []);
    if (res) {
      toast("已发布", "good");
      if (res.badges && res.badges.length) res.badges.forEach(function (b) { toast("解锁成就：" + b.name, "good"); });
      render();
    }
  }

  function doComment(id) {
    if (Store.actor().guest) { toast("创建本机档案后即可评论", "bad"); return; }
    var input = document.querySelector('[data-comment-input="' + id + '"]');
    if (!input || !input.value.trim()) return;
    Store.addComment(id, input.value);
    render();
  }

  /* ---- 表单 ---- */
  document.addEventListener("submit", function (ev) {
    var form = ev.target;
    if (form.id === "onboard-form") {
      ev.preventDefault();
      var fo = new FormData(form);
      var box = document.getElementById("auth-err");
      var code = (fo.getAll("targetLangs")[0]) || "en";
      if (!DATA.langIndex[code]) code = "en";
      var res = Store.register({
        name: (fo.get("name") || "").trim() || "学习者",
        targetLangs: [code],
        level: fo.get("level") || "A1",
        dailyGoal: 30
      });
      if (res.error) {
        if (box) box.innerHTML = '<div class="form-err">' + Views.esc(res.error) + "</div>";
        return;
      }
      markOnboarded();
      toast("档案创建成功，开始第一课", "good");
      DATA.ensureLang(code).then(function () {
        var id = DATA.firstLessonOfLang(code);
        go(id ? "#/learn/" + id : "#/dashboard");
      }).catch(function () { go("#/dashboard"); });
      return;
    }
    if (form.id === "auth-form") {
      ev.preventDefault();
      var fd = new FormData(form);
      var box = document.getElementById("auth-err");
      var data = {
        name: fd.get("name"),
        level: fd.get("level"), dailyGoal: +(fd.get("dailyGoal") || 30),
        targetLangs: fd.getAll("targetLangs")
      };
      var res = Store.register(data);
      if (res.error) {
        if (box) box.innerHTML = '<div class="form-err">' + Views.esc(res.error) + "</div>";
        return;
      }
      toast(res.inherited ? "档案创建成功，游客进度已继承到新档案" : "档案创建成功，欢迎加入", "good");
      go("#/dashboard");
      return;
    }
    if (form.id === "profile-form") {
      ev.preventDefault();
      var f2 = new FormData(form);
      var langs = f2.getAll("targetLangs");
      if (!langs.length) { toast("至少保留一门目标语言", "bad"); return; }
      Store.updateUser({
        name: (f2.get("name") || "").trim() || Store.currentUser().name,
        bio: (f2.get("bio") || "").trim(),
        targetLangs: langs,
        level: f2.get("level"),
        dailyGoal: +(f2.get("dailyGoal") || 30)
      });
      toast("已保存", "good");
      render();
    }
  });

  document.addEventListener("click", function (ev) {
    if (ev.target && ev.target.id === "demo-login") {
      var res = Store.register({ name: "演示档案", targetLangs: ["en", "ja"], level: "A1", dailyGoal: 30 });
      if (res.user) {
        /* 演示进度依赖英语主线课程，加载后再预置 */
        DATA.ensureLang("en").then(function () {
          seedDemo();
          toast("已进入演示档案，数据可随时清空", "good");
          go("#/dashboard");
        }).catch(function () { go("#/dashboard"); });
      }
    }
  });

  /* 演示账号预置学习记录，让图表与排行有内容 */
  function seedDemo() {
    var p = Store.progress();
    var ids = DATA.lessonsOfLang("en").slice(0, 3);
    ids.forEach(function (id, i) {
      var info = DATA.lessonOf(id);
      p.lessons[id] = { done: true, best: 78 + i * 6, attempts: 1 + (i % 2), xp: info.lesson.xp, at: Date.now() - i * 86400000, modes: { vocab: 80, grammar: 75, listening: 70, speaking: 72 } };
      (info.lesson.vocab || []).forEach(function (_, vi) {
        p.vocabBox[id + "#" + vi] = { box: 3, seen: 3, correct: 3, next: 0 };
      });
    });
    var today = new Date();
    for (var i = 0; i < 20; i++) {
      var k = Store._util.dateKey(Store._util.addDays(today, -i));
      p.days[k] = i < 9 ? 22 + ((i * 17) % 52) : 0;
    }
    p.xp = 690;
    p.streak = { count: 6, last: Store._util.todayKey() };
    p.bestStreak = 6;
    p.skills = {
      vocab: { total: 42, correct: 37 }, grammar: { total: 24, correct: 19 },
      listening: { total: 16, correct: 12 }, speaking: { total: 9, correct: 7, scoreSum: 9 * 76 }
    };
    Store.saveProgress(p);
    Store.evaluateBadges();
  }

  /* 挑战设置单选 & 词汇库搜索 */
  document.addEventListener("change", function (ev) {
    var el = ev.target;
    if (!el || !el.name) return;
    if (el.name === "ch-lang") CH_SETUP.lang = el.value;
    if (el.name === "ch-secs") CH_SETUP.secs = +el.value;
    if (el.name === "free-mode") {
      var fp = Store.progress();
      fp.freeMode = el.checked;
      Store.saveProgress(fp);
      toast(el.checked ? "自由模式已开启，全部课程随意学" : "自由模式已关闭，按顺序解锁", "good");
    }
  });
  document.addEventListener("input", function (ev) {
    if (ev.target && ev.target.id === "gl-q") {
      glQ = ev.target.value;
      var body = document.getElementById("gl-body");
      if (body) {
        var lang = (parse().page === "glossary" ? parse().arg : "") || "";
        body.innerHTML = Views.glossaryRows(lang, glQ);
      }
    }
  });

  /* ---------------- 启动 ----------------
     先加载摘要（语言元数据 + 规模），课程文件由当前路由按需加载 */
  window.addEventListener("hashchange", render);

  (function boot() {
    DATA.ensureSummary().then(render, render);
  })();
})();