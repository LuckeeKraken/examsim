'use strict';
const express = require('express');
const multer = require('multer');
const { parse } = require('csv-parse/sync');
const { db, hashPassword, getSettings, setSettings } = require('../db');
const { requireAdmin } = require('../auth');
const { normalizeQuestion } = require('../questions');
const { saveImage, mediaById, deleteIfOrphan } = require('../media');
const { parseCsvQuestions, CSV_TEMPLATE, exportExam, importExam } = require('../importers');
const { attemptDetail } = require('./attemptsCore');

const r = express.Router();
r.use(requireAdmin);

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 12 * 1024 * 1024, files: 300 } });
const bigUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 150 * 1024 * 1024, files: 1 } });
const bad = (msg, status = 400) => Object.assign(new Error(msg), { status });
const int = (v, d, min = 0, max = 1e9) => Math.min(max, Math.max(min, Math.round(Number(v)) || d));
const bool = (v) => (v === true || v === 1 || v === '1' || v === 'true' ? 1 : 0);
const PALETTES = ['pearson', 'navy', 'teal', 'green', 'purple', 'crimson', 'orange', 'slate'];

/* ================================ stats ================================ */
r.get('/stats', (_req, res) => {
  const c = (sql) => db.prepare(sql).get().c;
  const done = c("SELECT COUNT(*) c FROM attempts WHERE status='completed'");
  const passed = c("SELECT COUNT(*) c FROM attempts WHERE status='completed' AND passed=1");
  res.json({
    users: c("SELECT COUNT(*) c FROM users WHERE role='user'"),
    exams: c('SELECT COUNT(*) c FROM exams'),
    published: c('SELECT COUNT(*) c FROM exams WHERE published=1'),
    questions: c('SELECT COUNT(*) c FROM questions'),
    assignments: c('SELECT COUNT(*) c FROM assignments'),
    inProgress: c("SELECT COUNT(*) c FROM attempts WHERE status='in_progress'"),
    completed: done,
    passRate: done ? Math.round((passed / done) * 100) : null,
    recent: db.prepare(`SELECT a.id, a.score, a.passed, a.finished_at, u.username, u.display_name, e.title
      FROM attempts a JOIN users u ON u.id=a.user_id JOIN exams e ON e.id=a.exam_id
      WHERE a.status='completed' ORDER BY a.finished_at DESC LIMIT 8`).all(),
  });
});

/* ================================ users ================================ */
const userRow = (u) => ({ id: u.id, username: u.username, display_name: u.display_name, email: u.email, role: u.role, active: !!u.active, created_at: u.created_at, last_login: u.last_login, assignments: u.assignments, attempts: u.attempts });

r.get('/users', (_req, res) => {
  const rows = db.prepare(`SELECT u.*, (SELECT COUNT(*) FROM assignments WHERE user_id=u.id) assignments,
    (SELECT COUNT(*) FROM attempts WHERE user_id=u.id AND status='completed') attempts FROM users u ORDER BY u.role, u.username`).all();
  res.json(rows.map(userRow));
});

function checkUsername(name) {
  if (!/^[A-Za-z0-9._@-]{1,64}$/.test(name)) throw bad('Username may contain letters, numbers and . _ @ - (max 64)');
}

r.post('/users', (req, res) => {
  const b = req.body || {};
  const username = String(b.username || '').trim();
  checkUsername(username);
  if (String(b.password || '').length < 4) throw bad('Password must be at least 4 characters');
  try {
    const info = db.prepare('INSERT INTO users(username,password_hash,display_name,email,role,active) VALUES(?,?,?,?,?,?)')
      .run(username, hashPassword(String(b.password)), String(b.display_name || '').trim().slice(0, 100), String(b.email || '').trim().slice(0, 200),
        b.role === 'admin' ? 'admin' : 'user', b.active === false ? 0 : 1);
    res.json({ id: Number(info.lastInsertRowid) });
  } catch (e) {
    if (String(e.code).startsWith('SQLITE_CONSTRAINT')) throw bad(`Username "${username}" already exists`, 409);
    throw e;
  }
});

