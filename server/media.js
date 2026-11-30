'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { db, UPLOAD_DIR } = require('./db');

const EXT = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' };

/** Identify an image by magic bytes (never trust the client-supplied mime type). SVG is intentionally not accepted. */
function sniffMime(buf) {
  if (buf.length < 12) return null;
  if (buf[0] === 0x89 && buf.toString('latin1', 1, 4) === 'PNG') return 'image/png';
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.toString('latin1', 0, 4) === 'GIF8') return 'image/gif';
  if (buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  return null;
}

function saveImage(buf, originalName, isPublic = false) {
  const mime = sniffMime(buf);
  if (!mime) { const e = new Error(`"${originalName || 'file'}" is not a supported image (PNG, JPEG, GIF or WebP)`); e.status = 400; throw e; }
  const filename = `${crypto.randomBytes(16).toString('hex')}.${EXT[mime]}`;
  fs.writeFileSync(path.join(UPLOAD_DIR, filename), buf);
  const info = db.prepare('INSERT INTO media(filename,original_name,mime,size,is_public) VALUES(?,?,?,?,?)')
    .run(filename, String(originalName || '').slice(0, 200), mime, buf.length, isPublic ? 1 : 0);
  return { id: Number(info.lastInsertRowid), filename, mime, url: `/media/${filename}` };
}

function mediaById(id) {
  return id ? db.prepare('SELECT * FROM media WHERE id=?').get(id) : null;
}

/** Remove a media row + file when nothing references it any more. */
function deleteIfOrphan(id) {
  if (!id) return;
  const inQ = db.prepare('SELECT 1 FROM questions WHERE media_id=? LIMIT 1').get(id);
  const inS = db.prepare("SELECT 1 FROM settings WHERE key='logo_media_id' AND value=? LIMIT 1").get(String(id));
  if (inQ || inS) return;
  const m = mediaById(id);
  if (!m) return;
  db.prepare('DELETE FROM media WHERE id=?').run(id);
  try { fs.unlinkSync(path.join(UPLOAD_DIR, m.filename)); } catch { /* already gone */ }
}

module.exports = { saveImage, mediaById, deleteIfOrphan, sniffMime };
