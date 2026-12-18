// TreatIQ — X-ray review UI (mounted in app.html's Radiographic Analysis card).
// Films → pass 1 charting + pass 2 radiolucency (per film) → dentist review on the tooth chart
// → radiology report. Exposes window.TreatIQXray for the treatment-plan generator.
// Depends on xray/lib.js (window.TreatIQLib).
(function () {
  'use strict';
  const L = window.TreatIQLib;
  const root = document.getElementById('xr');
  if (!L || !root) return;

  const MAX_BODY = 4.2e6; // Vercel rejects request bodies over 4.5 MB

  const REGIONS = [
    ['auto', 'Region: auto-detect'],
    ['Maxillary right posterior (#1–#5)', 'Max R posterior (#1–5)'],
    ['Maxillary right canine/premolar (#4–#6)', 'Max R canine/PM (#4–6)'],
    ['Maxillary anterior (#6–#11)', 'Max anterior (#6–11)'],
    ['Maxillary left canine/premolar (#11–#13)', 'Max L canine/PM (#11–13)'],
    ['Maxillary left posterior (#12–#16)', 'Max L posterior (#12–16)'],
    ['Mandibular left posterior (#17–#21)', 'Mand L posterior (#17–21)'],
    ['Mandibular left canine/premolar (#20–#22)', 'Mand L canine/PM (#20–22)'],
    ['Mandibular anterior (#22–#27)', 'Mand anterior (#22–27)'],
    ['Mandibular right canine/premolar (#27–#29)', 'Mand R canine/PM (#27–29)'],
    ['Mandibular right posterior (#28–#32)', 'Mand R posterior (#28–32)'],
    ['Right bitewing (#1–#5 and #28–#32 region)', 'Bitewing right'],
    ['Left bitewing (#12–#16 and #17–#21 region)', 'Bitewing left'],
    ['Full dentition (panoramic)', 'Full / panoramic']
  ];
  const FILM_TYPES = [['auto', 'Type: auto-detect'], ['periapical', 'Periapical'], ['bitewing', 'Bitewing'], ['panoramic', 'Panoramic']];
  const STATUSES = ['present', 'missing', 'implant', 'pontic', 'root_tip', 'impacted', 'unerupted', 'not_in_field', 'not_evaluable'];
  const SURFACES = ['mesial', 'distal', 'occlusal', 'buccal', 'lingual', 'cervical_mesial', 'cervical_distal', 'root_mesial', 'root_distal', 'periapical', 'furcation', 'crestal_bone_mesial', 'crestal_bone_distal', 'pulp', 'other'];
  const CATEGORIES = ['caries', 'recurrent_caries', 'root_caries', 'periapical_radiolucency', 'widened_pdl', 'furcation_involvement', 'bone_loss_horizontal', 'bone_loss_vertical', 'resorption', 'fracture', 'other'];
  const SHORT = { present: '', missing: 'MISS', implant: 'IMPL', pontic: 'PONT', root_tip: 'ROOT', impacted: 'IMPAC', unerupted: 'UNER', not_in_field: '—', not_evaluable: 'N/E' };

  const emptyOverrides = () => ({ status: {}, reviews: {}, added: {}, notes: {} });
  const state = {
    orientation: 'viewer', films: [], overrides: emptyOverrides(), selected: null,
    report: null, reportKey: null, reportBusy: false, reportError: null, reportDate: null
  };
  let seq = 0, addSeq = 0;
  const $ = s => root.querySelector(s);
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const lab = L.label;
  const fmtDate = d => (d || new Date()).toLocaleDateString('en-GB', { day: '2-digit', month: 'long', year: 'numeric' });

  function toast(msg) {
    const t = $('#xrToast'); t.textContent = msg; t.hidden = false;
    clearTimeout(toast.h); toast.h = setTimeout(() => { t.hidden = true; }, 4500);
  }

  // ---------- image prep ----------
  function canvas(w, h) { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; }
  function scaledUrl(src, maxLong, q) {
    const s = Math.min(1, maxLong / Math.max(src.width, src.height));
    const c = canvas(Math.round(src.width * s), Math.round(src.height * s));
    const ctx = c.getContext('2d'); ctx.imageSmoothingQuality = 'high'; ctx.drawImage(src, 0, 0, c.width, c.height);
    return c.toDataURL('image/jpeg', q ?? 0.92);
  }
  function loadImage(file) {
    return new Promise((res, rej) => {
      const url = URL.createObjectURL(file), im = new Image();
      im.onload = () => { URL.revokeObjectURL(url); res(im); };
      im.onerror = () => { URL.revokeObjectURL(url); rej(new Error('Could not read this image. DICOM is not supported — export it as PNG or JPEG.')); };
      im.src = url;
    });
  }

  async function prepareFilm(film, file) {
    const im = await loadImage(file);
    const w = im.naturalWidth, h = im.naturalHeight;
    film.w = w; film.h = h;
    const s = Math.min(1, 2400 / Math.max(w, h));
    const cw = Math.round(w * s), ch = Math.round(h * s);
    const c = canvas(cw, ch), ctx = c.getContext('2d');
    ctx.fillStyle = '#000'; ctx.fillRect(0, 0, cw, ch);
    ctx.drawImage(im, 0, 0, cw, ch);
    const gray = L.toGray(ctx.getImageData(0, 0, cw, ch).data, cw * ch);
    film.warnings = L.resolutionWarnings(w, h, L.blankFraction(gray));
    film.lowRes = film.warnings.some(x => x.code === 'lowres');
    const enh = L.clahe(gray, cw, ch, { tilesX: 8, tilesY: 8, clipLimit: 2.0 });
    const ec = canvas(cw, ch), ectx = ec.getContext('2d'), eid = ectx.createImageData(cw, ch);
    for (let i = 0, j = 0; i < enh.length; i++, j += 4) { eid.data[j] = eid.data[j + 1] = eid.data[j + 2] = enh[i]; eid.data[j + 3] = 255; }
    ectx.putImageData(eid, 0, 0);
    film.origCanvas = c; film.enhCanvas = ec;
    film.origUrl = scaledUrl(c, 1568); film.enhUrl = scaledUrl(ec, 1568);
    film.thumbOrig = scaledUrl(c, 240, 0.85); film.thumbEnh = scaledUrl(ec, 240, 0.85);
  }

  // Zoomed tiles of the enhanced film, added until the request would pass the size budget.
  function makeTiles(film, budget) {
    const src = film.enhCanvas, W = src.width, H = src.height;
    const type = film.inventory?.film_type_detected || (film.filmType !== 'auto' ? film.filmType : L.guessTilingType(W, H));
    const out = []; let used = 0;
    for (const r of L.tileGrid(type, W, H)) {
      const tw = r.x1 - r.x0, th = r.y1 - r.y0;
      const sc = Math.min(2.5, Math.max(1, 1200 / Math.max(tw, th)), 1568 / Math.max(tw, th));
      const c = canvas(Math.round(tw * sc), Math.round(th * sc)), ctx = c.getContext('2d');
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(src, r.x0, r.y0, tw, th, 0, 0, c.width, c.height);
      const image = c.toDataURL('image/jpeg', 0.85);
      if (used + image.length > budget) break;
      used += image.length;
      out.push({ image, x0: r.x0 / W * 100, x1: r.x1 / W * 100, y0: r.y0 / H * 100, y1: r.y1 / H * 100 });
    }
    return out;
  }

  // ---------- API ----------
  async function post(url, body) {
    const payload = JSON.stringify(body);
    if (payload.length > 4.4e6) throw new Error('These images are too large to send in one request. Try a smaller export of the film.');
    const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: payload });
    const raw = await r.text();
    let data = {};
    try { data = JSON.parse(raw); } catch (e) { /* non-JSON error page */ }
    if (!r.ok) throw new Error(data.error || (r.status === 413 ? 'The request was too large.' : r.status === 504 ? 'The analysis took too long. Please try again.' : `Request failed (${r.status})`));
    return data;
  }

  async function analyzeFilm(film) {
    if (!film || film.status === 'analyzing' || film.status === 'preparing') return;
    film.status = 'analyzing'; film.error = null; film.inventory = null; film.lucency = null;
    film.stage = 'Pass 1 of 2 — charting teeth'; render();
    try {
      const meta = { filmType: film.filmType, region: film.region, orientation: state.orientation, width: film.w, height: film.h, lowRes: film.lowRes };
      film.inventory = await post('/api/xray/inventory', { ...meta, image: film.origUrl });
      film.stage = 'Pass 2 of 2 — radiolucency review'; render();
      const toothMap = film.inventory.teeth.filter(t => t.visible && t.status !== 'missing')
        .map(t => ({ tooth: t.tooth, status: t.status, x_pct: t.x_pct, y_pct: t.y_pct }));
      const budget = MAX_BODY - film.origUrl.length - film.enhUrl.length - 20000;
      film.lucency = await post('/api/xray/radiolucency', {
        ...meta, filmTypeDetected: film.inventory.film_type_detected,
        original: film.origUrl, enhanced: film.enhUrl, tiles: makeTiles(film, budget),
        toothMap, flagged: film.inventory.teeth_flagged_for_review
      });
      film.status = 'done'; film.orientationAtAnalysis = state.orientation;
    } catch (e) {
      film.status = 'error'; film.error = e.message;
    }
    render();
  }

  async function analyzeAll() {
    for (const f of state.films) {
      if (f.status === 'ready' || (f.status === 'error' && !f.unusable) || (f.status === 'done' && f.orientationAtAnalysis !== state.orientation)) await analyzeFilm(f);
    }
  }

  async function addFiles(files) {
    for (const file of files) {
      if (/\.dcm$/i.test(file.name)) { toast('DICOM files are not supported yet — export as PNG or JPEG.'); continue; }
      const film = { id: 'f' + (++seq), name: file.name, filmType: 'auto', region: 'auto', status: 'preparing', warnings: [], showEnh: false };
      state.films.push(film); render();
      try { await prepareFilm(film, file); film.status = 'ready'; }
      catch (e) { film.status = 'error'; film.error = e.message; film.unusable = true; }
      render();
    }
  }

  // ---------- report ----------
  const doneFilms = () => state.films.filter(f => f.status === 'done');
  const chart = () => L.computeChart(state.films, state.overrides);
  const reportKey = c => L.chartToText(c, true) + '|' + ($('#xrIndication').value || '') + '|' + doneFilms().map(f => f.id).join(',');

  async function generateReport() {
    const c = chart(), films = doneFilms();
    const images = []; let used = 0;
    for (const f of films.slice(0, 6)) {
      if (used + f.origUrl.length > MAX_BODY - 60000) break;
      used += f.origUrl.length;
      images.push({ name: f.name, filmType: f.inventory?.film_type_detected || f.filmType, image: f.origUrl });
    }
    const body = {
      chartText: L.chartToText(c, true), orientation: state.orientation,
      indication: $('#xrIndication').value.trim(),
      films: films.map(f => ({ name: f.name, filmType: f.inventory?.film_type_detected || f.filmType, region: f.region })),
      images
    };
    state.reportBusy = true; state.reportError = null; render();
    try { state.report = await post('/api/xray/report', body); state.reportKey = reportKey(c); state.reportDate = new Date(); }
    catch (e) { state.reportError = e.message; }
    state.reportBusy = false; render();
    if (state.report) document.dispatchEvent(new CustomEvent('treatiq:xray-report'));
  }

  // The report as a printable document section (also used in the treatment-plan document).
  function reportHTML(r, date) {
    const sd = r.study_details || {}, f = r.findings || {};
    const ul = a => `<ul>${(a || []).map(x => `<li>${esc(x)}</li>`).join('')}</ul>`;
    const ol = a => `<ol>${(a || []).map(x => `<li><strong>${esc(x.title)}.</strong> ${esc(x.detail)}</li>`).join('')}</ol>`;
    const regions = [['Maxilla', f.maxilla], ['Mandible', f.mandible], ['Implants', f.implants], ['Other structures', f.other_structures]]
      .filter(([, v]) => (v || []).length).map(([k, v]) => `<h4>${k}</h4>${ul(v)}`).join('');
    return `<article class="xr-rpt">
      <header><h3>${esc(r.title || 'Radiograph report')}</h3><div class="xr-rmeta">${esc(fmtDate(date))} · TreatIQ draft for clinician review</div></header>
      <h4 class="xr-sec">Study details</h4>
      ${r.summary ? `<p>${esc(r.summary)}</p>` : ''}
      <div class="xr-tw"><table class="xr-kv"><thead><tr><th>Item</th><th>Detail</th></tr></thead><tbody>
        ${[['Modality', sd.modality], ['Image file', sd.image_files], ['Patient / date of exposure', sd.patient_and_date], ['Clinical indication', sd.clinical_indication], ['Diagnostic quality', sd.diagnostic_quality]]
          .map(([k, v]) => `<tr><td>${k}</td><td>${esc(v || 'Not provided')}</td></tr>`).join('')}
      </tbody></table></div>
      ${(r.technique_notes || []).length ? `<h4>Technique notes</h4>${ul(r.technique_notes)}` : ''}
      <h4 class="xr-sec">Findings</h4>${regions || '<p class="xr-note">No findings reported.</p>'}
      <h4 class="xr-sec">Tooth chart</h4>
      <p class="xr-note">The chart uses Universal numbering. Positions marked "about" are approximate. Confirm each one clinically.</p>
      <div class="xr-tw"><table><thead><tr><th>Tooth</th><th>Status</th><th>Radiographic finding</th><th>Provisional prognosis</th></tr></thead><tbody>
        ${(r.tooth_chart || []).map(x => `<tr><td class="xr-rtn">${esc(x.teeth)}</td><td>${esc(x.status)}</td><td>${esc(x.finding || '—')}</td><td><span class="xr-pg ${L.prognosisLevel(x.prognosis)}">${esc(L.prognosisLabel(x.prognosis))}</span></td></tr>`).join('')}
      </tbody></table></div>
      <h4 class="xr-sec">Impression</h4>${ol(r.impression)}
      <h4 class="xr-sec">Recommendations</h4>${ol(r.recommendations)}
      <h4 class="xr-sec">Limitations</h4><p>${esc(r.limitations)}</p>
      <div class="xr-sig"><span>Reviewed by</span><span>Date</span></div>
    </article>`;
  }

  // ---------- render ----------
  function render() {
    const c = chart();
    renderOrientation(); renderFilms(); renderChart(c); renderEditor(c); renderFindings(c); renderReport(c);
    $('#xrReview').hidden = !state.films.some(f => f.inventory);
    document.dispatchEvent(new CustomEvent('treatiq:xray-changed'));
  }

  function renderOrientation() {
    root.querySelectorAll('#xrOrient button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.v === state.orientation)));
    $('#xrAnalyzeAll').disabled = !state.films.some(f => f.status === 'ready' || (f.status === 'error' && !f.unusable) || (f.status === 'done' && f.orientationAtAnalysis !== state.orientation));
  }

  const opts = (list, val) => list.map(([v, t]) => `<option value="${esc(v)}"${v === val ? ' selected' : ''}>${esc(t)}</option>`).join('');

  function renderFilms() {
    $('#xrFilms').innerHTML = state.films.map(f => {
      const inv = f.inventory, busy = f.status === 'analyzing' || f.status === 'preparing';
      const notes = (f.warnings || []).map(w => `<div class="xr-warn ${w.level === 'high' ? 'high' : ''}">${esc(w.text)}</div>`);
      if (inv?.orientation_conflict) notes.push(`<div class="xr-warn high">Orientation check: ${esc(inv.orientation_cues)}</div>`);
      if (inv && !inv.image_quality.adequate && inv.image_quality.issues.length) notes.push(`<div class="xr-warn">Image quality: ${esc(inv.image_quality.issues.join('; '))}</div>`);
      if (f.status === 'done' && f.orientationAtAnalysis !== state.orientation) notes.push('<div class="xr-warn high">Orientation changed since analysis — re-analyse this film.</div>');
      for (const lim of f.lucency?.limitations || []) notes.push(`<div class="xr-warn">${esc(lim)}</div>`);
      let st = '';
      if (f.status === 'preparing') st = '<div class="xr-stage">Preparing image…</div>';
      else if (f.status === 'analyzing') st = `<div class="xr-stage">${esc(f.stage)}</div>`;
      else if (f.status === 'done') {
        const vis = inv.teeth.filter(t => t.visible).map(t => t.tooth), n = f.lucency.findings.length;
        st = `<div class="xr-stage done">${esc(lab(inv.film_type_detected))} · ${vis.length ? '#' + Math.min(...vis) + '–#' + Math.max(...vis) : 'no teeth mapped'} · ${n} radiolucency finding${n === 1 ? '' : 's'}</div>`;
      } else if (f.status === 'error') st = `<div class="xr-stage err">${esc(f.error)}</div>`;
      return `<div class="xr-film">
        <button type="button" class="xr-thumb" data-xa="toggle-view" data-id="${f.id}" title="Switch between original and enhanced">
          ${(f.showEnh ? f.thumbEnh : f.thumbOrig) ? `<img src="${f.showEnh ? f.thumbEnh : f.thumbOrig}" alt="">` : ''}<span>${f.showEnh ? 'Enhanced' : 'Original'}</span>
        </button>
        <div class="xr-fmeta">
          <div class="xr-fname">${esc(f.name)}</div>
          <div class="xr-dims">${f.w ? f.w + ' × ' + f.h + ' px' : ''}</div>
          <div class="xr-selects">
            <select data-xc="filmType" data-id="${f.id}" aria-label="Film type" ${busy ? 'disabled' : ''}>${opts(FILM_TYPES, f.filmType)}</select>
            <select data-xc="region" data-id="${f.id}" aria-label="Region" ${busy ? 'disabled' : ''}>${opts(REGIONS, f.region)}</select>
          </div>
          <div class="xr-row">
            <button type="button" class="xr-btn ${f.status === 'ready' ? 'primary' : ''}" data-xa="analyze" data-id="${f.id}" ${busy || f.unusable ? 'disabled' : ''}>${f.status === 'done' || f.status === 'error' ? 'Re-analyse' : 'Analyse'}</button>
            <button type="button" class="xr-btn" data-xa="remove" data-id="${f.id}" ${busy ? 'disabled' : ''}>Remove</button>
          </div>
        </div>
        <div class="xr-full">${st}${notes.join('')}</div>
      </div>`;
    }).join('');
  }

  function toothCell(e) {
    const cls = ['xr-t'];
    if (!e.visible && e.statusSource !== 'clinician') cls.push('nif');
    if (e.status === 'missing') cls.push('missing');
    if (e.status === 'implant') cls.push('implant');
    const ts = L.toothState(e);
    if (ts === 'finding') cls.push('finding'); else if (ts === 'pending') cls.push('pending');
    if (state.selected === e.tooth) cls.push('sel');
    const dots = [];
    if (e.findings.some(f => f.review === 'accepted')) dots.push('<i class="d-red"></i>');
    if (e.findings.some(f => f.review === 'pending')) dots.push('<i class="d-amber"></i>');
    if (e.restorations.length || e.radiopaque.length) dots.push('<i class="d-blue"></i>');
    const edited = e.statusSource === 'clinician' || e.findings.some(f => f.source === 'clinician') || e.notes;
    return `<button type="button" class="${cls.join(' ')}" data-xa="select" data-tooth="${e.tooth}" title="#${e.tooth} — ${esc(lab(e.status))}${e.confidence ? ' (' + e.confidence + ' confidence)' : ''}">
      ${edited ? '<span class="src">✎</span>' : ''}<span class="n">${e.tooth}${e.confidence === 'low' && e.visible ? '?' : ''}</span><span class="s">${SHORT[e.status] ?? ''}</span><span class="dots">${dots.join('')}</span></button>`;
  }

  function renderChart(c) {
    const up = [], lo = [];
    for (let n = 1; n <= 16; n++) up.push(toothCell(c[n]));
    for (let n = 32; n >= 17; n--) lo.push(toothCell(c[n]));
    $('#xrOdo').innerHTML = `<div class="xr-sides"><span>Patient right</span><span>Maxillary</span><span>Patient left</span></div>
      <div class="xr-arch">${up.join('')}</div><div class="xr-mid"></div><div class="xr-arch">${lo.join('')}</div>
      <div class="xr-sides"><span></span><span>Mandibular</span><span></span></div>`;
    $('#xrCount').textContent = `${c.slice(1).filter(e => e.visible).length}/32 imaged`;
  }

  function findingCard(f, withTooth) {
    const sus = f.source === 'clinician' ? '<span class="xr-badge b-clin">clinician</span>' : `<span class="xr-badge b-${esc(f.suspicion)}">${esc(f.suspicion)}</span>`;
    const rev = f.source === 'clinician' ? '' : f.review === 'accepted' ? '<span class="xr-badge b-ok">confirmed</span>' : f.review === 'rejected' ? '<span class="xr-badge b-rej">rejected</span>' : '<span class="xr-badge b-pend">to review</span>';
    const acts = f.source === 'clinician'
      ? `<button type="button" class="xr-btn" data-xa="del-added" data-tooth="${f.tooth}" data-fid="${esc(f.id)}">Remove</button>`
      : `<button type="button" class="xr-btn ok ${f.review === 'accepted' ? 'on' : ''}" data-xa="review" data-fid="${esc(f.id)}" data-v="accepted">Confirm</button>
         <button type="button" class="xr-btn no ${f.review === 'rejected' ? 'on' : ''}" data-xa="review" data-fid="${esc(f.id)}" data-v="rejected">Reject</button>`;
    return `<div class="xr-fd ${f.review === 'rejected' ? 'rejected' : ''}">
      <div class="xr-fdtop">${withTooth ? `<button type="button" class="xr-tn" data-xa="select" data-tooth="${f.tooth}">#${f.tooth}</button>` : ''}<span class="xr-fdttl">${esc(lab(f.category))} · ${esc(lab(f.surface))}</span>${sus}${rev}</div>
      ${f.description ? `<div class="xr-desc">${esc(f.description)}</div>` : ''}
      ${f.discriminators ? `<div class="xr-disc">${esc(f.discriminators)}</div>` : ''}
      ${f.map_conflict ? `<div class="xr-disc warn">Numbering note: ${esc(f.map_conflict)}</div>` : ''}
      ${f.source === 'ai' ? `<div class="xr-meta">${esc(f.film)}${f.seen_in ? ' · seen in ' + esc(f.seen_in) : ''}</div>` : ''}
      <div class="xr-row">${acts}</div></div>`;
  }

  function renderEditor(c) {
    const el = $('#xrEditor');
    if (!state.selected) { el.innerHTML = '<p class="xr-empty">Select a tooth on the chart to change its status, confirm or reject findings, or add your own.</p>'; return; }
    const e = c[state.selected];
    const statusOpts = [['', `AI: ${lab(e.aiStatus)}`]].concat(STATUSES.map(s => [s, lab(s)]));
    el.innerHTML = `<div class="xr-edhead"><strong>#${e.tooth}</strong> <span>${esc(lab(e.status))}${e.statusSource === 'clinician' ? ' · clinician' : e.confidence ? ' · ' + e.confidence + ' confidence' : ''}${e.statusFrom ? ' · ' + esc(e.statusFrom) : ''}</span></div>
      <div class="xr-grid2">
        <label class="xr-field">Status<select data-xc="status" data-tooth="${e.tooth}">${opts(statusOpts, state.overrides.status[e.tooth] || '')}</select></label>
        <label class="xr-field">Notes<input data-xc="notes" data-tooth="${e.tooth}" value="${esc(e.notes)}" placeholder="Clinical notes for this tooth"></label>
      </div>
      ${e.restorations.length || e.radiopaque.length ? `<div class="xr-chips">${e.restorations.concat(e.radiopaque).map(s => `<span>${esc(s)}</span>`).join('')}</div>` : ''}
      ${e.rationales.length ? `<div class="xr-rat">${e.rationales.map(r => `<div><b>${esc(r.film)}</b> (${esc(r.confidence)}): ${esc(r.text)}</div>`).join('')}</div>` : ''}
      ${e.flagged ? '<div class="xr-warn">Flagged by the charting pass for a closer look.</div>' : ''}
      ${e.findings.length ? e.findings.map(f => findingCard({ ...f, tooth: e.tooth }, false)).join('') : '<p class="xr-empty">No radiolucent findings reported for this tooth.</p>'}
      <div class="xr-add">
        <select id="xrAddCat" aria-label="Finding">${CATEGORIES.map(x => `<option value="${x}">${lab(x)}</option>`).join('')}</select>
        <select id="xrAddSurf" aria-label="Surface">${SURFACES.map(x => `<option value="${x}">${lab(x)}</option>`).join('')}</select>
        <input id="xrAddDesc" placeholder="Description (optional)">
        <button type="button" class="xr-btn primary" data-xa="add-finding" data-tooth="${e.tooth}">Add finding</button>
      </div>`;
  }

  function renderFindings(c) {
    const all = [];
    for (let n = 1; n <= 32; n++) for (const f of c[n].findings) all.push({ ...f, tooth: n });
    const pending = all.filter(f => f.review === 'pending').length;
    $('#xrFindCount').textContent = all.length ? `${pending} to review · ${all.length} total` : '';
    $('#xrFindings').innerHTML = all.length ? all.map(f => findingCard(f, true)).join('') : '<p class="xr-empty">No radiolucent findings reported.</p>';
  }

  function renderReport(c) {
    const btn = $('#xrReportBtn'), el = $('#xrReport');
    const any = doneFilms().length > 0;
    btn.disabled = !any || state.reportBusy;
    btn.textContent = state.reportBusy ? 'Writing report…' : state.report ? 'Regenerate report' : 'Generate radiology report';
    $('#xrCopyReport').hidden = !state.report;
    if (state.reportError) { el.innerHTML = `<div class="xr-warn high">${esc(state.reportError)}</div>`; return; }
    if (!state.report) { el.innerHTML = '<p class="xr-empty">Review the chart first. The report is written from the reviewed tooth chart plus the films (technique, ridges, sinuses, TMJs, implants and other structures).</p>'; return; }
    el.innerHTML = (state.reportKey && reportKey(c) !== state.reportKey ? '<div class="xr-warn">The chart changed since this report was written — regenerate it to update.</div>' : '') + reportHTML(state.report, state.reportDate);
  }

  // ---------- events ----------
  const film = id => state.films.find(f => f.id === id);
  root.addEventListener('click', ev => {
    const t = ev.target.closest('[data-xa]');
    if (!t || !root.contains(t)) return;
    switch (t.dataset.xa) {
      case 'orient':
        if (state.orientation !== t.dataset.v) { state.orientation = t.dataset.v; if (doneFilms().length) toast('Orientation changed — re-analyse the films so the numbering uses it.'); render(); }
        break;
      case 'analyze-all': analyzeAll(); break;
      case 'analyze': analyzeFilm(film(t.dataset.id)); break;
      case 'remove': state.films = state.films.filter(f => f.id !== t.dataset.id); render(); break;
      case 'toggle-view': { const f = film(t.dataset.id); if (f?.thumbEnh) { f.showEnh = !f.showEnh; render(); } break; }
      case 'select': state.selected = +t.dataset.tooth; render(); $('#xrEditor').scrollIntoView({ behavior: 'smooth', block: 'nearest' }); break;
      case 'review': {
        const id = t.dataset.fid, v = t.dataset.v;
        if (state.overrides.reviews[id] === v) delete state.overrides.reviews[id]; else state.overrides.reviews[id] = v;
        render(); break;
      }
      case 'add-finding': {
        const n = +t.dataset.tooth;
        (state.overrides.added[n] = state.overrides.added[n] || []).push({ id: 'c' + (++addSeq), category: $('#xrAddCat').value, surface: $('#xrAddSurf').value, description: $('#xrAddDesc').value.trim(), suspicion: 'likely' });
        render(); break;
      }
      case 'del-added': {
        const n = +t.dataset.tooth;
        state.overrides.added[n] = (state.overrides.added[n] || []).filter(x => x.id !== t.dataset.fid);
        render(); break;
      }
      case 'report': generateReport(); break;
      case 'copy-report':
        navigator.clipboard.writeText(L.reportToText(state.report, fmtDate(state.reportDate)))
          .then(() => toast('Report copied — paste it into the chart note or a document.'), () => toast('Copy was blocked by the browser.'));
        break;
    }
  });
  root.addEventListener('change', ev => {
    const t = ev.target, k = t.dataset.xc;
    if (t.id === 'xrayInput') { addFiles([...t.files]); t.value = ''; return; }
    if (t.id === 'xrIndication') { render(); return; }
    if (!k) return;
    if (k === 'filmType' || k === 'region') { const f = film(t.dataset.id); if (f) { f[k] = t.value; render(); } }
    else if (k === 'status') { const n = +t.dataset.tooth; if (t.value) state.overrides.status[n] = t.value; else delete state.overrides.status[n]; render(); }
    else if (k === 'notes') { const n = +t.dataset.tooth; if (t.value.trim()) state.overrides.notes[n] = t.value.trim(); else delete state.overrides.notes[n]; render(); }
  });
  const drop = $('#xrDrop');
  drop.addEventListener('dragover', e => { e.preventDefault(); drop.classList.add('over'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('over'));
  drop.addEventListener('drop', e => { e.preventDefault(); drop.classList.remove('over'); addFiles([...e.dataTransfer.files].filter(f => f.type.startsWith('image/') || /\.dcm$/i.test(f.name))); });

  // ---------- API for the treatment-plan generator ----------
  window.TreatIQXray = {
    state,
    hasChart: () => doneFilms().length > 0,
    pendingCount: () => chart().slice(1).reduce((n, e) => n + e.findings.filter(f => f.review === 'pending').length, 0),
    chartText: includeUnverified => L.chartToText(chart(), !!includeUnverified),
    report: () => state.report,
    reportIsCurrent: () => !!state.report && reportKey(chart()) === state.reportKey,
    reportForPlan: () => L.reportForPlan(state.report),
    reportHTML: () => state.report ? reportHTML(state.report, state.reportDate) : '',
    // Short keywords for the literature search, from the report impression.
    evidenceTerms: () => (state.report?.impression || []).slice(0, 3).map(x => x.title).join(' '),
    reset() {
      state.films = []; state.overrides = emptyOverrides(); state.selected = null;
      state.report = null; state.reportKey = null; state.reportError = null;
      $('#xrIndication').value = '';
      render();
    }
  };

  render();
})();
