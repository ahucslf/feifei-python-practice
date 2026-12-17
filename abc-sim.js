'use strict';
/* 考前三卷 (A/B/C pre-exam papers) — Canvas-style mode inside the final simulation.
   Loaded after final-sim.js; reuses the final-simulation styles, helpers and history store. */

let abcData = null;
let abcLoading = false;
let abcPaperId = null;
let abcPaper = null;
let abcAttempt = null;
let abcView = 'chooser';
let abcTimer = null;
let abcRunning = false;
let abcCurrent = 1;
let abcLastFocus = null;
let abcLangChanged = false;
let abcSavedFinalScroll = 0;
let abcScrollFrame = null;

const abc$ = (id) => document.getElementById(id);
const abcLayer = () => abc$('abcExamLayer');
function abcPaperHeading(letter = abcPaperId) {
  return fsZh() ? `考前三卷 · ${letter} 卷` : `Pre-exam Paper ${letter}`;
}
const ABC_CARD_COUNT = 13;
const ABC_NAV_LABELS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '10', '11a', '11b', '12'];

function abcCardKind(number) {
  return number <= 10 ? 'choice' : 'coding';
}

function abcCardIndex(number) {
  return number <= 10 ? number - 1 : number - 11;
}

function abcResultFor(number) {
  if (!abcAttempt?.results) return null;
  return number <= 10
    ? abcAttempt.results.choices?.[number - 1]
    : abcAttempt.results.coding?.[number - 11];
}

function abcIsAnswered(flatIndex) {
  if (!abcAttempt) return false;
  if (flatIndex < 10) {
    const answers = abcAttempt.answers.choice[flatIndex] || {};
    return abcPaper.choices[flatIndex].statements.every((_, si) => answers[si] === 'true' || answers[si] === 'false');
  }
  return abcAttempt.codeTouched?.[flatIndex - 10] === true;
}

function abcAnsweredCount() {
  if (!abcAttempt) return 0;
  let count = 0;
  for (let n = 1; n <= ABC_CARD_COUNT; n++) if (abcIsAnswered(n - 1)) count++;
  return count;
}

function abcHasAnyInput() {
  if (!abcAttempt) return false;
  if (Object.values(abcAttempt.answers.choice || {}).some((answers) => answers && Object.values(answers).some((value) => value === 'true' || value === 'false'))) return true;
  return Object.values(abcAttempt.codeTouched || {}).some(Boolean);
}

function abcCreateAttempt(paper) {
  const answers = { choice: {}, code: {} };
  paper.choices.forEach((question, i) => {
    answers.choice[i] = {};
    question.statements.forEach((_, si) => { answers.choice[i][si] = ''; });
  });
  paper.coding.forEach((question, i) => { answers.code[i] = question.starter || ''; });
  return {
    paperId: paper.id,
    startedAt: Date.now(),
    submitted: false,
    submittedAt: null,
    answers,
    codeTouched: { 0: false, 1: false, 2: false },
    answerTimes: {},
    codeResults: null,
    results: null,
  };
}

async function abcEnsureData() {
  if (abcData) return abcData;
  const res = await fetch('data/abc-papers.json', { cache: 'no-store' });
  if (!res.ok) throw new Error(fsT('考前三卷题库文件未找到。', 'Pre-exam paper data was not found.'));
  abcData = await res.json();
  return abcData;
}

/* ------------------------------------------------------------------ *
 * Open / close / chooser
 * ------------------------------------------------------------------ */
async function abcOpen() {
  if (abcLoading) return;
  const layer = abcLayer();
  if (!layer) return;
  abcLastFocus = document.activeElement;
  abcSavedFinalScroll = fs$('finalSimOverlay')?.scrollTop || 0;
  layer.hidden = false;
  document.body.classList.add('final-sim-open');
  if (!abcData) {
    abcLoading = true;
    layer.innerHTML = `<div class="abc-loading"><b>${fsT('正在准备考前三卷…', 'Preparing the pre-exam papers…')}</b><span>${fsT('正在载入 A / B / C 三套试卷。', 'Loading Practice Papers A, B and C.')}</span></div>`;
    try {
      await abcEnsureData();
    } catch (err) {
      layer.hidden = true;
      abcLoading = false;
      if (typeof toast === 'function') toast(err?.message || String(err));
      return;
    }
    abcLoading = false;
  }
  abcLangChanged = false;
  layer.hidden = false;
  if (abcAttempt && abcPaper && !abcAttempt.submitted) {
    abcView = 'paper';
    abcRenderPaper();
    abcStartTimer();
  } else {
    abcView = 'chooser';
    abcRenderChooser();
  }
  layer.scrollTop = 0;
}

function abcClose(force = false) {
  if (abcRunning && !force) return;
  abcStopTimer();
  const layer = abcLayer();
  if (!layer || layer.hidden) return;
  layer.hidden = true;
  if (abcLangChanged && fs$('finalSimOverlay') && !fs$('finalSimOverlay').hidden) {
    fsLangOverride = fsCurrentLang();
    if (typeof fsRenderAll === 'function') {
      fsRenderAll();
      const finalOverlay = fs$('finalSimOverlay');
      if (finalOverlay) finalOverlay.scrollTop = abcSavedFinalScroll;
    }
    abcLangChanged = false;
  }
  abcLastFocus?.focus?.();
}

