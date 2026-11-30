'use strict';
/* Admin: question editor dialog (all question types incl. hotspot drawing) and CSV import dialog. */

const rid = () => Array.from(crypto.getRandomValues(new Uint8Array(4))).map((b) => b.toString(16).padStart(2, '0')).join('');
const blankOpt = () => ({ id: rid(), text: '', correct: false });
const blankItem = () => ({ id: rid(), text: '' });

function defaultConfig(type, prev) {
  if (type === 'single' || type === 'multiple') {
    const opts = prev && prev.options ? prev.options : [blankOpt(), blankOpt(), blankOpt(), blankOpt()];
    if (type === 'single') { let seen = false; opts.forEach((o) => { if (o.correct && seen) o.correct = false; if (o.correct) seen = true; }); }
    return { options: opts };
  }
  if (type === 'dragdrop') return prev && prev.targets ? prev : { items: [blankItem(), blankItem(), blankItem()], targets: [{ id: rid(), text: '', answer: '' }, { id: rid(), text: '', answer: '' }] };
  if (type === 'ordering') return prev && prev.items && !prev.targets ? prev : { items: [blankItem(), blankItem(), blankItem()] };
  return prev && prev.regions ? prev : { regions: [], clicks: 1 };
}

/* ------------------------------------------------------------------ */
function questionDialog(examId, existing, sections, onSaved) {
  const st = {
    id: existing ? existing.id : null,
    type: existing ? existing.type : 'single',
    media_id: existing ? existing.media_id : null,
    image_url: existing ? existing.image_url : null,
    cfg: existing ? JSON.parse(JSON.stringify(existing.config)) : defaultConfig('single'),
  };
  const typeSel = h('select', { disabled: !!existing && false }, Object.entries(TYPE_LABEL).map(([v, l]) => h('option', { value: v, selected: v === st.type }, l)));
  const text = h('textarea', { rows: 4, placeholder: 'Question text…' }); text.value = existing ? existing.text : '';
  const expl = h('textarea', { rows: 2, placeholder: 'Shown to the candidate in the answer review (optional)' }); expl.value = existing ? existing.explanation : '';
  const section = h('input', { type: 'text', list: 'sectionList', placeholder: 'e.g. Networking Fundamentals', value: existing ? existing.section : '' });
  const weight = h('input', { type: 'number', min: '0.1', step: '0.1', value: existing ? existing.weight : 1 });
  const dl = h('datalist', { id: 'sectionList' }, sections.map((s) => h('option', { value: s })));
  const cfgBox = h('div');
  const imgBox = h('div');

  function drawImage() {
    clear(imgBox);
    const file = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/gif,image/webp', onchange: async () => {
      if (!file.files[0]) return;
      const fd = new FormData(); fd.append('file', file.files[0]);
      try { const m = await api('POST', '/api/admin/media', fd); st.media_id = m.id; st.image_url = m.url; drawImage(); drawConfig(); } catch (e) { onError(e); }
    } });
    imgBox.append(
      h('label', null, st.type === 'hotspot' ? 'Image (required for hotspots)' : 'Image / exhibit (optional)'),
      st.image_url ? h('div', { style: { marginBottom: '8px' } }, h('img', { class: 'preview-img', src: st.image_url, alt: 'Question image' })) : null,
      h('div', { class: 'row' }, file, st.image_url && st.type !== 'hotspot' ? h('button', { type: 'button', class: 'danger sm', onclick: () => { st.media_id = null; st.image_url = null; drawImage(); } }, 'Remove image') : null),
      h('div', { class: 'small muted' }, 'PNG, JPEG, GIF or WebP, up to 12 MB.'));
  }

  function drawConfig() {
    clear(cfgBox);
    ({ single: choiceEditor, multiple: choiceEditor, dragdrop: dragEditor, ordering: orderEditor, hotspot: hotspotEditor })[st.type](cfgBox, st);
  }

  typeSel.addEventListener('change', () => {
    st.type = typeSel.value;
    st.cfg = defaultConfig(st.type, st.cfg);
    drawImage(); drawConfig();
  });
  drawImage(); drawConfig();

  const body = h('div', null,
    h('div', { class: 'grid3' },
      h('div', { class: 'field' }, h('label', null, 'Question type'), typeSel),
      h('div', { class: 'field' }, h('label', null, 'Section / domain'), section, dl),
      h('div', { class: 'field' }, h('label', null, 'Weight'), weight, h('div', { class: 'small muted' }, 'Points = weight × scale so the exam totals 1000'))),
    h('div', { class: 'field' }, h('label', null, 'Question'), text),
    h('div', { class: 'field' }, imgBox),
    h('div', { class: 'field' }, cfgBox),
    h('div', { class: 'field' }, h('label', null, 'Explanation'), expl));

  openDialog({
    title: existing ? 'Edit question' : 'New question', body, width: '960px',
    buttons: [
      { label: 'Cancel' },
      { label: 'Save question', primary: true, onClick: async () => {
        const payload = { type: st.type, text: text.value, section: section.value, weight: Number(weight.value), explanation: expl.value, media_id: st.media_id, config: st.cfg };
        if (existing) await PUT(`/api/admin/questions/${existing.id}`, payload);
        else await POST(`/api/admin/exams/${examId}/questions`, payload);
        toast('Question saved'); onSaved();
      } },
    ],
  });
}

