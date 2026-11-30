'use strict';
(async function () {
  const { user, settings } = await bootstrap();
  document.title = `My exams - ${settings.site_name}`;
  const isAdmin = user.role === 'admin';

  $('#top').append(
    brandNode(settings, '/portal.html'),
    h('div', { class: 'spacer' }),
    isAdmin ? h('a', { class: 'btn', href: '/admin.html' }, '⚙ Admin portal') : null,
    h('span', { class: 'who' }, user.display_name),
    themeButton(),
    h('button', { onclick: changePassword }, 'Password'),
    h('button', { onclick: logout }, 'Sign out'));
  $('#footer').textContent = settings.footer_text || '';

  function changePassword() {
    const cur = h('input', { type: 'password', autocomplete: 'current-password' });
    const nw = h('input', { type: 'password', autocomplete: 'new-password' });
    openDialog({
      title: 'Change password', width: '420px',
      body: h('div', null, h('div', { class: 'field' }, h('label', null, 'Current password'), cur), h('div', { class: 'field' }, h('label', null, 'New password'), nw)),
      buttons: [{ label: 'Cancel' }, { label: 'Save', primary: true, onClick: async () => { await PUT_PASSWORD(cur.value, nw.value); toast('Password changed'); } }],
    });
  }
  const PUT_PASSWORD = (current, password) => POST('/api/auth/password', { current, password });

  const app = $('#app');
  async function load() {
    const [exams, history] = await Promise.all([GET('/api/my/exams'), GET('/api/my/attempts')]);
    clear(app);
    app.append(h('h1', null, isAdmin ? 'Take an exam' : 'My exams'));
    if (isAdmin) app.appendChild(h('p', { class: 'muted' }, 'As an administrator you can launch any exam, published or not, to test it. Your attempts appear in Results like any other user\'s.'));
    if (!exams.length) {
      app.appendChild(h('div', { class: 'card empty' }, isAdmin ? 'No exams exist yet. Create one in the admin portal.' : 'No exams have been assigned to you yet.'));
    } else {
      app.appendChild(h('div', { class: 'exam-grid' }, exams.map(card)));
    }
    if (history.length) {
      app.append(h('h2', { style: { marginTop: '32px' } }, 'My results'),
        h('div', { class: 'table-wrap' }, h('table', null,
          h('thead', null, h('tr', null, ['Exam', 'Completed', 'Score', 'Result', ''].map((t) => h('th', null, t)))),
          h('tbody', null, history.map((a) => h('tr', null,
            h('td', null, a.exam_title), h('td', null, fmtDate(a.finished_at)),
            h('td', null, a.score == null ? '-' : `${a.score} / 1000`),
            h('td', null, a.passed == null ? h('span', { class: 'badge' }, 'Submitted') : h('span', { class: 'badge ' + (a.passed ? 'ok' : 'bad') }, a.passed ? 'PASS' : 'FAIL')),
            h('td', null, h('a', { class: 'btn sm', href: `/exam.html?attempt=${a.id}&result=1` }, 'View report'))))))));
    }
  }

  function card(e) {
    const attemptsTxt = e.attempts_allowed ? `${e.attempts_used} of ${e.attempts_allowed} attempts used` : `${e.attempts_used} attempt${e.attempts_used === 1 ? '' : 's'} (unlimited)`;
    let action;
    if (e.open_attempt) action = h('button', { class: 'primary', onclick: () => start(e) }, e.open_attempt.status === 'in_progress' ? '▶ Resume exam' : '▶ Continue');
    else if (e.can_start) action = h('button', { class: 'primary', onclick: () => start(e) }, e.attempts_used ? 'Retake exam' : 'Start exam');
    else action = h('button', { disabled: true }, e.overdue ? 'Past due date' : e.question_count ? 'No attempts left' : 'No questions yet');
    return h('div', { class: 'card exam-card' },
      h('div', { class: 'row between' }, h('h3', null, e.title), e.code ? h('span', { class: 'badge' }, e.code) : null),
      e.description ? h('div', { class: 'muted', style: { whiteSpace: 'pre-wrap' } }, e.description) : null,
      h('div', { class: 'exam-meta' },
        h('span', null, `❓ ${e.question_count} questions`),
        h('span', null, e.duration_minutes ? `⏱ ${e.duration_minutes} min` : '⏱ Untimed'),
        h('span', null, `🎯 Pass: ${e.passing_score}/1000`)),
      h('div', { class: 'small muted' }, attemptsTxt + (e.due_at ? ` · Due ${fmtDate(e.due_at)}` : '')),
      isAdmin && !e.published ? h('span', { class: 'badge warn' }, 'Draft (admin only)') : null,
      isAdmin && !e.assigned ? h('span', { class: 'badge' }, 'Not assigned to you') : null,
      e.last && e.show_score ? h('div', null, 'Last score: ', h('b', null, `${e.last.score}`), ' ', h('span', { class: 'badge ' + (e.last.passed ? 'ok' : 'bad') }, e.last.passed ? 'PASS' : 'FAIL'), e.best_score != null ? ` · Best ${e.best_score}` : '') : null,
      h('div', { class: 'actions' }, action,
        e.last ? h('a', { class: 'btn', href: `/exam.html?attempt=${e.last.id}&result=1` }, 'Last report') : null));
  }

  async function start(e) {
    try {
      const { attempt_id } = await POST(`/api/exams/${e.id}/start`);
      location.href = `/exam.html?attempt=${attempt_id}`;
    } catch (err) { onError(err); load(); }
  }

  load().catch(onError);
})();
