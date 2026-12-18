// 089 事件根因分析复用动态取证证据走查。使用隔离用户目录、本地事件库与真实只读分析服务，不接触目标主机。
const { app } = require('electron')
const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const { mkdtempSync, writeFileSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join, resolve } = require('node:path')
const { DatabaseSync } = require('node:sqlite')
const profile = mkdtempSync(join(tmpdir(), 'opswharf-089-'))
app.setPath('userData', profile)
app.setPath('sessionData', profile)
app.setAppPath(join(__dirname, '..'))
for (const key of Object.keys(process.env)) {
  if (/^(OPSWHARF_|DSH_|DEEPSEEK_|AWS_|OPS_TEST_|ELECTRON_RENDERER_URL)/.test(key)) delete process.env[key]
}
const now = Date.now()
const connection = {
  id: 'node-089', name: '隔离测试主机', type: 'ssh', env: 'test',
  host: 'node.invalid', port: 22, updatedAt: '2026-12-18T10:00:00.000Z'
}
writeFileSync(join(profile, 'connections.json'), JSON.stringify({ version: 1, connections: [connection] }))
const binding = createHash('sha256')
  .update(JSON.stringify([connection.id, connection.env, connection.host, connection.port, connection.updatedAt]))
  .digest('hex')
const base = {
  origin: 'current', version: 1, status: 'open', source: 'local', observation: 'threshold',
  severity: 'warning', instance: '', env: 'test', fingerprint: 'rule', evidence: [], timeline: [], owner: '',
  binding, connectionId: '', resource: '', startsAt: now - 600000
}
const freshReport = {
  topology: { id: 'private-topology-id', revision: 'private-revision', name: 'private-topology-name' },
  startedAt: now - 5000, finishedAt: now, stop: 'complete',
  steps: [
    { kind: 'host', connectionId: 'node-089', at: now - 4000, reason: 'private-reason',
      status: 'signal', summary: '内存使用率 95% · 磁盘使用率 30% · 每核负载 2' },
    { kind: 'systemLog', connectionId: 'node-089', at: now - 3500, reason: 'private-reason',
      status: 'signal', summary: '最近 2 行，错误关键词 1 行，超时关键词 0 行' },
    { kind: 'docker', connectionId: 'node-089', at: now - 3000, reason: 'private-reason',
      status: 'missing', summary: '未获得有效数据，请核对连接' },
    { kind: 'containerLog', connectionId: 'node-089', at: now - 2000, reason: 'private-reason',
      status: 'signal', summary: '最近 200 行，错误关键词 2 行，超时关键词 2 行',
      logAnalysis: {
        start: new Date(now - 600000).toISOString(), middle: new Date(now - 300000).toISOString(),
        end: new Date(now).toISOString(), current: 1, previous: 2, outside: 1, skippedLines: 1, truncated: true,
        context: {
          facts: ['错误模式 · 样本第 4 行 · 本期 1 次 · 上期 2 次'],
          candidates: [{
            cause: '连接容量不足或下游不可达', support: '第 4 行模式在当前窗口出现 1 次',
            counter: '日志只能确认出现错误字样，还需核实请求结果与依赖状态。',
            next: '对照同时间段客户端连接池和数据库活动会话。'
          }],
          gaps: ['缺少比较基线。'], references: ['private-reference']
        }
      } }
  ],
  hypotheses: ['内存使用率达到警戒值，内存压力可能拖慢请求。'],
  gaps: ['取证结论仍需复核。'],
  next: ['核对进程常驻内存、缓存和交换区变化。'],
  hostCheck: {
    steps: [
      { title: '主机资源指标', status: 'ok', summary: 'private-host-step' },
      { title: '系统日志尾部', status: 'error', summary: '执行失败', error: 'private-host-error' },
      { title: '认证日志尾部', status: 'skipped', summary: '缺少可用日志' }
    ],
    findings: [{ severity: 'warning', title: '主机内存使用率偏高' }]
  }
}
const legacyReport = {
  startedAt: now - 9000, finishedAt: now - 8000, stop: 'complete',
  steps: [{ kind: 'host', connectionId: 'node-089', at: now - 8500, reason: '先检查主机资源是否达到警戒值',
    status: 'signal', summary: '内存使用率 20% · 磁盘使用率 30% · 每核负载 0.1' }],
  hypotheses: ['内存使用率达到警戒值，内存压力可能拖慢请求。'], gaps: [], next: ['核对进程常驻内存。']
}
const events = [
  { ...base, id: 'incident-fresh', key: 'incident-fresh', title: '取证证据分析事件', lastAt: now, lastInvestigation: freshReport },
  { ...base, id: 'incident-legacy', key: 'incident-legacy', title: '旧版取证分析事件', lastAt: now - 8000, lastInvestigation: legacyReport },
  { ...base, id: 'incident-plain', key: 'incident-plain', title: '无取证分析事件', lastAt: now - 16000 }
]
const db = new DatabaseSync(join(profile, 'incidents-v1.sqlite'))
db.exec(`CREATE TABLE config(id INTEGER PRIMARY KEY, data TEXT NOT NULL);
  CREATE TABLE events(id TEXT PRIMARY KEY, key TEXT NOT NULL, data TEXT NOT NULL);
  CREATE TABLE mapping(key TEXT PRIMARY KEY, binding TEXT NOT NULL);
  CREATE TABLE service_topology(id TEXT PRIMARY KEY, revision TEXT NOT NULL, data TEXT NOT NULL);
  CREATE TABLE service_health(id TEXT PRIMARY KEY REFERENCES service_topology(id) ON DELETE CASCADE,
    revision TEXT NOT NULL, attempted INTEGER NOT NULL, sample TEXT);`)
