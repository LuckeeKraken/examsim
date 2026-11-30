'use strict';
/* Shared helpers: DOM builder, API client, theming, dialogs, formatting. No inline scripts anywhere (CSP). */

(function earlyTheme() {
  try { const t = localStorage.getItem('examsim_theme'); if (t) document.documentElement.setAttribute('data-theme', t); } catch { /* ignore */ }
})();

/* Make Element.append/prepend/replaceChildren ignore null/undefined/false (so `cond ? node : null` never renders "null"). */
['append', 'prepend', 'replaceChildren'].forEach((m) => {
  const orig = Element.prototype[m];
  Element.prototype[m] = function (...kids) { return orig.apply(this, kids.flat(Infinity).filter((k) => k !== null && k !== undefined && k !== false)); };
});

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

/** Tiny hyperscript: h('div', {class:'x', onclick:fn}, 'text', childNode, [more]) - text is always escaped. */
function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v === undefined || v === null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
      else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
      else if (k === 'dataset') Object.assign(el.dataset, v);
      else if (['value', 'checked', 'disabled', 'selected', 'htmlFor', 'indeterminate', 'draggable'].includes(k)) el[k] = v;
      else el.setAttribute(k, v === true ? '' : v);
    }
  }
  const add = (c) => {
    if (c === null || c === undefined || c === false) return;
    if (Array.isArray(c)) c.forEach(add);
    else el.appendChild(c instanceof Node ? c : document.createTextNode(String(c)));
  };
  kids.forEach(add);
  return el;
}
function clear(el) { while (el.firstChild) el.removeChild(el.firstChild); return el; }

/* ---------- API ---------- */
async function api(method, url, body) {
  const opts = { method, headers: {}, credentials: 'same-origin' };
  if (body instanceof FormData) opts.body = body;
  else if (body !== undefined) { opts.headers['Content-Type'] = 'application/json'; opts.body = JSON.stringify(body); }
  let res;
  try { res = await fetch(url, opts); } catch { throw new Error('Cannot reach the server. Check your connection.'); }
  let data = null;
  const ct = res.headers.get('content-type') || '';
  if (ct.includes('application/json')) data = await res.json().catch(() => null);
  if (!res.ok) {
    if (res.status === 401 && !url.includes('/auth/') && location.pathname !== '/') { location.href = '/?expired=1'; }
    const err = new Error((data && data.error) || `Request failed (${res.status})`);
    err.status = res.status;
    throw err;
  }
  return data;
}
const GET = (u) => api('GET', u);
const POST = (u, b) => api('POST', u, b === undefined ? {} : b);
const PUT = (u, b) => api('PUT', u, b);
const DEL = (u) => api('DELETE', u);

/* ---------- theming ---------- */
let SETTINGS = null;
function applyBranding(settings, user) {
  SETTINGS = settings;
  const root = document.documentElement;
  root.setAttribute('data-palette', settings.palette || 'pearson');
  if (settings.custom_accent) root.style.setProperty('--accent', settings.custom_accent);
  else root.style.removeProperty('--accent');
  let theme = null;
  try { theme = localStorage.getItem('examsim_theme'); } catch { /* ignore */ }
  theme = theme || (user && user.theme) || settings.default_theme || 'light';
  root.setAttribute('data-theme', theme);
  document.title = settings.site_name + (document.title && !document.title.startsWith(settings.site_name) ? ' - ' + document.title.split(' - ').pop() : '');
}
function toggleTheme() {
  const next = document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
  document.documentElement.setAttribute('data-theme', next);
  try { localStorage.setItem('examsim_theme', next); } catch { /* ignore */ }
  api('PUT', '/api/auth/theme', { theme: next }).catch(() => {});
}
const themeButton = () => h('button', { title: 'Switch light / dark theme', onclick: toggleTheme, 'aria-label': 'Toggle theme' }, 'Theme');

async function loadBranding(user) {
  const s = await GET('/api/public/settings');
  applyBranding(s, user);
  return s;
}

function brandNode(settings, href = '/') {
  return h('a', { class: 'brand', href },
    settings.logo_url ? h('img', { src: settings.logo_url, alt: '' }) : null,
    h('span', null, settings.site_name));
}

