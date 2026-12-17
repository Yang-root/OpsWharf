// 从桌面端安装的 Babel 读取语法树，只读源文件，不加载应用。
const fs = require('node:fs')
const path = require('node:path')
const root = path.resolve(__dirname,'../../apps/desktop')
const ts = require(require.resolve('@babel/parser',{paths:[root]}))
const list = fs.readdirSync(path.join(root,'src'),{recursive:true})
  .map(f=>f.replaceAll('\\','/')).filter(f=>/\.tsx?$/.test(f)&&!/(\.test|\.d)\.tsx?$/.test(f)).sort()
const files = new Set(list)
const edges = [], channels = {}, tools = {}, count = {}, lengths = []
const line = (sf,node) => node.loc.start.line
for (const f of list) {
  const text = fs.readFileSync(path.join(root,'src',f),'utf8')
  const sf = ts.parse(text,{sourceType:'module',plugins:f.endsWith('tsx')?['typescript','jsx']:['typescript']})
  const layer = f.startsWith('main/') && f.split('/').length>2 ? f.split('/').slice(0,2).join('/') : f.split('/')[0]
  count[layer] = (count[layer]||0)+1
  lengths.push([text.trimEnd().split('\n').length,f])
  function visit(n) {
    if (n.type==='ImportDeclaration'&&n.importKind!=='type'&&(!n.specifiers.length||n.specifiers.some(s=>s.importKind!=='type'))) {
      const spec = n.source.value
      const stem = spec.startsWith('.') ? path.posix.join(path.posix.dirname(f),spec) :
        spec.replace(/^@shared\//,'shared/').replace(/^@renderer\//,'renderer/src/')
      const target = ['.ts','.tsx','/index.ts','/index.tsx'].map(s=>stem+s).find(s=>files.has(s))
      if (target) edges.push({from:f,line:line(sf,n),to:target})
    }
    if (n.type==="CallExpression"&&n.arguments.length&&n.arguments[0]?.type==="StringLiteral") {
      const fn = text.slice(n.callee.start,n.callee.end)
      const insight = (f==='main/controllers/insights.controller.ts' && fn==='register') ||
        (f==='preload/insights.ts' && fn==='call')
      const kind = f.startsWith('main/controllers/')&&(fn.endsWith('.handle')||insight) ? 'handle' :
        f.startsWith('preload/')&&(fn==='invoke'||insight) ? 'invoke' : null
      const channel = (insight?'insights:':'')+n.arguments[0].value
      if (kind) (channels[channel]??={})[kind]=f+':'+line(sf,n)
    }
    if (f==='main/ai/mcp/tools.ts'&&n.type==="ObjectProperty"&&n.key.name==='name'&&
      n.value.type==="StringLiteral"&&n.value.value.startsWith('ops_')) tools[n.value.value]=line(sf,n)
    for(const value of Object.values(n)) for(const child of Array.isArray(value)?value:[value]) if(child?.type && typeof child.type==='string') visit(child)
  }
  visit(sf)
}
const deps = Object.groupBy(edges,e=>e.from)
let seq=0
const stack=[], active=new Set(), order=new Map(), low=new Map(), cycles=[]
function walk(f) {
  order.set(f,seq)
  low.set(f,seq++)
  stack.push(f)
  active.add(f)
  for (const {to} of deps[f]||[]) {
    if (!order.has(to)) {
      walk(to)
      low.set(f,Math.min(low.get(f),low.get(to)))
    } else if (active.has(to)) low.set(f,Math.min(low.get(f),order.get(to)))
  }
  if (order.get(f)!==low.get(f)) return
  const group=[]
  do {
    const next=stack.pop()
    group.push(next)
    active.delete(next)
  } while (group.at(-1)!==f)
  if (group.length>1) cycles.push(group)
}
list.forEach(f=>{if(!order.has(f)) walk(f)})
const reverse=edges.filter(e=>/^main\/(models|connectors)\//.test(e.from)&&/^main\/(services|controllers)\//.test(e.to))
const viewToMain=edges.filter(e=>e.from.startsWith('renderer/')&&e.to.startsWith('main/'))
const summary={files:list.length,count,largest:lengths.sort((a,b)=>b[0]-a[0]).slice(0,12),
  handles:Object.values(channels).filter(v=>v.handle).length,invokes:Object.values(channels).filter(v=>v.invoke).length,
  unmatched:Object.keys(channels).filter(k=>!channels[k].handle||!channels[k].invoke),
  toolCount:Object.keys(tools).length,reverse,viewToMain,cycles}
const output=JSON.stringify({summary,tools,channels},null,2)
if(process.argv.includes('--save')) fs.writeFileSync(path.join(__dirname,'inventory.json'),output+'\n')
console.log(JSON.stringify(summary))
