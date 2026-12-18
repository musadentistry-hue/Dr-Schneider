// Unit tests for public/lib.js — run with `npm test`
const assert = require('assert');
const L = require('../xray/lib.js');

let pass = 0;
const t = (name, fn) => { fn(); pass++; console.log('  ✓', name); };

console.log('lib.js');

t('CLAHE keeps size and range, raises local contrast', () => {
  const w = 64, h = 64, src = new Uint8ClampedArray(w * h);
  // low-contrast image: values 100–115 plus a faint darker square (a "lesion")
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) src[y * w + x] = 108 + ((x * 7 + y * 3) % 8) - ((x > 40 && x < 48 && y > 20 && y < 28) ? 6 : 0);
  const out = L.clahe(src, w, h, { tilesX: 4, tilesY: 4, clipLimit: 2 });
  assert.strictEqual(out.length, w * h);
  const range = a => Math.max(...a) - Math.min(...a);
  assert.ok(range(out) > range(src) * 2, `contrast should increase (${range(src)} → ${range(out)})`);
  const lesion = out[24 * w + 44], bg = out[24 * w + 30];
  assert.ok(lesion < bg, 'darker region stays darker');
});

t('CLAHE handles non-divisible sizes and tiny images', () => {
  for (const [w, h] of [[37, 53], [5, 5], [1, 9], [301, 17]]) {
    const src = new Uint8ClampedArray(w * h).map((_, i) => i % 256);
    const out = L.clahe(src, w, h, {});
    assert.strictEqual(out.length, w * h);
    assert.ok(out.every(v => v >= 0 && v <= 255));
  }
});

t('tileGrid covers the whole film with overlap', () => {
  for (const [type, w, h, n] of [['periapical', 800, 1100, 4], ['bitewing', 1200, 900, 3], ['panoramic', 2400, 1200, 8]]) {
    const r = L.tileGrid(type, w, h);
    assert.strictEqual(r.length, n, type);
    assert.strictEqual(Math.min(...r.map(x => x.x0)), 0);
    assert.strictEqual(Math.max(...r.map(x => x.x1)), w);
    assert.strictEqual(Math.max(...r.map(x => x.y1)), h);
    if (n > 1) { const xs = r.filter(x => x.y0 === 0).sort((a, b) => a.x0 - b.x0); assert.ok(xs[1].x0 < xs[0].x1, 'tiles overlap'); }
  }
});

t('resolution warnings: screenshot crop and mount flagged', () => {
  assert.strictEqual(L.resolutionWarnings(212, 212)[0].level, 'high');
  assert.strictEqual(L.resolutionWarnings(500, 700)[0].level, 'warn');
  assert.strictEqual(L.resolutionWarnings(1000, 1300).length, 0);
  assert.ok(L.resolutionWarnings(1700, 600).some(w => w.code === 'mount'));
});

// --- chart merge ---
function inv(teeth, flagged = []) {
  const all = [];
  for (let n = 1; n <= 32; n++) {
    const t = teeth[n];
    all.push(t ? { tooth: n, visible: true, restorations: [], radiopaque_findings: [], ...t } : { tooth: n, visible: false, status: 'not_in_field', confidence: 'low' });
  }
  return { teeth: all, teeth_flagged_for_review: flagged };
}
const films = [
  { id: 'f1', name: 'PA mand ant', inventory: inv({ 26: { status: 'present', confidence: 'moderate' }, 27: { status: 'present', confidence: 'low', numbering_rationale: 'canine by root length' } }, [27]),
    lucency: { findings: [{ tooth: 27, surface: 'cervical_distal', category: 'root_caries', suspicion: 'suspicious', description: 'notch at distal CEJ' }] } },
  { id: 'f2', name: 'BW right', inventory: inv({ 27: { status: 'present', confidence: 'high', restorations: ['MO composite'] }, 30: { status: 'missing', confidence: 'moderate' } }),
    lucency: { findings: [{ tooth: 30, surface: 'other', category: 'other', suspicion: 'low', description: 'x' }] } }
];