function abcShowChooser(force = false) {
  if (abcRunning) return;
  if (!force && abcAttempt && !abcAttempt.submitted && abcHasAnyInput()) {
    if (!confirm(fsT('换一套卷会清空当前考前三卷的作答，确定吗？', 'Changing the paper discards your current answers for this pre-exam paper. Continue?'))) return;
  }
  abcStopTimer();
  abcAttempt = null;
  abcPaper = null;
  abcPaperId = null;
  abcView = 'chooser';
  abcRenderChooser();
  const layer = abcLayer();
  if (layer) layer.scrollTop = 0;
}

function abcStartPaper(letter) {
  if (abcRunning || !abcData?.papers?.[letter]) return;
  if (abcAttempt && !abcAttempt.submitted && abcHasAnyInput() && abcPaperId !== letter) {
    if (!confirm(fsT('换一套卷会清空当前考前三卷的作答，确定吗？', 'Changing the paper discards your current answers for this pre-exam paper. Continue?'))) return;
  }
  abcPaperId = letter;
  abcPaper = abcData.papers[letter];
  abcAttempt = abcCreateAttempt(abcPaper);
  abcView = 'paper';
  abcCurrent = 1;
  abcRenderPaper();
  abcStartTimer();
  const layer = abcLayer();
  if (layer) layer.scrollTop = 0;
}

function abcRetake() {
  if (abcRunning || !abcPaperId) return;
  abcStartPaper(abcPaperId);
}

/* ------------------------------------------------------------------ *
 * History record (same localStorage history list, highlighted in UI)
 * ------------------------------------------------------------------ */
function abcBuildRecord(attempt) {
  const paper = abcPaper;
  const letter = paper.id;
  const submittedAt = attempt.submittedAt || Date.now();
  const paperLabel = `考前三卷 · ${letter} 卷`;
  const context = { en: `Pre-exam Paper ${letter}`, zh: paperLabel };
  const judgments = paper.choices.map((question, i) => {
    const answers = attempt.answers.choice[i] || {};
    const result = attempt.results?.choices?.[i] || { kind: 'wrong', correct: 0, total: question.statements.length, points: 0 };
    return {
      id: question.id,
      label: question.label,
      chapter: paperLabel,
      context,
      prompt: question.prompt,
      statements: question.statements.map((statement) => ({
        id: statement.id,
        text: statement.text,
        correct: statement.correct,
        explanation: statement.explanation,
      })),
      selected: question.statements.map((_, si) => answers[si] ?? ''),
      maxPoints: question.points,
      result: { kind: result.kind, correct: result.correct, total: result.total, points: result.points },
      answerAt: attempt.answerTimes?.[i] ?? null,
    };
  });
  const coding = paper.coding.map((question, i) => {
    const result = attempt.results?.coding?.[i] || { kind: 'wrong', points: 0, full: question.points };
    const parts = (result.parts || []).map((part) => ({
      id: part.id,
      label: part.label,
      points: part.points,
      ok: !!part.ok,
      error: String(part.error || '').slice(0, 2000),
      stdout: String(part.stdout || '').slice(0, 1200),
    }));
    return {
      id: question.id,
      label: question.label,
      title: question.title,
      prompt: question.prompt,
      solution: question.solution || '',
      userCode: attempt.answers.code?.[i] ?? '',
      parts,
      result: {
        kind: result.kind || 'wrong',
        points: Number(result.points) || 0,
        full: Number(result.full) || question.points,
      },
      answerAt: attempt.answerTimes?.[10 + i] ?? null,
    };
  });
  return {
    id: 'ABC-' + letter + '-' + submittedAt + '-' + Math.random().toString(36).slice(2, 8),
    version: 3,
    kind: 'abc',
    paperId: letter,
    paperLabel,
    paperLabelEn: 'Pre-exam Paper ' + letter,
    paperTitle: paper.title,
    startedAt: attempt.startedAt,
    submittedAt,
    durationMs: Math.max(0, submittedAt - attempt.startedAt),
    total: attempt.results?.total ?? 0,
    judgmentPoints: attempt.results?.judgmentPoints ?? 0,
    codePoints: attempt.results?.codePoints ?? 0,
    judgmentMax: 50,
    codeMax: 50,
    questionCount: 12,
    cardCount: 13,
    judgments,
    coding,
  };
}

function abcSaveHistory(attempt) {
  if (!attempt?.results) return null;
  const record = abcBuildRecord(attempt);
  const records = fsReadHistory().filter((item) => item.id !== record.id);
  records.unshift(record);
  const saved = fsWriteHistory(records);
  if (!saved && typeof toast === 'function') {
    toast(fsT('历史保存失败：浏览器存储空间不足，请清空历史后重试。', 'Could not save history: browser storage is full.'));
  }
  return record.id;
}

/* ------------------------------------------------------------------ *
 * Rendering — chooser
 * ------------------------------------------------------------------ */
function abcChooserHeaderMarkup() {
  return `<header class="fs-topbar abc-topbar">
    <div class="fs-brand">
      <span class="fs-mark abc-mark" aria-hidden="true">◈</span>
      <div><strong>${fsT('考前三卷', 'Pre-exam Papers')}</strong><small>PRE-EXAM PAPERS A / B / C · 3 × 100 PTS</small></div>
    </div>
    <div class="fs-top-meta">
      <span class="fs-pill">${fsT('12 题 · 100 分 / 卷', '12 questions · 100 pts each')}</span>
      <button type="button" class="fs-rebuild fs-history-btn" id="abcHistoryBtn" title="${fsT('历史题目 / History', 'History / 历史题目')}">◷ ${fsT('历史题目', 'History')}</button>
      <span class="fs-language" role="group" aria-label="${fsT('界面语言', 'Interface language')}">
        <button type="button" class="fs-lang-btn ${!fsZh() ? 'active' : ''}" data-abc-lang="en" aria-pressed="${!fsZh()}">EN</button>
        <button type="button" class="fs-lang-btn ${fsZh() ? 'active' : ''}" data-abc-lang="zh" aria-pressed="${fsZh()}">中文</button>
      </span>
      <button type="button" class="fs-close" id="abcClose" aria-label="${fsT('关闭考前三卷', 'Close pre-exam papers')}">✕</button>
    </div>
  </header>`;
}

