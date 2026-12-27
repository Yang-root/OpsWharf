// Disposable loopback fixtures only. No desktop connections or credentials.
const {execFileSync,spawnSync} = require('node:child_process')
const {randomBytes} = require('node:crypto')
const {join} = require('node:path')
const assert = require('node:assert/strict')
const root = randomBytes(18).toString('hex')
const reader = randomBytes(18).toString('hex')
const env = {...process.env,MYSQL_ROOT_PASSWORD:root,MYSQL_PWD:root,POSTGRES_PASSWORD:root}
const docker = (args,input) => execFileSync('docker',args,{encoding:'utf8',env,input,timeout:90000,
  stdio:['pipe','pipe','pipe'],windowsHide:true}).trim()
assert.match(env.DOCKER_HOST || docker(['context','inspect','--format','{{.Endpoints.docker.Host}}']),/^(?:npipe:|unix:)/)
const tables = [
  'CREATE TABLE t_user(id INT PRIMARY KEY, company_name VARCHAR(50))',
  'CREATE TABLE t_ad_order(id INT PRIMARY KEY, user_id INT, FOREIGN KEY(user_id) REFERENCES t_user(id))',
  "INSERT INTO t_user VALUES(1,'Alpine'),(2,'Birch')",
  'INSERT INTO t_ad_order VALUES(77,1),(88,2)'
].join(';\n')+';\n'
const ids=[]
async function run(){
  for(const mysql of [true,false]){
    const port=mysql?3306:5432
    const id=docker(['run','--rm','-d','--pull=never','-p','127.0.0.1::'+port,'--label','opswharf.fixture=116',
      '-e',mysql?'MYSQL_ROOT_PASSWORD':'POSTGRES_PASSWORD',mysql?'mysql:8.4':'postgres:16'])
    assert.match(id,/^[0-9a-f]{64}$/)
    ids.push(id)
    const ready=mysql?['mysqladmin','ping','-h127.0.0.1','--silent']:['pg_isready','-h','127.0.0.1','-U','postgres']
    for(let n=0;;n++){
      try{docker(['exec',id,...ready]);break}catch{if(n>=90)throw Error('fixture startup timeout')}
      await new Promise(resolve=>setTimeout(resolve,1000))
    }
    const name=mysql?'MYSQL':'POSTGRES'
    const prefix='OPS_TEST_'+name
    env[prefix]='1'
    env[prefix+'_HOST']='127.0.0.1'
    env[prefix+'_PORT']=docker(['port',id,port+'/tcp']).split(':').at(-1)
    assert.match(env[prefix+'_PORT'],/^\d+$/)
    env[prefix+'_USER']='ops_test'
    env[prefix+'_PASSWORD']=reader
    env[prefix+'_DATABASE']=mysql?'shop':'postgres'
    if(mysql){
      docker(['exec','-i','-e','MYSQL_PWD',id,'mysql','-uroot'],
        'CREATE DATABASE shop; USE shop;\n'+tables+
        "CREATE TABLE users(id INT,name VARCHAR(8),city VARCHAR(8)); INSERT INTO users VALUES(1,'a','a'),(2,'b','b'),(3,'c','c');"+
        'CREATE TABLE orders(id INT); INSERT INTO orders VALUES '+Array.from({length:1000},(_,i)=>'('+i+')').join(',')+';'+
        "CREATE USER 'ops_test'@'%' IDENTIFIED BY '"+reader+"'; GRANT SELECT ON shop.* TO 'ops_test'@'%';")
    } else docker(['exec','-i',id,'psql','-U','postgres','-v','ON_ERROR_STOP=1'],tables+
      "CREATE ROLE ops_test LOGIN PASSWORD '"+reader+"'; GRANT SELECT ON ALL TABLES IN SCHEMA public TO ops_test;")
  }
  const result=spawnSync(process.execPath,['node_modules/vitest/vitest.mjs','run','--maxWorkers=2',
    'adaptive-db.integration.test.ts','mysql.connector.integration.test.ts','postgres.connector.integration.test.ts'],
    {cwd:join(__dirname,'..'),stdio:'inherit',env:{...env,OPS_TEST_ADAPTIVE_DB:'1'},windowsHide:true,timeout:120000})
  if(result.status!==0)process.exitCode=1
}
run().catch(()=>{console.error('Database fixture failed');process.exitCode=1}).finally(()=>{
  for(const id of ids) {
    try { docker(['stop','-t','3',id]);console.log('Removed isolated fixture',id.slice(0,12)) }
    catch { console.error('Check temporary container',id);process.exitCode=1 }
  }
})
