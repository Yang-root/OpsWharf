// 仅模拟 IPC。没有实际 SSH、发布或部署请求。
const { app, ipcMain } = require('electron')
const { join, resolve } = require('node:path')
const assert = require('node:assert/strict')
const profile = require('node:fs').mkdtempSync(join(require('node:os').tmpdir(), 'ops096-'))
app.setPath('userData', profile)
app.setPath('sessionData', profile)
app.setAppPath(join(__dirname,'..'))
for (const key of Object.keys(process.env)) {
  if (/^(OPSWHARF_|DSH_|DEEPSEEK_|AWS_|OPS_TEST_|ELECTRON_RENDERER_URL)/.test(key)) delete process.env[key]
}
const host = { id:'h',name:'测试主机',type:'ssh',env:'test',host:'mock.invalid',port:22,updatedAt:'2026-01-01' }
const deploy = {
  connectionId:'h',connectionName:host.name,env:'test',project:'shop',version:3,previewId:'d',
  contentHash:'d'.repeat(64),expiresAt:new Date(Date.now()+60000).toISOString(),composeContent:'services: {}',
  health:{type:'compose',windowMs:60000,intervalMs:3000},timeoutMs:300000,
  images:['demo:v2'],ports:['8090'],envKeys:['PORT'],warnings:['模拟风险']
}
let submitted = 0, docker = 0, releaseDelay
const handlers = {
  'connections:list': () => [host],
  'ssh:connect': () => ({sessionId:'mock',sftpAvailable:false}),
  'ssh:resize': () => {}, 'ssh:metrics': () => null, 'ssh:metricsHistory': () => ({samples:[]}),
  'docker:overview': () => ({ containers:[],projects:[],version:'1' }),
  'deploy:list': () => [],
  'deploy:prepare': (_,input) => { assert.equal(input.project,'shop'); return deploy },
  'deploy:execute': (_,input) => { assert.equal(input.previewId,'d'); docker++; return {deployId:'id'} },
  'deploy:detail': () => ({id:'id',steps:[],logs:'',status:'succeeded'}),
  'releases:applications': () => [{id:'a',name:'商城',connectionId:'h',env:'test',project:'shop',health:deploy.health,tagPatterns:[]}],
  'releases:prepare': (_,input) => {
    const result = {...deploy,previewId:'r',deployPreview:deploy,applicationId:'a',applicationName:'商城',
      imageTag:input.imageTag,artifactChecks:[]}
    if (input.imageTag === 'v1') return new Promise(done => { releaseDelay = () => done(result) })
    return result
  },
  'releases:execute': (_,input) => {
    assert.equal(input.previewId,'r')
    submitted++
    throw Error('模拟提交后断开')
  }
}
const handle = ipcMain.handle.bind(ipcMain)
ipcMain.handle = (name,listener) => handle(name, handlers[name] ??
  (/^releases:(tickets|list|promotionTargets|batchList|freezeWindows)$/.test(name) ? () => [] :
    /^(ssh|releases|deploy|docker):/.test(name) ? () => { throw Error(name) } : listener))
const fail = error => { console.error(error); app.exit(1) }
setTimeout(() => fail(Error('timeout')),22000)
app.once('browser-window-created',(_,win) => {
  win.show = () => {}
  win.webContents.setBackgroundThrottling(false)
  win.webContents.once('did-finish-load',async () => {
    const js = code => win.webContents.executeJavaScript(code)
    const wait = ms => new Promise(done => setTimeout(done,ms))
    const key = async (key,ctrlKey=false) => {
      await js(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'${key}',ctrlKey:${ctrlKey},bubbles:true,cancelable:true}))`)
      await wait(200)
    }
    const input = async (selector,value) => {
      await js(`(() => {
        const el = document.querySelector('${selector}')
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,'${value}')
        el.dispatchEvent(new Event('input',{bubbles:true}))
      })()`)
      await wait(130)
    }
    const click = async (label, twice=false) => {
      const found = await js(`(() => {
        const b = [...document.querySelectorAll('button')].find(b =>
          b.textContent.trim().startsWith('${label}') && b.getClientRects().length && !b.disabled)
        if (!b) return false
        b.click()
        if (${twice}) b.click()
        return true
      })()`)
      assert.ok(found,label)
      await wait(270)
    }
    const fields = () => js('document.querySelector("[data-change-preview]")?.innerText')
    try {
      await wait(750)
      await require('./navigation.cjs').openView(js,'发布中心')
      await wait(350)
      const tag = '[aria-label="镜像 tag"]'
      await input(tag,'v1')
      await click('预检')
      await input(tag,'v2')
      releaseDelay()
      await wait(220)
      assert.equal(await fields(),undefined)
      await click('预检')
      const expected = await fields()
      assert.match(expected,/模拟风险/)
      await input(tag,'v3')
      assert.equal(await fields(),undefined)
      assert.equal(submitted,0)
      await input(tag,'v2')
      await click('预检')
      await click('确认发布',true)
      assert.equal(submitted,1)
      assert.equal(await fields(),undefined)
      assert.match(await js('document.body.innerText'),/请先核对发布记录/)
      await require('./navigation.cjs').openView(js,'工作台')
      await wait(350)
      await key('k',true)
      await input('[aria-label="搜索连接或操作"]','测试主机')
      await key('Enter')
      await wait(550)
      await click('Docker')
      await click('部署向导')
      await input('[placeholder="例如 shop"]','shop')
      await click('预览并部署')
      assert.equal(await fields(),expected)
      await click('确认部署',true)
      assert.equal(docker,1)
      console.log('PASS 096: matching fields, stale preview, edit, double click and disconnect')
      app.exit(0)
    } catch(error) {
      console.error(await js('document.body.innerText.slice(-480)'))
      fail(error)
    }
  })
})
require(join(resolve(process.argv[2]),'main','index.js'))