function abcRenderChooser() {
  const layer = abcLayer();
  if (!layer || !abcData) return;
  const cards = ['A', 'B', 'C'].map((letter) => {
    const paper = abcData.papers[letter];
    return `<article class="abc-paper-card abc-paper-${letter}">
      <div class="abc-paper-top">
        <span class="abc-paper-letter" aria-hidden="true">${letter}</span>
        <div>
          <span class="abc-paper-kicker">${fsT('练习卷', 'PRACTICE PAPER')} ${letter}</span>
          <h2>${fsEsc(fsBi(paper.title))}</h2>
          <span class="abc-paper-cn">${fsEsc(abcPaperHeading(letter))}</span>
        </div>
      </div>
      <p class="abc-paper-focus">${fsEsc(fsBi(paper.focus))}</p>
      <div class="abc-paper-points">
        <span>10 × 5 ${fsT('选择题', 'multiple choice')}</span>
        <span>Q11a 10 · Q11b 15 · Q12 25</span>
        <span>${paper.questionCount} ${fsT('题', 'questions')} · ${paper.cardCount} ${fsT('张作答卡', 'cards')} · 100 ${fsT('分', 'pts')}</span>
      </div>
      <button type="button" class="fs-primary abc-start-btn" data-abc-open="${letter}">${fsT('开始', 'Start')} ${letter} ${fsT('卷', 'paper')} →</button>
    </article>`;
  }).join('');
  layer.innerHTML = `<div class="fs-shell abc-shell abc-chooser-shell">
    ${abcChooserHeaderMarkup()}
    <main class="abc-chooser">
      <div class="abc-chooser-head">
        <span class="abc-kicker">PRE-EXAM PAPERS · 考前三卷</span>
        <h1>${fsT('考前三卷', 'Pre-exam Papers A/B/C')}</h1>
        <p>${fsT('三套独立练习卷，题目来自《Python_期末模拟ABC_制卷母稿》。保持 Canvas 风格：白色卡片、下拉选择与代码编辑器；默认英文，可用 EN / 中文切换题面、选项和解析，交卷后自动评分并保存到历史题目。', 'Three independent practice papers built from the A/B/C master manuscript. The Canvas style continues: white cards, dropdown choices and code editors. English is the default; EN / 中文 switches questions, statements and explanations. Submissions are graded and saved to History.')}</p>
      </div>
      <div class="abc-chooser-facts">
        <span><b>12</b> ${fsT('题 / 卷', 'questions / paper')}</span>
        <span><b>100</b> ${fsT('分 / 卷', 'pts / paper')}</span>
        <span><b>3</b> ${fsT('套：A、B、C', 'papers: A, B, C')}</span>
        <span><b>48</b> ${fsT('条判断陈述 / 卷', 'true/false statements / paper')}</span>
      </div>
      <div class="abc-paper-grid">${cards}</div>
      <p class="abc-chooser-note">${fsT('默认英文；右上角 EN / 中文可即时切换题面、选项与解析（中文由制卷老师翻译，解析来自教师答案区）。所有题目均为新编练习，不是官方真题。', 'English is the default; the EN / 中文 switch changes questions, statements and explanations instantly (Chinese translated for this site; explanations come from the teacher key). All questions are new practice, not official exam papers.')}</p>
    </main>
  </div>`;
}

/* ------------------------------------------------------------------ *
 * Rendering — paper
 * ------------------------------------------------------------------ */
function abcHeaderMarkup() {
  const paper = abcPaper;
  const timer = abcAttempt?.submitted
    ? fsElapsedText((abcAttempt.submittedAt || abcAttempt.startedAt) - abcAttempt.startedAt)
    : '00:00';
  return `<header class="fs-topbar abc-topbar">
    <div class="fs-brand">
      <span class="fs-mark abc-mark" aria-hidden="true">${paper.id}</span>
      <div><strong>${abcPaperHeading()}</strong><small>${fsEsc(fsBi(paper.title))} · ${paper.questionCount} ${fsT('题', 'questions')} · ${paper.cardCount} ${fsT('张作答卡', 'cards')} · 100 ${fsT('分', 'pts')}</small></div>
    </div>
    <div class="fs-top-meta">
      <span class="fs-pill">${fsT('考前三卷', 'Pre-exam')} · ${paper.id}</span>
      <span class="fs-pill" id="abcTimer">${timer}</span>
      <span id="abcProgress">${fsT('已答', 'Answered')} 0 / ${ABC_CARD_COUNT}</span>
      <button type="button" class="fs-rebuild" id="abcToChooser" title="${fsT('返回 A/B/C 选卷', 'Back to A/B/C papers')}">← ${fsT('换卷', 'Papers')}</button>
      <button type="button" class="fs-rebuild" id="abcHistoryBtn" title="${fsT('历史题目 / History', 'History / 历史题目')}">◷ ${fsT('历史题目', 'History')}</button>
      <span class="fs-language" role="group" aria-label="${fsT('界面语言', 'Interface language')}">
        <button type="button" class="fs-lang-btn ${!fsZh() ? 'active' : ''}" data-abc-lang="en" aria-pressed="${!fsZh()}">EN</button>
        <button type="button" class="fs-lang-btn ${fsZh() ? 'active' : ''}" data-abc-lang="zh" aria-pressed="${fsZh()}">中文</button>
      </span>
      <button type="button" class="fs-close" id="abcClose" aria-label="${fsT('关闭考前三卷', 'Close pre-exam papers')}">✕</button>
    </div>
  </header>`;
}

