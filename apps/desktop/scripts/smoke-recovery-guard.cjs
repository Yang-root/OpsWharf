// 064 界面验收。隔离应用数据并替换故障 IPC，禁止调用真实容器动作。
const { app, ipcMain } = require('electron')
const assert = require('node:assert/strict')
const { mkdtempSync, writeFileSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join, resolve } = require('node:path')
const profile = mkdtempSync(join(tmpdir(), 'opswharf-064-'))
app.setPath('userData', profile)
app.setPath('sessionData', profile)
app.setAppPath(join(__dirname, '..'))
for (const key of Object.keys(process.env)) {
  if (/^(OPSWHARF_|DSH_|DEEPSEEK_|AWS_|OPS_TEST_|ELECTRON_RENDERER_URL)/.test(key)) delete process.env[key]
}
const host = { id: 'test', name: '隔离测试主机', type: 'ssh', env: 'test', host: 'node.invalid', port: 22 }
const now = new Date().toISOString()
const event = {
  id: 'demo', title: '应用健康异常', status: 'waiting-confirm', severity: 'warning', source: 'manual',
  connectionName: host.name, connectionId: host.id, targetContainerName: 'shop-web', targetContainerId: 'abc123def456',
  env: 'test', createdAt: now, updatedAt: now, evidence: [], findings: [], timeline: [],
  conclusion: '模拟容器健康检查未通过，待人工确认。',
  verification: { attempts: 0, windowMs: 60000, intervalMs: 3000, result: null }
}
const failed = { ...event, id: 'other', title: '巡检异常', source: 'inspection', status: 'failed',
  autoRecovered: true, handover: '模拟验证失败，请人工接管', verification: {
    ...event.verification, result: 'not-recovered', attempts: 3, detail: '容器未通过健康检查'
  } }
const handlers = {
  'connections:list': () => [host], 'docker:overview': () => ({ containers: [] }),
  'fault:listEvents': () => [event, failed], 'fault:listPolicies': () => [],
  'fault:detail': (_, id) => id === 'demo' ? event : failed,
  'fault:prepareRecover': () => ({
    eventId: event.id, previewId: 'preview', connectionName: host.name, env: 'test',
    expiresAt: new Date(Date.now() + 60000).toISOString(), evidenceHash: 'a'.repeat(64),
    plan: { containerName: 'shop-web', containerId: event.targetContainerId, remainingToday: 2, warnings: [] }
  })
}
const handle = ipcMain.handle.bind(ipcMain)
ipcMain.handle = (name, listener) => handle(name, handlers[name] ??
  (/^(fault|docker):/.test(name) ? () => { throw new Error('隔离模式已禁用该动作') } : listener))
const fail = error => { console.error(error); app.exit(1) }
setTimeout(() => fail(new Error('UI timeout')), 25000)
app.once('browser-window-created', (_, win) => {
  win.show = () => {}
  win.webContents.setBackgroundThrottling(false)
  win.webContents.once('did-finish-load', async () => {
    const js = code => win.webContents.executeJavaScript(code)
    const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
    async function click(label) {
      const ok = await js('!![...document.querySelectorAll("button")].find(b => b.textContent.trim().startsWith("' + label + '") && b.getClientRects().length && (b.click(), true))')
      assert.ok(ok, label)
      await wait(200)
    }
    async function check(text) {
      const body = await js('document.body.innerText')
      assert.ok(body.includes(text), text + ' missing: ' + body.slice(-450))
    }
    try {
      await wait(700)
      await require('./navigation.cjs').openView(js, '故障处理')
      await wait(400)
      await click('策略')
      await js('const sel = document.querySelector("[aria-label=故障处理策略] select");sel.value="test";sel.dispatchEvent(new Event("change",{bubbles:true}))')
      await wait(250)
      await check('人工与自动重启共用当日额度')
      assert.equal(await js('document.querySelector("#fault-policy-auto").checked'), false)
      await js('document.querySelector("[aria-label=故障处理策略] [aria-label=关闭]").click()')
      await wait(150)
      await click('巡检异常')
      await check('模拟验证失败，请人工接管')
      await check('请以健康验证结果为准')
      await click('应用健康异常')
      await click('生成恢复预览')
      await check('执行失败也会进入冷却')
      await check('今日剩余 2 次')
      await check('确认恢复')
      if (process.argv.includes('--preview')) {
        win.setSize(1440, 1000)
        await wait(3500)
        const file = join(profile, 'recovery.png')
        writeFileSync(file, (await win.webContents.capturePage()).toPNG())
        console.log(file)
      }
      await click('停止转人工')
      await check('不会撤回已提交的重启动作')
      console.log('PASS 064: policy, default off, handover, preview, quota, stop warning')
      app.exit(0)
    } catch (error) { fail(error) }
  })
})
require(join(resolve(process.argv[2] || 'out'), 'main', 'index.js'))
