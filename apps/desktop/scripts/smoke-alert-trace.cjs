// 真实本地 IPC 和 SQLite。临时档案，禁用主动采集、处置及外发。
const { app, ipcMain } = require('electron')
const assert = require('node:assert/strict')
const { mkdtempSync, writeFileSync } = require('node:fs')
const { join, resolve } = require('node:path')
const profile = mkdtempSync(join(require('node:os').tmpdir(),'ops097-'))
app.setPath('userData', profile)
app.setPath('sessionData', profile)
app.setAppPath(join(__dirname,'..'))
for (const key of Object.keys(process.env)) {
  if (/^(OPSWHARF_|DSH_|DEEPSEEK_|AWS_|OPS_TEST_|ELECTRON_RENDERER_URL)/.test(key)) delete process.env[key]
}
const write = (file,data) => writeFileSync(join(profile,file + '.json'),JSON.stringify(data))
const at = new Date(Date.now()+10000).toISOString()
const host = { id:'h',type:'ssh',name:'测试节点',host:'127.0.0.1',port:1,env:'test',
  username:'local',database:'',readonly:true,createdAt:'2026-01-01',updatedAt:'2026-01-01' }
write('connections',{version:1,connections:[host]})
const n = {id:'n',connectionId:'h',connectionName:host.name,ruleId:'r',ruleName:'内存',
  templateId:'ssh-host-metrics',taskId:'plan',taskName:'本地计划',runId:'12345678-B',
  metric:'memoryPercent',operator:'gt',threshold:70,value:91,severity:'warning',createdAt:at,message:'模拟告警'}
write('notifications',{version:1,notifications:[
  ...Array.from({length:21},(_,i)=>({...n,createdAt:new Date(Date.parse(at)+1000+i).toISOString(),
    id:'notice-'+i,ruleId:'r-'+i,read:i<11,runId:'12345678-A'})),n
]})
const run = {id:n.runId,taskId:'plan',templateId:n.templateId,status:'success',startedAt:at,finishedAt:at,
  successCount:1,items:[{connectionId:'h',name:host.name,ok:true,durationMs:73}],faults:{eventIds:['fault097']}}
write('scheduled-task-runs',{version:1,runs:[{...run,id:'12345678-A',taskId:'wrong'},run]})
write('scheduled-tasks',{version:1,tasks:[{id:'plan',name:n.taskName,templateId:n.templateId,
  cron:'0 9 * * *',enabled:false,connectionIds:['h']}]})
write('fault-events',[{id:'fault097',connectionId:'h',connectionName:host.name,env:'test',title:'隔离容器故障',
  status:'recovered',severity:'warning',source:'manual',createdAt:at,updatedAt:at,
  targetContainerId:'123456abcdef',targetContainerName:'shop',project:'shop',policyId:null,
  conclusion:'',evidence:[],findings:[],timeline:[],plan:null,approvalId:'receipt097',handover:null,autoRecovered:false,
  verification:{windowMs:60000,intervalMs:3000,attempts:1,lastProbeAt:at,result:'recovered',detail:''}}])
const attempts = []
const handle = ipcMain.handle.bind(ipcMain)
ipcMain.handle = (name,listener) => handle(name,
  /^(ssh:|docker:|deploy:execute|scheduled:run|fault:(prepare|diagnose|execute)|incidents:(diagnose|sync|investigate)|postmortem:(generate|approve|publish))/.test(name)
    ? () => { attempts.push(name); throw Error(name) } : listener)
const fail = err => {console.error(err);app.exit(1)}
setTimeout(()=>fail(Error('timeout')),24000)
app.once('browser-window-created',(_,win)=>{
  win.show = () => {}
  win.webContents.setBackgroundThrottling(false)
  win.webContents.once('did-finish-load',async()=>{
    const js = code => win.webContents.executeJavaScript(code)
    const wait = ms => new Promise(resolve => setTimeout(resolve,ms))
    const click = async selector => { await js('document.querySelector('+JSON.stringify(selector)+').click()');await wait(300) }
    const byLabel = async label => {
      await js(`[...document.querySelectorAll("button")].find(b=>b.textContent.trim().startsWith("${label}") && b.offsetWidth).click()`)
      await wait(350)
    }
    const dialog = async () => {
      const deadline = Date.now() + 5000
      while (Date.now() < deadline) {
        const text = await js('document.querySelector("dialog[open] [aria-label=刷新追溯]:enabled")?.closest("dialog").innerText')
        if (text) return text
        await wait(50)
      }
      throw Error('等待告警追溯加载完成超时')
    }
    try {
      await wait(750)
      await require('./navigation.cjs').openView(js,'告警与通知')
      await wait(450)
      await js('[...document.querySelectorAll("main button")].find(b=>b.textContent.trim()==="未读").click()')
      await wait(150)
      await click('[aria-label="下一页通知"]')
      await click('[data-trace-id="n"]')
      const body = await dialog()
      assert.match(body,/12345678-B/)
      assert.match(body,/receipt097/)
      assert.doesNotMatch(body,/12345678-A/)
      await js("Object.defineProperty(navigator,'clipboard',{ configurable:true, value:{writeText:async text=>{ window.copied=text }} })")
      await byLabel('复制交班摘要')
      assert.match(await js('window.copied'),/已确认事实[\s\S]*未证实推测[\s\S]*receipt097[\s\S]*下一步/)
      const eventId = body.match(/事件 ([\da-f-]{36})/)[1]
      await byLabel('查看关联事件')
      assert.ok(await js('document.querySelector("[data-brief]").innerText.includes("'+eventId+'")'))
      assert.equal(await js(`[...document.querySelectorAll('[data-incident-id]')].some(b => b.dataset.incidentId === '${eventId}')`),false)
      await byLabel('返回告警追溯')
      assert.match(await dialog(),/12345678-B/)
      await byLabel('查看故障与复盘')
      assert.match(await js('document.body.innerText'),/隔离容器故障/)
      await byLabel('返回告警追溯')
      assert.match(await dialog(),/12345678-B/)
      write('scheduled-task-runs',{version:1,runs:[{...run,id:'12345678-A'}]})
      await click('[aria-label="刷新追溯"]')

      assert.match(await dialog(),/原结果不可用/)
      assert.match(await dialog(),/当前计划 · 本地计划/)
      await click('[aria-label="返回通知"]')
      assert.equal(await js('document.querySelectorAll("[data-trace-id]").length'),1)
      const focused = await js('document.activeElement.dataset.traceId')
      assert.equal(focused,'n',await js('document.activeElement.outerHTML.slice(0,180)'))
      assert.deepEqual(attempts,[])
      console.log('PASS 097: notification page, exact run, off-page event, fault, return, expiry, no actions')
      app.exit(0)
    } catch(error) {console.error((await js('document.body.innerText')).slice(-600));fail(error)}
  })
})
require(join(resolve(process.argv[2]),'main','index.js'))
