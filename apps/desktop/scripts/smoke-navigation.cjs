// 使用临时配置和虚构的 IPC 数据，验证已构建工作台的导航行为。
const { app, ipcMain } = require('electron')
const { mkdtempSync, writeFileSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join, resolve } = require('node:path')
const assert = require('node:assert/strict')
const { openView } = require('./navigation.cjs')
const profile = mkdtempSync(join(tmpdir(), 'ops083-'))
app.setPath('userData', profile)
app.setPath('sessionData', profile)
app.setAppPath(join(__dirname, '..'))
for (const key of Object.keys(process.env)) {
  if (/^(OPSWHARF_|DSH_|DEEPSEEK_|AWS_|OPS_TEST_|ELECTRON_RENDERER_URL)/.test(key)) delete process.env[key]
}
const at = new Date().toISOString()
const db = { id:'db', name:'隔离测试库', type:'mysql', env:'test', host:'localhost', port:3306, updatedAt:at }
const host = { id:'h', name:'测试主机', type:'ssh', env:'test', host:'localhost', port:22, updatedAt:at }
const manuals = ['running','needs-review'].map((status,i) => ({
  id:'manual-' + i, runbookId:'book', runbookName:['检查磁盘','复核服务状态'][i], runbookVersion:1,
  connectionName:host.name, connectionId:host.id, status, steps:[], startedAt:at
}))
const flows = ['succeeded','failed'].map((status,i) => ({
  id:'flow-' + i, mode:'release', sshId:host.id, project:['inventory','shop'][i], targets:[host],
  steps:[{kind:'containers',status,attempts:1,summary:'核验记录 ' + i}],
  status, createdAt:at, updatedAt:at, source:'user'
}))
let unavailable = false
const errors = []
const handle = ipcMain.handle.bind(ipcMain)
const sshConnections = []
const overrides = {
  'ssh:connect': (_,input) => {
    sshConnections.push(input.connectionId)
    return {sessionId:'mock-session', sftpAvailable:false}
  },
  'ssh:resize': () => {},
  'ssh:metrics': () => null,
  'runbooks:runs': () => {
    if (unavailable) throw Error('083 预期的单源读取异常')
    return manuals
  }, 'connections:list': () => [db,host], 'workflow:list': () => flows
}
ipcMain.handle = (name, listener) => handle(name, overrides[name] ??
  (/^(workflow:|runbooks:(run|review)$|deploy:(start|execute)|ssh:|query:execute)/.test(name)
    ? () => { errors.push(name); throw Error(name) } : listener))
