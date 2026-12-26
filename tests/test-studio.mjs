// Run with Node 24 after studio:build. Only use synthetic messages and a private test profile.
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { createServer } from 'node:net'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { example, fixture, rooms } from './weflow-fixture.mjs'

const project = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const desktop = join(project, 'weflow/apps/desktop')
const executablePath = createRequire(join(desktop, 'package.json'))('electron')
const { _electron } = createRequire(join(project, '.build/node-tools/package.json'))('playwright-core')
const output = join(project, '.build')
const scratch = await mkdtemp(join(output, 'ui-'))
const root = join(scratch, '会话导出')
const profile = join(scratch, 'profile')
const local1 = join(scratch, '本地会话 1.json')
const local2 = join(scratch, '本地会话 2.json')
const manifest = join(scratch, '附加清单.json')
const pics = join(output, 'ui-preview')
await Promise.all([mkdir(pics, { recursive: true }), mkdir(root), mkdir(profile),
  writeFile(local1, JSON.stringify(example('小满的旅行手记'))),
  writeFile(local2, JSON.stringify(example('周末出行讨论组'))), writeFile(manifest, '{"items":[]}')])
const logs = join(profile, 'WeFlow-Lite/logs')
await mkdir(logs, { recursive: true })
await writeFile(join(logs, 'weflow-lite-diagnostics.jsonl'), [
  { operation: 'startup_attempt', outcome: 'started' },
  { operation: 'startup_runtime_verify', outcome: 'completed', durationMs: 0.26 },
  { operation: 'startup_watch_handshake', outcome: 'completed', durationMs: 27499.937 },
  { operation: 'startup_data_host_launch', outcome: 'completed', durationMs: 737.518 },
  { operation: 'startup_data_host_parent', outcome: 'failed', code: '531034942779526', durationMs: 30.328 },
  { operation: 'startup_data_host_handshake', outcome: 'failed', code: '531034942779526', durationMs: 125.92 },
  { operation: 'startup_engine_hello', outcome: 'cancelled', durationMs: 4226.283 },
  { operation: 'startup_attempt', outcome: 'failed', code: '871895616215737' },
  { operation: 'runtime_state', outcome: 'completed', state: { backend: { state: 'unavailable' } } }
].map(row => JSON.stringify({ schema: 'alpha.diagnostic.v1', at: '2026-02-03T12:30:00Z',
  ...row, details: 'test-only-redaction' })).join('\n'))
const service = await fixture(scratch)
const env = { ...process.env, STUDIO_TEST_HIDDEN: '1' }
delete env.ELECTRON_RUN_AS_NODE
let app, page
const errors = []
const shot = async name => {
  await page.mouse.move(2, 2)
  await page.waitForTimeout(480)
  // Previews may be shared. Hide local profile and generated scratch-directory names.
  await page.screenshot({ path: join(pics, name + '.png'), scale: 'css', animations: 'disabled',
    style: '.path bdi,.result-path{font-size:0!important}.path bdi:after,.result-path:after{font-size:14px;content:"文档 / 聊天导出"}' })
}
const click = async name => page.getByRole('button', { name, exact: typeof name === 'string' }).click()
const check = async selector => page.locator(selector).first().waitFor({ state: 'visible' })
const end = async () => {
  await check('.done')
  await page.locator('.done').getByText('导出完成').waitFor()
}
const size = async (width, height) => {
  await app.evaluate(({ BrowserWindow }, dimensions) => {
    BrowserWindow.getAllWindows()[0].setContentSize(...dimensions)
  }, [width, height])
  await page.waitForTimeout(160)
}
const finish = async text => { console.log('PASS', text) }

