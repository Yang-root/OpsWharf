import { describe, expect, it } from 'vitest'
import {
  assertComposeContent,
  assertDeployEnv,
  assertDeployHealth,
  assertDeployTimeout,
  assertResolvedDeployPath,
  buildDeploySteps,
  deployContentHash,
  deployPreviewRelativeDir,
  deployRelativeDir,
  evaluateComposeHealth,
  evaluateHttpHealth,
  findPortConflicts,
  nextDeployVersion,
  parseComposeConfig,
  parseDfAvailableKb,
  pollHealth,
  requestedHostPorts,
  usedHostPorts,
  renderEnvFile,
  skipPendingSteps,
  updateDeployStep
} from './deploy.model'

const CONNECTION_ID = 'conn-ssh-1'

const COMPOSE_CONFIG = JSON.stringify({
  services: {
    web: {
      image: 'nginx:1.27',
      ports: [{ published: '8080', target: 80, protocol: 'tcp' }],
      privileged: true,
      network_mode: 'host',
      cap_add: ['NET_ADMIN'],
      volumes: [
        { type: 'bind', source: '/var/run/docker.sock', target: '/var/run/docker.sock' }
      ]
    },
    db: { image: 'postgres:16', pid: 'host' }
  }
})

describe('Compose 部署校验', () => {
  it('Compose 内容不能为空且不超过 256 KB', () => {
    expect(assertComposeContent('services: {}')).toBe('services: {}')
    expect(() => assertComposeContent('  ')).toThrow('不能为空')
    expect(() => assertComposeContent('x'.repeat(256 * 1024 + 1))).toThrow('256 KB')
  })

  it('环境变量键名、重复与换行都拒绝', () => {
    expect(assertDeployEnv([{ key: 'TAG', value: '1.27' }])).toEqual([
      { key: 'TAG', value: '1.27' }
    ])
    expect(() => assertDeployEnv([{ key: '1TAG', value: 'x' }])).toThrow('键名不合法')
    expect(() =>
      assertDeployEnv([
        { key: 'A', value: '1' },
        { key: 'A', value: '2' }
      ])
    ).toThrow('重复')
    expect(() => assertDeployEnv([{ key: 'A', value: 'x\ny' }])).toThrow('换行')
  })

  it('.env 使用双引号并转义 $ 与引号', () => {
    expect(renderEnvFile([])).toBe('')
    expect(renderEnvFile([{ key: 'A', value: 'x y' }])).toBe('A="x y"\n')
    expect(renderEnvFile([{ key: 'B', value: 'a$b"c' }])).toBe('B="a\\$b\\"c"\n')
  })

  it('部署超时限制在 30 秒到 15 分钟', () => {
    expect(assertDeployTimeout(undefined)).toBe(300_000)
    expect(assertDeployTimeout(60_000)).toBe(60_000)
    expect(() => assertDeployTimeout(20_000)).toThrow('30 秒')
    expect(() => assertDeployTimeout(1_000_000)).toThrow('15 分钟')
  })

  it('健康检查校验类型、URL、窗口与间隔', () => {
    expect(assertDeployHealth({ type: 'compose', windowMs: 10_000, intervalMs: 1_000 })).toEqual({
      type: 'compose',
      windowMs: 10_000,
      intervalMs: 1_000
    })
    expect(
      assertDeployHealth({ type: 'http', url: 'http://127.0.0.1:8080/health', windowMs: 10_000, intervalMs: 1_000 })
    ).toMatchObject({ type: 'http', url: 'http://127.0.0.1:8080/health' })
    expect(() => assertDeployHealth({ type: 'http', url: 'ftp://x', windowMs: 10_000, intervalMs: 1_000 })).toThrow('http / https')
    expect(() => assertDeployHealth({ type: 'compose', windowMs: 5_000, intervalMs: 1_000 })).toThrow('10 秒')
    expect(() => assertDeployHealth({ type: 'compose', windowMs: 10_000, intervalMs: 11_000 })).toThrow('不能大于')
  })

  it('哈希对环境变量顺序稳定，对值敏感', () => {
    const base = {
      connectionId: CONNECTION_ID,
      targetRevision: 'target-1',
      project: 'shop',
      composeContent: 'services: {}',
      health: { type: 'compose' as const, windowMs: 10_000, intervalMs: 1_000 },
      timeoutMs: 60_000
    }
    const first = deployContentHash({
      ...base,
      env: [
        { key: 'A', value: '1' },
        { key: 'B', value: '2' }
      ]
    })
    const reordered = deployContentHash({
      ...base,
      env: [
        { key: 'B', value: '2' },
        { key: 'A', value: '1' }
      ]
    })
    const changed = deployContentHash({
      ...base,
      env: [
        { key: 'A', value: '9' },
        { key: 'B', value: '2' }
      ]
    })

    expect(first).toHaveLength(64)
    expect(reordered).toBe(first)
    expect(changed).not.toBe(first)
  })
})

