'use strict';
/* Canvas-style final simulation. Loaded after app.js, reuses meta/questions/helpers. */

let fsData = null;
let fsAttempt = null;
let fsWorker = null;
let fsJobSeq = 0;
let fsPending = null;
let fsTimer = null;
let fsRunning = false;
let fsLoading = false;
let fsLastFocus = null;
let fsLangOverride = null;
let fsCurrentQuestion = 1;
let fsScrollFrame = null;
let fsDeckState = null;
const FS_DECK_KEY = 'feifei-final-sim-deck-v2';
const FS_HISTORY_KEY = 'feifei-final-sim-history-v1';
const FS_HISTORY_LIMIT = 30;
let fsHistoryCache = null;
let fsHistoryView = 'list';
let fsHistorySelectedId = null;
let fsHistoryAllOpen = false;
const FS_PAPER_DEFAULTS = { judgmentCount: 10, codingCount: 2, judgmentPoints: 5, codingPoints: 25, totalPoints: 100 };
const fsJudgmentCount = () => Number(fsData?.judgmentCount) || FS_PAPER_DEFAULTS.judgmentCount;
const fsCodingCount = () => Number(fsData?.codingCount) || FS_PAPER_DEFAULTS.codingCount;
const fsJudgmentPoints = () => Number(fsData?.shortPoints) || FS_PAPER_DEFAULTS.judgmentPoints;
const fsCodingPoints = () => Number(fsData?.codingPoints) || FS_PAPER_DEFAULTS.codingPoints;
const fsTotalPoints = () => Number(fsData?.totalPoints) || FS_PAPER_DEFAULTS.totalPoints;
const fsJudgmentMax = () => fsRound(fsJudgmentCount() * fsJudgmentPoints());
const fsCodeMax = () => fsRound(fsCodingCount() * fsCodingPoints());

const fs$ = (id) => document.getElementById(id);
const fsCurrentLang = () => fsLangOverride || (typeof language !== 'undefined' ? language : 'en');
const fsEsc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fsZh = () => fsCurrentLang() === 'zh';
const fsT = (zh, en) => (fsZh() ? zh : en);
const fsShuffle = (arr) => {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
};
const fsRound = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
const fsFmt = (n) => {
  const v = fsRound(n);
  return Number.isInteger(v) ? String(v) : v.toFixed(2);
};
const fsBi = (value) => {
  if (value == null) return '';
  if (typeof value === 'string') return value;
  const lang = fsCurrentLang();
  return value[lang] ?? value.en ?? value.zh ?? '';
};
const fsMd = (text) => (typeof md === 'function' ? md(text) : fsEsc(text));
const fsChapterLabel = (id) => {
  const chapter = meta?.chapters?.find((c) => c.id === id);
  if (!chapter) return id || '';
  return chapter.name?.[fsCurrentLang()] || chapter.name?.zh || chapter.name?.en || id;
};
const fsChapterLabelPair = (id) => {
  const chapter = meta?.chapters?.find((c) => c.id === id);
  if (!chapter) return id || '';
  const zh = chapter.name?.zh || chapter.name?.en || id;
  const en = chapter.name?.en || zh;
  return fsZh() ? `${zh} ${en}` : `${en} ${zh}`;
};

/* ------------------------------------------------------------------ *
 * Data loading / paper construction
 * ------------------------------------------------------------------ */
async function fsLoadData() {
  if (fsData) return fsData;
  const res = await fetch('data/final-simulation.json', { cache: 'no-store' });
  if (!res.ok) throw new Error('最终模拟题库文件未找到。');
  fsData = await res.json();
  return fsData;
}

function fsPickMcqs(count) {
  const mcqs = (questions || []).filter((q) => q.type === 'mcq' && q.options?.length >= 2);
  if (!mcqs.length) return [];
  const byChapter = new Map();
  for (const q of mcqs) {
    if (!byChapter.has(q.chapter)) byChapter.set(q.chapter, []);
    byChapter.get(q.chapter).push(q);
  }
  const chapters = [...byChapter.keys()];
  const shuffled = fsShuffle(chapters);
  const chosenChapters = shuffled.slice(0, Math.min(count, chapters.length));
  const picked = chosenChapters.map((cid) => {
    const pool = byChapter.get(cid);
    return pool[Math.floor(Math.random() * pool.length)];
  });
  // If the current (possibly custom) bank has fewer chapters than needed, fill from the rest.
  if (picked.length < count) {
    const used = new Set(picked.map((q) => q.id));
    const rest = fsShuffle(mcqs.filter((q) => !used.has(q.id)));
    for (const q of rest) {
      if (picked.length >= count) break;
      picked.push(q);
    }
  }
  return picked.slice(0, count);
}

function fsDeckSource(kind) {
  return kind === 'judgment'
    ? (Array.isArray(fsData?.judgments) ? fsData.judgments.map((g) => g.id) : [])
    : (Array.isArray(fsData?.coding) ? fsData.coding.map((c) => c.id) : []);
}

function fsDeckStorageKey() {
  return FS_DECK_KEY + '-' + fsDeckSource('judgment').length + '-' + fsDeckSource('coding').length;
}

function fsDeckInit() {
  if (fsDeckState) return fsDeckState;
  const allJ = fsDeckSource('judgment');
  const allC = fsDeckSource('coding');
  try {
    const raw = JSON.parse(sessionStorage.getItem(fsDeckStorageKey()) || 'null');
    if (raw && raw.version === 2 && Array.isArray(raw.j) && Array.isArray(raw.c)) {
      const validJ = raw.j.filter((id) => allJ.includes(id));
      const validC = raw.c.filter((id) => allC.includes(id));
      if (new Set(validJ).size === validJ.length && new Set(validC).size === validC.length) {
        fsDeckState = { version: 2, j: validJ, c: validC, lastJ: Array.isArray(raw.lastJ) ? raw.lastJ : [], lastC: Array.isArray(raw.lastC) ? raw.lastC : [] };
      }
    }
  } catch {}
  if (!fsDeckState) fsDeckState = { version: 2, j: fsShuffle(allJ), c: fsShuffle(allC), lastJ: [], lastC: [] };
  return fsDeckState;
}

function fsDeckSave() {
  if (!fsDeckState) return;
  try { sessionStorage.setItem(fsDeckStorageKey(), JSON.stringify(fsDeckState)); } catch {}
}

function fsDeckDraw(kind, count) {
  const state = fsDeckInit();
  const all = fsDeckSource(kind);
  const byId = new Map((kind === 'judgment' ? fsData.judgments : fsData.coding).map((item) => [item.id, item]));
  let unused = kind === 'judgment' ? state.j : state.c;
  if (unused.length < count) {
    // The deck has been fully used. Start a fresh deck but explicitly exclude the
    // immediately previous paper so two consecutive rebuilds never share a question.
    const previous = new Set((kind === 'judgment' ? state.lastJ : state.lastC) || []);
    const candidates = all.filter((id) => !previous.has(id));
    unused = fsShuffle(candidates.length >= count ? candidates : all);
  }
  const ids = unused.splice(0, count);
  if (kind === 'judgment') { state.j = unused; state.lastJ = ids; }
  else { state.c = unused; state.lastC = ids; }
  fsDeckSave();
  return ids.map((id) => byId.get(id)).filter(Boolean);
}

function fsBuildPaper() {
  if (!fsData) throw new Error('最终模拟题库尚未载入。');
  if (typeof questions === 'undefined' || !Array.isArray(questions) || !questions.length) {
    throw new Error('练习题库尚未载入，请刷新页面后重试。');
  }
  const judgments = fsDeckDraw('judgment', fsJudgmentCount());
  const coding = fsDeckDraw('coding', fsCodingCount());
  const mcqs = [];
  if (judgments.length < fsJudgmentCount()) throw new Error('最终模拟选择题池不足，请重新载入页面。');
  if (coding.length < fsCodingCount()) throw new Error('最终模拟编程题数据不完整。');
  fsCurrentQuestion = 1;
  fsAttempt = {
    mcqs,
    judgments,
    coding,
    answers: { mcq: {}, jstmt: {}, code: {} },
    codeTouched: {},
    answerTimes: {},
    codeResults: null,
    results: null,
    submitted: false,
    startedAt: Date.now(),
  };
  coding.forEach((c, i) => {
    fsAttempt.answers.code[i] = c.starter || '';
    fsAttempt.codeTouched[i] = false;
  });
}

function fsQuestionCount() {
  return fsAttempt ? fsAttempt.mcqs.length + fsAttempt.judgments.length + fsAttempt.coding.length : 0;
}

function fsAnsweredCount() {
  if (!fsAttempt) return 0;
  let n = 0;
  fsAttempt.mcqs.forEach((_, i) => {
    if (fsAttempt.answers.mcq[i] !== undefined) n++;
  });
  fsAttempt.judgments.forEach((g, i) => {
    const answers = fsAttempt.answers.jstmt[i] || {};
    if (g.statements.every((_, si) => answers[si] === 'true' || answers[si] === 'false')) n++;
  });
  fsAttempt.coding.forEach((_, i) => {
    if (fsAttempt.codeTouched[i]) n++;
  });
  return n;
}

/* ------------------------------------------------------------------ *
 * Rendering
 * ------------------------------------------------------------------ */