r.put('/users/:id', (req, res) => {
  const id = Number(req.params.id);
  const u = db.prepare('SELECT * FROM users WHERE id=?').get(id);
  if (!u) throw bad('User not found', 404);
  const b = req.body || {};
  const role = b.role === 'admin' ? 'admin' : 'user';
  const active = b.active === false ? 0 : 1;
  if (id === req.user.id && (role !== 'admin' || !active)) throw bad('You cannot demote or disable your own account');
  db.prepare('UPDATE users SET display_name=?, email=?, role=?, active=? WHERE id=?')
    .run(String(b.display_name ?? u.display_name).trim().slice(0, 100), String(b.email ?? u.email).trim().slice(0, 200), role, active, id);
  if (b.password) {
    if (String(b.password).length < 4) throw bad('Password must be at least 4 characters');
    db.prepare('UPDATE users SET password_hash=? WHERE id=?').run(hashPassword(String(b.password)), id);
    db.prepare('DELETE FROM sessions WHERE user_id=?').run(id);
  }
  if (!active) db.prepare('DELETE FROM sessions WHERE user_id=?').run(id);
  res.json({ ok: true });
});

r.delete('/users/:id', (req, res) => {
  const id = Number(req.params.id);
  if (id === req.user.id) throw bad('You cannot delete your own account');
  db.prepare('DELETE FROM users WHERE id=?').run(id);
  res.json({ ok: true });
});

/** CSV: username,password,display_name,email,role */
r.post('/users/import', upload.single('file'), (req, res) => {
  if (!req.file) throw bad('Choose a CSV file');
  let rows;
  try { rows = parse(req.file.buffer, { columns: (h) => h.map((x) => x.trim().toLowerCase().replace(/\s+/g, '_')), skip_empty_lines: true, bom: true, trim: true, relax_column_count: true }); }
  catch (e) { throw bad(`CSV could not be parsed: ${e.message}`); }
  const created = []; const errors = [];
  const ins = db.prepare('INSERT INTO users(username,password_hash,display_name,email,role) VALUES(?,?,?,?,?)');
  rows.forEach((row, i) => {
    try {
      const username = String(row.username || '').trim();
      checkUsername(username);
      if (String(row.password || '').length < 4) throw new Error('password must be at least 4 characters');
      ins.run(username, hashPassword(row.password), row.display_name || '', row.email || '', row.role === 'admin' ? 'admin' : 'user');
      created.push(username);
    } catch (e) {
      errors.push({ row: i + 2, message: String(e.code || '').startsWith('SQLITE_CONSTRAINT') ? 'username already exists' : e.message });
    }
  });
  res.json({ created: created.length, errors });
});

/* ================================ exams ================================ */
function examInput(b) {
  const title = String(b.title || '').trim();
  if (!title) throw bad('Exam title is required');
  return {
    title: title.slice(0, 200), code: String(b.code || '').trim().slice(0, 50),
    description: String(b.description || '').slice(0, 5000), instructions: String(b.instructions || '').slice(0, 10000),
    duration_minutes: int(b.duration_minutes, 60, 0, 1440), passing_score: int(b.passing_score, 700, 0, 1000),
    question_limit: int(b.question_limit, 0, 0, 10000),
    shuffle_questions: bool(b.shuffle_questions), shuffle_options: bool(b.shuffle_options), partial_credit: bool(b.partial_credit),
    show_score: bool(b.show_score), allow_review: bool(b.allow_review), published: bool(b.published),
  };
}

r.get('/exams', (_req, res) => {
  res.json(db.prepare(`SELECT e.*,
    (SELECT COUNT(*) FROM questions WHERE exam_id=e.id) question_count,
    (SELECT COALESCE(SUM(weight),0) FROM questions WHERE exam_id=e.id) total_weight,
    (SELECT COUNT(*) FROM assignments WHERE exam_id=e.id) assigned,
    (SELECT COUNT(*) FROM attempts WHERE exam_id=e.id AND status='completed') attempts
    FROM exams e ORDER BY e.title`).all());
});

