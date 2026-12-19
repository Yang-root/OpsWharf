// 088 事件中心动态取证分析展示走查。隔离应用数据并替换事件 IPC，禁止访问真实主机或容器。
const { app, ipcMain } = require('electron')
const assert = require('node:assert/strict')
const { mkdtempSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join, resolve } = require('node:path')
const profile = mkdtempSync(join(tmpdir(), 'opswharf-088-'))
app.setPath('userData', profile)
app.setPath('sessionData', profile)
app.setAppPath(join(__dirname, '..'))
for (const key of Object.keys(process.env)) {
  if (/^(OPSWHARF_|DSH_|DEEPSEEK_|AWS_|OPS_TEST_|ELECTRON_RENDERER_URL)/.test(key)) delete process.env[key]
}
const host = { id: 'test', name: '隔离测试主机', type: 'ssh', env: 'test', host: 'node.invalid', port: 22 }
const now = Date.now()
const logAnalysis = {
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
const hostCheck = {
  steps: [
    { title: '主机资源指标', status: 'ok', summary: '负载 0.10' },
    { title: '系统日志尾部', status: 'error', summary: '执行失败', error: '读取日志权限不足' },
    { title: '认证日志尾部', status: 'skipped', summary: '缺少可用日志' }
  ],
  findings: [{ severity: 'warning', title: '主机内存使用率偏高' }]
}
const newReport = {
  startedAt: now - 5000, finishedAt: now, stop: 'complete',
  steps: [
    { kind: 'host', connectionId: 'test', at: now - 4000, reason: '先检查主机资源是否达到警戒值', status: 'ok', summary: '内存使用率 95% · 磁盘使用率 30% · 每核负载 2' },
    { kind: 'systemLog', connectionId: 'test', at: now - 3000, reason: '主机资源达到警戒值，核对系统错误', status: 'signal', summary: '最近 2 行，错误关键词 1 行，超时关键词 0 行' },
    { kind: 'docker', connectionId: 'test', at: now - 2000, reason: '服务异常，检查实例状态', status: 'signal', summary: '共 3 个容器，异常 1 个' },
    { kind: 'containerLog', connectionId: 'test', at: now - 1000, reason: '抽查一个异常容器的日志尾部', status: 'signal', summary: '最近 200 行，错误关键词 2 行，超时关键词 2 行', logAnalysis }
  ],
  hypotheses: ['内存使用率达到警戒值，内存压力可能拖慢请求。'],
  gaps: ['当前窗口未命中错误模式，不能仅凭无错误样本推定服务健康。'],
  next: ['核对进程常驻内存、缓存和交换区变化。'],
  hostCheck
}
const oldReport = {
  startedAt: now - 9000, finishedAt: now - 8000, stop: 'complete',
  steps: [{ kind: 'host', connectionId: 'test', at: now - 8500, reason: '先检查主机资源是否达到警戒值', status: 'ok', summary: '内存使用率 20% · 磁盘使用率 30% · 每核负载 0.1' }],
  hypotheses: [], gaps: ['现有采样暂不能确定原因，单次检查不能证明服务正常。'], next: ['核对受影响服务、告警时段和采集权限，按需补查缺失证据。']
}
const plan = { label: '采集主机资源、数据库容量', blocked: '', retryAt: 0 }
const base = {
  source: 'local', observation: 'threshold', startsAt: now - 600000, lastAt: now - 60000,
  status: 'claimed', owner: '小林', connectionId: 'test', resource: '隔离测试主机',
  evidence: ['2026-12-18T11:59:00.000Z · 只读诊断 · 未达诊断阈值'], timeline: [],
  severity: 'warning', fingerprint: 'rule', instance: '', env: 'test'
}
const connections = [{ id: host.id, name: host.name, env: host.env, type: host.type }]
const current = {
  ...base, id: 'incident-new', version: 1, title: '主机内存使用率告警',
  plan, sourceCurrent: false, connections, related: [], lastInvestigation: newReport
}
const legacy = {
  ...base, id: 'incident-old', version: 1, title: '旧版取证报告事件',
  plan, sourceCurrent: false, connections, related: [], lastInvestigation: oldReport
}
const items = [current, legacy].map(({ plan: _plan, sourceCurrent: _current, connections: _connections, related: _related, lastInvestigation: _report, ...rest }) => rest)
const handlers = {
  'connections:list': () => [host],
  'incidents:state': () => ({
    ok: true, data: {
      version: 1, address: '', enabled: false, hasToken: false, lastSuccess: now,
      error: '', since: now - 86400000, gap: false, localError: ''
    }
  }),
  'incidents:list': () => ({ ok: true, data: { items, total: items.length } }),
  'incidents:detail': (_, id) => ({ ok: true, data: id === legacy.id ? legacy : current }),
  'incidents:topology': () => ({ ok: true, data: { token: 'token', connections: [], applications: [], routes: [] } })
}
const handle = ipcMain.handle.bind(ipcMain)
ipcMain.handle = (name, listener) => handle(name, handlers[name] ??
  (/^incidents:/.test(name) ? () => ({ ok: false, error: '隔离模式已禁用该动作' }) : listener))
const fail = error => { console.error(error); app.exit(1) }
setTimeout(() => fail(new Error('UI timeout')), 40000)
app.once('browser-window-created', (_, win) => {
  win.show = () => {}
  win.webContents.setBackgroundThrottling(false)
  win.webContents.once('did-finish-load', async () => {
    const js = code => win.webContents.executeJavaScript(code)
    const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
    async function click(label) {
      const ok = await js('!![...document.querySelectorAll("button")].find(b => b.textContent.trim()' +
        '.includes(' + JSON.stringify(label) + ') && b.getClientRects().length && (b.click(), true))')
      assert.ok(ok, label + ' missing: ' + (await js('document.body.innerText')).slice(-540))
      await wait(280)
    }
    async function check(text) {
      const body = await js('document.body.innerText')
      assert.ok(body.includes(text), text + ' missing: ' + body.slice(-650))
    }
    async function exists(selector) {
      return js('Boolean(document.querySelector(' + JSON.stringify(selector) + '))')
    }
    try {
      win.setSize(1440, 1000)
      await wait(800)
      await require('./navigation.cjs').openView(js, '告警与通知')
      await wait(400)
      await click('事件中心')
      await wait(350)
      await click('主机内存使用率告警')
      await wait(350)
      assert.equal(await exists('[aria-label="容器日志分析"]'), false)
      await click('查看取证')
      await wait(350)
      assert.equal(await exists('[aria-label="本次主机排查"]'), true)
      assert.equal(await exists('[aria-label="容器日志分析"]'), true)
      await check('部分步骤失败或跳过')
      await check('读取日志权限不足')
      await check('复用本次连接与主机采样')
      await check('主机内存使用率偏高')
      await check('覆盖 ')
      await check('最近 5 分钟 · 1 条')
      await check('此前 5 分钟 · 2 条')
      await check('窗口外 1 条')
      await check('无法解析 1 行')
      await check('样本已截断')
      await check('无错误样本不推定服务健康')
      await check('连接容量不足或下游不可达')
      await check('缺少比较基线')

      await click('旧版取证报告事件')
      await wait(350)
      assert.equal(await exists('[aria-label="本次主机排查"]'), false)
      assert.equal(await exists('[aria-label="容器日志分析"]'), false)
      await click('查看取证')
      await wait(350)
      await check('内存使用率 20% · 磁盘使用率 30%')
      await check('现有采样暂不能确定原因')
      assert.equal(await exists('[aria-label="本次主机排查"]'), false)
      assert.equal(await exists('[aria-label="容器日志分析"]'), false)
      console.log('PASS 088: incident investigation host check, log analysis, partial failure, legacy report')
      app.exit(0)
    } catch (error) { fail(error) }
  })
})
require(join(resolve(process.argv[2] || 'out'), 'main', 'index.js'))