const views = {
  工作台:'workbench', 仪表盘:'dashboard', 趋势:'trends', 巡检中心:'inspection', 交接班:'handover',
  存储治理:'storage', 基础设施:'infra', 专项运维:'maintenance', 运维分析:'insights',
  诊断剧本:'diagnosis', 故障处理:'fault', 处理手册:'runbooks', 发布中心:'releases',
  知识库:'knowledge', 定时任务:'scheduled', 告警与通知:'alerts', 设置:'settings'
}
const wait = ms => new Promise(r => setTimeout(r,ms))
const fail = e => { console.error(e); app.exit(1) }
setTimeout(() => fail(Error('导航走查超时')),45000)
app.once('browser-window-created', (_,win) => {
  win.show = () => {}
  const wc = win.webContents
  wc.setBackgroundThrottling(false)
  wc.on('console-message', details => {
    if (details.level === 'error') errors.push(details.message)
  })
  wc.once('did-finish-load', async () => {
    const js = code => wc.executeJavaScript(code)
    const select = selector => 'document.querySelector(' + JSON.stringify(selector) + ')'
    async function check(code) {
      for (let i=0; i<50; i++) {
        if (await js('Boolean(' + code + ')')) return
        await wait(40)
      }
      throw Error(code)
    }
    async function click(selector) {
      await check(select(selector))
      await js(select(selector) + '.click()')
      await wait(90)
    }
    async function key(key, ctrlKey=false) {
      await js(`document.activeElement.dispatchEvent(new KeyboardEvent("keydown",
        {key:${JSON.stringify(key)},ctrlKey:${ctrlKey},bubbles:true,cancelable:true}))`)
      await wait(80)
    }
    async function command(label) {
      await key('k',true)
      const input = select('[aria-label="搜索连接或操作"]')
      await check(input + ' === document.activeElement')
      await js(`Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(${input},${JSON.stringify(label)});
        ${input}.dispatchEvent(new Event('input',{bubbles:true}))`)
      await wait(80)
      await key('Enter')
    }
    try {
      win.setSize(1340,860)
      await check('document.querySelectorAll("nav [data-group]").length === 8')
      await check('document.querySelectorAll("main [data-continue]").length === 3')
      await click('[data-group="自动化"]')
      await key('ArrowDown')
      assert.equal(await js('document.activeElement.dataset.entry'),'scheduled')
      await key('Escape')
      assert.equal(await js('document.activeElement.dataset.group'),'自动化')
      await click('main [data-continue="manual-1"]')
      await check(select('[data-run-detail="manual-1"]'))
      await click('[data-group="AI 工作台"]')
      await click('nav [data-continue="flow-1"]')
      await check('document.body.innerText.includes("核验记录 1")')
      await click('[data-group="AI 工作台"]')
      await check(select('nav [data-continue="manual-1"]'))
      manuals.pop()
      await click('nav [data-continue="manual-1"]')
      await check('document.body.innerText.includes("该手册记录已不可用")')
      assert.equal(await js('document.querySelector("[data-run-detail]")'),null)
      await click('[data-group="AI 工作台"]')
      await check(select('nav [data-continue="flow-1"]'))
      const original = flows.pop()
      await click('nav [data-continue="flow-1"]')
      await check('document.body.innerText.includes("指定任务已不可用")')
      assert.equal(await js('document.body.innerText.includes("核验记录 0")'),false)
      flows.push(original)
      unavailable = true
      await click('[data-group="AI 工作台"]')
      await check('document.body.innerText.includes("任务记录读取不完整")')
      await check(select('nav [data-continue="flow-1"]'))
      unavailable = false
      await click('nav [aria-label="刷新待处理任务"]')
      await check(select('nav [data-continue="manual-0"]'))
      await key('Escape')
      console.log('PASS 083: keyboard, exact manual and workflow, missing record')
      for (const [label,id] of Object.entries(views)) {
        await openView(js,label)
        await check(select('nav[data-view="' + id + '"]'))
        await check('[...document.querySelectorAll("main")].some(el => el.offsetWidth && el.innerText.trim())')
      }
      await openView(js,'服务拓扑')
      await check(select('[aria-label="服务拓扑管理"]'))
      await command('资源依赖')
      await check('[...document.querySelectorAll("button[aria-pressed=true]")].some(el => el.innerText.includes("资源依赖"))')
      await click('[aria-label="切换到经典导航"]')
      for (const label of Object.keys(views)) await check(select('nav [aria-label="' + label + '"]'))
      assert.equal(await js('JSON.parse(localStorage.getItem("ops.layout.v1")).state.classicNav'),true)
      await openView(js,'工作台')
      await click('[aria-label="切换到分组导航"]')
      await click('[data-group="资源中心"]')
      if (process.argv.includes('--preview')) {
        await wc.capturePage()
        await wait(350)
        writeFileSync(join(resolve(process.argv[2]),'navigation.png'),(await wc.capturePage()).toPNG())
      }
      await key('Escape')
      console.log('PASS 083: 16 views, settings, topology, dependencies, palette and classic mode')
      await command('隔离测试库')
      await check(select('[role="tabpanel"][id^="workspace-panel-"]'))
      await js('window.originalPanel = document.querySelector(\'[role="tabpanel"][id^="workspace-panel-"]\'); true')
      win.setSize(1100,780)
      await openView(js,'打开 AI 助手')
      await check('document.querySelector("[aria-label=搜索连接]").offsetWidth === 0')
      await js('[...document.querySelectorAll("button")].find(b => b.innerText.trim()==="Agent").click()')
      await check('document.querySelector("[data-task-scope]")?.offsetWidth')
      const scopeButton = async name => {
        await js(`[...document.querySelectorAll("[data-task-scope] button")].find(b => b.innerText.trim() === ${JSON.stringify(name)}).click()`)
        await wait(100)
      }
      await scopeButton('选择范围')
      await click('[data-target-id="h"]')
      await scopeButton('应用范围')
      const chosen = 'document.querySelector("[data-task-scope]")?.innerText.includes("测试主机")'
      await check(chosen)
      await openView(js,'定时任务')
      await click('[data-group="终端与数据"]')
      await check('window.originalPanel.isConnected && window.originalPanel.offsetWidth && document.querySelector("[data-task-scope]")?.offsetWidth')
      await check(chosen)
      await openView(js,'连接管理')
      await check('document.querySelector("[aria-label=搜索连接]").offsetWidth')
      await openView(js,'打开 AI 助手')
      await check(chosen)
      await command('测试主机')
      const sshReady = 'document.querySelector("[aria-label=主机监控]:enabled")?.offsetWidth'
      await check(sshReady)
      await openView(js,'告警与通知')
      await check(select('nav[data-view="alerts"]'))
      await click('[data-group="终端与数据"]')
      await check(sshReady)
      await check('window.originalPanel.isConnected')
      await check(chosen)
      assert.deepEqual(sshConnections,['h'])
      assert.deepEqual(errors,[])
      console.log('PASS 083: narrow layout, SQL and mock SSH retained, scope visible, no execution')
      app.exit(0)
    } catch (err) {
      console.error(errors, await js('document.body.innerText.slice(0,350)'))
      fail(err)
    }
  })
})
require(join(resolve(process.argv[2]), 'main', 'index.js'))
