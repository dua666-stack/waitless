<#
.SYNOPSIS
  Install or remove the waitless plugin for DSH Desktop.
.DESCRIPTION
  Finds the DSH Desktop CLI, installs the bundled waitless tarball into the
  desktop profile with the official CLI, and registers the bundle in the profile's
  dsh.profile.bundles list. Use -Uninstall to remove it again.
.PARAMETER DshRoot
  Optional DSH installation folder, for example D:\dsh. The folder must contain
  DeepSeekRuntime.exe and resources\runtime\cli\bin\dsh.cmd.
.PARAMETER Uninstall
  Remove the plugin from the desktop profile.
.PARAMETER DryRun
  Print the planned paths and command without changing anything.
.PARAMETER SkipWebViewCheck
  Skip the Microsoft Edge WebView2 Runtime check.
.PARAMETER Force
  Continue even when DSH is running (not recommended while testing).
.PARAMETER RemoveData
  With -Uninstall, also delete $DSH_HOME\waitless (Douyin profile, logs).
#>
[CmdletBinding()]
param(
  [string]$DshRoot = '',
  [switch]$Uninstall,
  [switch]$DryRun,
  [switch]$SkipWebViewCheck,
  [switch]$Force,
  [switch]$RemoveData
)

$ErrorActionPreference = 'Stop'
$pluginName = 'waitless'
$profileName = 'desktop'
$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$dshHome = if ($env:DSH_HOME) { $env:DSH_HOME } else { Join-Path $env:USERPROFILE '.dsh' }
$logDir = Join-Path $dshHome 'waitless\logs'
$logFile = Join-Path $logDir 'presetup.log'
try { New-Item -ItemType Directory -Force -Path $logDir | Out-Null } catch {}

function Write-Step([string]$message) {
  Write-Host $message
  try { Add-Content -LiteralPath $logFile -Value ((Get-Date).ToString('yyyy-MM-dd HH:mm:ss') + ' ' + $message) -Encoding UTF8 } catch {}
}

function Test-DshRoot([string]$path) {
  if ([string]::IsNullOrWhiteSpace($path)) { return $false }
  $p = $path.Trim().Trim('"')
  $exe = Join-Path $p 'DeepSeekRuntime.exe'
  $cli = Join-Path $p 'resources\runtime\cli\bin\dsh.cmd'
  return (Test-Path -LiteralPath $exe -PathType Leaf) -and (Test-Path -LiteralPath $cli -PathType Leaf)
}

function Get-DshRootCandidates {
  $raw = New-Object System.Collections.ArrayList
  $rawArgs = @($DshRoot, $env:DSH_WAITLESS_DSH_ROOT)
  foreach ($value in $rawArgs) { if ($value) { [void]$raw.Add($value) } }
  try {
    Get-Process DeepSeekRuntime -ErrorAction SilentlyContinue | ForEach-Object {
      if ($_.Path) { [void]$raw.Add($_.Path) }
    }
  } catch {}
  $regPaths = @(
    'HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*',
    'HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*',
    'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*'
  )
  foreach ($regPath in $regPaths) {
    try {
      $items = Get-ItemProperty -Path $regPath -ErrorAction SilentlyContinue | Where-Object { $_.DisplayName -match 'DeepSeek|DSH' }
      foreach ($item in $items) {
        foreach ($value in @($item.InstallLocation, $item.DisplayIcon, $item.UninstallString)) {
          if ($null -eq $value) { continue }
          $text = [string]$value
          if ($text.StartsWith('"')) {
            $match = [regex]::Match($text, '^"([^"]+)"')
            if ($match.Success) { [void]$raw.Add($match.Groups[1].Value) }
          } else {
            [void]$raw.Add(($text -split ',')[0])
          }
        }
      }
    } catch {}
  }
  $localPrograms = Join-Path $env:LOCALAPPDATA 'Programs'
  $names = @('DeepSeekRuntime', 'deepseek-runtime', 'DeepSeek Runtime', 'dsh', 'DSH')
  foreach ($root in @($env:LOCALAPPDATA, $env:ProgramFiles, [Environment]::GetEnvironmentVariable('ProgramFiles(x86)'))) {
    if (-not $root) { continue }
    foreach ($name in $names) { [void]$raw.Add((Join-Path $root $name)) }
    if ($root -eq $env:LOCALAPPDATA) {
      foreach ($name in $names) { [void]$raw.Add((Join-Path $localPrograms $name)) }
    }
  }
  try {
    if (Test-Path -LiteralPath $localPrograms) {
      Get-ChildItem -LiteralPath $localPrograms -Directory -ErrorAction SilentlyContinue | ForEach-Object { [void]$raw.Add($_.FullName) }
    }
  } catch {}
  $result = New-Object System.Collections.ArrayList
  foreach ($item in $raw) {
    if ([string]::IsNullOrWhiteSpace($item)) { continue }
    $value = ([string]$item).Trim().Trim('"')
    if ($value.EndsWith('.exe', [System.StringComparison]::OrdinalIgnoreCase)) { $value = Split-Path -Parent $value }
    if (Test-Path -LiteralPath $value -PathType Leaf) { $value = Split-Path -Parent $value }
    if (Test-Path -LiteralPath $value -PathType Container) {
      $resolved = (Resolve-Path -LiteralPath $value).Path
      if (-not $result.Contains($resolved)) { [void]$result.Add($resolved) }
    }
  }
  return $result
}