function fsElapsedText(ms) {
  const sec = Math.max(0, Math.floor(ms / 1000));
  return `${String(Math.floor(sec / 60)).padStart(2, '0')}:${String(sec % 60).padStart(2, '0')}`;
}

function fsHeader() {
  const timer = fsAttempt?.submitted
    ? fsElapsedText((fsAttempt.submittedAt || fsAttempt.startedAt) - fsAttempt.startedAt)
    : '00:00';
  return `<header class="fs-topbar">
    <div class="fs-brand">
      <span class="fs-mark" aria-hidden="true">▣</span>
      <div><strong>${fsT('最终模拟', 'Final Simulation')}</strong><small>Canvas style · ${fsQuestionCount()} questions · ${fsTotalPoints()} pts</small></div>
    </div>
    <div class="fs-top-meta">
      <span class="fs-pill">${fsT('全部章节', 'All chapters')}</span>
      <span class="fs-pill" id="fsTimer">${timer}</span>
      <span id="fsProgress">${fsT('已答', 'Answered')} 0 / ${fsQuestionCount()}</span>
      <button type="button" class="fs-rebuild" id="fsRebuild" title="${fsT('重新组卷 / Rebuild paper', 'Rebuild paper / 重新组卷')}">↻ ${fsT('重新组卷', 'Rebuild')}</button>
      <button type="button" class="fs-rebuild fs-history-btn" id="fsHistoryBtn" title="${fsT('历史题目 / History', 'History / 历史题目')}">◷ ${fsT('历史题目', 'History')}</button>
      <button type="button" class="fs-rebuild fs-abc-btn" id="fsAbcBtn" title="${fsT('考前三卷 A/B/C · 100 分 / Pre-exam papers A/B/C', 'Pre-exam papers A/B/C · 100 pts / 考前三卷')}">◈ 考前三卷</button>
      <span class="fs-language" role="group" aria-label="${fsT('题目语言', 'Question language')}">
        <button type="button" class="fs-lang-btn ${!fsZh() ? 'active' : ''}" data-fs-lang="en" aria-pressed="${!fsZh()}">EN</button>
        <button type="button" class="fs-lang-btn ${fsZh() ? 'active' : ''}" data-fs-lang="zh" aria-pressed="${fsZh()}">中文</button>
      </span>
      <button type="button" class="fs-close" id="fsClose" aria-label="${fsT('关闭最终模拟', 'Close final simulation')}">✕</button>
    </div>
  </header>`;
}

function fsIntro() {
  const judgmentCount = fsJudgmentCount();
  const codingCount = fsCodingCount();
  const judgmentPoints = fsJudgmentPoints();
  const codingPoints = fsCodingPoints();
  const totalPoints = fsTotalPoints();
  const perStatement = fsRound(judgmentPoints / 4);
  const judgmentPool = Number(fsData?.judgmentPool) || 63;
  const codingPool = Number(fsData?.codingPool) || 9;
  const chapterCount = (typeof meta !== 'undefined' && meta?.chapters?.length) || 21;
  return `<div class="fs-intro">
    <b>${fsT('最终模拟', 'Final simulation')}</b> ·
    ${fsT(
      `完全独立的 ${judgmentPool} 组选择题（每组 4 条陈述，逐条选择正确/错误）+ ${codingPool} 道编程大题，覆盖全部 ${chapterCount} 章，难度对齐 Exercise 11/12。每套抽 ${judgmentCount} 道选择题 + ${codingCount} 道编程大题，共 ${judgmentCount + codingCount} 题 / ${totalPoints} 分；连续组卷使用无重复发牌：每次与上一套完全不重题，4 套内不重复。选择题每题 ${judgmentPoints} 分（4 条陈述各 ${perStatement} 分），编程大题每题 ${codingPoints} 分，提交后自动运行测试，并自动保存到「历史题目」。`,
      `A completely new pool of ${judgmentPool} multiple-choice groups (each with 4 true/false statements) + ${codingPool} coding questions covering all ${chapterCount} chapters, aligned with the Exercise 11/12 difficulty. Each paper draws ${judgmentCount} multiple-choice groups + ${codingCount} coding questions (${judgmentCount + codingCount} questions / ${totalPoints} pts). A shuffled deck avoids repeats across four consecutive papers. Each multiple-choice group is ${judgmentPoints} pts (${perStatement} pts per statement) and each coding question is ${codingPoints} pts; coding tests run on submit, and every submitted paper is saved under History.`
    )}
  </div>`;
}

function fsSummary() {
  if (!fsAttempt?.results) return '';
  const r = fsAttempt.results;
  const percent = fsRound(r.total);
  return `<section class="fs-score-panel" aria-live="polite">
    <h2>${fsT('本次最终模拟得分', 'Final simulation score')}</h2>
    <div class="fs-score-big"><b>${fsFmt(percent)}</b><span>/ 100</span><em>${fsFmt(r.percent)}%</em></div>
    <div class="fs-score-breakdown">
      <span>${fsT('选择题', 'Multiple choice')} <b>${fsFmt(r.judgmentPoints)} / ${fsFmt(fsJudgmentMax())}</b></span>
      <span>${fsT('编程大题', 'Coding')} <b>${fsFmt(r.codePoints)} / ${fsFmt(fsCodeMax())}</b></span>
    </div>
    <div class="fs-result-actions">
      <button type="button" class="fs-primary" id="fsRetake">${fsT('再抽一套', 'New attempt')}</button>
      <button type="button" class="fs-secondary" id="fsCloseResult">${fsT('返回练习', 'Back to practice')}</button>
    </div>
  </section>`;
}

function fsSidebar() {
  return `<aside class="fs-side" aria-label="${fsT('答题卡', 'Question navigator')}">
    <div class="fs-side-title"><b>${fsT('答题卡', 'Questions')}</b><span id="fsSideCount">0 / ${fsQuestionCount()}</span></div>
    <div class="fs-nav-grid" id="fsNav"></div>
    <div class="fs-nav-legend">
      <span><i class="ans"></i>${fsT('已填写', 'Answered')}</span>
      <span><i class="ok"></i>${fsT('正确', 'Correct')}</span>
      <span><i class="bad"></i>${fsT('错误', 'Incorrect')}</span>
    </div>
  </aside>`;
}

function fsSubmitArea() {
  if (fsAttempt?.submitted) {
    return `<div class="fs-submit-area">
      <span class="fs-submit-note">${fsT('本次模拟已完成。可以再抽一套，或返回练习。', 'This attempt is complete. Start a new attempt or return to practice.')}</span>
      <div class="fs-result-actions"><button type="button" class="fs-primary" id="fsRetakeBottom">${fsT('再抽一套', 'New attempt')}</button><button type="button" class="fs-secondary" id="fsCloseBottom">${fsT('返回练习', 'Back to practice')}</button></div>
    </div>`;
  }
  return `<div class="fs-submit-area">
    <span class="fs-submit-note" id="fsSubmitNote">${fsT(`选择题每题 ${fsJudgmentPoints()} 分（4 条陈述各 ${fsRound(fsJudgmentPoints() / 4)} 分），编程大题每题 ${fsCodingPoints()} 分。交卷后会运行编程测试并自动评分。`, `Each multiple-choice group is ${fsJudgmentPoints()} pts (${fsRound(fsJudgmentPoints() / 4)} pts per statement); each coding question is ${fsCodingPoints()} pts. Coding tests run automatically when you submit.`)}</span>
    <button type="button" class="fs-primary" id="fsSubmit">${fsT('交卷并评分', 'Submit and grade')}</button>
  </div>`;
}

function fsShell() {
  return `<div class="fs-shell">
    ${fsHeader()}
    <div class="fs-layout">
      <main class="fs-main">
        ${fsIntro()}
        <div id="fsSummary">${fsSummary()}</div>
        <div class="fs-progress-line"><strong>${fsT('答题进度', 'Progress')}</strong><span id="fsProgress2">${fsAnsweredCount()} / ${fsQuestionCount()}</span></div>
        <div class="fs-progress-track"><span id="fsBar"></span></div>
        <div id="fsQuestions"></div>
        <div id="fsSubmitArea">${fsSubmitArea()}</div>
      </main>
      ${fsSidebar()}
    </div>
  </div>`;
}

function fsTypeLabel(kind) {
  if (kind === 'mcq') return fsT('选择题 · Multiple choice', 'Multiple choice');
  if (kind === 'judgment') return fsT('选择题 · Multiple choice', 'Multiple choice');
  return fsT('编程大题 · Coding', 'Coding');
}

function fsQuestionHeader(number, points) {
  return `<header class="fs-card-head"><strong>Question ${number}</strong><span class="fs-pts">${points} pts</span></header>`;
}

function fsResultClass(result) {
  if (!result) return '';
  if (result.kind === 'correct') return ' fs-card-correct';
  if (result.kind === 'wrong') return ' fs-card-wrong';
  return ' fs-card-partial';
}

function fsFeedbackMarkup(text, good) {
  if (!text) return '';
  return `<div class="fs-question-feedback ${good ? 'fs-feedback-good' : 'fs-feedback-bad'}"><div class="markdown">${text}</div></div>`;
}

