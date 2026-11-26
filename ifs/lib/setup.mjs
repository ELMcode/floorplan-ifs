import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';

const runFile = promisify(execFile);
const folderDialog = `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName System.Windows.Forms
$dialog = [System.Windows.Forms.FolderBrowserDialog]::new()
$owner = [System.Windows.Forms.Form]::new()
try {
  $dialog.Description = 'Choose an existing IFS source directory'
  $dialog.ShowNewFolderButton = $false
  $owner.TopMost = $true
  $owner.ShowInTaskbar = $false
  if ($dialog.ShowDialog($owner) -eq [System.Windows.Forms.DialogResult]::OK) {
    [Console]::WriteLine($dialog.SelectedPath)
  }
} finally {
  $dialog.Dispose()
  $owner.Dispose()
}`;

export async function browseWindowsFolder() {
  const powershell = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const { stdout } = await runFile(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Sta', '-Command', folderDialog],
    { windowsHide: true, maxBuffer: 128 * 1024 });
  return stdout.trim();
}

export async function promptReleases(prompt, browse = process.platform === 'win32' ? browseWindowsFolder : null, report = console.log) {
  const read = async text => (await prompt.question(text)).trim().replace(/^"(.*)"$/, '$1');
  const folder = async text => {
    const question = text + (browse ? ' [? to browse]: ' : ': ');
    for (;;) {
      const value = await read(question);
      if (value !== '?' || !browse) return value;
      const selected = await browse().catch(() => { report('Folder picker unavailable. Enter a path or leave it blank.'); });
      if (selected) return selected;
    }
  };
  const core = await folder('Target Core directory (blank for Cust only)');
  const cust = await folder(core ? 'Target Cust directory (optional)' : 'Target Cust directory');
  if (!core && !cust) throw new Error('Provide a target Core or Cust directory.');
  const label = await read('Target release label (optional): ');
  const beforeCore = core && await folder('Previous Core directory (optional)');
  const releases = [{ label: label || 'Target', core: core || undefined, cust: cust || undefined }];
  if (beforeCore) {
    const beforeCust = await folder('Previous Cust directory (blank to reuse target Cust)');
    const beforeLabel = await read('Previous release label (optional): ');
    releases.unshift({ label: beforeLabel || 'Previous', core: beforeCore, cust: beforeCust || cust || undefined });
  }
  return releases;
}
