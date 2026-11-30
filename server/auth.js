'use strict';
const crypto = require('crypto');
const { db } = require('./db');

const SESSION_TTL_MS = (Number(process.env.SESSION_HOURS) || 12) * 3600 * 1000;
const COOKIE = 'examsim_sid';
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

function parseCookies(req) {
  const out = {};
  for (const part of (req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

function createSession(req, res, userId) {
  const token = crypto.randomBytes(32).toString('hex');
  const expires = Date.now() + SESSION_TTL_MS;
  db.prepare('INSERT INTO sessions(token_hash,user_id,expires_at) VALUES(?,?,?)').run(sha(token), userId, expires);
  const secure = req.secure || process.env.COOKIE_SECURE === 'true';
  res.setHeader('Set-Cookie',
    `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}${secure ? '; Secure' : ''}`);
}

function destroySession(req, res) {
  const token = parseCookies(req)[COOKIE];
  if (token) db.prepare('DELETE FROM sessions WHERE token_hash=?').run(sha(token));
  res.setHeader('Set-Cookie', `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`);
}

/** Attaches req.user (or null). */
function loadUser(req, _res, next) {
  req.user = null;
  const token = parseCookies(req)[COOKIE];
  if (token) {
    const row = db.prepare(`
      SELECT u.id, u.username, u.display_name, u.email, u.role, u.active, u.theme, u.password_hash
      FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = ? AND s.expires_at > ?`).get(sha(token), Date.now());
    if (row && row.active) {
      req.user = row;
      req.isDefaultPassword = false;
    }
  }
  next();
}

function requireUser(req, res, next) {
  if (!req.user) return res.status(401).json({ error: 'Not signed in' });
  next();
}
function requireAdmin(req, res, next) {
  if (!req.user) return res.status(401).json({ error: 'Not signed in' });
  if (req.user.role !== 'admin') return res.status(403).json({ error: 'Administrator access required' });
  next();
}

/** Reject cross-site state-changing requests (defence in depth on top of SameSite=Lax). */
function originCheck(req, res, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  const origin = req.headers.origin;
  if (origin) {
    try {
      if (new URL(origin).host !== req.headers.host) return res.status(403).json({ error: 'Cross-origin request blocked' });
    } catch { return res.status(403).json({ error: 'Bad origin' }); }
  }
  next();
}

/* very small in-memory login throttle: 8 failures / 10 min per ip+username */
const fails = new Map();
function throttleKey(req, username) { return `${req.ip}|${String(username).toLowerCase()}`; }
function isThrottled(req, username) {
  const e = fails.get(throttleKey(req, username));
  return !!e && e.count >= 8 && Date.now() - e.first < 600000;
}
function recordFail(req, username) {
  const k = throttleKey(req, username);
  const e = fails.get(k);
  if (!e || Date.now() - e.first > 600000) fails.set(k, { count: 1, first: Date.now() });
  else e.count++;
}
function clearFails(req, username) { fails.delete(throttleKey(req, username)); }

setInterval(() => {
  db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(Date.now());
  const now = Date.now();
  for (const [k, e] of fails) if (now - e.first > 600000) fails.delete(k);
}, 600000).unref();

module.exports = { createSession, destroySession, loadUser, requireUser, requireAdmin, originCheck, isThrottled, recordFail, clearFails };
