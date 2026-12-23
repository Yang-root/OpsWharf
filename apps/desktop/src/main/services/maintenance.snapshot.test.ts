import { mkdtemp, readFile, readdir, rm, writeFile, copyFile, link } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { verifySqliteFile } from '../connectors/maintenance.sqlite'
import { assertLeaseAction, checkedSnapshotPath, removeSnapshot, restoreSnapshot, verifySnapshot } from './maintenance.snapshot'
import { DAY } from './maintenance.model'

let root: string
let folder: string
let source: string
const verify = async (path: string) => verifySqliteFile(path)

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'opswharf-062-'))
  folder = join(root, 'sandboxes')
  source = join(root, 'sample.sqlite')
  const db = new DatabaseSync(source)
  try {
    db.exec('PRAGMA user_version=7; CREATE TABLE flags(value TEXT); INSERT INTO flags VALUES (42)')
  } finally {
    db.close()
  }
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

describe('真实 SQLite 独立快照', () => {
  it('隔离恢复、完整性与结构检查、清理不改变源文件', async () => {
    const before = await readFile(source)
    const { findings } = await restoreSnapshot(folder, source, verify)
    expect(findings.find(f => f.label === '副本可读')?.detail).toContain('user_version 7')
    expect(await readdir(folder)).toHaveLength(0)
    expect(await readFile(source)).toEqual(before)
  })
  it('拒绝活动文件、无效文件和检查失败的副本，不遗留半成品', async () => {
    await writeFile(source + '-wal', 'busy')
    await expect(restoreSnapshot(folder, source, verify)).rejects.toThrow('活动文件')
    await rm(source + '-wal')
    const result = await restoreSnapshot(folder, source, async () => null, { days: 1 })
    expect(result.lease).toBeUndefined()
    expect(result.findings.some(f => f.state === 'failed')).toBe(true)
    await writeFile(source, Buffer.alloc(4096))
    await expect(restoreSnapshot(folder, source, verify)).rejects.toThrow('文件头')
    expect(await readdir(folder)).toHaveLength(0)
  })
  it('主备路径不同但指向同一硬链接时仍拒绝演练', async () => {
    const alias = join(root, 'alias.db')
    await link(source, alias)
    await expect(restoreSnapshot(folder, source, verify, { primary: alias })).rejects.toThrow('独立文件')
  })
  it('主备相同时演练通过，备份不一致时不切换，拒绝同文件', async () => {
    const primary = join(root, 'primary.db')
    await copyFile(source, primary)
    const ok = await restoreSnapshot(folder, source, verify, { primary })
    expect(ok.findings.some(f => f.label === '模拟切换')).toBe(true)
    const db = new DatabaseSync(primary)
    db.exec('INSERT INTO flags VALUES (23)')
    db.close()
    const stopped = await restoreSnapshot(folder, source, verify, { primary })
    expect(stopped.findings.some(f => f.label === '演练已停止')).toBe(true)
    await expect(restoreSnapshot(folder, source, verify, { primary: source })).rejects.toThrow('独立文件')
  })
  it('拒绝受保护、未到期、过期版本和内容变化的回收请求', async () => {
    const { lease } = await restoreSnapshot(folder, source, verify, { days: 1 })
    if (!lease) throw new Error('未创建')
    const request = { id: lease.id, revision: 1, action: 'reclaim' as const }
    expect(() => assertLeaseAction(lease, request, Date.now())).toThrow('到期')
    const later = Date.now() + 2 * DAY
    expect(() => assertLeaseAction({ ...lease, protected: true }, request, later)).toThrow('受保护')
    expect(() => assertLeaseAction({ ...lease, revision: 2 }, request, later)).toThrow('更新')
    assertLeaseAction(lease, request, later)
    expect((await verifySnapshot(folder, lease, verify)).every(f => f.state === 'pass')).toBe(true)
    const path = await checkedSnapshotPath(folder, lease)
    const db = new DatabaseSync(path)
    db.exec('INSERT INTO flags VALUES (21)')
    db.close()
    await expect(removeSnapshot(folder, lease)).rejects.toThrow('已变化')
    expect(await readdir(folder)).toHaveLength(1)
  })
})