/* ---- single / multiple ---- */
function choiceEditor(box, st) {
  const multi = st.type === 'multiple';
  const opts = st.cfg.options;
  const draw = () => {
    clear(box);
    box.appendChild(h('label', null, multi ? 'Answer options (tick every correct answer)' : 'Answer options (select the single correct answer)'));
    opts.forEach((o, i) => {
      box.appendChild(h('div', { class: 'opt-row' },
        h('span', { class: 'letter' }, letter(i)),
        h('input', { type: 'text', value: o.text, placeholder: `Option ${letter(i)}`, oninput: (e) => { o.text = e.target.value; } }),
        h('label', { class: 'inline' }, h('input', { type: multi ? 'checkbox' : 'radio', name: 'correctOpt', checked: o.correct, onchange: (e) => { if (multi) o.correct = e.target.checked; else { opts.forEach((x) => { x.correct = false; }); o.correct = true; } } }), 'Correct'),
        h('button', { type: 'button', class: 'ghost danger sm', title: 'Remove option', disabled: opts.length <= 2, onclick: () => { opts.splice(i, 1); draw(); } }, '✕')));
    });
    box.appendChild(h('div', { class: 'row' },
      h('button', { type: 'button', class: 'sm', onclick: () => { opts.push(blankOpt()); draw(); } }, '+ Add option'),
      !multi ? h('button', { type: 'button', class: 'sm', onclick: () => { opts.splice(0, opts.length, { id: rid(), text: 'True', correct: true }, { id: rid(), text: 'False', correct: false }); draw(); } }, 'True / False template') : null,
      h('span', { class: 'small muted' }, `${opts.length} options - any number is allowed.`)));
  };
  draw();
}

/* ---- drag & drop ---- */
function dragEditor(box, st) {
  const c = st.cfg;
  const targetList = h('div');
  const fillTargets = () => {
    clear(targetList);
    c.targets.forEach((t, i) => targetList.appendChild(h('div', { class: 'grid2', style: { marginBottom: '6px', alignItems: 'center' } },
      h('input', { type: 'text', value: t.text, placeholder: `Target ${i + 1}`, oninput: (e) => { t.text = e.target.value; } }),
      h('div', { class: 'row' },
        h('select', { class: 'grow', onchange: (e) => { t.answer = e.target.value; } },
          h('option', { value: '' }, '- correct item -'),
          c.items.filter((x) => x.text.trim()).map((x) => h('option', { value: x.id, selected: t.answer === x.id }, x.text))),
        h('button', { type: 'button', class: 'ghost danger sm', onclick: () => { c.targets.splice(i, 1); fillTargets(); } }, '✕')))));
  };
  const draw = () => {
    clear(box);
    const itemList = h('div');
    c.items.forEach((it, i) => itemList.appendChild(h('div', { class: 'row', style: { marginBottom: '6px' } },
      h('input', { type: 'text', class: 'grow', value: it.text, placeholder: `Item ${i + 1}`, oninput: (e) => { it.text = e.target.value; }, onchange: fillTargets }),
      h('button', { type: 'button', class: 'ghost danger sm', onclick: () => { c.items.splice(i, 1); c.targets.forEach((t) => { if (t.answer === it.id) t.answer = ''; }); draw(); } }, '✕'))));
    fillTargets();
    box.append(
      h('div', { class: 'small muted', style: { marginBottom: '8px' } }, 'Candidates drag items onto targets. Add extra items with no matching target to act as distractors.'),
      h('div', { class: 'grid2' },
        h('div', null, h('label', null, 'Draggable items'), itemList, h('button', { type: 'button', class: 'sm', onclick: () => { c.items.push(blankItem()); draw(); } }, '+ Add item')),
        h('div', null, h('label', null, 'Drop targets & their correct item'), targetList, h('button', { type: 'button', class: 'sm', onclick: () => { c.targets.push({ id: rid(), text: '', answer: '' }); fillTargets(); } }, '+ Add target'))));
  };
  draw();
}

