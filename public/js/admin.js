'use strict';
/* Admin portal: dashboard, exams, users, assignments, results, branding. Hash-routed single page. */
(async function () {
  const { user, settings } = await bootstrap({ admin: true });
  document.title = `Admin - ${settings.site_name}`;
  const main = $('#main');

  /* ---------------- shell ---------------- */
  $('#top').append(
    brandNode(settings, '#/'), h('span', { class: 'badge', style: { background: 'rgba(255,255,255,.2)', color: '#fff', borderColor: 'transparent' } }, 'ADMIN'),
    h('div', { class: 'spacer' }), h('span', { class: 'who' }, user.display_name), themeButton(),
    h('button', { onclick: changePassword }, 'Password'), h('button', { onclick: logout }, 'Sign out'));

  const NAV = [['#/', '📊 Dashboard'], ['#/exams', '📝 Exams'], ['#/users', '👥 Users'], ['#/assignments', '📌 Assignments'], ['#/results', '📈 Results'], ['#/branding', '🎨 Branding & theme']];
  const nav = $('#nav');
  NAV.forEach(([href, label]) => nav.appendChild(h('a', { href }, label)));
  nav.append(h('hr'), h('a', { href: '/portal.html' }, '▶ Take an exam'));

  function changePassword() {
    const cur = h('input', { type: 'password', autocomplete: 'current-password' });
    const nw = h('input', { type: 'password', autocomplete: 'new-password' });
    openDialog({
      title: 'Change my password', width: '420px',
      body: h('div', null, h('div', { class: 'field' }, h('label', null, 'Current password'), cur), h('div', { class: 'field' }, h('label', null, 'New password'), nw)),
      buttons: [{ label: 'Cancel' }, { label: 'Save', primary: true, onClick: async () => { await POST('/api/auth/password', { current: cur.value, password: nw.value }); toast('Password changed'); user.default_password = false; route(); } }],
    });
  }

  /* ---------------- router ---------------- */
  const routes = [
    [/^#\/?$/, dashboard], [/^#\/exams$/, examsPage], [/^#\/exams\/(\d+)$/, examEditor], [/^#\/users$/, usersPage],
    [/^#\/assignments$/, assignmentsPage], [/^#\/results$/, resultsPage], [/^#\/branding$/, brandingPage],
  ];
  async function route() {
    const hash = location.hash || '#/';
    $$('a', nav).forEach((a) => a.classList.toggle('active', a.getAttribute('href') === hash || (a.getAttribute('href') === '#/exams' && hash.startsWith('#/exams'))));
    clear(main);
    for (const [re, fn] of routes) {
      const m = hash.match(re);
      if (m) { try { await fn(...m.slice(1)); } catch (e) { onError(e); main.appendChild(h('div', { class: 'alert error' }, e.message)); } return; }
    }
    location.hash = '#/';
  }
  window.addEventListener('hashchange', route);

  /* ---------------- helpers ---------------- */
  const field = (label, input, hint) => h('div', { class: 'field' }, h('label', null, label), input, hint ? h('div', { class: 'small muted' }, hint) : null);
  const table = (heads, rows, empty = 'Nothing here yet.') => h('div', { class: 'table-wrap' }, h('table', null,
    h('thead', null, h('tr', null, heads.map((t) => h('th', null, t)))),
    h('tbody', null, rows.length ? rows : h('tr', null, h('td', { colspan: heads.length, class: 'empty' }, empty)))));
  const verdictBadge = (a) => a.status !== 'completed' ? h('span', { class: 'badge warn' }, 'In progress') : h('span', { class: 'badge ' + (a.passed ? 'ok' : 'bad') }, a.passed ? 'PASS' : 'FAIL');
  const btn = (label, fn, cls = 'sm') => h('button', { class: cls, onclick: fn }, label);
  const pageHead = (title, ...actions) => h('div', { class: 'row between', style: { marginBottom: '16px' } }, h('h1', { style: { margin: 0 } }, title), h('div', { class: 'row' }, ...actions));

  /* ================= dashboard ================= */
  async function dashboard() {
    const s = await GET('/api/admin/stats');
    if (user.default_password) {
      main.appendChild(h('div', { class: 'alert warn' }, h('b', null, 'Security: '), 'the admin account still uses the default password "admin". ', h('a', { href: '#', onclick: (e) => { e.preventDefault(); changePassword(); } }, 'Change it now')));
    }
    main.append(h('h1', null, 'Dashboard'),
      h('div', { class: 'stat-grid' },
        [['Users', s.users], ['Exams', `${s.exams} (${s.published} published)`], ['Questions', s.questions], ['Assignments', s.assignments], ['In progress', s.inProgress], ['Completed attempts', s.completed], ['Pass rate', s.passRate == null ? '-' : s.passRate + '%']]
          .map(([l, v]) => h('div', { class: 'stat' }, h('b', null, String(v)), h('span', null, l)))),
      h('div', { class: 'card' }, h('h3', null, 'Recent results'),
        table(['User', 'Exam', 'Score', 'Result', 'Finished'], s.recent.map((a) => h('tr', { style: { cursor: 'pointer' }, onclick: () => showAttempt(a.id) },
          h('td', null, a.display_name || a.username), h('td', null, a.title), h('td', null, String(a.score)), h('td', null, verdictBadge({ status: 'completed', passed: a.passed })), h('td', null, fmtDate(a.finished_at)))), 'No exams completed yet.')),
      h('div', { class: 'card', style: { marginTop: '16px' } }, h('h3', null, 'Quick start'),
        h('ol', { style: { margin: 0, paddingLeft: '20px' } },
          h('li', null, 'Create an exam (or import a CSV / exam file) under ', h('a', { href: '#/exams' }, 'Exams'), ', add questions, and tick "Published".'),
          h('li', null, 'Add candidates under ', h('a', { href: '#/users' }, 'Users'), '.'),
          h('li', null, 'Give them access under ', h('a', { href: '#/assignments' }, 'Assignments'), '.'),
          h('li', null, 'Set your logo and colours under ', h('a', { href: '#/branding' }, 'Branding & theme'), '.'))));
  }

  /* ================= exams list ================= */
  async function examsPage() {
    const exams = await GET('/api/admin/exams');
    const file = h('input', { type: 'file', accept: '.json,application/json', class: 'hidden', onchange: async () => {
      if (!file.files[0]) return;
      const fd = new FormData(); fd.append('file', file.files[0]);
      try { const r = await api('POST', '/api/admin/exams-import', fd); toast('Exam imported (saved as a draft)'); location.hash = `#/exams/${r.id}`; } catch (e) { onError(e); }
    } });
    main.append(pageHead('Exams', file, btn('⬆ Import exam file', () => file.click(), ''), h('button', { class: 'primary', onclick: newExam }, '+ New exam')),
      table(['Exam', 'Questions', 'Duration', 'Pass', 'Status', 'Assigned', ''],
        exams.map((e) => h('tr', null,
          h('td', null, h('a', { href: `#/exams/${e.id}`, style: { fontWeight: 600 } }, e.title), e.code ? h('span', { class: 'badge', style: { marginLeft: '8px' } }, e.code) : null),
          h('td', null, `${e.question_count}${e.question_limit ? ` (draws ${e.question_limit})` : ''}`), h('td', null, e.duration_minutes ? `${e.duration_minutes} min` : 'Untimed'), h('td', null, String(e.passing_score)),
          h('td', null, e.published ? h('span', { class: 'badge ok' }, 'Published') : h('span', { class: 'badge' }, 'Draft')), h('td', null, String(e.assigned)),
          h('td', null, h('div', { class: 'row end' },
            btn('Edit', () => { location.hash = `#/exams/${e.id}`; }), btn('▶ Take', () => takeExam(e.id), 'sm primary'),
            btn('Export', () => { location.href = `/api/admin/exams/${e.id}/export`; }),
            btn('Duplicate', async () => { await POST(`/api/admin/exams/${e.id}/duplicate`).catch(onError); route(); }),
            btn('Delete', () => deleteExam(e), 'sm danger'))))), 'No exams yet - create one or import a file.'));
  }
  async function takeExam(id) { try { const r = await POST(`/api/exams/${id}/start`); location.href = `/exam.html?attempt=${r.attempt_id}`; } catch (e) { onError(e); } }
  async function deleteExam(e) {
    if (!(await confirmDialog(`Delete "${e.title}" together with its questions, assignments and all recorded attempts? This cannot be undone.`, { confirm: 'Delete exam', danger: true }))) return;
    await DEL(`/api/admin/exams/${e.id}`).catch(onError); route();
  }
  function newExam() {
    const title = h('input', { type: 'text', placeholder: 'e.g. CompTIA Network+ Practice Exam 1' });
    openDialog({ title: 'New exam', width: '520px', body: field('Exam title', title),
      buttons: [{ label: 'Cancel' }, { label: 'Create', primary: true, onClick: async () => { const r = await POST('/api/admin/exams', { title: title.value, duration_minutes: 90, passing_score: 700, allow_review: true, show_score: true }); location.hash = `#/exams/${r.id}`; } }] });
    title.focus();
  }

  /* ================= exam editor ================= */
  async function examEditor(id) {
    const { exam, questions } = await GET(`/api/admin/exams/${id}`);
    const f = {
      title: h('input', { type: 'text', value: exam.title }), code: h('input', { type: 'text', value: exam.code, placeholder: 'Optional, e.g. N10-009' }),
      description: h('textarea', { rows: 2 }), instructions: h('textarea', { rows: 3, placeholder: 'Shown on the start screen. Leave blank for the default text.' }),
      duration: h('input', { type: 'number', min: 0, max: 1440, value: exam.duration_minutes }), passing: h('input', { type: 'number', min: 0, max: 1000, value: exam.passing_score }),
      limit: h('input', { type: 'number', min: 0, value: exam.question_limit }),
    };
    f.description.value = exam.description; f.instructions.value = exam.instructions;
    const cb = (key, label, hint) => { const i = h('input', { type: 'checkbox', checked: !!exam[key] }); return [i, h('div', null, h('label', { class: 'inline' }, i, label), hint ? h('div', { class: 'small muted', style: { marginLeft: '22px' } }, hint) : null)]; };
    const boxes = {
      published: cb('published', 'Published', 'Visible to assigned candidates'),
      shuffle_questions: cb('shuffle_questions', 'Shuffle question order'), shuffle_options: cb('shuffle_options', 'Shuffle answer options'),
      partial_credit: cb('partial_credit', 'Partial credit', 'Off = all-or-nothing per question (like most certification exams)'),
      show_score: cb('show_score', 'Show score to candidate'), allow_review: cb('allow_review', 'Allow answer review after the exam'),
    };
    const save = async () => {
      const body = { title: f.title.value, code: f.code.value, description: f.description.value, instructions: f.instructions.value, duration_minutes: f.duration.value, passing_score: f.passing.value, question_limit: f.limit.value };
      for (const [k, [i]] of Object.entries(boxes)) body[k] = i.checked;
      await PUT(`/api/admin/exams/${id}`, body); toast('Exam saved'); route();
    };

    main.append(
      pageHead(exam.title, h('a', { class: 'btn', href: '#/exams' }, '← All exams'), btn('▶ Take / preview', () => takeExam(id), 'primary'),
        btn('Export', () => { location.href = `/api/admin/exams/${id}/export`; }, '')),
      h('div', { class: 'card' }, h('h3', null, 'Exam settings'),
        h('div', { class: 'grid2' }, field('Title', f.title), field('Exam code', f.code)),
        field('Description (shown on the candidate\'s exam card)', f.description), field('Instructions', f.instructions),
        h('div', { class: 'grid3' }, field('Time limit (minutes, 0 = untimed)', f.duration), field('Passing score (out of 1000)', f.passing),
          field('Questions per attempt (0 = all)', f.limit, 'Draw a random subset from a larger pool')),
        h('div', { class: 'grid3', style: { marginBottom: '14px' } }, Object.values(boxes).map(([, node]) => node)),
        h('button', { class: 'primary', onclick: () => save().catch(onError) }, 'Save settings')));

    const sections = [...new Set(questions.map((q) => q.section).filter(Boolean))];
    const totalW = questions.reduce((s, q) => s + q.weight, 0);
    const perPoint = totalW ? 1000 / totalW : 0;
    const refresh = () => route();
    const qCard = h('div', { class: 'card' });
    qCard.append(
      h('div', { class: 'row between' }, h('h3', { style: { margin: 0 } }, `Questions (${questions.length})`),
        h('div', { class: 'row' }, btn('⬆ Import CSV', () => csvImportDialog(id, refresh), ''), h('button', { class: 'primary', onclick: () => questionDialog(id, null, sections, refresh) }, '+ Add question'))),
      h('p', { class: 'small muted' }, totalW ? `Total weight ${+totalW.toFixed(2)} → each weight point is worth ${perPoint.toFixed(2)} points. A perfect score is 1000.` : 'Add questions to begin. Each question\'s points = its weight scaled so a perfect paper scores 1000.'),
      questions.length ? h('div', { class: 'table-wrap q-list' }, questions.map((q, i) => h('div', { class: 'q-item' },
        h('div', { class: 'num' }, String(i + 1)),
        h('div', { style: { minWidth: 0 } }, h('div', { class: 'qtext' }, q.text.replace(/\s+/g, ' ')),
          h('div', { class: 'row small muted' }, h('span', { class: 'badge accent' }, TYPE_LABEL[q.type]), q.section ? h('span', { class: 'badge' }, q.section) : null,
            q.image_url ? h('span', null, '🖼') : null, h('span', null, `weight ${q.weight} · ${(q.weight * perPoint).toFixed(1)} pts`))),
        h('div', { class: 'row' },
          btn('▲', () => move(i, -1)), btn('▼', () => move(i, 1)), btn('Edit', () => questionDialog(id, q, sections, refresh)),
          btn('Delete', async () => { if (await confirmDialog(`Delete question ${i + 1}?`, { confirm: 'Delete', danger: true })) { await DEL(`/api/admin/questions/${q.id}`).catch(onError); refresh(); } }, 'sm danger'))))) : h('div', { class: 'empty' }, 'No questions yet.'));
    main.appendChild(qCard);
    async function move(i, d) {
      const j = i + d; if (j < 0 || j >= questions.length) return;
      const ids = questions.map((q) => q.id); [ids[i], ids[j]] = [ids[j], ids[i]];
      await POST(`/api/admin/exams/${id}/reorder`, { order: ids }).catch(onError); refresh();
    }
  }

  /* ================= users ================= */
  async function usersPage() {
    const users = await GET('/api/admin/users');
    const q = h('input', { type: 'text', placeholder: 'Search users…', style: { maxWidth: '240px' } });
    const body = h('div');
    const draw = () => {
      clear(body);
      const term = q.value.toLowerCase();
      body.appendChild(table(['Username', 'Name', 'Email', 'Role', 'Status', 'Completed', 'Last login', ''],
        users.filter((u) => !term || `${u.username} ${u.display_name} ${u.email}`.toLowerCase().includes(term)).map((u) => h('tr', null,
          h('td', null, u.username), h('td', null, u.display_name), h('td', null, u.email),
          h('td', null, h('span', { class: 'badge ' + (u.role === 'admin' ? 'accent' : '') }, u.role)), h('td', null, u.active ? h('span', { class: 'badge ok' }, 'Active') : h('span', { class: 'badge bad' }, 'Disabled')),
          h('td', null, String(u.attempts)), h('td', null, fmtDate(u.last_login)),
          h('td', null, h('div', { class: 'row end' }, btn('Edit', () => userDialog(u)), u.id === user.id ? null : btn('Delete', async () => {
            if (await confirmDialog(`Delete user "${u.username}" and all of their attempts?`, { confirm: 'Delete', danger: true })) { await DEL(`/api/admin/users/${u.id}`).catch(onError); route(); }
          }, 'sm danger'))))), 'No users match.'));
    };
    q.addEventListener('input', draw);
    main.append(pageHead('Users', q, btn('⬆ Import CSV', importUsers, ''), h('button', { class: 'primary', onclick: () => userDialog(null) }, '+ New user')), body);
    draw();
  }
  function userDialog(u) {
    const f = {
      username: h('input', { type: 'text', value: u ? u.username : '', disabled: !!u, autocomplete: 'off' }), display: h('input', { type: 'text', value: u ? u.display_name : '' }),
      email: h('input', { type: 'email', value: u ? u.email : '' }), password: h('input', { type: 'password', autocomplete: 'new-password', placeholder: u ? 'Leave blank to keep the current password' : '' }),
      role: h('select', null, ['user', 'admin'].map((r) => h('option', { value: r, selected: u && u.role === r }, r === 'admin' ? 'Administrator' : 'Candidate'))),
      active: h('input', { type: 'checkbox', checked: u ? u.active : true }),
    };
    openDialog({
      title: u ? `Edit ${u.username}` : 'New user', width: '560px',
      body: h('div', null, h('div', { class: 'grid2' }, field('Username', f.username), field('Display name', f.display)), h('div', { class: 'grid2' }, field('Email', f.email), field(u ? 'Reset password' : 'Password', f.password)),
        h('div', { class: 'grid2' }, field('Role', f.role), h('div', { class: 'field' }, h('label', null, 'Account'), h('label', { class: 'inline' }, f.active, 'Active (can sign in)')))),
      buttons: [{ label: 'Cancel' }, { label: 'Save', primary: true, onClick: async () => {
        const body = { username: f.username.value, display_name: f.display.value, email: f.email.value, password: f.password.value, role: f.role.value, active: f.active.checked };
        if (u) await PUT(`/api/admin/users/${u.id}`, body); else await POST('/api/admin/users', body);
        toast('User saved'); route();
      } }],
    });
  }
  function importUsers() {
    const file = h('input', { type: 'file', accept: '.csv' });
    const out = h('div');
    openDialog({
      title: 'Import users from CSV', width: '620px',
      body: h('div', null, h('p', { class: 'small muted' }, 'Columns: ', h('code', null, 'username,password,display_name,email,role'), ' (role is "user" or "admin"; defaults to user). Existing usernames are skipped.'), field('CSV file', file), out),
      buttons: [{ label: 'Close' }, { label: 'Import', primary: true, keepOpen: true, onClick: async () => {
        if (!file.files[0]) throw new Error('Choose a CSV file');
        const fd = new FormData(); fd.append('file', file.files[0]);
        const r = await api('POST', '/api/admin/users/import', fd);
        clear(out); out.append(h('div', { class: 'alert ' + (r.errors.length ? 'warn' : 'ok') }, `Created ${r.created} user(s).`), r.errors.length ? h('div', { class: 'code' }, r.errors.map((e) => `Row ${e.row}: ${e.message}`).join('\n')) : null);
        route(); return false;
      } }],
    });
  }

  /* ================= assignments ================= */
  async function assignmentsPage() {
    const [exams, users] = await Promise.all([GET('/api/admin/exams'), GET('/api/admin/users')]);
    const examSel = h('select', { style: { maxWidth: '260px' } }, h('option', { value: '' }, 'All exams'), exams.map((e) => h('option', { value: e.id }, e.title)));
    const userSel = h('select', { style: { maxWidth: '220px' } }, h('option', { value: '' }, 'All users'), users.map((u) => h('option', { value: u.id }, u.username)));
    const body = h('div');
    async function draw() {
      const qs = new URLSearchParams(); if (examSel.value) qs.set('exam_id', examSel.value); if (userSel.value) qs.set('user_id', userSel.value);
      const rows = await GET('/api/admin/assignments?' + qs);
      clear(body);
      body.appendChild(table(['Exam', 'User', 'Attempts', 'Best score', 'Due', ''], rows.map((a) => h('tr', null,
        h('td', null, a.exam_title), h('td', null, `${a.display_name || a.username} (${a.username})`),
        h('td', null, a.attempts_allowed ? `${a.attempts_used} / ${a.attempts_allowed}` : `${a.attempts_used} / ∞`), h('td', null, a.best_score == null ? '-' : String(a.best_score)), h('td', null, a.due_at ? fmtDate(a.due_at) : '-'),
        h('td', null, h('div', { class: 'row end' }, btn('Edit', () => editAssignment(a)), btn('Remove', async () => { if (await confirmDialog(`Remove "${a.exam_title}" from ${a.username}? Their past attempts are kept.`, { confirm: 'Remove', danger: true })) { await DEL(`/api/admin/assignments/${a.id}`).catch(onError); draw(); } }, 'sm danger'))))),
      'No assignments match.'));
    }
    function editAssignment(a) {
      const att = h('input', { type: 'number', min: 0, value: a.attempts_allowed }); const due = h('input', { type: 'date', value: a.due_at ? a.due_at.slice(0, 10) : '' });
      openDialog({ title: `${a.exam_title} → ${a.username}`, width: '460px', body: h('div', null, field('Attempts allowed (0 = unlimited)', att), field('Due date (optional)', due)),
        buttons: [{ label: 'Cancel' }, { label: 'Save', primary: true, onClick: async () => { await PUT(`/api/admin/assignments/${a.id}`, { attempts_allowed: att.value, due_at: due.value ? due.value + 'T23:59:59' : null }); draw(); } }] });
    }
    function assignDialog() {
      const pickE = new Set(examSel.value ? [Number(examSel.value)] : []); const pickU = new Set(userSel.value ? [Number(userSel.value)] : []);
      const list = (items, picked, label, search) => {
        const box = h('div', { style: { maxHeight: '260px', overflow: 'auto', border: '1px solid var(--border)', borderRadius: '6px', padding: '6px 10px' } });
        const drawBox = () => { clear(box); items.filter((i) => !search.value || label(i).toLowerCase().includes(search.value.toLowerCase())).forEach((i) => box.appendChild(h('label', { class: 'inline', style: { display: 'flex', padding: '3px 0' } }, h('input', { type: 'checkbox', checked: picked.has(i.id), onchange: (e) => { e.target.checked ? picked.add(i.id) : picked.delete(i.id); } }), label(i)))); };
        search.addEventListener('input', drawBox); drawBox(); return box;
      };
      const sE = h('input', { type: 'text', placeholder: 'Filter exams…' }), sU = h('input', { type: 'text', placeholder: 'Filter users…' });
      const att = h('input', { type: 'number', min: 0, value: 0 }); const due = h('input', { type: 'date' });
      const candidates = users.filter((u) => u.active);
      openDialog({
        title: 'Assign exams to users', width: '900px',
        body: h('div', null, h('div', { class: 'grid2' },
          h('div', null, h('label', null, 'Exams'), sE, h('div', { style: { height: '6px' } }), list(exams, pickE, (e) => `${e.title} ${e.published ? '' : '(draft)'}`, sE)),
          h('div', null, h('label', null, 'Users'), sU, h('div', { style: { height: '6px' } }), list(candidates, pickU, (u) => `${u.username}${u.display_name ? ' - ' + u.display_name : ''}`, sU),
            h('div', { class: 'row', style: { marginTop: '6px' } }, btn('Select all users', () => { candidates.forEach((u) => pickU.add(u.id)); $$('input[type=checkbox]', sU.parentNode).forEach((c) => { c.checked = true; }); })))),
        h('div', { class: 'grid2', style: { marginTop: '14px' } }, field('Attempts allowed (0 = unlimited)', att), field('Due date (optional)', due))),
        buttons: [{ label: 'Cancel' }, { label: 'Assign', primary: true, onClick: async () => {
          const r = await POST('/api/admin/assignments', { exam_ids: [...pickE], user_ids: [...pickU], attempts_allowed: att.value, due_at: due.value ? due.value + 'T23:59:59' : null });
          toast(`${r.assigned} assignment(s) saved`); draw();
        } }],
      });
    }
    examSel.addEventListener('change', draw); userSel.addEventListener('change', draw);
    main.append(pageHead('Assignments', examSel, userSel, h('button', { class: 'primary', onclick: assignDialog }, '+ Assign exams')), body);
    await draw();
  }

  /* ================= results ================= */
  async function resultsPage() {
    const [exams, users] = await Promise.all([GET('/api/admin/exams'), GET('/api/admin/users')]);
    const examSel = h('select', { style: { maxWidth: '240px' } }, h('option', { value: '' }, 'All exams'), exams.map((e) => h('option', { value: e.id }, e.title)));
    const userSel = h('select', { style: { maxWidth: '200px' } }, h('option', { value: '' }, 'All users'), users.map((u) => h('option', { value: u.id }, u.username)));
    const body = h('div'); let rows = [];
    async function draw() {
      const qs = new URLSearchParams(); if (examSel.value) qs.set('exam_id', examSel.value); if (userSel.value) qs.set('user_id', userSel.value);
      rows = await GET('/api/admin/attempts?' + qs); clear(body);
      body.appendChild(table(['User', 'Exam', 'Score', 'Result', 'Started', 'Duration', ''], rows.map((a) => h('tr', null,
        h('td', null, a.display_name || a.username), h('td', null, a.exam_title), h('td', null, a.score == null ? '-' : `${a.score} / 1000`), h('td', null, verdictBadge(a)),
        h('td', null, fmtDate(a.started_at)), h('td', null, a.finished_at && a.started_at ? fmtDuration(a.finished_at - a.started_at) : '-'),
        h('td', null, h('div', { class: 'row end' }, btn('Details', () => showAttempt(a.id)), btn('Delete', async () => { if (await confirmDialog('Delete this attempt? This frees up an attempt for the user.', { confirm: 'Delete', danger: true })) { await DEL(`/api/admin/attempts/${a.id}`).catch(onError); draw(); } }, 'sm danger'))))), 'No attempts recorded yet.'));
    }
    const exportCsv = () => {
      const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
      const lines = [['username', 'name', 'exam', 'score', 'passing_score', 'result', 'started', 'finished'].join(',')]
        .concat(rows.map((a) => [a.username, a.display_name, a.exam_title, a.score, a.passing_score, a.status === 'completed' ? (a.passed ? 'PASS' : 'FAIL') : 'IN PROGRESS', a.started_at ? new Date(a.started_at).toISOString() : '', a.finished_at ? new Date(a.finished_at).toISOString() : ''].map(esc).join(',')));
      const url = URL.createObjectURL(new Blob([lines.join('\n')], { type: 'text/csv' }));
      const a = h('a', { href: url, download: 'examsim-results.csv' }); document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000);
    };
    examSel.addEventListener('change', draw); userSel.addEventListener('change', draw);
    main.append(pageHead('Results', examSel, userSel, btn('⬇ Export CSV', exportCsv, '')), body);
    await draw();
  }
  async function showAttempt(id) {
    const d = await GET(`/api/admin/attempts/${id}`).catch(onError); if (!d) return;
    const body = h('div');
    body.append(h('div', { class: 'row' }, h('b', null, d.user.display_name), h('span', { class: 'muted' }, `· ${d.exam_title} · ${fmtDate(d.finished_at || d.started_at)}`)));
    if (d.status === 'completed') {
      body.append(h('div', { class: 'row', style: { margin: '10px 0' } }, h('span', { class: 'badge ' + (d.passed ? 'ok' : 'bad') }, d.passed ? 'PASS' : 'FAIL'), h('b', { style: { fontSize: '1.4rem' } }, `${d.score} / 1000`), h('span', { class: 'muted' }, `(pass mark ${d.passing_score}) · answered ${d.answered}/${d.questionCount}`)),
        table(['Section', 'Questions', 'Fully correct', 'Score'], d.sections.map((s) => h('tr', null, h('td', null, s.name), h('td', null, String(s.count)), h('td', null, String(s.correct)), h('td', null, s.percent + '%')))));
      (d.review || []).forEach((q) => body.appendChild(h('div', { class: 'card', style: { marginTop: '12px' } },
        h('div', { class: 'row', style: { marginBottom: '8px' } }, h('b', null, `Q${q.number}`), h('span', { class: 'badge ' + (q.credit >= 1 ? 'ok' : q.credit > 0 ? 'warn' : 'bad') }, q.credit >= 1 ? 'Correct' : q.credit > 0 ? `Partial ${Math.round(q.credit * 100)}%` : q.answer == null ? 'Unanswered' : 'Incorrect'), q.section ? h('span', { class: 'badge' }, q.section) : null),
        QR.render(q, q.answer, { review: true }), q.explanation ? h('div', { class: 'small muted', style: { marginTop: '8px', whiteSpace: 'pre-wrap' } }, 'Explanation: ' + q.explanation) : null)));
    } else body.appendChild(h('div', { class: 'alert warn' }, 'This attempt is still in progress.'));
    openDialog({ title: 'Attempt details', body, width: '980px', buttons: [{ label: 'Close' }] });
  }

  /* ================= branding ================= */
  async function brandingPage() {
    const s = await GET('/api/admin/settings');
    const f = {
      site_name: h('input', { type: 'text', value: s.site_name }), tagline: h('input', { type: 'text', value: s.tagline }),
      login_message: h('textarea', { rows: 2 }), footer_text: h('input', { type: 'text', value: s.footer_text }),
      theme: h('select', null, ['light', 'dark'].map((t) => h('option', { value: t, selected: s.default_theme === t }, t === 'light' ? 'Light' : 'Dark'))),
      useCustom: h('input', { type: 'checkbox', checked: !!s.custom_accent }), accent: h('input', { type: 'color', value: s.custom_accent || '#0b6bcb' }),
      font: h('input', { type: 'number', min: 0.8, max: 1.5, step: 0.1, value: s.exam_font_scale }),
    };
    f.login_message.value = s.login_message;
    let palette = s.palette;
    const sw = h('div', { class: 'swatches' });
    const preview = () => { document.documentElement.setAttribute('data-palette', palette); if (f.useCustom.checked) document.documentElement.style.setProperty('--accent', f.accent.value); else document.documentElement.style.removeProperty('--accent'); };
    const drawSw = () => { clear(sw); s.palettes.forEach((p) => sw.appendChild(h('button', { type: 'button', class: 'swatch' + (p === palette && !f.useCustom.checked ? ' sel' : ''), 'data-palette': p, style: { background: 'var(--accent)' }, title: p, 'aria-label': p, onclick: () => { palette = p; f.useCustom.checked = false; drawSw(); preview(); } }))); };
    f.useCustom.addEventListener('change', () => { drawSw(); preview(); }); f.accent.addEventListener('input', () => { f.useCustom.checked = true; drawSw(); preview(); });
    drawSw();

    const logoBox = h('div');
    const drawLogo = (url) => {
      clear(logoBox);
      const file = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/gif,image/webp', onchange: async () => { if (!file.files[0]) return; const fd = new FormData(); fd.append('file', file.files[0]); try { const r = await api('POST', '/api/admin/logo', fd); toast('Logo updated'); drawLogo(r.url); } catch (e) { onError(e); } } });
      logoBox.append(url ? h('div', { class: 'logo-preview' }, h('img', { src: url, alt: 'Current logo' })) : h('div', { class: 'muted' }, 'No logo uploaded - the site name is shown instead.'),
        h('div', { class: 'row', style: { marginTop: '10px' } }, file, url ? btn('Remove logo', async () => { await DEL('/api/admin/logo').catch(onError); drawLogo(null); }, 'sm danger') : null),
        h('div', { class: 'small muted' }, 'PNG, JPEG, GIF or WebP. Transparent PNGs work best. Shown on the login page, headers and exam screens.'));
    };
    drawLogo(s.logo_url);

    main.append(h('h1', null, 'Branding & theme'),
      h('div', { class: 'card' }, h('h3', null, 'Logo'), logoBox),
      h('div', { class: 'card' }, h('h3', null, 'Text'),
        h('div', { class: 'grid2' }, field('Site name', f.site_name), field('Tagline (login page)', f.tagline)),
        field('Login page message (optional)', f.login_message), field('Footer text (optional)', f.footer_text)),
      h('div', { class: 'card' }, h('h3', null, 'Colours & theme'),
        field('Colour scheme', sw), h('div', { class: 'row', style: { marginBottom: '12px' } }, h('label', { class: 'inline' }, f.useCustom, 'Use custom accent colour'), f.accent),
        h('div', { class: 'grid3' }, field('Default theme', f.theme, 'Users can switch with the Theme button; their choice is remembered.'), field('Exam text size (0.8 - 1.5)', f.font, 'Candidates can also change it during the exam.'))),
      h('button', { class: 'primary', onclick: async () => {
        try {
          await PUT('/api/admin/settings', { site_name: f.site_name.value, tagline: f.tagline.value, login_message: f.login_message.value, footer_text: f.footer_text.value, default_theme: f.theme.value, palette, custom_accent: f.useCustom.checked ? f.accent.value : '', exam_font_scale: f.font.value });
          toast('Branding saved'); location.reload();
        } catch (e) { onError(e); }
      } }, 'Save branding'));
  }

  route();
})();
