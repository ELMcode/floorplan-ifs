import * as zlib from 'node:zlib';
import { setImmediate } from 'node:timers/promises';

export const API_DIFF_MAX_BYTES = 32 * 1024 * 1024;
export const invalidWorkbook = message => Object.assign(new Error(message), { status: 400 });
const invalid = () => invalidWorkbook('The workbook is damaged or uses an unsupported Excel format.');
const limit = () => invalidWorkbook('The workbook exceeds the local API report reader limits.');
const mib = 1024 * 1024;
const reportSheets = new Set(['API Breaking Changes', 'Premium API Breaking Changes']);
const crcTable = Uint32Array.from({ length: 256 }, (_, i) => {
  for (let bit = 0; bit < 8; bit++) i = (i >>> 1) ^ ((i & 1) ? 0xedb88320 : 0);
  return i;
});
const checksum = zlib.crc32 ?? ((bytes, previous) => {
  let crc = ~previous;
  for (const byte of bytes) crc = crcTable[(crc ^ byte) & 255] ^ (crc >>> 8);
  return (~crc) >>> 0;
});

// Only the workbook directory, string table and named report sheets are opened.
// No ZIP paths are extracted to disk. VBA, formulas and external links are inert.
function zipParts(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 22) throw invalid();
  if (bytes.length > API_DIFF_MAX_BYTES) throw limit();
  const first = Math.max(0, bytes.length - 65557);
  let end = bytes.length - 22;
  while (end >= first && (bytes.readUInt32LE(end) !== 0x06054b50 ||
    end + 22 + bytes.readUInt16LE(end + 20) !== bytes.length)) end--;
  if (end < first || bytes.readUInt32LE(end + 4) !== 0) throw invalid();
  let offset = bytes.readUInt32LE(end + 16);
  const directory = offset, count = bytes.readUInt16LE(end + 10);
  if (count > 4096 || !count || count !== bytes.readUInt16LE(end + 8) ||
    directory + bytes.readUInt32LE(end + 12) !== end) throw invalid();
  const entries = new Map();
  for (let i = 0; i < count; i++) {
    if (offset + 46 > end || bytes.readUInt32LE(offset) !== 0x02014b50) throw invalid();
    const nameSize = bytes.readUInt16LE(offset + 28);
    const next = offset + 46 + nameSize + bytes.readUInt16LE(offset + 30) + bytes.readUInt16LE(offset + 32);
    if (next > end) throw invalid();
    const name = bytes.toString('utf8', offset + 46, offset + 46 + nameSize);
    if (entries.has(name)) throw invalid();
    entries.set(name, offset);
    offset = next;
  }
  if (offset !== end) throw invalid();
  let budget = 256 * mib;
  return async function* read(name, maxBytes) {
    const at = entries.get(name);
    if (at === undefined) throw invalid();
    const size = bytes.readUInt32LE(at + 24), packed = bytes.readUInt32LE(at + 20);
    const method = bytes.readUInt16LE(at + 10), local = bytes.readUInt32LE(at + 42);
    if (size > maxBytes || size > budget) throw limit();
    budget -= size;
    if (local + 30 > directory || bytes.readUInt32LE(local) !== 0x04034b50 ||
      bytes.readUInt16LE(at + 8) & 1 || bytes.readUInt16LE(local + 6) & 1 ||
      bytes.readUInt16LE(local + 8) !== method || ![0, 8].includes(method)) throw invalid();
    const nameEnd = local + 30 + bytes.readUInt16LE(local + 26);
    const start = nameEnd + bytes.readUInt16LE(local + 28);
    if (start + packed > directory || bytes.toString('utf8', local + 30, nameEnd) !== name) throw invalid();
    const data = bytes.subarray(start, start + packed);
    function* stored() {
      for (let i = 0; i < data.length; i += 64 * 1024) yield data.subarray(i, i + 64 * 1024);
    }
    const inflater = method === 8 ? zlib.createInflateRaw({chunkSize:64 * 1024}) : null;
    inflater?.end(data);
    let actual = 0, crc = 0, nextYield = mib;
    try {
      for await (const chunk of inflater ?? stored()) {
        actual += chunk.length;
        if (actual > size) throw invalid();
        crc = checksum(chunk, crc);
        yield chunk;
        if (actual >= nextYield) { await setImmediate(); nextYield = actual + mib; }
      }
    } finally { inflater?.destroy(); }
    if (actual !== size || crc !== bytes.readUInt32LE(at + 16)) throw invalid();
  };
}

