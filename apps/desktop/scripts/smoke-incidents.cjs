// 068 临时用户目录，使用真正的 IPC 和系统加密，仅使用回环模拟服务。
const { app } = require('electron')
const assert = require('node:assert/strict')
const { mkdtempSync, writeFileSync, readFileSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join, resolve } = require('node:path')
const profile = mkdtempSync(join(tmpdir(), 'opswharf-068-'))
const topology = process.argv.includes('--topology')
if (topology) writeFileSync(join(profile,'release-apps.json'),JSON.stringify([{
  id:'app-orders', name:'订单接口', connectionId:'mock-ssh', env:'test', project:'orders',
  composeContent:'hidden-compose', envVars:[{key:'SECRET',value:'hidden-secret'}], updatedAt:new Date().toISOString()
}]))
app.setPath('userData', profile)
app.setPath('sessionData', profile)
app.setAppPath(join(__dirname, '..'))
for (const key of Object.keys(process.env)) {
  if (/^(OPSWHARF_|DSH_|DEEPSEEK_|AWS_|OPS_TEST_|ELECTRON_RENDERER_URL)/.test(key)) delete process.env[key]
}
const localTarget = require('node:net').createServer(socket => socket.destroy())
const dependency = require('node:net').createServer(socket => socket.destroy())
// 回环模拟 Redis 的握手和 INFO，验证阻塞计数能沿真实连接器、IPC 进入报告。
const cache = require('node:net').createServer(socket => {
  let buffer = ''
  socket.on('data', data => {
    buffer += data.toString()
    while (buffer.length) {
      const parts = buffer.split('\r\n')
      const count = Number(parts[0].slice(1))
      if (!count || parts.length < count * 2 + 2) return
      buffer = parts.slice(count * 2 + 1).join('\r\n')
      if (parts[2].toLowerCase() !== 'info') { socket.write('+OK\r\n'); continue }
      const value = count > 1 && parts[4].toLowerCase() === 'clients'
        ? 'connected_clients:24\r\nblocked_clients:3\r\n' : 'loading:0\r\nredis_version:7.0.0\r\n'
      socket.write('$' + value.length + '\r\n' + value + '\r\n')
    }
  })
})
cache.listen(0,'127.0.0.1', () => localTarget.listen(0,'127.0.0.1', () => dependency.listen(0,'127.0.0.1', () => {
  const mock = {
    env:'test', host:'127.0.0.1', port:dependency.address().port,
    username:'mock', database:'', readonly:true, createdAt:new Date().toISOString(), updatedAt:new Date().toISOString()
  }
  writeFileSync(join(profile,'connections.json'), JSON.stringify({ version:1, connections:[
    { ...mock, id:'mock-ssh', name:'隔离测试节点', type:'ssh', port:localTarget.address().port },
    { ...mock, id:'mock-db', name:'隔离数据库', type:'mysql' },
    { ...mock, id:'mock-cache', name:'隔离缓存', type:'redis', port:cache.address().port },
    { ...mock, id:'mock-other', name:'其他环境数据库', type:'mysql', env:'dev' }
  ] }))
})))
const token = 'mock-068-token'
let requests = 0
let start = new Date(Date.now()-300000).toISOString()
const server = require('node:http').createServer((req,res) => {
  if (req.url !== '/api/v2/alerts' || req.headers.authorization !== 'Bearer '+token) return res.writeHead(403).end()
  requests++
  res.setHeader('Content-Type','application/json')
  res.end(JSON.stringify(['HostMemoryHigh','DiskSpaceLow'].map((alertname,index) => ({
    labels: { alertname, instance: '127.0.0.1:' + localTarget.address().port, env: 'test', severity: index ? 'warning':'critical' },
    annotations: { summary:'hidden-secret' }, fingerprint:'0123456789abcde'+index, startsAt:start,
    endsAt:new Date(Date.now()+300000).toISOString(), updatedAt:start,receivers:[],
    status:{state:'active',silencedBy:[],inhibitedBy:[]}
  }))))
})
server.listen(0,'127.0.0.1')
const fail = error => { console.error(error); app.exit(1) }
setTimeout(() => fail(new Error('UI timeout')), 90000)
app.once('browser-window-created', (_, win) => {
  win.show = () => {}
  win.webContents.setBackgroundThrottling(false)
  win.webContents.once('did-finish-load', async () => {
    const js = code => win.webContents.executeJavaScript(code)
    const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
    async function click(label, tag = 'button') {
      const ok = await js('!![...document.querySelectorAll("' + tag + '")].find(b => b.textContent.trim()==="' + label + '" && b.getClientRects().length && (b.click(), true))')
      assert.ok(ok, label + ' missing: ' + (await js('document.body.innerText')).slice(-540))
      await wait(250)
    }
    async function check(text) {
      const body = await js('document.body.innerText')
      assert.ok(body.includes(text), text + ' missing: ' + body.slice(-650))
    }
    try {
      win.setSize(1440, 960)
      await wait(900)
      await require('./navigation.cjs').openView(js, '告警与通知')
      await wait(400)
      await click('事件中心')
      await click('监控设置')
      async function fill(label,value) {
        await js('((el,v)=>{Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el),"value").set.call(el,v);el.dispatchEvent(new Event("input",{bubbles:true}))})(document.querySelector('+JSON.stringify('[aria-label="'+label+'"]')+'),'+JSON.stringify(value)+')')
        await wait(120)
      }
      await fill('服务地址','http://127.0.0.1:'+server.address().port)
      await fill('访问令牌',token)
      await click('保存监控设置')
      await click('确认保存')
      assert.equal(requests,0)
      await click('手动同步')
      await check('HostMemoryHigh')
      await click('手动同步')
      assert.equal(requests,2)
      assert.equal(await js('document.querySelectorAll("[data-incident-id]").length'),2)
      await choose('事件来源','external')
      const incidentId = await js('document.querySelector("[data-incident-id]").dataset.incidentId')
      await js('document.querySelector("[data-incident-id]").click()')
      await wait(300)
      await check('值班交接摘要')
      await require('./navigation.cjs').openView(js, '故障处理')
      await wait(300)
      assert.equal(await js('document.querySelector("aside[data-view]").dataset.view'),'fault')
      await require('./navigation.cjs').openView(js, '告警与通知')
      await wait(500)
      await check('值班交接摘要')
      assert.equal(await js('document.querySelector("[aria-label=事件来源]").value'),'external')
      assert.equal(await js('document.querySelector("[data-incident-id][aria-pressed=true]").dataset.incidentId'),incidentId)
      assert.equal(requests,2)
      console.log('PASS 083: restored incident and filter without monitor sync')
      await js('Object.defineProperty(navigator,"clipboard",{value:{writeText:async text=>{window.copied=text}}});true')
      await click('复制摘要')
      assert.equal(await js('window.copied===document.querySelector("[data-brief]").textContent'),true)
      assert.doesNotMatch(await js('window.copied'),/demo:9090|hidden-secret|mock-068-token/)
      await click('开始诊断')
      await check('确认诊断')
      await check('隔离测试节点')
      await click('确认诊断')
      await wait(500)
      await check('采集失败')
      await check('冷却')
      await click('复制摘要')
      assert.match(await js('window.copied'), /最近诊断.*采集失败/)
      await fill('负责人','小林')
      await click('认领')
      await fill('处理说明','已核对监控采样，等待下一轮复查')
      await click('添加备注')
      await check('已核对监控采样')
      assert.doesNotMatch(readFileSync(join(profile,'incidents-v1.sqlite')).toString(), /mock-068-token|hidden-secret/)
      if (process.argv.includes('--preview')) {
        await wait(3800)
        const file = join(profile,'incidents.png')
        writeFileSync(file,(await win.webContents.capturePage()).toPNG())
        console.log(file)
      }
      await click('分析原因')
      await check('最近诊断采集失败')
      await check('证据不足')
      writeFileSync(join(profile,'releases.json'),JSON.stringify([{
        id:'release-072', applicationId:'demo', deployId:'mock', status:'succeeded',
        connectionId:'mock-ssh', env:'test', startedAt:new Date(Date.parse(start)-900000).toISOString()
      }]))
      await click('重新分析')
      await check('不能仅凭时间接近决定回滚')
      await check('已观察到的事实')
      assert.doesNotMatch(await js('document.querySelector("[data-analysis]").innerText'),/hidden-secret|mock-068-token|127\.0\.0\.1/)
      if (process.argv.includes('--preview')) {
        await js('document.querySelector("[data-analysis]").scrollIntoView({block:"center"})')
        await wait(3600)
        const file = join(profile,'analysis.png')
        writeFileSync(file,(await win.webContents.capturePage()).toPNG())
        console.log(file)
      }
      await click('收起分析')
      const ended = new Date().toISOString()
      writeFileSync(join(profile,'fault-events.json'),JSON.stringify([{
        id:'case-073',connectionId:'mock-ssh',connectionName:'隔离测试节点',env:'test',
        source:'manual',status:'recovered',severity:'warning',title:'测试容器健康异常',
        targetContainerId:'abc123def456',targetContainerName:'demo-api',project:'demo',policyId:null,
        createdAt:start,updatedAt:ended,conclusion:'',evidence:[],findings:[],timeline:[],plan:null,
        verification:{windowMs:60000,intervalMs:3000,attempts:3,lastProbeAt:ended,result:'recovered',detail:'模拟探测通过'},
        approvalId:null,handover:null,autoRecovered:false
      }]))
      await click('处置与复盘')
      await js('const faultSelect=document.querySelector("[aria-label=处置故障]");faultSelect.value="case-073";faultSelect.dispatchEvent(new Event("change",{bubbles:true}))')
      await wait(250)
      await click('关联处置')
      await click('确认关联')
      await wait(500)
      await check('容器验证通过')
      await check('待审核')
      await js('document.querySelector("[aria-label=事件中心] button").blur();[...document.querySelectorAll("button")].find(b=>b.textContent.trim()==="查看复盘").scrollIntoView({block:"center"})')
      if (process.argv.includes('--preview')) {
        await wait(2300)
        const file = join(profile,'case.png')
        writeFileSync(file,(await win.webContents.capturePage()).toPNG())
        console.log(file)
      }
      await click('查看复盘')
      await check('重新生成草稿')
      await js('document.querySelector("[aria-label=故障复盘与知识沉淀] [aria-label=关闭]").click()')
      await wait(400)
      await click('解除关联')
      await click('确认解除')
      await check('关联处置')
      assert.equal(JSON.parse(readFileSync(join(profile,'postmortems.json'),'utf8')).length,1)
      await fill('处理说明','隔离验证结束')
      await click('关闭事件')
      await click('确认关闭')
      await check('已关闭')
      await check('人工关闭不代表资源已恢复')
      const result = await js('window.api.incidents.list({status:"closed"})')
      assert.equal(result.data.total,1)
      // 另一条事件未进入普通诊断冷却。SSH 和数据库断连，Redis 返回合成数据。
      if (topology) {
        await click('服务拓扑')
        await click('新增关系')
        await fill('服务别名','订单服务')
        await choose('拓扑主机','mock-ssh')
        await choose('发布应用','app-orders')
        await fill('Compose 服务','api')
        assert.equal(await js('document.querySelector("[aria-label=拓扑数据库] option[value=mock-other]")===null'),true)
        await choose('拓扑数据库','mock-db')
        await choose('拓扑缓存','mock-cache')
        await click('保存关系')
        await click('确认保存')
        const initial = await js('window.api.incidents.topology()')
        assert.doesNotMatch(JSON.stringify(initial),/hidden-compose|hidden-secret|127\.0\.0\.1/)
        assert.equal(initial.data.routes[0].allowAgent,false)
        await click('编辑关系')
        await fill('服务别名','订单查询')
        await click('保存关系')
        await click('确认保存')
        await check('订单查询')
        await click('新增关系')
        await fill('服务别名','库存同步')
        await choose('拓扑主机','mock-ssh')
        await fill('Compose 项目','stock')
        await fill('Compose 服务','worker')
        await choose('拓扑数据库','mock-db')
        await js('document.querySelector(\'[aria-label="允许 Agent 使用"]\').click()')
        await wait(150)
        await click('保存关系')
        await click('确认保存')
        await check('库存同步')
        await check('Agent 可用')
        if (process.argv.includes('--preview')) {
          await js('document.querySelector("[aria-label=服务拓扑管理]").scrollIntoView({block:"center"})')
          await win.webContents.capturePage()
          await wait(900)
          const file = join(profile,'topology.png')
          writeFileSync(file,(await win.webContents.capturePage()).toPNG())
          console.log(file)
        }
        await click('服务拓扑')
      }
      await js('[...document.querySelectorAll("[data-incident-id]")].find(b=>!b.textContent.includes("已关闭")).click()')
      await wait(300)
      await click('展开取证')
      async function choose(label,value) {
        await js('((el,v)=>{el.value=v;el.dispatchEvent(new Event("change",{bubbles:true}))})(document.querySelector("[aria-label='+label+']"),'+JSON.stringify(value)+')')
        await wait(100)
      }
      assert.equal(await js('document.querySelector("[aria-label=依赖数据库] option[value=mock-other]")===null'),true)
      await choose('取证症状','slow')
      if (topology) {
        assert.equal(await js('document.querySelector("[aria-label=取证拓扑]").value'),'choose')
        assert.ok(await js('[...document.querySelectorAll("button")].find(b=>b.textContent.trim()==="开始取证").disabled'))
        const orders = await js('window.api.incidents.topology().then(r=>r.data.routes.find(t=>t.name==="订单查询").id)')
        await choose('取证拓扑',orders)
        await check('订单查询')
      } else {
        await choose('依赖数据库','mock-db')
        await choose('依赖缓存','mock-cache')
      }
      await click('开始取证')
      await check('「隔离数据库」')
      await check('「隔离缓存」')
      await click('确认取证')
      for (let i=0;i<325 && !await js('!!document.querySelector("[data-investigation]")');i++) await wait(100)
      await check('最近一次取证')
      if (topology) await check('取证时的服务')
      await check('Redis 阻塞客户端 3 个')
      await check('缺少数据')
      await check('证据缺口')
      await check('冷却')
      assert.doesNotMatch(await js('document.querySelector("[data-investigation]").innerText'),/hidden-secret|mock-068-token|127\.0\.0\.1|ECONNRESET/)
      if (process.argv.includes('--preview')) {
        await js(`(() => {
          const panel = document.querySelector('section[aria-label="动态取证"]')
          panel.scrollIntoView({block:'center'})
          const steps = panel.querySelector('ol')
          steps.scrollTop = steps.scrollHeight
        })()`)
        await win.webContents.capturePage()
        await wait(900)
        const rect = await js(`(() => {
          const {x,y,width,height} = document.querySelector('section[aria-label="动态取证"]').getBoundingClientRect()
          return { x, y, width, height, viewport:innerWidth }
        })()`)
        const file = join(profile,'investigation.png')
        const frame = (await win.webContents.capturePage()).toPNG()
        const pixels = require('electron').nativeImage.createFromBuffer(frame)
        const scale = pixels.getSize().width / rect.viewport
        writeFileSync(file,pixels.crop({
          x:Math.floor(rect.x * scale), y:Math.floor(rect.y * scale),
          width:Math.ceil(rect.width * scale), height:Math.ceil(rect.height * scale)
        }).toPNG())
        console.log(file)
      }
      await click('收起取证')
      if (topology) {
        await click('查看影响')
        assert.equal(await js('document.querySelectorAll("[data-impact-id]").length'),2)
        await click('检查容器')
        await check('隔离测试节点')
        await click('确认检查')
        await wait(650)
        await click('刷新影响')
        const impact = await js('document.querySelector("[data-impact]").innerText')
        assert.match(impact,/订单查询/)
        assert.match(impact,/库存同步/)
        assert.match(impact,/未取得完整运行数据/)
        assert.doesNotMatch(impact,/hidden-secret|127\.0\.0\.1|ECONNRESET/)
        if (process.argv.includes('--preview')) {
          await js('document.querySelector("[data-impact]").scrollIntoView({block:"center"})')
          await win.webContents.capturePage()
          await wait(900)
          const rect = await js(`(() => {
            const {x,y,width,height} = document.querySelector('[data-impact]').getBoundingClientRect()
            return { x, y, width, height, viewport:innerWidth }
          })()`)
          const file = join(profile,'impact.png')
          const frame = (await win.webContents.capturePage()).toPNG()
          const pixels = require('electron').nativeImage.createFromBuffer(frame)
          const scale = pixels.getSize().width / rect.viewport
          writeFileSync(file,pixels.crop({
            x:Math.floor(rect.x * scale), y:Math.floor(rect.y * scale),
            width:Math.ceil(rect.width * scale), height:Math.ceil(rect.height * scale)
          }).toPNG())
          console.log(file)
        }
        await click('收起影响')
        await js(`window.api.insights.link({
          source:{connectionId:'mock-ssh',kind:'service',name:'订单接口'},
          target:{connectionId:'mock-db',kind:'database',name:'订单库'},basis:'本地隔离测试'
        })`)
        await click('查看关系')
        const relations = await js('document.querySelector("[data-relations]").innerText')
        assert.match(relations,/人工参考/)
        assert.match(relations,/服务拓扑 · 允许交接/)
        assert.match(relations,/服务拓扑 · 不可交接/)
        assert.doesNotMatch(relations,/hidden-secret|hidden-compose|其他环境数据库|127\.0\.0\.1/)
        assert.equal(await js('document.querySelectorAll("[data-relation-group]").length'),2)
        await fill('搜索资源关系','stock')
        assert.equal(await js('document.querySelectorAll("[data-relation-group]").length'),1)
        await click('收起关系')
        console.log('PASS 081: grouped references, projects, permissions and search')
        await click('交给 Agent')
        const choice = await js('document.querySelector("[aria-label=交接范围]").options[1]?.value')
        assert.ok(choice)
        assert.equal(await js('document.querySelector("[aria-label=交接范围]").options.length'),2)
        await choose('交接范围',choice)
        await click('预填到对话')
        await wait(400)
        const range = await js('document.querySelector("[data-task-scope]").innerText')
        assert.match(range,/隔离测试节点/)
        assert.match(range,/隔离数据库/)
        assert.doesNotMatch(range,/隔离缓存|其他环境数据库/)
        if (process.argv.includes('--preview')) {
          await win.webContents.capturePage()
          await wait(650)
          const file = join(profile,'handoff.png')
          writeFileSync(file,(await win.webContents.capturePage()).toPNG())
          console.log(file)
        }
        await js('document.querySelector("[aria-label=收起AI]")?.click() || document.querySelector(\'[aria-label="收起 AI"]\')?.click()')
        await wait(300)
        console.log('PASS 078: filtered event handoff and two selected targets')
        console.log('PASS 076: two services, confirmed health probe, refresh, redaction')
        await click('服务拓扑')
        await click('删除关系')
        await click('确认删除')
        await click('删除关系')
        await click('确认删除')
        assert.equal(await js('window.api.incidents.topology().then(r=>r.data.routes.length)'),0)
        await click('服务拓扑')
        await click('查看取证')
        await check('取证时的服务')
        await check('订单查询')
        await click('收起取证')
        console.log('PASS 075: create, update, apply, remove, historical topology report')
      }
      await click('自动诊断')
      await check('暂无策略')
      await js('const pick=document.querySelector("[aria-label=诊断目标]");pick.value="mock-ssh";pick.dispatchEvent(new Event("change",{bubbles:true}))')
      await wait(250)
      await js('document.querySelector("[aria-label=外部告警]").click()')
      await wait(200)
      await click('保存策略')
      await click('确认授权')
      await check('已授权')
      start = new Date().toISOString()
      await click('手动同步')
      await wait(700)
      await click('刷新策略')
      await check('最近一小时已用 1 次')
      await click('手动同步')
      await click('刷新策略')
      await check('最近一小时已用 1 次')
      if (process.argv.includes('--preview')) {
        await wait(3400)
        const file = join(profile,'auto.png')
        writeFileSync(file,(await win.webContents.capturePage()).toPNG())
        console.log(file)
      }
      await click('撤销授权')
      await click('确认撤销')
      await check('暂无策略')
      await click('自动诊断')
      await click('监控设置')
      await click('清除监控配置')
      await click('确认清除')
      assert.equal(await js('window.api.incidents.state().then(r=>r.data.hasToken)'),false)
      assert.equal(await js('window.api.incidents.list({}).then(r=>r.data.total)'),4)
      console.log('PASS 068/069/070/071/072/073/074: adaptive investigation, linked postmortem, analysis, auto grant, new event, quota, revoke, check failure, cooldown, brief, mock clipboard, configure, encrypted storage, loopback sync, dedup, claim, note, close')
      dependency.close()
      cache.close()
      localTarget.close()
      server.close()
      app.exit(0)
    } catch (error) { fail(error) }
  })
})
require(join(resolve(process.argv[2] || 'out'), 'main', 'index.js'))

