import { expect,it,vi } from 'vitest'
import { mkdtemp,readFile,readdir,rmdir,unlink,writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chooseConfig,consumeConfig,loadImports,parseConfig,saveImports,selectConfig,withConfig } from './k8s-graph-config'

const store = vi.hoisted(()=>({dir:'',available:true}))
vi.mock('electron',()=>({app:{getPath:()=>store.dir},safeStorage:{
  isAsyncEncryptionAvailable:async()=>store.available,getSelectedStorageBackend:()=> 'test',
  encryptStringAsync:async (text:string)=>Buffer.from(text.split('').reverse().join('')),
  decryptStringAsync:async (data:Buffer)=>({result:data.toString().split('').reverse().join('')})
}}))
const data = {kind:'Config',apiVersion:'v1',clusters:[{name:'c',cluster:{server:'https://test'}}],
  users:[{name:'u',user:{token:'dummy-credential'}},{name:'x',user:{token:'other-credential'}}],
  contexts:[{name:'demo',context:{user:'u',cluster:'c'}}]}
const input = {ticket:'',context:'demo',namespace:'ns',env:'prod' as const,writable:false}
const parse = (d:unknown)=>parseConfig(JSON.stringify(d))
it('preserves only the selected inline credential, never in target metadata',()=>{
  const item = selectConfig(parse(data),input)
  expect(item.config).toContain('dummy-credential')
  expect(item.config).not.toContain('other-credential')
  expect(item.target.readOnly).toBe(true)
  expect(JSON.stringify(item.target)).not.toContain('credential')
})
it.each([{exec:{}},{tokenFile:'file'},{'client-key':'file'},{'auth-provider':{}},{password:'pass'}])('rejects external authentication %j',user=>{
  expect(()=>selectConfig(parse({...data,users:[{name:'u',user}]}),input)).toThrow()
})
it.each([{server:'http://test'},{server:'https://user@host'},{'certificate-authority':'path'},
  {'insecure-skip-tls-verify':true},{'proxy-url':'https://proxy'}])('rejects unsafe API settings %j',options=>{
  const cluster = {server:'https://test',...options}
  expect(()=>selectConfig(parse({...data,clusters:[{name:'c',cluster}]}),input)).toThrow()
})
it('rejects invalid context, namespace, duplicate data and oversized input',()=>{
  expect(()=>selectConfig(parse(data),{...input,namespace:'--all'})).toThrow()
  expect(()=>selectConfig(parse(data),{...input,context:'other'})).toThrow()
  expect(()=>parse({...data,contexts:[...data.contexts,...data.contexts]})).toThrow()
  expect(()=>parseConfig('x'.repeat(1048577))).toThrow()
})
it('binds a one-time ticket to its window, fails closed without encryption, cleans temporary material',async()=>{
  store.dir=await mkdtemp(join(tmpdir(),'ops-115-test-'))
  const path=join(store.dir,'input')
  try {
    await writeFile(path,JSON.stringify(data))
    const choice=await chooseConfig(123,path)
    expect(Object.keys(choice)).toEqual(['ticket','contexts'])
    const request={...input,ticket:choice.ticket}
    expect(()=>consumeConfig(321,request)).toThrow()
    const item=consumeConfig(123,request)
    expect(()=>consumeConfig(123,request)).toThrow()
    store.available=false
    await expect(saveImports([item])).rejects.toThrow()
    store.available=true
    await saveImports([item])
    expect(await readFile(join(store.dir,'k8s-imports.json'),'utf8')).not.toContain('dummy-credential')
    expect(await loadImports()).toEqual([item])
    await expect(withConfig(item,async()=>{throw Error('test interruption')})).rejects.toThrow('test interruption')
    expect((await readdir(store.dir)).sort()).toEqual(['input','k8s-imports.json'])
    await saveImports([])
    expect(await loadImports()).toEqual([])
  } finally {
    store.available=true
    await unlink(path)
    await unlink(join(store.dir,'k8s-imports.json')).catch(()=>{})
    await rmdir(store.dir)
  }
})