try {
  app = await _electron.launch({
    executablePath, cwd: desktop, args: ['--user-data-dir=' + profile, 'out-studio/main/studio.js'], env, timeout: 16000
  })
  page = await app.firstWindow({ timeout: 12000 })
  page.on('pageerror', e => errors.push(e.message))
  page.on('console', entry => { if (entry.type() === 'error') errors.push(entry.text()) })
  page.setDefaultTimeout(15000)
  assert.equal(await app.evaluate(({ app }) => app.getPath('userData')), profile)
  // Only simulate native file picker choices. All preload, IPC, archive and integration code below is real.
  await app.evaluate(({ dialog }, [folder, files, extra]) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: extra + '.txt' })
    dialog.showOpenDialog = async (_window, options) => ({
      canceled: false, filePaths: options.properties.includes('openDirectory') ? [folder]
        : options.properties.includes('multiSelections') ? files : [extra]
    })
  }, [root, [local1, local2], manifest])
  await check('.path[title$="聊天导出"]')
  await size(1220, 836)
  assert.equal(await page.locator('.export').isDisabled(), true)
  assert.equal(await page.evaluate(() => typeof window.require), 'undefined')
  await shot('start')
  await click('导出指南')
  await check('dialog')
  await page.keyboard.press('Escape')
  assert.equal(await page.evaluate(() => document.activeElement.getAttribute('aria-label')), '导出指南')
  assert.equal(await page.getByRole('button', { name: '本机微信' }).getAttribute('aria-pressed'), 'true')
  assert.equal(await page.locator('.media[aria-pressed=true]').count(), 1)
  assert.match(await page.innerText('.media[aria-pressed=true]'), /图片/)
  assert.ok(!(await page.innerText('body')).includes('粘贴'))
  await click('读取微信会话')
  await check('.connection-status')
  // The real default service may be running on the developer's machine.
  // Use a fresh, closed loopback port for the failed-startup scenario.
  const spare = createServer()
  await new Promise((resolve, reject) => spare.once('error', reject).listen(0, '127.0.0.1', resolve))
  const closedPort = spare.address().port
  await new Promise(resolve => spare.close(resolve))
  await page.locator('#port').fill(String(closedPort))
  await click('检测连接')
  await check('.connection-status')
  assert.equal(await page.locator('#credential').count(), 0)
  assert.match(await page.innerText('.connection-status'), /531034942779526/)
  assert.match(await page.innerText('.connection-status'), /数据进程环境检查失败/)
  assert.ok(!(await page.innerText('dialog')).includes('test-only-redaction'))
  await shot('startup-check')
  await page.locator('#port').fill(String(service.port))
  await click('检测连接')
  await page.getByText('WeFlow 集成服务已响应').waitFor()
  await shot('connect')
  assert.equal(await page.locator('#credential').inputValue(), '')
  await click('保存诊断摘要')
  await page.getByText('诊断摘要已保存').waitFor()
  const report = await readFile(manifest + '.txt', 'utf8')
  assert.match(report, /startup_data_host_parent.*531034942779526.*30.328 ms/)
  assert.match(report, /启动诊断号.*871895616215737/)
  assert.doesNotMatch(report, /test-only-redaction/)
  assert.ok(!report.includes(scratch))
  assert.ok(!report.includes(service.token))
  await page.locator('#credential').fill('test-invalid')
  await click('加载会话')
  await check('dialog [role=alert]')
  assert.match(await page.innerText('dialog [role=alert]'), /凭据/)
  await page.locator('#credential').fill(service.token)
  await click('加载会话')
  await check('.conversation')
  assert.equal(await page.locator('#credential').count(), 0)
  assert.equal(await page.evaluate(() => JSON.stringify(localStorage).includes('wfi_')), false)
  assert.equal(await page.locator('.conversation').count(), rooms.length)
  await page.locator('.conversation button').first().click()
  await page.locator('.conversation button').nth(2).click({ modifiers: ['Shift'] })
  assert.equal(await page.locator('.conversation.chosen').count(), 3)
  await shot('sessions')
  await click('深色模式')
  await shot('dark')
  await click('浅色模式')
  await click('群聊')
  await page.getByLabel('搜索会话').fill('徒步')
  assert.equal(await page.locator('.conversation').count(), 1)
  await click('清空选择')
  await page.locator('.list-head button').click()
  await page.getByLabel('搜索会话').fill('')
  await click('全部')
  assert.equal(await page.locator('.conversation.chosen').count(), 1)
  await click('自定义')
  await page.locator('[type=date]').first().fill('2026-02-03')
  await page.locator('[type=date]').last().fill('2026-02-01')
  assert.equal(await page.getByRole('button', { name: '应用时间' }).isDisabled(), true)
  await page.locator('[type=date]').first().fill('2026-02-01')
  await page.locator('[type=date]').last().fill('2026-02-03')
  await click('应用时间')
  await click('全选附件')
  await click('清空附件')
  await click('语音')
  await click('图片')
  await click('高级设置')
  await page.getByRole('switch', { name: '生成信息清单' }).click()
  await shot('options')
  await click('应用设置')
  await page.locator('.path').click()
  await page.locator('.path[title$="会话导出"]').waitFor()
  await finish('isolated Electron window, focus, grants, paginated authorized list, filters, range selection, settings')

  await click('开始导出')
  await end()
  assert.equal(service.log.starts.length, 1)
  const submitted = service.log.starts[0]
  assert.equal(submitted.format, 'chatlab-json')
  assert.deepEqual(submitted.conversationIds, ['example_0'])
  assert.deepEqual([...submitted.media].sort(), ['image', 'voice'])
  assert.equal(Number(submitted.startTimeUnixMs), Date.parse('2026-02-01T00:00:00'))
  assert.equal(Number(submitted.endTimeUnixMs), Date.parse('2026-02-03T23:59:59.999'))
  const [first] = await readdir(root)
  const doc = await readFile(join(root, first, 'index.html'), 'utf8')
  assert.match(doc, /小满/)
  assert.match(await readFile(join(root, first, '信息清单.html'), 'utf8'), /视频剪辑师/)
  await shot('completed')
  await click('查看详情')
  assert.match(await page.innerText('dialog'), /4 条消息/)
  await page.keyboard.press('Escape')
  await click('继续导出')
  await click('全部时间')
  await page.locator('.format').nth(2).click()
  await click('开始导出')
  await end()
  assert.equal(service.log.starts.at(-1).format, 'txt')
  const files = await readdir(root, { recursive: true })
  assert.ok(files.find(file => file.endsWith('聊天记录.txt')))
  await click('继续导出')
  await finish('WeFlow-Lite service via IPC, real ChatLab conversion, insights, native TXT and receipts')

  service.log.state = 'running'
  await click('开始导出')
  await check('progress')
  await page.waitForTimeout(450)
  await click('取消导出')
  await check('.notice')
  assert.match(await page.innerText('.notice'), /取消/)
  assert.equal(service.log.cancels, 1)
  assert.equal((await readdir(root)).length, 2)
  await click('断开连接')
  await check('.welcome')
  assert.equal((await page.evaluate(() => window.studio.info())).connected, false)
  await finish('cancel, staging cleanup and disconnect')
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+o' : 'Control+o')
  await check('.conversation')
  assert.equal(await page.locator('.conversation.chosen').count(), 2)
  await page.locator('.detail-btn').first().click()
  await click('选择清单')
  await page.getByText('附加清单.json').waitFor()
  await click('移除清单')
  await page.getByText('未指定清单', { exact: false }).waitFor()
  await click('完成')
  await page.locator('.format').nth(1).click()
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+Enter' : 'Control+Enter')
  await end()
  assert.equal((await readdir(root, { recursive: true })).filter(name => name.endsWith('.xlsx')).length, 2)
  await click('继续导出')
  await click('更多格式')
  await click('CSV 表格')
  await click('更多格式')
  await click('JSON 结构化数据')
  assert.match(await page.innerText('.summary'), /JSON/)
  await click('导出记录')
  assert.equal(await page.locator('.result').count(), 3)
  await page.keyboard.press('Escape')
  await finish('local file picker, media manifest, multi-select Excel, shortcuts and history')
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.locator('.media').first().click({ clickCount: 6 })
  assert.equal(await page.locator('.media').first().getAttribute('aria-pressed'), 'true')
  const box = await page.locator('.media').first().boundingBox()
  await page.mouse.move(box.x + 24, box.y + 24)
  await page.mouse.down()
  assert.equal(await page.locator('.media').first().evaluate(e => getComputedStyle(e).transform), 'none')
  await page.mouse.up()
  for (const [width, height] of [[1440,900], [1100,725], [1000,660], [890,540], [800,740], [600,645], [380,540]]) {
    await size(width, height)
    const broken = await page.evaluate(() => {
      const controls = [...document.querySelectorAll('.key,.presets button,.option-label small,.bottom-bar,.toolbar,.panel,.workbench')].filter(e =>
        e.offsetWidth && (e.scrollWidth > e.clientWidth + 2 || e.getBoundingClientRect().right > innerWidth + 2))
      return controls.map(e => e.className + ' ' + e.innerText?.slice(0, 15))
    })
    if (broken.length) console.log('Overflow', width, height, broken)
    await shot('size-' + width)
    assert.deepEqual(broken, [])
  }
  await size(1220, 836)
  await click('清空选择')
  await page.locator('.detail-btn').last().click()
  await click('从列表移除')
  await page.getByText('周末出行讨论组', { exact: true }).waitFor({ state: 'hidden' })
  assert.equal(await page.evaluate(() => typeof window.studio.addText), 'undefined')
  await click('本机微信')
  await check('.welcome')
  assert.match(await page.innerText('.welcome'), /读取微信会话/)
  assert.deepEqual(errors, [])
  await finish('repeated clicks, reduced motion and seven window sizes')
  console.log('Outputs', scratch)
} catch (e) {
  if (page) {
    await shot('failure').catch(() => {})
    console.error('Visible notice:', await page.locator('.notice, .error-message').allInnerTexts().catch(() => []))
  }
  console.error('Renderer errors:', errors)
  throw e
} finally {
  if (app) {
    await page?.evaluate(() => window.studio.cancel()).catch(() => {})
    await app.close()
  }
  await service.close()
}
