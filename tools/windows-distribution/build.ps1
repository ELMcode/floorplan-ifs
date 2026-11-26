param(
  [Parameter(Mandatory)] [string] $NodeDistribution,
  [Parameter(Mandatory)] [string] $WixExecutable,
  [Parameter(Mandatory)] [string] $StageDirectory,
  [Parameter(Mandatory)] [ValidatePattern('^\d+\.\d+\.\d+$')] [string] $ProductVersion,
  [string] $Ref = 'HEAD'
)
$ErrorActionPreference = 'Stop'
$repo = (Resolve-Path (Join-Path $PSScriptRoot '../..')).Path
$runtime = (Resolve-Path -LiteralPath $NodeDistribution).Path
$node = Join-Path $runtime 'node.exe'
$wix = (Resolve-Path -LiteralPath $WixExecutable).Path
if (!(Test-Path -LiteralPath (Join-Path $runtime 'LICENSE') -PathType Leaf)) { throw 'Supply the complete official Node.js Windows x64 distribution, including LICENSE.' }
$validatedRuntime = & $node -p "process.platform === 'win32' && process.arch === 'x64' && (Number(process.versions.node.split('.')[0]) > 26 || (Number(process.versions.node.split('.')[0]) === 26 && Number(process.versions.node.split('.')[1]) >= 9))"
if ($LASTEXITCODE -ne 0 -or $validatedRuntime -ne 'true') { throw 'Use a Windows x64 Node.js runtime supporting SEA with a virtual file system (tested with 26.13.1).' }
$stage = [IO.Path]::GetFullPath($StageDirectory)
if (Test-Path -LiteralPath $stage) { throw 'Choose a new staging directory.' }
$commit = git -C $repo rev-parse --verify --end-of-options "$Ref^{commit}"
if ($LASTEXITCODE -ne 0) { throw 'The selected Git revision is unavailable.' }
New-Item -ItemType Directory -Path $stage | Out-Null
$archive = Join-Path $stage 'source.zip'
git -C $repo archive --format=zip "--output=$archive" $commit -- ifs skills/floorplan/assets skills/floorplan/scripts/lib LICENSE tools/windows-distribution
if ($LASTEXITCODE -ne 0) { throw 'Git could not archive the selected source.' }
$source = Join-Path $stage 'source'
Expand-Archive -LiteralPath $archive -DestinationPath $source
& $node (Join-Path $source 'tools/windows-distribution/build.mjs') $stage $runtime $wix $ProductVersion
if ($LASTEXITCODE -ne 0) { throw 'The Windows distribution build failed.' }
Write-Output "Built commit $commit with Node $(& $node --version) and WiX $(& $wix --version)."
Get-ChildItem -LiteralPath (Join-Path $stage 'artifacts') -File | Get-FileHash -Algorithm SHA256
