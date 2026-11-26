param(
  [Parameter(Mandatory)] [string] $StageDirectory,
  [Parameter(Mandatory)] [string] $NodeDistribution,
  [string] $MarkerFile
)
$ErrorActionPreference = 'Stop'
$stage = (Resolve-Path -LiteralPath $StageDirectory).Path
$runtime = (Resolve-Path -LiteralPath $NodeDistribution).Path
$msi = @(Get-ChildItem -LiteralPath (Join-Path $stage 'artifacts') -Filter '*.msi')
if ($msi.Count -ne 1) { throw 'Expected one MSI.' }
$audit = Join-Path $stage ('privacy-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $audit | Out-Null
$installer = New-Object -ComObject WindowsInstaller.Installer
$database = $installer.OpenDatabase($msi[0].FullName, 0)
$metadata = Join-Path $audit 'installer-tables.txt'
$data = [Collections.Generic.List[string]]::new()
$summary = $database.SummaryInformation(0)
foreach ($number in @(2,3,4,5,6,7,8,9,18)) { $data.Add([string]$summary.Property($number)) }
foreach ($table in @('Property','Directory','File','Registry','Shortcut','Media','Upgrade','RemoveFile','Component')) {
  $view = $database.OpenView(('SELECT * FROM `{0}`' -f $table))
  $view.Execute()
  $rows = 0
  try {
    while ($record = $view.Fetch()) {
      $rows++
      if ($table -eq 'Registry' -and ($record.IntegerData(2) -ne 1 -or $record.StringData(3) -ne 'Software\ELMcode\FloorplanIFS\Installer')) {
        throw 'Unexpected registry destination in the MSI.'
      }
      if ($table -eq 'Media' -and !$record.StringData(4).StartsWith('#')) { throw 'The MSI requires an external cabinet.' }
      for ($i = 1; $i -le $record.FieldCount(); $i++) { $data.Add([string]$record.StringData($i)) }
    }
  } finally { $view.Close() }
  if (!$rows) { throw "Expected populated MSI table: $table" }
  Write-Output "$table verified ($rows rows)."
}
[IO.File]::WriteAllLines($metadata, $data, [Text.UTF8Encoding]::new($false))
# MSI administrative images retain legacy path-length limits.
$temporary = (Get-Item -LiteralPath ([IO.Path]::GetTempPath())).FullName.TrimEnd('\')
$image = Join-Path $temporary ('floorplan-msi-' + [guid]::NewGuid().ToString('N'))
$log = Join-Path $audit 'admin.log'
$argsLine = "/a `"$($msi[0].FullName)`" /qn /norestart TARGETDIR=`"$image`" /l*v `"$log`""
$result = Start-Process -FilePath msiexec.exe -ArgumentList $argsLine -WindowStyle Hidden -Wait -PassThru
if ($result.ExitCode -ne 0) { throw "MSI administrative extraction returned $($result.ExitCode)." }
$entry = @(Get-ChildItem -LiteralPath $image -Recurse -Filter 'workbench.mjs' -File)
if ($entry.Count -ne 1) { throw 'Could not locate the installed workbench payload.' }
$payload = $entry[0].Directory.Parent.FullName
$outside = @(Get-ChildItem -LiteralPath $image -File -Recurse | Where-Object { !$_.FullName.StartsWith($payload + '\', [StringComparison]::OrdinalIgnoreCase) })
if ($outside.Count -ne 1 -or $outside[0].Extension -ne '.msi') { throw 'Unexpected files outside the application in the MSI image.' }
$arguments = @((Join-Path $PSScriptRoot 'verify-privacy.mjs'), $stage, $runtime, $payload, $metadata)
if ($MarkerFile) { $arguments += (Resolve-Path -LiteralPath $MarkerFile).Path }
& (Join-Path $runtime 'node.exe') @arguments
if ($LASTEXITCODE -ne 0) { throw 'Distribution privacy verification failed.' }
$resolved = (Resolve-Path -LiteralPath $image).Path
if ([IO.Path]::GetDirectoryName($resolved) -ne $temporary -or [IO.Path]::GetFileName($resolved) -notmatch '^floorplan-msi-[0-9a-f]{32}$') { throw 'Unexpected extraction path.' }
Remove-Item -LiteralPath $resolved -Recurse -Force
