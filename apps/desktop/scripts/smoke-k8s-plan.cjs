// node scripts/smoke-k8s-plan.cjs [absolute build directory]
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
  run(process.platform === 'win32' ? 'python' : 'python3',['-B','scripts/check-k3s-init.py'])
  run(process.execPath,['node_modules/vitest/vitest.mjs','run','--maxWorkers=3',
    'src/main/services/kube.service.test.ts','src/main/services/infra.test.ts',
    'src/main/models/kube.repository.test.ts','src/main/ai/cross-module.test.ts',
    'src/main/ai/mcp/registry.test.ts','src/main/ai/mcp/tool-contract.test.ts'])
  console.log('PASS 107: simulated SSH and kubectl, enrollment, plans, approval, rollout and rollback')
  if (process.argv[2]) run(require('electron'),[__filename,resolve(process.argv[2])])
} else {
  const { app, ipcMain } = require('electron')
  const { openView } = require('./navigation.cjs')
  const profile = require('node:fs').mkdtempSync(join(require('node:os').tmpdir(),'ops107-'))
  app.setPath('userData',profile)
  app.setPath('sessionData',profile)
  app.setAppPath(join(__dirname,'..'))
  for (const key of Object.keys(process.env)) {
    if (/^(OPSWHARF_|KUBECONFIG|DSH_|DEEPSEEK_|AWS_|OPS_TEST_|ELECTRON_RENDERER_URL)/.test(key)) delete process.env[key]
  }
  const calls = []
  const handle = ipcMain.handle.bind(ipcMain)
  const overrides = {
    'connections:list': () => [{id:'ssh-demo',name:'隔离主机',type:'ssh',env:'test',updatedAt:'rev1',host:'localhost',port:22}],
    'infra:kube': (_,input) => {
      calls.push(input)
      if (input.action === 'workloadPlan') return {status:'planned',planId:'fake',planHash:'hash',summary:'预检已通过'}
      if (input.action === 'apply') return {status:'manual_takeover',summary:'人工核对',runId:'run-failed'}
      return {status:'succeeded',summary:'隔离集群回执'}
    }
  }
  ipcMain.handle = (name,fn) => handle(name,overrides[name] ?? fn)
  const fail = err => { console.error(err); app.exit(1) }
  setTimeout(() => fail(Error('107 UI timeout')),35000)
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
        await openView(js,'基础设施')
        await click('Kubernetes · SSH 集群向导')
        await wait('document.querySelector("option[value=ssh-demo]")')
        await js('(()=>{let el=document.querySelector("option[value=ssh-demo]").parentElement;el.value="ssh-demo";el.dispatchEvent(new Event("change",{bubbles:true}))})()')
        await click('验证并申请纳管')
        await wait('document.body.innerText.includes("隔离集群回执")')
        assert.equal(calls[0].writable,false)
        await click('发布与恢复')
        await click('填入示例')
        await click('服务端预检')
        await wait('document.body.innerText.includes("预检已通过")')
        assert.equal(calls.length,2)
        await click('核对计划并申请执行')
        await wait('document.body.innerText.includes("人工核对")')
        assert.deepEqual(calls[2],{ connectionId:'ssh-demo',revision:'rev1',action:'apply',planId:'fake',planHash:'hash' })
        await click('状态与日志')
        await click('查询集群')
        await wait('document.body.innerText.includes("隔离集群回执")')
        assert.deepEqual(calls.map(c => c.action),['import','workloadPlan','apply','status'])
        console.log('PASS 107: isolated desktop wizard, default read-only, plan, apply receipt and status')
        app.exit(0)
      } catch (err) { console.error(await js('document.body.innerText.slice(0,600)')); fail(err) }
    })
  })
  require(join(resolve(process.argv[2]),'main','index.js'))
}