function Find-DshRoot {
  $tried = @()
  foreach ($candidate in @(Get-DshRootCandidates)) {
    $tried += $candidate
    if (Test-DshRoot $candidate) { return $candidate }
  }
  Write-Step ('Searched DSH roots: ' + (($tried | Select-Object -Unique) -join '; '))
  return $null
}

function Test-DshRunning {
  try { return [bool](Get-Process DeepSeekRuntime -ErrorAction SilentlyContinue | Select-Object -First 1) } catch { return $false }
}

function Test-WebView2Runtime {
  $keys = @(
    'HKLM:\SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}',
    'HKLM:\SOFTWARE\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}',
    'HKCU:\Software\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}'
  )
  foreach ($key in $keys) {
    try {
      $pv = (Get-ItemProperty -LiteralPath $key -ErrorAction SilentlyContinue).pv
      if ($pv) { return $true }
    } catch {}
  }
  foreach ($root in @($env:ProgramFiles, [Environment]::GetEnvironmentVariable('ProgramFiles(x86)'))) {
    if (-not $root) { continue }
    $base = Join-Path $root 'Microsoft\EdgeWebView\Application'
    if (Test-Path -LiteralPath $base) {
      try {
        $found = Get-ChildItem -LiteralPath $base -Directory -ErrorAction SilentlyContinue | Where-Object { Test-Path -LiteralPath (Join-Path $_.FullName 'msedgewebview2.exe') } | Select-Object -First 1
        if ($found) { return $true }
      } catch {}
    }
  }
  return $false
}

function Read-Profile([string]$path) {
  $raw = [System.IO.File]::ReadAllText($path, [System.Text.Encoding]::UTF8)
  return ($raw | ConvertFrom-Json)
}

function Write-Profile([string]$path, $json) {
  $text = $json | ConvertTo-Json -Depth 100
  [System.IO.File]::WriteAllText($path, $text, (New-Object System.Text.UTF8Encoding($false)))
}

function Add-ProfileBundle([string]$path) {
  $json = Read-Profile $path
  if ($null -eq $json.dsh -or $null -eq $json.dsh.profile -or $null -eq $json.dsh.profile.bundles) {
    throw 'Profile package.json has no dsh.profile.bundles array. Start DSH once to create a valid profile, then retry.'
  }
  $bundles = @($json.dsh.profile.bundles)
  if ($bundles -notcontains $pluginName) {
    $json.dsh.profile.bundles = @($bundles + $pluginName)
    Write-Profile $path $json
    Write-Step ('Registered bundle in ' + $path)
  } else {
    Write-Step 'Bundle is already registered in the desktop profile.'
  }
}

function Remove-ProfileBundle([string]$path) {
  $json = Read-Profile $path
  if ($null -eq $json.dsh -or $null -eq $json.dsh.profile -or $null -eq $json.dsh.profile.bundles) { return }
  $bundles = @($json.dsh.profile.bundles)
  if ($bundles -contains $pluginName) {
    $json.dsh.profile.bundles = @($bundles | Where-Object { $_ -ne $pluginName })
    Write-Profile $path $json
    Write-Step ('Removed bundle registration from ' + $path)
  }
}

function Invoke-DshCli([string]$cliPath, [string[]]$arguments, [string]$logLabel) {
  Write-Step ('Running: "' + $cliPath + '" ' + ($arguments -join ' '))
  $output = & $cliPath @arguments 2>&1
  $code = $LASTEXITCODE
  foreach ($line in @($output)) { Write-Step ([string]$line) }
  if ($code -ne 0) { throw ($logLabel + ' failed with exit code ' + $code) }
}

