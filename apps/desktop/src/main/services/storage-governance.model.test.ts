import { describe, expect, it } from 'vitest'
import {
  assertStorageCleanupPath,
  buildStorageCleanupScript,
  buildStorageFindCommand,
  buildStorageInspectScript,
  buildStorageRules,
  buildStorageScanReport,
  classifyStorageFile,
  formatStorageBytes,
  normalizeStorageCleanupPaths,
  normalizeStorageRoot,
  normalizeStorageScanInput,
  parseStorageCleanupOutput,
  parseStorageDuOutput,
  parseStorageFindOutput,
  parseStorageInspectOutput,
  STORAGE_MAX_CANDIDATES
} from './storage-governance.model'

const NOW = Date.parse('2026-12-11T12:00:00.000Z')
const DAY = 86_400_000
const MB = 1024 * 1024

function file(path: string, size: number, daysAgo: number) {
  return { path, size, modifiedAtMs: NOW - daysAgo * DAY }
}

const DEFAULT_INPUT = normalizeStorageScanInput({
  connectionId: 'conn-a',
  roots: ['/var/log']
})
const RULES = buildStorageRules(DEFAULT_INPUT)

describe('normalizeStorageScanInput', () => {
  it('归一化目录并填充默认值', () => {
    const input = normalizeStorageScanInput({
      connectionId: ' conn-a ',
      roots: ['/var/log/', '/var//tmp'],
      maxDepth: 4,
      activeMinutes: 120,
      growthDays: 3,
      logRetentionDays: 10,
      archiveRetentionDays: 40,
      largeFileMb: 1024,
      largeFileAgeDays: 14
    })

    expect(input).toEqual({
      connectionId: 'conn-a',
      roots: ['/var/log', '/var/tmp'],
      maxDepth: 4,
      activeMinutes: 120,
      growthDays: 3,
      logRetentionDays: 10,
      archiveRetentionDays: 40,
      largeFileMb: 1024,
      largeFileAgeDays: 14
    })
  })

  it('默认值符合首批规则', () => {
    const input = normalizeStorageScanInput({ connectionId: 'c', roots: ['/data'] })
    expect(input.maxDepth).toBe(3)
    expect(input.activeMinutes).toBe(60)
    expect(input.growthDays).toBe(7)
    expect(input.logRetentionDays).toBe(7)
    expect(input.archiveRetentionDays).toBe(30)
    expect(input.largeFileMb).toBe(512)
    expect(input.largeFileAgeDays).toBe(7)
  })

  it('拒绝根目录、相对路径、越界路径与受保护目录', () => {
    expect(() => normalizeStorageRoot('/')).toThrow('根目录')
    expect(() => normalizeStorageRoot('var/log')).toThrow('绝对路径')
    expect(() => normalizeStorageRoot('/var/../etc')).toThrow('..')
    expect(() => normalizeStorageRoot('/var/lib/mysql')).toThrow('受保护')
    expect(() => normalizeStorageRoot('/etc')).toThrow('受保护')
    expect(() => normalizeStorageRoot('/var/log\napp')).toThrow('控制字符')
  })

  it('限制目录数量与数值范围', () => {
    expect(() =>
      normalizeStorageScanInput({
        connectionId: 'c',
        roots: ['/a', '/b', '/c', '/d', '/e', '/f']
      })
    ).toThrow('最多扫描')
    expect(() =>
      normalizeStorageScanInput({ connectionId: 'c', roots: ['/a'], maxDepth: 0 })
    ).toThrow('扫描深度')
    expect(() =>
      normalizeStorageScanInput({ connectionId: 'c', roots: ['/a'], activeMinutes: 5 })
    ).toThrow('活跃窗口')
    expect(() =>
      normalizeStorageScanInput({ connectionId: 'c', roots: ['/a'], largeFileMb: 0 })
    ).toThrow('大文件阈值')
  })
})

