import { createHash } from 'node:crypto';
import path from 'node:path';
import { studioTarget } from './studio-engine.mjs';
import { studioContextLimits, studioPathParts, studioReviewSupports } from './studio-sources.mjs';

export { discoverStudioDesktop } from './studio-engine.mjs';

const archiveDate = 0x21; // 1980-01-01, the first DOS date supported by ZIP.
const crcTable = Uint32Array.from({ length: 256 }, (_, byte) => {
  let entry = byte;
  for (let bit = 0; bit < 8; bit++) entry = (entry >>> 1) ^ ((entry & 1) ? 0xedb88320 : 0);
  return entry;
});

function checksum(bytes) {
  let value = 0xffffffff;
  for (const byte of bytes) value = (value >>> 8) ^ crcTable[(value ^ byte) & 255];
  return (value ^ 0xffffffff) >>> 0;
}

function reviewInputError() {
  return Object.assign(new Error('The selected files could not be copied safely for Developer Studio.'), { code: 'STUDIO_REVIEW_INPUT' });
}

function sourceFile(document) {
  const parts = studioPathParts(document?.path);
  if (!parts || !['Core', 'Cust'].includes(document.layer) || typeof document.text !== 'string') throw reviewInputError();
  const name = parts.at(-1);
  const kind = path.posix.extname(name).slice(1).toLowerCase();
  if (name.toLowerCase() !== 'deploy.ini' && !studioReviewSupports({ kind })) throw reviewInputError();
  return kind;
}

// ZIP's store method keeps the bounded snapshot portable without a runtime dependency.
function archive(entries) {
  const chunks = [], directory = [];
  let offset = 0, directorySize = 0;
  for (const { path: name, bytes } of entries) {
    const filename = Buffer.from(name);
    const crc = checksum(bytes);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(archiveDate, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(bytes.length, 18);
    local.writeUInt32LE(bytes.length, 22);
    local.writeUInt16LE(filename.length, 26);
    chunks.push(local, filename, bytes);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(archiveDate, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(bytes.length, 20);
    central.writeUInt32LE(bytes.length, 24);
    central.writeUInt16LE(filename.length, 28);
    central.writeUInt32LE(offset, 42);
    directory.push(central, filename);
    directorySize += central.length + filename.length;
    offset += local.length + filename.length + bytes.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directorySize, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...chunks, ...directory, end], offset + directorySize + end.length);
}

function instructions(target, selected, entryLayer, coreContext, { limited, missingCompanion, missingDeployment, staged }) {
  const project = entryLayer === 'Cust' ? 'IFS Customization Project' : 'IFS R&D Core Project';
  return [
    'Floorplan for IFS Cloud',
    'Developer Studio review of an indexed snapshot',
    '',
    `Target version: ${target}`,
    `Selected ${entryLayer} file: ${selected}`,
    '',
    staged ? '1. This folder contains the local review copy outside your IFS repositories.' :
      '1. Extract this ZIP to a new local folder outside your IFS repositories.',
    `2. Use a separate, disconnected ${project} for ${target}. In New Project, choose Existing and point Project Folder to the review folder containing workspace/.`,
    `3. Confirm ${target} as Target Version and keep the project locations within the review copy.`,
    ...(entryLayer === 'Cust' ? [
      '   Set Core Files to a separate, complete local copy of the matching IFS release checkout. Keep that copy outside the original IFS repositories.',
      ...(coreContext ? ['   The included core/ directory contains a bounded subset for source reference. The project wizard expects the complete checkout.'] : []),
    ] : []),
    '   If the wizard requires a database definition, use a separate offline project for this release and put the copied workspace there. Keep its database disconnected.',
    '   File > Open File can display editor hints without a project. Project Settings provides the selected target, and project association enables the Static Code Analysis command.',
    `4. Open ${selected} in the new project. Use Static Code Analysis in the editor context menu.`,
    '5. Read the findings in Developer Studio’s Output pane. Review file and line evidence against the copied sources.',
    '',
    ...(limited ? ['The copied context is bounded or incomplete. Missing files can affect the findings.', ''] : []),
    ...(missingCompanion ? ['Floorplan could not identify a unique companion model for at least one implementation file. Static Code Analysis can require that model.'] : []),
    ...(missingDeployment ? ['Floorplan could not find deploy.ini for at least one component. Static Code Analysis can require this file.'] : []),
    'floorplan-snapshot.json records the copied file paths and SHA-256 checksums.',
    'Close the temporary Developer Studio project when finished, then delete the review copy and any ZIP you saved.',
    '',
  ].join('\r\n');
}

/** Validates and arranges a shared layer-specific snapshot for download or local staging. */
export function studioReviewSnapshot({ target, entry, entryLayer, documents, limited = false,
  missingCompanion = false, missingDeployment = false, staged = false }) {
  const expectedTarget = studioTarget({ studio: { expectedTarget: target } });
  if (!expectedTarget || !studioPathParts(entry) || !['Core', 'Cust'].includes(entryLayer) ||
    !Array.isArray(documents) || !documents.length || documents.length > studioContextLimits.files) throw reviewInputError();
  const copied = [], names = new Set();
  const selected = `workspace/${entry}`;
  let available = false, coreContext = false, total = 0;
  for (const document of documents) {
    const kind = sourceFile(document);
    if (entryLayer === 'Core' && document.layer === 'Cust') { limited = true; continue; }
    const { path, layer, text } = document;
    const size = Buffer.byteLength(text);
    total += size;
    if (size > studioContextLimits.fileBytes || total > studioContextLimits.bytes) throw reviewInputError();
    const folder = entryLayer === 'Cust' && layer === 'Core' ? 'core' : 'workspace';
    const archivePath = `${folder}/${path}`;
    const key = archivePath.toLowerCase();
    if (names.has(key)) throw reviewInputError();
    names.add(key);
    copied.push({ path: archivePath, layer, bytes: Buffer.from(text) });
    available ||= path === entry && layer === entryLayer && studioReviewSupports({ kind });
    coreContext ||= folder === 'core';
  }
  if (!available || [...names].some(name => name.split('/').slice(0, -1).some((_, index) =>
    names.has(name.split('/').slice(0, index + 1).join('/'))))) throw reviewInputError();
  const requiresCoreFiles = entryLayer === 'Cust';
  limited = Boolean(limited || missingCompanion || missingDeployment || requiresCoreFiles);
  const manifest = { version: 1, target: expectedTarget, entry: selected, layer: entryLayer, limited, requiresCoreFiles,
    files: copied.map(({ path, layer, bytes }) => ({ path, layer, sha256: createHash('sha256').update(bytes).digest('hex') })) };
  const entries = [
    { path: 'README.txt', bytes: Buffer.from(instructions(expectedTarget, selected, entryLayer, coreContext,
      { limited, missingCompanion, missingDeployment, staged })) },
    { path: 'floorplan-snapshot.json', bytes: Buffer.from(JSON.stringify(manifest, null, 2) + '\n') },
    ...copied,
  ];
  return { entries, target: expectedTarget, entry: selected, files: copied.length, limited, requiresCoreFiles };
}

/** Packages the selected layer and bounded local context for the supported Developer Studio project wizard. */
export function studioReviewBundle(values) {
  const { entries, target, entry, files, limited } = studioReviewSnapshot(values);
  return { bytes: archive(entries), filename: `Floorplan-IFS-Studio-${target}.zip`, target, entry, files, limited };
}