function abcIntroMarkup() {
  const paper = abcPaper;
  return `<div class="fs-intro abc-intro">
    <b>${abcPaperHeading()}</b> · ${fsEsc(fsBi(paper.title))} · ${paper.questionCount} ${fsT('题', 'questions')} / ${paper.cardCount} ${fsT('张作答卡', 'cards')} / 100 ${fsT('分', 'pts')}
    <div class="abc-intro-focus">${fsEsc(fsBi(paper.focus))}</div>
    <div class="abc-intro-note">${fsT('Q01–Q10 每题 5 分（按答对陈述比例计分）；Q11a 10 分、Q11b 15 分、Q12 25 分。默认英文，可用 EN / 中文即时切换题面、选项与解析；提交时运行公开测试 + 教师补测。', 'Q01–Q10 are 5 pts each (proportional to correct statements); Q11a 10 pts, Q11b 15 pts, Q12 25 pts. English is the default; EN / 中文 switches questions, statements and explanations instantly. Submit runs public + teacher tests.')}</div>
    <details class="abc-paper-instructions"><summary>${fsT('母稿说明', 'Paper instructions')}</summary><div class="markdown">${fsMd(fsBi(abcPaper.instructions || ''))}</div></details>
  </div>`;
}

function abcProgressMarkup() {
  return `<div class="fs-progress-line"><strong>${fsT('答题进度', 'Progress')}</strong><span id="abcProgress2">${abcAnsweredCount()} / ${ABC_CARD_COUNT}</span></div>
    <div class="fs-progress-track"><span id="abcBar"></span></div>`;
}

function abcScorePanelMarkup() {
  if (!abcAttempt?.submitted || !abcAttempt.results) return '';
  const r = abcAttempt.results;
  return `<section class="fs-score-panel abc-score-panel" aria-live="polite">
    <h2>${abcPaperHeading()} · ${fsT('成绩', 'score')}</h2>
    <div class="fs-score-big"><b>${fsFmt(r.total)}</b><span>/ 100</span><em>${fsFmt(r.percent)}%</em></div>
    <div class="fs-score-breakdown">
      <span>${fsT('选择题', 'Multiple choice')} <b>${fsFmt(r.judgmentPoints)} / ${fsFmt(r.judgmentMax)}</b></span>
      <span>${fsT('编程大题', 'Coding')} <b>${fsFmt(r.codePoints)} / ${fsFmt(r.codeMax)}</b></span>
    </div>
    <div class="fs-result-actions">
      <button type="button" class="fs-primary" id="abcRetake">${fsT('再考一次', 'Retake')} ${abcPaper.id}</button>
      <button type="button" class="fs-secondary" id="abcChooseOther">${fsT('换一套卷', 'Choose another paper')}</button>
      <button type="button" class="fs-secondary" id="abcHistoryResult">◷ ${fsT('历史题目', 'History')}</button>
      <button type="button" class="fs-secondary" id="abcCloseResult">${fsT('返回最终模拟', 'Back to final simulation')}</button>
    </div>
  </section>`;
}

function abcSubmitAreaMarkup() {
  if (abcAttempt?.submitted) {
    return `<div class="fs-submit-area abc-submit-area">
      <span class="fs-submit-note">${fsT('已交卷并保存到「历史题目」；考前三卷记录以金色高亮显示。', 'Submitted and saved under History; pre-exam papers are highlighted in gold.')}</span>
      <div class="fs-result-actions">
        <button type="button" class="fs-primary" id="abcRetakeBottom">${fsT('再考一次', 'Retake')} ${abcPaper.id}</button>
        <button type="button" class="fs-secondary" id="abcChooseOtherBottom">${fsT('换一套卷', 'Choose another paper')}</button>
        <button type="button" class="fs-secondary" id="abcCloseBottom">${fsT('返回最终模拟', 'Back to final simulation')}</button>
      </div>
    </div>`;
  }
  return `<div class="fs-submit-area abc-submit-area">
    <span class="fs-submit-note" id="abcSubmitNote">${fsT('选择题每题 5 分（按答对陈述比例计分）；Q11a 10 分、Q11b 15 分、Q12 25 分。提交时运行公开测试 + 教师补测并自动评分；交卷记录会在历史中以金色高亮显示。', 'Multiple-choice groups are 5 pts each (proportional to correct statements); Q11a 10 pts, Q11b 15 pts, Q12 25 pts. Submit runs public + teacher tests and saves a gold-highlighted History record.')}</span>
    <button type="button" class="fs-primary" id="abcSubmit">${fsT('交卷并评分', 'Submit and grade')}</button>
  </div>`;
}

function abcStatementResultMarkup(statement, selected, show) {
  const selectedValue = selected ?? '';
  const correct = selectedValue === 'true' || selectedValue === 'false'
    ? selectedValue === String(statement.correct)
    : false;
  const selectedText = selectedValue === 'true' ? fsT('正确', 'Correct')
    : selectedValue === 'false' ? fsT('错误', 'Incorrect')
    : fsT('未作答', 'Not answered');
  const correctText = statement.correct ? fsT('正确', 'Correct') : fsT('错误', 'Incorrect');
  return `<div class="fs-stmt-result">
    <span class="${correct ? 'fs-pass' : 'fs-fail'}">${correct ? '✓' : '✗'}</span>
    ${fsT('你的选择', 'Your answer')}: ${fsEsc(selectedText)} ·
    ${fsT('正确答案', 'Correct')}: <b>${correctText}</b>
    ${show && statement.explanation ? `<br><span class="abc-explanation">${fsMd(fsBi(statement.explanation))}</span>` : ''}
  </div>`;
}

