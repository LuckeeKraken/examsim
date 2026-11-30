'use strict';
/** Exam-taker endpoints: my exams, start/resume, autosave, submit, results. */
const express = require('express');
const { db } = require('../db');
const { requireUser } = require('../auth');
const { snapshotQuestion, clientQuestion, sanitizeAnswer, shuffle } = require('../questions');
const { finalize, expireIfNeeded, attemptDetail } = require('./attemptsCore');

const r = express.Router();
r.use(requireUser);
const bad = (msg, status = 400) => Object.assign(new Error(msg), { status });

function effectiveCount(exam, total) {
  return exam.question_limit > 0 ? Math.min(exam.question_limit, total) : total;
}

r.get('/my/exams', (req, res) => {
  const isAdmin = req.user.role === 'admin';
  const rows = isAdmin
    ? db.prepare(`SELECT e.*, a.id assignment_id, a.attempts_allowed, a.due_at FROM exams e
        LEFT JOIN assignments a ON a.exam_id=e.id AND a.user_id=? ORDER BY e.title`).all(req.user.id)
    : db.prepare(`SELECT e.*, a.id assignment_id, a.attempts_allowed, a.due_at FROM assignments a
        JOIN exams e ON e.id=a.exam_id WHERE a.user_id=? AND e.published=1 ORDER BY e.title`).all(req.user.id);
  const out = rows.map((e) => {
    const qcount = db.prepare('SELECT COUNT(*) c FROM questions WHERE exam_id=?').get(e.id).c;
    const used = db.prepare("SELECT COUNT(*) c FROM attempts WHERE user_id=? AND exam_id=? AND status IN ('in_progress','completed')").get(req.user.id, e.id).c;
    let open = db.prepare("SELECT * FROM attempts WHERE user_id=? AND exam_id=? AND status IN ('pending','in_progress') ORDER BY id DESC LIMIT 1").get(req.user.id, e.id);
    open = expireIfNeeded(open);
    if (open && open.status === 'completed') open = null;
    const last = db.prepare("SELECT id, score, passed, finished_at FROM attempts WHERE user_id=? AND exam_id=? AND status='completed' ORDER BY id DESC LIMIT 1").get(req.user.id, e.id);
    const best = db.prepare("SELECT MAX(score) s FROM attempts WHERE user_id=? AND exam_id=? AND status='completed'").get(req.user.id, e.id).s;
    const allowed = e.attempts_allowed || 0;
    const overdue = !!(e.due_at && new Date(e.due_at).getTime() < Date.now());
    return {
      id: e.id, title: e.title, code: e.code, description: e.description, duration_minutes: e.duration_minutes,
      passing_score: e.passing_score, question_count: effectiveCount(e, qcount), published: !!e.published,
      assigned: !!e.assignment_id, attempts_allowed: allowed, attempts_used: used, due_at: e.due_at, overdue,
      open_attempt: open ? { id: open.id, status: open.status } : null,
      last, best_score: best, show_score: !!e.show_score,
      can_start: qcount > 0 && (!!open || ((allowed === 0 || used < allowed) && !overdue)),
    };
  });
  res.json(out);
});

r.get('/my/attempts', (req, res) => {
  res.json(db.prepare(`SELECT a.id, a.score, a.passed, a.finished_at, e.title exam_title, e.passing_score,
      json_extract(a.snapshot,'$.exam.show_score') show_score
    FROM attempts a JOIN exams e ON e.id=a.exam_id WHERE a.user_id=? AND a.status='completed' ORDER BY a.finished_at DESC LIMIT 200`).all(req.user.id)
    .map((x) => (x.show_score ? x : { ...x, score: null, passed: null })));
});

