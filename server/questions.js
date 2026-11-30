'use strict';
/**
 * Question model: validation/normalisation, per-attempt snapshots,
 * client-safe projection, answer sanitising and grading.
 *
 * Config shapes (stored as JSON in questions.config):
 *   single | multiple : { options:[{id,text,correct}] }
 *   dragdrop          : { items:[{id,text}], targets:[{id,text,answer:itemId}] }
 *   ordering          : { items:[{id,text}] }              (array order == correct order)
 *   hotspot           : { regions:[{id,label,shape,x,y,w,h,points,correct}], clicks:n }
 *                       shape: rect | ellipse (x,y,w,h in % of image) | poly (points:[[x,y]..] in %)
 */
const crypto = require('crypto');

const TYPES = ['single', 'multiple', 'dragdrop', 'ordering', 'hotspot'];
const uid = () => crypto.randomBytes(4).toString('hex');
const str = (v, max = 20000) => String(v ?? '').replace(/\r\n/g, '\n').trim().slice(0, max);
const num = (v, d = 0) => (Number.isFinite(Number(v)) ? Number(v) : d);

function shuffle(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function fail(msg) { const e = new Error(msg); e.status = 400; throw e; }

function normalizeItems(list, label, min) {
  if (!Array.isArray(list)) fail(`${label}: list required`);
  const seen = new Set();
  const out = list.map((it) => {
    const text = str(it && it.text, 2000);
    if (!text) return null;
    let id = str(it.id, 40) || uid();
    while (seen.has(id)) id = uid();
    seen.add(id);
    return { id, text };
  }).filter(Boolean);
  if (out.length < min) fail(`${label}: at least ${min} non-empty entries required`);
  return out;
}

function normalizeRegion(r) {
  const shape = ['rect', 'ellipse', 'poly'].includes(r.shape) ? r.shape : 'rect';
  const region = { id: str(r.id, 40) || uid(), label: str(r.label, 200), shape, correct: !!r.correct };
  const clamp = (n) => Math.min(100, Math.max(0, num(n)));
  if (shape === 'poly') {
    const pts = (Array.isArray(r.points) ? r.points : []).map((p) => [clamp(p[0]), clamp(p[1])]);
    if (pts.length < 3) fail('Polygon regions need at least 3 points');
    region.points = pts;
  } else {
    region.x = clamp(r.x); region.y = clamp(r.y);
    region.w = Math.min(100 - region.x, Math.max(0.2, num(r.w)));
    region.h = Math.min(100 - region.y, Math.max(0.2, num(r.h)));
  }
  return region;
}

/** Validate + normalise an editor/import payload. Returns {type,text,section,weight,explanation,config}. */
function normalizeQuestion(input) {
  const type = str(input.type, 20);
  if (!TYPES.includes(type)) fail(`Unknown question type "${type}"`);
  const text = str(input.text);
  if (!text) fail('Question text is required');
  const weight = num(input.weight, 1);
  if (!(weight > 0 && weight <= 1000)) fail('Weight must be greater than 0');
  const out = {
    type, text,
    section: str(input.section, 200),
    weight,
    explanation: str(input.explanation),
  };
  const cfg = input.config || {};

  if (type === 'single' || type === 'multiple') {
    const raw = Array.isArray(cfg.options) ? cfg.options : [];
    const seen = new Set();
    const options = raw.map((o) => {
      const t = str(o && o.text, 2000);
      if (!t) return null;
      let id = str(o.id, 40) || uid();
      while (seen.has(id)) id = uid();
      seen.add(id);
      return { id, text: t, correct: !!o.correct };
    }).filter(Boolean);
    if (options.length < 2) fail('At least 2 answer options are required');
    const nc = options.filter((o) => o.correct).length;
    if (type === 'single' && nc !== 1) fail('Single-answer questions need exactly one correct option');
    if (type === 'multiple' && nc < 1) fail('Select at least one correct option');
    out.config = { options };
  } else if (type === 'dragdrop') {
    const items = normalizeItems(cfg.items, 'Draggable items', 1);
    const rawTargets = Array.isArray(cfg.targets) ? cfg.targets : [];
    const ids = new Set(items.map((i) => i.id));
    const used = new Set();
    const tseen = new Set();
    const targets = rawTargets.map((t) => {
      const tt = str(t && t.text, 2000);
      if (!tt) return null;
      let id = str(t.id, 40) || uid();
      while (tseen.has(id)) id = uid();
      tseen.add(id);
      const answer = str(t.answer, 40);
      if (!ids.has(answer)) fail(`Drop target "${tt}" needs a correct item`);
      if (used.has(answer)) fail('Each item can be the correct answer for only one target');
      used.add(answer);
      return { id, text: tt, answer };
    }).filter(Boolean);
    if (targets.length < 1) fail('At least 1 drop target is required');
    out.config = { items, targets };
  } else if (type === 'ordering') {
    out.config = { items: normalizeItems(cfg.items, 'Ordering items', 2) };
  } else if (type === 'hotspot') {
    const regions = (Array.isArray(cfg.regions) ? cfg.regions : []).map(normalizeRegion);
    const nc = regions.filter((r) => r.correct).length;
    if (!regions.length) fail('Draw at least one hotspot region on the image');
    if (!nc) fail('Mark at least one hotspot region as correct');
    const clicks = Math.max(1, Math.min(20, Math.round(num(cfg.clicks, nc)) || nc));
    out.config = { regions, clicks };
  }
  return out;
}

/* ---------------- snapshots & client projection ---------------- */

/** Full question (with answers) frozen into an attempt. Option order may be shuffled. */
function snapshotQuestion(row, exam, imageFile) {
  const cfg = JSON.parse(row.config);
  const q = {
    id: row.id, type: row.type, text: row.text, section: row.section,
    weight: row.weight, explanation: row.explanation, image: imageFile || null, config: cfg,
  };
  if ((row.type === 'single' || row.type === 'multiple') && exam.shuffle_options) {
    q.config = { ...cfg, options: shuffle(cfg.options) };
  } else if (row.type === 'dragdrop') {
    q.config = { ...cfg, items: shuffle(cfg.items) }; // pool is always shuffled
  } else if (row.type === 'ordering') {
    // correct order is the stored order; client gets a shuffled copy (see clientQuestion)
    q.config = { ...cfg, presented: derangedOrder(cfg.items) };
  }
  return q;
}

function derangedOrder(items) {
  let s = shuffle(items.map((i) => i.id));
  for (let i = 0; i < 5 && s.every((id, k) => id === items[k].id); i++) s = shuffle(s);
  return s;
}

/** Projection sent to the browser while an exam is in progress - never includes answers. */
function clientQuestion(q) {
  const base = { id: q.id, type: q.type, text: q.text, section: q.section, image: q.image };
  const c = q.config;
  if (q.type === 'single' || q.type === 'multiple') {
    base.options = c.options.map((o) => ({ id: o.id, text: o.text }));
    base.choose = q.type === 'multiple' ? c.options.filter((o) => o.correct).length : 1;
  } else if (q.type === 'dragdrop') {
    base.items = c.items.map((i) => ({ id: i.id, text: i.text }));
    base.targets = c.targets.map((t) => ({ id: t.id, text: t.text }));
  } else if (q.type === 'ordering') {
    const byId = new Map(c.items.map((i) => [i.id, i]));
    base.items = c.presented.map((id) => ({ id, text: byId.get(id).text }));
  } else if (q.type === 'hotspot') {
    base.clicks = c.clicks;
  }
  return base;
}

/** Projection used for post-exam review: question + correct answer + explanation. */
function reviewQuestion(q) {
  const base = clientQuestion(q);
  const c = q.config;
  base.explanation = q.explanation;
  base.weight = q.weight;
  if (q.type === 'single') base.correct = c.options.find((o) => o.correct).id;
  else if (q.type === 'multiple') base.correct = c.options.filter((o) => o.correct).map((o) => o.id);
  else if (q.type === 'dragdrop') base.correct = Object.fromEntries(c.targets.map((t) => [t.id, t.answer]));
  else if (q.type === 'ordering') {
    base.correct = c.items.map((i) => i.id);
    base.items = c.items.map((i) => ({ id: i.id, text: i.text })); // show in correct order
  } else if (q.type === 'hotspot') base.regions = c.regions;
  return base;
}

/* ---------------- answers ---------------- */

/** Coerce an untrusted answer into canonical form, or null when empty/invalid. */
function sanitizeAnswer(q, a) {
  const c = q.config;
  if (a == null) return null;
  if (q.type === 'single') {
    return typeof a === 'string' && c.options.some((o) => o.id === a) ? a : null;
  }
  if (q.type === 'multiple') {
    if (!Array.isArray(a)) return null;
    const ids = new Set(c.options.map((o) => o.id));
    const v = [...new Set(a.filter((x) => typeof x === 'string' && ids.has(x)))];
    return v.length ? v : null;
  }
  if (q.type === 'dragdrop') {
    if (typeof a !== 'object' || Array.isArray(a)) return null;
    const tids = new Set(c.targets.map((t) => t.id));
    const iids = new Set(c.items.map((i) => i.id));
    const out = {}; const used = new Set();
    for (const [t, i] of Object.entries(a)) {
      if (tids.has(t) && typeof i === 'string' && iids.has(i) && !used.has(i)) { out[t] = i; used.add(i); }
    }
    return Object.keys(out).length ? out : null;
  }
  if (q.type === 'ordering') {
    if (!Array.isArray(a)) return null;
    const ids = c.items.map((i) => i.id);
    if (a.length !== ids.length || new Set(a).size !== ids.length || !a.every((x) => ids.includes(x))) return null;
    return a;
  }
  if (q.type === 'hotspot') {
    if (!Array.isArray(a)) return null;
    const pts = a.slice(0, c.clicks)
      .map((p) => ({ x: num(p && p.x, -1), y: num(p && p.y, -1) }))
      .filter((p) => p.x >= 0 && p.x <= 100 && p.y >= 0 && p.y <= 100);
    return pts.length ? pts : null;
  }
  return null;
}

function pointInRegion(p, r) {
  if (r.shape === 'rect') return p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h;
  if (r.shape === 'ellipse') {
    const rx = r.w / 2, ry = r.h / 2;
    return (((p.x - (r.x + rx)) / rx) ** 2 + ((p.y - (r.y + ry)) / ry) ** 2) <= 1;
  }
  let inside = false; // polygon, ray casting
  const pts = r.points;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [xi, yi] = pts[i], [xj, yj] = pts[j];
    if ((yi > p.y) !== (yj > p.y) && p.x < ((xj - xi) * (p.y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Returns 0..1 credit for a (sanitised) answer. */
function gradeQuestion(q, answer, partial) {
  if (answer == null) return 0;
  const c = q.config;
  let f = 0; let exact = false;
  if (q.type === 'single') {
    exact = c.options.find((o) => o.correct).id === answer; f = exact ? 1 : 0;
  } else if (q.type === 'multiple') {
    const correct = new Set(c.options.filter((o) => o.correct).map((o) => o.id));
    const picked = new Set(answer);
    let hit = 0, wrong = 0;
    for (const id of picked) correct.has(id) ? hit++ : wrong++;
    exact = hit === correct.size && wrong === 0;
    f = Math.max(0, (hit - wrong) / correct.size);
  } else if (q.type === 'dragdrop') {
    const ok = c.targets.filter((t) => answer[t.id] === t.answer).length;
    exact = ok === c.targets.length; f = ok / c.targets.length;
  } else if (q.type === 'ordering') {
    const ok = c.items.filter((it, i) => answer[i] === it.id).length;
    exact = ok === c.items.length; f = ok / c.items.length;
  } else if (q.type === 'hotspot') {
    const correct = c.regions.filter((r) => r.correct);
    const hit = correct.filter((r) => answer.some((p) => pointInRegion(p, r))).length;
    const wrong = answer.filter((p) => !correct.some((r) => pointInRegion(p, r))).length;
    exact = hit === correct.length && wrong === 0;
    f = Math.max(0, (hit - wrong) / correct.length);
  }
  return partial ? f : (exact ? 1 : 0);
}

/** Grade a whole attempt. Score is scaled so that a perfect paper == 1000. */
function gradeAttempt(snapshot, answers, exam) {
  const questions = snapshot.questions;
  const totalWeight = questions.reduce((s, q) => s + q.weight, 0) || 1;
  let earned = 0;
  const sections = new Map();
  const per = {};
  for (const q of questions) {
    const a = sanitizeAnswer(q, answers[q.id]);
    const f = gradeQuestion(q, a, !!exam.partial_credit);
    earned += f * q.weight;
    per[q.id] = f;
    const key = q.section || 'General';
    const s = sections.get(key) || { name: key, earned: 0, total: 0, count: 0, correct: 0 };
    s.earned += f * q.weight; s.total += q.weight; s.count++; if (f === 1) s.correct++;
    sections.set(key, s);
  }
  const score = Math.round((earned / totalWeight) * 1000);
  return {
    score,
    passed: score >= exam.passing_score,
    perQuestion: per,
    sections: [...sections.values()].map((s) => ({ ...s, percent: s.total ? Math.round((s.earned / s.total) * 100) : 0 })),
    questionCount: questions.length,
    answered: questions.filter((q) => sanitizeAnswer(q, answers[q.id]) != null).length,
  };
}

module.exports = {
  TYPES, uid, shuffle, normalizeQuestion, snapshotQuestion, clientQuestion, reviewQuestion,
  sanitizeAnswer, gradeQuestion, gradeAttempt, pointInRegion,
};
