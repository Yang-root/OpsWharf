// 仅测试编译好的工作台。使用模拟 IPC，剪贴板结果保存在页面内存。
const { app, ipcMain } = require('electron')
const { mkdtempSync, readFileSync, writeFileSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join, resolve } = require('node:path')
const assert = require('node:assert/strict')
const profile = mkdtempSync(join(tmpdir(), 'opswharf-065-'))
app.setPath('userData', profile)
app.setPath('sessionData', profile)
app.setAppPath(join(__dirname, '..'))
for (const key of Object.keys(process.env)) {
  if (/^(OPSWHARF_|DSH_|DEEPSEEK_|AWS_|OPS_TEST_|ELECTRON_RENDERER_URL)/.test(key)) delete process.env[key]
}
const targets = [{ id: 'h', name: '测试主机', type: 'ssh', host: 'app.invalid' },
  { id: 'db', name: '订单库', type: 'mysql' }]
const stamp = n => new Date(Date.now() - n * 1000).toISOString()
const since = stamp(35)
const rows = []
function set(status) {
  const task = rows[0]
  task.status = status
  task.steps = [
    { kind: 'host', status: 'succeeded', attempts: 1, startedAt: stamp(45), finishedAt: stamp(43), summary: '每核负载 0.35，内存 61%，磁盘 47%' },
    { kind: 'database', status: 'succeeded', attempts: 1, startedAt: stamp(43), finishedAt: stamp(38), summary: '未发现明显异常，共采集 4 项证据。' },
    { kind: 'deployment', status: status === 'waiting' ? status : 'succeeded', startedAt: since, attempts: 0,
      ...(status === 'waiting' ? {} : { deployId: 'deploy7', receipt: { version: 7, approvalId: 'approval7', finishedAt: stamp(10) } }),
      summary: status === 'waiting' ? '请在原部署入口完成审批和发布，再关联本次部署记录。' : '已核对部署版本 v7，继续检查当前容器健康。' },
    { kind: 'containers', status: status === 'waiting' ? 'pending' : status, attempts: status === 'succeeded' ? 2 : 1,
      summary: status === 'failed' ? '健康容器 2/3，请核对运行状态和健康检查配置。' : status === 'succeeded' ? '健康容器 3/3，全部通过。' : '' },
    { kind: 'report', status: status === 'succeeded' ? 'succeeded' : 'pending', attempts: 0, summary: '' }
  ]
  return task
}
const historyPath = join(profile, 'runbook-runs.json')
writeFileSync(historyPath, JSON.stringify([{ id: 'run080', runbookName: '测试手册', runbookVersion: 1,
  connectionId: 'h', connectionName: '测试主机', runbookId: 'test', status: 'running', approvalSource: 'agent',
  startedAt: stamp(12), values: {}, steps: [{ title: '测试动作', tool: 'service.action',
    action: 'restart demo.service', stepId: 'check', status: 'running' }] }]))
const handlers = {
  'runbooks:run': () => { throw new Error('核对不能重放手册') },
  'connections:list': () => targets, 'workflow:list': () => rows,
  'deploy:list': () => [{ id: 'deploy7', connectionId: 'h', project: 'shop', status: 'succeeded',
    healthStatus: 'passed', startedAt: stamp(20), finishedAt: stamp(10), version: 7 }],
  'workflow:start': (_, input) => {
    assert.deepEqual(input, { mode: 'release', sshId: 'h', dbId: 'db', project: 'shop' })
    rows.unshift({ ...input, id: 'job-' + rows.length, createdAt: stamp(45), updatedAt: stamp(1), source: 'user', targets })
    return set(rows.length === 1 ? 'waiting' : 'interrupted')
  },
  'workflow:reconcile': (_, id, deployId) => { assert.equal(deployId, 'deploy7'); return set('failed') },
  'workflow:resume': () => set(rows.length === 1 ? 'succeeded' : 'running'),
  'workflow:cancel': () => set('cancelled')
}
const handle = ipcMain.handle.bind(ipcMain)
ipcMain.handle = (name, listener) => handle(name, handlers[name] ??
  (/^(workflow|docker|deploy):/.test(name) ? () => { throw new Error('模拟实例不执行远端动作') } : listener))
