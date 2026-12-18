import { describe, expect, it } from 'vitest'
import { parseSshMetrics, toFriendlySshMessage, toFriendlySshSftpMessage } from './ssh.connector'

const SAMPLE = [
  '#LOAD',
  '0.12 0.34 0.56 1/100 12345',
  '#MEM',
  '              total        used        free      shared  buff/cache   available',
  'Mem:    16777216000  4194304000  1048576000           0  11534336000  12000000000',
  'Swap:   2147483648           0  2147483648',
  '#DISK',
  'Filesystem     1024-blocks     Used Available Capacity Mounted on',
  '/dev/sda1        104857600 52428800  52428800      50% /',
  '#NET',
  'Inter-|   Receive                                                |  Transmit',
  ' face |bytes    packets errs drop fifo frame compressed multicast|bytes    packets errs drop fifo colls carrier compressed',
  '    lo: 9000 9 0 0 0 0 0 0 9000 9 0 0 0 0 0 0',
  '  eth0: 5000 50 0 0 0 0 0 0 3000 30 0 0 0 0 0 0',
  '  eth1: 2000 20 0 0 0 0 0 0 1000 10 0 0 0 0 0 0',
  '#CPU',
  '8',
  '#UP',
  '123456.78 999.00'
].join('\n')

describe('parseSshMetrics', () => {
  it('解析负载、内存、磁盘、CPU 与运行时长', () => {
    const metrics = parseSshMetrics(SAMPLE)
    expect(metrics.load1).toBe(0.12)
    expect(metrics.load5).toBe(0.34)
    expect(metrics.load15).toBe(0.56)
    expect(metrics.cpuCount).toBe(8)
    expect(metrics.memoryTotal).toBe(16777216000)
    expect(metrics.memoryUsed).toBe(4194304000)
    expect(metrics.memoryAvailable).toBe(12000000000)
    expect(parseSshMetrics('#MEM\ntotal used free shared buffers cached\nMem: 100 50 50 1 2 3').memoryAvailable).toBeUndefined()
    expect(metrics.diskTotal).toBe(104857600 * 1024)
    expect(metrics.diskUsed).toBe(52428800 * 1024)
    expect(metrics.uptimeSeconds).toBe(123456)
    expect(metrics.netRxBytes).toBe(7000)
    expect(metrics.netTxBytes).toBe(4000)
  })

  it('缺失或格式不符时返回 null', () => {
    const metrics = parseSshMetrics('')
    expect(metrics.load1).toBeNull()
    expect(metrics.memoryTotal).toBeNull()
    expect(metrics.diskTotal).toBeNull()
    expect(metrics.cpuCount).toBeNull()
    expect(metrics.uptimeSeconds).toBeNull()

    const broken = parseSshMetrics('#LOAD\nnot-a-number\n#CPU\n0\n#UP\nnope')
    expect(broken.load1).toBeNull()
    expect(broken.cpuCount).toBeNull()
    expect(broken.uptimeSeconds).toBeNull()
  })
})

describe('toFriendlySshMessage', () => {
  it('映射常见 SSH 错误', () => {
    expect(toFriendlySshMessage(new Error('All configured authentication methods failed'))).toContain('认证失败')
    expect(toFriendlySshMessage(new Error('Cannot parse privateKey: Unsupported key format'))).toContain('私钥格式')
    expect(toFriendlySshMessage(new Error('connect ECONNREFUSED 127.0.0.1:22'))).toContain('拒绝连接')
    expect(toFriendlySshMessage(new Error('Timed out while waiting for handshake'))).toContain('连接超时')
  })

  it('映射 SFTP 错误', () => {
    expect(toFriendlySshSftpMessage({ code: 2, message: 'No such file' })).toBe('目录不存在')
    expect(toFriendlySshSftpMessage({ code: 3, message: 'Permission denied' })).toBe('没有权限访问该目录')
  })
})
