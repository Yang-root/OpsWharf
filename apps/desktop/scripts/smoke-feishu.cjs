// 067 临时用户目录，使用真正的 IPC 和系统加密，所有 fetch 在进程内截断。
const { app } = require('electron')
const assert = require('node:assert/strict')
const { mkdtempSync, writeFileSync, readFileSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join, resolve } = require('node:path')
const profile = mkdtempSync(join(tmpdir(), 'opswharf-067-'))
app.setPath('userData', profile)
app.setPath('sessionData', profile)
app.setAppPath(join(__dirname, '..'))
for (const key of Object.keys(process.env)) {
  if (/^(OPSWHARF_|DSH_|DEEPSEEK_|AWS_|OPS_TEST_|ELECTRON_RENDERER_URL)/.test(key)) delete process.env[key]
}
const url = 'https://open.feishu.cn/open-apis/bot/v2/hook/offline-mock-only'
const secret = 'offline-fake-secret'
const requests = []
Object.defineProperty(globalThis, 'fetch', { writable: false, configurable: false, value: async (target, init) => {
  if (target !== url) throw new Error('Network disabled')
  requests.push(JSON.parse(init.body))
  return Response.json({ code: 0 })
}})
const fail = error => { console.error(error); app.exit(1) }
setTimeout(() => fail(new Error('UI timeout')), 30000)
app.once('browser-window-created', (_, win) => {
  win.show = () => {}
  win.webContents.setBackgroundThrottling(false)
  win.webContents.once('did-finish-load', async () => {
    const js = code => win.webContents.executeJavaScript(code)
    const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
    async function click(label, tag = 'button') {
      const ok = await js('!![...document.querySelectorAll("' + tag + '")].find(b => b.textContent.trim()==="' + label + '" && b.getClientRects().length && (b.click(), true))')
      assert.ok(ok, label + ' missing: ' + (await js('document.body.innerText')).slice(-540))
      await wait(250)
    }
    async function check(text) {
      const body = await js('document.body.innerText')
      assert.ok(body.includes(text), text + ' missing: ' + body.slice(-650))
    }
    try {
      win.setSize(1440, 960)
      await wait(900)
      await require('./navigation.cjs').openView(js, '告警与通知')
      await wait(400)
      await click('飞书通知')
      await check('未配置')
      await check('测试消息预览')
      await js('window.panel = document.querySelector("[aria-label=飞书群机器人]");true')
      assert.equal(await js('[...panel.querySelectorAll("input")].slice(-2).every(e=>!e.checked)'), true)
      await js('Array.from(panel.querySelectorAll("input[type=password]")).forEach((e,i)=>{Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(e,['+JSON.stringify(url)+','+JSON.stringify(secret)+'][i]);e.dispatchEvent(new Event("input",{bubbles:true}))})')
      await click('启用自动推送','label')
      await click('允许独立巡检节点推送','label')
      await click('定时巡检摘要','label')
      await click('故障处理结果','label')
      await click('保存设置')
      await check('退出工作台后，独立巡检节点也可推送')
      await click('确认启用')
      await check('推送中')
      assert.equal(requests.length, 0)
      assert.equal(await js('[...panel.querySelectorAll("input[type=password]")].every(e=>!e.value)'), true)
      assert.doesNotMatch(readFileSync(join(profile,'feishu-v1.sqlite')).toString(), /offline-fake|offline-mock/)
      await click('发送测试')
      await check('发送一条测试消息')
      assert.equal(requests.length, 0)
      await click('确认发送')
      await check('飞书已接收')
      assert.equal(requests.length, 1)
      assert.equal(requests[0].content.text, await js('(async()=>(await window.api.feishu.state()).state.preview)()'))
      assert.ok(requests[0].sign)
      await js('const sel=panel.querySelectorAll("select")[1];sel.value="60";sel.dispatchEvent(new Event("change",{bubbles:true}))')
      await click('保存设置')
      await click('确认启用')
      await check('静默中')
      await click('刷新记录')
      if (process.argv.includes('--preview')) {
        await wait(3600)
        const file = join(profile, 'feishu.png')
        writeFileSync(file, (await win.webContents.capturePage()).toPNG())
        console.log(file)
      }
      await click('清除配置')
      await check('无法撤回')
      await click('确认清除')
      await check('未配置')
      await check('暂无投递记录')
      assert.equal(requests.length, 1)
      console.log('PASS 067: off, save, encrypt, preview, confirmation, mocked test, mute, history, clear')
      app.exit(0)
    } catch (error) { fail(error) }
  })
})
require(join(resolve(process.argv[2] || 'out'), 'main', 'index.js'))
