import { EventEmitter } from 'node:events'
import type { Client } from 'ssh2'
import { describe, expect, it } from 'vitest'
import type { DockerContainerInfo } from '../../shared/api'
import {
  DOCKER_OUTPUT_LIMIT,
  buildComposeLsCommand,
  buildComposePsCommand,
  buildComposeConfigCommand,
  buildComposeUpCommand,
  buildDockerActionCommand,
  buildDockerInspectCommand,
  buildDockerLogsCommand,
  buildDockerPsCommand,
  buildDockerVersionCommand,
  deriveComposeProjects,
  healthFromStatus,
  inspectDockerContainer,
  listTopologyContainers,
  parseComposeProjects,
  parseComposeServices,
  parseDockerContainers,
  parseDockerInspect,
  parseDockerVersion,
  readDockerContainerLogs,
  runDockerContainerAction,
  toFriendlyDockerMessage
} from './docker.connector'

interface FakeOutput {
  stdout?: string
  stderr?: string
  exitCode?: number | null
}

interface FakeStream extends EventEmitter {
  stderr: EventEmitter
  signal: (signal: string) => void
  close: () => void
}

/** 用事件流模拟 ssh2 的 exec 通道，避免单测依赖真实主机。 */
function createFakeClient(output: FakeOutput): Client {
  const stream = new EventEmitter() as FakeStream
  stream.stderr = new EventEmitter()
  stream.signal = () => {}
  stream.close = () => {}

  const client = {
    exec: (
      _command: string,
      callback: (error: Error | null, channel: FakeStream) => void
    ): void => {
      callback(null, stream)
      setImmediate(() => {
        if (output.stdout) stream.emit('data', Buffer.from(output.stdout))
        if (output.stderr) stream.stderr.emit('data', Buffer.from(output.stderr))
        const code = output.exitCode === undefined ? 0 : output.exitCode
        stream.emit('exit', code, null)
        stream.emit('close', code, null)
      })
    }
  }

  return client as unknown as Client
}

describe('Docker 固定命令构造', () => {
  it('只读命令骨架固定', () => {
    expect(buildDockerVersionCommand()).toBe("docker version --format '{{json .Server.Version}}'")
    expect(buildDockerPsCommand()).toBe("docker ps -a --no-trunc --format '{{json .}}'")
    expect(buildComposeLsCommand()).toBe('docker compose ls --all --format json')
  })

  it('服务拓扑只读取独立 Compose 标签，缺失不回退到含逗号的 Labels 字符串', async () => {
    const command = buildDockerPsCommand('compose-labels')
    expect(command).toContain('{{json (.Label "com.docker.compose.project")}}')
    expect(command).toContain('{{json (.Label "com.docker.compose.service")}}')
    expect(command).not.toContain('.Labels')
    const Labels = 'description=example,com.docker.compose.project=shop,com.docker.compose.service=api'
    const stdout = [
      { ID: 'a', Labels, Project: 'other', Service: 'worker', State: 'running', Status: 'Up (unhealthy)' },
      { ID: 'b', Labels },
      { ID: 'c', Project: 'shop ', Service: ' api' }
    ].map(row => JSON.stringify(row)).join('\n')
    const rows = await listTopologyContainers(createFakeClient({ stdout }))
    expect(rows).toMatchObject([
      { project: 'other', service: 'worker', state: 'running', health: 'unhealthy' },
      { project: '', service: '' },
      { project: 'shop ', service: ' api' }
    ])
  })

  it('日志命令逐项转义并合并 stderr，默认 500 行', () => {
    expect(buildDockerLogsCommand('abc-123')).toBe(
      "docker logs --tail 500 --timestamps 'abc-123' 2>&1"
    )
    expect(buildDockerLogsCommand('abc.def_1', 2000)).toBe(
      "docker logs --tail 2000 --timestamps 'abc.def_1' 2>&1"
    )
  })

  it('Compose 项目名经单引号转义', () => {
    expect(buildComposePsCommand('shop')).toBe("docker compose -p 'shop' ps --format json")
  })

  it('容器动作只允许 start / stop / restart', () => {
    expect(buildDockerActionCommand('abc-123', 'start')).toBe("docker start 'abc-123'")
    expect(buildDockerActionCommand('abc', 'stop')).toBe("docker stop 'abc'")
    expect(buildDockerActionCommand('abc', 'restart')).toBe("docker restart 'abc'")
    expect(() => buildDockerActionCommand('abc', 'rm' as never)).toThrow('只允许 start / stop / restart')
    expect(() => buildDockerActionCommand('abc;rm -rf /', 'start')).toThrow('非法字符')
  })

  it('Compose 校验与部署命令固定，路径逐项转义', () => {
    const options = {
      project: 'shop',
      dir: '/home/ops/app',
      file: '/home/ops/app/compose.yaml',
      envFile: '/home/ops/app/.env'
    }
    const base =
      "docker compose -p 'shop' --project-directory '/home/ops/app' -f '/home/ops/app/compose.yaml' --env-file '/home/ops/app/.env'"

    expect(buildComposeConfigCommand(options)).toBe(`${base} config --format json`)
    expect(buildComposeUpCommand(options)).toBe(`${base} up -d --no-build --remove-orphans`)
    expect(buildComposeUpCommand({ ...options, pullMissing: true })).toBe(
      `${base} up -d --no-build --remove-orphans --pull missing`
    )
    expect(() => buildComposeUpCommand({ ...options, dir: 'relative' })).toThrow('绝对路径')
  })

  it('容器 ID 含注入字符或路径时拒绝', () => {
    for (const value of ['', 'abc;rm -rf /', '../etc', 'a b', 'a/b', '-abc', 'a'.repeat(129)]) {
      expect(() => buildDockerLogsCommand(value)).toThrow()
    }
    expect(() => buildDockerInspectCommand('$(id)')).toThrow()
  })

  it('容器详情命令固定且转义 ID', () => {
    expect(buildDockerInspectCommand('abc-123')).toBe(
      `docker inspect --format '{{json .}}' 'abc-123' 2>&1`
    )
  })

  it('日志行数超范围或非整数时拒绝', () => {
    expect(() => buildDockerLogsCommand('abc', 0)).toThrow('1-2000')
    expect(() => buildDockerLogsCommand('abc', 2001)).toThrow('1-2000')
    expect(() => buildDockerLogsCommand('abc', 1.5)).toThrow('整数')
  })

  it('项目名只允许小写字母、数字、下划线与短横线', () => {
    for (const value of ['', 'Shop', 'a/b', '..', 'a'.repeat(64), '-shop']) {
      expect(() => buildComposePsCommand(value)).toThrow()
    }
    expect(buildComposePsCommand('shop_2')).toBe("docker compose -p 'shop_2' ps --format json")
  })
})

