import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { readConnections, rememberHostKey } from '../models/connection.repository'
import { getSecret, listSecretIds, setSecret } from '../models/secret.store'
import { importConnections, removeConnection, saveConnection } from './connection.service'

const mock = vi.hoisted(() => ({ dir: '', fail: false }))
vi.mock('electron', () => ({
  app: { getPath: () => mock.dir },
  BrowserWindow: { getFocusedWindow: () => null },
  dialog: { showOpenDialog: async () => ({ filePaths: [mock.dir + '/import.json'] }) },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (text: string) => {
      if (mock.fail && text === 'bad-key') throw new Error('bad-key')
      return Buffer.from(text)
    },
    decryptString: (data: Buffer) => data.toString()
  }
}))

const input = {
  name: '隔离节点', type: 'ssh', host: 'local.invalid', port: 22,
  username: 'ops', password: 'original', env: 'test', readonly: true, database: ''
} as const

beforeEach(async () => {
  mock.dir = await mkdtemp(join(tmpdir(), 'ops079-'))
  mock.fail = false
})
afterEach(async () => {
  await rm(mock.dir, { recursive: true, force: true })
})

it('并发新增、导入、删除与首次固定指纹保留所有独立修改', async () => {
  const [a, b] = await Promise.all([saveConnection(input), saveConnection({ ...input, name: 'B' })])
  await writeFile(join(mock.dir, 'import.json'), JSON.stringify([{ ...input, name: 'D' }]))
  await Promise.all([
    removeConnection(b.id), importConnections(), importConnections(),
    saveConnection({ ...input, name: 'C' }), rememberHostKey(a.id, 'pinned', a.updatedAt),
    setSecret('other', 'value')
  ])
  const list = await readConnections()
  expect(list.map(c => c.name).sort()).toEqual(['C', 'D', input.name])
  expect(list.find(c => c.id === a.id)?.hostKeyFingerprint).toBe('pinned')
  expect(await getSecret(b.id)).toBeNull()
  expect(await getSecret(a.id)).toBe('original')
  expect(await getSecret('other')).toBe('value')
})

it('同一修订只能提交一次，旧 SSH 回调不写入新目标', async () => {
  const a = await saveConnection(input)
  const edit = { ...input, id: a.id, expectedUpdatedAt: a.updatedAt }
  const results = await Promise.allSettled([saveConnection({ ...edit, port: 23 }), saveConnection(edit)])
  expect(results.map(r => r.status).sort()).toEqual(['fulfilled', 'rejected'])
  await expect(saveConnection({ ...input, id: a.id })).rejects.toThrow('重新编辑')
  expect(await rememberHostKey(a.id, 'old', a.updatedAt)).toBe(false)
  expect((await readConnections())[0].port).toBe(23)
})

it('独立进程持锁时等待，释放后保留它写入的连接', async () => {
  const child = spawn(process.execPath, ['-e', `
    const db = new (require('node:sqlite').DatabaseSync)('connections.lock.sqlite')
    db.exec('BEGIN IMMEDIATE')
    console.log('locked')
    process.stdin.once('data', data => {
      require('node:fs').writeFileSync('connections.json', data)
      db.close()
      process.exit()
    })
  `], { cwd: mock.dir, windowsHide: true })
  const exited = once(child, 'exit')
  try {
    await once(child.stdout, 'data')
    const pending = saveConnection(input)
    await new Promise(resolve => setTimeout(resolve, 65))
    expect(await readConnections()).toEqual([])
    const external = { ...input, password: undefined, id: 'external', createdAt: '1', updatedAt: '1' }
    child.stdin.end(JSON.stringify({ version: 1, connections: [external] }))
    await pending
    expect((await readConnections()).map(c => c.id)).toContain('external')
    expect(await readConnections()).toHaveLength(2)
  } finally {
    if (!child.stdin.writableEnded) child.kill()
    await exited
  }
})