function fsMcqCard(q, index) {
  const number = index + 1;
  const chosen = fsAttempt.answers.mcq[index];
  const result = fsAttempt.results?.mcq?.[index];
  const correct = fsAttempt.submitted && chosen === q.answer;
  const optionHtml = q.options.map((option, n) => {
    let cls = 'fs-option';
    if (chosen === n) cls += ' fs-option-selected';
    if (fsAttempt.submitted && n === q.answer) cls += ' fs-option-correct';
    if (fsAttempt.submitted && chosen === n && n !== q.answer) cls += ' fs-option-wrong';
    return `<label class="${cls}">
      <input type="radio" name="fs-mcq-${index}" value="${n}" data-fs-mcq="${index}" ${chosen === n ? 'checked' : ''} ${fsAttempt.submitted ? 'disabled' : ''}>
      <span class="fs-opt-text">${typeof optionMarkdown === 'function' ? optionMarkdown(fsBi(option), q.id) : fsMd(fsBi(option))}</span>
    </label>`;
  }).join('');
  const feedback = fsAttempt.submitted
    ? `<div class="fs-points-line"><span>${correct ? fsT('回答正确', 'Correct') : fsT('回答错误', 'Incorrect')}</span><strong>${correct ? 5 : 0} / 5 pts</strong></div>
       ${fsFeedbackMarkup(`<div class="fs-feedback-head">${fsT('正确答案', 'Correct answer')}: ${String.fromCharCode(65 + q.answer)}</div>${fsMd(fsBi(q.explanation))}`, correct)}`
    : '';
  return `<section class="fs-card${fsResultClass(result)}" id="fs-q-${number}" data-fs-card="mcq-${index}">
    ${fsQuestionHeader(number, 5)}
    <div class="fs-card-body">
      <div class="fs-type">${fsTypeLabel('mcq')} · ${fsEsc(fsChapterLabelPair(q.chapter))}</div>
      <div class="fs-prompt markdown">${fsMd(fsBi(q.prompt))}</div>
      <div class="fs-options" role="radiogroup">${optionHtml}</div>
      ${feedback}
    </div>
  </section>`;
}

function fsStatementAnswer(groupIndex, statementIndex) {
  return fsAttempt.answers.jstmt[groupIndex]?.[statementIndex] ?? '';
}

function fsJudgmentCard(group, index) {
  const number = 1 + index;
  const maxPoints = fsJudgmentPoints();
  const perStatement = fsRound(maxPoints / (group.statements.length || 4));
  const answers = fsAttempt.answers.jstmt[index] || {};
  const result = fsAttempt.results?.judgments?.[index];
  const statements = group.statements.map((statement, si) => {
    const selected = answers[si] ?? '';
    const correct = selected === String(statement.correct);
    const show = fsAttempt.submitted;
    const selectedText = selected === 'true' ? fsT('正确', 'Correct') : selected === 'false' ? fsT('错误', 'Incorrect') : '';
    const correctText = statement.correct ? fsT('正确', 'Correct') : fsT('错误', 'Incorrect');
    const resultLine = show
      ? `<div class="fs-stmt-result">
          <span class="${correct ? 'fs-pass' : 'fs-fail'}">${correct ? '✓' : '✗'}</span>
          ${fsT('你的选择', 'Your answer')}: ${fsEsc(selectedText || fsT('未作答', 'Not answered'))} ·
          ${fsT('正确答案', 'Correct')}: <b>${correctText}</b>
          ${statement.explanation ? `<br>${fsMd(fsBi(statement.explanation))}` : ''}
        </div>`
      : '';
    return `<li class="fs-stmt">
      <div class="fs-stmt-main"><span class="fs-stmt-num"></span><div class="fs-stmt-text">${fsMd(fsBi(statement.text))}</div></div>
      <select class="fs-select" data-fs-jstmt="${index}" data-fs-stmt="${si}" aria-label="${fsT('第', 'Question')} ${number} ${si + 1}" ${show ? 'disabled' : ''}>
        <option value="" ${selected === '' ? 'selected' : ''}>${fsT('[请选择]', '[Select]')}</option>
        <option value="true" ${selected === 'true' ? 'selected' : ''}>${fsT('正确', 'Correct')}</option>
        <option value="false" ${selected === 'false' ? 'selected' : ''}>${fsT('错误', 'Incorrect')}</option>
      </select>
      ${resultLine}
    </li>`;
  }).join('');
  const feedback = fsAttempt.submitted
    ? `<div class="fs-points-line"><span>${fsT('本题得分', 'Points for this question')}</span><strong>${fsFmt(result?.points || 0)} / ${fsFmt(maxPoints)} pts</strong></div>
       <div class="fs-question-feedback"><div class="markdown">${fsT(`每条陈述 ${fsFmt(perStatement)} 分，4 条全部答对得 ${fsFmt(maxPoints)} 分。`, `Each statement is worth ${fsFmt(perStatement)} pts; all 4 correct give ${fsFmt(maxPoints)} pts.`)}</div></div>`
    : '';
  return `<section class="fs-card${fsResultClass(result)}" id="fs-q-${number}" data-fs-card="judgment-${index}">
    ${fsQuestionHeader(number, maxPoints)}
    <div class="fs-card-body">
      <div class="fs-type">${fsTypeLabel('judgment')} · ${fsEsc(fsChapterLabelPair(group.chapter))}</div>
      <div class="fs-prompt markdown">${fsMd(fsBi(group.prompt))}</div>
      <ol class="fs-stmt-list">${statements}</ol>
      ${feedback}
    </div>
  </section>`;
}

function fsCodeResultMarkup(codeIndex) {
  const result = fsAttempt.codeResults?.[codeIndex];
  if (!result) return '';
  const rows = result.parts.map((part) => `<div class="fs-part-result"><span class="fs-part-label">${fsEsc(part.label)}</span><span class="${part.ok ? 'fs-pass' : 'fs-fail'}">${part.ok ? '✓' : '✗'} ${part.ok ? `${part.points} pts` : '0 pts'}</span><div>${part.error ? fsEsc(part.error.split('\n').filter(Boolean).slice(-3).join(' ')).slice(0, 500) : ''}</div></div>`).join('');
  return `<div class="fs-question-feedback ${result.parts.every((p) => p.ok) ? 'fs-feedback-good' : 'fs-feedback-bad'}"><div class="fs-feedback-head">${fsT('自动测试结果', 'Auto-check results')}</div>${rows}</div>`;
}

function fsCodeCard(question, index) {
  const number = fsJudgmentCount() + index + 1;
  const result = fsAttempt.results?.code?.[index];
  const value = fsAttempt.answers.code[index] ?? question.starter ?? '';
  const parts = (question.parts || []).map((p) => fsEsc(fsBi(p.label))).join(' · ');
  return `<section class="fs-card${fsResultClass(result)}" id="fs-q-${number}" data-fs-card="code-${index}">
    ${fsQuestionHeader(number, fsCodingPoints())}
    <div class="fs-card-body">
      <div class="fs-type">${fsTypeLabel('code')} · ${fsEsc(fsBi(question.title))}</div>
      <div class="fs-prompt markdown">${fsMd(fsBi(question.prompt))}</div>
      <div class="fs-code-shell">
        <div class="fs-code-toolbar"><b>${fsT('代码作答', 'Code answer')}</b><span>${parts} · Python</span></div>
        <textarea class="fs-code-input" data-fs-code="${index}" spellcheck="false" aria-label="Question ${number} Python code" ${fsAttempt.submitted ? 'disabled' : ''}>${fsEsc(value)}</textarea>
        <div class="fs-code-actions">
          <button type="button" class="fs-code-btn" data-fs-run="${index}" ${fsAttempt.submitted ? 'disabled' : ''}>${fsT('运行测试', 'Run tests')}</button>
          <span class="fs-code-status" id="fs-code-status-${index}">${fsT('提交后会再次自动运行', 'Tests run again on submit')}</span>
        </div>
        <pre class="fs-code-output" id="fs-code-output-${index}" hidden></pre>
      </div>
      ${fsAttempt.submitted ? fsCodeResultMarkup(index) : ''}
      ${fsAttempt.submitted ? `<details class="fs-reference"><summary>${fsT('查看参考解', 'Show reference solution')}</summary><pre>${fsEsc(question.solution || '')}</pre></details>` : ''}
    </div>
  </section>`;
}

function fsRenderQuestions() {
  if (!fsAttempt) return;
  const html = [
    ...fsAttempt.mcqs.map((q, i) => fsMcqCard(q, i)),
    ...fsAttempt.judgments.map((g, i) => fsJudgmentCard(g, i)),
    ...fsAttempt.coding.map((c, i) => fsCodeCard(c, i)),
  ].join('');
  const container = fs$('fsQuestions');
  if (!container) return;
  container.innerHTML = html;
  fsRenderNav();
  fsUpdateProgress();
  fsSetCurrentQuestion(fsCurrentQuestion);
}