describe('Docker 输出解析', () => {
  it('解析 daemon 版本', () => {
    expect(parseDockerVersion('"27.3.1"\n')).toBe('27.3.1')
    expect(() => parseDockerVersion('')).toThrow('返回为空')
    expect(() => parseDockerVersion('not-json')).toThrow('无法解析')
    expect(() => parseDockerVersion('null')).toThrow('无法解析')
  })

  it('解析容器列表并提取 Compose 标签与健康状态', () => {
    const raw = [
      JSON.stringify({
        ID: 'a'.repeat(64),
        Names: 'shop-web-1',
        Image: 'nginx:1.27',
        State: 'running',
        Status: 'Up 2 hours (healthy)',
        Ports: '0.0.0.0:80->80/tcp',
        Labels: 'com.docker.compose.project=shop,com.docker.compose.service=web,other=1',
        CreatedAt: '2026-12-10 09:00:00 +0800 CST'
      }),
      JSON.stringify({
        ID: 'b'.repeat(64),
        Names: 'shop-db-1',
        Image: 'postgres:16',
        State: 'exited',
        Status: 'Exited (1) 5 minutes ago',
        Ports: '',
        Labels: 'com.docker.compose.project=shop,com.docker.compose.service=db',
        CreatedAt: '2026-12-10 08:00:00 +0800 CST'
      })
    ].join('\n')

    const containers = parseDockerContainers(raw)
    expect(containers).toHaveLength(2)
    expect(containers[0]).toMatchObject({
      name: 'shop-web-1',
      state: 'running',
      project: 'shop',
      service: 'web',
      health: 'healthy'
    })
    expect(containers[1]).toMatchObject({ state: 'exited', service: 'db', health: 'none' })
  })

  it('容器列表缺少 ID 或格式损坏时报错，不猜测', () => {
    expect(() => parseDockerContainers('{"Names":"x"}')).toThrow('缺少容器 ID')
    expect(() => parseDockerContainers('not-json')).toThrow('无法解析')
  })

  it('解析 Compose 项目列表（数组与逐行两种格式）', () => {
    expect(parseComposeProjects('[{"Name":"shop","Status":"running(2)"}]')).toEqual([
      { name: 'shop', status: 'running(2)', services: [] }
    ])
    expect(parseComposeProjects('{"Name":"blog","Status":"exited(1)"}\n')).toEqual([
      { name: 'blog', status: 'exited(1)', services: [] }
    ])
    expect(parseComposeProjects('')).toEqual([])
  })

  it('Compose 服务按副本聚合，健康取最严重状态', () => {
    const raw = JSON.stringify([
      { Service: 'web', State: 'running', Health: 'healthy', Image: 'nginx:1.27' },
      { Service: 'web', State: 'running', Health: 'starting' },
      { Service: 'db', State: 'exited', Health: '', Image: 'postgres:16' }
    ])

    const services = parseComposeServices(raw)
    expect(services).toHaveLength(2)
    expect(services[0]).toEqual({
      name: 'web',
      image: 'nginx:1.27',
      state: 'running',
      health: 'starting'
    })
    expect(services[1]).toMatchObject({ name: 'db', state: 'exited', health: 'none' })
  })

  it('unhealthy 优先于 healthy', () => {
    const raw = JSON.stringify([
      { Service: 'web', State: 'running', Health: 'healthy' },
      { Service: 'web', State: 'running', Health: 'unhealthy' }
    ])
    expect(parseComposeServices(raw)[0].health).toBe('unhealthy')
  })

  it('按容器标签推断 Compose 项目', () => {
    const containers: DockerContainerInfo[] = [
      {
        id: 'a',
        name: 'shop-web-1',
        image: 'nginx',
        state: 'running',
        status: '',
        ports: '',
        project: 'shop',
        service: 'web',
        health: 'healthy',
        createdAt: ''
      },
      {
        id: 'b',
        name: 'shop-db-1',
        image: 'postgres',
        state: 'exited',
        status: '',
        ports: '',
        project: 'shop',
        service: 'db',
        health: 'none',
        createdAt: ''
      },
      {
        id: 'c',
        name: 'standalone',
        image: 'busybox',
        state: 'running',
        status: '',
        ports: '',
        project: '',
        service: '',
        health: 'none',
        createdAt: ''
      }
    ]

    const projects = deriveComposeProjects(containers)
    expect(projects).toHaveLength(1)
    expect(projects[0].name).toBe('shop')
    expect(projects[0].status).toBe('1/2 运行中')
    expect(projects[0].services.map((item) => item.name)).toEqual(['web', 'db'])
  })

  it('健康状态从 Status 文本提取', () => {
    expect(healthFromStatus('Up 2 hours (healthy)')).toBe('healthy')
    expect(healthFromStatus('Up 2 hours (unhealthy)')).toBe('unhealthy')
    expect(healthFromStatus('Up 1 second (health: starting)')).toBe('starting')
    expect(healthFromStatus('Exited (0) 1 minute ago')).toBe('none')
  })

  it('解析 container inspect 的重启次数、退出码与挂载', () => {
    const parsed = parseDockerInspect(
      JSON.stringify({
        RestartCount: 3,
        State: { ExitCode: 0 },
        Mounts: [
          { Type: 'volume', Name: 'data', Source: '/v/data', Destination: '/data' },
          { Type: 'bind', Source: '/srv/app', Destination: '/app' }
        ]
      })
    )
    expect(parsed.restartCount).toBe(3)
    expect(parsed.exitCode).toBe(0)
    expect(parsed.mounts).toHaveLength(2)
    expect(parsed.mounts[0]).toContain('volume:data')
  })

  it('inspect 输出损坏或缺失字段时不猜测', () => {
    expect(() => parseDockerInspect('not-json')).toThrow('合法 JSON')
    expect(parseDockerInspect('{}')).toEqual({
      restartCount: null,
      exitCode: null,
      mounts: [],
      hasHealthcheck: false
    })
    expect(
      parseDockerInspect(JSON.stringify({ State: { ExitCode: 0, Health: { Status: 'healthy' } } }))
        .hasHealthcheck
    ).toBe(true)
  })
})