describe('Compose 配置解析', () => {
  it('提取镜像、端口与风险提示', () => {
    const result = parseComposeConfig(COMPOSE_CONFIG)
    expect(result.images.sort()).toEqual(['nginx:1.27', 'postgres:16'])
    expect(result.ports).toEqual(['8080:80/tcp'])
    expect(result.warnings).toEqual(
      expect.arrayContaining([
        '服务 web 使用 privileged',
        '服务 web 使用 host 网络',
        '服务 web 添加了额外 capability',
        '服务 web 挂载了 Docker socket',
        '服务 db 使用 host PID'
      ])
    )
  })

  it('没有服务或格式错误时拒绝', () => {
    expect(() => parseComposeConfig('{"services":{}}')).toThrow('未定义任何服务')
    expect(() => parseComposeConfig('not-json')).toThrow('无法解析')
  })
})

describe('部署步骤状态机', () => {
  it('失败步骤保留真实状态，后续 pending 全部跳过', () => {
    let steps = buildDeploySteps()
    steps = updateDeployStep(steps, 'precheck', 'succeeded', 't1')
    steps = updateDeployStep(steps, 'upload', 'running', 't2')
    steps = updateDeployStep(steps, 'upload', 'failed', 't3', '上传失败')
    steps = skipPendingSteps(steps, 't3')

    expect(steps.map((step) => ({ id: step.id, status: step.status }))).toEqual([
      { id: 'precheck', status: 'succeeded' },
      { id: 'upload', status: 'failed' },
      { id: 'deploy', status: 'skipped' },
      { id: 'health', status: 'skipped' },
      { id: 'result', status: 'skipped' }
    ])
    expect(steps[1].detail).toBe('上传失败')
    expect(steps[1].startedAt).toBe('t2')
    expect(steps[1].finishedAt).toBe('t3')
  })
})

describe('部署路径校验', () => {
  it('版本目录与预览目录只接受合法片段', () => {
    expect(deployRelativeDir(CONNECTION_ID, 'shop', 3)).toBe(
      '.opswharf/deploy/conn-ssh-1/shop/v3'
    )
    expect(deployPreviewRelativeDir(CONNECTION_ID, 'shop', 'preview-123')).toBe(
      '.opswharf/deploy/conn-ssh-1/shop/.preview-preview-123'
    )
    expect(() => deployRelativeDir('bad', 'shop', 1)).toThrow('连接 ID')
    expect(() => deployRelativeDir(CONNECTION_ID, '../etc', 1)).toThrow('项目名')
    expect(() => deployRelativeDir(CONNECTION_ID, 'shop', 0)).toThrow('版本号')
  })

  it('realpath 必须与预期完全一致，拦截符号链接', () => {
    expect(() =>
      assertResolvedDeployPath(
        '/home/ops',
        '.opswharf/deploy/conn-ssh-1/shop/v1',
        '/home/ops/.opswharf/deploy/conn-ssh-1/shop/v1'
      )
    ).not.toThrow()
    expect(() =>
      assertResolvedDeployPath(
        '/home/ops',
        '.opswharf/deploy/conn-ssh-1/shop/v1',
        '/tmp/evil'
      )
    ).toThrow('符号链接')
  })

  it('版本号取已有最大值加一', () => {
    expect(nextDeployVersion([])).toBe(1)
    expect(nextDeployVersion([1, 4, 2])).toBe(5)
  })
})