r.post('/exams/:id/start', (req, res) => {
  const exam = db.prepare('SELECT * FROM exams WHERE id=?').get(req.params.id);
  if (!exam) throw bad('Exam not found', 404);
  const isAdmin = req.user.role === 'admin';
  const asg = db.prepare('SELECT * FROM assignments WHERE user_id=? AND exam_id=?').get(req.user.id, exam.id);
  if (!isAdmin && (!asg || !exam.published)) throw bad('This exam is not assigned to you', 403);

  let open = db.prepare("SELECT * FROM attempts WHERE user_id=? AND exam_id=? AND status IN ('pending','in_progress') ORDER BY id DESC LIMIT 1").get(req.user.id, exam.id);
  open = expireIfNeeded(open);
  if (open && open.status !== 'completed') return res.json({ attempt_id: open.id });

  const allowed = asg ? asg.attempts_allowed : 0;
  const used = db.prepare("SELECT COUNT(*) c FROM attempts WHERE user_id=? AND exam_id=? AND status IN ('in_progress','completed')").get(req.user.id, exam.id).c;
  if (allowed && used >= allowed) throw bad('You have used all of your attempts for this exam', 403);
  if (asg && asg.due_at && new Date(asg.due_at).getTime() < Date.now() && !isAdmin) throw bad('The due date for this exam has passed', 403);

  let qs = db.prepare(`SELECT q.*, m.filename FROM questions q LEFT JOIN media m ON m.id=q.media_id WHERE q.exam_id=? ORDER BY q.position, q.id`).all(exam.id);
  if (!qs.length) throw bad('This exam has no questions yet');
  if (exam.question_limit > 0 && exam.question_limit < qs.length) {
    const chosen = new Set(shuffle(qs).slice(0, exam.question_limit).map((q) => q.id));
    qs = qs.filter((q) => chosen.has(q.id));
  }
  if (exam.shuffle_questions) qs = shuffle(qs);
  const snapshot = {
    exam: {
      title: exam.title, instructions: exam.instructions, duration_minutes: exam.duration_minutes, passing_score: exam.passing_score,
      partial_credit: exam.partial_credit, show_score: exam.show_score, allow_review: exam.allow_review,
    },
    questions: qs.map((q) => snapshotQuestion(q, exam, q.filename ? `/media/${q.filename}` : null)),
  };
  const info = db.prepare('INSERT INTO attempts(user_id,exam_id,snapshot) VALUES(?,?,?)').run(req.user.id, exam.id, JSON.stringify(snapshot));
  res.json({ attempt_id: Number(info.lastInsertRowid) });
});

function ownAttempt(req) {
  let att = db.prepare('SELECT * FROM attempts WHERE id=? AND user_id=?').get(req.params.id, req.user.id);
  if (!att) throw bad('Attempt not found', 404);
  att = expireIfNeeded(att);
  return att;
}
const remaining = (att) => (att.expires_at ? Math.max(0, Math.ceil((att.expires_at - Date.now()) / 1000)) : null);

r.get('/attempts/:id', (req, res) => {
  const att = ownAttempt(req);
  const snap = JSON.parse(att.snapshot);
  const exam = {
    title: snap.exam.title, instructions: snap.exam.instructions, duration_minutes: snap.exam.duration_minutes,
    passing_score: snap.exam.passing_score, question_count: snap.questions.length,
  };
  if (att.status === 'completed') return res.json({ status: 'completed', exam });
  if (att.status === 'pending') return res.json({ status: 'pending', exam });
  res.json({
    status: 'in_progress', exam, remaining: remaining(att),
    questions: snap.questions.map(clientQuestion),
    answers: JSON.parse(att.answers), flags: JSON.parse(att.flags),
  });
});

r.post('/attempts/:id/begin', (req, res) => {
  const att = ownAttempt(req);
  if (att.status === 'pending') {
    const snap = JSON.parse(att.snapshot);
    const now = Date.now();
    const mins = snap.exam.duration_minutes;
    db.prepare("UPDATE attempts SET status='in_progress', started_at=?, expires_at=? WHERE id=?")
      .run(now, mins > 0 ? now + mins * 60000 : null, att.id);
  }
  res.json({ ok: true });
});

r.put('/attempts/:id/answer', (req, res) => {
  const att = ownAttempt(req);
  if (att.status === 'completed') return res.json({ completed: true });
  if (att.status !== 'in_progress') throw bad('Exam has not been started');
  const snap = JSON.parse(att.snapshot);
  const b = req.body || {};
  const q = snap.questions.find((x) => x.id === Number(b.qid));
  if (!q) throw bad('Unknown question');
  const answers = JSON.parse(att.answers); const flags = JSON.parse(att.flags);
  if ('answer' in b) {
    const a = sanitizeAnswer(q, b.answer);
    if (a == null) delete answers[q.id]; else answers[q.id] = a;
  }
  if ('flagged' in b) { if (b.flagged) flags[q.id] = 1; else delete flags[q.id]; }
  db.prepare('UPDATE attempts SET answers=?, flags=? WHERE id=?').run(JSON.stringify(answers), JSON.stringify(flags), att.id);
  res.json({ ok: true, remaining: remaining(att) });
});

r.post('/attempts/:id/submit', (req, res) => {
  const att = ownAttempt(req);
  if (att.status === 'pending') throw bad('Exam has not been started');
  finalize(att);
  res.json({ completed: true });
});

r.get('/attempts/:id/result', (req, res) => {
  const d = attemptDetail(Number(req.params.id), { userId: req.user.id });
  if (!d) throw bad('Result not available', 404);
  res.json(d);
});

module.exports = r;
