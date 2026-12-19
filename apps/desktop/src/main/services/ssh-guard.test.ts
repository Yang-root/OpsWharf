import { describe, expect, it } from 'vitest'
import {
  assertLocalPath,
  assertLocalPort,
  assertMkdirName,
  assertRemoteHost,
  assertRemoteMode,
  assertRemotePath,
  assertRemotePort,
  assertRenameName,
  assertSafeEntryName,
  assertSessionToken,
  assertTerminalInput,
  assertTerminalSize,
  assertTransferId,
  assertWithinHome,
  normalizeRemotePath
} from './ssh-guard'

describe('assertRemotePath', () => {
  it('接受绝对路径', () => {
    expect(assertRemotePath('/var/log')).toBe('/var/log')
    expect(assertRemotePath('/home/ops/app.log')).toBe('/home/ops/app.log')
    expect(assertRemotePath('/')).toBe('/')
  })

  it('拒绝相对路径与空路径', () => {
    expect(() => assertRemotePath('')).toThrow('不能为空')
    expect(() => assertRemotePath('  ')).toThrow('不能为空')
    expect(() => assertRemotePath('var/log')).toThrow('以 / 开头')
  })

  it('拒绝注入式字符与控制字符', () => {
    expect(() => assertRemotePath('/tmp; rm -rf /')).toThrow('不允许包含')
    expect(() => assertRemotePath('/tmp | cat /etc/passwd')).toThrow('不允许包含')
    expect(() => assertRemotePath('/tmp/`whoami`')).toThrow('不允许包含')
    expect(() => assertRemotePath('/tmp/$(id)')).toThrow('不允许包含')
    expect(() => assertRemotePath('/tmp/a\nb')).toThrow('控制字符')
  })

  it('拒绝超长路径', () => {
    expect(() => assertRemotePath(`/${'a'.repeat(1100)}`)).toThrow('1024')
  })
})

describe('assertTerminalSize', () => {
  it('接受合理尺寸', () => {
    expect(() => assertTerminalSize(80, 24)).not.toThrow()
    expect(() => assertTerminalSize(20, 5)).not.toThrow()
  })

  it('拒绝越界尺寸', () => {
    expect(() => assertTerminalSize(10, 24)).toThrow('列数')
    expect(() => assertTerminalSize(80, 2)).toThrow('行数')
    expect(() => assertTerminalSize(80.5, 24)).toThrow('列数')
  })
})

describe('assertSessionToken', () => {
  it('只接受字母数字与连字符', () => {
    expect(assertSessionToken('123e4567-e89b-12d3-a456-426614174000')).toBeTruthy()
    expect(() => assertSessionToken('short')).toThrow()
    expect(() => assertSessionToken('token with space')).toThrow()
  })
})

describe('assertTerminalInput', () => {
  it('限制单次输入长度', () => {
    expect(assertTerminalInput('ls\n')).toBe('ls\n')
    expect(() => assertTerminalInput('x'.repeat(64 * 1024 + 1))).toThrow('过长')
  })
})

describe('assertWithinHome', () => {
  it('允许 home 内的路径', () => {
    expect(assertWithinHome('/home/ops', '/home/ops')).toBe('/home/ops')
    expect(assertWithinHome('/home/ops/', '/home/ops/a/b.txt')).toBe('/home/ops/a/b.txt')
    expect(assertWithinHome('/root', '/root')).toBe('/root')
  })

  it('拒绝 home 外与同前缀目录', () => {
    expect(() => assertWithinHome('/home/ops', '/home/ops2/a.txt')).toThrow('仅限 home')
    expect(() => assertWithinHome('/home/ops', '/etc/passwd')).toThrow('仅限 home')
    expect(() => assertWithinHome('/home/ops', '/home/ops/../other')).toThrow('仅限 home')
  })

  it('home 为根目录时不限制', () => {
    expect(assertWithinHome('/', '/etc/passwd')).toBe('/etc/passwd')
  })
})

