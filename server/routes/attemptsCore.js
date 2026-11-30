'use strict';
const { db } = require('../db');
const { gradeAttempt, reviewQuestion, sanitizeAnswer } = require('../questions');

const GRACE_MS = 3000;

function finalize(att) {
  if (att.status === 'completed') return att;
  const snap = JSON.parse(att.snapshot);
  const answers = JSON.parse(att.answers);
  const g = gradeAttempt(snap, answers, snap.exam);
  const finishedAt = att.expires_at ? Math.min(Date.now(), att.expires_at) : Date.now();
  db.prepare("UPDATE attempts SET status='completed', finished_at=?, score=?, passed=?, result=? WHERE id=?")
    .run(finishedAt, g.score, g.passed ? 1 : 0, JSON.stringify(g), att.id);
  return db.prepare('SELECT * FROM attempts WHERE id=?').get(att.id);
}

/** Finalise the attempt if its clock has run out. Returns the (possibly updated) row. */
function expireIfNeeded(att) {
  if (att && att.status === 'in_progress' && att.expires_at && Date.now() > att.expires_at + GRACE_MS) return finalize(att);
  return att;
}

function sweepExpired() {
  const rows = db.prepare("SELECT * FROM attempts WHERE status='in_progress' AND expires_at IS NOT NULL AND expires_at < ?").all(Date.now() - GRACE_MS);
  rows.forEach(finalize);
  return rows.length;
}

/**
 * Result + review payload.
 * Users only get what the exam settings allow; admins always get everything.
 */
function attemptDetail(id, { admin = false, userId = null } = {}) {
  const att = db.prepare(`SELECT a.*, u.username, u.display_name, e.title exam_title FROM attempts a
    JOIN users u ON u.id=a.user_id JOIN exams e ON e.id=a.exam_id WHERE a.id=?`).get(id);
  if (!att) return null;
  if (!admin && att.user_id !== userId) return null;
  const done = expireIfNeeded(att);
  if (done.status !== 'completed' && att.status !== 'completed') {
    if (!admin) return null;
  }
  const a = db.prepare(`SELECT a.*, u.username, u.display_name, e.title exam_title FROM attempts a
    JOIN users u ON u.id=a.user_id JOIN exams e ON e.id=a.exam_id WHERE a.id=?`).get(id);
  const snap = JSON.parse(a.snapshot);
  const result = a.result ? JSON.parse(a.result) : null;
  const answers = JSON.parse(a.answers);
  const flags = JSON.parse(a.flags);
  const showScore = admin || !!snap.exam.show_score;
  const showReview = admin || (snap.exam.show_score && snap.exam.allow_review);
  const out = {
    id: a.id, status: a.status, exam_id: a.exam_id, exam_title: a.exam_title,
    user: { id: a.user_id, username: a.username, display_name: a.display_name || a.username },
    started_at: a.started_at, finished_at: a.finished_at, passing_score: snap.exam.passing_score,
    show_score: showScore, allow_review: showReview, partial_credit: !!snap.exam.partial_credit,
    questionCount: result ? result.questionCount : snap.questions.length, answered: result ? result.answered : null,
  };
  if (a.status === 'completed' && showScore) {
    out.score = a.score; out.passed = !!a.passed; out.sections = result ? result.sections : [];
  }
  if (a.status === 'completed' && showReview) {
    out.review = snap.questions.map((q, i) => ({
      ...reviewQuestion(q), number: i + 1,
      answer: sanitizeAnswer(q, answers[q.id]), flagged: !!flags[q.id],
      credit: result ? result.perQuestion[q.id] ?? 0 : 0,
    }));
  } else if (admin && a.status === 'in_progress') {
    out.review = null;
  }
  return out;
}

module.exports = { finalize, expireIfNeeded, sweepExpired, attemptDetail };