/* ---- ordering ---- */
function orderEditor(box, st) {
  const items = st.cfg.items;
  const draw = () => {
    clear(box);
    box.appendChild(h('label', null, 'Items in the CORRECT order (candidates see them shuffled)'));
    items.forEach((it, i) => box.appendChild(h('div', { class: 'row', style: { marginBottom: '6px' } },
      h('span', { class: 'letter', style: { width: '26px', fontWeight: 700, color: 'var(--muted)' } }, String(i + 1)),
      h('input', { type: 'text', class: 'grow', value: it.text, oninput: (e) => { it.text = e.target.value; } }),
      h('button', { type: 'button', class: 'sm', disabled: i === 0, onclick: () => { [items[i - 1], items[i]] = [items[i], items[i - 1]]; draw(); } }, '▲'),
      h('button', { type: 'button', class: 'sm', disabled: i === items.length - 1, onclick: () => { [items[i + 1], items[i]] = [items[i], items[i + 1]]; draw(); } }, '▼'),
      h('button', { type: 'button', class: 'ghost danger sm', disabled: items.length <= 2, onclick: () => { items.splice(i, 1); draw(); } }, '✕'))));
    box.appendChild(h('button', { type: 'button', class: 'sm', onclick: () => { items.push(blankItem()); draw(); } }, '+ Add item'));
  };
  draw();
}

