// POST /api/xray/radiolucency — pass 2: surface-by-surface search for radiolucent findings,
// using the original film, the contrast-enhanced film and zoomed tiles.
import { RADIOLUCENCY_SYSTEM, RADIOLUCENCY_TOOL } from '../_xray/prompts.js';
import { route, callTool, text, clean, imageBlock, metaText, normalizeLucency } from '../_xray/anthropic.js';

export default route(async b => {
  const tiles = Array.isArray(b.tiles) ? b.tiles.slice(0, 10) : [];
  const map = (b.toothMap || []).map(t =>
    `#${t.tooth} ${t.status}${t.x_pct != null ? ` at x≈${Math.round(t.x_pct)}%, y≈${Math.round(t.y_pct ?? 50)}%` : ''}`
  ).join('\n') || '(no teeth mapped)';
  const flagged = (b.flagged || []).length ? `Teeth flagged by the charting pass for a closer look: ${b.flagged.map(n => '#' + n).join(', ')}.` : '';

  const content = [
    text(metaText(b) + `\nFilm type detected by charting pass: ${clean(b.filmTypeDetected || 'unknown', 30)}.`),
    text(`TOOTH MAP (from charting pass):\n${map}\n${flagged}`),
    text('ORIGINAL FILM:'), imageBlock(b.original),
    text('CONTRAST-ENHANCED FILM (CLAHE):'), imageBlock(b.enhanced)
  ];
  tiles.forEach((t, i) => {
    content.push(text(`TILE ${i + 1} of ${tiles.length} (enhanced, zoomed) — covers x ${Math.round(t.x0)}–${Math.round(t.x1)}%, y ${Math.round(t.y0)}–${Math.round(t.y1)}% of the full film:`));
    content.push(imageBlock(t.image));
  });
  content.push(text('Run the systematic radiolucency checklist on every present tooth in the map. Report every suspicious area.'));

  return normalizeLucency(await callTool({ system: RADIOLUCENCY_SYSTEM, tool: RADIOLUCENCY_TOOL, maxTokens: 10000, content }));
});