function abcChoiceCardMarkup(question, index) {
  const number = index + 1;
  const answers = abcAttempt.answers.choice[index] || {};
  const result = abcAttempt.results?.choices?.[index];
  const show = !!abcAttempt.submitted;
  const statements = question.statements.map((statement, si) => {
    const selected = answers[si] ?? '';
    const correct = selected === 'true' || selected === 'false' ? selected === String(statement.correct) : false;
    return `<li class="fs-stmt">
      <div class="fs-stmt-main"><span class="fs-stmt-num"></span><div class="fs-stmt-text">${fsMd(fsBi(statement.text))}</div></div>
      <select class="fs-select abc-select" data-abc-choice="${index}" data-abc-stmt="${si}" aria-label="${fsEsc(question.label)} ${fsT('第', 'statement')} ${si + 1}" ${show ? 'disabled' : ''}>
        <option value="" ${selected === '' ? 'selected' : ''}>${fsT('[请选择]', '[Select]')}</option>
        <option value="true" ${selected === 'true' ? 'selected' : ''}>${fsT('正确', 'Correct')}</option>
        <option value="false" ${selected === 'false' ? 'selected' : ''}>${fsT('错误', 'Incorrect')}</option>
      </select>
      ${show ? abcStatementResultMarkup(statement, selected, true) : ''}
    </li>`;
  }).join('');
  const feedback = show
    ? `<div class="fs-points-line"><span>${fsT('本题得分', 'Points for this question')}</span><strong>${fsFmt(result?.points || 0)} / ${fsFmt(question.points)} pts</strong></div>
       <div class="fs-question-feedback"><div class="markdown">${fsT(`按答对陈述比例计分：答对 ${result?.correct ?? 0} / ${result?.total ?? question.statements.length} 条。`, `Proportional to correct statements: ${result?.correct ?? 0} / ${result?.total ?? question.statements.length} correct.`)}</div></div>`
    : '';
  return `<section class="fs-card${fsResultClass(result)}" id="abc-q-${number}" data-abc-card-number="${number}">
    <header class="fs-card-head"><strong>${fsEsc(question.label)}</strong><span class="fs-pts">${fsFmt(question.points)} pts</span></header>
    <div class="fs-card-body">
      <div class="fs-type">${fsT('选择题 · Multiple choice', 'Multiple choice')} · ${fsEsc(abcPaperHeading())}${fsBi(question.title) ? ` · ${fsEsc(fsBi(question.title))}` : ''} · ${fsEsc(question.id)}</div>
      ${fsBi(question.prompt) ? `<div class="fs-prompt markdown">${fsMd(fsBi(question.prompt))}</div>` : ''}
      <ol class="fs-stmt-list">${statements}</ol>
      ${feedback}
    </div>
  </section>`;
}

function abcCodeResultMarkup(codeIndex) {
  const result = abcAttempt.codeResults?.[codeIndex];
  if (!result) return '';
  const rows = (result.parts || []).map((part) => `<div class="fs-part-result">
    <span class="fs-part-label">${fsEsc(fsBi(part.label))}</span>
    <span class="${part.ok ? 'fs-pass' : 'fs-fail'}">${part.ok ? '✓' : '✗'} ${part.ok ? `${part.points} pts` : `0 / ${part.points} pts`}</span>
    <div>${part.error ? fsEsc(String(part.error).split('\n').filter(Boolean).slice(-3).join(' ')).slice(0, 500) : ''}</div>
  </div>`).join('');
  return `<div class="fs-question-feedback ${(result.parts || []).every((part) => part.ok) ? 'fs-feedback-good' : 'fs-feedback-bad'}"><div class="fs-feedback-head">${fsT('自动测试结果（公开测试 + 教师补测）', 'Auto-check results (public + teacher tests)')}</div>${rows}</div>`;
}

function abcCodingCardMarkup(question, index) {
  const number = 11 + index;
  const result = abcAttempt.results?.coding?.[index];
  const value = abcAttempt.answers.code[index] ?? question.starter ?? '';
  return `<section class="fs-card${fsResultClass(result)}" id="abc-q-${number}" data-abc-card-number="${number}">
    <header class="fs-card-head"><strong>${fsEsc(question.label)}</strong><span class="fs-pts">${fsFmt(question.points)} pts</span></header>
    <div class="fs-card-body">
      <div class="fs-type">${fsT('编程大题 · Coding', 'Coding')} · ${fsEsc(abcPaperHeading())} · ${fsEsc(fsBi(question.title))}</div>
      <div class="fs-prompt markdown">${fsMd(fsBi(question.prompt))}</div>
      <div class="fs-code-shell">
        <div class="fs-code-toolbar"><b>${fsT('代码作答', 'Code answer')}</b><span>main — ${fsFmt(question.points)} pts · Python</span></div>
        <textarea class="fs-code-input abc-code-input" data-abc-code="${index}" spellcheck="false" aria-label="${fsEsc(question.label)} Python code" ${abcAttempt.submitted ? 'disabled' : ''}>${fsEsc(value)}</textarea>
        <div class="fs-code-actions">
          <button type="button" class="fs-code-btn" data-abc-run="${index}" ${abcAttempt.submitted ? 'disabled' : ''}>${fsT('运行公开测试', 'Run public tests')}</button>
          <span class="fs-code-status" id="abc-code-status-${index}">${abcAttempt.submitted ? fsT('已运行公开测试 + 教师补测', 'Public + teacher tests ran on submit') : fsT('提交时会运行公开测试 + 教师补测', 'Public + teacher tests run on submit')}</span>
        </div>
        <pre class="fs-code-output" id="abc-code-output-${index}" hidden></pre>
      </div>
      ${abcAttempt.submitted ? abcCodeResultMarkup(index) : ''}
      ${abcAttempt.submitted ? `<details class="fs-reference"><summary>${fsT('查看参考解', 'Show reference solution')}</summary><pre>${fsEsc(question.solution || '')}</pre></details>` : ''}
    </div>
  </section>`;
}