const fail = error => { console.error(error); app.exit(1) }
setTimeout(() => fail(new Error('UI timeout')), 26000)
app.once('browser-window-created', (_, win) => {
  win.show = () => {}
  win.webContents.setBackgroundThrottling(false)
  win.webContents.once('did-finish-load', async () => {
    const js = async code => {
      try { return await win.webContents.executeJavaScript(code) }
      catch (error) {
        console.error(code.slice(0, 170), await win.webContents.executeJavaScript('document.body.innerText.slice(-450)'))
        throw error
      }
    }
    const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
    async function click(label) {
      const ok = await js('!![...document.querySelectorAll("main button")].find(b => b.textContent.trim().startsWith("' + label + '") && b.getClientRects().length && !b.disabled && (b.click(), true))')
      assert.ok(ok, label + ' missing: ' + (await js('document.body.innerText')).slice(-300))
      await wait(200)
    }
    try {
      await wait(650)
      await require('./navigation.cjs').openView(js, '处理手册')
      await wait(350)
      await click('待人工核对')
      assert.ok(await js('document.body.innerText.includes("运行编号 run080") && document.body.innerText.includes("已核实未执行")'))
      await click('已核实未执行')
      await js('[...document.querySelectorAll("button")].find(b => b.textContent.trim() === "登记结果").click()')
      await wait(450)
      const history = JSON.parse(readFileSync(historyPath, 'utf8'))
      assert.equal(history.length, 1)
      assert.equal(history[0].status, 'interrupted')
      assert.equal(history[0].review.outcome, 'not-applied')
      console.log('PASS 080: startup recovery, review through IPC and persisted outcome')
      await click('任务编排')
      await js(`Object.defineProperty(navigator, 'clipboard', { value: { writeText: async value => { window.report = value } } })
        const section = [...document.querySelectorAll("main h1")].find(h => h.textContent === "任务编排").closest("main").querySelector("section")
        const selects = section.querySelectorAll("select")
        ;['release','h','db'].forEach((v,i) => {selects[i].value=v;selects[i].dispatchEvent(new Event('change',{bubbles:true}))})
        const input = section.querySelector("input")
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input, 'shop')
        input.dispatchEvent(new Event('input',{bubbles:true}))`)
      await wait(200)
      await click('开始任务')
      await js('const record=document.querySelector("select[aria-label=部署记录]");record.value="deploy7";record.dispatchEvent(new Event("change",{bubbles:true}))')
      await wait(150)
      await click('关联并验证')
      assert.ok(await js('document.body.innerText.includes("健康容器 2/3")'))
      await click('重试当前步骤')
      await click('复制报告')
      assert.ok(await js('window.report.includes("approval7") && window.report.includes("deploy7")'))
      assert.ok(await js('window.report.includes("健康容器 3/3")'))
      await click('开始任务')
      await click('从中断处继续')
      await click('停止后续步骤')
      assert.ok(await js('document.body.innerText.includes("已停止")'))
      await click('发布核验')
      await js('const jobs = [...document.querySelectorAll("main aside button")];jobs.find(b=>b.textContent.includes("已完成")).click()')
      if (process.argv.includes('--preview')) {
        win.setSize(1440, 900)
        await wait(4000)
        const file = join(profile, 'workflow.png')
        writeFileSync(file, (await win.webContents.capturePage()).toPNG())
        console.log(file)
      }
      await click('处理手册')
      await click('任务编排')
      console.log('PASS 065: start, deployment, retry, resume, cancel, copy, history and navigation')
      app.exit(0)
    } catch (error) { fail(error) }
  })
})
require(join(resolve(process.argv[2] || 'out'), 'main', 'index.js'))
