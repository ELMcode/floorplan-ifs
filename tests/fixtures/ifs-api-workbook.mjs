import { deflateRawSync } from 'node:zlib';

// A small in-memory OOXML fixture. The two worksheet paths are deliberately
// nonsequential, so the reader has to follow workbook relationships.
function zip(files) {
  const contents = [], catalog = [];
  let offset = 0;
  for (const [name, xml] of Object.entries(files)) {
    const filename = Buffer.from(name), data = Buffer.from(xml), packed = deflateRawSync(data);
    let crc = 0xffffffff;
    for (const byte of data) {
      crc ^= byte;
      for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
    const header = Buffer.alloc(30), entry = Buffer.alloc(46);
    header.writeUInt32LE(0x04034b50); header.writeUInt16LE(20, 4); header.writeUInt16LE(8, 8);
    header.writeUInt32LE((~crc) >>> 0, 14); header.writeUInt32LE(packed.length, 18);
    header.writeUInt32LE(data.length, 22); header.writeUInt16LE(filename.length, 26);
    entry.writeUInt32LE(0x02014b50); entry.writeUInt16LE(20, 4);
    header.copy(entry, 6, 4, 28); entry.writeUInt32LE(offset, 42);
    contents.push(header, filename, packed);
    catalog.push(entry, filename);
    offset += header.length + filename.length + packed.length;
  }
  const directory = Buffer.concat(catalog), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(catalog.length / 2, 8); end.writeUInt16LE(catalog.length / 2, 10);
  end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...contents, directory, end]);
}

export function apiDiffFixture(overrides = {}) {
  const header = ['API Name', 'Previous Path', 'Previous HTTP Method', 'Category of the Change', 'Details'];
  const strings = [];
  function row(line, values) {
    const cells = values.map((value, i) => {
      const address = String.fromCharCode(65 + i) + line;
      if (typeof value === 'object') return '<c r="' + address + '" t="str"><f>IF(1,1,0)</f><v>' + value.cached + '</v></c>';
      strings.push(value);
      return '<c r="' + address + '" t="s"><v>' + (strings.length - 1) + '</v></c>';
    });
    return '<row r="' + line + '">' + cells.join('') + '</row>';
  }
  const main = [
    ['API changes between 25R2 SU6 and Service Update 7'], header,
    ['AuditHandling', '/KnownSet', 'GET', 'Response body changed'],
    ['API changes between 25R2 GA and 25R2 SU6'], header,
    ['AuditHandling', '/KnownSet(Ref=1)/Child', 'PATCH', 'Parameter changed', 'A &amp; B'],
    ['AuditHandling', '/OtherSet/KnownSet', 'POST', 'Action changed'],
    ['AuditHandling', '/knownset', 'GET', 'Path changed'],
    ['AuditHandling', '/PageSet', 'GET', 'Path changed'],
    ['OtherHandling', '/NoSet', 'DELETE', 'Method removed'],
    [{cached:'AuditHandling'}, '/KnownSet', 'GET', 'Synthetic cached value'],
    ['Unrelated', '/KnownSet', 'GET', 'Changed'],
    ['API changes between 24R2 GA and 25R2 GA'], header,
    ['AuditHandling', '/KnownSet', 'GET', 'Changed'],
  ].map((values, i) => row(i + 1, values)).join('');
  const premium = [
    ['API changes between 25R2 GA and 25R2 SU6'], header,
    ['AuditHandling', '/NoSet', 'POST', 'Changed'],
  ].map((values, i) => row(i + 1, values)).join('');
  const sheet = data => '<worksheet><sheetData>' + data + '</sheetData></worksheet>';
  return zip({
    'xl/workbook.xml': '<workbook xmlns:r="rel"><sheets><sheet name="API Breaking Changes" r:id="a"/><sheet name="Premium API Breaking Changes" r:id="p"/><sheet name="Used List of APIs" r:id="x"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="a" Type="rel/worksheet" Target="/xl/worksheets/report.xml"/><Relationship Id="p" Type="rel/worksheet" Target="worksheets/premium.xml"/><Relationship Id="s" Type="rel/sharedStrings" Target="strings.xml"/></Relationships>',
    'xl/strings.xml': '<sst>' + strings.map(value => '<si><r><t>' + value + '</t></r></si>').join('') + '</sst>',
    'xl/worksheets/report.xml':sheet(main),
    'xl/worksheets/premium.xml':sheet(premium),
    'xl/vbaProject.bin':'ignored',
    ...overrides,
  });
}