/* ---- hotspot: draw rectangles / ellipses / polygons on the image ---- */
function hotspotEditor(box, st) {
  const c = st.cfg;
  if (!st.image_url) { box.appendChild(h('div', { class: 'alert warn' }, 'Upload an image above, then draw the clickable regions on it.')); return; }
  let tool = 'rect';
  let poly = [];          // in-progress polygon points
  let drag = null;        // in-progress rect/ellipse
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 100 100'); svg.setAttribute('preserveAspectRatio', 'none');
  const img = h('img', { src: st.image_url, alt: 'Hotspot image', draggable: false });
  const stage = h('div', { class: 'hs-stage drawing' }, img, svg);
  const list = h('div');
  const clicks = h('input', { type: 'number', min: 1, max: 20, value: c.clicks || 1, style: { width: '80px' }, onchange: (e) => { c.clicks = Math.max(1, Math.min(20, Number(e.target.value) || 1)); } });
  const status = h('div', { class: 'small muted' });
  const toolBtns = {};

  const pos = (e) => {
    const r = img.getBoundingClientRect();
    return { x: Math.min(100, Math.max(0, ((e.clientX - r.left) / r.width) * 100)), y: Math.min(100, Math.max(0, ((e.clientY - r.top) / r.height) * 100)) };
  };
  const round = (n) => Math.round(n * 100) / 100;

  function paint() {
    clear(svg);
    c.regions.forEach((r) => svg.appendChild(QR.regionShape(r, 'hs-region ' + (r.correct ? 'correct' : 'other'))));
    if (drag) {
      const d = rectOf(drag);
      svg.appendChild(QR.regionShape({ shape: tool, ...d }, 'hs-region draft'));
    }
    if (poly.length) {
      const pl = document.createElementNS(NS, 'polyline');
      pl.setAttribute('points', poly.map((p) => p.join(',')).join(' ')); pl.setAttribute('class', 'hs-region draft'); pl.setAttribute('fill', 'none'); pl.setAttribute('vector-effect', 'non-scaling-stroke');
      svg.appendChild(pl);
      poly.forEach((p) => { const dot = document.createElementNS(NS, 'circle'); dot.setAttribute('cx', p[0]); dot.setAttribute('cy', p[1]); dot.setAttribute('r', '0.8'); dot.setAttribute('fill', '#0b6bcb'); svg.appendChild(dot); });
    }
    status.textContent = tool === 'poly'
      ? (poly.length ? `${poly.length} point(s) - click to add more, then "Finish polygon" (or double-click). Esc cancels.` : 'Polygon: click points around the area.')
      : `Drag on the image to draw a ${tool === 'rect' ? 'rectangle' : 'ellipse'}.`;
    finishBtn.classList.toggle('hidden', tool !== 'poly' || poly.length < 3);
  }
  const rectOf = (d) => ({ x: Math.min(d.x0, d.x1), y: Math.min(d.y0, d.y1), w: Math.abs(d.x1 - d.x0), h: Math.abs(d.y1 - d.y0) });

  function drawList() {
    clear(list);
    if (!c.regions.length) { list.appendChild(h('div', { class: 'muted small' }, 'No regions yet.')); return; }
    c.regions.forEach((r, i) => list.appendChild(h('div', { class: 'row', style: { marginBottom: '6px' } },
      h('span', { class: 'badge' }, `${i + 1} · ${r.shape}`),
      h('input', { type: 'text', class: 'grow', value: r.label || '', placeholder: 'Label (optional, admin only)', oninput: (e) => { r.label = e.target.value; } }),
      h('label', { class: 'inline' }, h('input', { type: 'checkbox', checked: r.correct, onchange: (e) => { r.correct = e.target.checked; if (!c.clicksTouched) { c.clicks = Math.max(1, c.regions.filter((x) => x.correct).length); clicks.value = c.clicks; } paint(); } }), 'Correct'),
      h('button', { type: 'button', class: 'ghost danger sm', onclick: () => { c.regions.splice(i, 1); paint(); drawList(); } }, '✕'))));
  }

  const finishBtn = h('button', { type: 'button', class: 'sm primary hidden', onclick: finishPoly }, 'Finish polygon');
  function finishPoly() {
    if (poly.length >= 3) { c.regions.push({ id: rid(), label: '', shape: 'poly', points: poly.map((p) => [round(p[0]), round(p[1])]), correct: !c.regions.length }); }
    poly = []; paint(); drawList();
  }

  stage.addEventListener('pointerdown', (e) => {
    if (tool === 'poly' || e.button !== 0) return;
    const p = pos(e); drag = { x0: p.x, y0: p.y, x1: p.x, y1: p.y };
    stage.setPointerCapture(e.pointerId); paint();
  });
  stage.addEventListener('pointermove', (e) => { if (!drag) return; const p = pos(e); drag.x1 = p.x; drag.y1 = p.y; paint(); });
  stage.addEventListener('pointerup', () => {
    if (!drag) return;
    const d = rectOf(drag); drag = null;
    if (d.w > 0.8 && d.h > 0.8) c.regions.push({ id: rid(), label: '', shape: tool, x: round(d.x), y: round(d.y), w: round(d.w), h: round(d.h), correct: !c.regions.length });
    paint(); drawList();
  });
  stage.addEventListener('click', (e) => { if (tool !== 'poly') return; const p = pos(e); poly.push([p.x, p.y]); paint(); });
  stage.addEventListener('dblclick', () => { if (tool === 'poly') finishPoly(); });
  const onKey = (e) => { if (e.key === 'Escape' && poly.length) { e.preventDefault(); e.stopPropagation(); poly = []; paint(); } };
  box.addEventListener('keydown', onKey);

  const mkTool = (key, label) => { toolBtns[key] = h('button', { type: 'button', class: 'sm', onclick: () => { tool = key; poly = []; Object.entries(toolBtns).forEach(([k, b]) => b.classList.toggle('primary', k === key)); paint(); } }, label); return toolBtns[key]; };
  box.append(
    h('label', null, 'Hotspot regions - draw the clickable areas, then tick which are correct'),
    h('div', { class: 'row', style: { marginBottom: '8px' } }, mkTool('rect', '▭ Rectangle'), mkTool('ellipse', '◯ Ellipse'), mkTool('poly', '⬠ Polygon'), finishBtn, h('div', { class: 'grow' }),
      h('label', { class: 'inline' }, 'Clicks allowed', clicks)),
    status, stage, h('div', { style: { marginTop: '12px' } }, list),
    h('div', { class: 'small muted' }, 'Candidates click on the image. The answer is correct when every correct region contains a click and no click lands outside the correct regions. Regions are invisible to candidates.'));
  toolBtns.rect.classList.add('primary');
  img.addEventListener('load', paint);
  paint(); drawList();
  clicks.addEventListener('change', () => { c.clicksTouched = true; });
}

