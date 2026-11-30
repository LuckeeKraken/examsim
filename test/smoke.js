'use strict';
/* End-to-end API smoke test: spawns the server on a temp data dir and exercises the main flows. Run: npm test */
const { spawn } = require('child_process');
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Database = require('better-sqlite3');

const PORT = 3200 + Math.floor(Math.random() * 500);
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'examsim-test-'));
const BASE = `http://127.0.0.1:${PORT}`;
// smallest valid PNG (1x1)
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

function client() {
  let cookie = '';
  const call = async (method, url, body, raw) => {
    const headers = { cookie };
    let payload;
    if (body instanceof FormData) payload = body;
    else if (body !== undefined) { headers['content-type'] = 'application/json'; payload = JSON.stringify(body); }
    const res = await fetch(BASE + url, { method, headers, body: payload });
    const sc = res.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
    const text = await res.text();
    let json = null; try { json = JSON.parse(text); } catch { /* not json */ }
    return raw ? { status: res.status, text, json } : { status: res.status, ...json, json };
  };
  return call;
}

async function main() {
  const srv = spawn('node', [path.join(__dirname, '..', 'server', 'index.js')], { env: { ...process.env, PORT, DATA_DIR: DATA }, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = ''; srv.stdout.on('data', (d) => { log += d; }); srv.stderr.on('data', (d) => { log += d; });
  try {
    for (let i = 0; i < 50; i++) { try { await fetch(BASE + '/api/public/settings'); break; } catch { await new Promise((r) => setTimeout(r, 100)); } }
    const ok = (name) => console.log('  ✓', name);

    const admin = client();
    assert.strictEqual((await admin('POST', '/api/auth/login', { username: 'admin', password: 'nope' })).status, 401); ok('bad login rejected');
    const login = await admin('POST', '/api/auth/login', { username: 'admin', password: 'admin' });
    assert.strictEqual(login.user.role, 'admin'); assert.ok(login.user.default_password); ok('default admin/admin login');

    // users
    assert.ok((await admin('POST', '/api/admin/users', { username: 'bob', password: 'secret1', display_name: 'Bob' })).id); ok('create user');
    assert.strictEqual((await admin('POST', '/api/admin/users', { username: 'BOB', password: 'secret1' })).status, 409); ok('duplicate username (case-insens) rejected');

    // exam + CSV import (6 options, multi, tf, ordering, dragdrop, bad row)
    const exam = await admin('POST', '/api/admin/exams', { title: 'Test Exam', duration_minutes: 30, passing_score: 700, published: true, allow_review: true, show_score: true });
    const csv = [
      'type,question,weight,section,correct,option_a,option_b,option_c,option_d,option_e,option_f,pairs,distractors',
      'single,Q1 six options,1,Net,F,a,b,c,d,e,f,,',
      'multiple,Q2 pick two,2,Net,"A,C",a,b,c,d,,,,',
      'truefalse,Q3 tf,1,Sec,True,,,,,,,,',
      'ordering,Q4 order,1,Sec,,first,second,third,,,,,',
      'dragdrop,Q5 match,2,Sec,,,,,,,,"22 => SSH|53 => DNS","25"',
      'single,Q6 broken,1,Sec,Z,a,b,,,,,,',
    ].join('\n');
    const fd = new FormData(); fd.append('csv', new Blob([csv]), 'q.csv'); fd.append('dry_run', 'false'); fd.append('replace', 'false');
    const imp = await admin('POST', `/api/admin/exams/${exam.id}/import-csv`, fd);
    assert.strictEqual(imp.imported, 5); assert.strictEqual(imp.errors.length, 1); assert.strictEqual(imp.errors[0].row, 7); ok('CSV import: 5 imported, bad row reported');

    // hotspot with image upload
    const mfd = new FormData(); mfd.append('file', new Blob([PNG], { type: 'image/png' }), 'x.png');
    const media = await admin('POST', '/api/admin/media', mfd); assert.ok(media.id);
    const bad = new FormData(); bad.append('file', new Blob([Buffer.from('<svg onload=alert(1)>')], { type: 'image/png' }), 'x.png');
    assert.strictEqual((await admin('POST', '/api/admin/media', bad)).status, 400); ok('non-image upload rejected by magic bytes');
    const hs = await admin('POST', `/api/admin/exams/${exam.id}/questions`, { type: 'hotspot', text: 'Click the box', weight: 1, section: 'Sec', media_id: media.id,
      config: { clicks: 1, regions: [{ shape: 'rect', x: 10, y: 10, w: 30, h: 30, correct: true }, { shape: 'ellipse', x: 60, y: 60, w: 20, h: 20, correct: false }] } });
    assert.ok(hs.id); ok('hotspot question created');
    const full = await admin('GET', `/api/admin/exams/${exam.id}`);
    assert.strictEqual(full.questions.length, 6);

    // assign + candidate flow
    const bob = client();
    await bob('POST', '/api/auth/login', { username: 'bob', password: 'secret1' });
    assert.strictEqual((await bob('GET', '/api/admin/users')).status, 403); ok('candidate blocked from admin API');
    assert.strictEqual((await bob('GET', '/api/my/exams')).json.length, 0); ok('unassigned exam hidden');
    const users = await admin('GET', '/api/admin/users'); const bobId = users.json.find((u) => u.username === 'bob').id;
    await admin('POST', '/api/admin/assignments', { user_ids: [bobId], exam_ids: [exam.id], attempts_allowed: 2 });
    const mine = (await bob('GET', '/api/my/exams')).json; assert.strictEqual(mine.length, 1); assert.strictEqual(mine[0].question_count, 6); ok('assigned exam visible');

    const start = await bob('POST', `/api/exams/${exam.id}/start`);
    const pre = await bob('GET', `/api/attempts/${start.attempt_id}`); assert.strictEqual(pre.status, 'pending'); assert.ok(!pre.questions); ok('questions hidden before Begin');
    await bob('POST', `/api/attempts/${start.attempt_id}/begin`);
    const att = await bob('GET', `/api/attempts/${start.attempt_id}`);
    assert.strictEqual(att.questions.length, 6);
    const raw = JSON.stringify(att);
    assert.ok(!/"correct"|"answer"/.test(raw), 'answers must not leak to the client'); ok('no correct answers leaked to client');
    assert.ok(att.remaining > 1700 && att.remaining <= 1800); ok('timer set by server');

    // answer everything correctly, using the admin copy as the key
    const key = full.questions;
    const find = (t) => key.find((q) => q.text.startsWith(t));
    const cq = (t) => att.questions.find((q) => q.text.startsWith(t));
    const put = (qid, answer) => bob('PUT', `/api/attempts/${start.attempt_id}/answer`, { qid, answer });
    const q1 = find('Q1'), q2 = find('Q2'), q3 = find('Q3'), q4 = find('Q4'), q5 = find('Q5'), q6 = key.find((q) => q.type === 'hotspot');
    await put(q1.id, q1.config.options.find((o) => o.correct).id);
    await put(q2.id, q2.config.options.filter((o) => o.correct).map((o) => o.id));
    await put(q3.id, q3.config.options.find((o) => o.correct).id);
    await put(q4.id, q4.config.items.map((i) => i.id));
    await put(q5.id, Object.fromEntries(q5.config.targets.map((t) => [t.id, t.answer])));
    await put(q6.id, [{ x: 20, y: 20 }]);
    await bob('PUT', `/api/attempts/${start.attempt_id}/answer`, { qid: q3.id, flagged: true });
    // junk answers are sanitised, not stored
    const junk = await put(q1.id, { evil: true }); assert.strictEqual(junk.status, 200);
    await put(q1.id, q1.config.options.find((o) => o.correct).id);
    await bob('POST', `/api/attempts/${start.attempt_id}/submit`);
    const res = await bob('GET', `/api/attempts/${start.attempt_id}/result`);
    assert.strictEqual(res.score, 1000); assert.ok(res.passed); assert.strictEqual(res.review.length, 6); ok('perfect paper scores 1000 and passes');
    assert.strictEqual((await put(q1.id, 'x')).completed, true); ok('cannot change answers after submit');

    // second attempt: only Q1 (weight 1) + Q3 (weight 1) correct, others blank => weights respected
    const s2 = await bob('POST', `/api/exams/${exam.id}/start`); await bob('POST', `/api/attempts/${s2.attempt_id}/begin`);
    const att2 = await bob('GET', `/api/attempts/${s2.attempt_id}`);
    await bob('PUT', `/api/attempts/${s2.attempt_id}/answer`, { qid: q1.id, answer: q1.config.options.find((o) => o.correct).id });
    await bob('PUT', `/api/attempts/${s2.attempt_id}/answer`, { qid: q3.id, answer: q3.config.options.find((o) => o.correct).id });
    await bob('POST', `/api/attempts/${s2.attempt_id}/submit`);
    const r2 = await bob('GET', `/api/attempts/${s2.attempt_id}/result`);
    // weights: 1+2+1+1+2+1 = 8; earned 2 -> 250
    assert.strictEqual(r2.score, 250); assert.ok(!r2.passed); ok('weighted scoring (2/8 weight => 250/1000)');
    assert.strictEqual((await bob('POST', `/api/exams/${exam.id}/start`)).status, 403); ok('attempt limit enforced');

    // timer expiry auto-submits
    await admin('PUT', `/api/admin/assignments/${(await admin('GET', '/api/admin/assignments')).json[0].id}`, { attempts_allowed: 0 });
    const s3 = await bob('POST', `/api/exams/${exam.id}/start`); await bob('POST', `/api/attempts/${s3.attempt_id}/begin`);
    const dbh = new Database(path.join(DATA, 'examsim.db'));
    dbh.prepare('UPDATE attempts SET expires_at=? WHERE id=?').run(Date.now() - 60000, s3.attempt_id); dbh.close();
    const exp = await bob('GET', `/api/attempts/${s3.attempt_id}`); assert.strictEqual(exp.status, 'completed'); ok('expired attempt auto-submitted');

    // admin sees results
    const attempts = (await admin('GET', '/api/admin/attempts')).json; assert.strictEqual(attempts.length, 3);
    assert.ok((await admin('GET', `/api/admin/attempts/${start.attempt_id}`)).review.length === 6); ok('admin results + review');

    // export / import round trip incl. image
    const ex = await admin('GET', `/api/admin/exams/${exam.id}/export`, undefined, true);
    const doc = JSON.parse(ex.text); assert.strictEqual(doc.format, 'examsim/1'); assert.strictEqual(Object.keys(doc.media).length, 1);
    const ifd = new FormData(); ifd.append('file', new Blob([ex.text]), 'e.json');
    const imported = await admin('POST', '/api/admin/exams-import', ifd); assert.ok(imported.id);
    assert.strictEqual((await admin('GET', `/api/admin/exams/${imported.id}`)).questions.length, 6); ok('JSON export/import round trip');

    // media access control
    const url = full.questions.find((q) => q.type === 'hotspot').image_url;
    assert.strictEqual((await client()('GET', url, undefined, true)).status, 401); ok('question images require a session');

    // branding + public logo
    const lfd = new FormData(); lfd.append('file', new Blob([PNG], { type: 'image/png' }), 'logo.png');
    const logo = await admin('POST', '/api/admin/logo', lfd);
    assert.strictEqual((await client()('GET', logo.url, undefined, true)).status, 200); ok('logo is public');
    await admin('PUT', '/api/admin/settings', { site_name: 'Acme Academy', palette: 'teal', default_theme: 'dark' });
    const pub = await client()('GET', '/api/public/settings'); assert.strictEqual(pub.site_name, 'Acme Academy'); assert.ok(pub.logo_url); ok('branding settings');

    // cross-origin write blocked
    const xo = await fetch(BASE + '/api/auth/logout', { method: 'POST', headers: { origin: 'http://evil.example' } }); assert.strictEqual(xo.status, 403); ok('cross-origin POST blocked');

    console.log('\nAll smoke tests passed.');
  } catch (e) {
    console.error('\nFAILED:', e); console.error('--- server log ---\n' + log); process.exitCode = 1;
  } finally { srv.kill(); fs.rmSync(DATA, { recursive: true, force: true }); }
}
main();