t('merge keeps highest-confidence status and unions restorations', () => {
  const c = L.computeChart(films, {});
  assert.strictEqual(c[27].confidence, 'high');
  assert.strictEqual(c[27].statusFrom, 'BW right');
  assert.deepStrictEqual(c[27].restorations, ['MO composite']);
  assert.strictEqual(c[27].rationales.length, 1);
  assert.ok(c[27].flagged);
  assert.strictEqual(c[1].visible, false);
  assert.strictEqual(c[30].status, 'missing');
});

t('findings get stable ids and pending review; state reflects review', () => {
  let c = L.computeChart(films, {});
  assert.strictEqual(c[27].findings[0].id, 'f1-0');
  assert.strictEqual(L.toothState(c[27]), 'pending');
  c = L.computeChart(films, { reviews: { 'f1-0': 'accepted' } });
  assert.strictEqual(L.toothState(c[27]), 'finding');
  c = L.computeChart(films, { reviews: { 'f1-0': 'rejected' } });
  assert.strictEqual(L.toothState(c[27]), 'clear');
});

t('clinician overrides: status, added finding, notes', () => {
  const c = L.computeChart(films, { status: { 3: 'missing' }, added: { 27: [{ id: 'c1', category: 'caries', surface: 'distal', description: 'clinically confirmed' }] }, notes: { 27: 'probe sticky' } });
  assert.strictEqual(c[3].status, 'missing'); assert.strictEqual(c[3].statusSource, 'clinician'); assert.ok(c[3].visible);
  assert.strictEqual(c[3].aiStatus, 'not_in_field');
  assert.ok(c[27].findings.some(f => f.source === 'clinician' && f.review === 'accepted'));
  assert.strictEqual(c[27].notes, 'probe sticky');
});

t('chartToText tags findings and excludes unverified unless asked', () => {
  const ov = { reviews: { 'f2-0': 'rejected' }, added: { 27: [{ id: 'c1', category: 'caries', surface: 'distal', description: '' }] } };
  const c = L.computeChart(films, ov);
  const strict = L.chartToText(c, false), loose = L.chartToText(c, true);
  assert.ok(strict.includes('#27: present') && strict.includes('[CLINICIAN] caries — distal'));
  assert.ok(!strict.includes('[UNVERIFIED]'));
  assert.ok(loose.includes('[UNVERIFIED] root caries — cervical distal'));
  assert.ok(!loose.includes('other — other'), 'rejected findings never sent');
  assert.ok(strict.includes('Not imaged / unknown: #1,'));
});

t('report renders to text with every section, and a plan summary', () => {
  const r = {
    title: 'Panoramic radiograph report', summary: 'Partially dentate adult.',
    study_details: { modality: 'Digital panoramic radiograph (OPG)', image_files: 'pan.png', patient_and_date: 'Not provided', clinical_indication: 'Implant evaluation', diagnostic_quality: 'Acceptable, with limitations' },
    technique_notes: ['Tongue not against the palate, so apices are burned out.'],
    findings: { maxilla: ['Edentulous #1–#5.'], mandible: [], implants: ['Two implants at about #24 and #25.'], other_structures: ['Condyles symmetric.'] },
    tooth_chart: [{ teeth: '#1–#5', status: 'Missing', finding: 'Atrophic ridge', prognosis: 'not_applicable' }, { teeth: '#23', status: 'Root fragment', finding: 'Retained root tip', prognosis: 'hopeless' }],
    impression: [{ title: 'Retained root fragment', detail: 'Near #23.' }],
    recommendations: [{ title: 'CBCT of both arches', detail: 'Before any implant plan.' }],
    limitations: 'One panoramic image only.'
  };
  const txt = L.reportToText(r, 'Dec 15, 2026');
  for (const s of ['STUDY DETAILS', 'Technique notes', 'Implants', 'TOOTH CHART', '#23 | Root fragment | Retained root tip | Hopeless', 'IMPRESSION', '1. Retained root fragment. Near #23.', 'RECOMMENDATIONS', 'LIMITATIONS']) assert.ok(txt.includes(s), s);
  assert.ok(!txt.includes('\nMandible'), 'empty regions are skipped');
  const p = L.reportForPlan(r);
  assert.ok(p.includes('CBCT of both arches') && p.includes('#23: Hopeless') && !p.includes('#1–#5:'));
  assert.strictEqual(L.prognosisLevel('questionable_to_poor'), 'mid');
});

console.log(`\n${pass} tests passed`);