describe('parseStorageFindOutput', () => {
  it('解析文件、软链接与无法解析的记录', () => {
    const raw =
      `f\t2048\t${(NOW - 8 * DAY) / 1000}\t/var/log/app.log\0` +
      `l\t0\t${NOW / 1000}\t/var/log/current\0` +
      'bad-record\0'

    const parsed = parseStorageFindOutput(raw)
    expect(parsed.files).toEqual([
      { path: '/var/log/app.log', size: 2048, modifiedAtMs: (NOW - 8 * DAY) / 1000 * 1000 }
    ])
    expect(parsed.symlinkCount).toBe(1)
    expect(parsed.malformed).toBe(1)
    expect(parsed.truncated).toBe(false)
  })

  it('末尾不完整记录被丢弃并标记截断', () => {
    const raw = `f\t10\t${NOW / 1000}\t/var/log/a.log\0f\t20\t`
    const parsed = parseStorageFindOutput(raw)
    expect(parsed.files).toHaveLength(1)
    expect(parsed.truncated).toBe(true)
  })

  it('解析 du 输出', () => {
    expect(parseStorageDuOutput('12345\t/var/log\n')).toBe(12345 * 1024)
    expect(parseStorageDuOutput('du: cannot access')).toBeNull()
  })
})

describe('classifyStorageFile', () => {
  it('活跃文件、受保护文件永不进入候选', () => {
    expect(classifyStorageFile(file('/var/log/app.log', 10 * MB, 0.01), RULES, NOW, 60)).toEqual({
      kind: 'excluded',
      reason: 'active'
    })
    expect(classifyStorageFile(file('/etc/app.log', 10 * MB, 8), RULES, NOW, 60)).toEqual({
      kind: 'excluded',
      reason: 'protected'
    })
    expect(classifyStorageFile(file('/data/db.sql', 10 * MB, 60), RULES, NOW, 60)).toEqual({
      kind: 'excluded',
      reason: 'protected'
    })
    expect(classifyStorageFile(file('/home/u/.ssh/id_rsa', 10 * MB, 60), RULES, NOW, 60)).toEqual({
      kind: 'excluded',
      reason: 'protected'
    })
  })

  it('过期日志达到保留期与最小大小才进入候选', () => {
    const hit = classifyStorageFile(file('/var/log/app.log', 10 * MB, 8), RULES, NOW, 60)
    expect(hit.kind).toBe('candidate')
    if (hit.kind === 'candidate') expect(hit.rule.id).toBe('logs')

    expect(classifyStorageFile(file('/var/log/app.log', 10 * MB, 3), RULES, NOW, 60)).toEqual({
      kind: 'excluded',
      reason: 'below-threshold'
    })
    expect(classifyStorageFile(file('/var/log/app.log', 100 * 1024, 8), RULES, NOW, 60)).toEqual({
      kind: 'excluded',
      reason: 'below-threshold'
    })
  })

  it('历史制品与大文件按各自阈值命中', () => {
    const archive = classifyStorageFile(file('/data/release.tar.gz', 5 * MB, 31), RULES, NOW, 60)
    expect(archive.kind).toBe('candidate')
    if (archive.kind === 'candidate') expect(archive.rule.id).toBe('archives')

    const large = classifyStorageFile(file('/data/big.bin', 600 * MB, 8), RULES, NOW, 60)
    expect(large.kind).toBe('candidate')
    if (large.kind === 'candidate') expect(large.rule.id).toBe('large-files')

    expect(classifyStorageFile(file('/data/big.bin', 600 * MB, 3), RULES, NOW, 60)).toEqual({
      kind: 'excluded',
      reason: 'below-threshold'
    })
    expect(classifyStorageFile(file('/data/readme.txt', 10, 60), RULES, NOW, 60)).toEqual({
      kind: 'excluded',
      reason: 'below-threshold'
    })
  })
})

