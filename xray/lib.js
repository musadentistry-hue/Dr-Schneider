// TreatIQ X-ray — pure logic (image preprocessing, tiling, chart merge).
// Works in the browser (window.TreatIQLib) and in Node (module.exports) for testing.
(function (root) {
  'use strict';

  const CONF_RANK = { high: 3, moderate: 2, low: 1 };
  const SUSPICION_RANK = { likely: 3, suspicious: 2, low: 1 };

  // ---------- image ----------
  function toGray(rgba, n) {
    const g = new Uint8ClampedArray(n);
    for (let i = 0, j = 0; i < n; i++, j += 4) {
      g[i] = (rgba[j] * 299 + rgba[j + 1] * 587 + rgba[j + 2] * 114) / 1000;
    }
    return g;
  }

  // Contrast Limited Adaptive Histogram Equalization with bilinear tile interpolation.
  function clahe(src, w, h, opts) {
    const { tilesX = 8, tilesY = 8, clipLimit = 2.0 } = opts || {};
    const tw = Math.ceil(w / tilesX), th = Math.ceil(h / tilesY);
    const TX = Math.ceil(w / tw), TY = Math.ceil(h / th);
    const luts = new Array(TX * TY);

    for (let ty = 0; ty < TY; ty++) {
      for (let tx = 0; tx < TX; tx++) {
        const x0 = tx * tw, y0 = ty * th, x1 = Math.min(w, x0 + tw), y1 = Math.min(h, y0 + th);
        const hist = new Float64Array(256);
        let n = 0;
        for (let y = y0; y < y1; y++) {
          const r = y * w;
          for (let x = x0; x < x1; x++) { hist[src[r + x]]++; n++; }
        }
        const lut = new Uint8ClampedArray(256);
        if (!n) { for (let i = 0; i < 256; i++) lut[i] = i; luts[ty * TX + tx] = lut; continue; }
        const limit = Math.max(1, clipLimit * n / 256);
        let excess = 0;
        for (let i = 0; i < 256; i++) if (hist[i] > limit) { excess += hist[i] - limit; hist[i] = limit; }
        const add = excess / 256;
        let c = 0;
        for (let i = 0; i < 256; i++) { c += hist[i] + add; lut[i] = Math.round(c * 255 / n); }
        luts[ty * TX + tx] = lut;
      }
    }

    const out = new Uint8ClampedArray(w * h);
    for (let y = 0; y < h; y++) {
      const fy = (y + 0.5) / th - 0.5;
      let y0 = Math.floor(fy), ay = fy - y0;
      if (y0 < 0) { y0 = 0; ay = 0; }
      let y1 = y0 + 1;
      if (y1 >= TY) { y1 = TY - 1; if (y0 >= TY - 1) { y0 = TY - 1; ay = 0; } }
      for (let x = 0; x < w; x++) {
        const fx = (x + 0.5) / tw - 0.5;
        let x0 = Math.floor(fx), ax = fx - x0;
        if (x0 < 0) { x0 = 0; ax = 0; }
        let x1 = x0 + 1;
        if (x1 >= TX) { x1 = TX - 1; if (x0 >= TX - 1) { x0 = TX - 1; ax = 0; } }
        const v = src[y * w + x];
        const a = luts[y0 * TX + x0][v], b = luts[y0 * TX + x1][v];
        const c = luts[y1 * TX + x0][v], d = luts[y1 * TX + x1][v];
        out[y * w + x] = (a * (1 - ax) + b * ax) * (1 - ay) + (c * (1 - ax) + d * ax) * ay;
      }
    }
    return out;
  }

  function guessTilingType(w, h) {
    const r = w / h;
    if (r > 1.7) return 'panoramic';
    if (r > 1.05) return 'bitewing';
    return 'periapical';
  }

  // Overlapping grid; returns pixel rects.
  function tileGrid(filmType, w, h, overlap) {
    const ov = overlap ?? 0.2;
    const cfg = { periapical: [2, 2], bitewing: [3, 1], panoramic: [4, 2], occlusal: [2, 2], other: [2, 2] }[filmType] || [2, 2];
    // Portrait PA: split crown/apex (rows) and mesial/distal halves (cols). Landscape PA: same 2x2.
    const [cols, rows] = cfg;
    const span = (len, k) => {
      if (k === 1) return [[0, len]];
      const size = len / (k - ov * (k - 1));
      const step = size * (1 - ov);
      const out = [];
      for (let i = 0; i < k; i++) {
        const a = Math.round(i * step);
        out.push([a, Math.min(len, Math.round(a + size))]);
      }
      out[k - 1][1] = len;
      return out;
    };
    const xs = span(w, cols), ys = span(h, rows), rects = [];
    for (const [y0, y1] of ys) for (const [x0, x1] of xs) rects.push({ x0, y0, x1, y1 });
    return rects;
  }

  // Share of pixels that are pure black/white background (mount screenshots, padded crops).
  function blankFraction(gray) {
    let n = 0;
    for (let i = 0; i < gray.length; i++) if (gray[i] <= 6 || gray[i] >= 252) n++;
    return gray.length ? n / gray.length : 0;
  }

  function resolutionWarnings(w, h, blank) {
    const out = [];
    const short = Math.min(w, h), ratio = Math.max(w, h) / Math.min(w, h);
    if (short < 300) out.push({ code: 'lowres', level: 'high', text: `Very low resolution (${w}×${h}). Caries, PDL and periapical findings cannot be ruled out — upload the original film.` });
    else if (short < 600) out.push({ code: 'lowres', level: 'warn', text: `Low resolution (${w}×${h}). Subtle radiolucencies may be missed.` });
    if (ratio > 2.6 || (blank || 0) > 0.35) out.push({ code: 'mount', level: 'high', text: 'This looks like a full mount or a screenshot (large blank areas). Upload each film individually, at original resolution, for a reliable read.' });
    return out;
  }

  // ---------- chart merge ----------
  function emptyTooth(n) {
    return {
      tooth: n, visible: false, status: 'not_in_field', confidence: null, statusFrom: null,
      statusSource: 'ai', aiStatus: null, restorations: [], radiopaque: [], rationales: [],
      flagged: false, findings: [], notes: ''
    };
  }

  function pushUnique(arr, items) {
    for (const s of items || []) {
      const k = String(s).trim();
      if (k && !arr.some(x => x.toLowerCase() === k.toLowerCase())) arr.push(k);
    }
  }

  // films: [{id, name, status, inventory, lucency}], overrides: {status, reviews, added, notes}
  function computeChart(films, overrides) {
    const ov = overrides || {};
    const chart = [];
    for (let n = 1; n <= 32; n++) chart[n] = emptyTooth(n);

    for (const f of films || []) {
      if (!f.inventory) continue;
      for (const t of f.inventory.teeth || []) {
        const e = chart[t.tooth];
        if (!e || !t.visible) continue;
        e.visible = true;
        const better = !e.statusFrom || (CONF_RANK[t.confidence] || 0) > (CONF_RANK[e.confidence] || 0);
        if (better) { e.status = t.status; e.confidence = t.confidence; e.statusFrom = f.name; }
        pushUnique(e.restorations, t.restorations);
        pushUnique(e.radiopaque, t.radiopaque_findings);
        if (t.numbering_rationale) e.rationales.push({ film: f.name, text: t.numbering_rationale, confidence: t.confidence });
      }
      for (const n of f.inventory.teeth_flagged_for_review || []) if (chart[n]) chart[n].flagged = true;

      (f.lucency?.findings || []).forEach((fd, i) => {
        const e = chart[fd.tooth];
        if (!e) return;
        const id = `${f.id}-${i}`;
        e.findings.push({ ...fd, id, film: f.name, source: 'ai', review: (ov.reviews || {})[id] || 'pending' });
      });
    }

    for (let n = 1; n <= 32; n++) {
      const e = chart[n];
      e.aiStatus = e.status;
      const so = (ov.status || {})[n];
      if (so) { e.status = so; e.statusSource = 'clinician'; if (so !== 'not_in_field') e.visible = true; }
      for (const a of (ov.added || {})[n] || []) e.findings.push({ ...a, source: 'clinician', review: 'accepted' });
      e.notes = (ov.notes || {})[n] || '';
      e.findings.sort((a, b) => (SUSPICION_RANK[b.suspicion] || 0) - (SUSPICION_RANK[a.suspicion] || 0));
    }
    return chart;
  }

  function toothState(e) {
    const active = e.findings.filter(f => f.review !== 'rejected');
    if (active.some(f => f.review === 'accepted')) return 'finding';
    if (active.some(f => f.review === 'pending')) return 'pending';
    return 'clear';
  }

  const label = s => String(s || '').replace(/_/g, ' ');

  function chartToText(chart, includeUnverified) {
    const lines = [], notImaged = [];
    for (let n = 1; n <= 32; n++) {
      const e = chart[n];
      const hasClinical = e.statusSource === 'clinician' || e.findings.some(f => f.source === 'clinician') || e.notes;
      if (!e.visible && !hasClinical) { notImaged.push(n); continue; }
      const parts = [`#${n}: ${label(e.status)}${e.statusSource === 'clinician' ? ' [CLINICIAN]' : ''}`];
      if (e.restorations.length) parts.push(`restorations: ${e.restorations.join('; ')}`);
      if (e.radiopaque.length) parts.push(`other: ${e.radiopaque.join('; ')}`);
      const fs = e.findings.filter(f => f.review === 'accepted' || (includeUnverified && f.review === 'pending'));
      for (const f of fs) {
        const tag = f.source === 'clinician' ? '[CLINICIAN]' : f.review === 'accepted' ? '[CONFIRMED]' : '[UNVERIFIED]';
        parts.push(`${tag} ${label(f.category)} — ${label(f.surface)}${f.description ? ': ' + f.description : ''}`);
      }
      if (e.notes) parts.push(`clinician note: ${e.notes}`);
      lines.push(parts.join(' | '));
    }
    if (notImaged.length) lines.push(`Not imaged / unknown: ${notImaged.map(n => '#' + n).join(', ')}`);
    return lines.join('\n');
  }

  // ---------- radiology report ----------
  const PROGNOSIS_LABEL = {
    good: 'Good', fair: 'Fair', questionable: 'Questionable', questionable_to_poor: 'Questionable to poor',
    poor: 'Poor', hopeless: 'Hopeless', favorable_pending_check: 'Favorable, pending clinical check', not_applicable: '—'
  };
  const prognosisLabel = p => PROGNOSIS_LABEL[p] || label(p) || '—';
  const prognosisLevel = p => ({ good: 'ok', fair: 'ok', favorable_pending_check: 'ok', questionable: 'mid', questionable_to_poor: 'mid', poor: 'bad', hopeless: 'bad' }[p] || 'na');

  // Plain-text version of the report, for pasting into a chart note or a document.
  function reportToText(r, dateStr) {
    if (!r) return '';
    const L = [];
    const list = (arr, n) => (arr || []).forEach((x, i) => L.push(n ? `${i + 1}. ${x}` : `- ${x}`));
    const sd = r.study_details || {};
    L.push(r.title || 'Radiograph report');
    if (dateStr) L.push(dateStr);
    L.push('', 'STUDY DETAILS');
    if (r.summary) L.push(r.summary, '');
    [['Modality', sd.modality], ['Image file(s)', sd.image_files], ['Patient / date of exposure', sd.patient_and_date],
     ['Clinical indication', sd.clinical_indication], ['Diagnostic quality', sd.diagnostic_quality]]
      .forEach(([k, v]) => L.push(`${k}: ${v || 'Not provided'}`));
    if ((r.technique_notes || []).length) { L.push('', 'Technique notes'); list(r.technique_notes); }
    L.push('', 'FINDINGS');
    const f = r.findings || {};
    [['Maxilla', f.maxilla], ['Mandible', f.mandible], ['Implants', f.implants], ['Other structures', f.other_structures]]
      .forEach(([k, v]) => { if ((v || []).length) { L.push('', k); list(v); } });
    L.push('', 'TOOTH CHART (Universal numbering; positions approximate where noted — confirm clinically)');
    (r.tooth_chart || []).forEach(row => L.push(`${row.teeth} | ${row.status} | ${row.finding || '—'} | ${prognosisLabel(row.prognosis)}`));
    L.push('', 'IMPRESSION');
    list((r.impression || []).map(x => `${x.title}. ${x.detail}`), true);
    L.push('', 'RECOMMENDATIONS');
    list((r.recommendations || []).map(x => `${x.title}. ${x.detail}`), true);
    L.push('', 'LIMITATIONS', r.limitations || '');
    return L.join('\n');
  }

  // Short form of the report that the plan generator receives.
  function reportForPlan(r) {
    if (!r) return '';
    const imp = (r.impression || []).map((x, i) => `${i + 1}. ${x.title}: ${x.detail}`).join('\n');
    const rec = (r.recommendations || []).map((x, i) => `${i + 1}. ${x.title}: ${x.detail}`).join('\n');
    const prog = (r.tooth_chart || []).filter(x => x.prognosis && x.prognosis !== 'not_applicable').map(x => `${x.teeth}: ${prognosisLabel(x.prognosis)}`).join('; ');
    return `RADIOLOGY REPORT — IMPRESSION:\n${imp}\nRECOMMENDATIONS:\n${rec}${prog ? `\nPROVISIONAL PROGNOSIS: ${prog}` : ''}`;
  }

  const api = { toGray, clahe, blankFraction, reportToText, reportForPlan, prognosisLabel, prognosisLevel, guessTilingType, tileGrid, resolutionWarnings, computeChart, toothState, chartToText, label };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.TreatIQLib = api;
})(typeof window !== 'undefined' ? window : globalThis);
