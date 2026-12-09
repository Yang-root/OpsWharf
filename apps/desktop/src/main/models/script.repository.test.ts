import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { ScriptInput } from '../../shared/api'

const paths = vi.hoisted(() => ({ userData: '' }))

vi.mock('electron', () => ({
  app: {
    getPath: () => paths.userData
  }
}))

import {
  MAX_VERSIONS,
  readScript,
  readScriptVersions,
  readScripts,
  removeScript,
  saveScript,
  scriptContentHash
} from './script.repository'

const base: ScriptInput = {
  name: '磁盘检查',
  connectionId: 'conn-1',
  interpreter: 'bash',
  content: 'df -h\n',
  args: [],
  workdir: '',
  timeoutMs: 60_000
}

describe('脚本仓储', () => {
  beforeAll(async () => {
    paths.userData = await mkdtemp(join(tmpdir(), 'ops-scripts-'))
  })

  afterAll(async () => {
    if (paths.userData) await rm(paths.userData, { recursive: true, force: true })
  })

  it('新建脚本为版本 1 并计算哈希', async () => {
    const created = await saveScript(base)
    expect(created.version).toBe(1)
    expect(created.contentHash).toHaveLength(64)
    expect(created.contentHash).toBe(scriptContentHash(base))

    const items = await readScripts()
    expect(items.map((item) => item.id)).toContain(created.id)
    await expect(readScript(created.id)).resolves.toMatchObject({ name: '磁盘检查' })
  })

  it('更新时版本递增并保留最近 5 个历史版本', async () => {
    const created = await saveScript({ ...base, name: '日志检查' })
    for (let i = 0; i < 7; i += 1) {
      await saveScript({ ...base, id: created.id, content: `echo ${i}\n` })
    }

    const current = await readScript(created.id)
    expect(current?.version).toBe(8)
    expect(current?.content).toBe('echo 6\n')

    const versions = await readScriptVersions(created.id)
    expect(versions).toHaveLength(MAX_VERSIONS)
    expect(versions[0].version).toBe(7)
    expect(versions[MAX_VERSIONS - 1].version).toBe(3)
  })

  it('哈希覆盖参数、工作目录与超时', () => {
    const hash = scriptContentHash(base)
    expect(scriptContentHash({ ...base, args: ['a b'] })).not.toBe(hash)
    expect(scriptContentHash({ ...base, workdir: 'logs' })).not.toBe(hash)
    expect(scriptContentHash({ ...base, timeoutMs: 1_000 })).not.toBe(hash)
    expect(scriptContentHash({ ...base, interpreter: 'sh' })).not.toBe(hash)
  })

  it('删除脚本同时清理历史版本', async () => {
    const created = await saveScript({ ...base, name: '待删除' })
    await saveScript({ ...base, id: created.id, content: 'echo 2\n' })
    await removeScript(created.id)

    await expect(readScript(created.id)).resolves.toBeNull()
    await expect(readScriptVersions(created.id)).resolves.toEqual([])
  })

  it('更新不存在的脚本给出可读错误', async () => {
    await expect(saveScript({ ...base, id: 'missing' })).rejects.toThrow('脚本不存在')
  })
})
