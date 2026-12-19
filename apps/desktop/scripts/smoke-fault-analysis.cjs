// 087 故障事件内诊断与日志分析界面走查。隔离应用数据并替换故障 IPC，禁止调用真实主机或容器。
const { app, ipcMain } = require('electron')
const assert = require('node:assert/strict')
const { mkdtempSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join, resolve } = require('node:path')
const profile = mkdtempSync(join(tmpdir(), 'opswharf-087-'))
app.setPath('userData', profile)
app.setPath('sessionData', profile)
app.setAppPath(join(__dirname, '..'))
for (const key of Object.keys(process.env)) {
  if (/^(OPSWHARF_|DSH_|DEEPSEEK_|AWS_|OPS_TEST_|ELECTRON_RENDERER_URL)/.test(key)) delete process.env[key]
}
const host = { id: 'test', name: '隔离测试主机', type: 'ssh', env: 'test', host: 'node.invalid', port: 22 }
const container = {
  id: 'abc123def456', name: 'shop-web', image: 'shop/web:local', state: 'running',
  status: 'Up 1 hour', ports: '80/tcp', project: 'shop', service: 'web', health: 'healthy',
  createdAt: '2026-12-18T00:00:00.000Z'
}
const now = '2026-12-18T12:00:00.000Z'
const base = {
  connectionId: host.id, connectionName: host.name, env: 'test', severity: 'info',
  targetContainerId: container.id, targetContainerName: container.name, project: container.project,
  policyId: null, createdAt: now, updatedAt: now, conclusion: '', evidence: [], findings: [],
  timeline: [], plan: null, approvalId: null, handover: null, autoRecovered: false,
  verification: { windowMs: 60000, intervalMs: 3000, attempts: 0, lastProbeAt: null, result: null, detail: '' }
}
const analysisEvidence = [
  {
    id: 'container', title: '容器状态', source: 'docker', status: 'ok', collectedAt: now,
    summary: 'running · Up 1 hour', detail: '{"id":"abc123def456"}'
  },
  {
    id: 'logs', title: '容器日志', source: 'docker', status: 'ok', collectedAt: now,
    summary: '最多 200 行（片段已截断）', detail: '2026-12-18T11:59:30Z ERROR pool timeout [敏感字段已隐藏]',
    logAnalysis: {
      start: '2026-12-18T11:50:00.000Z', middle: '2026-12-18T11:55:00.000Z', end: '2026-12-18T12:00:00.000Z',
      current: 1, previous: 2, outside: 1, skippedLines: 1, truncated: true,
      context: {
        facts: ['错误模式 · 样本第 4 行 · 本期 1 次 · 上期 2 次'],
        candidates: [{
          cause: '连接容量不足或下游不可达',
          support: '第 4 行模式在当前窗口出现 1 次',
          counter: '日志只能确认出现错误字样，还需核实请求结果与依赖状态。',
          next: '对照同时间段客户端连接池和数据库活动会话。'
        }],
        gaps: ['仅覆盖本次样本，未接入分布式追踪，不能据此判断故障源。', '上一窗口无可识别记录，缺少比较基线。'],
        references: []
      }
    }
  },
  {
    id: 'diagnosis', title: '主机资源与登录排查', source: 'diagnosis', status: 'failed', collectedAt: now,
    summary: '未发现明显异常；共采集 2 项证据，1 项未能采集。',
    hostCheck: {
      steps: [
        { title: '主机资源指标', status: 'ok', summary: '负载 0.10' },
        { title: '系统日志尾部', status: 'error', summary: '执行失败', error: '读取日志权限不足' },
        { title: '认证日志尾部', status: 'skipped', summary: '缺少可用日志' }
      ],
      findings: [{ severity: 'warning', title: '内存使用率偏高' }]
    }
  },
  {
    id: 'deploy', title: '近期部署', source: 'deploy', status: 'ok', collectedAt: now,
    summary: '近 30 分钟 1 次部署', detail: '[]'
  }
]
const detailEvent = {
  ...base, id: 'detail-event', source: 'manual', status: 'waiting-confirm', severity: 'warning',
  title: '包含分析的事件', conclusion: '存在证据缺口，请人工核对', evidence: analysisEvidence
}
const duplicateEvent = {
  ...base, id: 'existing', source: 'manual', status: 'waiting-confirm',
  title: '已有处理中事件', conclusion: '已有事件结论：请核对原诊断', evidence: []
}
const openFalse = { ...base, id: 'new-false', source: 'manual', status: 'open', title: '默认关闭验证' }
const openTrue = { ...base, id: 'new-true', source: 'manual', status: 'open', title: '勾选主机诊断验证' }
const openFail = { ...base, id: 'new-fail', source: 'manual', status: 'open', title: '诊断失败验证' }
const diagnosedFalse = {
  ...base, id: 'new-false', source: 'manual', status: 'waiting-confirm',
  title: '默认关闭验证', conclusion: '新事件诊断完成：未发现异常', evidence: [analysisEvidence[0]]
}
const diagnosedTrue = {
  ...base, id: 'new-true', source: 'manual', status: 'waiting-confirm', severity: 'warning',
  title: '勾选主机诊断验证', conclusion: '新事件诊断完成：请核对排查结果', evidence: analysisEvidence
}
const failedEvent = {
  ...base, id: 'new-fail', source: 'manual', status: 'failed', severity: 'critical',
  title: '诊断失败验证', conclusion: '无法连接目标主机：模拟失败', handover: '连接失败，请检查网络与凭据',
  evidence: [{ id: 'container', title: '容器状态', source: 'docker', status: 'failed', collectedAt: now, summary: '采集失败', error: '连接失败' }]
}
const byId = Object.fromEntries(
  [detailEvent, duplicateEvent, diagnosedFalse, diagnosedTrue, failedEvent, openFalse, openTrue, openFail]
    .map(item => [item.id, item])
)
let scenario = 'duplicate'
const createdInputs = []
const diagnoseInputs = []
const handlers = {
  'connections:list': () => [host],
  'docker:overview': () => ({ containers: [container] }),
  'fault:listEvents': () => [detailEvent, duplicateEvent],
  'fault:listPolicies': () => [],
  'fault:detail': (_, id) => byId[id] ?? duplicateEvent,
  'fault:create': (_, input) => {
    createdInputs.push(input)
    if (scenario === 'duplicate') return duplicateEvent
    if (scenario === 'open-false') return openFalse
    if (scenario === 'open-true') return openTrue
    return openFail
  },
  'fault:diagnose': (_, input) => {
    diagnoseInputs.push(input)
    if (input.eventId === 'new-false') return diagnosedFalse
    if (input.eventId === 'new-true') return diagnosedTrue
    return failedEvent
  }
}
const handle = ipcMain.handle.bind(ipcMain)
ipcMain.handle = (name, listener) => handle(name, handlers[name] ??
  (/^(fault|docker):/.test(name) ? () => { throw new Error('隔离模式已禁用该动作') } : listener))
