const {spawnSync} = require('node:child_process')
const {join,resolve} = require('node:path')
const {mkdtempSync} = require('node:fs')
const {tmpdir} = require('node:os')
const {openView} = require('./navigation.cjs')

if (!process.versions.electron) {
  const run = (bin,args) => {
    const r = spawnSync(bin,args,{ cwd:join(__dirname,'..'), windowsHide:true, stdio:'inherit' })
    if (r.error) throw r.error
    if (r.status !== 0) process.exit(r.status || 1)
  }
  run(process.execPath,['node_modules/vitest/vitest.mjs','run','--maxWorkers=3',
    'module-bridge.test.ts','task-scope.test.ts','cross-module.test.ts','governance.model.test.ts',
    'scheduler.recovery.test.ts','scheduled-task.model.test.ts','runbook.service.test.ts','workflow.engine.test.ts',
    'connection-consistency.test.ts','release.service.test.ts','infra.test.ts','infra.s3.test.ts',
    'src/main/ai/mcp/registry.test.ts','src/main/ai/mcp/tool-contract.test.ts'])
  if (process.argv[2]) run(require('electron'),[__filename,resolve(process.argv[2])])
} else {
  const {app,ipcMain} = require('electron')
  const profile = mkdtempSync(join(tmpdir(),'ops110-'))
  app.setPath('userData',profile)
  app.setPath('sessionData',profile)
  app.setAppPath(join(__dirname,'..'))
  for (const k of Object.keys(process.env)) {
    if (/^(OPSWHARF_|KUBECONFIG|DSH_|DEEPSEEK_|AWS_|OPS_TEST_|ELECTRON_RENDERER_URL)/.test(k)) delete process.env[k]
  }
  const host = { id:'host', name:'模拟 SSH', host:'example.invalid',port:22,username:'ops',env:'test',
    type:'ssh',updatedAt:'v1',createdAt:'v1',group:'',database:'',readonly:true,hasSecret:false,hasPrivateKey:false }
  const handle = ipcMain.handle.bind(ipcMain)
  const overrides = {
    'connections:list':()=>[host],
    'ai:status':()=>({state:'ready',configured:true,imageInput:false,provider:'deepseek-official',model:'模拟',error:null}),
    'ai:start':()=>({sessionId:'mock-agent',copilotSessionId:'mock-copilot'}),
    'ai:models':()=>({providers:[],active:null,presets:[],imageInput:false,error:null})
  }
  ipcMain.handle = (key,fn) => handle(key,overrides[key] ?? fn)
  const fail = e => { console.error(e);app.exit(1) }
  setTimeout(()=>fail(Error('module UI timeout')),30000)
  app.once('browser-window-created',(_,win)=>{
    win.show=()=>{}
    const wc=win.webContents
    wc.setBackgroundThrottling(false)
    wc.once('did-finish-load',async ()=>{
      const js=code=>wc.executeJavaScript(code)
      const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms))
      async function check(code) {
        for (let n=0;n<80;n++) {
          if(await js('Boolean('+code+')')) return
          await sleep(60)
        }
        throw Error(code)
      }
      async function click(expr) {
        await check(expr)
        await js(expr+'.click()')
        await sleep(200)
      }
      const control = name => '[...document.querySelectorAll("button")].find(b=>b.innerText.trim()==='+JSON.stringify(name)+')'
      const jump = (page,fields={}) => wc.send('ai:event',{type:'workspace',mode:'agent',sessionId:'mock-agent',
        action:{kind:'module',page,...fields}})
      try {
        await sleep(700)
        await openView(js,'打开 AI 助手')
        await click(control('Agent'))
        await click('document.querySelector("[data-task-scope] button")')
        await click('document.querySelector("[aria-label=授权模块管理]")')
        await click('document.querySelector("[data-target-id=host]")')
        await click(control('应用范围'))
        await check('document.querySelector("[data-task-scope]").innerText.includes("管理")')
        await click('document.querySelector("[aria-label=\'AI 治理与用量\']")')
        await check('document.body.innerText.includes("禁止 模块管理变更")')
        await click('document.querySelector("[aria-label=关闭治理面板]")')
        jump('inspection')
        await check('document.body.innerText.includes("巡检模板")')
        jump('scheduled')
        await check('document.body.innerText.includes("按本地 cron")')
        jump('workflow')
        await check('document.body.innerText.includes("只读检查")')
        jump('storage',{policy:{connectionId:'host',roots:['/var/log/sample'],logRetentionDays:14}})
        await check('[...document.querySelectorAll("textarea")].some(t=>t.value==="/var/log/sample")')
        jump('connections',{id:'host'})
        await check('document.body.innerText.includes("编辑连接") && document.body.innerText.includes("测试连接")')
        console.log('PASS 110 module scope, governance, inspection, scheduler, workflow, storage policy, local credential editor')
        app.exit(0)
      } catch(error) {
        console.error(await js('document.body.innerText.slice(0,500)'))
        fail(error)
      }
    })
  })
  require(join(process.argv[2],'main','index.js'))
}
