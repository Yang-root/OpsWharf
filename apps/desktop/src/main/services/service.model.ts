import type {
  ServiceAction,
  ServiceBackend,
  ServiceProcessInfo,
  ServiceState
} from '../../shared/api'
import { posixQuote } from '../connectors/ssh.connector'

const UNIT_PATTERN = /^[A-Za-z0-9_.@:-]{1,128}$/
const PROCESS_PATTERN = /^[A-Za-z0-9_.@/:-]{1,128}$/
const LOG_FILE_PATTERN = /^\/var\/log\/[A-Za-z0-9._@/-]+$/

export const SERVICE_ACTIONS: ServiceAction[] = ['start', 'stop', 'restart', 'reload']

export function assertConnectionId(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) throw new Error('连接 ID 不能为空')
  return value.trim()
}

export function assertServiceUnit(value: unknown): string {
  const unit = typeof value === 'string' ? value.trim() : ''
  if (!UNIT_PATTERN.test(unit)) {
    throw new Error('服务单元名无效，只允许字母、数字、点、下划线、@、冒号与短横线')
  }
  return unit
}

export function assertProcessPattern(value: unknown): string {
  const pattern = typeof value === 'string' ? value.trim() : ''
  if (!PROCESS_PATTERN.test(pattern)) {
    throw new Error('进程匹配串无效，只允许字母、数字、点、下划线、@、斜杠、冒号与短横线')
  }
  return pattern
}

export function assertPort(value: unknown): number {
  const port = typeof value === 'number' ? value : Number(value)
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('端口必须在 1–65535 之间')
  return port
}

export function assertServiceAction(value: unknown): ServiceAction {
  if (!SERVICE_ACTIONS.includes(value as ServiceAction)) {
    throw new Error('不支持的服务操作，只允许 start / stop / restart / reload')
  }
  return value as ServiceAction
}

export function assertLogLines(value: unknown): number {
  if (value === undefined || value === null) return 200
  const lines = typeof value === 'number' ? value : Number(value)
  if (!Number.isInteger(lines) || lines < 1 || lines > 2000) throw new Error('日志行数必须在 1–2000 之间')
  return lines
}

export function assertLogFile(value: unknown): string | null {
  if (value === undefined || value === null || value === '') return null
  const file = typeof value === 'string' ? value.trim() : ''
  if (!LOG_FILE_PATTERN.test(file) || file.includes('..') || file.includes('//')) {
    throw new Error('日志文件仅允许 /var/log/ 下的绝对路径')
  }
  return file
}

export function normalizeBackend(value: unknown): ServiceBackend {
  return value === 'process' ? 'process' : 'systemd'
}

export function buildSystemdShowCommand(unit: string): string {
  return `systemctl show --no-page -p ActiveState -p SubState -p LoadState -p UnitFileState -p MainPID -- ${posixQuote(unit)}`
}

export function buildSystemdDetailCommand(unit: string): string {
  return `systemctl status --no-pager -l -- ${posixQuote(unit)} 2>&1 || true`
}

export function buildProcessListCommand(): string {
  return 'ps -eo pid=,user=,args= --sort=pid 2>/dev/null'
}

export function buildPortListCommand(): string {
  return 'ss -ltnp 2>/dev/null || netstat -ltnp 2>/dev/null || true'
}

export function buildJournalCommand(unit: string, lines: number): string {
  return `journalctl -u ${posixQuote(unit)} -n ${lines} --no-pager 2>&1 || true`
}

export function buildFileTailCommand(file: string, lines: number): string {
  return `tail -n ${lines} -- ${posixQuote(file)} 2>&1 || true`
}

export function buildServiceActionCommand(action: ServiceAction, unit: string): string {
  return `systemctl ${action} -- ${posixQuote(unit)} 2>&1`
}

export interface ParsedSystemdShow {
  state: ServiceState
  subState: string
  loadState: string
  unitFileState: string
  mainPid: number | null
}

function stateFromActive(active: string): ServiceState {
  if (active === 'active' || active === 'reloading') return 'active'
  if (active === 'failed') return 'failed'
  if (active === 'inactive' || active === 'deactivating') return 'inactive'
  return 'unknown'
}

export function parseSystemdShow(raw: string): ParsedSystemdShow {
  const values = new Map<string, string>()
  for (const line of raw.split(/\r?\n/)) {
    const index = line.indexOf('=')
    if (index <= 0) continue
    values.set(line.slice(0, index).trim(), line.slice(index + 1).trim())
  }
  const pid = Number(values.get('MainPID'))
  return {
    state: stateFromActive(values.get('ActiveState') ?? ''),
    subState: values.get('SubState') ?? '',
    loadState: values.get('LoadState') ?? '',
    unitFileState: values.get('UnitFileState') ?? '',
    mainPid: Number.isInteger(pid) && pid > 0 ? pid : null
  }
}

/** 解析 `ss -ltnp` / `netstat -ltnp`，返回本机监听端口及可见 PID。 */
export function parseListeningPorts(raw: string): { port: number; pid: number | null }[] {
  const result: { port: number; pid: number | null }[] = []
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed || /^State|^Proto|^Active|^Netid/i.test(trimmed)) continue
    const tokens = trimmed.split(/\s+/)
    // ss 的本地地址通常在第 4 列，netstat 在第 4 列；只接受以端口结尾的地址。
    const local = tokens.find((token) => /^(?:\S*|\[[^\]]*\]):\d{1,5}$/.test(token))
    if (!local) continue
    const port = Number(local.slice(local.lastIndexOf(':') + 1))
    if (!Number.isInteger(port) || port < 1 || port > 65535) continue
    const pidMatch = trimmed.match(/pid=(\d+)/) ?? trimmed.match(/\s(\d+)\/\S+\s*$/)
    result.push({ port, pid: pidMatch ? Number(pidMatch[1]) : null })
  }
  return result
}

export function parseProcesses(raw: string): ServiceProcessInfo[] {
  const result: ServiceProcessInfo[] = []
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed) continue
    const match = trimmed.match(/^(\d+)\s+(\S+)\s+(.+)$/)
    if (!match) continue
    result.push({ pid: Number(match[1]), user: match[2], command: match[3] })
  }
  return result
}

export function filterProcesses(
  processes: ServiceProcessInfo[],
  options: { mainPid?: number | null; pattern?: string; port?: number; ports?: { port: number; pid: number | null }[] }
): ServiceProcessInfo[] {
  const pids = new Set<number>()
  if (options.mainPid) pids.add(options.mainPid)
  if (options.pattern) {
    for (const item of processes) {
      if (item.command.includes(options.pattern)) pids.add(item.pid)
    }
  }
  if (options.port) {
    for (const item of options.ports ?? []) {
      if (item.port === options.port && item.pid) pids.add(item.pid)
    }
  }
  return processes.filter((item) => pids.has(item.pid))
}

export function truncateOutput(text: string, max = 100_000): { text: string; truncated: boolean } {
  if (text.length <= max) return { text, truncated: false }
  return { text: text.slice(0, max), truncated: true }
}