const fail = error => { console.error(error); app.exit(1) }
setTimeout(() => fail(new Error('UI timeout')), 40000)
app.once('browser-window-created', (_, win) => {
  win.show = () => {}
  win.webContents.setBackgroundThrottling(false)
  win.webContents.once('did-finish-load', async () => {
    const js = code => win.webContents.executeJavaScript(code)
    const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
    async function click(label, root = 'document') {
      const ok = await js('!![...' + root + '.querySelectorAll("button")].find(b => b.textContent.trim()' +
        '.includes(' + JSON.stringify(label) + ') && b.getClientRects().length && (b.click(), true))')
      assert.ok(ok, label + ' missing: ' + (await js('document.body.innerText')).slice(-540))
      await wait(250)
    }
    async function check(text) {
      const body = await js('document.body.innerText')
      assert.ok(body.includes(text), text + ' missing: ' + body.slice(-650))
    }
    async function exists(selector) {
      return js('Boolean(document.querySelector(' + JSON.stringify(selector) + '))')
    }
    async function choose(selector, value) {
      await js('((el,v)=>{Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el),"value").set.call(el,v);' +
        'el.dispatchEvent(new Event("change",{bubbles:true}))})(document.querySelector(' +
        JSON.stringify(selector) + '),' + JSON.stringify(value) + ')')
      await wait(200)
    }
    async function closeToast() {
      await js('document.querySelector("[aria-label=关闭提示]")?.click();true')
      await wait(100)
    }
    async function openCreate() {
      await click('新建事件')
      await wait(350)
      await choose('[aria-label=新建故障事件] select', host.id)
      await wait(350)
      await js('(()=>{const s=document.querySelectorAll("[aria-label=新建故障事件] select")[1];' +
        'if(s){s.value=' + JSON.stringify(container.id) + ';s.dispatchEvent(new Event("change",{bubbles:true}))}})()')
      await wait(150)
    }
    try {
      win.setSize(1440, 1000)
      await wait(800)
      await require('./navigation.cjs').openView(js, '故障处理')
      await wait(400)
      await click('包含分析的事件')
      await wait(350)
      assert.equal(await exists('[aria-label="容器日志分析"]'), true)
      assert.equal(await exists('[aria-label="本次主机排查"]'), true)
      await check('部分步骤失败或跳过')
      await check('读取日志权限不足')
      await check('复用本次主机采样')
      await check('覆盖 ')
      await check('最近 5 分钟 · 1 条')
      await check('此前 5 分钟 · 2 条')
      await check('窗口外 1 条')
      await check('无法解析 1 行')
      await check('样本已截断')
      await check('无错误样本不推定服务健康')
      await check('连接容量不足或下游不可达')
      await check('缺少比较基线')
      const hidden = await js('[...document.querySelectorAll("details summary")].map(el=>el.textContent.trim())')
      assert.ok(hidden.some(text => text.includes('容器日志')), 'logs evidence missing')
      assert.ok(!hidden.some(text => text.includes('主机资源与登录排查')), 'host check duplicated in evidence list')

      scenario = 'duplicate'
      await click('新建事件')
      await wait(300)
      assert.equal(await js('document.querySelector("[aria-label=新建故障事件] input[type=checkbox]").checked'), false)
      await check('默认分析容器日志和主机指标')
      await openCreate()
      await click('建立并诊断')
      await wait(500)
      assert.equal(createdInputs.length, 1)
      assert.equal(diagnoseInputs.length, 0)
      await check('已打开已有事件，保留原诊断和处理进度')
      await check('已有事件结论：请核对原诊断')
      await closeToast()

      scenario = 'open-false'
      await openCreate()
      await click('建立并诊断')
      await wait(600)
      assert.equal(diagnoseInputs.length, 1)
      assert.equal(diagnoseInputs[0].runDiagnosisPlaybook, false)
      await check('诊断完成，请核对证据和恢复方案')
      await check('新事件诊断完成：未发现异常')
      await closeToast()

      scenario = 'open-true'
      await openCreate()
      await js('document.querySelector("[aria-label=新建故障事件] input[type=checkbox]").click();true')
      await wait(100)
      assert.equal(await js('document.querySelector("[aria-label=新建故障事件] input[type=checkbox]").checked'), true)
      await click('建立并诊断')
      await wait(600)
      assert.equal(diagnoseInputs.length, 2)
      assert.equal(diagnoseInputs[1].runDiagnosisPlaybook, true)
      await check('容器日志分析')
      await check('部分步骤失败或跳过')
      await check('连接容量不足或下游不可达')
      await closeToast()

      scenario = 'open-fail'
      await openCreate()
      await click('建立并诊断')
      await wait(600)
      assert.equal(diagnoseInputs.length, 3)
      await check('无法连接目标主机：模拟失败')
      const body = await js('document.body.innerText')
      assert.ok(!body.includes('诊断完成，请核对证据和恢复方案'), 'failed diagnosis must not show confirm notice')
      console.log('PASS 087: default off, host check, duplicate event, log analysis, partial failure, failed diagnosis notice')
      app.exit(0)
    } catch (error) { fail(error) }
  })
})
require(join(resolve(process.argv[2] || 'out'), 'main', 'index.js'))
