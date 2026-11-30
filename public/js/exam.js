'use strict';
/* Exam simulator (Pearson VUE-style): intro -> questions -> review screen -> end -> score report -> answer review */
(async function () {
  const { user, settings } = await bootstrap();
  const params = new URLSearchParams(location.search);
  const attemptId = params.get('attempt');
  const app = $('#app');
  if (!attemptId) { location.href = '/portal.html'; return; }

  /* user-adjustable text size, starting from the admin's default */
  let scale = Number(localStorage.getItem('examsim_fs')) || Number(settings.exam_font_scale) || 1;
  const applyScale = () => document.documentElement.style.setProperty('--fs', String(scale));
  applyScale();
  const bumpScale = (d) => { scale = Math.min(1.8, Math.max(0.8, Math.round((scale + d) * 10) / 10)); localStorage.setItem('examsim_fs', scale); applyScale(); };

  const logoNode = () => h('div', { class: 'brand' }, settings.logo_url ? h('img', { src: settings.logo_url, alt: '' }) : null, settings.logo_url ? null : h('span', null, settings.site_name));
  const portalBtn = () => h('button', { onclick: () => { location.href = '/portal.html'; } }, '← Exit to portal');
  const shell = (...parts) => { clear(app); app.appendChild(h('div', { class: 'vue-wrap' }, ...parts)); };

  /* ======================= routing ======================= */
  let state;
  try {
    if (params.get('result')) return showResult();
    state = await GET(`/api/attempts/${attemptId}`);
  } catch (e) { toast(e.message, true); setTimeout(() => { location.href = '/portal.html'; }, 1500); return; }

  if (state.status === 'completed') return showResult();
  if (state.status === 'pending') return showIntro();
  return runExam();

  /* ======================= intro ======================= */
  function showIntro() {
    const e = state.exam;
    const defaultInstr = 'Read each question carefully. You may move between questions and flag any you want to revisit. ' +
      'Your answers are saved automatically. When you have finished, use the Review screen to check your work, then choose End Exam.';
    shell(
      h('div', { class: 'vue-head' }, logoNode(), h('div', { class: 'title' }, e.title), h('div', { class: 'sp' }), portalBtn()),
      h('div', { class: 'vue-main' }, h('div', { class: 'vue-card intro' },
        h('h1', null, e.title),
        h('dl', null,
          h('dt', null, 'Candidate'), h('dd', null, user.display_name),
          h('dt', null, 'Number of questions'), h('dd', null, String(e.question_count)),
          h('dt', null, 'Time allowed'), h('dd', null, e.duration_minutes ? `${e.duration_minutes} minutes` : 'Untimed'),
          h('dt', null, 'Passing score'), h('dd', null, `${e.passing_score} out of 1000`)),
        h('h3', null, 'Instructions'),
        h('div', { class: 'instr' }, e.instructions || defaultInstr),
        e.duration_minutes ? h('p', null, h('b', null, 'The timer starts as soon as you select Begin Exam'), ' and continues even if you close the browser.') : null,
        h('div', { class: 'row', style: { marginTop: '24px' } },
          h('button', { class: 'primary', id: 'begin', onclick: async (ev) => { ev.target.disabled = true; try { await POST(`/api/attempts/${attemptId}/begin`); state = await GET(`/api/attempts/${attemptId}`); runExam(); } catch (err) { onError(err); ev.target.disabled = false; } } }, 'Begin Exam ▶'),
          h('a', { class: 'btn', href: '/portal.html' }, 'Cancel')))));
  }

  /* ======================= exam runner ======================= */
  function runExam() {
    const Q = state.questions;
    const N = Q.length;
    const answers = state.answers || {};
    const flags = state.flags || {};
    let idx = 0;
    let deadline = state.remaining == null ? null : Date.now() + state.remaining * 1000;
    let hideTimer = false;
    let timerInt = null;
    let finishing = false;

    /* ---- autosave ---- */
    const pending = new Map();
    let flushTimer = null; let saveFailing = false;
    const saveNote = h('div', { class: 'alert warn saving-note hidden' }, 'Connection problem - retrying to save your answers…');
    function queue(qid, patch) {
      pending.set(qid, { ...(pending.get(qid) || {}), ...patch });
      clearTimeout(flushTimer);
      flushTimer = setTimeout(flush, 250);
    }
    async function flush() {
      clearTimeout(flushTimer);
      const batch = [...pending.entries()]; pending.clear();
      for (const [qid, patch] of batch) {
        try {
          const r = await PUT(`/api/attempts/${attemptId}/answer`, { qid, ...patch });
          if (r.completed) { return showResult(); }
          if (r.remaining != null) deadline = Date.now() + r.remaining * 1000;
          if (saveFailing) { saveFailing = false; saveNote.classList.add('hidden'); }
        } catch (e) {
          if (e.status === 404 || e.status === 400) { onError(e); continue; }
          pending.set(qid, { ...patch, ...(pending.get(qid) || {}) });
          saveFailing = true; saveNote.classList.remove('hidden');
          flushTimer = setTimeout(flush, 3000);
        }
      }
    }

    const isAnswered = (q) => answers[q.id] != null && !(Array.isArray(answers[q.id]) && !answers[q.id].length);

    /* ---- chrome ---- */
    const timerEl = h('div', { class: 'timer', title: 'Time remaining' });
    const hideBtn = h('button', { class: 'sm', onclick: () => { hideTimer = !hideTimer; tick(); } }, 'Hide');
    const flagBox = h('label', { class: 'flag', title: 'Flag this question for review' }, h('input', { type: 'checkbox', onchange: (ev) => { const q = Q[idx]; if (ev.target.checked) flags[q.id] = 1; else delete flags[q.id]; queue(q.id, { flagged: ev.target.checked }); syncFlag(); } }), '⚑ Flag for review');
    const qnum = h('span', { class: 'qnum' });
    const content = h('div', { class: 'vue-main' });
    const prevBtn = h('button', { onclick: () => go(idx - 1) }, '◀ Previous');
    const nextBtn = h('button', { class: 'primary', onclick: () => go(idx + 1) }, 'Next ▶');
    const reviewBtn = h('button', { onclick: showReviewScreen }, '☰ Review');
    const endBtn = h('button', { onclick: confirmEnd }, '■ End Exam');
    const sub = h('div', { class: 'vue-sub' }, qnum, flagBox, h('div', { class: 'sp', style: { flex: 1 } }),
      h('span', { class: 'small muted' }, 'Text size'),
      h('button', { class: 'sm', 'aria-label': 'Smaller text', onclick: () => bumpScale(-0.1) }, 'A−'),
      h('button', { class: 'sm', 'aria-label': 'Larger text', onclick: () => bumpScale(0.1) }, 'A+'));
    const foot = h('div', { class: 'vue-foot' }, reviewBtn, endBtn, h('div', { class: 'sp' }), prevBtn, nextBtn);
    shell(
      h('div', { class: 'vue-head' }, logoNode(), h('div', { class: 'title' }, state.exam.title), h('div', { class: 'sp' }),
        deadline ? h('div', { style: { display: 'flex', gap: '8px', alignItems: 'center' } }, timerEl, hideBtn) : h('span', { class: 'small' }, 'Untimed')),
      sub, content, foot, saveNote);

    function syncFlag() {
      const on = !!flags[Q[idx].id];
      flagBox.querySelector('input').checked = on;
      flagBox.classList.toggle('on', on);
    }

    function tick() {
      if (!deadline) return;
      const left = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
      timerEl.textContent = hideTimer ? '⏱ --:--' : `⏱ ${fmtClock(left)}`;
      hideBtn.textContent = hideTimer ? 'Show' : 'Hide';
      timerEl.classList.toggle('low', left <= 300 && left > 60);
      timerEl.classList.toggle('critical', left <= 60);
      if (left <= 0 && !finishing) { finishing = true; clearInterval(timerInt); toast('Time is up - submitting your exam.'); submit(true); }
    }
    if (deadline) { timerInt = setInterval(tick, 500); tick(); }

    /* ---- question view ---- */
    function go(i) {
      if (i < 0) return;
      if (i >= N) return showReviewScreen();
      idx = i; showQuestion();
    }
    function showQuestion() {
      const q = Q[idx];
      clear(content);
      qnum.replaceChildren(`Question ${idx + 1} of ${N}`, q.section ? h('span', { class: 'badge q-section' }, q.section) : null);
      content.appendChild(h('div', { class: 'vue-card' },
        QR.render(q, answers[q.id] ?? null, {
          onChange: (a) => { if (a == null || (Array.isArray(a) && !a.length)) delete answers[q.id]; else answers[q.id] = a; queue(q.id, { answer: a }); },
        })));
      prevBtn.disabled = idx === 0;
      nextBtn.disabled = false;
      nextBtn.textContent = idx === N - 1 ? 'Review ▶' : 'Next ▶';
      syncFlag();
      window.scrollTo(0, 0);
    }

    /* ---- review screen ---- */
    let filter = 'all';
    function showReviewScreen() {
      flush();
      const unanswered = Q.filter((q) => !isAnswered(q)).length;
      const flagged = Q.filter((q) => flags[q.id]).length;
      qnum.replaceChildren('Review Screen');
      flagBox.classList.add('hidden');
      clear(content);
      const rows = Q.map((q, i) => ({ q, i })).filter(({ q }) => filter === 'all' || (filter === 'unanswered' && !isAnswered(q)) || (filter === 'flagged' && flags[q.id]));
      const fbtn = (key, label) => h('button', { class: filter === key ? 'active' : '', onclick: () => { filter = key; showReviewScreen(); } }, label);
      content.appendChild(h('div', { class: 'vue-card wide' },
        h('h2', null, 'Review Screen'),
        h('p', { class: 'muted' }, `You have answered ${N - unanswered} of ${N} questions. ${flagged ? `${flagged} flagged for review.` : ''} Select a question to return to it.`),
        h('div', { class: 'filter-bar' }, fbtn('all', `All (${N})`), fbtn('unanswered', `Not answered (${unanswered})`), fbtn('flagged', `Flagged (${flagged})`)),
        h('div', { class: 'table-wrap' }, h('table', { class: 'review-table' },
          h('thead', null, h('tr', null, h('th', null, '#'), h('th', null, 'Question'), h('th', null, 'Status'), h('th', null, 'Flag'))),
          h('tbody', null, rows.length ? rows.map(({ q, i }) => h('tr', { class: 'click', tabindex: 0, onclick: () => { flagBox.classList.remove('hidden'); go(i); }, onkeydown: (e) => { if (e.key === 'Enter') { flagBox.classList.remove('hidden'); go(i); } } },
            h('td', null, String(i + 1)), h('td', null, q.text.replace(/\s+/g, ' ').slice(0, 110) + (q.text.length > 110 ? '…' : '')),
            h('td', null, isAnswered(q) ? h('span', { class: 'badge ok' }, 'Answered') : h('span', { class: 'badge bad' }, 'Not answered')),
            h('td', null, flags[q.id] ? '⚑' : ''))) : h('tr', null, h('td', { colspan: 4, class: 'empty' }, 'Nothing matches this filter.'))))),
        h('div', { class: 'row', style: { marginTop: '18px' } },
          h('button', { onclick: () => { flagBox.classList.remove('hidden'); go(Math.min(idx, N - 1)); } }, '◀ Return to exam'),
          h('button', { class: 'primary', onclick: confirmEnd }, 'End Exam'))));
      prevBtn.disabled = true; nextBtn.disabled = true;
    }

    /* ---- end / submit ---- */
    async function confirmEnd() {
      await flush();
      const unanswered = Q.filter((q) => !isAnswered(q)).length;
      const flagged = Q.filter((q) => flags[q.id]).length;
      const msg = [`You have answered ${N - unanswered} of ${N} questions.`];
      if (unanswered) msg.push(`${unanswered} question${unanswered > 1 ? 's are' : ' is'} unanswered.`);
      if (flagged) msg.push(`${flagged} flagged for review.`);
      msg.push('Once you end the exam you cannot return to it. End the exam now?');
      if (await confirmDialog(msg.join(' '), { confirm: 'End Exam', danger: true, title: 'End exam?' })) submit(false);
    }
    async function submit() {
      finishing = true; clearInterval(timerInt);
      try { await flush(); await POST(`/api/attempts/${attemptId}/submit`); } catch (e) { if (e.status !== 404) { onError(e); finishing = false; return; } }
      showResult();
    }

    showQuestion();
  }

  /* ======================= score report ======================= */
  async function showResult() {
    let d;
    try { d = await GET(`/api/attempts/${attemptId}/result`); } catch (e) { onError(e); setTimeout(() => { location.href = '/portal.html'; }, 1500); return; }
    document.documentElement.style.setProperty('--fs', String(scale));
    const back = h('a', { class: 'btn', href: '/portal.html' }, '← Back to portal');
    let body;
    if (!d.show_score) {
      body = h('div', { class: 'vue-card' }, h('h1', null, 'Exam submitted'),
        h('p', null, `Thank you, ${user.display_name}. Your answers for "${d.exam_title}" have been recorded.`),
        h('p', { class: 'muted' }, 'Your result will be shared with you by your administrator.'), h('div', { class: 'row' }, back));
    } else {
      const pct = Math.min(100, d.score / 10);
      body = h('div', { class: 'vue-card wide' },
        h('h1', null, 'Score Report'),
        h('div', { class: 'muted' }, `${d.exam_title} · ${d.user.display_name} · ${fmtDate(d.finished_at)}`),
        h('div', { class: 'report-top', style: { marginTop: '18px' } },
          h('div', { class: 'verdict ' + (d.passed ? 'pass' : 'fail') }, d.passed ? 'PASS' : 'FAIL'),
          h('div', { class: 'bigscore' }, 'Your score ', h('b', null, String(d.score)), ' / 1000', h('div', { class: 'small muted' }, `Passing score: ${d.passing_score} · Answered ${d.answered} of ${d.questionCount}`))),
        h('div', { class: 'scorebar' }, h('div', { class: 'fill', style: { width: pct + '%' } }), h('div', { class: 'mark', style: { left: d.passing_score / 10 + '%' } }, h('span', null, `Pass ${d.passing_score}`))),
        h('h3', null, 'Performance by section'),
        h('div', { class: 'table-wrap' }, h('table', null,
          h('thead', null, h('tr', null, ['Section', 'Questions', 'Fully correct', 'Score'].map((t) => h('th', null, t)))),
          h('tbody', null, d.sections.map((s) => h('tr', null, h('td', null, s.name), h('td', null, String(s.count)), h('td', null, String(s.correct)),
            h('td', null, h('div', { class: 'row' }, h('div', { class: 'pbar grow' }, h('div', { style: { width: s.percent + '%' } })), h('span', null, s.percent + '%')))))))),
        h('div', { class: 'row no-print', style: { marginTop: '22px' } }, back,
          d.review ? h('button', { class: 'primary', onclick: () => showReview(d) }, 'Review answers') : null,
          h('button', { onclick: () => window.print() }, '🖨 Print')));
    }
    shell(h('div', { class: 'vue-head' }, logoNode(), h('div', { class: 'title' }, d.exam_title)), h('div', { class: 'vue-main' }, body));
  }

  function showReview(d) {
    let only = 'all';
    const list = h('div');
    const draw = () => {
      clear(list);
      d.review.filter((q) => only === 'all' || q.credit < 1).forEach((q) => {
        const verdict = q.credit >= 1 ? h('span', { class: 'badge ok' }, 'Correct') : q.credit > 0 ? h('span', { class: 'badge warn' }, `Partial (${Math.round(q.credit * 100)}%)`) : q.answer == null ? h('span', { class: 'badge bad' }, 'Not answered') : h('span', { class: 'badge bad' }, 'Incorrect');
        list.appendChild(h('div', { class: 'rv-q' },
          h('div', { class: 'rv-head' }, h('b', null, `Question ${q.number}`), verdict, q.section ? h('span', { class: 'badge' }, q.section) : null, q.flagged ? h('span', { class: 'badge warn' }, '⚑ flagged') : null),
          QR.render(q, q.answer, { review: true }),
          q.explanation ? h('div', { class: 'expl' }, h('b', null, 'Explanation: '), q.explanation) : null));
      });
      if (!list.firstChild) list.appendChild(h('div', { class: 'empty' }, 'Nothing to show.'));
    };
    const fb = (key, label) => h('button', { onclick: () => { only = key; draw(); } }, label);
    shell(
      h('div', { class: 'vue-head' }, logoNode(), h('div', { class: 'title' }, `${d.exam_title} - Answer review`), h('div', { class: 'sp' }), h('button', { onclick: showResult }, '← Score report')),
      h('div', { class: 'vue-main' }, h('div', { class: 'vue-card wide' }, h('div', { class: 'row between no-print' }, h('h2', null, 'Answer review'), h('div', { class: 'row' }, fb('all', 'All questions'), fb('wrong', 'Missed only'))), list)));
    draw();
  }
})();
