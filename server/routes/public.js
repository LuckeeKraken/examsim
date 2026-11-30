'use strict';
const express = require('express');
const fs = require('fs');
const path = require('path');
const { db, verifyPassword, hashPassword, getSettings, UPLOAD_DIR } = require('../db');
const A = require('../auth');
const { mediaById } = require('../media');

const r = express.Router();

function publicSettings() {
  const s = getSettings();
  const logo = s.logo_media_id ? mediaById(Number(s.logo_media_id)) : null;
  return {
    site_name: s.site_name, tagline: s.tagline, login_message: s.login_message, footer_text: s.footer_text,
    default_theme: s.default_theme, palette: s.palette, custom_accent: s.custom_accent,
    exam_font_scale: s.exam_font_scale, logo_url: logo ? `/media/${logo.filename}` : null,
  };
}

function userPayload(u) {
  return {
    id: u.id, username: u.username, display_name: u.display_name || u.username, email: u.email, role: u.role, theme: u.theme,
    default_password: u.role === 'admin' && verifyPassword('admin', u.password_hash),
  };
}

r.get('/public/settings', (_req, res) => res.json(publicSettings()));

r.post('/auth/login', (req, res) => {
  const username = String((req.body && req.body.username) || '').trim();
  const password = String((req.body && req.body.password) || '');
  if (!username || !password) return res.status(400).json({ error: 'Enter your username and password' });
  if (A.isThrottled(req, username)) return res.status(429).json({ error: 'Too many failed attempts. Try again in a few minutes.' });
  const u = db.prepare('SELECT * FROM users WHERE username=?').get(username);
  if (!u || !u.active || !verifyPassword(password, u.password_hash)) {
    A.recordFail(req, username);
    return res.status(401).json({ error: 'Invalid username or password' });
  }
  A.clearFails(req, username);
  db.prepare("UPDATE users SET last_login=datetime('now') WHERE id=?").run(u.id);
  A.createSession(req, res, u.id);
  res.json({ user: userPayload(u) });
});

r.post('/auth/logout', (req, res) => { A.destroySession(req, res); res.json({ ok: true }); });

r.get('/auth/me', A.requireUser, (req, res) => res.json({ user: userPayload(req.user) }));

r.post('/auth/password', A.requireUser, (req, res) => {
  const { current, password } = req.body || {};
  if (!verifyPassword(String(current || ''), req.user.password_hash)) return res.status(400).json({ error: 'Current password is incorrect' });
  if (String(password || '').length < 4) return res.status(400).json({ error: 'New password must be at least 4 characters' });
  db.prepare('UPDATE users SET password_hash=? WHERE id=?').run(hashPassword(String(password)), req.user.id);
  res.json({ ok: true });
});

r.put('/auth/theme', A.requireUser, (req, res) => {
  const t = ['light', 'dark', ''].includes(req.body && req.body.theme) ? req.body.theme : '';
  db.prepare('UPDATE users SET theme=? WHERE id=?').run(t, req.user.id);
  res.json({ ok: true });
});

/* media: logos are public, everything else needs a session */
const media = express.Router();
media.get('/:file', (req, res) => {
  const file = path.basename(req.params.file);
  const m = db.prepare('SELECT * FROM media WHERE filename=?').get(file);
  if (!m) return res.status(404).end();
  if (!m.is_public && !req.user) return res.status(401).end();
  const full = path.join(UPLOAD_DIR, file);
  if (!fs.existsSync(full)) return res.status(404).end();
  res.setHeader('Content-Type', m.mime);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'private, max-age=3600');
  fs.createReadStream(full).pipe(res);
});

module.exports = { api: r, media };
