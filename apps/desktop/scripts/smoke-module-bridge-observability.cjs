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
    'module-observability.test.ts','module-bridge.test.ts','cross-module.test.ts',
    'alert.model.test.ts','trend-data.test.ts','knowledge.service.test.ts','knowledge.eval.test.ts','preferences.test.ts',
    'handover.service.test.ts','fault.service.test.ts','src/main/ai/mcp/registry.test.ts','src/main/ai/mcp/tool-contract.test.ts'])
  if (process.argv[2]) run(require('electron'),[__filename,resolve(process.argv[2])])
} else {
  const {app,ipcMain} = require('electron')
  const profile = mkdtempSync(join(tmpdir(),'ops111-'))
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
    'handover:notes':()=>[{id:'n',connectionId:'host',revision:'1',content:'隔离交接记录',updatedAt:new Date().toISOString()}],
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
        for (const [page,title] of Object.entries({
          dashboard:'K8s 资源图谱',trends:'趋势',insights:'诊断工作台',alerts:'告警与通知',diagnosis:'诊断剧本',
          fault:'故障处理',handover:'交接班',knowledge:'知识库检索',settings:'设置'
        })) {
          jump(page,page==='trends'?{trend:{days:14,connectionIds:['host']}}:{})
          await check('[...document.querySelectorAll("h1")].some(h=>h.innerText.trim()==='+JSON.stringify(title)+')')
          if(page==='trends') await check('document.body.innerText.includes("仅统计完整授权批次")')
          if(page==='handover') await check('document.body.innerText.includes("隔离交接记录")')
        }
        const prefs = change=>new Promise((resolve,reject)=>{
          const id=require('node:crypto').randomUUID()
          const timer=setTimeout(()=>reject(Error('偏好回执超时')),4000)
          ipcMain.once('preferences:receipt',(e,key,value)=>{
            clearTimeout(timer)
            if(e.sender!==wc||key!==id) reject(Error('偏好回执错配'))
            else resolve(value)
          })
          wc.send('preferences:request',{id,expiresAt:Date.now()+3500,change})
        })
        const before=await prefs()
        const after={...before,editorWrap:!before.editorWrap}
        if((await prefs({before,after})).editorWrap!==after.editorWrap || await prefs({before,after})!==null ||
          (await prefs()).editorWrap!==after.editorWrap) throw Error('偏好写入或冲突检查失败')
        console.log('PASS 111 module navigation, scoped trends, handover, preference change and conflict')
        app.exit(0)
      } catch(error) {
        console.error(await js('document.body.innerText.slice(0,500)'))
        fail(error)
      }
    })
  })
  require(join(process.argv[2],'main','index.js'))
}
