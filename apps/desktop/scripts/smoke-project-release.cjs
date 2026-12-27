// node scripts/smoke-project-release.cjs [absolute build directory]
const { join, resolve } = require('node:path')
const { spawnSync } = require('node:child_process')
const assert = require('node:assert/strict')
if (!process.versions.electron) {
  const cwd = join(__dirname,'..')
  function run(file,args) {
    const result = spawnSync(file,args,{ cwd, windowsHide:true, stdio:'inherit' })
    if (result.error) throw result.error
    if (result.status !== 0) process.exit(result.status || 1)
  }
  run(process.execPath,['node_modules/vitest/vitest.mjs','run','--maxWorkers=3','project-release.test.ts','release.service.test.ts','release.observation.test.ts','release.precheck.test.ts','release-tool.test.ts',
    'src/main/ai/mcp/registry.test.ts','src/main/ai/mcp/tool-contract.test.ts'])
  if (process.argv[2]) run(require('electron'),[__filename,resolve(process.argv[2])])
} else {
  const { app, ipcMain } = require('electron')
  const { openView } = require('./navigation.cjs')
  const profile = require('node:fs').mkdtempSync(join(require('node:os').tmpdir(),'ops108-'))
  app.setPath('userData',profile)
  app.setPath('sessionData',profile)
  app.setAppPath(join(__dirname,'..'))
  for (const key of Object.keys(process.env)) {
    if (/^(OPSWHARF_|KUBECONFIG|DSH_|DEEPSEEK_|AWS_|OPS_TEST_|ELECTRON_RENDERER_URL)/.test(key)) delete process.env[key]
  }
  const handle = ipcMain.handle.bind(ipcMain)
  const spec={targetId:'app',connectionId:'h',method:'compose',targetName:'host',env:'prod',name:'商城',revision:'r'}
  const rows=[]
  let plan
  function preview(request,rollbackOf) {
    plan={planId:rollbackOf?'restore':'plan',planHash:'snapshot',expiresAt:Date.now()+60000,spec,request,rollbackOf,
      steps:['precheck','approval','deploy','health','observe','recovery'].map(id=>({id,label:id,dependsOn:[],status:id==='precheck'?'passed':'pending',evidence:''})),
      artifacts:['demo:'+request.version],windowSec:60,autoRollback:false,...(!rollbackOf&&{previous:{version:'v1'}})}
    return plan
  }
  const overrides={
    'releases:applications':()=>[],
    'releases:tickets':()=>[{id:'ticket',applicationId:'app',status:'approved',imageTag:'v2',applicationName:'商城'}],
    'project:targets':()=>[spec,{...spec,targetId:'other',env:'test'}],
    'project:history':()=>rows,
    'project:plan':(_,request)=>{
      assert.deepEqual(request,{targetId:'app',env:'prod',revision:'r',ticketId:'ticket',version:'v2'})
      return preview(request)
    },
    'project:execute':(_,input)=>{
      assert.deepEqual(input,{planId:plan.planId,planHash:plan.planHash,confirmedName:'host'})
      const row={...plan,status:'succeeded',summary:plan.rollbackOf?'恢复观察通过':'上线观察通过',startedAt:Date.now(),runId:'run'+rows.length}
      rows.unshift(row)
      return row
    },
    'project:rollback':(_,runId)=>{
      assert.equal(runId,'run0')
      return preview({...plan.request,version:'v1'},runId)
    }
  }
  ipcMain.handle = (name,fn) => handle(name,overrides[name] ?? fn)
  const fail = err => { console.error(err); app.exit(1) }
  setTimeout(() => fail(Error('108 UI timeout')),35000)
  app.once('browser-window-created',(_,win) => {
    win.show = () => {}
    const wc = win.webContents
    wc.setBackgroundThrottling(false)
    wc.once('did-finish-load',async () => {
      const js = code => wc.executeJavaScript(code)
      async function wait(expr) {
        for (let n=0;n<100;n++) {
          if (await js('Boolean(' + expr + ')')) return
          await new Promise(r => setTimeout(r,50))
        }
        throw Error(expr)
      }
      const find = label => '[...document.querySelectorAll("button,summary")].find(el => el.textContent.trim()===' + JSON.stringify(label) + ' && !el.disabled)'
      async function click(label) {
        await wait(find(label))
        await js(find(label) + '.click()')
      }
      try {
        await wait('document.querySelector(' + JSON.stringify('aside button[aria-label="基础设施"]') + ')')
        await openView(js,'发布中心')
        await wait('[...document.querySelectorAll("summary")].some(s=>s.textContent.includes("项目上线流水线"))')
        await js('[...document.querySelectorAll("summary")].find(s=>s.textContent.includes("项目上线流水线")).click()')
        async function change(label,value,tag='input'){
          const selector=JSON.stringify(tag+'[aria-label="'+label+'"]')
          await wait('document.querySelector('+selector+')')
          if(tag==='select') await wait('Array.from(document.querySelector('+selector+').options).some(o=>o.value==='+JSON.stringify(value)+')')
          await js('(()=>{let el=document.querySelector('+selector+');Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el),"value").set.call(el,'+JSON.stringify(value)+');el.dispatchEvent(new Event(el.tagName==="INPUT"?"input":"change",{bubbles:true}))})()')
        }
        await change('项目发布目标','app','select')
        await change('项目发布版本','v2')
        await change('项目审批工单','ticket','select')
        await click('生成上线计划')
        await wait('document.body.innerText.includes("demo:v2")')
        assert.equal(await js('!!'+find('审批并上线')),false)
        await change('生产目标确认','host')
        await click('审批并上线')
        await wait('document.body.innerText.includes("上线观察通过")')
        await click('预检恢复至 v1')
        await wait('document.body.innerText.includes("demo:v1")')
        assert.equal(await js('!!'+find('审批并恢复')),false)
        await change('生产目标确认','host')
        await click('审批并恢复')
        await wait('document.body.innerText.includes("恢复观察通过")')
        assert.equal(rows.length,2)
        console.log('PASS 108: explicit target and ticket, confirmation, history, recovery preview and reconfirmation')
        app.exit(0)
      } catch (err) { console.error(await js('document.body.innerText.slice(0,600)')); fail(err) }
    })
  })
  require(join(resolve(process.argv[2]),'main','index.js'))
}
