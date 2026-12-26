import { execFile } from 'node:child_process'
import { join } from 'node:path'
import { promisify } from 'node:util'
import type { ClientEnvironment, PackageCheck } from '../../shared/studio.ts'
import { invoke, type Worker } from './worker.ts'

const run = promisify(execFile)
// Only report version numbers and presence. Do not return process IDs, paths, window titles or user information.
const probe = String.raw`
$ErrorActionPreference='Stop'
$wx=Get-Process -Name Weixin -ErrorAction SilentlyContinue |
    Where-Object { $_.Path -and $_.MainWindowHandle -ne 0 } | Select-Object -First 1
if (!$wx) { $wx=Get-Process -Name Weixin -ErrorAction SilentlyContinue | Where-Object Path | Select-Object -First 1 }
$program=if($wx){$wx.Path}else{Join-Path $env:ProgramFiles 'Tencent\Weixin\Weixin.exe'}
$appVersion=''
$coreVersion=''
if(Test-Path -LiteralPath $program -PathType Leaf) {
    $appVersion=[Diagnostics.FileVersionInfo]::GetVersionInfo($program).FileVersion
    if($appVersion -match '^\d+\.\d+\.\d+\.\d+$'){
        $moduleFile=Join-Path (Split-Path -Parent $program) ($appVersion+'\Weixin.dll')
        if(Test-Path -LiteralPath $moduleFile -PathType Leaf){$coreVersion=[Diagnostics.FileVersionInfo]::GetVersionInfo($moduleFile).FileVersion}
    }
}
$running=@(Get-Process -Name WeFlow-Lite -ErrorAction SilentlyContinue | Where-Object { $_.Path } |
  ForEach-Object { [Diagnostics.FileVersionInfo]::GetVersionInfo($_.Path).ProductVersion } | Sort-Object -Unique)
$os=Get-ItemProperty -LiteralPath 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion' -Name CurrentBuildNumber,UBR -ErrorAction SilentlyContinue
$build=if($os){[string]$os.CurrentBuildNumber+'.'+$os.UBR}else{''}
@{windowsBuild=$build; clientVersion=$appVersion; coreVersion=$coreVersion; clientRunning=[bool]$wx; engineVersions=$running} | ConvertTo-Json -Compress
`
const version = (value: unknown) => typeof value === 'string' && /^\d{1,5}(?:\.\d{1,5}){2,3}$/.test(value) ? value : ''
export function environmentFromJson(text: string): ClientEnvironment {
  const env = JSON.parse(text)
  return {
    ...(typeof env?.windowsBuild === 'string' && /^\d{4,6}\.\d{1,6}$/.test(env.windowsBuild) ? { windowsBuild: env.windowsBuild } : {}),
    clientRunning: env?.clientRunning === true, clientVersion: version(env?.clientVersion),
    coreVersion: version(env?.coreVersion),
    engineVersions: Array.isArray(env?.engineVersions) ? env.engineVersions.map(version).filter(Boolean).slice(0, 4) : []
  }
}

export async function windowsEnvironment(): Promise<ClientEnvironment | undefined> {
  if (process.platform !== 'win32' || !process.env.SystemRoot) return
  try {
    const shell = join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    const { stdout } = await run(shell, ['-NoProfile', '-NonInteractive', '-Command', probe], {
      windowsHide: true, timeout: 8000, maxBuffer: 4096, encoding: 'utf8'
    })
    return environmentFromJson(stdout)
  } catch { return }
}

export function inspectPackage(worker: Worker) {
  return invoke<PackageCheck>(worker, { action: 'package-check' })
}

export async function restorePackage(worker: Worker, zip: string) {
  if (process.platform !== 'win32') throw Error('只适用于 Windows 便携版。')
  const current = await windowsEnvironment()
  if (!current || current.engineVersions.length) throw Error('请确认 WeFlow 已正常退出，再恢复原包。微信可以保持运行。')
  return invoke<PackageCheck>(worker, { action: 'package-restore', zip })
}
