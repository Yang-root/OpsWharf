/** SSH 参数校验：路径与终端尺寸。终端本身是交互 shell，这里只约束非终端参数。 */

const MAX_PATH_LENGTH = 1024

export function assertRemotePath(path: string): string {
  if (!path.trim()) throw new Error('路径不能为空')
  if (path.length > MAX_PATH_LENGTH) throw new Error('路径最多 1024 个字符')
  if (!path.startsWith('/')) throw new Error('路径必须以 / 开头')
  if (/[\u0000-\u001f]/.test(path)) throw new Error('路径不能包含换行或控制字符')
  if (/[;|`]|\$\(/.test(path)) throw new Error('路径中不允许包含 ; | ` $( 等字符')
  return path
}

export function assertTerminalSize(cols: number, rows: number): void {
  if (!Number.isInteger(cols) || cols < 20 || cols > 500) throw new Error('终端列数需在 20-500 之间')
  if (!Number.isInteger(rows) || rows < 5 || rows > 500) throw new Error('终端行数需在 5-500 之间')
}

export function assertSessionToken(token: string): string {
  if (!/^[a-zA-Z0-9-]{8,64}$/.test(token)) throw new Error('会话标识不合法')
  return token
}

export function assertTerminalInput(data: string): string {
  if (typeof data !== 'string') throw new Error('终端输入必须是字符串')
  if (data.length > 64 * 1024) throw new Error('单次输入过长')
  return data
}

/** 词法归一化：折叠空段、. 与 ..，作为 realpath 之外的兜底。 */
function normalizePath(path: string): string {
  const stack: string[] = []
  for (const part of path.split('/')) {
    if (!part || part === '.') continue
    if (part === '..') {
      stack.pop()
      continue
    }
    stack.push(part)
  }
  return `/${stack.join('/')}`
}

/** 路径必须落在登录用户 home 内；home 为 / 时视为不限制。 */
export function assertWithinHome(home: string, target: string): string {
  const root = normalizePath(home)
  if (root === '/') return target
  const resolved = normalizePath(target)
  if (resolved === root || resolved.startsWith(`${root}/`)) return target
  throw new Error('路径超出允许范围（仅限 home 目录）')
}

/** 新建目录名只允许普通文件名，禁止路径分隔符与 . / ..。 */
export function assertMkdirName(name: string): string {
  const text = name.trim()
  if (!text) throw new Error('目录名不能为空')
  if (text.length > 255) throw new Error('目录名最多 255 个字符')
  if (text === '.' || text === '..') throw new Error('目录名不合法')
  if (/[\\/]/.test(text)) throw new Error('目录名不能包含路径分隔符')
  if (/[\u0000-\u001f]/.test(text)) throw new Error('目录名不能包含控制字符')
  return text
}

/** 本地监听端口：0 表示自动分配，其余限定 1024-65535，避免占用系统端口。 */
export function assertLocalPort(port: number): number {
  if (!Number.isInteger(port)) throw new Error('本地端口必须是整数')
  if (port === 0) return port
  if (port < 1024 || port > 65535) throw new Error('本地端口需为 0（自动分配）或 1024-65535')
  return port
}

export function assertRemotePort(port: number): number {
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('远程端口需在 1-65535 之间')
  }
  return port
}

const REMOTE_HOST = /^[a-zA-Z0-9._:-]{1,255}$/

export function assertRemoteHost(host: string): string {
  const text = host.trim()
  if (!text) throw new Error('远程主机不能为空')
  if (!REMOTE_HOST.test(text)) {
    throw new Error('远程主机只能包含字母、数字、. - : _')
  }
  return text
}
