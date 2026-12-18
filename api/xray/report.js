// POST /api/xray/report — structured radiology report from the dentist-reviewed chart + the films.
import { REPORT_SYSTEM, REPORT_TOOL } from '../_xray/prompts.js';
import { route, callTool, text, clean, imageBlock, studyText, normalizeReport, httpError } from '../_xray/anthropic.js';

export default route(async b => {
  const chartText = String(b.chartText || '').slice(0, 40000);
  if (!chartText.trim()) throw httpError(400, 'The tooth chart is empty. Analyse at least one film first.');
  const content = [text(studyText(b)), text(`TOOTH CHART (reviewed by the dentist):\n${chartText}`)];
  (Array.isArray(b.images) ? b.images : []).slice(0, 6).forEach((im, i) => {
    content.push(text(`FILM ${i + 1}: ${clean(im.name)} (${clean(im.filmType, 30)})`));
    content.push(imageBlock(im.image));
  });
  content.push(text('Write the radiology report.'));
  return normalizeReport(await callTool({ system: REPORT_SYSTEM, tool: REPORT_TOOL, maxTokens: 10000, content }));
});
