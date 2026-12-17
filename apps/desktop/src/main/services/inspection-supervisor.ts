import { spawn } from 'node:child_process'
import { setTimeout as sleep } from 'node:timers/promises'
import { nodeEnabled, recordNode } from '../models/inspection-node.repository'

export const NODE_FLAG = '--inspection-node'
export const GUARD_FLAG = '--inspection-supervisor'

function launchNode(attempt: number) {
  return new Promise<boolean>(resolve => {
    // 仅运行当前打包程序，角色和重启序号由主进程决定。
    const child = spawn(process.execPath, [NODE_FLAG, '--attempt=' + attempt], {
      windowsHide: true, stdio: 'ignore', shell: false
    })
    child.once('error', () => resolve(false))
    child.once('exit', code => resolve(code === 0))
  })
}

export async function supervise(
  launch = launchNode,
  wait: (ms: number) => Promise<void> = ms => sleep(ms)
) {
  const backoff = [2000, 5000, 15000]
  for (let attempt = 0; attempt <= backoff.length; attempt++) {
    if (attempt) await wait(backoff[attempt - 1])
    if (!await nodeEnabled()) return
    if (await launch(attempt).catch(() => false)) return
  }
  await recordNode('exhausted')
}
