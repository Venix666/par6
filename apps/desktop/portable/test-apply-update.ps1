# CI check for apply-update.ps1 on throwaway folders. Uses the real build when given one.
param([string]$Build)
$ErrorActionPreference = 'Stop'
$root = Join-Path ([IO.Path]::GetTempPath()) "par6 swap test $PID"
$target = Join-Path $root 'Par6'
$source = Join-Path $root 'new'
$script = Join-Path $PSScriptRoot 'apply-update.ps1'
# People run the script with Windows PowerShell, which differs from the pwsh that runs this check.
$shell = if ($env:OS -eq 'Windows_NT') { 'powershell.exe' } else { (Get-Process -Id $PID).Path }

function New-Build([string]$directory, [string]$marker) {
  New-Item -ItemType Directory -Force (Join-Path $directory 'resources') | Out-Null
  if ($Build) { Copy-Item (Join-Path $Build '*') $directory -Recurse -Force }
  else { foreach ($name in 'Par6.exe', 'par6-portable', 'par6-build.json') { Set-Content (Join-Path $directory $name) $marker } }
  Set-Content (Join-Path $directory 'resources/marker.txt') $marker
}
function Assert([bool]$condition, [string]$message) { if (-not $condition) { throw "FAILED: $message" } }
function Marker { (Get-Content (Join-Path $target 'resources/marker.txt')).Trim() }
function Run([string[]]$extra) {
  & $shell -NoProfile -ExecutionPolicy Bypass -File $script -Target $target -WaitSeconds 5 @extra | Out-Host
  $LASTEXITCODE
}

try {
  New-Build $target 'old'
  New-Build $source 'new'
  New-Item -ItemType Directory -Force (Join-Path $target 'data/userdata') | Out-Null
  Set-Content (Join-Path $target 'data/userdata/statev2.sqlite') 'threads'

  Assert ((Run '-Source', $source) -eq 0) 'update exits 0'
  Assert ((Marker) -eq 'new') 'new build is in place'
  Assert ((Get-Content (Join-Path $target 'data/userdata/statev2.sqlite')) -eq 'threads') 'data kept'
  Assert (Test-Path (Join-Path $target 'data/updates/backup/statev2.sqlite')) 'database backed up'

  Assert ((Run '-Rollback') -eq 0) 'rollback exits 0'
  Assert ((Marker) -eq 'old') 'previous build restored'

  # By hand: the copy inside the new build, with no -Source.
  Copy-Item -LiteralPath $script (Join-Path $source 'apply-update.ps1') -Force
  & $shell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $source 'apply-update.ps1') -Target $target -WaitSeconds 5 | Out-Host
  Assert ($LASTEXITCODE -eq 0) 'update without -Source exits 0'
  Assert ((Marker) -eq 'new') 'update without -Source installs its own folder'
  Assert ((Run '-Rollback') -eq 0) 'rollback after it exits 0'

  Remove-Item (Join-Path $source 'Par6.exe')
  Assert ((Run '-Source', $source) -ne 0) 'incomplete build is refused'
  Assert ((Marker) -eq 'old') 'old build untouched'
  Assert (Test-Path (Join-Path $target 'Par6.exe')) 'old app still there'

  # An interrupted swap: the old build left, the new one only partly arrived.
  New-Build $source 'new'
  Assert ((Run '-Source', $source) -eq 0) 'update exits 0 again'
  Set-Content (Join-Path $target 'data/updates/journal.txt') 'in'
  Remove-Item (Join-Path $target 'Par6.exe')
  Assert ((Run '-Rollback') -eq 0) 'repair exits 0'
  Assert ((Marker) -eq 'old' -and (Test-Path (Join-Path $target 'Par6.exe'))) 'interrupted update repaired'
  Write-Host 'Update swap checks passed.'
} finally {
  Remove-Item $root -Recurse -Force -ErrorAction SilentlyContinue
}
