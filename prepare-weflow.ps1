$ErrorActionPreference = 'Stop'
$cache = Join-Path $env:LOCALAPPDATA 'WeFlowArchive'
New-Item -ItemType Directory -Force $cache | Out-Null
$zip = Join-Path $cache 'WeFlow-Lite-1.2.1-x64.zip'
$hash = '804a0da311d6ffb6019185ea84b378019b1d082f12e9108621a1e43b92393867'
if (!(Test-Path $zip) -or (Get-FileHash $zip).Hash -ne $hash) {
    $tmp = Join-Path $cache ([guid]::NewGuid().ToString() + '.zip')
    curl.exe -fL --retry 2 -o $tmp 'https://github.com/hicccc77/WeFlow/releases/download/v1.2.1/WeFlow-Lite-1.2.1-x64.zip'
    if ($LASTEXITCODE -or (Get-FileHash $tmp).Hash -ne $hash) { throw 'WeFlow-Lite download failed verification' }
    $zip = $tmp
}
$target = Join-Path $PSScriptRoot 'weflow/apps/desktop/resources/runtime'
New-Item -ItemType Directory -Force $target | Out-Null
tar.exe -xf $zip -C $target --strip-components 1 resources/runtime-payload
if ($LASTEXITCODE -or !(Test-Path "$target/runtime-payload/weflow-lite-runtime-release.exe")) { throw 'Runtime unavailable' }