it('第二项加密失败时恢复新建和编辑前状态，错误中不含密钥', async () => {
  mock.fail = true
  const bad = { ...input, password: 'changed', privateKey: 'bad-key' }
  await expect(saveConnection(bad)).rejects.toThrow(/^凭据保存失败，连接配置已回退/)
  expect(await readConnections()).toEqual([])
  expect(await listSecretIds()).toHaveLength(0)
  const a = await saveConnection(input)
  const before = await readConnections()
  await expect(saveConnection({ ...bad, id: a.id, expectedUpdatedAt: a.updatedAt, port: 33 }))
    .rejects.toThrow('已回退')
  expect(await readConnections()).toEqual(before)
  expect(await getSecret(a.id)).toBe('original')
  expect(await getSecret(a.id + ':privateKey')).toBeNull()
})
it('显式轮换清除其他认证项，旧修订失效，审计和连接不含明文',async()=>{
  const a=await saveConnection({...input,privateKey:'fake-private',passphrase:'fake-phrase'})
  const rotate={...input,id:a.id,expectedUpdatedAt:a.updatedAt,rotateCredentials:true,password:'replacement-secret'}
  const result=await saveConnection(rotate)
  expect(result.updatedAt).not.toEqual(a.updatedAt)
  expect(result.credentialRotatedAt).toBeTruthy()
  expect(await getSecret(a.id)).toBe(rotate.password)
  expect(await getSecret(a.id+':privateKey')).toBeNull()
  expect(await getSecret(a.id+':passphrase')).toBeNull()
  await expect(saveConnection(rotate)).rejects.toThrow('已更新')
  const {readFile}=await import('node:fs/promises')
  const log=await readFile(join(mock.dir,'ai-audit.jsonl'),'utf8')
  expect(log).toContain('connection:rotate')
  expect(log+JSON.stringify(result)).not.toContain(rotate.password)
})

it('空轮换与加密失败保持原凭据和连接修订',async()=>{
  const a=await saveConnection(input)
  const rotate={...input,id:a.id,expectedUpdatedAt:a.updatedAt,rotateCredentials:true,password:''}
  await expect(saveConnection(rotate)).rejects.toThrow(/新密码/)
  mock.fail=true
  await expect(saveConnection({...rotate,privateKey:'bad-key'})).rejects.toThrow(/回退/)
  expect(await getSecret(a.id)).toBe(input.password)
  expect((await readConnections())[0].updatedAt).toBe(a.updatedAt)
})
it('轮换测试只传新凭据，不因旧私钥有效而误报通过',async()=>{
  const {testConnection}=await import('./connection.service')
  const ssh=await import('../connectors/ssh.connector')
  const inspect=vi.spyOn(ssh,'testSshConnection').mockResolvedValue(undefined)
  try {
    const a=await saveConnection({...input,privateKey:'old-private',passphrase:'old-phrase'})
    const form={...input,id:a.id,expectedUpdatedAt:a.updatedAt,rotateCredentials:true,password:'only-new'}
    expect((await testConnection(form)).ok).toBe(true)
    expect(inspect).toHaveBeenCalledWith(expect.objectContaining({password:'only-new',privateKey:'',passphrase:''}))
    expect(await getSecret(a.id)).toBe(input.password)
    expect(await getSecret(a.id+':privateKey')).toBe('old-private')
  } finally {inspect.mockRestore()}
})

it('同目标部署期间轮换被拒绝且不修改原连接',async()=>{
  const {claimDeployment}=await import('./deployment-lock')
  const a=await saveConnection(input)
  const lock=claimDeployment(a.id)
  try {
    await expect(saveConnection({...input,id:a.id,expectedUpdatedAt:a.updatedAt,rotateCredentials:true,password:'replacement'}))
      .rejects.toThrow(/正在/)
    expect(await getSecret(a.id)).toBe(input.password)
    expect((await readConnections())[0].updatedAt).toBe(a.updatedAt)
  } finally {lock.release()}
})
