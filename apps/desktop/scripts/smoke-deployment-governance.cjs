// 仅运行隔离构建，使用临时用户目录和不可解析的模拟目标。全程不连接主机。
const assert = require('node:assert/strict')
const {join,resolve}=require('node:path')
const {readFileSync,writeFileSync,mkdtempSync}=require('node:fs')
const {spawnSync}=require('node:child_process')
const {openView}=require('./navigation.cjs')
if(!process.versions.electron) {
  const run=(bin,args)=>{
    const result=spawnSync(bin,args,{cwd:join(__dirname,'..'),windowsHide:true,stdio:'inherit'})
    if(result.error) throw result.error
    if(result.status!==0) process.exit(result.status||1)
  }
  run(process.execPath,['node_modules/vitest/vitest.mjs','run','--maxWorkers=3','deployment-governance.test.ts',
    'connection-consistency.test.ts','task-restriction.test.ts','audit-format.test.ts','governance.model.test.ts','registry.test.ts'])
  run(require('electron'),[__filename,resolve(process.argv[2]||'out')])
} else {
  const {app,ipcMain,dialog}=require('electron')
  const dir=mkdtempSync(join(require('node:os').tmpdir(),'ops114-'))
  app.setPath('userData',dir)
  app.setPath('sessionData',dir)
  app.setAppPath(join(__dirname,'..'))
  for(const k of Object.keys(process.env)) {
    if(/^(OPSWHARF_|KUBECONFIG|DSH_|DEEPSEEK_|AWS_|OPS_TEST_|ELECTRON_RENDERER_URL)/.test(k)) delete process.env[k]
  }
  const filePath=join(dir,'export.csv')
  dialog.showSaveDialog=async()=>({canceled:false,filePath})
  const at=new Date().toISOString()
  const row={at,source:'agent',tool:'ops_lb_apply',status:'error',durationMs:10,taskId:'task114',
    sessionId:'test114',args:JSON.stringify({status:'manual_takeover',passphrase:'old-secret marker'})}
  writeFileSync(join(dir,'ai-audit.jsonl'),[row,{...row,sessionId:'hidden114',taskId:'out-of-scope'}]
    .map(v=>JSON.stringify(v)).join('\n')+'\ninvalid-line\n')
  const original=ipcMain.handle.bind(ipcMain)
  const mocks={
    'ai:status':()=>({state:'ready',configured:true,imageInput:false,provider:'deepseek-official',model:'模拟',error:null}),
    'ai:start':()=>({sessionId:'test114',copilotSessionId:'test-copilot'}),
    'ai:models':()=>({providers:[],active:null,presets:[],imageInput:false,error:null})
  }
  ipcMain.handle=(name,fn)=>original(name,mocks[name]??fn)
  setTimeout(()=>app.exit(1),35000)
  app.once('browser-window-created',(_,win)=>{
    win.show=()=>{}
    const wc=win.webContents
    wc.setBackgroundThrottling(false)
    wc.once('did-finish-load',async()=>{
      const js=code=>wc.executeJavaScript(code)
      const sleep=ms=>new Promise(r=>setTimeout(r,ms))
      async function check(expr) {
        for(let i=0;i<80;i++) {
          if(await js('Boolean('+expr+')')) return
          await sleep(80)
        }
        throw Error(expr)
      }
      try {
        await sleep(850)
        const host={name:'隔离目标',type:'ssh',host:'example.invalid',port:22,username:'ops',
          env:'test',database:'',readonly:true,password:'fixture-only'}
        const save=o=>js('window.api.connections.save('+JSON.stringify(o)+')')
        const first=await save(host)
        const second=await save({...host,id:first.id,expectedUpdatedAt:first.updatedAt,rotateCredentials:true,password:'',
          privateKey:'test-key-114'})
        assert.equal(second.hasSecret,false)
        assert.equal(second.hasPrivateKey,true)
        assert.notEqual(first.updatedAt,second.updatedAt)
        assert(!JSON.stringify(second).includes('test-key-114'))
        const logs=await js('window.api.ai.audit({taskId:"task114"})')
        assert.equal(logs.length,1)
        assert(!JSON.stringify(logs).includes('old-secret'))
        assert((await js('window.api.ai.exportAudit({sessionId:"test114"})')).saved)
        const csv=readFileSync(filePath,'utf8')
        assert(csv.includes('task114') && !/out-of-scope|old-secret|fixture-only|test-key-114/.test(csv))
        assert(readFileSync(join(dir,'ai-audit.jsonl'),'utf8').includes('connection:rotate'))
        await openView(js,'打开 AI 助手')
        const btn='document.querySelector(\'button[aria-label="AI 治理与用量"]\')'
        await check(btn)
        await js(btn+'.click()')
        const card='document.querySelector("[data-governance-summary]")'
        await check(card+'?.innerText.includes("人工接管")')
        await check(card+'?.innerText.includes("4 MiB")')
        const boxes='[...document.querySelectorAll("label")].filter(el=>el.innerText.includes("禁止 ")).map(el=>el.querySelector("input"))'
        await check(boxes+'.length===35')
        const runbook='[...document.querySelectorAll("label")].find(el=>el.innerText.includes("禁止 执行处理手册"))?.querySelector("input")'
        await check(runbook+'?.disabled===false')
        await js(runbook+'.click()')
        await check(runbook+'?.checked===true')
        assert((await js('window.api.ai.policy()')).deniedWriteTools.includes('ops_runbook_run'))
        console.log('PASS 114: 35 switches, thresholds, scoped and redacted CSV, encrypted credential rotation')
        app.exit(0)
      } catch(err) {console.error(err);app.exit(1)}
    })
  })
  require(join(process.argv[2],'main','index.js'))
}
