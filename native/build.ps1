$ErrorActionPreference = 'Stop'
$candidates = @(
  (Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'),
  (Join-Path $env:WINDIR 'Microsoft.NET\Framework\v4.0.30319\csc.exe')
)
$csc = $candidates | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $csc) { throw 'Cannot find the .NET Framework 4.x csc.exe.' }
$outDir = Join-Path $PSScriptRoot 'win-x64'
$core = Join-Path $outDir 'Microsoft.Web.WebView2.Core.dll'
$source = Join-Path $PSScriptRoot 'WaitlessDouyin.cs'
$target = Join-Path $outDir 'WaitlessDouyin.exe'
& $csc /nologo /codepage:65001 /target:winexe "/out:$target" /r:System.dll /r:System.Core.dll /r:System.Drawing.dll /r:System.Windows.Forms.dll "/r:$core" $source
if ($LASTEXITCODE -ne 0) { throw "csc exited with code $LASTEXITCODE" }
Write-Output "Built $target"