describe('assertMkdirName', () => {
  it('接受普通目录名', () => {
    expect(assertMkdirName('logs')).toBe('logs')
    expect(assertMkdirName('  tmp-2026  ')).toBe('tmp-2026')
  })

  it('拒绝路径分隔符与点目录', () => {
    for (const name of ['', '.', '..', 'a/b', 'a\\b', 'bad\nname']) {
      expect(() => assertMkdirName(name)).toThrow()
    }
  })
})

describe('SFTP 本地路径与条目校验', () => {
  it('本地路径必须是非空绝对路径且不含控制字符', () => {
    expect(assertLocalPath('/tmp/a')).toBe('/tmp/a')
    expect(assertLocalPath('C:\\Users\\ops')).toBe('C:\\Users\\ops')
    expect(() => assertLocalPath('')).toThrow('不能为空')
    expect(() => assertLocalPath('relative/path')).toThrow('绝对路径')
    expect(() => assertLocalPath('/tmp/a\nb')).toThrow('控制字符')
    expect(() => assertLocalPath(123)).toThrow('字符串')
    expect(() => assertLocalPath(`/${'a'.repeat(4100)}`)).toThrow('过长')
  })

  it('传输标识与条目名称限制特殊字符', () => {
    expect(assertTransferId('123e4567-e89b-12d3-a456-426614174000')).toBeTruthy()
    expect(() => assertTransferId('short')).toThrow('传输标识')
    expect(() => assertTransferId('bad id with space')).toThrow('传输标识')
    expect(() => assertTransferId(undefined)).toThrow('传输标识')

    expect(assertSafeEntryName('app.log')).toBe('app.log')
    for (const name of ['', '.', '..', 'a/b', 'a\\b', 'bad\nname', 'x'.repeat(256)]) {
      expect(() => assertSafeEntryName(name)).toThrow()
    }
  })
})

describe('assertLocalPort / assertRemotePort / assertRemoteHost', () => {
  it('端口范围', () => {
    expect(assertLocalPort(0)).toBe(0)
    expect(assertLocalPort(13306)).toBe(13306)
    expect(() => assertLocalPort(80)).toThrow()
    expect(() => assertLocalPort(70000)).toThrow()
    expect(() => assertLocalPort(1.5)).toThrow()
    expect(assertRemotePort(22)).toBe(22)
    expect(() => assertRemotePort(0)).toThrow()
    expect(() => assertRemotePort(70000)).toThrow()
  })

  it('远程主机字符集', () => {
    expect(assertRemoteHost('127.0.0.1')).toBe('127.0.0.1')
    expect(assertRemoteHost('db.internal')).toBe('db.internal')
    expect(() => assertRemoteHost('')).toThrow()
    expect(() => assertRemoteHost('127.0.0.1; rm -rf /')).toThrow()
    expect(() => assertRemoteHost('host name')).toThrow()
  })
})

describe('远程管理操作校验（092）', () => {
  it('词法归一化并保留基础路径校验', () => {
    expect(normalizeRemotePath('/opt//app/./a/../file.txt')).toBe('/opt/app/file.txt')
    expect(normalizeRemotePath('/')).toBe('/')
    expect(() => normalizeRemotePath('opt/app')).toThrow('/ 开头')
    expect(() => normalizeRemotePath('/opt;rm')).toThrow('不允许包含')
  })

  it('重命名名称拒绝路径分隔符、控制字符与 . / ..', () => {
    expect(assertRenameName(' new name.txt ')).toBe('new name.txt')
    for (const name of ['', '   ', '.', '..', 'a/b', 'a\\b', 'a\nb', 'x'.repeat(256)]) {
      expect(() => assertRenameName(name)).toThrow()
    }
  })

  it('权限值仅允许 0-7777 整数', () => {
    expect(assertRemoteMode(0o644)).toBe(0o644)
    expect(assertRemoteMode(0)).toBe(0)
    expect(assertRemoteMode(0o7777)).toBe(0o7777)
    for (const mode of [-1, 0o10000, 1.5, Number.NaN, '755', null]) {
      expect(() => assertRemoteMode(mode)).toThrow('权限值')
    }
  })
})
