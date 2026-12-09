import { describe, expect, it } from 'vitest'
import type { ScriptInput } from '../../shared/api'
import {
  assertScriptInput,
  assertScriptVerify,
  normalizeWorkdir,
  SCRIPT_MAX_BYTES,
  SCRIPT_MAX_TIMEOUT_MS
} from './script.validation'

const base: ScriptInput = {
  name: '检查脚本',
  connectionId: 'conn-1',
  interpreter: 'bash',
  content: 'echo ok\n',
  args: [],
  workdir: '',
  timeoutMs: 60_000
}

describe('脚本输入校验', () => {
  it('合法输入归一化名称与工作目录', () => {
    const result = assertScriptInput({ ...base, name: '  检查  ', workdir: ' logs/app ' })
    expect(result.name).toBe('检查')
    expect(result.workdir).toBe('logs/app')
  })

  it('拒绝非 SSH 无关的非法解释器与超时', () => {
    expect(() => assertScriptInput({ ...base, interpreter: 'zsh' as never })).toThrow('解释器不受支持')
    expect(() => assertScriptInput({ ...base, timeoutMs: 999 })).toThrow('1 秒到 10 分钟')
    expect(() => assertScriptInput({ ...base, timeoutMs: SCRIPT_MAX_TIMEOUT_MS + 1 })).toThrow('1 秒到 10 分钟')
    expect(() => assertScriptInput({ ...base, timeoutMs: 1.5 })).toThrow('1 秒到 10 分钟')
  })

  it('拒绝空名称、空内容与超大内容', () => {
    expect(() => assertScriptInput({ ...base, name: '   ' })).toThrow('名称不能为空')
    expect(() => assertScriptInput({ ...base, content: '  \n' })).toThrow('内容不能为空')
    expect(() => assertScriptInput({ ...base, content: 'x'.repeat(SCRIPT_MAX_BYTES + 1) })).toThrow('64 KB')
  })

  it('工作目录拒绝绝对路径、..、空段与反斜杠', () => {
    expect(() => normalizeWorkdir('/etc')).toThrow('相对 home')
    expect(() => normalizeWorkdir('../etc')).toThrow('..')
    expect(() => normalizeWorkdir('a/../../b')).toThrow('..')
    expect(() => normalizeWorkdir('a//b')).toThrow('空段')
    expect(() => normalizeWorkdir('a/./b')).toThrow('.')
    expect(() => normalizeWorkdir('a\\b')).toThrow('POSIX')
    expect(() => normalizeWorkdir('a/\u0000b')).toThrow('非法字符')
  })

  it('参数拒绝非数组、NUL、超量与超长', () => {
    expect(() => assertScriptInput({ ...base, args: 'a b' as never })).toThrow('数组')
    expect(() => assertScriptInput({ ...base, args: ['a', '\u0000'] })).toThrow('非法字符')
    expect(() => assertScriptInput({ ...base, args: Array.from({ length: 51 }, () => 'a') })).toThrow('50')
    expect(() => assertScriptInput({ ...base, args: ['x'.repeat(4097)] })).toThrow('过长')
  })

  it('验证脚本同样校验内容、解释器与超时', () => {
    expect(assertScriptVerify({ interpreter: 'sh', content: 'true', timeoutMs: 1_000 }).interpreter).toBe('sh')
    expect(() => assertScriptVerify({ interpreter: 'sh', content: '', timeoutMs: 1_000 })).toThrow('内容不能为空')
    expect(() => assertScriptVerify({ interpreter: 'sh', content: 'true', timeoutMs: 0 })).toThrow('1 秒到 10 分钟')
  })
})
