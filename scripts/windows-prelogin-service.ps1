<#
.SYNOPSIS
  Install, uninstall, inspect, or apply SCM recovery for the optional Windows pre-login headless LocalMCP task (Issue #95).
.NOTES
  Never touches .local-mcp-stable, .local-mcp-cli-latest, LocalMCP-Stable-Watchdog, or LocalMCP-CLI-Latest-Watchdog.
#>
[CmdletBinding()]
param(
  [ValidateSet("install", "uninstall", "status", "scm-recovery")]
  [string]$Action = "status",
  [string]$Profile = "",
  [ValidateSet("en", "zh", "ja")]
  [string]$Lang = "zh",
  [string]$ServiceName = "",
  [switch]$DryRun
)

$ErrorActionPreference = "Stop"

$cleanProfile = $Profile.Trim().ToLowerInvariant() -replace "[^a-z0-9._-]+", "-"
$cleanProfile = $cleanProfile -replace "^[._-]+|[._-]+$", ""
if ($cleanProfile.Length -gt 40) { $cleanProfile = $cleanProfile.Substring(0, 40) }
if ($cleanProfile -eq "default") { $cleanProfile = "" }
$reservedNames = @(
  "stable",
  "cli-latest",
  "4060-stable",
  "localmcp-stable-watchdog",
  "localmcp-cli-latest-watchdog",
  "localmcp-4060-stable",
  "localmcp-cli-stable",
  "localmcp-cli-cli-latest",
  "localmcp-cli-4060-stable"
)
if ($cleanProfile -and ($reservedNames -contains $cleanProfile)) {
  throw "Refusing to target reserved profile '$cleanProfile'."
}

$taskName = if ($cleanProfile) { "LocalMCP-CLI-$cleanProfile" } else { "LocalMCP-CLI" }
$repoRoot = Split-Path -Parent $PSScriptRoot
$cliEntry = Join-Path $repoRoot "bin\cli.js"

if ($Action -eq "status") {
  $argsList = @("/Query", "/TN", $taskName, "/V", "/FO", "LIST")
  if ($DryRun) {
    Write-Output "DRYRUN: schtasks $($argsList -join ' ')"
    exit 0
  }
  & schtasks @argsList
  exit $LASTEXITCODE
}

if ($Action -eq "scm-recovery") {
  $targetSvc = if ($ServiceName.Trim()) { $ServiceName.Trim() } else { $taskName }
  if ($reservedNames -contains $targetSvc.ToLowerInvariant()) {
    throw "Refusing to configure reserved service '$targetSvc'."
  }
  $cmd1 = @("failure", $targetSvc, "reset=", "86400", "actions=", "restart/5000/restart/5000/restart/10000")
  $cmd2 = @("failureflag", $targetSvc, "1")
  if ($DryRun) {
    Write-Output "DRYRUN: sc.exe $($cmd1 -join ' ')"
    Write-Output "DRYRUN: sc.exe $($cmd2 -join ' ')"
    Write-Output "NOTE: SCM recovery applies to an SCM-registered wrapper service; 'install' registers a Task Scheduler pre-login BootTrigger task."
    exit 0
  }
  $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
  $principal = New-Object Security.Principal.WindowsPrincipal($identity)
  if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    throw "Administrator privileges are required to configure SCM recovery for '$targetSvc'."
  }
  & sc.exe @cmd1
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
  & sc.exe @cmd2
  exit $LASTEXITCODE
}

$cliArgs = @($cliEntry, "service", $Action, "--lang", $Lang)
if ($cleanProfile) {
  $cliArgs += @("--profile", $cleanProfile)
}

if ($DryRun) {
  Write-Output "DRYRUN: node $($cliArgs -join ' ')"
  Write-Output "TASK_NAME: $taskName"
  exit 0
}

$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$principal = New-Object Security.Principal.WindowsPrincipal($identity)
$isAdmin = $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $isAdmin) {
  throw "Administrator privileges are required for '$Action' of task '$taskName'. Please re-run in an elevated PowerShell."
}

& node @cliArgs
exit $LASTEXITCODE
