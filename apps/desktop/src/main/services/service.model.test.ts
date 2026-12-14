import { describe, expect, it } from 'vitest'
import {
  assertLogFile,
  assertLogLines,
  assertPort,
  assertProcessPattern,
  assertServiceAction,
  assertServiceUnit,
  buildFileTailCommand,
  buildJournalCommand,
  buildServiceActionCommand,
  buildSystemdShowCommand,
  filterProcesses,
  parseListeningPorts,
  parseProcesses,
  parseSystemdShow,
  truncateOutput
} from './service.model'

describe('service.model 参数校验', () => {
  it('接受合法单元名并拒绝 shell 字符', () => {
    expect(assertServiceUnit('sshd.service')).toBe('sshd.service')
    expect(assertServiceUnit('nginx@blue.service')).toBe('nginx@blue.service')
    expect(assertServiceUnit('redis:6379')).toBe('redis:6379')
    expect(() => assertServiceUnit('nginx; rm -rf /')).toThrow()
    expect(() => assertServiceUnit('nginx service')).toThrow()
    expect(() => assertServiceUnit('')).toThrow()
  })

  it('校验进程匹配串与端口', () => {
    expect(assertProcessPattern('nginx')).toBe('nginx')
    expect(assertProcessPattern('/usr/sbin/sshd')).toBe('/usr/sbin/sshd')
    expect(() => assertProcessPattern('nginx | cat')).toThrow()
    expect(assertPort(22)).toBe(22)
    expect(assertPort('3306')).toBe(3306)
    expect(() => assertPort(0)).toThrow()
    expect(() => assertPort(70000)).toThrow()
  })

  it('动作仅允许白名单', () => {
    expect(assertServiceAction('restart')).toBe('restart')
    expect(() => assertServiceAction('kill')).toThrow()
  })

  it('日志行数与文件路径受限', () => {
    expect(assertLogLines(undefined)).toBe(200)
    expect(assertLogLines(500)).toBe(500)
    expect(() => assertLogLines(0)).toThrow()
    expect(() => assertLogLines(2001)).toThrow()
    expect(assertLogFile('/var/log/nginx/error.log')).toBe('/var/log/nginx/error.log')
    expect(assertLogFile('')).toBeNull()
    expect(() => assertLogFile('/etc/passwd')).toThrow()
    expect(() => assertLogFile('/var/log/../etc/passwd')).toThrow()
  })
})

describe('service.model 命令构造', () => {
  it('单元名经过安全引用，不拼接任意命令', () => {
    expect(buildSystemdShowCommand('sshd.service')).toContain("'sshd.service'")
    expect(buildJournalCommand('sshd.service', 100)).toContain("journalctl -u 'sshd.service' -n 100")
    expect(buildServiceActionCommand('restart', 'sshd.service')).toBe(
      "systemctl restart -- 'sshd.service' 2>&1"
    )
    expect(buildFileTailCommand('/var/log/nginx/error.log', 50)).toContain(
      "tail -n 50 -- '/var/log/nginx/error.log'"
    )
  })
})

describe('service.model 输出解析', () => {
  it('解析 systemctl show 字段', () => {
    expect(
      parseSystemdShow(
        [
          'ActiveState=active',
          'SubState=running',
          'LoadState=loaded',
          'UnitFileState=enabled',
          'MainPID=1234'
        ].join('\n')
      )
    ).toEqual({
      state: 'active',
      subState: 'running',
      loadState: 'loaded',
      unitFileState: 'enabled',
      mainPid: 1234
    })
    expect(parseSystemdShow('ActiveState=inactive\nMainPID=0').state).toBe('inactive')
    expect(parseSystemdShow('ActiveState=failed').state).toBe('failed')
    expect(parseSystemdShow('').state).toBe('unknown')
  })

  it('解析 ss 与 netstat 的监听端口', () => {
    const ss = [
      'State Recv-Q Send-Q Local Address:Port Peer Address:Port Process',
      'LISTEN 0 128 0.0.0.0:22 0.0.0.0:* users:(("sshd",pid=456,fd=4))',
      'LISTEN 0 511 [::]:80 [::]:* users:(("nginx",pid=789,fd=6))',
      'LISTEN 0 128 127.0.0.1:6379 0.0.0.0:* users:(("redis-server",pid=101,fd=6))'
    ].join('\n')
    expect(parseListeningPorts(ss)).toEqual([
      { port: 22, pid: 456 },
      { port: 80, pid: 789 },
      { port: 6379, pid: 101 }
    ])

    const netstat = [
      'Active Internet connections (only servers)',
      'Proto Recv-Q Send-Q Local Address Foreign Address State PID/Program name',
      'tcp 0 0 0.0.0.0:22 0.0.0.0:* LISTEN 456/sshd'
    ].join('\n')
    expect(parseListeningPorts(netstat)).toEqual([{ port: 22, pid: 456 }])
  })

  it('解析并过滤进程', () => {
    const processes = parseProcesses(
      ['1 root /sbin/init', '456 root sshd: /usr/sbin/sshd -D', '789 nginx nginx: worker'].join(
        '\n'
      )
    )
    expect(processes).toHaveLength(3)
    expect(filterProcesses(processes, { mainPid: 456 }).map((item) => item.pid)).toEqual([456])
    expect(filterProcesses(processes, { pattern: 'nginx' }).map((item) => item.pid)).toEqual([789])
    expect(
      filterProcesses(processes, { port: 456, ports: [{ port: 456, pid: 456 }] }).map(
        (item) => item.pid
      )
    ).toEqual([456])
  })

  it('超长输出截断', () => {
    expect(truncateOutput('abc', 10)).toEqual({ text: 'abc', truncated: false })
    expect(truncateOutput('abcdef', 3)).toEqual({ text: 'abc', truncated: true })
  })
})
