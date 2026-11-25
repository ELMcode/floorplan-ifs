param(
  [Parameter(Mandatory = $true)] [string] $NodeDistribution,
  [Parameter(Mandatory = $true)] [string] $Destination,
  [Parameter(Mandatory = $true)] [string] $StageDirectory,
  [string] $Ref = 'HEAD'
)
$ErrorActionPreference = 'Stop'
$repo = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$runtime = (Resolve-Path -LiteralPath $NodeDistribution).Path
$exe = Join-Path $runtime 'node.exe'
$license = Join-Path $runtime 'LICENSE'
if (!(Test-Path -LiteralPath $exe -PathType Leaf) -or !(Test-Path -LiteralPath $license -PathType Leaf)) {
  throw 'Provide an extracted official Node.js Windows x64 distribution with node.exe and LICENSE.'
}
$architecture = & $exe -p 'process.platform + ":" + process.arch'
if ($LASTEXITCODE -ne 0 -or $architecture -ne 'win32:x64') { throw 'The bundled runtime must be Windows x64.' }
$stage = [IO.Path]::GetFullPath($StageDirectory)
$zip = [IO.Path]::GetFullPath($Destination)
if (Test-Path -LiteralPath $zip) { throw 'Use a new destination archive.' }
if (Test-Path -LiteralPath $stage) { throw 'Use an empty staging location that does not exist yet.' }
New-Item -ItemType Directory -Path $stage | Out-Null
$source = Join-Path $stage 'application.zip'
git -C $repo archive --format=zip "--output=$source" --prefix=Floorplan-IFS/ $Ref
if ($LASTEXITCODE -ne 0) { throw 'Git could not assemble the application.' }
Expand-Archive -LiteralPath $source -DestinationPath $stage
$app = Join-Path $stage 'Floorplan-IFS'
$destRuntime = Join-Path $app 'runtime'
New-Item -ItemType Directory -Path $destRuntime | Out-Null
Copy-Item -LiteralPath $exe -Destination (Join-Path $destRuntime 'node.exe')
Copy-Item -LiteralPath $license -Destination (Join-Path $destRuntime 'LICENSE')
$launcher = [IO.File]::ReadAllText((Join-Path $PSScriptRoot 'windows-portable/Start Floorplan IFS.cmd'))
[IO.File]::WriteAllText((Join-Path $app 'Start Floorplan IFS.cmd'),$launcher.Replace([string][char]13,'').Replace([string][char]10, [Environment]::NewLine))
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'windows-portable/START HERE.txt') -Destination (Join-Path $app 'START HERE.txt')
Compress-Archive -LiteralPath $app -DestinationPath $zip -CompressionLevel Optimal
Get-FileHash -LiteralPath $zip -Algorithm SHA256
