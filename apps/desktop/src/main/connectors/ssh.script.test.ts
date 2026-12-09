import { describe, expect, it } from 'vitest'
import { buildSshScriptCommand, posixQuote, scriptFileExtension } from './ssh.connector'

describe('脚本命令构造', () => {
  it('按 POSIX 单引号转义特殊字符', () => {
    expect(posixQuote('plain')).toBe("'plain'")
    expect(posixQuote('a b')).toBe("'a b'")
    expect(posixQuote("it's")).toBe("'it'\\''s'")
    expect(posixQuote('$(rm -rf /)')).toBe("'$(rm -rf /)'")
    expect(posixQuote('x;y&&z')).toBe("'x;y&&z'")
    expect(posixQuote('')).toBe("''")
  })

  it('命令骨架固定，参数逐项加引号', () => {
    const command = buildSshScriptCommand({
      interpreter: 'bash',
      scriptPath: '/home/ops/.opswharf/runs/run-1/script.sh',
      cwd: '/home/ops/app',
      args: ['a b', '$(whoami)', "it's"]
    })

    expect(command).toBe(
      "export LC_ALL=C; cd '/home/ops/app' && exec 'bash' '/home/ops/.opswharf/runs/run-1/script.sh' 'a b' '$(whoami)' 'it'\\''s'"
    )
  })

  it('无参数时不留尾随空格', () => {
    expect(
      buildSshScriptCommand({ interpreter: 'sh', scriptPath: '/tmp/s.sh', cwd: '/tmp', args: [] })
    ).toBe("export LC_ALL=C; cd '/tmp' && exec 'sh' '/tmp/s.sh'")
  })

  it('解释器扩展名只有 sh 与 py', () => {
    expect(scriptFileExtension('bash')).toBe('sh')
    expect(scriptFileExtension('sh')).toBe('sh')
    expect(scriptFileExtension('python3')).toBe('py')
  })
})
