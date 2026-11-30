'use strict';
const express = require('express');
const path = require('path');
const A = require('./auth');
require('./db');
const pub = require('./routes/public');
const admin = require('./routes/admin');
const exams = require('./routes/exams');
const { sweepExpired } = require('./routes/attemptsCore');

const app = express();
app.disable('x-powered-by');
if (process.env.TRUST_PROXY) app.set('trust proxy', process.env.TRUST_PROXY === 'true' ? true : (Number(process.env.TRUST_PROXY) || process.env.TRUST_PROXY));

app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('Content-Security-Policy',
    "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'");
  next();
});

app.use(express.json({ limit: '2mb' }));
app.use(A.loadUser);
app.use('/api', A.originCheck);

app.use('/media', pub.media);
app.use('/api', pub.api);
app.use('/api/admin', admin);
app.use('/api', exams);
app.use('/api', (_req, res) => res.status(404).json({ error: 'Not found' }));

/* static pages - /admin is only served to admins; the pages themselves also verify via /api/auth/me */
app.use(express.static(path.join(__dirname, '..', 'public'), { extensions: ['html'], maxAge: '5m' }));

// eslint-disable-next-line no-unused-vars
app.use((err, _req, res, _next) => {
  if (err.code === 'LIMIT_FILE_SIZE') return res.status(413).json({ error: 'File is too large' });
  if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Malformed request' });
  const status = err.status || 500;
  if (status >= 500) console.error(err);
  res.status(status).json({ error: status >= 500 ? 'Server error' : err.message });
});

setInterval(() => { try { sweepExpired(); } catch (e) { console.error(e); } }, 30000).unref();

const port = Number(process.env.PORT) || 3000;
if (require.main === module) {
  app.listen(port, '0.0.0.0', () => console.log(`[examsim] listening on http://0.0.0.0:${port}`));
}
module.exports = app;
