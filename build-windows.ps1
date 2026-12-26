[CmdletBinding()]
param(
    [switch]$Verify,
    [switch]$Offline
)
# Windows x64. The source build needs Python 3.12 and npm. Packaged EXEs need neither.
$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$root = $PSScriptRoot
$work = Join-Path $root ".build"
$toolsDir = Join-Path $work "node-tools"
$desktop = Join-Path $root "weflow\apps\desktop"
$nodeDir = Join-Path $toolsDir "node_modules\node-win-x64\bin"
$node = Join-Path $nodeDir "node.exe"
$pnpm = Join-Path $toolsDir "node_modules\pnpm\bin\pnpm.cjs"
$python = Join-Path $work "win\Scripts\python.exe"
$env:CI = "true"
$env:PYTHONUTF8 = "1"
$env:ALPHA_CACHE_TASK_ROOT = Join-Path $root "weflow"

function Invoke-StudioProcess {
    param([string]$Program, [string[]]$Arguments)
    & $Program @Arguments
    if ($LASTEXITCODE -ne 0) {throw "$Program exited with $LASTEXITCODE"}
}

if (-not [Environment]::Is64BitOperatingSystem -or $env:PROCESSOR_ARCHITECTURE -ne "AMD64") {
    throw "Use Windows x64 and 64-bit PowerShell."
}
$npm = (Get-Command npm.cmd -ErrorAction Stop).Source
$npmcli = Join-Path (Split-Path -Parent $npm) "node_modules\npm\bin\npm-cli.js"
if (-not (Test-Path -LiteralPath $npmcli)) {throw "Install Node.js with npm first."}
New-Item -ItemType Directory -Force -Path $work,$toolsDir | Out-Null
Push-Location -LiteralPath $root
try {
    if (-not (Test-Path -LiteralPath $python)) {
        Invoke-StudioProcess "py.exe" @("-3.12","-m","venv",".build/win")
    }
    Invoke-StudioProcess $python @("-c","import sys, struct; assert sys.version_info[:2] == (3,12) and struct.calcsize('P') == 8")
    if (-not $Offline) {
        Invoke-StudioProcess $npm @("install","--prefix",".build/node-tools","--no-fund","--no-audit","--ignore-scripts",
            "--save-exact","node-win-x64@24.24.0","pnpm@11.5.2","playwright-core@1.66.1")
        Invoke-StudioProcess $python @("-m","pip","install","--disable-pip-version-check","-r","requirements-worker.txt")
    }
    $env:Path = "$nodeDir;$env:Path"
    Invoke-StudioProcess $node @("-e","if(process.versions.node!=='24.24.0')process.exit(1)")
    Invoke-StudioProcess $python @("-m","pip","check")
    Push-Location -LiteralPath $env:ALPHA_CACHE_TASK_ROOT
    try {
        if (-not $Offline) {
            $installArgs = @($pnpm,"install","--frozen-lockfile")
            # NSIS 3 cannot include templates with paths >= MAX_PATH. pnpm resolves
            # its dependencies from the real store path even when the project is nested.
            if ((Join-Path $env:ALPHA_CACHE_TASK_ROOT "node_modules\.pnpm").Length -gt 78) {
                $sha = [Security.Cryptography.SHA256]::Create()
                try {
                    $digest = $sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($root.ToLowerInvariant()))
                    $id = [BitConverter]::ToString($digest,0,8).Replace("-","")
                } finally { $sha.Dispose() }
                $localStore = Join-Path $env:LOCALAPPDATA "ChatExportBuild\deps\$id"
                # Check store compatibility even when pnpm sees an unchanged lockfile.
                $installArgs += @("--no-optimistic-repeat-install","--virtual-store-dir",$localStore)
                Write-Output "Using a short, project-specific pnpm directory for the NSIS build."
            }
            Invoke-StudioProcess $node $installArgs
            Invoke-StudioProcess $node @("apps/desktop/node_modules/electron/install.js")
        }
        Invoke-StudioProcess $node @($npmcli,"--prefix","apps/desktop","run","typecheck")
        if ($Verify) { Invoke-StudioProcess $node @($npmcli,"test") }
    } finally { Pop-Location }

    Invoke-StudioProcess $python @("-X","utf8","-m","PyInstaller","--noconfirm","--workpath",".build/pyinstaller",
        "--distpath","weflow/apps/desktop/resources/studio","archive_worker.spec")
    Invoke-StudioProcess $node @($npmcli,"--prefix","weflow","run","studio:build")
    if ($Verify) {
        Invoke-StudioProcess $python @("-m","unittest","discover","-s","tests","-p","test_*.py")
        Invoke-StudioProcess $node @("--disable-warning=MODULE_TYPELESS_PACKAGE_JSON","--test","tests/test-weflow.mjs","tests/test-input.mjs")
        Invoke-StudioProcess $node @("--disable-warning=MODULE_TYPELESS_PACKAGE_JSON","tests/test-studio.mjs")
        Invoke-StudioProcess $node @("--disable-warning=MODULE_TYPELESS_PACKAGE_JSON","tests/test-archive-e2e.mjs")
    }
    Invoke-StudioProcess $node @("weflow/apps/desktop/tools/pack-studio.cjs")
    $release = Join-Path $desktop "release-studio"
    $dist = Join-Path $root "dist\1.2.0"
    New-Item -ItemType Directory -Force -Path $dist | Out-Null
    $products = @(Get-ChildItem -LiteralPath $release -File -Filter "*.exe")
    if ($products.Count -ne 2) {throw "Missing portable or setup EXE."}
    foreach ($product in $products) {
        $file = Join-Path $dist $product.Name
        Copy-Item -LiteralPath $product.FullName -Destination $file -Force
        if ((Get-FileHash -LiteralPath $file).Hash -ne (Get-FileHash -LiteralPath $product.FullName).Hash) {
            throw "Error copying $file"
        }
        Write-Output $file
    }
    if (Test-Path -LiteralPath (Join-Path $env:WINDIR "Microsoft.NET\Framework64\v4.0.30319\csc.exe")) {
        & (Join-Path $root "tools\version-compare\build.ps1") -Destination (Join-Path $dist "VersionCheck") -Verify:$Verify
    } else {
        Write-Warning "Skipping optional version comparison tool. Windows .NET Framework 4 compiler not found."
    }
} finally { Pop-Location }