function abcCardsMarkup() {
  return [
    ...abcPaper.choices.map((q, i) => abcChoiceCardMarkup(q, i)),
    ...abcPaper.coding.map((q, i) => abcCodingCardMarkup(q, i)),
  ].join('');
}

function abcNavClass(number) {
  let cls = 'fs-nav-btn';
  if (number === abcCurrent) cls += ' fs-current';
  if (abcAttempt?.submitted) {
    const state = abcResultFor(number)?.kind || 'wrong';
    if (state === 'correct') cls += ' fs-correct';
    else if (state === 'partial') cls += ' fs-partial';
    else cls += ' fs-wrong';
  } else if (abcIsAnswered(number - 1)) {
    cls += ' fs-answered';
  }
  return cls;
}

function abcSidebarMarkup() {
  const buttons = [];
  for (let n = 1; n <= ABC_CARD_COUNT; n++) {
    buttons.push(`<button type="button" class="${abcNavClass(n)}" data-abc-jump="${n}" aria-label="Question ${ABC_NAV_LABELS[n - 1]}">${ABC_NAV_LABELS[n - 1]}</button>`);
  }
  return `<aside class="fs-side abc-side" aria-label="${fsT('答题卡', 'Question navigator')}">
    <div class="fs-side-title"><b>${fsT('答题卡', 'Questions')}</b><span id="abcSideCount">0 / ${ABC_CARD_COUNT}</span></div>
    <div class="fs-nav-grid abc-nav-grid" id="abcNav">${buttons.join('')}</div>
    <div class="fs-nav-legend">
      <span><i class="ans"></i>${fsT('已填写', 'Answered')}</span>
      <span><i class="ok"></i>${fsT('正确', 'Correct')}</span>
      <span><i class="bad"></i>${fsT('错误', 'Incorrect')}</span>
    </div>
    <p class="abc-side-note">${fsT('Q11 分为 11a / 11b 两张作答卡。', 'Q11 has two answer cards: 11a and 11b.')}</p>
  </aside>`;
}

function abcRenderPaper() {
  const layer = abcLayer();
  if (!layer || !abcPaper || !abcAttempt) return;
  const scroll = layer.scrollTop;
  layer.innerHTML = `<div class="fs-shell abc-shell">
    ${abcHeaderMarkup()}
    <div class="fs-layout">
      <main class="fs-main">
        ${abcIntroMarkup()}
        ${abcScorePanelMarkup()}
        ${abcProgressMarkup()}
        <div id="abcQuestions">${abcCardsMarkup()}</div>
        <div id="abcSubmitArea">${abcSubmitAreaMarkup()}</div>
      </main>
      ${abcSidebarMarkup()}
    </div>
  </div>`;
  layer.scrollTop = scroll;
  abcUpdateProgress();
}

/* ------------------------------------------------------------------ *
 * Progress / navigation
 * ------------------------------------------------------------------ */
function abcUpdateProgress() {
  if (!abcAttempt) return;
  const answered = abcAnsweredCount();
  const total = ABC_CARD_COUNT;
  const pct = total ? (answered / total) * 100 : 0;
  if (abc$('abcProgress')) abc$('abcProgress').textContent = `${fsT('已答', 'Answered')} ${answered} / ${total}`;
  if (abc$('abcProgress2')) abc$('abcProgress2').textContent = `${answered} / ${total}`;
  if (abc$('abcSideCount')) abc$('abcSideCount').textContent = `${answered} / ${total}`;
  if (abc$('abcBar')) abc$('abcBar').style.width = pct + '%';
}

function abcSetCurrent(number, options = {}) {
  if (!abcAttempt) return;
  const value = Math.max(1, Math.min(ABC_CARD_COUNT, Number(number) || 1));
  abcCurrent = value;
  document.querySelectorAll('#abcNav .fs-nav-btn').forEach((button) => {
    const active = Number(button.dataset.abcJump) === value;
    button.classList.toggle('fs-current', active);
    if (active) button.setAttribute('aria-current', 'step');
    else button.removeAttribute('aria-current');
  });
  if (options.scroll) abc$('abc-q-' + value)?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
}

function abcUpdateCurrentFromScroll() {
  const layer = abcLayer();
  if (!layer || layer.hidden || abcView !== 'paper' || !abcAttempt) return;
  const cards = [...document.querySelectorAll('#abcQuestions .fs-card')];
  if (!cards.length) return;
  const header = document.querySelector('.abc-topbar');
  const line = (header ? header.getBoundingClientRect().bottom : 72) + 30;
  let active = 1;
  for (const card of cards) {
    const number = Number(card.dataset.abcCardNumber || card.id.replace('abc-q-', ''));
    if (card.getBoundingClientRect().top <= line) active = number;
    else break;
  }
  abcSetCurrent(active);
}

