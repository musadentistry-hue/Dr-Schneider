// POST /api/xray/inventory — pass 1: tooth-by-tooth Universal (#1–#32) charting of one film.
import { INVENTORY_SYSTEM, INVENTORY_TOOL } from '../_xray/prompts.js';
import { route, callTool, text, imageBlock, metaText, normalizeInventory } from '../_xray/anthropic.js';

export default route(async b => {
  const out = await callTool({
    system: INVENTORY_SYSTEM,
    tool: INVENTORY_TOOL,
    maxTokens: 10000,
    content: [
      text(metaText(b)),
      imageBlock(b.image),
      text('Chart this radiograph tooth by tooth (#1–#32). Follow the counting protocol before numbering.')
    ]
  });
  return normalizeInventory(out);
});
