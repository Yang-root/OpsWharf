// 用 node 启动本脚本。所有 Electron 实例共享新建测试目录，不读取用户连接或启动项。
const assert = require('node:assert/strict')
const { join, resolve } = require('node:path')
const { tmpdir } = require('node:os')
const { mkdtempSync, readFileSync, writeFileSync, existsSync } = require('node:fs')
const { spawn } = require('node:child_process')
const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
async function until(fn, label) {
  for (let n = 0; n < 120; n++) {
    if (await fn()) return
    await wait(100)
  }
  throw new Error('等待超时 ' + label)
}
const get = (dir, name) => JSON.parse(readFileSync(join(dir, name + '.json'), 'utf8'))
const put = (dir, name, obj) => writeFileSync(join(dir, name + '.json'), JSON.stringify(obj))

async function test() {
  const bin = require('electron')
  const dir = mkdtempSync(join(tmpdir(), 'ops066-'))
  const built = resolve(process.argv[2] || 'out')
  const env = { ...process.env }
  for (const key of Object.keys(env)) {
    if (/^(OPSWHARF_|DSH_|DEEPSEEK_|AWS_|OPS_TEST_|ELECTRON_)/.test(key)) delete env[key]
  }
  function launch(role, ...args) {
    const child = spawn(bin, [__filename, built, dir, role, ...args], { env, windowsHide: true, stdio: 'inherit' })
    return new Promise((resolve, reject) => {
      child.once('error', reject)
      child.once('exit', code => resolve(code))
    })
  }
  assert.equal(await launch('off', '--inspection-node'), 0)
  assert.ok(!existsSync(join(dir, 'inspection-node-history.json')))
  put(dir, 'inspection-node', { version: 1, enabled: true })
  put(dir, 'worker', { enabled: false, heartbeat: new Date(Date.now() - 180000).toISOString() })
  const node = launch('node', '--inspection-node', '--attempt=0')
  await until(() => existsSync(join(dir, 'ready.json')), '节点就绪')
  assert.equal(await launch('duplicate', '--inspection-node'), 0)
  assert.equal(await launch('open'), 0)
  assert.equal(await node, 0)
  assert.deepEqual(get(dir, 'next-node'), [])
  const events = get(dir, 'inspection-node-history').events.map(e => e.kind)
  assert.equal(events.filter(e => e === 'started').length, 1)
  for (const kind of ['resumed', 'gap', 'desktop']) assert.ok(events.includes(kind), kind)
  assert.equal(await launch('ui'), 0)
  assert.deepEqual(get(dir, 'next-ui'), ['--inspection-supervisor'])
  assert.equal(await launch('supervisor', '--inspection-supervisor'), 0)
  assert.ok(get(dir, 'inspection-node-history').events.some(e => e.kind === 'restarted'))
  assert.deepEqual(get(dir, 'attempts'), ['--attempt=0', '--attempt=1'])
  assert.equal(get(dir, 'inspection-node').enabled, false)
  assert.equal(get(dir, 'inspection-node-history').events[0].kind, 'stopped')
  console.log(join(dir, 'node.png'))
  console.log('PASS 066: disabled, exclusive processes, resume, gap, desktop handoff, UI, process restart, stop')
}

function instance() {
  const { app, powerMonitor, Menu } = require('electron')
  const [, , built, dir, role] = process.argv
  const fail = err => { console.error(role, err); app.exit(1) }
  setTimeout(() => fail(new Error('实例未按时退出')), 20000)
  app.setPath('userData', dir)
  app.setPath('sessionData', dir)
  app.setAppPath(join(__dirname, '..'))
  // 测试环境模拟打包标志，只记录 relaunch 参数，由父测试进程依序拉起测试实例。
  Object.defineProperty(app, 'isPackaged', { value: true })
  app.getLoginItemSettings = () => ({ openAtLogin: false })
  app.setLoginItemSettings = () => fail(new Error('不应修改启动配置'))
  app.relaunch = options => put(dir, 'next-' + role, options.args)
  if (role === 'supervisor') {
    const attempts = []
    // 开发版 electron 启动必须附带脚本入口，保留原监督逻辑、角色、序号与退出码。
    require('node:child_process').spawn = (exe, args, options) => {
      assert.equal(exe, process.execPath)
      assert.equal(args[0], '--inspection-node')
      attempts.push(args[1])
      put(dir, 'attempts', attempts)
      const roleName = attempts.length === 1 ? 'crash' : 'stop'
      return spawn(exe, [__filename, built, dir, roleName, ...args], options)
    }
  }
  if (role === 'node' || role === 'stop' || role === 'crash') {
    const build = Menu.buildFromTemplate.bind(Menu)
    let stop
    Menu.buildFromTemplate = items => {
      stop = items.find(i => i.label === '停止并关闭独立巡检')?.click ?? stop
      return build(items)
    }
    app.whenReady().then(async () => {
      await until(() => {
        const file = join(dir, 'inspection-node-history.json')
        return existsSync(file) && get(dir, 'inspection-node-history').events.some(e => e.kind === 'started') && stop
      }, '托盘')
      await wait(400)
      if (role === 'crash') { app.exit(2); return }
      if (role === 'stop') { stop(); return }
      powerMonitor.emit('resume')
      await wait(300)
      put(dir, 'ready', true)
    }).catch(fail)
  }
  app.on('browser-window-created', (_, win) => {
    if (role !== 'ui') { fail(new Error('独立或重复实例不应创建桌面窗口')); return }
    win.show = () => {}
    win.webContents.setBackgroundThrottling(false)
    win.webContents.once('did-finish-load', async () => {
      const js = code => win.webContents.executeJavaScript(code)
      try {
        await wait(700)
        await require('./navigation.cjs').openView(js, '定时任务')
        const check = '[...document.querySelectorAll("label")].find(l=>l.textContent.includes("退出后独立巡检"))?.querySelector("input")'
        await until(() => js(check + '?.checked'), '独立开关')
        assert.ok(await js('[...document.querySelectorAll("label")].find(l=>l.textContent.includes("关闭窗口后在托盘运行")).querySelector("input").disabled'))
        await js(check + '.click()')
        await until(() => js('window.api.worker.status().then(s=>!s.independent.enabled)'), '关闭授权')
        await wait(120)
        await js(check + '.click()')
        await wait(300)
        assert.ok(await js('document.body.innerText.includes("异常退出最多重启三次")'))
        await js('[...document.querySelectorAll("button")].find(b=>b.textContent.trim()==="启用独立巡检").click()')
        await until(() => js('window.api.worker.status().then(s=>s.independent.enabled)'), '确认授权')
        await js('[...document.querySelectorAll("summary")].find(s=>s.textContent.includes("节点日志")).click()')
        await wait(200)
        assert.ok(await js('document.body.innerText.includes("系统已唤醒")'))
        win.setSize(1440, 960)
        await wait(3500)
        writeFileSync(join(dir, 'node.png'), (await win.webContents.capturePage()).toPNG())
        app.quit()
      } catch (error) { fail(error) }
    })
  })
  require(join(built, 'main', 'index.js'))
}

if (process.versions.electron) instance()
else test().catch(error => { console.error(error); process.exitCode = 1 })
