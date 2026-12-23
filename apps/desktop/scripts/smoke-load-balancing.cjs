const { spawnSync } = require('node:child_process')
const { join } = require('node:path')
function run(file,args) {
  const result=spawnSync(file,args,{cwd:join(__dirname,'..'),windowsHide:true,stdio:'inherit'})
  if(result.error) throw result.error
  if(result.status!==0) process.exit(result.status || 1)
}
if(!process.versions.electron) {
  run(process.platform==='win32'?'python':'python3',['-B','scripts/check-load-balancing.py'])
  run(process.execPath,['node_modules/vitest/vitest.mjs','run','--maxWorkers=3','load-balancer.test.ts',
    'registry.test.ts','tool-contract.test.ts','task-restriction.test.ts','cross-module.test.ts','governance.model.test.ts',
    'kubectl-runner.test.ts','acp-outcome.test.ts'])
  if(process.argv[2]) run(require('electron'),[__filename,require('node:path').resolve(process.argv[2])])
  console.log('PASS 113: load balancing, approval, health samples, adjustment, rollback and drift protection')
} else {
  const {app,ipcMain}=require('electron')
  const {openView}=require('./navigation.cjs')
  const profile=require('node:fs').mkdtempSync(join(require('node:os').tmpdir(),'ops113-'))
  app.setPath('userData',profile)
  app.setPath('sessionData',profile)
  app.setAppPath(join(__dirname,'..'))
  for(const k of Object.keys(process.env)) {
    if(/^(OPSWHARF_|KUBECONFIG|DSH_|DEEPSEEK_|AWS_|OPS_TEST_|ELECTRON_RENDERER_URL)/.test(k)) delete process.env[k]
  }
  const handle=ipcMain.handle.bind(ipcMain)
  const overrides={
    'connections:list':()=>[],
    'ai:status':()=>({state:'ready',configured:true,imageInput:false,provider:'deepseek-official',model:'模拟',error:null}),
    'ai:start':()=>({sessionId:'mock-agent',copilotSessionId:'mock-copilot'}),
    'ai:models':()=>({providers:[],active:null,presets:[],imageInput:false,error:null})
  }
  ipcMain.handle=(key,fn)=>handle(key,overrides[key]??fn)
  setTimeout(()=>app.exit(1),30000)
  app.once('browser-window-created',(_,win)=>{
    win.show=()=>{}
    const wc=win.webContents
    wc.setBackgroundThrottling(false)
    wc.once('did-finish-load',async()=>{
      const js=code=>wc.executeJavaScript(code)
      const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms))
      const button='document.querySelector(\'button[aria-label="AI 治理与用量"]\')'
      const box=label=>'[...document.querySelectorAll("label")].find(v=>v.innerText.includes("禁止 负载均衡'+label+'"))?.querySelector("input")'
      async function check(expr) {
        for(let i=0;i<60;i++) {
          if(await js('Boolean('+expr+')')) return
          await sleep(80)
        }
        throw Error('未找到控件或未保存 '+expr)
      }
      try {
        await sleep(800)
        await openView(js,'打开 AI 助手')
        await check(button)
        await js(button+'.click()')
        for(const key of ['发布','调优','恢复']) {
          await check(box(key)+'?.disabled===false')
          await js(box(key)+'.click()')
          await check(box(key)+'?.checked===true')
        }
        await js(button+'.click()')
        await sleep(250)
        await js(button+'.click()')
        await sleep(300)
        for(const key of ['发布','调优','恢复']) await check(box(key)+'?.checked===true')
        console.log('PASS 113 governance switches')
        app.exit(0)
      } catch(e) {console.error(e);app.exit(1)}
    })
  })
  require(join(process.argv[2],'main','index.js'))
}