async function logout() { await POST('/api/auth/logout').catch(() => {}); location.href = '/'; }

/* ---------- toasts & dialogs ---------- */
function toast(msg, isError = false) {
  let host = $('.toast-host');
  if (!host) { host = h('div', { class: 'toast-host', role: 'status', 'aria-live': 'polite' }); document.body.appendChild(host); }
  const t = h('div', { class: 'toast' + (isError ? ' error' : '') }, msg);
  host.appendChild(t);
  setTimeout(() => t.remove(), isError ? 6000 : 3000);
}
const onError = (e) => toast(e.message || String(e), true);

/**
 * Modal dialog. body: Node. buttons: [{label, primary, danger, keepOpen, onClick(close)}]
 * Returns {close, el}. onClick may be async; throw to show an error and keep the dialog open.
 */
function openDialog({ title, body, buttons = [], width }) {
  const dlg = h('dialog', { style: width ? { maxWidth: width } : null });
  const close = () => { dlg.close(); dlg.remove(); };
  const foot = h('div', { class: 'dlg-foot' });
  buttons.forEach((b) => {
    const btn = h('button', {
      class: (b.primary ? 'primary ' : '') + (b.danger ? 'danger solid' : ''), type: 'button',
      onclick: async () => {
        if (!b.onClick) return close();
        btn.disabled = true;
        try { const r = await b.onClick(close); if (r !== false && !b.keepOpen) close(); } catch (e) { onError(e); } finally { btn.disabled = false; }
      },
    }, b.label);
    foot.appendChild(btn);
  });
  dlg.append(
    h('div', { class: 'dlg-head' }, h('h2', null, title), h('button', { class: 'ghost', 'aria-label': 'Close', onclick: close }, '✕')),
    h('div', { class: 'dlg-body' }, body), buttons.length ? foot : null);
  dlg.addEventListener('cancel', (e) => { e.preventDefault(); close(); });
  document.body.appendChild(dlg);
  dlg.showModal();
  return { close, el: dlg };
}

function confirmDialog(message, { confirm = 'Confirm', danger = false, title = 'Please confirm' } = {}) {
  return new Promise((resolve) => {
    let done = false;
    const d = openDialog({
      title, width: '460px', body: h('p', null, message),
      buttons: [
        { label: 'Cancel', onClick: () => { done = true; resolve(false); } },
        { label: confirm, primary: !danger, danger, onClick: () => { done = true; resolve(true); } },
      ],
    });
    d.el.addEventListener('close', () => { if (!done) resolve(false); });
  });
}

/* ---------- formatting ---------- */
function letter(i) { let s = ''; i++; while (i > 0) { const m = (i - 1) % 26; s = String.fromCharCode(65 + m) + s; i = Math.floor((i - 1) / 26); } return s; }
function fmtDate(v) {
  if (!v) return '-';
  const d = typeof v === 'number' ? new Date(v) : new Date(String(v).includes('T') ? v : String(v).replace(' ', 'T') + 'Z');
  return isNaN(d) ? '-' : d.toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
}
function fmtClock(sec) {
  sec = Math.max(0, Math.floor(sec));
  const hh = Math.floor(sec / 3600), mm = Math.floor((sec % 3600) / 60), ss = sec % 60;
  return `${hh ? hh + ':' : ''}${String(mm).padStart(hh ? 2 : 1, '0')}:${String(ss).padStart(2, '0')}`;
}
function fmtDuration(ms) { return ms == null ? '-' : fmtClock(ms / 1000); }
const TYPE_LABEL = { single: 'Single answer', multiple: 'Multiple answers', dragdrop: 'Drag & drop', ordering: 'Ordering', hotspot: 'Hotspot' };

/** Standard page bootstrap: returns {user, settings} or redirects to login. */
async function bootstrap({ admin = false } = {}) {
  let user;
  try { user = (await GET('/api/auth/me')).user; } catch { location.href = '/'; return new Promise(() => {}); }
  if (admin && user.role !== 'admin') { location.href = '/portal.html'; return new Promise(() => {}); }
  const settings = await loadBranding(user);
  return { user, settings };
}
