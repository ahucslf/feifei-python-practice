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
  const judgments = fsDeckDraw('judgment', 15);
  const coding = fsDeckDraw('coding', 2);
  const mcqs = [];
  if (judgments.length < 15) throw new Error('最终模拟判断题池不足，请重新载入页面。');
  if (coding.length < 2) throw new Error('最终模拟编程题数据不完整。');
  fsCurrentQuestion = 1;
  fsAttempt = {
    mcqs,
    judgments,
    coding,
    answers: { mcq: {}, jstmt: {}, code: {} },
    codeTouched: {},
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
      <div><strong>${fsT('最终模拟', 'Final Simulation')}</strong><small>Canvas style · ${fsQuestionCount()} questions · 100 pts</small></div>
    </div>
    <div class="fs-top-meta">
      <span class="fs-pill">${fsT('全部章节', 'All chapters')}</span>
      <span class="fs-pill" id="fsTimer">${timer}</span>
      <span id="fsProgress">${fsT('已答', 'Answered')} 0 / ${fsQuestionCount()}</span>
      <button type="button" class="fs-rebuild" id="fsRebuild" title="${fsT('重新组卷 / Rebuild paper', 'Rebuild paper / 重新组卷')}">↻ ${fsT('重新组卷', 'Rebuild')}</button>
      <span class="fs-language" role="group" aria-label="${fsT('题目语言', 'Question language')}">
        <button type="button" class="fs-lang-btn ${!fsZh() ? 'active' : ''}" data-fs-lang="en" aria-pressed="${!fsZh()}">EN</button>
        <button type="button" class="fs-lang-btn ${fsZh() ? 'active' : ''}" data-fs-lang="zh" aria-pressed="${fsZh()}">中文</button>
      </span>
      <button type="button" class="fs-close" id="fsClose" aria-label="${fsT('关闭最终模拟', 'Close final simulation')}">✕</button>
    </div>
  </header>`;
}

function fsIntro() {
  return `<div class="fs-intro">
    <b>${fsT('最终模拟', 'Final simulation')}</b> ·
    ${fsT(
      '完全独立的 60 组判断 + 8 道编程新题，覆盖全部 20 章，难度对齐 Exercise 11/12。每套抽 15 组判断 + 2 道编程，共 17 题 / 100 分；连续组卷使用无重复发牌：每次与上一套完全不重题，4 套内不重复。判断题每组 4 分，编程题每题 20 分，提交后自动运行测试。',
      'A completely new pool of 60 true/false groups + 8 coding questions covering all 20 chapters, aligned with the Exercise 11/12 difficulty. Each paper draws 15 groups + 2 coding questions (17 questions / 100 pts). A shuffled deck avoids repeats across four consecutive papers. Each true/false group is 4 pts and each coding question is 20 pts; coding tests run on submit.'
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
      <span>${fsT('判断题', 'True / false')} <b>${fsFmt(r.judgmentPoints)} / 60</b></span>
      <span>${fsT('编程题', 'Coding')} <b>${fsFmt(r.codePoints)} / 40</b></span>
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
    <span class="fs-submit-note" id="fsSubmitNote">${fsT('判断题每组 4 分（每条陈述 1 分），编程题每题 20 分。交卷后会运行编程测试并自动评分。', '4 pts per true/false group (1 pt per statement), 20 pts per coding question. Coding tests run automatically when you submit.')}</span>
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
  if (kind === 'judgment') return fsT('判断题 · True / false', 'True / false');
  return fsT('编程题 · Coding', 'Coding');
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
    ? `<div class="fs-points-line"><span>${fsT('本组得分', 'Points for this group')}</span><strong>${fsFmt(result?.points || 0)} / 4 pts</strong></div>
       <div class="fs-question-feedback"><div class="markdown">${fsT('每答对一条陈述得 1 分。', 'Each correct statement is worth 1 pt.')}</div></div>`
    : '';
  return `<section class="fs-card${fsResultClass(result)}" id="fs-q-${number}" data-fs-card="judgment-${index}">
    ${fsQuestionHeader(number, 4)}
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
  const number = 16 + index;
  const result = fsAttempt.results?.code?.[index];
  const value = fsAttempt.answers.code[index] ?? question.starter ?? '';
  const parts = (question.parts || []).map((p) => fsEsc(fsBi(p.label))).join(' · ');
  return `<section class="fs-card${fsResultClass(result)}" id="fs-q-${number}" data-fs-card="code-${index}">
    ${fsQuestionHeader(number, 20)}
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
  if (flatIndex < 15) {
    const a = fsAttempt.answers.jstmt[flatIndex] || {};
    return fsAttempt.judgments[flatIndex].statements.every((_, si) => a[si] === 'true' || a[si] === 'false');
  }
  return fsAttempt.codeTouched?.[flatIndex - 15] === true;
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
  const entries = [];
  for (let n = 1; n <= total; n++) {
    const flat = n - 1;
    const kind = flat < 15 ? 'judgment' : 'code';
    const idx = flat < 15 ? flat : flat - 15;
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
      points: correct,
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
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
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
