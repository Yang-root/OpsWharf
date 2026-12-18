// 隔离工作台，只检查暂停的本地计划及编辑限制。
const { app } = require('electron')
const { mkdtempSync, writeFileSync } = require('node:fs')
const { join, resolve } = require('node:path')
const assert = require('node:assert/strict')
const profile = mkdtempSync(join(require('node:os').tmpdir(),'ops082-'))
app.setPath('userData',profile)
app.setPath('sessionData',profile)
app.setAppPath(join(__dirname,'..'))
for (const key of Object.keys(process.env)) {
  if (/^(OPSWHARF_|DSH_|DEEPSEEK_|AWS_|OPS_TEST_|ELECTRON_RENDERER_URL)/.test(key)) delete process.env[key]
}
writeFileSync(join(profile,'scheduled-tasks.json'), JSON.stringify({ version:1,tasks:[{
  id:'test-082',name:'本地测试',templateId:'ssh-host-metrics',connectionIds:['mock'],
  cron:'0 9 * * *',enabled:false,localRevisions:{mock:'v1'}
}]}))
const collectedAt = '2026-12-18T02:00:00.000Z'
writeFileSync(join(profile,'scheduled-task-runs.json'), JSON.stringify({ version:1,runs:[{
  id:'run-085',taskId:'test-082',status:'success',startedAt:collectedAt,finishedAt:collectedAt,
  items:[
    { connectionId:'mock',name:'主机',ok:true,hostSample:{
      source:'ssh-metrics',collectedAt,targetRevision:'v1',missing:'缺少有效指标：磁盘使用率'
    }},
    { connectionId:'legacy',name:'旧记录',ok:true },
    { connectionId:'bad',name:'无效时间',ok:true,hostSample:{
      source:'ssh-metrics',collectedAt:'invalid',targetRevision:'invalid-revision'
    }}
  ]
}]}))
const fail = e => { console.error(e); app.exit(1) }
setTimeout(() => fail(new Error('UI timeout')),20000)
app.once('browser-window-created',(_,win) => {
  win.show = () => {}
  win.webContents.setBackgroundThrottling(false)
  win.webContents.once('did-finish-load',async () => {
    const js = code => win.webContents.executeJavaScript(code)
    const wait = () => new Promise(resolve => setTimeout(resolve,600))
    try {
      await wait()
      await require('./navigation.cjs').openView(js, '定时任务')
      await wait()
      assert.match(await js('document.body.innerText'),/任务编号 test-082/)
      await js('document.querySelector("details:has(summary)").open = true')
      const history = await js('document.body.innerText')
      assert.match(history,/SSH 主机采样.*连接修订 v1.*缺少有效指标：磁盘使用率/)
      assert.doesNotMatch(history,/invalid-revision|旧记录 · SSH/)
      console.log('PASS 085: SSH history metadata and legacy records')
      await js('[...document.querySelectorAll("button")].find(b => b.textContent.trim()==="编辑").click()')
      await wait()
      assert.match(await js('document.body.innerText'),/结果仅保存在定时任务历史/)
      assert.equal(await js('document.querySelectorAll("fieldset[disabled] input[type=checkbox]").length'),3)
      console.log('PASS 082: workspace plan, task ID and disabled external actions')
      app.exit(0)
    } catch (e) { fail(e) }
  })
})
require(join(resolve(process.argv[2]),'main','index.js'))
