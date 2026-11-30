'use strict';
/** CSV -> questions, and the portable JSON exam format ("examsim/1"). */
const fs = require('fs');
const path = require('path');
const { parse } = require('csv-parse/sync');
const { db, UPLOAD_DIR } = require('./db');
const { normalizeQuestion, uid } = require('./questions');
const { saveImage, mediaById } = require('./media');

const norm = (h) => String(h).replace(/^﻿/, '').trim().toLowerCase().replace(/[\s-]+/g, '_');
const OPT_RE = /^(?:(?:option|choice|ans(?:wer)?)_?([a-z]|\d+)|([a-z]))$/;
const CORRECT_KEYS = ['correct', 'correct_answer', 'correct_answers', 'answer', 'answers', 'key'];
const TEXT_KEYS = ['question', 'text', 'question_text', 'prompt'];

const TYPE_ALIASES = {
  single: 'single', radio: 'single', multiplechoice: 'single', mc: 'single',
  multiple: 'multiple', multi: 'multiple', checkbox: 'multiple', multipleanswer: 'multiple', ma: 'multiple',
  truefalse: 'truefalse', tf: 'truefalse', boolean: 'truefalse',
  dragdrop: 'dragdrop', dnd: 'dragdrop', match: 'dragdrop', matching: 'dragdrop',
  ordering: 'ordering', order: 'ordering', sequence: 'ordering', sort: 'ordering',
  hotspot: 'hotspot',
};

const letter = (i) => { let s = ''; i++; while (i > 0) { const m = (i - 1) % 26; s = String.fromCharCode(65 + m) + s; i = Math.floor((i - 1) / 26); } return s; };

function resolveCorrect(raw, options) {
  const tokens = String(raw || '').split(/[,;|]+/).map((t) => t.trim()).filter(Boolean);
  let toks = tokens;
  if (tokens.length === 1 && /^[A-Za-z]{2,}$/.test(tokens[0]) && options.length <= 26 &&
      [...tokens[0].toUpperCase()].every((ch) => ch.charCodeAt(0) - 65 < options.length) &&
      !options.some((o) => o.text.toLowerCase() === tokens[0].toLowerCase())) {
    toks = [...tokens[0]]; // "AC" -> A, C
  }
  if (tokens.length === 1 && /^\d+(\s+\d+)+$/.test(tokens[0])) toks = tokens[0].split(/\s+/);
  if (tokens.length === 1 && /^[A-Za-z](\s+[A-Za-z])+$/.test(tokens[0])) toks = tokens[0].split(/\s+/);
  const idx = new Set();
  for (const t of toks) {
    let i = -1;
    if (/^[A-Za-z]$/.test(t)) i = t.toUpperCase().charCodeAt(0) - 65;
    else if (/^\d+$/.test(t)) i = Number(t) - 1;
    if (i < 0 || i >= options.length) {
      const k = options.findIndex((o) => o.text.toLowerCase() === t.toLowerCase());
      if (k >= 0) i = k; else throw new Error(`Correct answer "${t}" does not match any option`);
    }
    idx.add(i);
  }
  return idx;
}

/**
 * @param {Buffer} buf CSV bytes
 * @param {Map<string,number>} imageByName lower-case file name -> media id (images uploaded alongside the CSV)
 * @returns {{questions:Array, errors:Array<{row:number,message:string}>}}
 */
function parseCsvQuestions(buf, imageByName = new Map()) {
  let records;
  try {
    records = parse(buf, { columns: (h) => h.map(norm), skip_empty_lines: true, bom: true, relax_column_count: true, trim: true });
  } catch (e) {
    return { questions: [], errors: [{ row: 0, message: `CSV could not be parsed: ${e.message}` }] };
  }
  const questions = []; const errors = [];
  records.forEach((rec, n) => {
    const row = n + 2;
    try {
      const keys = Object.keys(rec);
      const textKey = TEXT_KEYS.find((k) => k in rec);
      if (!textKey || !rec[textKey]) throw new Error('Missing question text');
      const optionKeys = keys.filter((k) => !CORRECT_KEYS.includes(k) && !['type', 'weight', 'section', 'explanation', 'image', 'pairs', 'distractors'].includes(k) && !TEXT_KEYS.includes(k) && OPT_RE.test(k));
      const options = optionKeys.map((k) => rec[k]).filter((v) => v !== undefined && v !== '').map((text) => ({ text }));
      const correctKey = CORRECT_KEYS.find((k) => k in rec && rec[k] !== '');
      let type = TYPE_ALIASES[String(rec.type || '').toLowerCase().replace(/[\s_-]+/g, '')];
      if (rec.type && !type) throw new Error(`Unknown type "${rec.type}"`);
      if (type === 'hotspot') throw new Error('Hotspot questions cannot be created from CSV - add them in the editor');

      let config;
      if (type === 'dragdrop' || (!type && rec.pairs)) {
        type = 'dragdrop';
        const pairs = String(rec.pairs || '').split('|').map((p) => p.split(/=>|->|=/).map((s) => s.trim())).filter((p) => p.length >= 2 && p[0] && p[1]);
        if (!pairs.length) throw new Error('Drag & drop rows need a "pairs" column: item => target | item => target');
        const items = pairs.map((p) => ({ id: uid(), text: p[0] }));
        String(rec.distractors || '').split('|').map((s) => s.trim()).filter(Boolean).forEach((t) => items.push({ id: uid(), text: t }));
        config = { items, targets: pairs.map((p, i) => ({ text: p[1], answer: items[i].id })) };
      } else if (type === 'ordering') {
        config = { items: options };
      } else {
        let opts = options;
        if (type === 'truefalse') {
          type = 'single';
          if (!opts.length) opts = [{ text: 'True' }, { text: 'False' }];
        }
        const idx = resolveCorrect(correctKey ? rec[correctKey] : '', opts.length ? opts : []) ;
        if (!type) type = idx.size > 1 ? 'multiple' : 'single';
        if (!correctKey) throw new Error('Missing "correct" column value');
        config = { options: opts.map((o, i) => ({ text: o.text, correct: idx.has(i) })) };
      }
      let media_id = null;
      if (rec.image) {
        media_id = imageByName.get(String(rec.image).toLowerCase()) || null;
        if (!media_id) throw new Error(`Image "${rec.image}" was not uploaded with the CSV`);
      }
      const q = normalizeQuestion({
        type, text: rec[textKey], weight: rec.weight === '' || rec.weight === undefined ? 1 : Number(rec.weight),
        section: rec.section, explanation: rec.explanation, config,
      });
      questions.push({ ...q, media_id });
    } catch (e) {
      errors.push({ row, message: e.message });
    }
  });
  return { questions, errors };
}