r.post('/exams', (req, res) => {
  const v = examInput(req.body || {});
  const info = db.prepare(`INSERT INTO exams(title,code,description,instructions,duration_minutes,passing_score,question_limit,shuffle_questions,shuffle_options,partial_credit,show_score,allow_review,published)
    VALUES(@title,@code,@description,@instructions,@duration_minutes,@passing_score,@question_limit,@shuffle_questions,@shuffle_options,@partial_credit,@show_score,@allow_review,@published)`).run(v);
  res.json({ id: Number(info.lastInsertRowid) });
});

function questionOut(q) {
  const m = q.media_id ? mediaById(q.media_id) : null;
  return { id: q.id, position: q.position, type: q.type, text: q.text, section: q.section, weight: q.weight, explanation: q.explanation,
    media_id: q.media_id, image_url: m ? `/media/${m.filename}` : null, config: JSON.parse(q.config) };
}

r.get('/exams/:id', (req, res) => {
  const exam = db.prepare('SELECT * FROM exams WHERE id=?').get(req.params.id);
  if (!exam) throw bad('Exam not found', 404);
  const qs = db.prepare('SELECT * FROM questions WHERE exam_id=? ORDER BY position, id').all(exam.id).map(questionOut);
  res.json({ exam, questions: qs });
});

r.put('/exams/:id', (req, res) => {
  const v = examInput(req.body || {});
  const info = db.prepare(`UPDATE exams SET title=@title,code=@code,description=@description,instructions=@instructions,duration_minutes=@duration_minutes,
    passing_score=@passing_score,question_limit=@question_limit,shuffle_questions=@shuffle_questions,shuffle_options=@shuffle_options,partial_credit=@partial_credit,
    show_score=@show_score,allow_review=@allow_review,published=@published,updated_at=datetime('now') WHERE id=@id`).run({ ...v, id: Number(req.params.id) });
  if (!info.changes) throw bad('Exam not found', 404);
  res.json({ ok: true });
});

r.delete('/exams/:id', (req, res) => {
  const media = db.prepare('SELECT DISTINCT media_id FROM questions WHERE exam_id=? AND media_id IS NOT NULL').all(req.params.id);
  db.prepare('DELETE FROM exams WHERE id=?').run(req.params.id);
  media.forEach((m) => deleteIfOrphan(m.media_id));
  res.json({ ok: true });
});

r.post('/exams/:id/duplicate', (req, res) => {
  const id = db.transaction(() => {
    const e = db.prepare('SELECT * FROM exams WHERE id=?').get(req.params.id);
    if (!e) throw bad('Exam not found', 404);
    const v = { ...e, title: `${e.title} (copy)`, published: 0 };
    const info = db.prepare(`INSERT INTO exams(title,code,description,instructions,duration_minutes,passing_score,question_limit,shuffle_questions,shuffle_options,partial_credit,show_score,allow_review,published)
      VALUES(@title,@code,@description,@instructions,@duration_minutes,@passing_score,@question_limit,@shuffle_questions,@shuffle_options,@partial_credit,@show_score,@allow_review,@published)`).run(v);
    db.prepare(`INSERT INTO questions(exam_id,position,type,text,section,weight,explanation,media_id,config)
      SELECT ?,position,type,text,section,weight,explanation,media_id,config FROM questions WHERE exam_id=?`).run(info.lastInsertRowid, e.id);
    return Number(info.lastInsertRowid);
  })();
  res.json({ id });
});

/* ---- questions ---- */
function prepareQuestion(body) {
  const q = normalizeQuestion(body || {});
  let media_id = body.media_id ? Number(body.media_id) : null;
  if (media_id && !mediaById(media_id)) throw bad('Image not found - upload it again');
  if (q.type === 'hotspot' && !media_id) throw bad('Hotspot questions need an image');
  return { ...q, media_id };
}

