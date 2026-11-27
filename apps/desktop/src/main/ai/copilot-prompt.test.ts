import { describe, expect, it } from 'vitest'
import { composeCopilotPrompt, MAX_CONTEXT_CHARS } from './copilot-prompt'

const connection = {
  name: 'mysql-prod',
  type: 'mysql' as const,
  env: 'prod' as const,
  host: 'db.internal',
  port: 3306,
  database: 'shop'
}

describe('composeCopilotPrompt', () => {
  it('注入连接元数据、当前 SQL 与选中片段', () => {
    const prompt = composeCopilotPrompt(
      {
        text: '查最近一周下单最多的用户',
        context: {
          connectionId: 'c1',
          sql: 'SELECT 1;',
          selection: 'SELECT * FROM orders'
        }
      },
      connection
    )

    expect(prompt).toContain('mysql-prod')
    expect(prompt).toContain('db.internal:3306')
    expect(prompt).toContain('数据库：shop')
    expect(prompt).toContain('SELECT 1;')
    expect(prompt).toContain('SELECT * FROM orders')
    expect(prompt).toContain('查最近一周下单最多的用户')
    expect(prompt).toContain('不会调用任何工具')
  })

  it('发送前脱敏 SQL 中的凭据', () => {
    const prompt = composeCopilotPrompt(
      {
        text: '优化',
        context: {
          connectionId: 'c1',
          sql: "SELECT * FROM users WHERE phone='13812345678' AND password='p@ss'"
        }
      },
      connection
    )

    expect(prompt).not.toContain('13812345678')
    expect(prompt).not.toContain("password='p@ss'")
    expect(prompt).toContain('138****5678')
  })

  it('没有连接时明确标注未关联', () => {
    const prompt = composeCopilotPrompt({ text: '写个统计 SQL' }, null)
    expect(prompt).toContain('未关联具体连接')
  })

  it('超长上下文截断', () => {
    const prompt = composeCopilotPrompt(
      { text: '解释', context: { connectionId: 'c1', sql: 'x'.repeat(MAX_CONTEXT_CHARS + 100) } },
      connection
    )
    expect(prompt).toContain('上下文已截断')
    expect(prompt.length).toBeLessThan(MAX_CONTEXT_CHARS + 1000)
  })
})
