import { randomUUID } from 'node:crypto'
import { createServer, type AddressInfo, type Server } from 'node:net'
import type { Client } from 'ssh2'
import type { SshTunnelInfo, SshTunnelInput } from '../../shared/api'
import { connectSshClient } from '../connectors/ssh.connector'
import { assertLocalPort, assertRemoteHost, assertRemotePort } from './ssh-guard'
import { resolveSshTarget } from './ssh.service'

interface Tunnel {
  info: SshTunnelInfo
  ownerId: number | 'managed'
  client: Client
  server: Server
}

const tunnels = new Map<string, Tunnel>()

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

async function dispose(tunnel: Tunnel): Promise<void> {
  tunnels.delete(tunnel.info.id)
  try {
    tunnel.server.close()
  } catch {
    // 已关闭时忽略
  }
  try {
    tunnel.client.end()
  } catch {
    // 已断开时忽略
  }
}

/**
 * 建立本地端口转发。只监听 127.0.0.1，使用独立 SSH 连接，
 * 不占用终端会话；隧道与创建它的窗口绑定。
 */
export async function openTunnel(input: SshTunnelInput, ownerId: number): Promise<SshTunnelInfo> {
  const remoteHost = assertRemoteHost(input.remoteHost)
  const remotePort = assertRemotePort(input.remotePort)
  const localPort = assertLocalPort(input.localPort)

  const { connection, target } = await resolveSshTarget(input.connectionId)
  const client = await connectSshClient(target)
  let boundPort = localPort

  const server = createServer((socket) => {
    socket.on('error', () => {})
    client.forwardOut('127.0.0.1', boundPort, remoteHost, remotePort, (error, stream) => {
      if (error) {
        socket.destroy()
        return
      }
      socket.on('close', () => stream.destroy())
      stream.on('error', () => socket.destroy())
      stream.on('close', () => socket.destroy())
      socket.pipe(stream).pipe(socket)
    })
  })

  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(localPort, '127.0.0.1', () => {
        server.removeListener('error', reject)
        resolve()
      })
    })
  } catch (error) {
    client.end()
    throw new Error(`本地端口监听失败：${messageOf(error)}`)
  }

  boundPort = (server.address() as AddressInfo).port
  const info: SshTunnelInfo = {
    id: randomUUID(),
    connectionId: connection.id,
    connectionName: connection.name,
    remoteHost,
    remotePort,
    localPort: boundPort,
    createdAt: Date.now()
  }
  const tunnel: Tunnel = { info, ownerId, client, server }
  tunnels.set(info.id, tunnel)

  client.on('close', () => {
    void dispose(tunnel)
  })
  server.on('error', () => {})

  return info
}

export async function closeTunnel(id: string, ownerId: number): Promise<void> {
  const tunnel = tunnels.get(id)
  if (!tunnel || tunnel.ownerId !== ownerId) return
  await dispose(tunnel)
}

export function listTunnels(ownerId: number): SshTunnelInfo[] {
  return [...tunnels.values()]
    .filter((tunnel) => tunnel.ownerId === ownerId)
    .map((tunnel) => tunnel.info)
    .sort((a, b) => a.createdAt - b.createdAt)
}

export async function closeTunnelsByOwner(ownerId: number): Promise<void> {
  const owned = [...tunnels.values()].filter((tunnel) => tunnel.ownerId === ownerId)
  await Promise.all(owned.map((tunnel) => dispose(tunnel)))
}

export async function closeAllTunnels(): Promise<void> {
  await Promise.all([...tunnels.values()].map((tunnel) => dispose(tunnel)))
}

/**
 * 主进程级托管 SSH 隧道（不耦合 BrowserWindow.webContents.id）：
 * - 强制校验 expectedRevision；
 * - 仅监听 127.0.0.1；
 * - 随 stop/uninstall 或应用退出 closeAllTunnels() 统一回收。
 */
export async function openManagedTunnel(input: {
  connectionId: string
  expectedRevision: string
  remoteHost: string
  remotePort: number
  localPort?: number
}): Promise<SshTunnelInfo> {
  const remoteHost = assertRemoteHost(input.remoteHost)
  const remotePort = assertRemotePort(input.remotePort)
  const localPort = assertLocalPort(input.localPort ?? 0)
  if (!input.expectedRevision) throw new Error('缺少连接修订，无法建立托管隧道')

  const { connection, target } = await resolveSshTarget(input.connectionId, input.expectedRevision)
  const client = await connectSshClient(target)
  let boundPort = localPort

  const server = createServer((socket) => {
    socket.on('error', () => {})
    client.forwardOut('127.0.0.1', boundPort, remoteHost, remotePort, (error, stream) => {
      if (error) {
        socket.destroy()
        return
      }
      socket.on('close', () => stream.destroy())
      stream.on('error', () => socket.destroy())
      stream.on('close', () => socket.destroy())
      socket.pipe(stream).pipe(socket)
    })
  })

  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(localPort, '127.0.0.1', () => {
        server.removeListener('error', reject)
        resolve()
      })
    })
  } catch (error) {
    client.end()
    throw new Error(`本地托管隧道端口监听失败：${messageOf(error)}`)
  }

  boundPort = (server.address() as AddressInfo).port
  const info: SshTunnelInfo = {
    id: randomUUID(),
    connectionId: connection.id,
    connectionName: connection.name,
    remoteHost,
    remotePort,
    localPort: boundPort,
    createdAt: Date.now()
  }
  const tunnel: Tunnel = { info, ownerId: 'managed', client, server }
  tunnels.set(info.id, tunnel)

  client.on('close', () => {
    void dispose(tunnel)
  })
  server.on('error', () => {})

  return info
}

export async function closeManagedTunnel(id: string): Promise<boolean> {
  const tunnel = tunnels.get(id)
  if (!tunnel || tunnel.ownerId !== 'managed') return false
  await dispose(tunnel)
  return true
}

export function isManagedTunnelActive(id: string): boolean {
  const tunnel = tunnels.get(id)
  return Boolean(tunnel && tunnel.ownerId === 'managed')
}
