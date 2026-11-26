import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { copyFile, cp, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// The PowerShell entry point runs this file from the selected commit's archive.
const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '../..');
const [stage, runtime, wix, version] = process.argv.slice(2);
const payload = path.join(stage, 'payload');
const artifacts = path.join(stage, 'artifacts');
await Promise.all([mkdir(payload), mkdir(artifacts)]);
for (const folder of ['ifs', 'skills/floorplan/assets', 'skills/floorplan/scripts/lib']) {
  await cp(path.join(repo, folder), path.join(payload, folder), { recursive: true });
}
await mkdir(path.join(payload, 'runtime'));
await copyFile(path.join(repo, 'LICENSE'), path.join(payload, 'LICENSE'));
for (const file of ['node.exe', 'LICENSE']) {
  await copyFile(path.join(runtime, file), path.join(payload, 'runtime', file));
}
const assets = {
  LICENSE: path.join(payload, 'LICENSE'),
  'runtime/LICENSE': path.join(payload, 'runtime/LICENSE'),
  'worker-entry.mjs': path.join(here, 'worker-entry.mjs'),
  'ifs/query.mjs': path.join(payload, 'ifs/query.mjs'),
};
for (const name of await readdir(path.join(payload, 'ifs/lib'))) {
  if (name.endsWith('.mjs')) assets['ifs/lib/' + name] = path.join(payload, 'ifs/lib', name);
}
const seaConfig = path.join(stage, 'query-sea.json');
await writeFile(seaConfig, JSON.stringify({
  main: path.join(here, 'query-entry.mjs'), mainFormat: 'module', useVfs: true,
  disableExperimentalSEAWarning: true, execArgvExtension: 'none', assets,
  output: path.join(artifacts, 'floorplan-ifs-query.exe'),
}, null, 2));
execFileSync(process.execPath, ['--build-sea', seaConfig], { stdio: 'inherit' });

const xml = value => value.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
const id = relative => createHash('sha256').update(relative.toLowerCase()).digest('hex').slice(0, 32);
const namespace = 'http://wixtoolset.org/schemas/v4/wxs';
const components = [];
const directoryXml = [];
function component(key, content) {
  const componentId = 'C' + id(key);
  const namespaceBytes = Buffer.from('1e25b056a68a4987b73981ac51584781', 'hex');
  const digest = createHash('sha1').update(namespaceBytes).update(key.toLowerCase()).digest();
  digest[6] = (digest[6] & 15) | 0x50;
  digest[8] = (digest[8] & 63) | 0x80;
  const guid = digest.subarray(0, 16).toString('hex').replace(/^(........)(....)(....)(....)(............)$/, '{$1-$2-$3-$4-$5}');
  components.push(componentId);
  directoryXml.push('<Component Id="' + componentId + '" Guid="' + guid + '">', content,
    '<RegistryValue Root="HKCU" Key="Software\\ELMcode\\FloorplanIFS\\Installer" Name="' + componentId +
      '" Type="integer" Value="1" KeyPath="yes" /></Component>');
}
async function harvest(relative, directoryId) {
  component('directory/' + relative, '<RemoveFolder Id="Remove' + directoryId + '" On="uninstall" />');
  const children = await readdir(path.join(payload, relative), { withFileTypes: true });
  children.sort((a, b) => a.name.localeCompare(b.name, 'en'));
  for (const child of children) {
    const key = path.posix.join(relative, child.name);
    if (child.isDirectory()) {
      const childId = 'D' + id(key);
      directoryXml.push('<Directory Id="' + childId + '" Name="' + xml(child.name) + '">');
      await harvest(key, childId);
      directoryXml.push('</Directory>');
    } else if (child.isFile()) {
      const fileId = key === 'runtime/node.exe' ? 'RuntimeNode' : 'F' + id(key);
      component('file/' + key, '<File Id="' + fileId + '" Name="' + xml(child.name) +
        '" Source="' + xml(path.join(payload, key)) + '" />');
    } else {
      throw new Error('Unexpected file type in the installer payload at ' + key);
    }
  }
}
await harvest('', 'INSTALLFOLDER');
const fragment = path.join(stage, 'payload.wxs');
await writeFile(fragment, ['<Wix xmlns="' + namespace + '"><Fragment><DirectoryRef Id="INSTALLFOLDER">',
  ...directoryXml, '</DirectoryRef><ComponentGroup Id="ApplicationFiles">',
  ...components.map(name => '<ComponentRef Id="' + name + '" />'), '</ComponentGroup></Fragment></Wix>'].join('\n'));
// ICO supports a PNG image directly. Keep the shared Floorplan artwork intact.
const png = await readFile(path.join(payload, 'skills/floorplan/assets/favicon.png'));
const iconHeader = Buffer.alloc(22);
iconHeader.writeUInt16LE(1, 2); // icon type
iconHeader.writeUInt16LE(1, 4); // image count
iconHeader[6] = png.readUInt32BE(16);
iconHeader[7] = png.readUInt32BE(20);
iconHeader.writeUInt16LE(1, 10);
iconHeader.writeUInt16LE(32, 12);
iconHeader.writeUInt32LE(png.length, 14);
iconHeader.writeUInt32LE(iconHeader.length, 18);
const icon = path.join(stage, 'floorplan.ico');
await writeFile(icon, Buffer.concat([iconHeader, png]));
execFileSync(wix, ['build', '-arch', 'x64', '-d', 'ProductVersion=' + version, '-d', 'AppIcon=' + icon, '-pdbtype', 'none',
  '-intermediateFolder', path.join(stage, 'wix-obj'), '-o', path.join(artifacts, 'Floorplan-IFS-' + version + '-x64.msi'),
  path.join(here, 'package.wxs'), fragment], { stdio: 'inherit' });
