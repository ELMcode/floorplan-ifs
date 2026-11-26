param(
  [Parameter(Mandatory)] [string] $Msi,
  [Parameter(Mandatory)] [string] $QueryExecutable,
  [Parameter(Mandatory)] [string] $TestDirectory,
  [string] $PreviousMsi
)
$ErrorActionPreference = 'Stop'
$package = (Resolve-Path -LiteralPath $Msi).Path
$query = (Resolve-Path -LiteralPath $QueryExecutable).Path
$test = [IO.Path]::GetFullPath($TestDirectory)
$install = Join-Path $env:LOCALAPPDATA 'Programs\FloorplanIFS'
$shortcut = Join-Path ([Environment]::GetFolderPath('Programs')) 'Floorplan for IFS Cloud.lnk'
$registry = 'HKCU:\Software\ELMcode\FloorplanIFS\Installer'
foreach ($owned in @($install, $shortcut, $registry, $test)) {
  if (Test-Path -LiteralPath $owned) { throw "A clean test requires an unused location: $owned" }
}
New-Item -ItemType Directory -Path $test | Out-Null
function Invoke-TestMsi([string] $mode, [string] $step, [string] $target = $package, [int] $expected = 0) {
  $log = Join-Path $test "$step.log"
  $result = Start-Process -FilePath 'msiexec.exe' -ArgumentList "$mode `"$target`" /qn /norestart /l*v `"$log`"" -WindowStyle Hidden -Wait -PassThru
  if ($result.ExitCode -ne $expected) { throw "Windows Installer returned $($result.ExitCode). See $log" }
}
$installed = $null
try {
  if ($PreviousMsi) {
    $previous = (Resolve-Path -LiteralPath $PreviousMsi).Path
    Invoke-TestMsi '/i' 'install-previous' $previous
    $installed = $previous
  }
  Invoke-TestMsi '/i' 'install'
  $installed = $package
  if ($PreviousMsi) {
    Invoke-TestMsi '/i' 'reject-downgrade' $previous 1603
    if (!(Select-String -Quiet -LiteralPath (Join-Path $test 'reject-downgrade.log') -Pattern 'A newer version of Floorplan')) {
      throw 'The previous installer failed for an unexpected reason.'
    }
  }
  $link = (New-Object -ComObject WScript.Shell).CreateShortcut($shortcut)
  $cache = Join-Path $env:LOCALAPPDATA 'FloorplanIFS\Data\cache'
  if ($link.TargetPath -ne (Join-Path $install 'runtime\node.exe') -or !$link.Arguments.Contains($cache)) {
    throw 'The Start shortcut did not resolve to the bundled runtime and user cache.'
  }
  if (!(Test-Path -LiteralPath $registry)) { throw 'The installer registration is missing.' }
  # Use a new child of the real data location so existing personal indexes stay outside the test.
  $testCache = Join-Path $cache ('verification-' + [guid]::NewGuid().ToString('N'))
  & $link.TargetPath (Join-Path $PSScriptRoot 'verify-workbench.mjs') $install $query $test $testCache
  if ($LASTEXITCODE -ne 0) { throw 'Installed workbench verification failed.' }
  $cacheFiles = @(Get-ChildItem -LiteralPath $testCache -File -Recurse)
  if ($cacheFiles.Count -eq 0) { throw 'Expected a saved user cache.' }
  $file = Join-Path $install 'ifs\query.mjs'
  $before = (Get-FileHash -LiteralPath $file).Hash
  Remove-Item -LiteralPath $file
  Invoke-TestMsi '/fa' 'repair'
  if ((Get-FileHash -LiteralPath $file).Hash -ne $before) { throw 'Repair did not restore the original file.' }
} finally {
  if ($installed) { Invoke-TestMsi '/x' 'uninstall' $installed }
}
foreach ($removed in @($install, $shortcut, $registry)) {
  if (Test-Path -LiteralPath $removed) { throw "Uninstall left an installer-owned location: $removed" }
}
foreach ($saved in $cacheFiles) {
  if (!(Test-Path -LiteralPath $saved.FullName)) { throw 'Uninstall removed user-owned data.' }
}
# Clean up only the isolated test cache created above.
$cacheRoot = (Resolve-Path -LiteralPath $cache).Path
$testRoot = (Resolve-Path -LiteralPath $testCache).Path
if ([IO.Path]::GetDirectoryName($testRoot) -ne $cacheRoot -or [IO.Path]::GetFileName($testRoot) -notmatch '^verification-[0-9a-f]{32}$') { throw 'Unexpected test cache path.' }
Remove-Item -LiteralPath $testRoot -Recurse -Force
Write-Output "Install, shortcut, repair and uninstall passed. Uninstall preserved $($cacheFiles.Count) user cache files."