/* ------------------------------------------------------------------ */
function csvImportDialog(examId, onDone) {
  const csv = h('input', { type: 'file', accept: '.csv,text/csv' });
  const imgs = h('input', { type: 'file', accept: 'image/*', multiple: true });
  const replace = h('input', { type: 'checkbox' });
  const out = h('div');
  const help = h('div', { class: 'small muted' },
    'Required columns: ', h('code', null, 'question'), ' and ', h('code', null, 'correct'), '. Add as many ', h('code', null, 'option_a, option_b, option_c…'), ' columns as you need (any count). ',
    'Optional: ', h('code', null, 'type, weight, section, explanation, image'), '. ', h('code', null, 'correct'), ' accepts letters ("B" or "A,C"), numbers, or the option text. ',
    'Types: single, multiple, truefalse, ordering (options listed in correct order), dragdrop (', h('code', null, 'pairs'), ' = "item => target | item => target", optional ', h('code', null, 'distractors'), '). ',
    'Put an image file name in the ', h('code', null, 'image'), ' column and upload the image files below. Hotspot questions are created in the editor.');

  async function run(dry) {
    if (!csv.files[0]) throw new Error('Choose a CSV file first');
    const fd = new FormData();
    fd.append('csv', csv.files[0]);
    [...imgs.files].forEach((f) => fd.append('images', f));
    fd.append('dry_run', String(dry)); fd.append('replace', String(replace.checked));
    const r = await api('POST', `/api/admin/exams/${examId}/import-csv`, fd);
    clear(out);
    const n = dry ? r.questions : r.imported;
    out.appendChild(h('div', { class: 'alert ' + (r.errors.length ? 'warn' : 'ok') }, dry ? `${n} question(s) are valid.` : `Imported ${n} question(s).`, r.errors.length ? ` ${r.errors.length} row(s) have problems:` : ''));
    if (r.errors.length) out.appendChild(h('div', { class: 'code', style: { maxHeight: '180px' } }, r.errors.map((e) => `${e.row ? 'Row ' + e.row + ': ' : ''}${e.message}`).join('\n')));
    if (!dry && n) { toast(`Imported ${n} questions`); onDone(); return true; }
    return false;
  }
  openDialog({
    title: 'Import questions from CSV', width: '760px',
    body: h('div', null, help,
      h('p', null, h('a', { href: '/api/admin/csv-template' }, '⬇ Download CSV template')),
      h('div', { class: 'field' }, h('label', null, 'CSV file'), csv),
      h('div', { class: 'field' }, h('label', null, 'Images referenced by the CSV (optional, select several)'), imgs),
      h('label', { class: 'inline' }, replace, 'Replace all existing questions in this exam'), out),
    buttons: [
      { label: 'Close' },
      { label: 'Validate only', keepOpen: true, onClick: async () => { await run(true); return false; } },
      { label: 'Import', primary: true, keepOpen: true, onClick: async (close) => { if (await run(false)) close(); return false; } },
    ],
  });
}