function abcScheduleScroll() {
  if (abcScrollFrame) return;
  abcScrollFrame = requestAnimationFrame(() => {
    abcScrollFrame = null;
    abcUpdateCurrentFromScroll();
  });
}

function abcSetLanguage(lang) {
  if (lang !== 'en' && lang !== 'zh') return;
  fsLangOverride = lang;
  abcLangChanged = true;
  const layer = abcLayer();
  const scroll = layer ? layer.scrollTop : 0;
  if (abcView === 'paper' && abcAttempt) {
    abcRenderPaper();
    if (layer) layer.scrollTop = scroll;
  } else {
    abcRenderChooser();
  }
}

/* ------------------------------------------------------------------ *
 * Code execution / grading
 * ------------------------------------------------------------------ */
function abcCodeStatus(index, text, error = false) {
  const el = abc$('abc-code-status-' + index);
  if (el) {
    el.textContent = text;
    el.style.color = error ? '#B00020' : '';
  }
}

function abcPartResultMarkup(parts) {
  return parts.map((part) => `<div class="fs-part-result">
    <span class="fs-part-label">${fsEsc(fsBi(part.label))}</span>
    <span class="${part.ok ? 'fs-pass' : 'fs-fail'}">${part.ok ? '✓' : '✗'} ${part.ok ? `${part.points} pts` : `0 / ${part.points} pts`}</span>
    ${part.error ? `<span>${fsEsc(part.error.split('\n').filter(Boolean).slice(-3).join(' ')).slice(0, 600)}</span>` : ''}
  </div>`).join('');
}

async function abcRunOneCode(index, { silent = false } = {}) {
  const question = abcPaper.coding[index];
  const code = abcAttempt.answers.code[index] ?? question.starter ?? '';
  const tests = silent ? (question.tests || '') : (question.publicTests || question.tests || '');
  const outputEl = abc$('abc-code-output-' + index);
  const runBtn = document.querySelector(`[data-abc-run="${index}"]`);
  if (runBtn) runBtn.disabled = true;
  if (outputEl) {
    outputEl.hidden = false;
    outputEl.classList.remove('fs-output-error');
    outputEl.textContent = fsT('正在准备 Python 环境…', 'Preparing Python environment…');
  }
  abcCodeStatus(index, fsT('正在运行公开测试…', 'Running public tests…'));
  try {
    const res = await fsRunWorker(code, '', tests, (status) => abcCodeStatus(index, status));
    const part = { id: 'main', label: question.partLabel, points: Number(question.points) || 0, ok: !!res.ok, stdout: res.stdout || '', error: res.error || '' };
    if (outputEl) {
      outputEl.innerHTML = abcPartResultMarkup([part]);
      if (!part.ok) outputEl.classList.add('fs-output-error');
    }
    abcCodeStatus(index, part.ok ? fsT('测试通过', 'Tests passed') : fsT('有测试未通过', 'Some tests failed'), !part.ok);
    if (runBtn) runBtn.disabled = false;
    return [part];
  } catch (err) {
    const part = { id: 'main', label: question.partLabel, points: Number(question.points) || 0, ok: false, stdout: '', error: err?.message || String(err) };
    if (outputEl) {
      outputEl.hidden = false;
      outputEl.classList.add('fs-output-error');
      outputEl.innerHTML = abcPartResultMarkup([part]);
    }
    abcCodeStatus(index, part.error, true);
    if (runBtn) runBtn.disabled = false;
    return [part];
  }
}

async function abcRunCode(index) {
  if (abcRunning || abcAttempt?.submitted) return;
  abcRunning = true;
  try {
    await abcRunOneCode(index, { silent: false });
  } finally {
    abcRunning = false;
  }
}

async function abcGradeCoding() {
  const all = [];
  for (let i = 0; i < abcPaper.coding.length; i++) {
    const parts = await abcRunOneCode(i, { silent: true });
    all.push({ parts });
  }
  return all;
}

function abcComputeResults(codeResults) {
  const choices = abcPaper.choices.map((question, i) => {
    const answers = abcAttempt.answers.choice[i] || {};
    let correct = 0;
    question.statements.forEach((statement, si) => {
      if (answers[si] === String(statement.correct)) correct++;
    });
    const total = question.statements.length;
    return {
      kind: correct === total ? 'correct' : correct === 0 ? 'wrong' : 'partial',
      correct,
      total,
      maxPoints: question.points,
      points: fsRound((correct / total) * question.points),
    };
  });
  const coding = abcPaper.coding.map((question, i) => {
    const parts = codeResults?.[i]?.parts || [];
    const passed = parts.filter((part) => part.ok);
    const points = fsRound(passed.reduce((sum, part) => sum + (Number(part.points) || 0), 0));
    const max = question.points || 25;
    return { kind: points >= max ? 'correct' : points > 0 ? 'partial' : 'wrong', points, full: max, parts };
  });
  const judgmentPoints = choices.reduce((sum, result) => sum + result.points, 0);
  const codePoints = coding.reduce((sum, result) => sum + result.points, 0);
  const total = fsRound(judgmentPoints + codePoints);
  return {
    choices,
    coding,
    judgmentPoints,
    codePoints,
    judgmentMax: 50,
    codeMax: 50,
    total,
    percent: fsRound(total),
  };
}

