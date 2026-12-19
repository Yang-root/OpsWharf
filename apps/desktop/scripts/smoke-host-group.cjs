// 隔离 UI 走查。只注入内存数据，绝不把模拟目标交给连接器。
const { app, ipcMain } = require('electron')
const assert = require('node:assert/strict')
const { mkdtempSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join, resolve } = require('node:path')
const profile = mkdtempSync(join(tmpdir(), 'opswharf-063-'))
app.setPath('userData', profile)
app.setPath('sessionData', profile)
app.setAppPath(join(__dirname, '..'))
for (const key of Object.keys(process.env)) {
  if (/^(OPSWHARF_|DSH_|DEEPSEEK_|AWS_|OPS_TEST_|ELECTRON_RENDERER_URL)/.test(key)) delete process.env[key]
}
const hosts = Array.from({ length: 9 }, (_, i) => ({
  id: String(i), name: '测试节点' + i, host: 'node' + i + '.invalid', type: 'ssh', port: 22
}))
let calls = 0
let inspections = 0
let finishDiagnosis
const counts = { processed: 1, total: 4, failed: 0, skipped: 0, warnings: 0, uncertain: 0, reviewed: 0 }
const handle = ipcMain.handle.bind(ipcMain)
ipcMain.handle = (key, listener) => {
  if (key === 'connections:list') return handle(key, () => hosts)
  if (key === 'inspection:run') return handle(key, async (_, input, request) => {
    assert.equal(input.templateId, 'ssh-host-metrics')
    assert.equal(typeof request, 'string')
    if (++inspections > 1) throw Error('模拟巡检异常')
    const items = input.connectionIds.map((id, i) => ({
      connectionId: id, type: 'ssh', name: hosts[id].name, ok: i !== 0, durationMs: 2
    }))
    return { templateId: input.templateId, templateName: '主机资源指标', type: 'ssh', items,
      startedAt: new Date().toISOString(), durationMs: 10, successCount: items.length - 1, failureCount: 1 }
  })
  if (key !== 'diagnosis:run') return handle(key, listener)
  handle(key, async (event, input, request) => {
    if (!calls) {
      event.sender.send('tasks:progress', request, counts)
      await new Promise(resolve => { finishDiagnosis = resolve })
    }
    assert.equal(input.playbookId, 'host-group')
    assert.deepEqual(input.sshConnectionIds, ['2', '0', '1', '3'])
    const failed = ++calls === 2
    const targets = input.sshConnectionIds.map(id => ({ ...hosts[id], connectionId: id }))
    const steps = targets.map((t, i) => ({
      id: 'm-' + i, title: '主机资源指标', kind: 'ssh-metrics', connectionId: t.id,
      connectionName: t.name, durationMs: 5, status: failed || i === 2 ? 'error' : 'warn',
      summary: '模拟采样', signals: failed || i === 2 ? undefined : i === 3 ? { diskPercent: 30 } :
        { memoryPercent: 85, diskPercent: 30, loadPerCpu: 0.5 }
    }))
    const findings = failed ? [] : steps.slice(0, 2).map(s => ({
      id: s.id, severity: 'warning', title: '内存使用率偏高', detail: s.connectionName, evidenceStepIds: [s.id]
    }))
    return { id: 'demo' + calls, playbookId: input.playbookId, playbookName: '多主机资源对比',
      startedAt: new Date().toISOString(), durationMs: 10, targets, steps, findings,
      conclusion: failed ? '全部主机采集失败' : '内存使用率多台超限', scopeConnectionIds: input.sshConnectionIds }
  })
}
const fail = error => { console.error(error); app.exit(1) }
setTimeout(() => fail(new Error('UI timeout')), 25000)
app.once('browser-window-created', (_, win) => {
  win.show = () => {}
  win.webContents.setBackgroundThrottling(false)
  win.webContents.once('did-finish-load', async () => {
    const js = code => win.webContents.executeJavaScript(code).catch(error => {
      console.error('Failed UI check:', code)
      throw error
    })
    const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
    async function click(code) { await js(code + '.click()'); await wait(65) }
    const button = text => '[...document.querySelectorAll("main button")].find(b => b.textContent.includes("' + text + '"))'
    const box = i => 'document.querySelectorAll("main fieldset input")[' + i + ']'
    const start = button('开始诊断')
    try {
      await wait(800)
      await require('./navigation.cjs').openView(js, '诊断剧本')
      await wait(350)
      assert.equal(await js(button('按证据排查') + '.ariaPressed'), 'true')
      await click(button('多主机资源对比'))
      await click(box(2))
      assert.equal(await js(start + '.disabled'), true)
      await click(box(0))
      assert.equal(await js(start + '.disabled'), false)
      for (const i of [1,3,4,5,6,7]) await click(box(i))
      assert.equal(await js(box(8) + '.disabled'), true)
      for (const i of [4,5,6,7]) await click(box(i))
      assert.equal(await js(box(8) + '.disabled'), false)
      await click(start)
      await wait(180)
      assert.equal(await js(button('诊断中') + '.disabled'), true)
      assert.equal(await js('document.querySelector("progress[aria-label=已处理]")?.value'), 1)
      finishDiagnosis()
      await wait(300)
      const rows = await js('[...document.querySelectorAll("main table[aria-label=主机资源对比] tbody tr")].map(r=>r.innerText)')
      assert.equal(rows.length, 4)
      assert.match(rows[0], /测试节点2/)
      assert.match(rows[1], /警告/)
      assert.match(rows[2], /采集失败/)
      assert.match(rows[3], /部分缺失/)
      assert.ok(rows[3].includes('—'))
      await click(button('主机资源指标'))
      assert.ok(await js(button('主机资源指标') + '.parentElement.textContent.includes("内存使用率(%)：85")'))
      if (process.argv.includes('--preview')) {
        const { writeFileSync } = require('node:fs')
        const screenshot = join(profile, 'group.png')
        win.setSize(1440, 1100)
        await wait(4300)
        writeFileSync(screenshot, (await win.webContents.capturePage()).toPNG())
        console.log(screenshot)
      }
      await click(start)
      await wait(300)
      const body = await js('document.querySelector("table[aria-label=主机资源对比]").closest("main").innerText')
      assert.ok(body.includes('全部主机采集失败') && !body.includes('无异常发现'))
      const selectHistory = index => js('(() => { const select = document.querySelector("main select[aria-label=报告历史]"); select.value = "' + index + '"; select.dispatchEvent(new Event("change", {bubbles:true})) })()')
      await selectHistory(1)
      await wait(150)
      assert.match(await js('document.querySelector("table[aria-label=主机资源对比]").closest("main").innerText'), /内存使用率多台超限/)
      assert.equal(calls, 2)
      await click(button('主机资源与登录排查'))
      assert.equal(await js('document.querySelectorAll("main aside select").length'), 1)
      console.log('PASS 063: default, 1/2/8 selection, ordered table, missing, error, evidence, all failed, legacy')
      await require('./navigation.cjs').openView(js, '巡检中心')
      await wait(350)
      await click(button('主机资源指标'))
      await click(button('全选'))
      await click(button('开始巡检'))
      await wait(180)
      const progressText = 'document.querySelector("main [aria-label=执行进度]")?.innerText'
      assert.match(await js(progressText), /部分完成/)
      await click(button('开始巡检'))
      await wait(180)
      assert.equal(await js(progressText), undefined)
      assert.match(await js('document.body.innerText'), /模拟巡检异常/)
      await selectHistory(0)
      await wait(180)
      assert.match(await js(progressText), /部分完成/)
      await click(button('清空报告'))
      await click('[...document.querySelectorAll("[data-confirm-dialog] button")].find(b => b.textContent.includes("清空报告"))')
      assert.equal(await js('document.querySelector("main select[aria-label=报告历史]")'), null)
      assert.equal(inspections, 2)
      console.log('PASS 086: live progress, report history, stale result hidden, no replay')
      app.quit()
    } catch (error) { fail(error) }
  })
})
require(join(resolve(process.argv[2] || 'out'), 'main', 'index.js'))