try {
  $profileDir = Join-Path $dshHome ('profiles\' + $profileName)
  $profilePath = Join-Path $profileDir 'package.json'
  $root = Find-DshRoot
  if (-not $root) {
    throw 'DSH Desktop was not found. Pass -DshRoot "<folder containing DeepSeekRuntime.exe>" and run again.'
  }
  $cliPath = Join-Path $root 'resources\runtime\cli\bin\dsh.cmd'
  Write-Step ('DSH root: ' + $root)
  Write-Step ('DSH home: ' + $dshHome)
  Write-Step ('Profile: ' + $profileDir)

  $running = Test-DshRunning
  if ($running) {
    if ($DryRun) { Write-Step 'WARNING: DSH is currently running.' }
    elseif (-not $Force) { throw 'DSH is running. Quit DSH completely (use the tray menu to exit), then run this again.' }
    else { Write-Step 'WARNING: DSH is running; continuing because -Force was supplied.' }
  }

  if (-not (Test-Path -LiteralPath $profilePath -PathType Leaf)) {
    throw 'The desktop profile has not been created yet. Start DSH once, quit it completely, then run this installer again.'
  }

  $tgz = $null
  if (-not $Uninstall) {
    $tgz = Get-ChildItem -LiteralPath $scriptDir -Filter 'waitless-*.tgz' -File | Sort-Object Name -Descending | Select-Object -First 1
    if (-not $tgz) { throw 'waitless-*.tgz was not found next to install.ps1.' }
    $stableDir = Join-Path $dshHome 'plugin-packages'
    $stableTgz = Join-Path $stableDir $tgz.Name
    if (-not $SkipWebViewCheck) {
      $hasWebView = Test-WebView2Runtime
      if (-not $hasWebView -and -not $DryRun) {
        throw 'Microsoft Edge WebView2 Runtime was not found. Install it from https://developer.microsoft.com/microsoft-edge/webview2/ and run this again.'
      }
      if (-not $hasWebView) { Write-Step 'WARNING: WebView2 Runtime was not found.' }
      else { Write-Step 'WebView2 Runtime detected.' }
    }
    Write-Step ('Package: ' + $tgz.FullName)
    Write-Step ('Stable package path: ' + $stableTgz)
    $cliArgs = @('plugin', '--profile', $profileName, 'add', $stableTgz)
    if ($DryRun) {
      Write-Step ('Planned CLI: "' + $cliPath + '" ' + ($cliArgs -join ' '))
      Write-Step 'Dry run complete. No files were changed.'
      exit 0
    }
    New-Item -ItemType Directory -Force -Path $stableDir | Out-Null
    Copy-Item -LiteralPath $tgz.FullName -Destination $stableTgz -Force
    $stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
    $backup = $profilePath + '.bak-waitless-' + $stamp
    Copy-Item -LiteralPath $profilePath -Destination $backup -Force
    Write-Step ('Profile backup: ' + $backup)
    Invoke-DshCli $cliPath $cliArgs 'DSH profile add'
    Add-ProfileBundle $profilePath
    $installedManifest = Join-Path $profileDir ('node_modules\' + $pluginName + '\package.json')
    if (-not (Test-Path -LiteralPath $installedManifest -PathType Leaf)) {
      Write-Step ('WARNING: ' + $installedManifest + ' was not found after install. Check the CLI output above.')
    }
    Write-Step ''
    Write-Step 'waitless is installed. Start DSH again and open a session; the waitless button will appear in the session header.'
    Write-Step 'On first use, scan the Douyin login QR code inside the wait cabin. The login profile is stored under the DSH home directory.'
    exit 0
  }

  $cliArgs = @('plugin', '--profile', $profileName, 'remove', $pluginName)
  if ($DryRun) {
    Write-Step ('Planned CLI: "' + $cliPath + '" ' + ($cliArgs -join ' '))
    Write-Step 'Dry run complete. No files were changed.'
    exit 0
  }
  if ($running -and -not $Force) { throw 'DSH is running. Quit DSH completely, then run the uninstaller again.' }
  $stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
  $backup = $profilePath + '.bak-waitless-uninstall-' + $stamp
  Copy-Item -LiteralPath $profilePath -Destination $backup -Force
  Write-Step ('Profile backup: ' + $backup)
  Invoke-DshCli $cliPath $cliArgs 'DSH profile remove'
  Remove-ProfileBundle $profilePath
  if ($RemoveData) {
    $dataDir = Join-Path $dshHome 'waitless'
    if (Test-Path -LiteralPath $dataDir) {
      Remove-Item -LiteralPath $dataDir -Recurse -Force
      Write-Step ('Removed data directory: ' + $dataDir)
    }
    $packageDir = Join-Path $dshHome 'plugin-packages'
    if (Test-Path -LiteralPath $packageDir) {
      Get-ChildItem -LiteralPath $packageDir -Filter 'waitless-*.tgz' -File -ErrorAction SilentlyContinue | Remove-Item -Force -ErrorAction SilentlyContinue
    }
  }
  Write-Step ''
  Write-Step 'waitless was removed from the desktop profile. Start DSH again to apply the change.'
  exit 0
} catch {
  Write-Host ''
  Write-Host ('ERROR: ' + $_.Exception.Message) -ForegroundColor Red
  Write-Step ('ERROR: ' + $_.Exception.Message)
  exit 1
}