const CSV_TEMPLATE = [
  'type,question,weight,section,explanation,image,correct,option_a,option_b,option_c,option_d,option_e,option_f,pairs,distractors',
  'single,"Which protocol resolves IP addresses to MAC addresses?",1,Networking,"ARP maps IPv4 to MAC.",,B,DNS,ARP,DHCP,ICMP,,,,',
  'multiple,"Which TWO are private IPv4 ranges?",2,Networking,,,"A,D",10.0.0.0/8,8.8.8.0/24,172.15.0.0/16,192.168.0.0/16,,,,',
  'truefalse,"A switch operates at Layer 2 of the OSI model.",1,Networking,,,True,,,,,,,,',
  'ordering,"Put the OSI layers in order from bottom to top.",1,Networking,,,,Physical,Data Link,Network,Transport,Session,Presentation,,',
  'dragdrop,"Match each port to its service.",2,Services,,,,,,,,,,"22 => SSH|53 => DNS|443 => HTTPS","25|110"',
].join('\n') + '\n';

/* ---------------------------- JSON exam format ---------------------------- */

const EXAM_FIELDS = ['title', 'code', 'description', 'instructions', 'duration_minutes', 'passing_score', 'question_limit',
  'shuffle_questions', 'shuffle_options', 'partial_credit', 'show_score', 'allow_review'];

function exportExam(examId) {
  const exam = db.prepare('SELECT * FROM exams WHERE id=?').get(examId);
  if (!exam) return null;
  const rows = db.prepare('SELECT * FROM questions WHERE exam_id=? ORDER BY position, id').all(examId);
  const media = {};
  const questions = rows.map((r) => {
    const q = { type: r.type, text: r.text, section: r.section, weight: r.weight, explanation: r.explanation, config: JSON.parse(r.config) };
    if (r.media_id) {
      const m = mediaById(r.media_id);
      if (m) {
        const key = `img${r.media_id}`;
        if (!media[key]) {
          try { media[key] = { mime: m.mime, name: m.original_name, data: fs.readFileSync(path.join(UPLOAD_DIR, m.filename)).toString('base64') }; } catch { /* missing file */ }
        }
        if (media[key]) q.image = key;
      }
    }
    return q;
  });
  const out = { format: 'examsim/1', exam: {}, questions, media };
  for (const f of EXAM_FIELDS) out.exam[f] = exam[f];
  return out;
}

function importExam(doc) {
  if (!doc || doc.format !== 'examsim/1' || !doc.exam || !Array.isArray(doc.questions)) {
    const e = new Error('Not a valid examsim/1 exam file'); e.status = 400; throw e;
  }
  const norms = doc.questions.map((q, i) => {
    try { return { ...normalizeQuestion(q), image: q.image }; }
    catch (e) { e.message = `Question ${i + 1}: ${e.message}`; throw e; }
  });
  const ex = doc.exam;
  return db.transaction(() => {
    const mediaIds = {};
    for (const [key, m] of Object.entries(doc.media || {})) {
      mediaIds[key] = saveImage(Buffer.from(String(m.data || ''), 'base64'), m.name || key).id;
    }
    const info = db.prepare(`INSERT INTO exams(title,code,description,instructions,duration_minutes,passing_score,question_limit,
      shuffle_questions,shuffle_options,partial_credit,show_score,allow_review,published) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,0)`)
      .run(String(ex.title || 'Imported exam').slice(0, 200), String(ex.code || '').slice(0, 50), String(ex.description || ''), String(ex.instructions || ''),
        Math.max(0, Number(ex.duration_minutes) || 0), Number(ex.passing_score) || 700, Math.max(0, Number(ex.question_limit) || 0),
        ex.shuffle_questions ? 1 : 0, ex.shuffle_options ? 1 : 0, ex.partial_credit ? 1 : 0, ex.show_score === 0 ? 0 : 1, ex.allow_review === 0 ? 0 : 1);
    const examId = Number(info.lastInsertRowid);
    const ins = db.prepare('INSERT INTO questions(exam_id,position,type,text,section,weight,explanation,media_id,config) VALUES(?,?,?,?,?,?,?,?,?)');
    norms.forEach((q, i) => {
      if (q.type === 'hotspot' && !mediaIds[q.image]) throw Object.assign(new Error(`Question ${i + 1}: hotspot question is missing its image`), { status: 400 });
      ins.run(examId, i + 1, q.type, q.text, q.section, q.weight, q.explanation, mediaIds[q.image] || null, JSON.stringify(q.config));
    });
    return examId;
  })();
}

module.exports = { parseCsvQuestions, CSV_TEMPLATE, exportExam, importExam, EXAM_FIELDS };