describe('健康检查判定', () => {
  it('running / exited(0) 视为正常，starting 继续等待', () => {
    expect(
      evaluateComposeHealth([
        { service: 'web', state: 'running', health: 'healthy', exitCode: null },
        { service: 'job', state: 'exited', health: 'none', exitCode: 0 }
      ])
    ).toMatchObject({ ok: true })

    expect(
      evaluateComposeHealth([
        { service: 'web', state: 'running', health: 'starting', exitCode: null }
      ])
    ).toMatchObject({ ok: false })
  })

  it('unhealthy、非零退出与空列表判定失败', () => {
    expect(
      evaluateComposeHealth([
        { service: 'web', state: 'running', health: 'unhealthy', exitCode: null }
      ]).detail
    ).toContain('unhealthy')
    expect(
      evaluateComposeHealth([
        { service: 'job', state: 'exited', health: 'none', exitCode: 1 }
      ]).detail
    ).toContain('退出码 1')
    expect(evaluateComposeHealth([]).ok).toBe(false)
  })

  it('HTTP 仅接受 2xx / 3xx', () => {
    expect(evaluateHttpHealth(200).ok).toBe(true)
    expect(evaluateHttpHealth(302).ok).toBe(true)
    expect(evaluateHttpHealth(404).ok).toBe(false)
    expect(evaluateHttpHealth(503).ok).toBe(false)
    expect(evaluateHttpHealth(null).ok).toBe(false)
  })

  it('轮询在通过时提前返回', async () => {
    let time = 0
    let calls = 0
    const result = await pollHealth(
      async () => {
        calls += 1
        return { ok: calls >= 3, detail: `第 ${calls} 次` }
      },
      { windowMs: 10_000, intervalMs: 1_000 },
      { now: () => time, sleep: async (ms) => { time += ms } }
    )

    expect(result).toMatchObject({ passed: true, attempts: 3, cancelled: false })
    expect(result.detail).toBe('第 3 次')
  })

  it('窗口结束仍未通过则失败', async () => {
    let time = 0
    const result = await pollHealth(
      async () => ({ ok: false, detail: '健康检查启动中' }),
      { windowMs: 10_000, intervalMs: 3_000 },
      { now: () => time, sleep: async (ms) => { time += ms } }
    )

    expect(result.passed).toBe(false)
    expect(result.cancelled).toBe(false)
    expect(result.detail).toBe('健康检查启动中')
    expect(result.attempts).toBeGreaterThanOrEqual(4)
  })

  it('取消后立即返回 cancelled', async () => {
    let time = 0
    let stop = false
    const result = await pollHealth(
      async () => ({ ok: false, detail: 'x' }),
      { windowMs: 10_000, intervalMs: 1_000 },
      {
        now: () => time,
        sleep: async (ms) => {
          time += ms
          stop = true
        },
        shouldStop: () => stop
      }
    )

    expect(result).toMatchObject({ passed: false, cancelled: true })
  })
})

describe('R5 端口冲突与磁盘空间预检', () => {
  it('提取 Compose 宿主机端口并忽略随机端口', () => {
    expect(requestedHostPorts(['8080:80/tcp', '?:80/tcp', '127.0.0.1:9090:90/tcp'])).toEqual([
      '8080',
      '9090'
    ])
  })

  it('从 docker ps 端口文本提取占用端口并找出冲突', () => {
    const used = usedHostPorts([
      '0.0.0.0:8080->80/tcp, [::]:8080->80/tcp',
      '0.0.0.0:8081->81/tcp'
    ])
    expect(findPortConflicts(['8080', '9090'], used)).toEqual(['8080'])
  })

  it('解析 df 可用空间', () => {
    expect(
      parseDfAvailableKb(
        'Filesystem 1024-blocks Used Available Capacity Mounted on\n' +
          '/dev/sda1 10485760 1048576 9437184 10% /home/ops\n'
      )
    ).toBe(9_437_184)
    expect(parseDfAvailableKb('bad')).toBeNull()
  })
})
