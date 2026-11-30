'use strict';
/**
 * Question renderer shared by the exam simulator and the result review screens.
 *   QR.render(q, answer, { onChange(answer), review: bool })
 * In review mode `q` carries the correct answer (q.correct / q.regions) and the widget is read-only.
 */
const QR = (() => {
  const mk = (tag, cls, ...kids) => h(tag, cls ? { class: cls } : null, ...kids);

  function render(q, answer, opts = {}) {
    const root = mk('div', `qr qr-${q.type}`);
    root.appendChild(mk('div', 'q-text', q.text));
    if (q.image && q.type !== 'hotspot') {
      root.appendChild(mk('div', 'q-image', h('img', { src: q.image, alt: 'Exhibit for this question' })));
    }
    const body = mk('div', 'q-body');
    root.appendChild(body);
    ({ single: choice, multiple: choice, dragdrop, ordering, hotspot })[q.type](body, q, answer, opts);
    return root;
  }

  /* ---------------- single / multiple choice ---------------- */
  function choice(body, q, answer, opts) {
    const multi = q.type === 'multiple';
    const picked = new Set(multi ? (answer || []) : answer ? [answer] : []);
    const correct = opts.review ? new Set(multi ? q.correct : [q.correct]) : null;
    if (multi) body.appendChild(mk('div', 'q-hint', `Choose ${q.choose}.`));
    else if (!opts.review) body.appendChild(mk('div', 'q-hint', 'Choose one answer.'));
    const name = `q${q.id}-${Math.random().toString(36).slice(2, 7)}`;
    q.options.forEach((o, i) => {
      const input = h('input', {
        type: multi ? 'checkbox' : 'radio', name, checked: picked.has(o.id), disabled: !!opts.review,
        onchange: () => {
          if (multi) { input.checked ? picked.add(o.id) : picked.delete(o.id); opts.onChange([...picked]); }
          else { picked.clear(); picked.add(o.id); opts.onChange(o.id); }
          $$('.opt', body).forEach((el) => el.classList.toggle('sel', el.querySelector('input').checked));
        },
      });
      let cls = 'opt' + (picked.has(o.id) ? ' sel' : '');
      let mark = null;
      if (correct) {
        const isC = correct.has(o.id), isP = picked.has(o.id);
        if (isC) { cls += ' is-correct'; mark = mk('span', 'mark ok', isP ? '✓ Your answer (correct)' : '✓ Correct answer'); }
        else if (isP) { cls += ' is-wrong'; mark = mk('span', 'mark bad', '✗ Your answer'); }
      }
      body.appendChild(h('label', { class: cls, dataset: { id: o.id } }, input, mk('span', 'letter', letter(i) + '.'), mk('span', 'otext', o.text), mark));
    });
  }

  /* ---------------- drag & drop (match items to targets) ---------------- */
  function dragdrop(body, q, answer, opts) {
    const place = { ...(answer || {}) };
    let sel = null;
    const itemText = new Map(q.items.map((i) => [i.id, i.text]));
    const commit = () => { opts.onChange(Object.keys(place).length ? { ...place } : null); draw(); };
    const unplace = (itemId) => { for (const t of Object.keys(place)) if (place[t] === itemId) delete place[t]; };

    function draw() {
      clear(body);
      if (opts.review) {
        body.appendChild(mk('div', 'q-hint', 'Your matches:'));
        q.targets.forEach((t) => {
          const mine = place[t.id], right = q.correct[t.id];
          const ok = mine === right;
          body.appendChild(mk('div', 'dd-row review',
            mk('div', 'dd-target-label', t.text),
            mk('div', 'dd-slot ' + (ok ? 'is-correct' : 'is-wrong'), mine ? mk('span', 'chip', itemText.get(mine)) : mk('span', 'muted', '(no answer)')),
            ok ? mk('span', 'mark ok', '✓') : mk('span', 'mark bad', `✗ Correct: ${itemText.get(right)}`)));
        });
        return;
      }
      body.appendChild(mk('div', 'q-hint', 'Drag each item onto its target (or click an item, then click a target).'));
      const used = new Set(Object.values(place));
      const allow = (e) => { e.preventDefault(); };
      const pool = h('div', {
        class: 'dd-pool', ondragover: allow,
        ondrop: (e) => { e.preventDefault(); const id = e.dataTransfer.getData('text/plain'); if (itemText.has(id)) { unplace(id); sel = null; commit(); } },
      });
      q.items.filter((i) => !used.has(i.id)).forEach((i) => pool.appendChild(chip(i.id, i.text)));
      if (!pool.firstChild) pool.appendChild(mk('span', 'muted small', 'All items placed'));
      const targets = mk('div', 'dd-targets');
      q.targets.forEach((t) => {
        const cur = place[t.id];
        const slot = h('div', {
          class: 'dd-slot' + (cur ? ' filled' : ''), tabindex: 0, ondragover: allow,
          ondrop: (e) => { e.preventDefault(); const id = e.dataTransfer.getData('text/plain'); if (itemText.has(id)) { unplace(id); place[t.id] = id; sel = null; commit(); } },
          onclick: () => { if (sel && !cur) { unplace(sel); place[t.id] = sel; sel = null; commit(); } else if (cur && !sel) { delete place[t.id]; commit(); } else if (sel && cur) { unplace(sel); place[t.id] = sel; sel = null; commit(); } },
          onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.currentTarget.click(); } },
        }, cur ? chip(cur, itemText.get(cur), true) : mk('span', 'muted small', sel ? 'Click to place here' : 'Drop here'));
        targets.appendChild(mk('div', 'dd-row', mk('div', 'dd-target-label', t.text), slot));
      });
      body.append(mk('div', 'dd-layout', mk('div', 'dd-col', mk('div', 'dd-title', 'Items'), pool), mk('div', 'dd-col grow', mk('div', 'dd-title', 'Targets'), targets)));
    }
    function chip(id, text, inSlot) {
      return h('span', {
        class: 'chip' + (sel === id ? ' picked' : ''), draggable: true, tabindex: 0, title: inSlot ? 'Click to remove' : 'Drag or click',
        ondragstart: (e) => { e.dataTransfer.setData('text/plain', id); e.dataTransfer.effectAllowed = 'move'; },
        onclick: (e) => { if (inSlot) return; e.stopPropagation(); sel = sel === id ? null : id; draw(); },
        onkeydown: (e) => { if ((e.key === 'Enter' || e.key === ' ') && !inSlot) { e.preventDefault(); e.currentTarget.click(); } },
      }, text);
    }
    draw();
  }

  /* ---------------- ordering ---------------- */
  function ordering(body, q, answer, opts) {
    const byId = new Map(q.items.map((i) => [i.id, i.text]));
    let order = answer ? answer.slice() : q.items.map((i) => i.id);
    const move = (from, to) => {
      if (to < 0 || to >= order.length || from === to) return;
      const [x] = order.splice(from, 1); order.splice(to, 0, x);
      opts.onChange(order.slice()); draw();
    };
    function draw() {
      clear(body);
      if (opts.review) {
        const list = (ids, title, judge) => mk('div', 'ord-col',
          mk('div', 'dd-title', title),
          mk('ol', 'ord-list', ids.map((id, i) => mk('li', 'ord-item' + (judge ? (id === q.correct[i] ? ' is-correct' : ' is-wrong') : ''), mk('span', 'otext', byId.get(id))))));
        body.appendChild(mk('div', 'ord-review', list(order, 'Your order', true), list(q.correct, 'Correct order', false)));
        return;
      }
      body.appendChild(mk('div', 'q-hint', 'Arrange the items in the correct order: drag them, or use the arrows.'));
      const ol = mk('ol', 'ord-list');
      order.forEach((id, i) => {
        ol.appendChild(h('li', {
          class: 'ord-item', draggable: true,
          ondragstart: (e) => { e.dataTransfer.setData('text/plain', String(i)); e.dataTransfer.effectAllowed = 'move'; },
          ondragover: (e) => e.preventDefault(),
          ondrop: (e) => { e.preventDefault(); move(Number(e.dataTransfer.getData('text/plain')), i); },
        },
        mk('span', 'grip', '☰'), mk('span', 'otext', byId.get(id)),
        h('button', { type: 'button', class: 'sm', 'aria-label': 'Move up', disabled: i === 0, onclick: () => move(i, i - 1) }, '▲'),
        h('button', { type: 'button', class: 'sm', 'aria-label': 'Move down', disabled: i === order.length - 1, onclick: () => move(i, i + 1) }, '▼')));
      });
      body.appendChild(ol);
    }
    draw();
  }

  /* ---------------- hotspot ---------------- */
  function inRegion(p, r) {
    if (r.shape === 'rect') return p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h;
    if (r.shape === 'ellipse') { const rx = r.w / 2, ry = r.h / 2; return (((p.x - (r.x + rx)) / rx) ** 2 + ((p.y - (r.y + ry)) / ry) ** 2) <= 1; }
    let inside = false;
    for (let i = 0, j = r.points.length - 1; i < r.points.length; j = i++) {
      const [xi, yi] = r.points[i], [xj, yj] = r.points[j];
      if ((yi > p.y) !== (yj > p.y) && p.x < ((xj - xi) * (p.y - yi)) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  }
  const NS = 'http://www.w3.org/2000/svg';
  function regionShape(r, cls) {
    let el;
    if (r.shape === 'rect') { el = document.createElementNS(NS, 'rect'); el.setAttribute('x', r.x); el.setAttribute('y', r.y); el.setAttribute('width', r.w); el.setAttribute('height', r.h); }
    else if (r.shape === 'ellipse') { el = document.createElementNS(NS, 'ellipse'); el.setAttribute('cx', r.x + r.w / 2); el.setAttribute('cy', r.y + r.h / 2); el.setAttribute('rx', r.w / 2); el.setAttribute('ry', r.h / 2); }
    else { el = document.createElementNS(NS, 'polygon'); el.setAttribute('points', r.points.map((p) => p.join(',')).join(' ')); }
    el.setAttribute('class', cls); el.setAttribute('vector-effect', 'non-scaling-stroke');
    return el;
  }

  function hotspot(body, q, answer, opts) {
    let pts = (answer || []).map((p) => ({ x: p.x, y: p.y }));
    const img = h('img', { src: q.image, alt: 'Click on this image to answer', draggable: false });
    const stage = mk('div', 'hs-stage' + (opts.review ? '' : ' live'), img);
    const info = mk('div', 'q-hint');
    const pinLayer = mk('div', 'hs-pins');
    if (opts.review) {
      const svg = document.createElementNS(NS, 'svg');
      svg.setAttribute('viewBox', '0 0 100 100'); svg.setAttribute('preserveAspectRatio', 'none');
      q.regions.forEach((r) => svg.appendChild(regionShape(r, r.correct ? 'hs-region correct' : 'hs-region other')));
      stage.appendChild(svg);
    }
    stage.appendChild(pinLayer);
    function drawPins() {
      clear(pinLayer);
      pts.forEach((p, i) => {
        let cls = 'hs-pin';
        if (opts.review) cls += q.regions.some((r) => r.correct && inRegion(p, r)) ? ' ok' : ' bad';
        pinLayer.appendChild(h('div', {
          class: cls, style: { left: p.x + '%', top: p.y + '%' }, title: opts.review ? '' : 'Click to remove',
          onclick: (e) => { e.stopPropagation(); if (opts.review) return; pts.splice(i, 1); opts.onChange(pts.length ? pts.map((x) => ({ ...x })) : null); drawPins(); },
        }, String(i + 1)));
      });
      info.textContent = opts.review
        ? `Your clicks are shown as numbered pins; the green area${q.regions.filter((r) => r.correct).length > 1 ? 's are' : ' is'} correct.`
        : `Click on the image to place ${q.clicks > 1 ? `up to ${q.clicks} markers` : 'your marker'} (${pts.length} of ${q.clicks} used). Click a marker to remove it.`;
    }
    if (!opts.review) {
      stage.addEventListener('click', (e) => {
        const rc = img.getBoundingClientRect();
        const x = ((e.clientX - rc.left) / rc.width) * 100, y = ((e.clientY - rc.top) / rc.height) * 100;
        if (x < 0 || x > 100 || y < 0 || y > 100) return;
        if (pts.length >= q.clicks) { if (q.clicks === 1) pts = []; else pts.shift(); }
        pts.push({ x: Math.round(x * 100) / 100, y: Math.round(y * 100) / 100 });
        opts.onChange(pts.map((p) => ({ ...p })));
        drawPins();
      });
    }
    body.append(info, stage);
    drawPins();
  }

  return { render, inRegion, regionShape };
})();