r.post('/exams/:id/questions', (req, res) => {
  if (!db.prepare('SELECT 1 FROM exams WHERE id=?').get(req.params.id)) throw bad('Exam not found', 404);
  const q = prepareQuestion(req.body);
  const pos = db.prepare('SELECT COALESCE(MAX(position),0)+1 p FROM questions WHERE exam_id=?').get(req.params.id).p;
  const info = db.prepare('INSERT INTO questions(exam_id,position,type,text,section,weight,explanation,media_id,config) VALUES(?,?,?,?,?,?,?,?,?)')
    .run(req.params.id, pos, q.type, q.text, q.section, q.weight, q.explanation, q.media_id, JSON.stringify(q.config));
  db.prepare("UPDATE exams SET updated_at=datetime('now') WHERE id=?").run(req.params.id);
  res.json({ id: Number(info.lastInsertRowid) });
});

r.put('/questions/:id', (req, res) => {
  const old = db.prepare('SELECT * FROM questions WHERE id=?').get(req.params.id);
  if (!old) throw bad('Question not found', 404);
  const q = prepareQuestion(req.body);
  db.prepare('UPDATE questions SET type=?,text=?,section=?,weight=?,explanation=?,media_id=?,config=? WHERE id=?')
    .run(q.type, q.text, q.section, q.weight, q.explanation, q.media_id, JSON.stringify(q.config), old.id);
  db.prepare("UPDATE exams SET updated_at=datetime('now') WHERE id=?").run(old.exam_id);
  if (old.media_id !== q.media_id) deleteIfOrphan(old.media_id);
  res.json({ ok: true });
});

r.delete('/questions/:id', (req, res) => {
  const old = db.prepare('SELECT * FROM questions WHERE id=?').get(req.params.id);
  if (!old) throw bad('Question not found', 404);
  db.prepare('DELETE FROM questions WHERE id=?').run(old.id);
  deleteIfOrphan(old.media_id);
  res.json({ ok: true });
});

r.post('/exams/:id/reorder', (req, res) => {
  const order = Array.isArray(req.body && req.body.order) ? req.body.order.map(Number) : [];
  const upd = db.prepare('UPDATE questions SET position=? WHERE id=? AND exam_id=?');
  db.transaction(() => order.forEach((qid, i) => upd.run(i + 1, qid, req.params.id)))();
  res.json({ ok: true });
});

/* ---- images ---- */
r.post('/media', upload.single('file'), (req, res) => {
  if (!req.file) throw bad('Choose an image to upload');
  const m = saveImage(req.file.buffer, req.file.originalname, false);
  res.json({ id: m.id, url: m.url });
});

/* ---- CSV import ---- */
r.get('/csv-template', (_req, res) => {
  res.setHeader('Content-Type', 'text/csv');
  res.setHeader('Content-Disposition', 'attachment; filename="examsim-question-template.csv"');
  res.send(CSV_TEMPLATE);
});