describe('Docker 错误文案', () => {
  it('映射 daemon、权限、Compose 与容器错误', () => {
    expect(
      toFriendlyDockerMessage(
        'Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?'
      )
    ).toContain('无法连接 Docker daemon')
    expect(
      toFriendlyDockerMessage(
        'permission denied while trying to connect to the Docker daemon socket'
      )
    ).toContain('Docker 权限')
    expect(toFriendlyDockerMessage("docker: 'compose' is not a docker command.")).toContain(
      'Docker Compose v2'
    )
    expect(toFriendlyDockerMessage('unknown flag: --format')).toContain('版本过低')
    expect(toFriendlyDockerMessage('Error: No such container: abc')).toContain('容器不存在')
  })
})

describe('Docker 只读执行', () => {
  it('日志超过 256 KB 时截断并标记', async () => {
    const client = createFakeClient({ stdout: 'x'.repeat(300 * 1024) })
    const result = await readDockerContainerLogs(client, 'abc-123')

    expect(result.truncated).toBe(true)
    expect(result.text.length).toBe(DOCKER_OUTPUT_LIMIT)
  })

  it('日志命令失败时返回可读错误', async () => {
    const client = createFakeClient({
      stdout: 'Error: No such container: abc\n',
      exitCode: 1
    })
    await expect(readDockerContainerLogs(client, 'abc')).rejects.toThrow('容器不存在')
  })

  it('容器动作失败时返回可读错误', async () => {
    const client = createFakeClient({
      stderr: 'permission denied while trying to connect to the Docker daemon socket',
      exitCode: 1
    })
    await expect(runDockerContainerAction(client, 'abc', 'restart')).rejects.toThrow('Docker 权限')
  })

  it('容器详情读取返回结构化字段', async () => {
    const client = createFakeClient({
      stdout: JSON.stringify({ RestartCount: 1, State: { ExitCode: 137 }, Mounts: [] })
    })
    await expect(inspectDockerContainer(client, 'abc')).resolves.toEqual({
      restartCount: 1,
      exitCode: 137,
      mounts: [],
      hasHealthcheck: false
    })
  })
})
