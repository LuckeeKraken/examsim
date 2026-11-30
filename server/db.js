'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const Database = require('better-sqlite3');

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

const db = new Database(path.join(DATA_DIR, 'examsim.db'));
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');
db.pragma('busy_timeout = 5000');

/* ---------- password hashing (scrypt, no native deps) ---------- */
function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(pw, salt, 64);
  return `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`;
}
function verifyPassword(pw, stored) {
  try {
    const [alg, saltHex, hashHex] = String(stored).split('$');
    if (alg !== 'scrypt') return false;
    const expected = Buffer.from(hashHex, 'hex');
    const actual = crypto.scryptSync(pw, Buffer.from(saltHex, 'hex'), expected.length);
    return crypto.timingSafeEqual(expected, actual);
  } catch { return false; }
}

/* ---------- schema / migrations ---------- */
const MIGRATIONS = [
  // v1
  `
  CREATE TABLE users (
    id INTEGER PRIMARY KEY,
    username TEXT NOT NULL UNIQUE COLLATE NOCASE,
    password_hash TEXT NOT NULL,
    display_name TEXT NOT NULL DEFAULT '',
    email TEXT NOT NULL DEFAULT '',
    role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('admin','user')),
    active INTEGER NOT NULL DEFAULT 1,
    theme TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    last_login TEXT
  );
  CREATE TABLE sessions (
    token_hash TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at INTEGER NOT NULL
  );
  CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE TABLE media (
    id INTEGER PRIMARY KEY,
    filename TEXT NOT NULL UNIQUE,
    original_name TEXT NOT NULL DEFAULT '',
    mime TEXT NOT NULL,
    size INTEGER NOT NULL,
    is_public INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE exams (
    id INTEGER PRIMARY KEY,
    title TEXT NOT NULL,
    code TEXT NOT NULL DEFAULT '',
    description TEXT NOT NULL DEFAULT '',
    instructions TEXT NOT NULL DEFAULT '',
    duration_minutes INTEGER NOT NULL DEFAULT 60,
    passing_score INTEGER NOT NULL DEFAULT 700,
    question_limit INTEGER NOT NULL DEFAULT 0,
    shuffle_questions INTEGER NOT NULL DEFAULT 0,
    shuffle_options INTEGER NOT NULL DEFAULT 0,
    partial_credit INTEGER NOT NULL DEFAULT 0,
    show_score INTEGER NOT NULL DEFAULT 1,
    allow_review INTEGER NOT NULL DEFAULT 1,
    published INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE questions (
    id INTEGER PRIMARY KEY,
    exam_id INTEGER NOT NULL REFERENCES exams(id) ON DELETE CASCADE,
    position INTEGER NOT NULL DEFAULT 0,
    type TEXT NOT NULL CHECK (type IN ('single','multiple','dragdrop','ordering','hotspot')),
    text TEXT NOT NULL,
    section TEXT NOT NULL DEFAULT '',
    weight REAL NOT NULL DEFAULT 1,
    explanation TEXT NOT NULL DEFAULT '',
    media_id INTEGER REFERENCES media(id) ON DELETE SET NULL,
    config TEXT NOT NULL DEFAULT '{}'
  );
  CREATE INDEX idx_questions_exam ON questions(exam_id, position);
  CREATE TABLE assignments (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    exam_id INTEGER NOT NULL REFERENCES exams(id) ON DELETE CASCADE,
    attempts_allowed INTEGER NOT NULL DEFAULT 0,
    due_at TEXT,
    assigned_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(user_id, exam_id)
  );
  CREATE TABLE attempts (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    exam_id INTEGER NOT NULL REFERENCES exams(id) ON DELETE CASCADE,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','in_progress','completed')),
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    started_at INTEGER,
    expires_at INTEGER,
    finished_at INTEGER,
    snapshot TEXT NOT NULL,
    answers TEXT NOT NULL DEFAULT '{}',
    flags TEXT NOT NULL DEFAULT '{}',
    score INTEGER,
    passed INTEGER,
    result TEXT
  );
  CREATE INDEX idx_attempts_user ON attempts(user_id, exam_id);
  `,
];

function migrate() {
  let v = db.pragma('user_version', { simple: true });
  while (v < MIGRATIONS.length) {
    db.transaction(() => {
      db.exec(MIGRATIONS[v]);
      db.pragma(`user_version = ${v + 1}`);
    })();
    v++;
  }
}
migrate();

/* ---------- defaults ---------- */
const DEFAULT_SETTINGS = {
  site_name: 'ExamSim',
  tagline: 'Certification practice & assessment platform',
  login_message: '',
  footer_text: '',
  default_theme: 'light',        // light | dark
  palette: 'pearson',            // see css/app.css
  custom_accent: '',             // optional #rrggbb
  logo_media_id: '',
  exam_font_scale: '1',
};

function getSettings() {
  const out = { ...DEFAULT_SETTINGS };
  for (const r of db.prepare('SELECT key, value FROM settings').all()) out[r.key] = r.value;
  return out;
}
function setSettings(obj) {
  const stmt = db.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value');
  db.transaction(() => {
    for (const [k, v] of Object.entries(obj)) {
      if (k in DEFAULT_SETTINGS) stmt.run(k, String(v ?? ''));
    }
  })();
}

function seedAdmin() {
  const n = db.prepare("SELECT COUNT(*) c FROM users WHERE role='admin'").get().c;
  if (n === 0) {
    const user = process.env.ADMIN_USER || 'admin';
    const pass = process.env.ADMIN_PASSWORD || 'admin';
    db.prepare("INSERT INTO users(username,password_hash,display_name,role) VALUES(?,?,?, 'admin')")
      .run(user, hashPassword(pass), 'Administrator');
    console.log(`[examsim] Created default admin account "${user}"${pass === 'admin' ? ' with password "admin" - CHANGE IT after first login' : ''}`);
  }
}
seedAdmin();

module.exports = { db, hashPassword, verifyPassword, getSettings, setSettings, DATA_DIR, UPLOAD_DIR, DEFAULT_SETTINGS };