db.prepare('INSERT INTO config VALUES(1,?)').run(JSON.stringify({
  version: 1, address: '', enabled: false, encrypted: '', origin: '', since: now - 86400000,
  lastSuccess: 0, error: '', localError: '', gap: false, seen: []
}))
for (const item of events) db.prepare('INSERT INTO events VALUES(?,?,?)').run(item.id, item.key, JSON.stringify(item))
db.close()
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
    async function waitFor(selector) {
      for (let i = 0; i < 60; i++) {
        if (await js('!!document.querySelector(' + JSON.stringify(selector) + ')')) return
        await wait(100)
      }
      throw new Error(selector + ' timeout')
    }
    async function analysisText() {
      return js('document.querySelector("[data-analysis]")?.innerText ?? ""')
    }
    try {
      win.setSize(1440, 1000)
      await wait(800)
      await require('./navigation.cjs').openView(js, '告警与通知')
      await wait(400)
      await click('事件中心')
      await wait(350)

      await click('取证证据分析事件')
      await wait(500)
      await check('只读本地记录与最近取证')
      await click('分析原因')
      await waitFor('[data-analysis]')
      await wait(250)
      await check('最近动态取证')
      await check('动态取证步骤 · 主机资源 · 有线索 · 内存使用率 95%')
      await check('主机排查 · 共 3 步')
      await check('主机排查发现 · 警告 · 主机内存使用率偏高')
      await check('主机排查有 2 步失败或跳过，结论不完整。')
      await check('容器日志两窗口分析')
      await check('最近 5 分钟 1 条')
      await check('此前 5 分钟 2 条')
      await check('容器日志：缺少比较基线。')
      await check('连接容量不足或下游不可达')
      await check('动态取证：取证结论仍需复核。')
      assert.doesNotMatch(await analysisText(), /private-topology|private-reason|private-host-error|private-host-step|private-reference/)

      await click('旧版取证分析事件')
      await wait(500)
      await check('只读本地记录与最近取证')
      await click('分析原因')
      await waitFor('[data-analysis]')
      await wait(250)
      await check('动态取证步骤 · 主机资源 · 有线索 · 内存使用率 20%')
      await check('核对进程常驻内存')
      assert.doesNotMatch(await analysisText(), /主机排查|容器日志两窗口分析/)

      await click('无取证分析事件')
      await wait(500)
      assert.equal(await js('document.body.innerText.includes("只读本地记录与最近取证")'), false)
      await check('只读本地记录')
      await click('分析原因')
      await waitFor('[data-analysis]')
      await wait(250)
      assert.doesNotMatch(await analysisText(), /动态取证|主机排查|容器日志两窗口分析/)
      console.log('PASS 089: incident root cause analysis reuses latest investigation evidence, legacy and plain events')
      app.exit(0)
    } catch (error) { fail(error) }
  })
})
require(join(resolve(process.argv[2] || 'out'), 'main', 'index.js'))
