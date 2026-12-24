# Puts a new Par6 build over a portable Par6 folder. `data` is never moved or deleted.
#   Update:  apply-update.ps1 -Target <Par6 folder> [-Source <new build folder>]
#   Undo:    apply-update.ps1 -Target <Par6 folder> -Rollback
# The old build moves to data\updates\previous, and Par6.exe moves out first and in
# last, so an interrupted run can never start a half-copied app.
param(
  [Parameter(Mandatory)][string]$Target,
  [string]$Source,
  [switch]$Rollback,
  [switch]$Relaunch,
  [int]$WaitSeconds = 60
)
$ErrorActionPreference = 'Stop'
# Set here: Windows PowerShell leaves $PSScriptRoot empty in a parameter default under -File.
if (-not $Source) { $Source = $PSScriptRoot }

$restoreName = 'Restore previous Par6.cmd'
$Target = [IO.Path]::GetFullPath($Target).TrimEnd('\', '/')
if (-not (Test-Path -LiteralPath (Join-Path $Target 'par6-portable'))) {
  throw "$Target is not a portable Par6 folder. Nothing was changed."
}
$updates = Join-Path (Join-Path $Target 'data') 'updates'
$previous = Join-Path $updates 'previous'
$staged = Join-Path $updates 'staged'
$journal = Join-Path $updates 'journal.txt'
New-Item -ItemType Directory -Force $updates | Out-Null

function Write-Log([string]$message) {
  Write-Host $message
  Add-Content -LiteralPath (Join-Path $updates 'update.log') "$(Get-Date -Format s) $message"
}

# Everything that belongs to the app, with Par6.exe at the chosen end.
function Get-AppItems([string]$directory, [switch]$ExeFirst) {
  $items = @(Get-ChildItem -LiteralPath $directory -Force |
      Where-Object { $_.Name -ne 'data' -and $_.Name -ne $restoreName })
  $exe = @($items | Where-Object { $_.Name -eq 'Par6.exe' })
  $rest = @($items | Where-Object { $_.Name -ne 'Par6.exe' })
  if ($ExeFirst) { $exe + $rest } else { $rest + $exe }
}

function Move-AppItems([string]$from, [string]$to, [switch]$ExeFirst) {
  New-Item -ItemType Directory -Force $to | Out-Null
  foreach ($item in (Get-AppItems $from -ExeFirst:$ExeFirst)) {
    Move-Item -LiteralPath $item.FullName -Destination (Join-Path $to $item.Name)
  }
}

# Waits for the app and its server to exit. Nothing is ever killed.
function Wait-AppExit {
  $inside = $Target + [IO.Path]::DirectorySeparatorChar
  $deadline = (Get-Date).AddSeconds($WaitSeconds)
  while ($true) {
    $running = @(Get-Process | Where-Object {
        $_.Id -ne $PID -and $_.Path -and
        $_.Path.StartsWith($inside, [StringComparison]::OrdinalIgnoreCase)
      })
    if ($running.Count -eq 0) { return }
    if ((Get-Date) -gt $deadline) { throw 'Par6 is still running. Close it and try again.' }
    Start-Sleep -Milliseconds 500
  }
}

function Restore-Previous {
  if (-not (Test-Path -LiteralPath $journal)) { throw 'There is no previous build to restore.' }
  # "out": only old files left the folder. Otherwise the folder holds newer files to set aside.
  if ((Get-Content -LiteralPath $journal -Raw).Trim() -ne 'out') {
    $failed = Join-Path $updates 'replaced'
    if (Test-Path -LiteralPath $failed) { Remove-Item -LiteralPath $failed -Recurse -Force }
    Move-AppItems $Target $failed -ExeFirst
    Set-Content -LiteralPath $journal 'out'
  }
  Move-AppItems $previous $Target
  Remove-Item -LiteralPath $journal
}

function Backup-Database {
  $userdata = Join-Path (Join-Path $Target 'data') 'userdata'
  if (-not (Test-Path -LiteralPath $userdata)) { return }
  $backup = Join-Path $updates 'backup'
  $partial = "$backup.partial"
  if (Test-Path -LiteralPath $partial) { Remove-Item -LiteralPath $partial -Recurse -Force }
  New-Item -ItemType Directory -Force $partial | Out-Null
  Get-ChildItem -LiteralPath $userdata -File |
    Where-Object { $_.Name -like '*.sqlite*' -or $_.Name -eq 'settings.json' } |
    ForEach-Object { Copy-Item -LiteralPath $_.FullName -Destination $partial }
  if (Test-Path -LiteralPath $backup) { Remove-Item -LiteralPath $backup -Recurse -Force }
  Move-Item -LiteralPath $partial -Destination $backup
}

$succeeded = $false
try {
  Wait-AppExit
  if ($Rollback) {
    Restore-Previous
    Write-Log 'Restored the previous build.'
  } else {
    $Source = [IO.Path]::GetFullPath($Source).TrimEnd('\', '/')
    foreach ($required in 'Par6.exe', 'par6-portable', 'par6-build.json') {
      if (-not (Test-Path -LiteralPath (Join-Path $Source $required))) {
        throw "$Source is not a complete Par6 build ($required is missing)."
      }
    }
    if ($Source -eq $Target) { throw 'Run this from the new build, not the one being updated.' }
    if (Test-Path -LiteralPath (Join-Path $Source 'data')) { throw 'The new build must not contain data.' }
    # A run that stopped partway is undone first.
    if ((Test-Path -LiteralPath $journal) -and (Get-Content -LiteralPath $journal -Raw).Trim() -ne 'done') {
      Restore-Previous
    }
    # Copy next to the app first: the swap is then only renames on one drive.
    if ($Source -ne [IO.Path]::GetFullPath($staged)) {
      if (Test-Path -LiteralPath $staged) { Remove-Item -LiteralPath $staged -Recurse -Force }
      New-Item -ItemType Directory -Force $staged | Out-Null
      Get-ChildItem -LiteralPath $Source -Force | Copy-Item -Destination $staged -Recurse
    }
    $self = Join-Path $updates 'apply.ps1'
    if ($PSCommandPath -ne $self) { Copy-Item -LiteralPath $PSCommandPath -Destination $self -Force }
    Set-Content -LiteralPath (Join-Path $Target $restoreName) -Encoding Ascii -Value @(
      '@echo off',
      'powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0data\updates\apply.ps1" -Target "%~dp0." -Rollback -Relaunch',
      'if errorlevel 1 pause'
    )
    Backup-Database
    Remove-Item -LiteralPath $journal -ErrorAction SilentlyContinue
    if (Test-Path -LiteralPath $previous) { Remove-Item -LiteralPath $previous -Recurse -Force }
    Set-Content -LiteralPath $journal 'out'
    try {
      Move-AppItems $Target $previous -ExeFirst
      Set-Content -LiteralPath $journal 'in'
      Move-AppItems $staged $Target
      Set-Content -LiteralPath $journal 'done'
    } catch {
      Write-Log "Update failed, restoring the previous build: $_"
      Restore-Previous
      throw
    }
    Write-Log 'Par6 updated. Your data was not touched.'
  }
  $succeeded = $true
} catch {
  Write-Log "$_"
}
# After a failure this starts the old build again, which reports that the update did not apply.
$exe = Join-Path $Target 'Par6.exe'
if ($Relaunch -and (Test-Path -LiteralPath $exe)) { Start-Process -FilePath $exe -WorkingDirectory $Target }
if (-not $succeeded) { exit 1 }
