import { AdmissionWindow } from './operation-limits'

const starts=new AdmissionWindow(120)
const locks = new Map<string, symbol>()
const MAX_CONCURRENT_LOCKS = 4
export class DeploymentBusyError extends Error {}

export interface DeploymentLockStatus {
  locked: boolean
  activeCount: number
  maxConcurrent: number
}

/** 纯只读锁状态探查：不抢锁、不消耗限流窗口，供 135 预演冲突检测使用。 */
export function getDeploymentLockStatus(connectionId: string): DeploymentLockStatus {
  return {
    locked: locks.has(connectionId),
    activeCount: locks.size,
    maxConcurrent: MAX_CONCURRENT_LOCKS
  }
}

export function claimDeployment(connectionId: string, owner?: symbol) {
  if (owner !== undefined) {
    if (locks.get(connectionId) !== owner) throw Error('部署锁已失效')
    return { token: owner, release: () => {} }
  }
  if (locks.has(connectionId)) throw new DeploymentBusyError('目标正在核对、初始化、部署或恢复，请稍后重新预览')
  if(locks.size>=MAX_CONCURRENT_LOCKS) throw new DeploymentBusyError('限流，同时核对或部署的目标已达到 4 个')
  if(!starts.take()) throw new DeploymentBusyError('限流，部署锁申请已达到每分钟 120 次')
  const token = Symbol()
  locks.set(connectionId, token)
  return { token, release: () => { if (locks.get(connectionId) === token) locks.delete(connectionId) } }
}

/** 初始化和 Compose 共享同一个连接锁，已持锁的恢复流程可在锁内复用部署服务。 */
export async function withDeploymentLock<T>(
  connectionId: string, work: (owner: symbol) => Promise<T>
): Promise<T> {
  const lock = claimDeployment(connectionId)
  try { return await work(lock.token) }
  finally { lock.release() }
}
