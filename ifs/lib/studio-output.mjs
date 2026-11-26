/** Reads the English Studio 18 Output pane's Save As text for one selected filename. */
export function readStudioOutput(text, filename) {
  if (typeof text !== 'string' || text.length > 256 * 1024 || typeof filename !== 'string' || !filename) {
    throw new Error('Choose a Studio text report up to 256 KiB.');
  }
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
  const blocks = [];
  let block, rule, complete = false;
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || /^[-=]+$/.test(line)) continue;
    if (complete) throw new Error('Choose the output of one completed Studio analysis.');
    if (line === 'Static Code Analysis Completed') { complete = true; continue; }
    const start = /^Validating (.+)$/.exec(line);
    if (start) {
      block = start[1].toLowerCase() === filename.toLowerCase() ? { diagnostics: [] } : null;
      if (block) blocks.push(block);
      rule = null;
      continue;
    }
    if (!block) continue;
    const counts = /^(.+) has (\d+) error\(s\), (\d+) warning\(s\) and (\d+) info\(s\)$/.exec(line);
    if (counts && counts[1].toLowerCase() === filename.toLowerCase()) {
      block.counts = { errors: Number(counts[2]), warnings: Number(counts[3]), info: Number(counts[4]) };
      continue;
    }
    const priority = /^(?:[^\w\[]\s*)?\[Priority ([1-5])\]\s+([\w. -]{1,100})$/.exec(line);
    if (priority) { rule = { priority: Number(priority[1]), name: priority[2] }; continue; }
    const finding = /^\{Line ([1-9]\d{0,6})\}\s+(.+)$/.exec(line);
    if (finding && rule && block.diagnostics.length < 500) {
      block.diagnostics.push({ ...rule, line: Number(finding[1]), message: finding[2].slice(0, 1200) });
    } else if (!finding) rule = null;
  }
  if (!complete) throw new Error('Studio did not report a completed analysis. Save the full Static Code Analysis output after it finishes.');
  if (blocks.length !== 1) throw new Error('The output must contain exactly one analysis section for the selected filename.');
  return blocks[0];
}
