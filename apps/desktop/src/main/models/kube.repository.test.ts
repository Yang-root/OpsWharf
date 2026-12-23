import { beforeEach, describe, expect, it, vi } from 'vitest'
import { loadCluster, saveCluster, type KubeStore } from './kube.repository'

const fake = vi.hoisted(() => ({ encrypted: '', available: true }))
vi.mock('electron', () => ({ app:{getPath:()=>'isolated'}, safeStorage:{
  isAsyncEncryptionAvailable: async () => fake.available,
  getSelectedStorageBackend: () => 'mock',
  encryptStringAsync: async (s:string) => Buffer.from(s).reverse(),
  decryptStringAsync: async (b: Buffer) => ({ result: b.reverse().toString() })
} }))
vi.mock('./json-file', () => ({
  writeJsonFile: async (_path:string, data:string) => { fake.encrypted = data },
  readJsonFile: async () => fake.encrypted || null
}))
const store: KubeStore = {
  ref: { connectionId:'ssh',revision:'rev1',env:'test',context:'cluster',endpoint:'https://synthetic.invalid',
    fingerprint:'config-fingerprint',scope:'demo',writable:false,k3s:true }, runs:[]
}
describe('107 集群加密引用', () => {
  beforeEach(() => { fake.encrypted = ''; fake.available = true })
  it('只落密文并拒绝跨连接替换', async () => {
    await saveCluster(store)
    expect(fake.encrypted).not.toContain('config-fingerprint')
    expect(await loadCluster('ssh')).toEqual(store)
    await expect(loadCluster('other')).rejects.toThrow('异常')
  })
  it('系统加密不可用时禁止明文降级', async () => {
    fake.available = false
    await expect(saveCluster(store)).rejects.toThrow('加密')
    expect(fake.encrypted).toBe('')
  })
})
