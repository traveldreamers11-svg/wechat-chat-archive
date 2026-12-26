[CmdletBinding()]
param([string]$Destination, [switch]$Verify)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
if (-not $Destination) { $Destination = Join-Path $root 'dist\1.2.0\VersionCheck' }
$compiler = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if (-not (Test-Path -LiteralPath $compiler)) { throw "Windows .NET Framework 4 compiler not found" }
New-Item -ItemType Directory -Force -Path $Destination | Out-Null
$file = Join-Path $Destination 'WeChat-VersionCheck.exe'
$reference = Join-Path $root 'weflow-1.2.1-files.json'
$icon = Join-Path $root 'weflow\apps\desktop\resources\studio\logo.ico'
$manifest = Join-Path $PSScriptRoot 'app.manifest'
& $compiler /nologo /codepage:65001 /target:winexe /platform:x64 /optimize+ "/out:$file" "/win32icon:$icon" "/win32manifest:$manifest" "/resource:$reference,portable.json" /r:System.Runtime.Serialization.dll /r:System.Drawing.dll /r:System.Windows.Forms.dll (Join-Path $PSScriptRoot 'VersionReport.cs')
if ($LASTEXITCODE -ne 0) { throw 'Version checker compilation failed' }
if ($Verify) {
    $test = Start-Process -FilePath $file -ArgumentList '--self-test' -WindowStyle Hidden -Wait -PassThru
    if ($test.ExitCode -ne 0) { throw "Version check self-test failed with code $($test.ExitCode)" }
    Write-Output 'PASS offline version report and reference checks'
}
Write-Output $file
