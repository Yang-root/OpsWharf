import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdir, mkdtemp, rm, rmdir, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { listLocalDirectory, resolveLocalDirectory } from './sftp-local'

let root = ''

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'opswharf-sftp-local-'))
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

describe('sftp-local 本地目录浏览', () => {
  it('缺省返回 home 并按目录优先排序，包含大小与修改时间', async () => {
    await mkdir(join(root, 'zeta'))
    await mkdir(join(root, 'alpha'))
    await writeFile(join(root, 'b.txt'), 'bb')
    await writeFile(join(root, 'a.txt'), 'hello')

    const result = await listLocalDirectory(undefined, root)

    expect(result.path).toBe(root)
    expect(result.home).toBe(root)
    expect(result.parent).toBe(dirname(root))
    expect(result.truncated).toBe(false)
    expect(result.entries.map((entry) => entry.name)).toEqual(['alpha', 'zeta', 'a.txt', 'b.txt'])
    expect(result.entries[0].type).toBe('dir')
    const file = result.entries.find((entry) => entry.name === 'a.txt')
    expect(file?.type).toBe('file')
    expect(file?.size).toBe(5)
    expect(file?.modifiedAt).toBeGreaterThan(0)
  })

  it('支持子目录导航并由 parent 指回上级', async () => {
    await mkdir(join(root, 'logs'))
    await writeFile(join(root, 'logs', 'app.log'), 'line')

    const result = await listLocalDirectory(join(root, 'logs'), root)

    expect(result.path).toBe(join(root, 'logs'))
    expect(result.parent).toBe(root)
    expect(result.entries).toHaveLength(1)
    expect(result.entries[0]).toMatchObject({ name: 'app.log', type: 'file', size: 4 })
  })

  it('超过条目上限时截断并标记 truncated', async () => {
    await writeFile(join(root, 'a.txt'), 'a')
    await writeFile(join(root, 'b.txt'), 'b')
    await writeFile(join(root, 'c.txt'), 'c')

    const result = await listLocalDirectory(root, root, 2)

    expect(result.truncated).toBe(true)
    expect(result.entries).toHaveLength(2)
  })

  it('识别符号链接/目录联接为 link', async () => {
    const target = join(root, 'target')
    await mkdir(target)
    const link = join(root, 'link')
    await symlink(target, link, process.platform === 'win32' ? 'junction' : 'dir')

    const result = await listLocalDirectory(root, root)
    const entry = result.entries.find((item) => item.name === 'link')

    expect(entry?.type).toBe('link')
    await rmdir(link)
  })

  it('拒绝相对路径、文件与不存在的目录', async () => {
    const file = join(root, 'file.txt')
    await writeFile(file, 'x')

    await expect(resolveLocalDirectory('relative/path')).rejects.toThrow('绝对路径')
    await expect(resolveLocalDirectory(file)).rejects.toThrow('不是目录')
    await expect(resolveLocalDirectory(join(root, 'missing'))).rejects.toThrow('不存在')
    expect((await stat(root)).isDirectory()).toBe(true)
  })
})
