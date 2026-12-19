// 从编译产物启动隔离实例，验证窗口、托盘和渲染层图标。只使用临时数据目录。
const { app, nativeImage } = require('electron')
const { mkdtempSync } = require('node:fs')
const { join } = require('node:path')
const { tmpdir } = require('node:os')
const assert = require('node:assert/strict')
const root = join(__dirname, '..')
const profile = mkdtempSync(join(tmpdir(), 'opswharf-ui-'))
app.setPath('userData', profile)
app.setPath('sessionData', profile)
app.setAppPath(root)
delete process.env.ELECTRON_RENDERER_URL
for (const key of Object.keys(process.env)) {
  if (/^(OPSWHARF_|DSH_|DEEPSEEK_|AWS_|OPS_TEST_)/.test(key)) delete process.env[key]
}
const fail = err => { console.error(err); app.exit(1) }
setTimeout(() => fail(new Error('未能在时限内启动工作台')), 25000)
app.once('browser-window-created', (_, win) => {
  win.show = () => {}
  win.webContents.once('did-finish-load', async () => {
    try {
      const execute = code => win.webContents.executeJavaScript(code)
      const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
      await wait(700)
      const icon = nativeImage.createFromPath(join(root, 'resources/icons/opswharf.256.png'))
      assert.equal(icon.getSize().width, 256)
      assert.equal(await execute('document.querySelector("aside[data-view] img")?.naturalWidth'), 1024)
      await execute('document.querySelector("button[aria-label=设置]").click()')
      await wait(400)
      assert.equal(await execute('document.querySelectorAll("aside[data-view] img, main img[src*=opswharf]").length'), 2)
      for (const [label, expected] of [['基础设施','基础设施'], ['专项运维','专项运维'], ['运维分析','诊断工作台'], ['定时任务','定时任务']]) {
        await require('./navigation.cjs').openView(execute, label)
        await wait(300)
        assert.equal(await execute('[...document.querySelectorAll("main h1")].find(e => e.getClientRects().length)?.textContent'), expected)
        assert.equal(await execute('document.querySelector("aside[data-view] img")?.naturalWidth'), 1024)
      }
      assert.equal(await execute('window.api.worker.configure(true).then(s => s.enabled)'), true)
      assert.equal(await execute('window.api.worker.configure(false).then(s => s.enabled)'), false)
      console.log('PASS: sidebar, settings, infrastructure, maintenance, insights, scheduler, native PNG, tray enable/disable')
      app.quit()
    } catch (error) { fail(error) }
  })
})
require(join(require('node:path').resolve(process.argv[2] || 'out'), 'main', 'index.js'))