const entities = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
function xmlText(raw) {
  if (!raw.includes('&')) return raw;
  return raw.replace(/&([^&;\s]{1,18});/g, (_, ref) => {
    if (Object.hasOwn(entities, ref)) return entities[ref];
    const hex = /^#x[\da-f]+$/i.test(ref);
    if (!hex && !/^#\d+$/.test(ref)) throw invalid();
    const char = Number.parseInt(ref.slice(hex ? 2 : 1), hex ? 16 : 10);
    if (char > 0x10ffff || (char >= 0xd800 && char <= 0xdfff)) throw invalid();
    return String.fromCodePoint(char);
  });
}

// Streaming SpreadsheetML subset. Stack validation also prevents ignored parts
// (e.g. a formula, comment or extension) from becoming report data.
async function readXml(chunks, { open, close, text }, root) {
  const decoder = new TextDecoder('utf-8', {fatal:true});
  const stack = [];
  let pending = '', sawRoot = false;
  for await (const bytes of chunks) {
    pending += decoder.decode(bytes, {stream:true});
    let pos = 0;
    while (pos < pending.length) {
      const start = pending.indexOf('<', pos);
      if (start < 0) break;
      if (start !== pos) {
        const data = pending.slice(pos, start);
        if (!stack.length && data.trim()) throw invalid();
        text?.(data, stack.at(-1));
      }
      pos = start;
      let end;
      if (pending.startsWith('<!--', start) || pending.startsWith('<?', start)) {
        const terminator = pending.startsWith('<!--', start) ? '-->' : '?>';
        end = pending.indexOf(terminator, start + 2);
        if (end < 0) break;
        pos = end + terminator.length;
        continue;
      }
      end = pending.indexOf('>', start + 1);
      if (end < 0) break;
      // A literal > can occur in a quoted XML attribute.
      let tag = pending.slice(start + 1, end);
      if (tag.includes('"') || tag.includes("'")) {
        let quote = '', cursor = start + 1;
        for (; cursor < pending.length; cursor++) {
          const char = pending[cursor];
          if (quote) { if (char === quote) quote = ''; }
          else if (char === '"' || char === "'") quote = char;
          else if (char === '>') break;
        }
        if (cursor === pending.length) break;
        end = cursor;
        tag = pending.slice(start + 1, end);
      }
      const parsed = /^(\/?)([\w.:-]+)(?=[\s/]|$)/.exec(tag);
      if (!parsed) throw invalid();
      const fullName = parsed[2], name = fullName.split(':').at(-1);
      if (parsed[1]) {
        if (stack.pop() !== fullName) throw invalid();
        close?.(name);
      } else {
        if (!stack.length) {
          if (sawRoot || name !== root) throw invalid();
          sawRoot = true;
        }
        if (stack.length >= 80) throw limit();
        open?.(name, tag, stack.at(-1));
        if (tag.endsWith('/')) close?.(name);
        else stack.push(fullName);
      }
      pos = end + 1;
    }
    pending = pending.slice(pos);
    if (pending.length > mib) throw limit();
  }
  if (stack.length || !sawRoot || (pending + decoder.decode()).trim()) throw invalid();
}

const attributePatterns = new Map();
function attr(tag, name) {
  if (!attributePatterns.has(name)) attributePatterns.set(name,
    new RegExp('\\s' + name + '\\s*=\\s*(?:"([^"]*)"|\'([^\']*)\')'));
  const pattern = attributePatterns.get(name);
  const match = pattern.exec(tag);
  return match ? xmlText(match[1] ?? match[2]) : '';
}
const localName = name => name?.split(':').at(-1);

async function stringTable(read, part) {
  const values = [];
  let value = null, phonetic = false;
  await readXml(read(part, 32 * mib), {
    open(name) {
      if (name === 'si') value = '';
      if (name === 'rPh') phonetic = true;
    },
    text(raw, parent) {
      if (value !== null && !phonetic && localName(parent) === 't') value += xmlText(raw);
    },
    close(name) {
      if (name === 'rPh') phonetic = false;
      if (name !== 'si') return;
      if (values.length >= 300000 || value.length > mib) throw limit();
      values.push(value);
      value = null;
    },
  }, 'sst');
  return values;
}

async function sheetRows(read, part, strings, onRow) {
  let cells, row, col, type, value, formula, data = false;
  let rowCount = 0;
  await readXml(read(part, 192 * mib), {
    open(name, tag, parent) {
      if (name === 'sheetData' && localName(parent) === 'worksheet') data = true;
      if (!data) return;
      if (name === 'row' && localName(parent) === 'sheetData') {
        if (++rowCount > 250000) throw limit();
        row = Number(attr(tag, 'r'));
        if (!Number.isSafeInteger(row) || row < 1 || row > 1048576) throw invalid();
        cells = new Map();
      }
      if (name === 'c' && cells && localName(parent) === 'row') {
        const address = /^([A-Z]{1,3})(\d+)$/.exec(attr(tag, 'r'));
        if (!address || Number(address[2]) !== row) throw invalid();
        col = address[1];
        type = attr(tag, 't');
        value = '';
        formula = false;
      }
      if (name === 'f' && col) formula = true;
    },
    text(raw, parent) {
      if (!col || formula) return;
      if ((type === 'inlineStr' && localName(parent) === 't') || localName(parent) === 'v') value += xmlText(raw);
      if (value.length > mib) throw limit();
    },
    close(name) {
      if (name === 'c' && col) {
        if (!formula && type === 's') {
          if (!/^\d{1,8}$/.test(value) || Number(value) >= strings.length) throw invalid();
          value = strings[Number(value)];
        }
        if (!formula && value) cells.set(col, value.trim());
        col = null;
      }
      if (name === 'row' && cells) { onRow(row, cells); cells = null; }
      if (name === 'sheetData') data = false;
    },
  }, 'worksheet');
}

export async function readApiDiffWorkbook(bytes, visitSheet) {
  const read = zipParts(bytes);
  const sheets = new Map(), targets = new Map();
  let shared = '';
  try {
    await readXml(read('xl/workbook.xml', mib), {open(name, tag, parent) {
      if (name !== 'sheet' || localName(parent) !== 'sheets') return;
      const title = attr(tag, 'name');
      if (!reportSheets.has(title)) return;
      if (sheets.has(title)) throw invalid();
      sheets.set(title, attr(tag, '[\\w.-]+:id'));
    }}, 'workbook');
    if (!sheets.size) throw invalidWorkbook('The workbook has no recognized IFS API Breaking Changes sheet.');
    await readXml(read('xl/_rels/workbook.xml.rels', mib), {open(name, tag) {
      if (name !== 'Relationship') return;
      const type = attr(tag, 'Type').split('/').at(-1);
      if (type !== 'worksheet' && type !== 'sharedStrings') return;
      const target = attr(tag, 'Target');
      if (attr(tag, 'TargetMode') === 'External' || !/^\/?[\w./-]+$/.test(target) || target.split('/').includes('..')) throw invalid();
      const part = target.startsWith('/') ? target.slice(1) : 'xl/' + target;
      if (type === 'sharedStrings') { if (shared) throw invalid(); shared = part; }
      else {
        const id = attr(tag, 'Id');
        if (targets.has(id)) throw invalid();
        targets.set(id, part);
      }
    }}, 'Relationships');
    const strings = shared ? await stringTable(read, shared) : [];
    for (const [sheet, id] of sheets) {
      const callback = visitSheet(sheet);
      await sheetRows(read, targets.get(id), strings, callback);
    }
  } catch (error) {
    throw error.status === 400 ? error : invalid();
  }
}