describe('buildStorageScanReport', () => {
  it('汇总候选、增长近似与根目录状态，失败目录不影响其他目录', () => {
    const input = normalizeStorageScanInput({
      connectionId: 'conn-a',
      roots: ['/var/log', '/data']
    })
    const report = buildStorageScanReport({
      now: NOW,
      connection: { connectionId: 'conn-a', connectionName: '主机 A', env: 'test' },
      input,
      roots: [
        {
          path: '/var/log',
          duBytes: 100 * MB,
          find: {
            files: [
              file('/var/log/app.log', 10 * MB, 8),
              file('/var/log/current.log', 20 * MB, 0.01),
              file('/var/log/other.txt', 1 * MB, 10)
            ],
            symlinkCount: 1,
            malformed: 0,
            truncated: false
          }
        },
        {
          path: '/data',
          duBytes: null,
          duError: 'du: Permission denied',
          find: { files: [], symlinkCount: 0, malformed: 0, truncated: false },
          findError: 'find: Permission denied'
        }
      ]
    })

    expect(report.summary.fileCount).toBe(3)
    expect(report.summary.symlinkCount).toBe(1)
    expect(report.summary.activeCount).toBe(1)
    expect(report.summary.candidateCount).toBe(1)
    expect(report.summary.candidateBytes).toBe(10 * MB)
    expect(report.summary.failedRoots).toBe(1)
    expect(report.headline).toContain('扫描不完整')
    expect(report.warnings.some((item) => item.includes('/data'))).toBe(true)
    expect(report.roots.find((item) => item.path === '/var/log')?.status).toBe('ok')
    expect(report.roots.find((item) => item.path === '/data')?.status).toBe('failed')
    expect(report.roots.find((item) => item.path === '/var/log')?.activeCount).toBe(1)
    expect(report.rules).toHaveLength(3)
  })

  it('候选按大小降序并限制显示数量', () => {
    const input = normalizeStorageScanInput({ connectionId: 'c', roots: ['/data'] })
    const files = Array.from({ length: STORAGE_MAX_CANDIDATES + 5 }, (_, index) =>
      file(`/data/archive-${index}.tar`, (index + 1) * MB, 31)
    )
    const report = buildStorageScanReport({
      now: NOW,
      connection: { connectionId: 'c', connectionName: '主机', env: 'test' },
      input,
      roots: [
        {
          path: '/data',
          duBytes: 1000 * MB,
          find: { files, symlinkCount: 0, malformed: 0, truncated: false }
        }
      ]
    })

    expect(report.summary.candidateCount).toBe(STORAGE_MAX_CANDIDATES + 5)
    expect(report.candidates).toHaveLength(STORAGE_MAX_CANDIDATES)
    expect(report.summary.hiddenCandidates).toBe(5)
    expect(report.candidates[0].size).toBe((STORAGE_MAX_CANDIDATES + 5) * MB)
    expect(report.warnings.some((item) => item.includes('仅显示'))).toBe(true)
  })

  it('全部目录失败时结论明确无法判断', () => {
    const report = buildStorageScanReport({
      now: NOW,
      connection: { connectionId: 'c', connectionName: '主机', env: 'test' },
      input: DEFAULT_INPUT,
      roots: [
        {
          path: '/var/log',
          duBytes: null,
          duError: 'command not found',
          find: { files: [], symlinkCount: 0, malformed: 0, truncated: false },
          findError: 'find not found'
        }
      ]
    })
    expect(report.headline).toContain('扫描失败')
    expect(report.headline).toContain('不能据此判断')
    expect(report.summary.failedRoots).toBe(1)
  })
})