async function abcSubmit() {
  if (!abcAttempt || abcAttempt.submitted || abcRunning) return;
  const left = ABC_CARD_COUNT - abcAnsweredCount();
  if (left > 0 && !confirm(fsT(`还有 ${left} 张作答卡未填写，确定交卷吗？`, `${left} answer card(s) are incomplete. Submit anyway?`))) return;
  abcRunning = true;
  abcAttempt.submittedAt = Date.now();
  abcStopTimer();
  const submit = abc$('abcSubmit');
  if (submit) { submit.disabled = true; submit.textContent = fsT('正在批改…', 'Grading…'); }
  const note = abc$('abcSubmitNote');
  if (note) note.textContent = fsT('正在运行公开测试 + 教师补测，请稍候…', 'Running public + teacher tests, please wait…');
  try {
    const codeResults = await abcGradeCoding();
    abcAttempt.codeResults = codeResults;
    abcAttempt.results = abcComputeResults(codeResults);
    abcAttempt.submitted = true;
    abcAttempt.historyId = abcSaveHistory(abcAttempt);
    abcRunning = false;
    abcRenderPaper();
    const layer = abcLayer();
    if (layer) layer.scrollTop = 0;
    if (typeof toast === 'function') toast(fsT('考前三卷已交卷，记录已保存到历史题目（金色高亮）。', 'Pre-exam paper submitted and saved to History (gold highlight).'));
  } catch (err) {
    abcRunning = false;
    if (submit) { submit.disabled = false; submit.textContent = fsT('交卷并评分', 'Submit and grade'); }
    if (note) note.textContent = fsT('批改失败，请重试。', 'Grading failed; please try again.');
    if (typeof toast === 'function') toast(err?.message || String(err));
  }
}

/* ------------------------------------------------------------------ *
 * Events
 * ------------------------------------------------------------------ */
function abcHandleClick(event) {
  const layer = abcLayer();
  if (!layer) return;
  const card = event.target.closest('.fs-card');
  if (card && card.id.startsWith('abc-q-')) abcSetCurrent(Number(card.id.replace('abc-q-', '')));
  const target = event.target.closest('button, [data-abc-open]');
  if (!target) return;
  if (target.dataset.abcLang) {
    abcSetLanguage(target.dataset.abcLang);
    return;
  }
  if (target.dataset.abcOpen) {
    if (abcRunning) return;
    abcStartPaper(target.dataset.abcOpen);
    return;
  }
  if (target.id === 'abcClose' || target.id === 'abcCloseResult' || target.id === 'abcCloseBottom') {
    abcClose();
    return;
  }
  if (target.id === 'abcToChooser' || target.id === 'abcChooseOther' || target.id === 'abcChooseOtherBottom') {
    abcShowChooser();
    return;
  }
  if (target.id === 'abcHistoryBtn' || target.id === 'abcHistoryResult') {
    if (abcRunning) {
      if (typeof toast === 'function') toast(fsT('正在批改，请稍候再查看历史。', 'Grading is running — please check history in a moment.'));
      return;
    }
    fsOpenHistory();
    return;
  }
  if (target.id === 'abcSubmit') {
    abcSubmit();
    return;
  }
  if (target.id === 'abcRetake' || target.id === 'abcRetakeBottom') {
    abcRetake();
    return;
  }
  if (target.dataset.abcJump) {
    abcSetCurrent(Number(target.dataset.abcJump), { scroll: true });
    return;
  }
  if (target.dataset.abcRun) {
    abcRunCode(Number(target.dataset.abcRun));
  }
}

function abcHandleChange(event) {
  const target = event.target;
  if (!target.matches?.('[data-abc-choice]')) return;
  if (!abcAttempt || abcAttempt.submitted) return;
  const index = Number(target.dataset.abcChoice);
  const statementIndex = Number(target.dataset.abcStmt);
  if (!abcAttempt.answers.choice[index]) abcAttempt.answers.choice[index] = {};
  abcAttempt.answers.choice[index][statementIndex] = target.value;
  abcAttempt.answerTimes[index] = Date.now();
  abcSetCurrent(index + 1);
  abcUpdateProgress();
  abcUpdateNavState();
}

function abcHandleInput(event) {
  const target = event.target;
  if (!target.matches?.('[data-abc-code]')) return;
  if (!abcAttempt || abcAttempt.submitted) return;
  const index = Number(target.dataset.abcCode);
  abcAttempt.answers.code[index] = target.value;
  abcAttempt.codeTouched[index] = true;
  abcAttempt.answerTimes[10 + index] = Date.now();
  abcSetCurrent(11 + index);
  abcUpdateProgress();
  abcUpdateNavState();
}

function abcUpdateNavState() {
  document.querySelectorAll('#abcNav .fs-nav-btn').forEach((button) => {
    const number = Number(button.dataset.abcJump);
    button.className = abcNavClass(number);
  });
}

function abcStartTimer() {
  abcStopTimer();
  if (!abcAttempt || abcAttempt.submitted) return;
  const started = abcAttempt.startedAt || Date.now();
  const tick = () => {
    if (abc$('abcTimer')) abc$('abcTimer').textContent = fsElapsedText(Math.max(0, Date.now() - started));
  };
  tick();
  abcTimer = setInterval(tick, 1000);
}

function abcStopTimer() {
  if (abcTimer) clearInterval(abcTimer);
  abcTimer = null;
}

/* ------------------------------------------------------------------ *
 * Init
 * ------------------------------------------------------------------ */
(function abcInit() {
  const layer = abc$('abcExamLayer');
  if (!layer) return;
  layer.addEventListener('click', abcHandleClick);
  layer.addEventListener('change', abcHandleChange);
  layer.addEventListener('input', abcHandleInput);
  layer.addEventListener('scroll', abcScheduleScroll, { passive: true });
  layer.addEventListener('focusin', (event) => {
    const card = event.target.closest('.fs-card');
    if (card && card.id.startsWith('abc-q-')) abcSetCurrent(Number(card.id.replace('abc-q-', '')));
  });
})();
