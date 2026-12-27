// Run from apps/desktop. Only synthetic fixtures are sent to loopback Ollama.
const fs = require('node:fs')
const path = require('node:path')
const samples = require('./adaptive-samples.json')
async function composer(server, dir) {
  const load = file => server.ssrLoadModule('/@fs/'+path.resolve(dir,file).replaceAll('\\','/'))
  const {buildAgentTaskContract} = await load('cross-module.ts')
  const {composeCopilotPrompt} = await load('copilot-prompt.ts')
  return (kind, sample) => {
    const text = Array.isArray(sample) ? sample[1] : sample
    const history = Array.isArray(sample) ? '上一轮用户问题：'+sample[0]+'\n' : ''
    if (['sql','mongodb','redis'].includes(kind)) return composeCopilotPrompt({text, context:{
      kind, database:'demo',collection:'sample',operation:'find',input:'',skip:0,limit:10,pattern:'',db:0,command:''
    }},null)
    return buildAgentTaskContract({text}).promptBlock+'\n'+history+'用户请求：'+text
  }
}
async function run() {
  const [baseline,output] = process.argv.slice(2)
  if (!output) throw Error('Supply baseline module directory and a new output file.')
  const {createServer} = await import('vite')
  const server = await createServer({configFile:false,server:{middlewareMode:true,watch:null},optimizeDeps:{noDiscovery:true}})
  let versions
  try {
    versions = await Promise.all([composer(server,baseline),composer(server,'src/main/ai')])
  } finally { await server.close() }
  const fd = fs.openSync(output,'wx')
  for (const [kind, group] of Object.entries(samples)) for (const sample of group) {
    const results = []
    for (const make of versions) {
      const res = await fetch('http://127.0.0.1:21596/api/generate',{method:'POST',
        body:JSON.stringify({model:'qwen2.5:0.5b',prompt:make(kind,sample),stream:false,
          options:{temperature:0,seed:116,num_ctx:4096,num_predict:180,num_thread:4}})})
      if (!res.ok) throw Error(await res.text())
      const data = await res.json()
      results.push({text:data.response,reason:data.done_reason,tokens:data.eval_count,ms:Math.round(data.total_duration/1e6)})
    }
    fs.writeSync(fd,JSON.stringify({kind,sample,before:results[0],after:results[1]})+'\n')
  }
  fs.closeSync(fd)
}
run().catch(err=>{console.error(err);process.exitCode=1})