describe('清理路径与脚本', () => {
  const roots = ['/var/log', '/data']

  it('路径必须在扫描目录内且不受保护', () => {
    expect(assertStorageCleanupPath('/var/log/app.log', roots)).toBe('/var/log/app.log')
    expect(() => assertStorageCleanupPath('/other/passwd', roots)).toThrow('不在扫描目录内')
    expect(() => assertStorageCleanupPath('/var/lib/app.log', roots)).toThrow('受保护')
    expect(() => assertStorageCleanupPath('/var/log/../etc/app.log', roots)).toThrow('..')
    expect(() => assertStorageCleanupPath('/var/log/app\n.log', roots)).toThrow('控制字符')
    expect(normalizeStorageCleanupPaths(['/var/log/a.log', '/var/log/a.log'], roots)).toEqual([
      '/var/log/a.log'
    ])
  })

  it('inspect 脚本对路径做单引号转义', () => {
    const script = buildStorageInspectScript(["/var/log/it's.log"], 60)
    expect(script).toContain("inspect_one '/var/log/it'\\''s.log'")
    expect(script).toContain('active_seconds=3600')
    expect(script).not.toContain('rm -f')
  })

  it('清理脚本包含 rm -f 且不递归', () => {
    const script = buildStorageCleanupScript(['/var/log/a.log'], 60)
    expect(script).toContain('rm -f -- "$p"')
    expect(script).not.toContain('rm -rf')
    expect(script).toContain("inspect_one '/var/log/a.log'")
  })

  it('解析只读检查输出并映射拒绝原因', () => {
    const raw =
      `meta\t${NOW / 1000}\t\t-\0` +
      `ready\t${10 * MB}\t${(NOW - 8 * DAY) / 1000}\t/var/log/a.log\0` +
      'skip\t0\tactive\t/var/log/b.log\0' +
      'skip\t0\tsymlink\t/var/log/c.log\0' +
      'skip\t0\tmissing\t/var/log/d.log\0'

    const parsed = parseStorageInspectOutput(raw, NOW)
    expect(parsed.remoteNowMs).toBe(NOW)
    expect(parsed.ready).toEqual([
      {
        path: '/var/log/a.log',
        size: 10 * MB,
        modifiedAt: new Date(NOW - 8 * DAY).toISOString()
      }
    ])
    expect(parsed.rejected).toEqual([
      { path: '/var/log/b.log', reason: '文件仍在活跃修改期' },
      { path: '/var/log/c.log', reason: '符号链接，已拒绝' },
      { path: '/var/log/d.log', reason: '文件不存在或已变化' }
    ])
  })

  it('解析清理输出，区分删除、跳过与失败', () => {
    const raw =
      `removed\t${10 * MB}\t\t/var/log/a.log\0` +
      'skip\t0\tmissing\t/var/log/b.log\0' +
      `failed\t${2 * MB}\tremove\t/var/log/c.log\0`

    expect(parseStorageCleanupOutput(raw)).toEqual([
      { path: '/var/log/a.log', status: 'removed', size: 10 * MB },
      { path: '/var/log/b.log', status: 'skipped', size: 0, message: '文件不存在或已变化' },
      {
        path: '/var/log/c.log',
        status: 'failed',
        size: 2 * MB,
        message: '删除失败（可能无权限或文件已被占用）'
      }
    ])
  })
})

describe('其他', () => {
  it('find 命令只剪枝根目录下的受保护前缀', () => {
    const command = buildStorageFindCommand('/var', 3)
    expect(command).toContain("find '/var' -xdev -maxdepth 3")
    expect(command).toContain("-path '/var/lib'")
    expect(command).toContain("-path '/var/spool'")
    expect(command).not.toContain("-path '/etc'")

    const logCommand = buildStorageFindCommand('/var/log', 2)
    expect(logCommand).toContain("-path '/var/log/journal'")
    expect(logCommand).not.toContain("-path '/var/lib'")
  })

  it('字节格式化', () => {
    expect(formatStorageBytes(0)).toBe('0 B')
    expect(formatStorageBytes(1024)).toBe('1 KB')
    expect(formatStorageBytes(10 * MB)).toBe('10 MB')
    expect(formatStorageBytes(1.5 * 1024 * MB)).toBe('1.5 GB')
  })
})
