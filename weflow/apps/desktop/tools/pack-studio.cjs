const { build, Platform, Arch } = require('electron-builder')
const { dirname, join, resolve } = require('node:path')
const { existsSync, writeFileSync } = require('node:fs')

const root = resolve(__dirname, '..')
const project = join(root, 'out-studio')
const resources = join(root, 'resources', 'studio')
const windows = process.platform === 'win32'
if (!windows && process.platform !== 'darwin') throw Error('Build on Windows or macOS.')
if (!existsSync(join(resources, 'worker', windows ? 'archive-worker.exe' : 'archive-worker'))) {
  throw Error('Package archive_worker.spec for this platform first.')
}
const productName = '聊天导出助手'
writeFileSync(join(project, 'package.json'), JSON.stringify({
  name: 'chat-export-studio', version: '1.2.0', productName, private: true,
  description: '本机聊天记录与附件导出工具', author: 'Chat Export Studio',
  main: 'main/studio.js'
}))
const target = windows ? Platform.WINDOWS : Platform.MAC
const targets = process.argv.includes('--dir') ? ['dir'] : windows ? ['nsis', 'portable'] : ['zip']
build({
  projectDir: project, publish: 'never',
  targets: target.createTarget(targets, windows ? Arch.x64 : process.arch === 'arm64' ? Arch.arm64 : Arch.x64),
  config: {
    productName, appId: 'com.chatarchivestudio.desktop',
    electronVersion: require('electron/package.json').version,
    electronDist: dirname(require('electron')),
    directories: { output: join(root, 'release-studio'), buildResources: resources },
    files: ['main/**/*', 'preload/**/*', 'renderer/**/*'],
    extraResources: [
      { from: join(resources, 'worker'), to: 'worker' },
      { from: join(resources, 'logo.' + (windows ? 'ico' : 'png')), to: 'logo.' + (windows ? 'ico' : 'png') },
      { from: resolve(root, '../../LICENSE'), to: 'WeFlow-LICENSE.txt' },
      { from: join(resources, 'NOTICE.txt'), to: 'NOTICE.txt' }
    ],
    npmRebuild: false, asar: true,
    forceCodeSigning: false,
    electronLanguages: ['zh-CN', 'zh_CN', 'en-US'],
    electronFuses: {
      runAsNode: false, enableNodeOptionsEnvironmentVariable: false,
      enableNodeCliInspectArguments: false, enableEmbeddedAsarIntegrityValidation: true,
      onlyLoadAppFromAsar: true, resetAdHocDarwinSignature: true
    },
    win: { icon: join(resources, 'logo.ico'), signExecutable: false },
    portable: { artifactName: '聊天导出助手-便携版.exe' },
    nsis: { artifactName: '聊天导出助手-安装版.exe', oneClick: false,
      allowToChangeInstallationDirectory: true, perMachine: false, unicode: true },
    mac: { icon: join(resources, 'logo.png'), identity: null, artifactName: '聊天导出助手-mac-${arch}.zip' }
  }
}).catch(error => { console.error(error); process.exitCode = 1 })