function fsNavClass(number, cardKind, index) {
  let cls = 'fs-nav-btn';
  if (number === fsCurrentQuestion) cls += ' fs-current';
  if (!fsAttempt) return cls;
  if (fsAttempt.submitted) {
    let state = '';
    if (cardKind === 'judgment') {
      const r = fsAttempt.results?.judgments?.[index];
      state = r ? r.kind : 'wrong';
    } else {
      const r = fsAttempt.results?.code?.[index];
      state = r ? r.kind : 'wrong';
    }
    if (state === 'correct') cls += ' fs-correct';
    else if (state === 'partial') cls += ' fs-partial';
    else cls += ' fs-wrong';
  } else if (fsIsQuestionAnswered(number - 1)) {
    cls += ' fs-answered';
  }
  return cls;
}

function fsIsQuestionAnswered(flatIndex) {
  if (!fsAttempt) return false;
  const jCount = fsJudgmentCount();
  if (flatIndex < jCount) {
    const a = fsAttempt.answers.jstmt[flatIndex] || {};
    return fsAttempt.judgments[flatIndex].statements.every((_, si) => a[si] === 'true' || a[si] === 'false');
  }
  return fsAttempt.codeTouched?.[flatIndex - jCount] === true;
}

function fsSetCurrentQuestion(number, options = {}) {
  if (!fsAttempt) return;
  const total = fsQuestionCount();
  const value = Math.max(1, Math.min(total, Number(number) || 1));
  fsCurrentQuestion = value;
  document.querySelectorAll('.fs-nav-btn').forEach((button) => {
    const active = Number(button.dataset.fsJump) === value;
    button.classList.toggle('fs-current', active);
    if (active) button.setAttribute('aria-current', 'step');
    else button.removeAttribute('aria-current');
  });
  if (options.scroll) fs$('fs-q-' + value)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function fsUpdateCurrentFromScroll() {
  if (!fsAttempt || fs$('finalSimOverlay')?.hidden) return;
  const cards = [...document.querySelectorAll('#fsQuestions .fs-card')];
  if (!cards.length) return;
  const header = document.querySelector('.fs-topbar');
  const line = (header ? header.getBoundingClientRect().bottom : 72) + 30;
  let active = 1;
  for (const card of cards) {
    const number = Number(card.id.replace('fs-q-', ''));
    if (card.getBoundingClientRect().top <= line) active = number;
    else break;
  }
  fsSetCurrentQuestion(active);
}

function fsScheduleCurrentFromScroll() {
  if (fsScrollFrame) return;
  fsScrollFrame = requestAnimationFrame(() => {
    fsScrollFrame = null;
    fsUpdateCurrentFromScroll();
  });
}

function fsRenderNav() {
  const nav = fs$('fsNav');
  if (!nav || !fsAttempt) return;
  const total = fsQuestionCount();
  const jCount = fsJudgmentCount();
  const entries = [];
  for (let n = 1; n <= total; n++) {
    const flat = n - 1;
    const kind = flat < jCount ? 'judgment' : 'code';
    const idx = flat < jCount ? flat : flat - jCount;
    entries.push(`<button type="button" class="${fsNavClass(n, kind, idx)}" data-fs-jump="${n}" aria-label="Question ${n}">${n}</button>`);
  }
  nav.innerHTML = entries.join('');
  fsSetCurrentQuestion(fsCurrentQuestion);
}

function fsUpdateProgress() {
  if (!fsAttempt) return;
  const answered = fsAnsweredCount();
  const total = fsQuestionCount();
  const pct = total ? (answered / total) * 100 : 0;
  if (fs$('fsProgress')) fs$('fsProgress').textContent = `${fsT('已答', 'Answered')} ${answered} / ${total}`;
  if (fs$('fsProgress2')) fs$('fsProgress2').textContent = `${answered} / ${total}`;
  if (fs$('fsSideCount')) fs$('fsSideCount').textContent = `${answered} / ${total}`;
  if (fs$('fsBar')) fs$('fsBar').style.width = pct + '%';
}

function fsStartTimer() {
  fsStopTimer();
  if (!fsAttempt) return;
  const started = fsAttempt.startedAt || Date.now();
  const tick = () => {
    if (!fs$) return;
    const elapsed = Math.max(0, Date.now() - started);
    if (fs$('fsTimer')) fs$('fsTimer').textContent = fsElapsedText(elapsed);
  };
  tick();
  fsTimer = setInterval(tick, 1000);
}
function fsStopTimer() {
  if (fsTimer) clearInterval(fsTimer);
  fsTimer = null;
}

function fsRenderAll() {
  const overlay = fs$('finalSimOverlay');
  if (!overlay) return;
  overlay.innerHTML = fsShell();
  fsRenderQuestions();
  if (fsAttempt?.submitted) {
    const submitArea = fs$('fsSubmitArea');
    if (submitArea) submitArea.innerHTML = fsSubmitArea();
    fs$('fsSummary').innerHTML = fsSummary();
  }
}

async function fsOpen() {
  if (fsLoading) return;
  const overlay = fs$('finalSimOverlay');
  if (!overlay) return;
  if (overlay.hidden) fsLangOverride = (typeof language !== 'undefined' ? language : 'en');
  fsLastFocus = document.activeElement;
  if (!fsData) {
    fsLoading = true;
    overlay.hidden = false;
    document.body.classList.add('final-sim-open');
    overlay.innerHTML = `<div class="fs-loading"><b>${fsT('正在准备最终模拟…', 'Preparing final simulation…')}</b>${fsT('正在载入 Canvas 风格题库。', 'Loading the Canvas-style question set.')}</div>`;
    try {
      await fsLoadData();
    } catch (err) {
      overlay.hidden = true;
      document.body.classList.remove('final-sim-open');
      fsLoading = false;
      if (typeof toast === 'function') toast(err?.message || String(err));
      return;
    }
    fsLoading = false;
    try {
      fsBuildPaper();
    } catch (err) {
      overlay.hidden = true;
      document.body.classList.remove('final-sim-open');
      if (typeof toast === 'function') toast(err?.message || String(err));
      return;
    }
  } else if (!fsAttempt) {
    try {
      fsBuildPaper();
    } catch (err) {
      if (typeof toast === 'function') toast(err?.message || String(err));
      return;
    }
  }
  overlay.hidden = false;
  document.body.classList.add('final-sim-open');
  fsRenderAll();
  if (!fsAttempt.submitted) fsStartTimer();
  else if (fs$('fsTimer')) fs$('fsTimer').textContent = fsElapsedText((fsAttempt.submittedAt || Date.now()) - fsAttempt.startedAt);
  if (!fsAttempt.submitted) fs$('fsClose')?.focus?.();
}

function fsClose(force = false) {
  const historyLayer = fs$('fsHistoryLayer');
  if (historyLayer && !historyLayer.hidden) fsCloseHistory();
  const abcLayer = fs$('abcExamLayer');
  if (abcLayer && !abcLayer.hidden && typeof abcClose === 'function') abcClose(true);
  if (!fsAttempt || fsAttempt.submitted || force) {
    fs$('finalSimOverlay').hidden = true;
    document.body.classList.remove('final-sim-open');
    fsStopTimer();
    if (fsLastFocus?.focus) fsLastFocus.focus();
    return;
  }
  if (fsHasAnyInput() && !confirm(fsT('退出后本次作答将不会保存，确定退出吗？', 'Your answers for this attempt will be discarded. Leave anyway?'))) return;
  fs$('finalSimOverlay').hidden = true;
  document.body.classList.remove('final-sim-open');
  fsStopTimer();
  if (fsLastFocus?.focus) fsLastFocus.focus();
}

function fsHasAnyInput() {
  if (!fsAttempt) return false;
  if (Object.values(fsAttempt.answers.jstmt || {}).some((answers) =>
    answers && Object.values(answers).some((value) => value === 'true' || value === 'false'))) return true;
  if (Object.values(fsAttempt.codeTouched || {}).some(Boolean)) return true;
  return false;
}

function fsRebuildPaper() {
  if (fsRunning || fsLoading) return;
  if (fsAttempt && !fsAttempt.submitted && fsHasAnyInput() &&
      !confirm(fsT('重新组卷会清空当前作答，确定重新组卷吗？', 'Rebuilding the paper discards your current answers. Rebuild anyway?'))) return;
  try {
    fsBuildPaper();
    fsRenderAll();
    fsStartTimer();
    const overlay = fs$('finalSimOverlay');
    if (overlay) overlay.scrollTop = 0;
    if (typeof toast === 'function') toast(fsT('已重新组卷，题目已重新抽取。', 'New paper generated.'));
  } catch (err) {
    if (typeof toast === 'function') toast(err?.message || String(err));
  }
}

function fsRetake() {
  fsRebuildPaper();
}

/* ------------------------------------------------------------------ *
 * Final simulation history (localStorage, per-paper / per-question)
 * ------------------------------------------------------------------ */
function fsPad2(n) { return String(n).padStart(2, '0'); }

function fsFormatDateTime(ts) {
  const d = new Date(Number(ts));
  if (Number.isNaN(d.getTime())) return '—';
  return `${d.getFullYear()}-${fsPad2(d.getMonth() + 1)}-${fsPad2(d.getDate())} ${fsPad2(d.getHours())}:${fsPad2(d.getMinutes())}:${fsPad2(d.getSeconds())}`;
}

function fsTimeOnly(ts) {
  const d = new Date(Number(ts));
  if (Number.isNaN(d.getTime())) return '—';
  return `${fsPad2(d.getHours())}:${fsPad2(d.getMinutes())}:${fsPad2(d.getSeconds())}`;
}

function fsFormatDuration(ms) {
  const sec = Math.max(0, Math.round((Number(ms) || 0) / 1000));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  return h > 0 ? `${h}:${fsPad2(m)}:${fsPad2(s)}` : `${fsPad2(m)}:${fsPad2(s)}`;
}

function fsReadHistory() {
  if (Array.isArray(fsHistoryCache)) return fsHistoryCache;
  try {
    const raw = JSON.parse(localStorage.getItem(FS_HISTORY_KEY) || '[]');
    fsHistoryCache = Array.isArray(raw) ? raw.filter((item) => item && typeof item === 'object' && item.id) : [];
  } catch {
    fsHistoryCache = [];
  }
  return fsHistoryCache;
}

function fsWriteHistory(records) {
  const list = records.slice(0, FS_HISTORY_LIMIT);
  for (let n = list.length; n >= 1; n--) {
    try {
      localStorage.setItem(FS_HISTORY_KEY, JSON.stringify(list.slice(0, n)));
      fsHistoryCache = list.slice(0, n);
      return true;
    } catch {}
  }
  fsHistoryCache = [];
  return false;
}

function fsBuildAttemptRecord(attempt) {
  const submittedAt = attempt.submittedAt || Date.now();
  const judgments = attempt.judgments.map((group, i) => ({
    id: group.id,
    chapter: group.chapter,
    topicLabel: group.topicLabel,
    prompt: group.prompt,
    statements: group.statements.map((statement) => ({
      id: statement.id,
      text: statement.text,
      correct: statement.correct,
      explanation: statement.explanation,
    })),
    selected: group.statements.map((_, si) => attempt.answers.jstmt?.[i]?.[si] ?? ''),
    maxPoints: fsJudgmentPoints(),
    result: attempt.results?.judgments?.[i]
      ? {
          kind: attempt.results.judgments[i].kind,
          correct: attempt.results.judgments[i].correct,
          total: attempt.results.judgments[i].total,
          points: attempt.results.judgments[i].points,
        }
      : { kind: 'wrong', correct: 0, total: group.statements.length, points: 0 },
    answerAt: attempt.answerTimes?.[i] ?? null,
  }));
  const coding = attempt.coding.map((question, i) => {
    const result = attempt.results?.code?.[i] || {};
    const parts = (result.parts || []).map((part) => ({
      id: part.id,
      label: part.label,
      points: Number(part.points) || 0,
      ok: !!part.ok,
      error: String(part.error || '').slice(0, 2000),
      stdout: String(part.stdout || '').slice(0, 1200),
    }));
    return {
      id: question.id,
      title: question.title,
      chapter: question.chapter,
      prompt: question.prompt,
      solution: question.solution || '',
      userCode: attempt.answers.code?.[i] ?? '',
      parts,
      result: {
        kind: result.kind || 'wrong',
        points: Number(result.points) || 0,
        full: Number(result.full) || fsCodingPoints(),
      },
      answerAt: attempt.answerTimes?.[attempt.judgments.length + i] ?? null,
    };
  });
  return {
    id: 'FS-' + submittedAt + '-' + Math.random().toString(36).slice(2, 8),
    version: 2,
    startedAt: attempt.startedAt,
    submittedAt,
    durationMs: Math.max(0, submittedAt - attempt.startedAt),
    total: attempt.results?.total ?? 0,
    judgmentPoints: attempt.results?.judgmentPoints ?? 0,
    codePoints: attempt.results?.codePoints ?? 0,
    judgmentMax: attempt.results?.judgmentMax ?? fsJudgmentMax(),
    codeMax: attempt.results?.codeMax ?? fsCodeMax(),
    judgments,
    coding,
  };
}

function fsSaveAttemptHistory(attempt) {
  if (!attempt?.results) return null;
  const record = fsBuildAttemptRecord(attempt);
  const records = fsReadHistory().filter((item) => item.id !== record.id);
  records.unshift(record);
  const saved = fsWriteHistory(records);
  if (!saved && typeof toast === 'function') {
    toast(fsT('历史保存失败：浏览器存储空间不足，请清空历史后重试。', 'Could not save history: browser storage is full.'));
  }
  return record.id;
}

function fsHistoryStatusLabel(kind) {
  if (kind === 'correct') return fsT('正确', 'Correct');
  if (kind === 'partial') return fsT('部分正确', 'Partially correct');
  return fsT('错误', 'Incorrect');
}

function fsHistoryStatusClass(kind) {
  return kind === 'correct' ? 'fs-hist-state-ok' : kind === 'partial' ? 'fs-hist-state-partial' : 'fs-hist-state-bad';
}

function fsAbcPaperName(letter) {
  return fsZh() ? `考前三卷 · ${letter} 卷` : `Pre-exam Paper ${letter}`;
}

function fsHistoryMaxPoints(record) {
  const judgmentMax = Number(record.judgmentMax) || ((record.judgments?.length || 0) * 4);
  const codeMaxFromCoding = (record.coding || []).reduce((sum, question) => sum + (Number(question.result?.full) || 20), 0);
  const codeMax = Number(record.codeMax) || codeMaxFromCoding || ((record.coding?.length || 0) * 20);
  return { judgmentMax, codeMax };
}

function fsHistoryOpenMarkup() {
  const records = fsReadHistory();
  const buttons = records.length
    ? `<button type="button" class="fs-hist-tool" data-fs-hist-clear>${fsT('清空历史', 'Clear history')}</button>`
    : '';
  const body = records.length
    ? `<div class="fs-hist-list">${records.map((record, idx) => {
        const total = Number(record.total) || 0;
        const judgmentPoints = Number(record.judgmentPoints) || 0;
        const codePoints = Number(record.codePoints) || 0;
        const count = (record.judgments?.length || 0) + (record.coding?.length || 0);
        const { judgmentMax, codeMax } = fsHistoryMaxPoints(record);
        const isAbc = record.kind === 'abc';
        const questionCount = Number(record.questionCount) || count;
        const cardCount = Number(record.cardCount) || count;
        return `<button type="button" class="fs-hist-item${isAbc ? ' fs-hist-item-abc' : ''}" data-fs-hist-open="${fsEsc(record.id)}"${isAbc ? ` data-fs-hist-abc="1"` : ''}>
          <span class="fs-hist-index${isAbc ? ' fs-hist-index-abc' : ''}">${isAbc ? fsEsc(record.paperId || 'A') : fsPad2(idx + 1)}</span>
          <span class="fs-hist-item-main">
            ${isAbc ? `<span class="fs-hist-abc-tags"><span class="fs-hist-abc-badge">${fsEsc(fsAbcPaperName(record.paperId || ''))}</span><span class="fs-hist-abc-en">PRE-EXAM PAPER ${fsEsc(record.paperId || '')}</span></span>` : ''}
            <strong class="fs-hist-date">${fsFormatDateTime(record.submittedAt)}</strong>
            <span class="fs-hist-meta">${fsT('交卷时间', 'Submitted')} · ${fsT('用时', 'Duration')} ${fsFormatDuration(record.durationMs)} · ${questionCount} ${fsT('题', 'questions')}${isAbc && cardCount !== questionCount ? ` · ${cardCount} ${fsT('张作答卡', 'cards')}` : ''}</span>
            <span class="fs-hist-meta">${fsT('选择题', 'Multiple choice')} ${fsFmt(judgmentPoints)} / ${fsFmt(judgmentMax)} · ${fsT('编程大题', 'Coding')} ${fsFmt(codePoints)} / ${fsFmt(codeMax)}</span>
          </span>
          <span class="fs-hist-score"><b>${fsFmt(total)}</b><em>/100</em></span>
          <span class="fs-hist-arrow" aria-hidden="true">→</span>
        </button>`;
      }).join('')}</div>`
    : `<div class="fs-hist-empty">
        <div class="fs-hist-empty-icon" aria-hidden="true">◷</div>
        <h3>${fsT('还没有历史题目', 'No history yet')}</h3>
        <p>${fsT('最终模拟或考前三卷交卷后，会在这里保存这一套的时间、得分和每道题的作答记录。', 'After you submit a final simulation or a pre-exam paper, its time, score and every question record will appear here.')}</p>
      </div>`;
  return `<div class="fs-history-modal" role="dialog" aria-modal="true" aria-labelledby="fsHistTitle">
    <header class="fs-hist-head">
      <div>
        <span class="fs-hist-kicker">FINAL SIMULATION HISTORY</span>
        <h2 id="fsHistTitle">${fsT('历史题目', 'History')}</h2>
        <p>${fsT('保存在当前浏览器；最多保留最近 30 套。', 'Saved in this browser; the latest 30 papers are kept.')}${records.some((record) => record.kind === 'abc') ? ` <span class="fs-hist-abc-legend">● ${fsT('金色高亮为考前三卷', 'Gold highlight = pre-exam papers')}</span>` : ''}</p>
      </div>
      <div class="fs-hist-head-actions">
        ${buttons}
        <button type="button" class="fs-hist-close" data-fs-hist-close aria-label="${fsT('关闭历史题目', 'Close history')}">✕</button>
      </div>
    </header>
    <div class="fs-hist-body">
      ${body}
      ${records.length ? `<p class="fs-hist-footnote">${fsT('点击任意一套，查看这套卷子的每道题作答记录。', 'Open any paper to view every question and your answer for that paper.')}</p>` : ''}
    </div>
  </div>`;
}

function fsHistoryStatementMarkup(statement, selected, si) {
  const selectedValue = selected ?? '';
  const correct = selectedValue === 'true' || selectedValue === 'false'
    ? selectedValue === String(statement.correct)
    : false;
  const userText = selectedValue === 'true' ? fsT('正确', 'Correct')
    : selectedValue === 'false' ? fsT('错误', 'Incorrect')
    : fsT('未作答', 'Not answered');
  const correctText = statement.correct ? fsT('正确', 'Correct') : fsT('错误', 'Incorrect');
  return `<li class="fs-hist-stmt ${correct ? 'fs-hist-stmt-ok' : 'fs-hist-stmt-bad'}">
    <div class="fs-hist-stmt-main">
      <span class="fs-hist-stmt-num">${si + 1}.</span>
      <div class="fs-hist-stmt-text markdown">${fsMd(fsBi(statement.text))}</div>
    </div>
    <div class="fs-hist-stmt-answer">
      <span class="${correct ? 'fs-hist-chip-ok' : 'fs-hist-chip-bad'}">${fsT('你的答案', 'Your answer')}: ${fsEsc(userText)}</span>
      <span>${fsT('正确答案', 'Correct')}: ${fsEsc(correctText)}</span>
      <span class="fs-hist-mark ${correct ? 'fs-pass' : 'fs-fail'}">${correct ? '✓' : '✗'}</span>
    </div>
    <div class="fs-hist-explanation markdown">${fsMd(fsBi(statement.explanation))}</div>
  </li>`;
}

function fsHistoryJudgmentMarkup(question, index, judgmentCount) {
  const result = question.result || { kind: 'wrong', points: 0, correct: 0, total: question.statements?.length || 0 };
  const kind = result.kind || 'wrong';
  const maxPoints = Number(question.maxPoints) || 4;
  const answerAt = question.answerAt ? `${fsT('作答', 'Answered')} ${fsTimeOnly(question.answerAt)}` : fsT('未作答', 'Not answered');
  return `<details class="fs-hist-q" ${fsHistoryAllOpen ? 'open' : ''}>
    <summary class="fs-hist-q-summary">
      <span class="fs-hist-q-number">${fsEsc(question.label || ('Question ' + (index + 1)))}</span>
      <span class="fs-hist-q-type">${fsT('选择题', 'Multiple choice')}</span>
      <span class="fs-hist-q-points">${fsFmt(result.points || 0)} / ${fsFmt(maxPoints)} pts</span>
      <span class="fs-hist-q-state ${fsHistoryStatusClass(kind)}">${fsHistoryStatusLabel(kind)}${result.correct !== undefined ? ` · ${result.correct}/${result.total || 4}` : ''}</span>
      <span class="fs-hist-q-time">${answerAt}</span>
    </summary>
    <div class="fs-hist-q-body">
      <div class="fs-type">${fsT('选择题 · Multiple choice', 'Multiple choice')}${question.context ? ` · ${fsEsc(fsBi(question.context))}` : question.chapter ? ` · ${fsEsc(fsChapterLabelPair(question.chapter))}` : ''} · ${fsEsc(question.id)}</div>
      <div class="fs-prompt markdown">${fsMd(fsBi(question.prompt))}</div>
      <ol class="fs-hist-stmts">${(question.statements || []).map((statement, si) => fsHistoryStatementMarkup(statement, question.selected?.[si], si)).join('')}</ol>
    </div>
  </details>`;
}

function fsHistoryCodingMarkup(question, index, judgmentCount) {
  const result = question.result || { kind: 'wrong', points: 0, full: fsCodingPoints() };
  const kind = result.kind || 'wrong';
  const answerAt = question.answerAt ? `${fsT('作答', 'Answered')} ${fsTimeOnly(question.answerAt)}` : fsT('未作答', 'Not answered');
  const parts = question.parts || [];
  const partsMarkup = parts.length ? `<div class="fs-hist-parts">${parts.map((part) => `<div class="fs-hist-part">
    <span class="fs-hist-part-label">${fsEsc(fsBi(part.label))}</span>
    <span class="${part.ok ? 'fs-pass' : 'fs-fail'}">${part.ok ? '✓' : '✗'} ${fsFmt(part.points)} pts</span>
    ${part.error ? `<pre class="fs-hist-part-error">${fsEsc(part.error)}</pre>` : ''}
  </div>`).join('')}</div>` : '';
  return `<details class="fs-hist-q" ${fsHistoryAllOpen ? 'open' : ''}>
    <summary class="fs-hist-q-summary">
      <span class="fs-hist-q-number">${fsEsc(question.label || ('Question ' + (judgmentCount + index + 1)))}</span>
      <span class="fs-hist-q-type">${fsT('编程大题', 'Coding')}</span>
      <span class="fs-hist-q-points">${fsFmt(result.points || 0)} / ${fsFmt(result.full || fsCodingPoints())} pts</span>
      <span class="fs-hist-q-state ${fsHistoryStatusClass(kind)}">${fsHistoryStatusLabel(kind)}</span>
      <span class="fs-hist-q-time">${answerAt}</span>
    </summary>
    <div class="fs-hist-q-body">
      <div class="fs-type">${fsT('编程大题 · Coding', 'Coding')} · ${fsEsc(fsBi(question.title))} · ${fsEsc(question.id)}</div>
      <div class="fs-prompt markdown">${fsMd(fsBi(question.prompt))}</div>
      <div class="fs-hist-code-label">${fsT('你的代码', 'Your code')}</div>
      <pre class="fs-hist-user-code">${fsEsc(question.userCode || '')}</pre>
      ${partsMarkup}
      ${question.solution ? `<details class="fs-reference"><summary>${fsT('查看参考解', 'Show reference solution')}</summary><pre>${fsEsc(question.solution)}</pre></details>` : ''}
    </div>
  </details>`;
}

function fsHistoryDetailMarkup(record) {
  const judgments = record.judgments || [];
  const coding = record.coding || [];
  const totalQuestions = judgments.length + coding.length;
  const count = fsReadHistory().length;
  const { judgmentMax, codeMax } = fsHistoryMaxPoints(record);
  const isAbc = record.kind === 'abc';
  const paperId = record.paperId || '';
  const questionCount = Number(record.questionCount) || totalQuestions;
  const cardCount = Number(record.cardCount) || totalQuestions;
  return `<div class="fs-history-modal${isAbc ? ' fs-history-modal-abc' : ''}" role="dialog" aria-modal="true" aria-labelledby="fsHistDetailTitle">
    <header class="fs-hist-head">
      <div>
        <span class="fs-hist-kicker">FINAL SIMULATION HISTORY</span>
        <h2 id="fsHistDetailTitle">${fsT('本套做题记录', 'Paper record')}</h2>
        <p>${fsT('每一道题的作答、得分与解析。', 'Answers, points and explanations for every question.')}</p>
      </div>
      <div class="fs-hist-head-actions">
        <button type="button" class="fs-hist-clear" data-fs-hist-back>← ${fsT('返回历史列表', 'Back to history')}</button>
        <button type="button" class="fs-hist-close" data-fs-hist-close aria-label="${fsT('关闭历史题目', 'Close history')}">✕</button>
      </div>
    </header>
    <div class="fs-hist-body">
      ${isAbc ? `<div class="fs-hist-abc-banner">
        <span class="fs-hist-abc-badge">${fsEsc(fsAbcPaperName(paperId))}</span>
        <span class="fs-hist-abc-en">PRE-EXAM PAPER ${fsEsc(paperId)}</span>
        <span class="fs-hist-abc-banner-text">Practice Paper ${fsEsc(paperId)} · ${fsT('考前三卷专属记录', 'Pre-exam paper record')}</span>
      </div>` : ''}
      <section class="fs-hist-summary${isAbc ? ' fs-hist-summary-abc' : ''}">
        <div class="fs-hist-summary-top">
          <div>
            <span class="fs-hist-summary-label">${fsT('本套得分', 'Paper score')}</span>
            <strong class="fs-hist-summary-score">${fsFmt(record.total)}<em>/100</em></strong>
          </div>
          <div class="fs-hist-summary-grid">
            <div><span>${fsT('交卷时间', 'Submitted')}</span><strong>${fsFormatDateTime(record.submittedAt)}</strong></div>
            <div><span>${fsT('用时', 'Duration')}</span><strong>${fsFormatDuration(record.durationMs)}</strong></div>
            <div><span>${fsT('选择题', 'Multiple choice')}</span><strong>${fsFmt(record.judgmentPoints)} / ${fsFmt(judgmentMax)}</strong></div>
            <div><span>${fsT('编程大题', 'Coding')}</span><strong>${fsFmt(record.codePoints)} / ${fsFmt(codeMax)}</strong></div>
            <div><span>${fsT('题目数', 'Questions')}</span><strong>${questionCount}${isAbc && cardCount !== questionCount ? ` <small class="fs-hist-card-count">(${cardCount} ${fsT('作答卡', 'cards')})</small>` : ''}</strong></div>
            <div><span>${fsT('历史记录', 'History')}</span><strong>${count} ${fsT('套', 'papers')}</strong></div>
          </div>
        </div>
        <div class="fs-hist-summary-actions">
          <button type="button" class="fs-hist-tool" data-fs-hist-back>← ${fsT('返回历史列表', 'Back to history')}</button>
          <button type="button" class="fs-hist-tool" data-fs-hist-toggle-all>${fsHistoryAllOpen ? fsT('收起全部', 'Collapse all') : fsT('展开全部', 'Expand all')}</button>
        </div>
      </section>
      <div class="fs-hist-q-list">
        ${judgments.map((question, i) => fsHistoryJudgmentMarkup(question, i, judgments.length)).join('')}
        ${coding.map((question, i) => fsHistoryCodingMarkup(question, i, judgments.length)).join('')}
      </div>
    </div>
  </div>`;
}

function fsRenderHistory() {
  const layer = fs$('fsHistoryLayer');
  if (!layer) return;
  fsHistoryCache = null;
  const records = fsReadHistory();
  if (fsHistoryView === 'detail') {
    const record = records.find((item) => item.id === fsHistorySelectedId);
    if (!record) {
      fsHistoryView = 'list';
      fsHistorySelectedId = null;
      layer.innerHTML = fsHistoryOpenMarkup();
    } else {
      layer.innerHTML = fsHistoryDetailMarkup(record);
    }
  } else {
    layer.innerHTML = fsHistoryOpenMarkup();
  }
}

function fsOpenHistory() {
  const layer = fs$('fsHistoryLayer');
  if (!layer) return;
  fsHistoryCache = null;
  fsHistoryView = 'list';
  fsHistorySelectedId = null;
  fsHistoryAllOpen = false;
  layer.hidden = false;
  fsRenderHistory();
  fs$('fsHistoryLayer')?.querySelector('[data-fs-hist-close]')?.focus?.();
}

function fsCloseHistory() {
  const layer = fs$('fsHistoryLayer');
  if (!layer) return;
  layer.hidden = true;
  const abcLayer = fs$('abcExamLayer');
  if (abcLayer && !abcLayer.hidden) {
    fs$('abcHistoryBtn')?.focus?.();
    return;
  }
  const finalOverlay = fs$('finalSimOverlay');
  if (finalOverlay && !finalOverlay.hidden) fs$('fsHistoryBtn')?.focus?.();
}

function fsHandleHistoryClick(event) {
  const layer = fs$('fsHistoryLayer');
  if (!layer) return;
  if (event.target === layer) {
    fsCloseHistory();
    return;
  }
  const target = event.target.closest('button, [data-fs-hist-open]');
  if (!target) return;
  if (target.hasAttribute('data-fs-hist-close')) {
    fsCloseHistory();
    return;
  }
  if (target.hasAttribute('data-fs-hist-back')) {
    fsHistoryView = 'list';
    fsHistorySelectedId = null;
    fsHistoryAllOpen = false;
    layer.scrollTop = 0;
    fsRenderHistory();
    return;
  }
  if (target.hasAttribute('data-fs-hist-toggle-all')) {
    fsHistoryAllOpen = !fsHistoryAllOpen;
    const scroll = layer.querySelector('.fs-hist-body')?.scrollTop || 0;
    fsRenderHistory();
    const body = layer.querySelector('.fs-hist-body');
    if (body) body.scrollTop = scroll;
    return;
  }
  if (target.hasAttribute('data-fs-hist-clear')) {
    if (!confirm(fsT('确定清空全部最终模拟历史吗？此操作无法撤销。', 'Clear all final simulation history? This cannot be undone.'))) return;
    try { localStorage.removeItem(FS_HISTORY_KEY); } catch {}
    fsHistoryCache = [];
    fsRenderHistory();
    return;
  }
  if (target.dataset.fsHistOpen) {
    fsHistorySelectedId = target.dataset.fsHistOpen;
    fsHistoryView = 'detail';
    fsHistoryAllOpen = false;
    fsRenderHistory();
    const body = layer.querySelector('.fs-hist-body');
    if (body) body.scrollTop = 0;
  }
}

/* ------------------------------------------------------------------ *
 * Pyodide worker / coding checks
 * ------------------------------------------------------------------ */
function fsEnsureWorker() {
  if (!fsWorker) {
    fsWorker = new Worker('pyworker.js');
    fsWorker.onmessage = (event) => {
      const data = event.data;
      const pending = fsPending;
      if (!pending || data.id !== pending.id) return;
      if (data.status) {
        if (typeof pending.onStatus === 'function') pending.onStatus(data.status);
        return;
      }
      if (data.kind === 'result') {
        fsPending = null;
        clearTimeout(pending.timer);
        pending.resolve(data);
      }
    };
    fsWorker.onerror = (event) => {
      const pending = fsPending;
      fsPending = null;
      if (pending) {
        clearTimeout(pending.timer);
        pending.reject(new Error(event.message || 'Python worker error'));
      }
      try { fsWorker.terminate(); } catch {}
      fsWorker = null;
    };
  }
  return fsWorker;
}

function fsRunWorker(code, setup, tests, onStatus) {
  return new Promise((resolve, reject) => {
    if (fsPending) {
      reject(new Error('已有测试正在运行，请稍候。'));
      return;
    }
    const id = ++fsJobSeq;
    const pending = { id, resolve, reject, onStatus, timer: null };
    pending.timer = setTimeout(() => {
      if (fsPending !== pending) return;
      fsPending = null;
      try { fsWorker?.terminate(); } catch {}
      fsWorker = null;
      reject(new Error(fsT('测试运行超过 60 秒，已停止。请检查循环是否有结束条件。', 'Test run exceeded 60 seconds and was stopped. Check your loop conditions.')));
    }, 60000);
    fsPending = pending;
    fsEnsureWorker().postMessage({
      id,
      questionId: 'final',
      code,
      setup: setup || '',
      tests: tests || '',
      packages: [],
      check: true,
    });
  });
}

function fsCodeStatus(index, text, error = false) {
  const el = fs$('fs-code-status-' + index);
  if (el) {
    el.textContent = text;
    el.style.color = error ? '#B00020' : '';
  }
}

function fsPartResultMarkup(parts) {
  return parts.map((part) => `<div class="fs-part-result">
    <span class="fs-part-label">${fsEsc(part.label)}</span>
    <span class="${part.ok ? 'fs-pass' : 'fs-fail'}">${part.ok ? '✓' : '✗'} ${part.ok ? `${part.points} pts` : '0 pts'}</span>
    ${part.error ? `<span>${fsEsc(part.error.split('\n').filter(Boolean).slice(-2).join(' ')).slice(0, 500)}</span>` : ''}
  </div>`).join('');
}

async function fsRunOneCode(index, { silent = false } = {}) {
  const question = fsAttempt.coding[index];
  const code = fsAttempt.answers.code[index] ?? question.starter ?? '';
  const parts = question.parts || [];
  const results = [];
  const outputEl = fs$('fs-code-output-' + index);
  const runBtn = document.querySelector(`[data-fs-run="${index}"]`);
  if (runBtn) runBtn.disabled = true;
  if (outputEl) { outputEl.hidden = false; outputEl.classList.remove('fs-output-error'); outputEl.textContent = fsT('正在准备 Python 环境…', 'Preparing Python environment…'); }
  for (const part of parts) {
    if (outputEl) outputEl.textContent = `${fsT('正在运行', 'Running')}: ${fsBi(part.label)}…`;
    fsCodeStatus(index, `${fsT('正在运行', 'Running')}: ${fsBi(part.label)}…`);
    try {
      const res = await fsRunWorker(code, part.setup || '', part.tests || '', (status) => {
        fsCodeStatus(index, status);
      });
      results.push({
        id: part.id,
        label: fsBi(part.label),
        points: Number(part.points) || 0,
        ok: !!res.ok,
        stdout: res.stdout || '',
        error: res.error || '',
      });
    } catch (err) {
      results.push({ id: part.id, label: fsBi(part.label), points: Number(part.points) || 0, ok: false, stdout: '', error: err?.message || String(err) });
    }
  }
  if (outputEl) {
    outputEl.innerHTML = fsPartResultMarkup(results);
    if (results.some((r) => !r.ok)) outputEl.classList.add('fs-output-error');
  }
  fsCodeStatus(index, results.every((r) => r.ok) ? fsT('全部测试通过', 'All tests passed') : fsT('有测试未通过', 'Some tests failed'), results.some((r) => !r.ok));
  if (runBtn) runBtn.disabled = false;
  return results;
}

async function fsRunCode(index) {
  if (fsRunning || fsAttempt?.submitted) return;
  fsRunning = true;
  try {
    await fsRunOneCode(index);
  } finally {
    fsRunning = false;
  }
}

async function fsGradeCoding() {
  const all = [];
  for (let i = 0; i < fsAttempt.coding.length; i++) {
    const parts = await fsRunOneCode(i, { silent: true });
    all.push({ parts });
  }
  return all;
}

/* ------------------------------------------------------------------ *
 * Grading / results
 * ------------------------------------------------------------------ */
function fsComputeResults(codeResults) {
  const judgmentResults = fsAttempt.judgments.map((group, i) => {
    const answers = fsAttempt.answers.jstmt[i] || {};
    let correct = 0;
    group.statements.forEach((statement, si) => {
      if (answers[si] === String(statement.correct)) correct++;
    });
    return {
      kind: correct === group.statements.length ? 'correct' : correct === 0 ? 'wrong' : 'partial',
      correct,
      total: group.statements.length,
      maxPoints: fsJudgmentPoints(),
      points: fsRound((correct / (group.statements.length || 1)) * fsJudgmentPoints()),
    };
  });
  const code = fsAttempt.coding.map((question, i) => {
    const parts = codeResults?.[i]?.parts || [];
    const passed = parts.filter((p) => p.ok);
    const points = passed.reduce((sum, p) => sum + (Number(p.points) || 0), 0);
    const full = (question.parts || []).reduce((sum, p) => sum + (Number(p.points) || 0), 0);
    return { kind: points >= full ? 'correct' : points > 0 ? 'partial' : 'wrong', points, full, parts };
  });
  const judgmentPoints = judgmentResults.reduce((s, r) => s + r.points, 0);
  const codePoints = code.reduce((s, r) => s + r.points, 0);
  const total = fsRound(judgmentPoints + codePoints);
  return {
    judgments: judgmentResults,
    code,
    judgmentPoints,
    codePoints,
    judgmentMax: fsJudgmentMax(),
    codeMax: fsCodeMax(),
    total,
    percent: fsRound(total),
  };
}

async function fsSubmit() {
  if (!fsAttempt || fsAttempt.submitted || fsRunning) return;
  const total = fsQuestionCount();
  const left = total - fsAnsweredCount();
  if (left > 0 && !confirm(fsT(`还有 ${left} 题未填写，确定交卷吗？`, `${left} question(s) are not complete. Submit anyway?`))) return;
  fsRunning = true;
  fsAttempt.submittedAt = Date.now();
  fsStopTimer();
  const submit = fs$('fsSubmit');
  if (submit) { submit.disabled = true; submit.textContent = fsT('正在批改…', 'Grading…'); }
  const note = fs$('fsSubmitNote');
  if (note) note.textContent = fsT('正在运行编程题自动测试，请稍候…', 'Running auto-checks for the coding questions…');
  try {
    const codeResults = await fsGradeCoding();
    fsAttempt.codeResults = codeResults;
    fsAttempt.results = fsComputeResults(codeResults);
    fsAttempt.submitted = true;
    fsAttempt.historyId = fsSaveAttemptHistory(fsAttempt);
    fsRenderAll();
    const score = fsAttempt.results;
    if (typeof toast === 'function') toast(fsT(`最终模拟得分：${fsFmt(score.total)} / 100`, `Final simulation: ${fsFmt(score.total)} / 100`));
    fs$('fsSummary')?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
  } catch (err) {
    if (typeof toast === 'function') toast(fsT('自动批改失败：', 'Auto-grading failed: ') + (err?.message || String(err)));
    const submit2 = fs$('fsSubmit');
    if (submit2) { submit2.disabled = false; submit2.textContent = fsT('交卷并评分', 'Submit and grade'); }
  } finally {
    fsRunning = false;
  }
}

/* ------------------------------------------------------------------ *
 * Events
 * ------------------------------------------------------------------ */
function fsHandleChange(event) {
  const target = event.target;
  const card = target.closest('.fs-card');
  if (card && card.id.startsWith('fs-q-')) {
    fsSetCurrentQuestion(Number(card.id.replace('fs-q-', '')));
  }
  if (target.matches('[data-fs-mcq]')) {
    const index = Number(target.dataset.fsMcq);
    fsAttempt.answers.mcq[index] = Number(target.value);
    const card = target.closest('.fs-card');
    card?.querySelectorAll('.fs-option').forEach((label) => {
      const input = label.querySelector('input');
      label.classList.toggle('fs-option-selected', !!input?.checked);
    });
    fsUpdateProgress();
    fsRenderNav();
    return;
  }
  if (target.matches('[data-fs-jstmt]')) {
    const groupIndex = Number(target.dataset.fsJstmt);
    const statementIndex = Number(target.dataset.fsStmt);
    if (!fsAttempt.answers.jstmt[groupIndex]) fsAttempt.answers.jstmt[groupIndex] = {};
    fsAttempt.answers.jstmt[groupIndex][statementIndex] = target.value;
    fsAttempt.answerTimes[groupIndex] = Date.now();
    fsUpdateProgress();
    fsRenderNav();
  }
}

function fsHandleInput(event) {
  const target = event.target;
  const card = target.closest('.fs-card');
  if (card && card.id.startsWith('fs-q-')) {
    fsSetCurrentQuestion(Number(card.id.replace('fs-q-', '')));
  }
  if (target.matches('[data-fs-code]')) {
    const index = Number(target.dataset.fsCode);
    fsAttempt.answers.code[index] = target.value;
    fsAttempt.codeTouched[index] = true;
    fsAttempt.answerTimes[fsAttempt.judgments.length + index] = Date.now();
    fsUpdateProgress();
    fsRenderNav();
  }
}

function fsSetLanguage(lang) {
  if (lang !== 'en' && lang !== 'zh') return;
  fsLangOverride = lang;
  const overlay = fs$('finalSimOverlay');
  const scroll = overlay ? overlay.scrollTop : 0;
  fsRenderAll();
  if (overlay) overlay.scrollTop = scroll;
}

function fsHandleClick(event) {
  const card = event.target.closest('.fs-card');
  if (card && card.id.startsWith('fs-q-')) {
    fsSetCurrentQuestion(Number(card.id.replace('fs-q-', '')));
  }
  const target = event.target.closest('button, [data-fs-jump]');
  if (!target) return;
  if (target.dataset.fsLang) {
    fsSetLanguage(target.dataset.fsLang);
    return;
  }
  if (target.id === 'fsClose' || target.id === 'fsCloseResult' || target.id === 'fsCloseBottom') {
    fsClose();
    return;
  }
  if (target.id === 'fsRebuild') {
    fsRebuildPaper();
    return;
  }
  if (target.id === 'fsHistoryBtn') {
    if (fsRunning || fsLoading) {
      if (typeof toast === 'function') toast(fsT('正在批改，请稍候再查看历史。', 'Grading is running — please check history in a moment.'));
      return;
    }
    fsOpenHistory();
    return;
  }
  if (target.id === 'fsAbcBtn') {
    if (fsRunning || fsLoading) {
      if (typeof toast === 'function') toast(fsT('正在批改，请稍候再打开考前三卷。', 'Grading is running — please open the pre-exam papers in a moment.'));
      return;
    }
    if (typeof abcOpen === 'function') abcOpen();
    return;
  }
  if (target.id === 'fsSubmit') {
    fsSubmit();
    return;
  }
  if (target.id === 'fsRetake' || target.id === 'fsRetakeBottom') {
    fsRetake();
    return;
  }
  if (target.dataset.fsRun !== undefined) {
    fsRunCode(Number(target.dataset.fsRun));
    return;
  }
  if (target.dataset.fsJump !== undefined) {
    fsSetCurrentQuestion(Number(target.dataset.fsJump), { scroll: true });
  }
}

function fsInit() {
  const button = fs$('finalSimBtn');
  if (button) button.addEventListener('click', () => { if (typeof saveDraft === 'function') saveDraft(); fsOpen(); });
  const overlay = fs$('finalSimOverlay');
  if (overlay) {
    overlay.addEventListener('click', fsHandleClick);
    overlay.addEventListener('change', fsHandleChange);
    overlay.addEventListener('input', fsHandleInput);
    overlay.addEventListener('scroll', fsScheduleCurrentFromScroll, { passive: true });
    overlay.addEventListener('focusin', (event) => {
      const card = event.target.closest('.fs-card');
      if (card && card.id.startsWith('fs-q-')) fsSetCurrentQuestion(Number(card.id.replace('fs-q-', '')));
    });
  }
  const historyLayer = fs$('fsHistoryLayer');
  if (historyLayer) {
    historyLayer.addEventListener('click', fsHandleHistoryClick);
  }
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    const historyLayer2 = fs$('fsHistoryLayer');
    if (historyLayer2 && !historyLayer2.hidden) {
      fsCloseHistory();
      return;
    }
    const abcLayer2 = fs$('abcExamLayer');
    if (abcLayer2 && !abcLayer2.hidden) {
      if (typeof abcClose === 'function') abcClose();
      return;
    }
    const overlay2 = fs$('finalSimOverlay');
    if (overlay2 && !overlay2.hidden) fsClose();
  });
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', fsInit);
else fsInit();

// If a browser restores the page from back/forward cache while the simulation is open,
// discard the restored paper so a refresh/back always opens a freshly drawn one.
window.addEventListener('pageshow', (event) => {
  if (!event.persisted) return;
  const overlay = fs$('finalSimOverlay');
  if (!overlay || overlay.hidden || fsRunning) return;
  try {
    fsBuildPaper();
    fsRenderAll();
    fsStartTimer();
    overlay.scrollTop = 0;
  } catch {}
});