r.post('/exams/:id/import-csv', upload.fields([{ name: 'csv', maxCount: 1 }, { name: 'images', maxCount: 250 }]), (req, res) => {
  const exam = db.prepare('SELECT * FROM exams WHERE id=?').get(req.params.id);
  if (!exam) throw bad('Exam not found', 404);
  const csv = req.files && req.files.csv && req.files.csv[0];
  if (!csv) throw bad('Choose a CSV file');
  const dry = req.body.dry_run === 'true';
  const replace = req.body.replace === 'true';
  const files = (req.files.images || []);

  // Only store uploaded images when we're really importing; validate them either way.
  const imageByName = new Map();
  const imageErrors = [];
  if (dry) {
    files.forEach((f) => imageByName.set(f.originalname.toLowerCase(), -1));
  }
  const result = db.transaction(() => {
    if (!dry) {
      for (const f of files) {
        try { imageByName.set(f.originalname.toLowerCase(), saveImage(f.buffer, f.originalname).id); }
        catch (e) { imageErrors.push({ row: 0, message: e.message }); }
      }
    }
    const { questions, errors } = parseCsvQuestions(csv.buffer, imageByName);
    const all = [...imageErrors, ...errors];
    if (dry) return { questions: questions.length, errors: all, preview: questions.slice(0, 5).map((q) => ({ type: q.type, text: q.text, weight: q.weight })) };
    if (replace && questions.length) {
      const olds = db.prepare('SELECT media_id FROM questions WHERE exam_id=? AND media_id IS NOT NULL').all(exam.id);
      db.prepare('DELETE FROM questions WHERE exam_id=?').run(exam.id);
      olds.forEach((o) => deleteIfOrphan(o.media_id));
    }
    let pos = db.prepare('SELECT COALESCE(MAX(position),0) p FROM questions WHERE exam_id=?').get(exam.id).p;
    const ins = db.prepare('INSERT INTO questions(exam_id,position,type,text,section,weight,explanation,media_id,config) VALUES(?,?,?,?,?,?,?,?,?)');
    for (const q of questions) ins.run(exam.id, ++pos, q.type, q.text, q.section, q.weight, q.explanation, q.media_id, JSON.stringify(q.config));
    // drop images that ended up unused
    for (const id of imageByName.values()) deleteIfOrphan(id);
    return { imported: questions.length, errors: all };
  })();
  res.json(result);
});

/* ---- JSON export / import ---- */
r.get('/exams/:id/export', (req, res) => {
  const doc = exportExam(Number(req.params.id));
  if (!doc) throw bad('Exam not found', 404);
  const name = (doc.exam.title || 'exam').replace(/[^\w.-]+/g, '_').slice(0, 60);
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Content-Disposition', `attachment; filename="${name}.examsim.json"`);
  res.send(JSON.stringify(doc));
});

r.post('/exams-import', bigUpload.single('file'), (req, res) => {
  if (!req.file) throw bad('Choose an .examsim.json file');
  let doc;
  try { doc = JSON.parse(req.file.buffer.toString('utf8')); } catch { throw bad('File is not valid JSON'); }
  res.json({ id: importExam(doc) });
});

/* ============================== assignments ============================== */
r.get('/assignments', (req, res) => {
  const where = []; const args = [];
  if (req.query.exam_id) { where.push('a.exam_id=?'); args.push(Number(req.query.exam_id)); }
  if (req.query.user_id) { where.push('a.user_id=?'); args.push(Number(req.query.user_id)); }
  res.json(db.prepare(`SELECT a.*, u.username, u.display_name, e.title exam_title,
    (SELECT COUNT(*) FROM attempts t WHERE t.user_id=a.user_id AND t.exam_id=a.exam_id AND t.status IN ('in_progress','completed')) attempts_used,
    (SELECT MAX(score) FROM attempts t WHERE t.user_id=a.user_id AND t.exam_id=a.exam_id AND t.status='completed') best_score
    FROM assignments a JOIN users u ON u.id=a.user_id JOIN exams e ON e.id=a.exam_id
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY e.title, u.username`).all(...args));
});

r.post('/assignments', (req, res) => {
  const b = req.body || {};
  const userIds = (Array.isArray(b.user_ids) ? b.user_ids : []).map(Number).filter(Boolean);
  const examIds = (Array.isArray(b.exam_ids) ? b.exam_ids : []).map(Number).filter(Boolean);
  if (!userIds.length || !examIds.length) throw bad('Choose at least one user and one exam');
  const attempts = int(b.attempts_allowed, 0, 0, 1000);
  const due = b.due_at ? String(b.due_at).slice(0, 25) : null;
  const up = db.prepare(`INSERT INTO assignments(user_id,exam_id,attempts_allowed,due_at) VALUES(?,?,?,?)
    ON CONFLICT(user_id,exam_id) DO UPDATE SET attempts_allowed=excluded.attempts_allowed, due_at=excluded.due_at`);
  let n = 0;
  db.transaction(() => { for (const u of userIds) for (const e of examIds) { up.run(u, e, attempts, due); n++; } })();
  res.json({ assigned: n });
});

