// node scripts/smoke-k8s-graph.cjs [absolute build directory]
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
  run(process.execPath,['node_modules/vitest/vitest.mjs','run','--maxWorkers=3','k8s-graph',
    'src/main/ai/mcp/registry.test.ts','src/main/ai/mcp/tool-contract.test.ts'])
  if (process.argv[2]) run(require('electron'),[__filename,resolve(process.argv[2])])
} else {
  const { app, ipcMain } = require('electron')
  const { openView } = require('./navigation.cjs')
  const profile = require('node:fs').mkdtempSync(join(require('node:os').tmpdir(),'ops115-'))
  app.setPath('userData',profile)
  app.setPath('sessionData',profile)
  app.setAppPath(join(__dirname,'..'))
  for (const key of Object.keys(process.env)) {
    if (/^(OPSWHARF_|KUBECONFIG|DSH_|DEEPSEEK_|AWS_|OPS_TEST_|ELECTRON_RENDERER_URL)/.test(key)) delete process.env[key]
  }
  const handle = ipcMain.handle.bind(ipcMain)
  let active=false,refreshes=0,prompts=0
  const node = {id:'file/mock/worker-uid',clusterId:'file/mock',name:'worker-a',label:'worker-a',kind:'worker',roleKnown:false,
    ready:'Ready',status:'ready',conditions:[],cpu:null,mem:null,load:null,ip:'10.0.0.1',zone:'z',kubelet:'v1',os:'linux',
    heartbeat:'—',capacityCpu:'2',capacityMem:'4Gi',podCount:1,podCapacity:10,pods:[{name:'api-pod',state:'Running',ready:true,owner:'api'}]}
  function snapshot() {
    const cluster={id:'file/mock',name:'isolated',namespace:'default',env:'test',envLabel:'测试',source:'kubeconfig',readOnly:true,
      region:'z',version:'v1',nodesReady:1,nodesTotal:1,controlPlane:0,workers:1,podsReady:1,podsTotal:1,
      issues:['指标不可用'],cpu:null,mem:null,status:'degraded',metricsAvailable:false,healthy:false,observedAt:Date.now(),
      deployments:[],events:[],services:['api'],servers:[node],radius:115}
    const offline={...cluster,id:'k8s/other',source:'infra',name:'isolated-offline',env:'prod',envLabel:'生产',
      nodesReady:0,nodesTotal:0,workers:0,podsReady:null,podsTotal:null,status:'offline',servers:[],services:[],issues:['测试不可达']}
    const ssh={...cluster,id:'ssh/demo/fixture',source:'ssh',name:'ssh-fixture',env:'local',envLabel:'本地',
      connectionId:'demo',revision:'r',servers:[{...node,clusterId:'ssh/demo/fixture',id:'ssh/demo/fixture/node',name:'ssh-node',label:'ssh-node'}]}
    return {clusters:active?[cluster,offline,ssh]:[],partial:active,errors:[],syncedAt:Date.now()}
  }
  const overrides = {
    'connections:list':()=>[{id:'demo',type:'ssh',name:'ssh-fixture',host:'localhost',port:22,env:'local',updatedAt:'r'}],
    'ai:status':()=>({state:'ready',configured:true,imageInput:false,model:'本地模拟',error:null}),
    'ai:start':()=>({sessionId:'fixture',copilotSessionId:'copilot'}),
    'ai:prompt':()=>{ prompts++;return {accepted:false} },
    'k8sGraph:snapshot':snapshot,
    'k8sGraph:refresh':()=>{ refreshes++; return snapshot() },
    'k8sGraph:choose':()=>({ticket:'choose-once',contexts:['isolated']}),
    'k8sGraph:add':(_,data)=>{
      assert.equal(data.context,'isolated')
      assert.equal(data.writable,false)
      active=true
      return true
    },
    'k8sGraph:remove':(_,id)=>{assert.equal(id,'file/mock');active=false;return true}
  }
  ipcMain.handle = (name,fn) => handle(name,overrides[name] ?? fn)
  const fail = err => { console.error(err); app.exit(1) }
  setTimeout(() => fail(Error('115 UI timeout')),35000)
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
        await openView(js,'资源图谱')
        const has = text => 'document.body.innerText.includes('+JSON.stringify(text)+')'
        await wait(has('尚未纳管集群'))
        assert.equal(await js('document.querySelectorAll("[data-graph-node]").length'),0)
        await wait('document.querySelector(".kg-ghost")')
        await js('document.querySelector(".kg-ghost").click()')
        await click('选择 kubeconfig 文件')
        await click('测试连接并纳管')
        await wait(has('测试不可达'))
        await wait(has('指标不可用'))
        await click('刷新')
        await wait('document.querySelectorAll("[data-graph-node=cluster]").length===3')
        assert.ok(refreshes>=2)
        const select = (key,val) => js('(()=>{const el=document.querySelector('+JSON.stringify('select[aria-label="'+key+'"]')+');el.value='+JSON.stringify(val)+';el.dispatchEvent(new Event("change",{bubbles:true}))})()')
        await select('按环境筛选','test')
        await wait('document.querySelectorAll("[data-graph-node=cluster]").length===1')
        await js('document.querySelector("button[aria-label=放大]").click()')
        await wait('document.querySelector(".kg-pct").textContent==="120%"')
        await click('复位')
        await wait('document.querySelector(".kg-pct").textContent==="100%"')
        await js('(()=>{const el=document.querySelector("input[aria-label=搜索集群或服务器]");Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(el,"worker-a");el.dispatchEvent(new Event("input",{bubbles:true}))})()')
        await wait('document.querySelector(".kg-sat.is-match")')
        await js('document.querySelector("button[aria-label=清空搜索]").click()')
        const focus = kind => js('document.querySelector("[data-graph-node='+kind+']").dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true}))')
        await focus('server')
        await wait(has('api-pod'))
        await click('问 AI')
        await wait('[...document.querySelectorAll("textarea")].some(el=>el.value.includes("worker-uid")&&el.value.includes("<k8s-evidence>"))')
        await select('携带图谱证据打开','infra')
        await wait(has('图谱取证'))
        await js('[...document.querySelectorAll("summary")].find(el=>el.textContent.includes("图谱取证")).click()')
        await click('定位图谱节点')
        await wait(has('api-pod'))
        await select('按环境筛选','local')
        await wait('document.querySelector(".kg-lbl")?.textContent==="ssh-node"')
        await focus('server')
        await click('Agent 只读排查草稿')
        await wait('[...document.querySelectorAll("textarea")].some(el=>el.value.includes("ssh/demo/fixture/node")&&el.value.includes("禁止变更"))')
        await select('按环境筛选','test')
        await wait('document.querySelector(".kg-lbl")?.textContent==="worker-a"')
        await focus('cluster')
        await click('移除纳管')
        await wait(has('尚未纳管集群'))
        assert.equal(prompts,0)
        console.log('PASS 115: empty, import, partial metrics, refresh, filter, search, zoom, node, Copilot and Agent drafts, evidence link and removal')
        app.exit(0)
      } catch (err) { console.error(await js('document.body.innerText.slice(0,600)')); fail(err) }
    })
  })
  require(join(resolve(process.argv[2]),'main','index.js'))
}
