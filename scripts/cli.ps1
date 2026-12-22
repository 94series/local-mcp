# LocalMCP CLI One-Command Bootstrap (Windows PowerShell 5.1 / 7+)
# Usage: irm https://localmcp.net/cli.ps1 | iex
# CN fallback: irm https://dl-cn.localmcp.quietphoenix.top/scripts/cli.ps1 | iex
# GitHub fallback: irm https://raw.githubusercontent.com/ssesweb/local-mcp/main/scripts/cli.ps1 | iex

$ErrorActionPreference = 'Stop'
try {
  [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
} catch {}

function _zh([string]$s) { return [System.Text.RegularExpressions.Regex]::Unescape($s) }

$script:CliDefaultNodeVersion = '24.24.0'
$script:CliDefaultMinMajor = 24
$script:CliDefaultPackage = 'localmcp-cli'
$script:CliDefaultNpmFallbackRegistry = 'https://registry.npmmirror.com'

$script:CliPinnedNodeSha256 = @{
  'node-v24.24.0-win-x64.zip'   = '97cde0e6f2bfc44422cdb37ea507ca06f257b8bd70852ee532d44684e46561fc'
  'node-v24.24.0-win-arm64.zip' = 'e182bd1026a6811c5ef22d8380dcc0bbb78006f752ee911f830f9b418e0da22f'
}

function Write-CliStep {
  param([string]$Message)
  Write-Host "[LocalMCP] $Message"
}

function Write-CliWarn {
  param([string]$Message)
  Write-Warning "[LocalMCP] $Message"
}

function Write-CliFallbackHelp {
  param([string]$NodeVersion = $script:CliDefaultNodeVersion)
  Write-Host ""
  Write-Host "[LocalMCP] $(_zh '\u624b\u52a8\u515c\u5e95\u65b9\u6848'):" -ForegroundColor Yellow
  Write-Host "  1. $(_zh '\u624b\u52a8\u5b89\u88c5') Node.js >= 24 ($(_zh '\u514d\u88c5\u6216\u5b98\u65b9\u5b89\u88c5\u5305')):"
  Write-Host "     - $(_zh '\u5b98\u65b9\u4e0b\u8f7d'): https://nodejs.org/zh-cn/download"
  Write-Host "     - $(_zh '\u56fd\u5185\u955c\u50cf'): https://npmmirror.com/mirrors/node/v$NodeVersion/"
  Write-Host "  2. $(_zh '\u76f4\u63a5\u5b89\u88c5') LocalMCP $(_zh '\u684c\u9762\u7aef') ($(_zh '\u5185\u7f6e') Node, $(_zh '\u65e0\u9700\u5355\u72ec\u5b89\u88c5') Node):"
  Write-Host "     - $(_zh '\u5b98\u7f51\u4e0b\u8f7d'): https://localmcp.net/zh/"
  Write-Host "     - GitHub Releases: https://github.com/ssesweb/local-mcp/releases/latest"
  Write-Host "     - $(_zh '\u684c\u9762\u7aef\u4e00\u952e\u811a\u672c') ($(_zh '\u56fd\u5185\u52a0\u901f')): irm https://dl-cn.localmcp.quietphoenix.top/scripts/install.ps1 | iex"
  Write-Host "  3. CLI $(_zh '\u542f\u52a8\u811a\u672c\u5907\u7528\u5730\u5740'):"
  Write-Host "     - $(_zh '\u56fd\u5185\u52a0\u901f'): irm https://dl-cn.localmcp.quietphoenix.top/scripts/cli.ps1 | iex"
  Write-Host "     - GitHub Raw: irm https://raw.githubusercontent.com/ssesweb/local-mcp/main/scripts/cli.ps1 | iex"
  Write-Host ""
}

function Get-CliNodeArch {
  param([string]$Override = $env:LOCALMCP_TARGET_ARCH)
  $raw = if ($Override) { $Override } elseif ($env:PROCESSOR_ARCHITEW6432) { $env:PROCESSOR_ARCHITEW6432 } else { $env:PROCESSOR_ARCHITECTURE }
  $norm = ([string]$raw).Trim().ToUpperInvariant()
  switch ($norm) {
    'AMD64' { return 'x64' }
    'X64'   { return 'x64' }
    'X86_64' { return 'x64' }
    'ARM64' { return 'arm64' }
    'AARCH64' { return 'arm64' }
    default {
      throw "$(_zh '\u4e0d\u652f\u6301\u7684') Windows CPU $(_zh '\u67b6\u6784'): $raw ($(_zh '\u76ee\u524d\u4ec5\u652f\u6301') x64 $(_zh '\u548c') arm64)"
    }
  }
}

function Get-CliNodeMajorVersion {
  param([string]$VersionText)
  if ([string]::IsNullOrWhiteSpace($VersionText)) { return 0 }
  $clean = $VersionText.Trim() -replace '^v', ''
  if ($clean -match '^(\d+)(?:\.\d+)*') {
    return [int]$Matches[1]
  }
  return 0
}

function Resolve-CliSiblingNpx {
  param([string]$NodeExe)
  if (-not $NodeExe) { return '' }
  $dir = Split-Path -Parent $NodeExe
  if ($dir) {
    foreach ($name in @('npx.cmd', 'npx.exe', 'npx.ps1', 'npx')) {
      $cand = Join-Path $dir $name
      if (Test-Path -LiteralPath $cand -PathType Leaf) { return $cand }
    }
  }
  $cmd = Get-Command 'npx.cmd' -ErrorAction SilentlyContinue
  if (-not $cmd) { $cmd = Get-Command 'npx' -ErrorAction SilentlyContinue }
  if ($cmd -and $cmd.Source) { return [string]$cmd.Source }
  return ''
}

function Test-CliNodeCandidate {
  param(
    [Parameter(Mandatory = $true)][string]$NodeExe,
    [int]$MinMajor = 24
  )
  $result = [pscustomobject]@{
    Found   = $false
    Ok      = $false
    Path    = $NodeExe
    NpxPath = ''
    Version = ''
    Major   = 0
  }
  if (-not $NodeExe -or -not (Test-Path -LiteralPath $NodeExe -PathType Leaf)) {
    return $result
  }
  try {
    $global:LASTEXITCODE = 0
    $rawVerLines = @(& $NodeExe -v 2>$null)
    $verExitCode = if ($null -ne $LASTEXITCODE) { [int]$LASTEXITCODE } else { 0 }
    $rawVer = if ($rawVerLines.Count -gt 0) { [string]$rawVerLines[0] } else { '' }
    if ($verExitCode -ne 0 -or [string]::IsNullOrWhiteSpace($rawVer)) {
      return $result
    }
    $cleanVer = $rawVer.Trim() -replace '^v', ''
    $major = Get-CliNodeMajorVersion $cleanVer
    if ($major -le 0) { return $result }
    $npxPath = Resolve-CliSiblingNpx -NodeExe $NodeExe
    $result.Found = $true
    $result.Version = $cleanVer
    $result.Major = $major
    $result.NpxPath = $npxPath
    $result.Ok = ($major -ge $MinMajor) -and (-not [string]::IsNullOrWhiteSpace($npxPath))
    return $result
  } catch {
    return $result
  }
}

function Find-CliExistingNode {
  param(
    [Parameter(Mandatory = $true)][string]$NodeBaseDir,
    [int]$MinMajor = 24
  )
  $seen = @{}
  $candidates = @()

  $pathCmd = Get-Command 'node.exe' -ErrorAction SilentlyContinue
  if (-not $pathCmd) { $pathCmd = Get-Command 'node' -ErrorAction SilentlyContinue }
  if ($pathCmd -and $pathCmd.Source) {
    $candidates += [string]$pathCmd.Source
  }
  $portableExe = Join-Path $NodeBaseDir 'current\node.exe'
  if (Test-Path -LiteralPath $portableExe -PathType Leaf) {
    $candidates += $portableExe
  }

  $bestOld = $null
  foreach ($cand in $candidates) {
    $key = $cand.ToLowerInvariant()
    if ($seen.ContainsKey($key)) { continue }
    $seen[$key] = $true
    $info = Test-CliNodeCandidate -NodeExe $cand -MinMajor $MinMajor
    if ($info.Ok) { return $info }
    if ($info.Found -and (-not $bestOld -or $info.Major -gt $bestOld.Major)) {
      $bestOld = $info
    }
  }
  if ($bestOld) { return $bestOld }
  return [pscustomobject]@{
    Found   = $false
    Ok      = $false
    Path    = ''
    NpxPath = ''
    Version = ''
    Major   = 0
  }
}

function Get-CliFileSha256Hex {
  param([Parameter(Mandatory = $true)][string]$FilePath)
  $sha = [System.Security.Cryptography.SHA256]::Create()
  $fs = [System.IO.File]::OpenRead($FilePath)
  try {
    $hashBytes = $sha.ComputeHash($fs)
    return ([BitConverter]::ToString($hashBytes).Replace('-', '').ToLowerInvariant())
  } finally {
    $fs.Dispose()
    $sha.Dispose()
  }
}

function Get-CliExpectedSha256FromText {
  param(
    [AllowEmptyString()][string]$SumsText,
    [Parameter(Mandatory = $true)][string]$ArtifactName
  )
  if ([string]::IsNullOrEmpty($SumsText)) { return '' }
  $cleanText = $SumsText.TrimStart([char]0xFEFF)
  foreach ($line in ($cleanText -split "`r?`n")) {
    $trimmed = $line.Trim()
    if ($trimmed -match '^([0-9a-fA-F]{64})\s+\*?(.+)$') {
      if ($Matches[2].Trim() -ieq $ArtifactName) {
        return $Matches[1].ToLowerInvariant()
      }
    }
  }
  return ''
}

function Get-CliNodeMirrorBases {
  param(
    [Parameter(Mandatory = $true)][string]$NodeVersion,
    [string]$Override = $env:LOCALMCP_NODE_MIRROR
  )
  if (-not [string]::IsNullOrWhiteSpace($Override)) {
    $parts = @($Override -split '[,\s]+' | Where-Object { $_ } | ForEach-Object { $_.Trim().TrimEnd('/') })
    if ($parts.Count -gt 0) { return $parts }
  }
  return @(
    "https://npmmirror.com/mirrors/node/v$NodeVersion",
    "https://nodejs.org/dist/v$NodeVersion"
  )
}

function Select-CliFastestMirror {
  param(
    [Parameter(Mandatory = $true)][string[]]$Bases,
    [int]$TimeoutMs = 2500
  )
  $clean = @($Bases | Where-Object { $_ } | Select-Object -Unique)
  if ($clean.Count -le 1) { return $clean }
  $entries = @()
  foreach ($b in $clean) {
    try {
      $req = [System.Net.HttpWebRequest]::Create("$b/SHASUMS256.txt")
      $req.Method = 'HEAD'
      $req.UserAgent = 'LocalMCP-CLI-Bootstrap/1.0'
      $req.AllowAutoRedirect = $true
      $req.Timeout = $TimeoutMs
      $task = $req.GetResponseAsync()
      $entries += [pscustomobject]@{ Base = $b; Req = $req; Task = $task }
    } catch {}
  }
  if ($entries.Count -eq 0) { return $clean }
  $winner = $null
  $sw = [System.Diagnostics.Stopwatch]::StartNew()
  while ($sw.ElapsedMilliseconds -lt $TimeoutMs) {
    $allDone = $true
    foreach ($e in $entries) {
      if (-not $e.Task.IsCompleted) {
        $allDone = $false
        continue
      }
      if ($e.Task.Status -eq [System.Threading.Tasks.TaskStatus]::RanToCompletion) {
        try {
          $resp = $e.Task.Result
          $code = [int]$resp.StatusCode
          $resp.Dispose()
          if ($code -ge 200 -and $code -lt 400) {
            $winner = $e.Base
            break
          }
        } catch {}
      }
    }
    if ($winner -or $allDone) { break }
    Start-Sleep -Milliseconds 35
  }
  foreach ($e in $entries) {
    if (-not $e.Task.IsCompleted) {
      try { $e.Req.Abort() } catch {}
    } else {
      try {
        if ($e.Task.Status -eq [System.Threading.Tasks.TaskStatus]::RanToCompletion) {
          $e.Task.Result.Dispose()
        }
      } catch {}
    }
  }
  if ($winner) {
    return @($winner) + @($clean | Where-Object { $_ -ne $winner })
  }
  return $clean
}

function Invoke-CliDownloadFile {
  param(
    [Parameter(Mandatory = $true)][string]$Url,
    [Parameter(Mandatory = $true)][string]$Destination,
    [switch]$ForceClean
  )
  if ($ForceClean -and (Test-Path -LiteralPath $Destination)) {
    Remove-Item -LiteralPath $Destination -Force -ErrorAction SilentlyContinue
  }
  $curlExe = Get-Command 'curl.exe' -ErrorAction SilentlyContinue
  if ($curlExe) {
    if ($ForceClean) {
      & $curlExe.Source -fSL --retry 3 --retry-delay 2 --connect-timeout 15 --output $Destination $Url
    } else {
      & $curlExe.Source -fSL -C - --retry 3 --retry-delay 2 --connect-timeout 15 --output $Destination $Url
    }
    if ($LASTEXITCODE -eq 0 -and (Test-Path -LiteralPath $Destination)) { return }
    if ($LASTEXITCODE -eq 33 -or $LASTEXITCODE -eq 22) {
      Remove-Item -LiteralPath $Destination -Force -ErrorAction SilentlyContinue
      & $curlExe.Source -fSL --retry 2 --retry-delay 2 --connect-timeout 15 --output $Destination $Url
      if ($LASTEXITCODE -eq 0 -and (Test-Path -LiteralPath $Destination)) { return }
    }
    Write-CliWarn "curl.exe $(_zh '\u4e0b\u8f7d\u8fd4\u56de\u9000\u51fa\u7801') $LASTEXITCODE, $(_zh '\u6539\u7528') .NET $(_zh '\u4e0b\u8f7d')..."
  }
  $req = [System.Net.HttpWebRequest]::Create($Url)
  $req.UserAgent = 'LocalMCP-CLI-Bootstrap/1.0'
  $req.AllowAutoRedirect = $true
  $req.Timeout = 30000
  $req.ReadWriteTimeout = 30000
  $resp = $req.GetResponse()
  try {
    $inStream = $resp.GetResponseStream()
    $outStream = [System.IO.File]::Open($Destination, [System.IO.FileMode]::Create, [System.IO.FileAccess]::Write, [System.IO.FileShare]::None)
    try {
      $buffer = New-Object byte[] 65536
      while (($read = $inStream.Read($buffer, 0, $buffer.Length)) -gt 0) {
        $outStream.Write($buffer, 0, $read)
      }
    } finally {
      $outStream.Dispose()
      $inStream.Dispose()
    }
  } finally {
    $resp.Dispose()
  }
}

function Get-CliExpectedNodeSha256 {
  param(
    [Parameter(Mandatory = $true)][string]$ArtifactName,
    [Parameter(Mandatory = $true)][string[]]$MirrorBases,
    [Parameter(Mandatory = $true)][string]$TempDir
  )
  if ($script:CliPinnedNodeSha256.ContainsKey($ArtifactName)) {
    return $script:CliPinnedNodeSha256[$ArtifactName]
  }
  foreach ($base in $MirrorBases) {
    $sumsPath = Join-Path $TempDir ("SHASUMS256-$([Guid]::NewGuid().ToString('N')).txt")
    try {
      Invoke-CliDownloadFile -Url "$base/SHASUMS256.txt" -Destination $sumsPath -ForceClean
      $raw = Get-Content -LiteralPath $sumsPath -Raw -Encoding UTF8
      $hash = Get-CliExpectedSha256FromText -SumsText $raw -ArtifactName $ArtifactName
      if ($hash) { return $hash }
    } catch {
      Write-CliWarn "$(_zh '\u4ece') $base $(_zh '\u83b7\u53d6') SHASUMS256.txt $(_zh '\u5931\u8d25'): $($_.Exception.Message)"
    } finally {
      Remove-Item -LiteralPath $sumsPath -Force -ErrorAction SilentlyContinue
    }
  }
  return ''
}

function Install-CliPortableNode {
  param(
    [Parameter(Mandatory = $true)][string]$NodeBaseDir,
    [string]$NodeVersion = $script:CliDefaultNodeVersion,
    [int]$MinMajor = $script:CliDefaultMinMajor,
    [string]$Arch = ''
  )
  if (-not $Arch) { $Arch = Get-CliNodeArch }
  $artifactName = "node-v$NodeVersion-win-$Arch.zip"
  $currentDir = Join-Path $NodeBaseDir 'current'
  $tempDir = Join-Path $NodeBaseDir ('.tmp-' + [Guid]::NewGuid().ToString('N'))
  $stageDir = Join-Path $NodeBaseDir ('.stage-' + [Guid]::NewGuid().ToString('N'))
  $bakDir = Join-Path $NodeBaseDir ('.bak-' + [Guid]::NewGuid().ToString('N'))

  New-Item -ItemType Directory -Force -Path $NodeBaseDir | Out-Null
  New-Item -ItemType Directory -Force -Path $tempDir | Out-Null

  try {
    $rawMirrors = Get-CliNodeMirrorBases -NodeVersion $NodeVersion
    if ([string]::IsNullOrWhiteSpace($env:LOCALMCP_NODE_MIRROR)) {
      Write-CliStep "[2/4] $(_zh '\u6b63\u5728\u63a2\u6d4b\u6700\u5feb\u7684\u5b98\u65b9') Node.js v$NodeVersion ($Arch) $(_zh '\u4e0b\u8f7d\u6e90')..."
      $mirrors = Select-CliFastestMirror -Bases $rawMirrors
    } else {
      $mirrors = $rawMirrors
    }

    $expectedHash = Get-CliExpectedNodeSha256 -ArtifactName $artifactName -MirrorBases $mirrors -TempDir $tempDir
    if (-not $expectedHash) {
      throw "$(_zh '\u65e0\u6cd5\u83b7\u53d6') $artifactName $(_zh '\u7684\u5b98\u65b9') SHA-256 $(_zh '\u6821\u9a8c\u503c'), $(_zh '\u4e3a\u786e\u4fdd\u5b89\u5168\u5df2\u4e2d\u6b62\u5b89\u88c5')"
    }

    $zipPath = Join-Path $tempDir $artifactName
    $downloaded = $false
    $lastErr = ''
    foreach ($base in $mirrors) {
      $url = "$base/$artifactName"
      Write-CliStep "[2/4] $(_zh '\u6b63\u5728\u4e0b\u8f7d\u4fbf\u643a\u7248') Node.js: $url"
      try {
        Invoke-CliDownloadFile -Url $url -Destination $zipPath -ForceClean
        $actualHash = Get-CliFileSha256Hex -FilePath $zipPath
        if ($actualHash -ne $expectedHash) {
          $lastErr = "SHA-256 $(_zh '\u6821\u9a8c\u5931\u8d25') ($(_zh '\u671f\u671b') $expectedHash, $(_zh '\u5b9e\u9645') $actualHash)"
          Write-CliWarn "$(_zh '\u4e0b\u8f7d\u6e90') $base $(_zh '\u6821\u9a8c\u4e0d\u901a\u8fc7'): $lastErr, $(_zh '\u6e05\u7406\u5e76\u5c1d\u8bd5\u5907\u7528\u6e90')..."
          Remove-Item -LiteralPath $zipPath -Force -ErrorAction SilentlyContinue
          continue
        }
        Write-CliStep "[3/4] SHA-256 $(_zh '\u6821\u9a8c\u901a\u8fc7') ($($actualHash.Substring(0, 12))...)"
        $downloaded = $true
        break
      } catch {
        $lastErr = $_.Exception.Message
        Write-CliWarn "$(_zh '\u4ece') $base $(_zh '\u4e0b\u8f7d\u5931\u8d25'): $lastErr"
        Remove-Item -LiteralPath $zipPath -Force -ErrorAction SilentlyContinue
      }
    }
    if (-not $downloaded) {
      throw "$(_zh '\u6240\u6709\u4e0b\u8f7d\u6e90\u5747\u5931\u8d25'), $(_zh '\u6700\u540e\u9519\u8bef'): $lastErr"
    }

    Write-CliStep "[3/4] $(_zh '\u6b63\u5728\u89e3\u538b\u5230\u7528\u6237\u76ee\u5f55') ($currentDir, $(_zh '\u4e0d\u9700\u8981\u7ba1\u7406\u5458\u6743\u9650'), $(_zh '\u4e0d\u4fee\u6539\u7cfb\u7edf') PATH)..."
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $zip = [System.IO.Compression.ZipFile]::OpenRead($zipPath)
    try {
      foreach ($entry in $zip.Entries) {
        $rn = [string]$entry.FullName
        if ($rn.Contains('..') -or $rn.StartsWith('/') -or $rn.StartsWith('\') -or ($rn -match '^[A-Za-z]:')) {
          throw "$(_zh '\u538b\u7f29\u5305\u4e2d\u68c0\u6d4b\u5230\u4e0d\u5b89\u5168\u8def\u5f84'): $rn"
        }
      }
    } finally {
      $zip.Dispose()
    }

    New-Item -ItemType Directory -Force -Path $stageDir | Out-Null
    $extractRoot = Join-Path $tempDir 'extract'
    New-Item -ItemType Directory -Force -Path $extractRoot | Out-Null
    $tarCmd = Get-Command 'tar.exe' -ErrorAction SilentlyContinue
    $extracted = $false
    if ($tarCmd) {
      & $tarCmd.Source -xf $zipPath -C $extractRoot 2>$null
      if ($LASTEXITCODE -eq 0) { $extracted = $true }
    }
    if (-not $extracted) {
      [System.IO.Compression.ZipFile]::ExtractToDirectory($zipPath, $extractRoot)
    }

    $nodeExeFound = Get-ChildItem -LiteralPath $extractRoot -Filter 'node.exe' -Recurse -File | Select-Object -First 1
    if (-not $nodeExeFound) {
      throw "$(_zh '\u89e3\u538b\u5b8c\u6210\u4f46\u672a\u627e\u5230') node.exe, $(_zh '\u538b\u7f29\u5305\u5185\u5bb9\u5f02\u5e38')"
    }
    $pkgRoot = $nodeExeFound.DirectoryName
    Remove-Item -LiteralPath $stageDir -Recurse -Force -ErrorAction SilentlyContinue
    [System.IO.Directory]::Move($pkgRoot, $stageDir)

    $stagedCheck = Test-CliNodeCandidate -NodeExe (Join-Path $stageDir 'node.exe') -MinMajor $MinMajor
    if (-not $stagedCheck.Ok) {
      throw "$(_zh '\u89e3\u538b\u540e\u7684') Node.js $(_zh '\u672a\u6ee1\u8db3\u8981\u6c42') ($(_zh '\u7248\u672c'): $($stagedCheck.Version), npx: $($stagedCheck.NpxPath))"
    }

    if (Test-Path -LiteralPath $currentDir) {
      if (Test-Path -LiteralPath $bakDir) {
        Remove-Item -LiteralPath $bakDir -Recurse -Force -ErrorAction SilentlyContinue
      }
      [System.IO.Directory]::Move($currentDir, $bakDir)
    }
    try {
      [System.IO.Directory]::Move($stageDir, $currentDir)
      if (Test-Path -LiteralPath $bakDir) {
        Remove-Item -LiteralPath $bakDir -Recurse -Force -ErrorAction SilentlyContinue
      }
    } catch {
      if ((Test-Path -LiteralPath $bakDir) -and -not (Test-Path -LiteralPath $currentDir)) {
        [System.IO.Directory]::Move($bakDir, $currentDir)
      }
      throw
    }

    $finalInfo = Test-CliNodeCandidate -NodeExe (Join-Path $currentDir 'node.exe') -MinMajor $MinMajor
    if (-not $finalInfo.Ok) {
      throw "$(_zh '\u4fbf\u643a\u7248') Node.js $(_zh '\u843d\u76d8\u540e\u9a8c\u8bc1\u5931\u8d25')"
    }
    Write-CliStep "[3/4] $(_zh '\u4fbf\u643a\u7248') Node.js v$($finalInfo.Version) $(_zh '\u5b89\u88c5\u5b8c\u6210'): $($finalInfo.Path)"
    return $finalInfo
  } finally {
    Remove-Item -LiteralPath $tempDir -Recurse -Force -ErrorAction SilentlyContinue
    Remove-Item -LiteralPath $stageDir -Recurse -Force -ErrorAction SilentlyContinue
    Remove-Item -LiteralPath $bakDir -Recurse -Force -ErrorAction SilentlyContinue
  }
}

function Invoke-CliLaunch {
  param(
    [Parameter(Mandatory = $true)][pscustomobject]$NodeInfo,
    [string]$CliPackage = $script:CliDefaultPackage,
    [string[]]$ExtraArgs = @()
  )
  $nodeDir = Split-Path -Parent $NodeInfo.Path
  if ($nodeDir) {
    $env:PATH = "$nodeDir;$env:PATH"
  }
  $npxExe = if ($NodeInfo.NpxPath) { $NodeInfo.NpxPath } else { Resolve-CliSiblingNpx -NodeExe $NodeInfo.Path }
  if (-not $npxExe) {
    throw "$(_zh '\u672a\u627e\u5230') npx $(_zh '\u53ef\u6267\u884c\u6587\u4ef6'), $(_zh '\u65e0\u6cd5\u542f\u52a8') $CliPackage"
  }

  $explicitRegistry = if ($env:LOCALMCP_NPM_REGISTRY) { $env:LOCALMCP_NPM_REGISTRY.Trim() } else { '' }
  $cmdArgs = @('-y')
  if ($explicitRegistry) {
    $cmdArgs += "--registry=$explicitRegistry"
  }
  $cmdArgs += $CliPackage
  if ($ExtraArgs -and $ExtraArgs.Count -gt 0) {
    $cmdArgs += $ExtraArgs
  }

  Write-CliStep "[4/4] $(_zh '\u6b63\u5728\u542f\u52a8') $CliPackage (Node.js v$($NodeInfo.Version))..."
  & $npxExe @cmdArgs
  $exitCode = if ($null -ne $LASTEXITCODE) { [int]$LASTEXITCODE } else { 0 }
  if ($exitCode -eq 0) { return }

  if (-not $explicitRegistry) {
    Write-CliWarn "$(_zh '\u9996\u6b21\u901a\u8fc7\u9ed8\u8ba4') npm $(_zh '\u6e90\u542f\u52a8\u5931\u8d25') ($(_zh '\u9000\u51fa\u7801') $exitCode), $(_zh '\u6b63\u5728\u5207\u6362\u56fd\u5185\u955c\u50cf\u91cd\u8bd5') ($script:CliDefaultNpmFallbackRegistry)..."
    $retryArgs = @('-y', "--registry=$script:CliDefaultNpmFallbackRegistry", $CliPackage)
    if ($ExtraArgs -and $ExtraArgs.Count -gt 0) {
      $retryArgs += $ExtraArgs
    }
    & $npxExe @retryArgs
    $retryCode = if ($null -ne $LASTEXITCODE) { [int]$LASTEXITCODE } else { 0 }
    if ($retryCode -eq 0) { return }
    throw "$(_zh '\u542f\u52a8') $CliPackage $(_zh '\u5931\u8d25') ($(_zh '\u9ed8\u8ba4\u6e90\u9000\u51fa\u7801') $exitCode, $(_zh '\u56fd\u5185\u955c\u50cf\u9000\u51fa\u7801') $retryCode)"
  }
  throw "$(_zh '\u542f\u52a8') $CliPackage $(_zh '\u5931\u8d25') ($(_zh '\u9000\u51fa\u7801') $exitCode)"
}

function Invoke-CliBootstrap {
  param([string[]]$ExtraArgs = @())

  $nodeVersion = if ($env:LOCALMCP_NODE_VERSION) { $env:LOCALMCP_NODE_VERSION.Trim().TrimStart('v', 'V') } else { $script:CliDefaultNodeVersion }
  $minMajor = $script:CliDefaultMinMajor
  if ($env:LOCALMCP_NODE_MIN_MAJOR -match '^\d+$') { $minMajor = [int]$env:LOCALMCP_NODE_MIN_MAJOR }
  $cliPackage = if ($env:LOCALMCP_CLI_PACKAGE) { $env:LOCALMCP_CLI_PACKAGE.Trim() } else { $script:CliDefaultPackage }
  $userHome = if ($HOME) { $HOME } else { $env:USERPROFILE }
  $nodeBaseDir = if ($env:LOCALMCP_NODE_DIR) { $env:LOCALMCP_NODE_DIR.Trim() } else { Join-Path $userHome '.local-mcp\node' }

  if ((-not $ExtraArgs -or $ExtraArgs.Count -eq 0) -and $env:LOCALMCP_CLI_ARGS) {
    $ExtraArgs = @($env:LOCALMCP_CLI_ARGS -split '\s+' | Where-Object { $_ })
  }

  try {
    Write-CliStep "[1/4] $(_zh '\u6b63\u5728\u68c0\u6d4b\u672c\u673a') Node.js $(_zh '\u73af\u5883') ($(_zh '\u8981\u6c42') >= v$minMajor)..."
    $existing = Find-CliExistingNode -NodeBaseDir $nodeBaseDir -MinMajor $minMajor
    $action = 'existing'
    $activeNode = $existing

    if ($existing.Ok) {
      Write-CliStep "[1/4] $(_zh '\u68c0\u6d4b\u5230\u53ef\u7528') Node.js v$($existing.Version) ($($existing.Path)), $(_zh '\u76f4\u63a5\u542f\u52a8')..."
    } else {
      if ($existing.Found) {
        if ($existing.Major -ge $minMajor) {
          Write-CliStep "[1/4] $(_zh '\u68c0\u6d4b\u5230') Node.js v$($existing.Version) ($($existing.Path)), $(_zh '\u4f46\u7f3a\u5c11') npx, $(_zh '\u51c6\u5907\u81ea\u52a8\u4e0b\u8f7d\u4fbf\u643a\u7248') Node.js v$nodeVersion $(_zh '\u5230\u7528\u6237\u76ee\u5f55')..."
        } else {
          Write-CliStep "[1/4] $(_zh '\u68c0\u6d4b\u5230') Node.js v$($existing.Version) ($($existing.Path)), $(_zh '\u7248\u672c\u4f4e\u4e8e') v$minMajor, $(_zh '\u51c6\u5907\u81ea\u52a8\u4e0b\u8f7d\u4fbf\u643a\u7248') Node.js v$nodeVersion $(_zh '\u5230\u7528\u6237\u76ee\u5f55')..."
        }
        $action = 'upgraded'
      } else {
        Write-CliStep "[1/4] $(_zh '\u672a\u68c0\u6d4b\u5230') Node.js, $(_zh '\u51c6\u5907\u81ea\u52a8\u4e0b\u8f7d\u4fbf\u643a\u7248') Node.js v$nodeVersion $(_zh '\u5230\u7528\u6237\u76ee\u5f55')..."
        $action = 'installed'
      }
      $activeNode = Install-CliPortableNode -NodeBaseDir $nodeBaseDir -NodeVersion $nodeVersion -MinMajor $minMajor
      $nodeDir = Split-Path -Parent $activeNode.Path
      if ($nodeDir) {
        $env:PATH = "$nodeDir;$env:PATH"
      }
    }

    if ($env:LOCALMCP_SKIP_START -eq '1') {
      Write-CliStep "NODE_READY=$($activeNode.Path) VERSION=$($activeNode.Version) ACTION=$action NPX=$($activeNode.NpxPath)"
      return
    }

    Invoke-CliLaunch -NodeInfo $activeNode -CliPackage $cliPackage -ExtraArgs $ExtraArgs
  } catch {
    Write-Host ""
    Write-Host "[LocalMCP] $(_zh '\u6267\u884c\u5931\u8d25'): $($_.Exception.Message)" -ForegroundColor Red
    Write-CliFallbackHelp -NodeVersion $nodeVersion
    throw
  }
}

if ($env:LOCALMCP_CLI_NO_AUTO_RUN -ne '1') {
  Invoke-CliBootstrap -ExtraArgs $args
}
