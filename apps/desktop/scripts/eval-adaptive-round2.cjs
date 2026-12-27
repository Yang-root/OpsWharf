// Isolated output check. Fixed sample values, no connection, SQL execution or model account.
const fs = require('node:fs')
async function run() {
  const { createServer } = await import('vite')
  const server = await createServer({configFile:false,plugins:[{
    name:'no-database',enforce:'pre',
    resolveId(id){ if (id.endsWith('/sql-objects.service')) return '\0no-database' },
    load(id){ if (id==='\0no-database') return "const blocked=()=>{throw Error('offline')}; export {blocked as listSqlObjectColumns,blocked as listSqlObjectNamespaces,blocked as listSqlObjectTables}" }
  }],server:{middlewareMode:true,watch:null},optimizeDeps:{noDiscovery:true}})
  const load = name => server.ssrLoadModule('/src/main/ai/' + name + '.ts')
  const [routing,agent,schema,copilot] = await Promise.all(
    ['answer-routing','cross-module','copilot-schema','copilot-prompt'].map(load)
  ).finally(()=>server.close())
  const generate = async prompt => {
    const response = await fetch('http://127.0.0.1:21596/api/generate',{
      method:'POST',body:JSON.stringify({model:'qwen2.5:0.5b',prompt,stream:false,
        options:{temperature:0,seed:116,num_ctx:4096,num_predict:300,num_thread:4}})
    })
    if (!response.ok) throw Error(await response.text())
    return (await response.json()).response
  }
  const text='Docker 容器为什么会自动重启？'
  const raw = await generate(agent.buildAgentTaskContract({text}).promptBlock+'\n用户问题：'+text)
  const source = {
    namespaces: async()=>[{name:'demo',isCurrent:true}],
    tables: async()=>['t_user','t_ad_order'].map(name=>({name,type:'table'})),
    columns: async(_,table)=>(table==='t_user'?['id','company_name']:['id','user_id','amount']).map(name=>({
      name,type:name==='company_name'?'varchar':'int',comment:name==='user_id'?'关联 t_user.id':''
    }))
  }
  const goal = '查询青松测试公司的订单信息'
  const block = await schema.collectSchemaBlock(source,'demo',goal+' SHOW COLUMNS FROM t_user')
  const query = await generate(copilot.composeCopilotPrompt({text:goal,context:{kind:'sql',connectionId:'sample',
    sql:'SHOW COLUMNS FROM t_user',recheck:'schema'}},null,'',block))
  const result={
    model:'qwen2.5:0.5b',concept:{text,raw,answer:routing.conciseExplanation(raw,text)},
    sample:routing.memoryAnswer({memoryUsed:922140672,memoryTotal:1821278208,memoryAvailable:695676928}),
    clarification:routing.imageBuildQuestion('在构建一个nginx镜像'),
    sql:{goal,block,query,executed:false}
  }
  fs.writeFileSync(process.argv[2],JSON.stringify(result,null,2)+'\n',{flag:'wx'})
}
run().catch(err=>{console.error(err);process.exitCode=1})
