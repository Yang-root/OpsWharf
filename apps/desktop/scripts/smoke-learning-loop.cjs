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
    'learning-loop.test.ts','agent-task.service.test.ts','agent-task.repository.test.ts','runtime.test.ts',
    'knowledge.service.test.ts','knowledge.model.test.ts','knowledge.eval.test.ts','runbook.model.test.ts',
    'memory.model.test.ts','task-scope.test.ts','module-observability.test.ts'])
  if (process.argv[2]) run(require('electron'),[__filename,resolve(process.argv[2])])
} else {
  const {app,ipcMain} = require('electron')
  const profile = mkdtempSync(join(tmpdir(),'ops112-'))
  app.setPath('userData',profile)
  app.setPath('sessionData',profile)
  app.setAppPath(join(__dirname,'..'))
  for (const k of Object.keys(process.env)) {
    if (/^(OPSWHARF_|KUBECONFIG|DSH_|DEEPSEEK_|AWS_|OPS_TEST_|ELECTRON_RENDERER_URL)/.test(k)) delete process.env[k]
  }
  const host = { id:'host', name:'模拟 SSH', host:'example.invalid',port:22,username:'ops',env:'test',
    type:'ssh',updatedAt:'v1',createdAt:'v1',group:'',database:'',readonly:true,hasSecret:false,hasPrivateKey:false }
  const {DatabaseSync} = require('node:sqlite')
  const {randomUUID} = require('node:crypto')
  const now=Date.now()
  require('node:fs').writeFileSync(join(profile,'connections.json'),JSON.stringify({version:1,connections:[host]}))
  const db = new DatabaseSync(join(profile,'agent-tasks-v1.sqlite'))
  db.exec('CREATE TABLE agent_learning(task_id TEXT PRIMARY KEY,data TEXT,changed_at INTEGER NOT NULL)')
  const row={
    revision:randomUUID(),updatedAt:now,audit:[{at:now,action:'生成复盘',version:1}],
    candidate:{id:randomUUID(),title:'主机负载核查',content:'核对主机负载与采集时间。',status:'draft',kind:'runbook',version:1,confidence:65,successes:0,failures:0},
    reflection:{taskId:'test',status:'succeeded',outcome:'succeeded',summary:'主机负载',goalCategory:'主机负载',createdAt:now,
      targets:[{id:'host',updatedAt:'v1',env:'test'}],steps:[{tool:'ops_ssh_metrics',label:'采集主机指标',seq:1,ok:true,write:false}],
      evidenceRefs:['event:test:1'],risks:[],failureReasons:[],reusableSteps:['采集主机指标'],retries:0,replans:0,approvals:0,
      denied:0,rollback:false,lookup:false,reused:[],firstPass:1,totalSteps:1}
  }
  db.prepare('INSERT INTO agent_learning VALUES(?,?,?)').run('test',JSON.stringify(row),now)
  db.close()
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
        jump('knowledge')
        await click(control('任务复盘'))
        await check('document.querySelector("[data-learning-detail]")')
        const count = async()=>await js('window.api.knowledge.search({query:"主机负载"}).then(r=>r.hits.length)')
        if(await count()) throw Error('草稿不应命中')
        await click(control('点赞'))
        await check('document.body.innerText.includes("置信度 73%")')
        await click(control('提交审核'))
        await click(control('离线评测'))
        await check('document.querySelector("[data-learning-evaluation=true]")')
        if(await count()) throw Error('待审核内容不应命中')
        await click(control('审核并发布'))
        await click(control('确认发布'))
        await check('document.body.innerText.includes("已生效")')
        if(await count()!==1) throw Error('已发布经验未命中')
        await click(control('撤回'))
        await check('document.body.innerText.includes("已撤回")')
        if(await count()) throw Error('撤回后仍能命中')
        await click(control('删除复盘'))
        await click(control('确认删除'))
        await check('document.body.innerText.includes("暂无匹配的复盘")')
        console.log('PASS 112 learning feedback, review, evaluation, scoped search, withdrawal, deletion')
        app.exit(0)
      } catch(error) {
        console.error(await js('document.body.innerText.slice(0,500)'))
        fail(error)
      }
    })
  })
  require(join(process.argv[2],'main','index.js'))
}