r.put('/assignments/:id', (req, res) => {
  const b = req.body || {};
  db.prepare('UPDATE assignments SET attempts_allowed=?, due_at=? WHERE id=?')
    .run(int(b.attempts_allowed, 0, 0, 1000), b.due_at ? String(b.due_at).slice(0, 25) : null, req.params.id);
  res.json({ ok: true });
});

r.delete('/assignments/:id', (req, res) => {
  db.prepare('DELETE FROM assignments WHERE id=?').run(req.params.id);
  res.json({ ok: true });
});

/* ================================ results ================================ */
r.get('/attempts', (req, res) => {
  const where = ["a.status != 'pending'"]; const args = [];
  if (req.query.exam_id) { where.push('a.exam_id=?'); args.push(Number(req.query.exam_id)); }
  if (req.query.user_id) { where.push('a.user_id=?'); args.push(Number(req.query.user_id)); }
  if (req.query.status) { where.push('a.status=?'); args.push(String(req.query.status)); }
  res.json(db.prepare(`SELECT a.id,a.status,a.score,a.passed,a.started_at,a.finished_at,a.user_id,a.exam_id,u.username,u.display_name,e.title exam_title,e.passing_score
    FROM attempts a JOIN users u ON u.id=a.user_id JOIN exams e ON e.id=a.exam_id
    WHERE ${where.join(' AND ')} ORDER BY COALESCE(a.finished_at,a.started_at) DESC LIMIT 2000`).all(...args));
});

r.get('/attempts/:id', (req, res) => {
  const d = attemptDetail(Number(req.params.id), { admin: true });
  if (!d) throw bad('Attempt not found', 404);
  res.json(d);
});

r.delete('/attempts/:id', (req, res) => {
  db.prepare('DELETE FROM attempts WHERE id=?').run(req.params.id);
  res.json({ ok: true });
});

/* ================================ branding ================================ */
r.get('/settings', (_req, res) => {
  const s = getSettings();
  const logo = s.logo_media_id ? mediaById(Number(s.logo_media_id)) : null;
  res.json({ ...s, logo_url: logo ? `/media/${logo.filename}` : null, palettes: PALETTES });
});

r.put('/settings', (req, res) => {
  const b = req.body || {};
  const out = {};
  for (const k of ['site_name', 'tagline', 'login_message', 'footer_text']) if (k in b) out[k] = String(b[k]).slice(0, 500);
  if ('default_theme' in b) out.default_theme = b.default_theme === 'dark' ? 'dark' : 'light';
  if ('palette' in b) out.palette = PALETTES.includes(b.palette) ? b.palette : 'pearson';
  if ('custom_accent' in b) {
    const v = String(b.custom_accent || '').trim();
    if (v && !/^#[0-9a-fA-F]{6}$/.test(v)) throw bad('Accent colour must look like #1a73e8');
    out.custom_accent = v;
  }
  if ('exam_font_scale' in b) out.exam_font_scale = String(Math.min(1.5, Math.max(0.8, Number(b.exam_font_scale) || 1)));
  if (out.site_name !== undefined && !out.site_name.trim()) out.site_name = 'ExamSim';
  setSettings(out);
  res.json({ ok: true });
});

r.post('/logo', upload.single('file'), (req, res) => {
  if (!req.file) throw bad('Choose a logo image');
  const old = Number(getSettings().logo_media_id) || null;
  const m = saveImage(req.file.buffer, req.file.originalname, true);
  setSettings({ logo_media_id: String(m.id) });
  deleteIfOrphan(old);
  res.json({ url: m.url });
});

r.delete('/logo', (_req, res) => {
  const old = Number(getSettings().logo_media_id) || null;
  setSettings({ logo_media_id: '' });
  deleteIfOrphan(old);
  res.json({ ok: true });
});

module.exports = r;
