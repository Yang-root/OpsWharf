import { expect, it, vi } from 'vitest'
import { createOpsTools } from './tools'

it('只读/草稿限制在服务端拦截全部写工具且不发起审批', async () => {
  const reason = '当前任务仅授权只读分析（用户要求先不改动），已拒绝写操作'
  const audit = vi.fn()
  const requestApproval = vi.fn(async () => true)
  const tools = createOpsTools({
    scope: () => null,
    audit,
    requestApproval,
    taskWriteBlock: () => reason
  })

  const writeTools = tools.filter((tool) => tool.write)
  expect(writeTools.length).toBeGreaterThan(0)
  expect(tools.some((tool) => !tool.write)).toBe(true)

  for (const tool of writeTools) {
    await expect(tool.handler({})).rejects.toThrow(reason)
  }

  expect(requestApproval).not.toHaveBeenCalled()
  expect(audit).toHaveBeenCalledTimes(writeTools.length)
  const entries = audit.mock.calls.map((call) => call[0] as Record<string, unknown>)
  expect(entries.every((entry) => entry.status === 'error')).toBe(true)
  expect(entries.every((entry) => entry.approval === 'denied')).toBe(true)
  expect(entries.every((entry) => entry.error === reason)).toBe(true)
  expect(new Set(entries.map((entry) => entry.tool))).toEqual(new Set(writeTools.map((tool) => tool.name)))
})
