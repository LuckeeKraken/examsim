'use strict';
(async function () {
  // Already signed in? Go straight to the right place.
  try {
    const { user } = await GET('/api/auth/me');
    location.replace(user.role === 'admin' ? '/admin.html' : '/portal.html');
    return;
  } catch { /* not signed in */ }

  const s = await loadBranding(null);
  document.title = `Sign in - ${s.site_name}`;
  const hero = $('#hero');
  hero.append(
    s.logo_url ? h('img', { src: s.logo_url, alt: s.site_name + ' logo' }) : null,
    h('h1', null, s.site_name),
    h('p', null, s.tagline));
  $('#themeSlot').appendChild(h('button', { class: 'ghost', onclick: toggleTheme, 'aria-label': 'Toggle theme' }, 'Theme'));
  if (s.login_message) $('#loginMsg').textContent = s.login_message;
  if (new URLSearchParams(location.search).has('expired')) {
    $('#msg').appendChild(h('div', { class: 'alert warn' }, 'Your session has ended. Please sign in again.'));
  }

  $('#form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = $('#go'); btn.disabled = true;
    clear($('#msg'));
    try {
      const { user } = await POST('/api/auth/login', { username: $('#u').value, password: $('#p').value });
      location.href = user.role === 'admin' ? '/admin.html' : '/portal.html';
    } catch (err) {
      $('#msg').appendChild(h('div', { class: 'alert error', role: 'alert' }, err.message));
      btn.disabled = false; $('#p').select();
    }
  });
})();
