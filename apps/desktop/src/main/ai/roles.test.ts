import { describe, expect, it } from 'vitest'
import { composeRolePrompt, normalizeExpertRole } from './roles'

describe('normalizeExpertRole', () => {
  it('接受四个角色', () => {
    expect(normalizeExpertRole('general')).toBe('general')
    expect(normalizeExpertRole('dba')).toBe('dba')
    expect(normalizeExpertRole('host')).toBe('host')
    expect(normalizeExpertRole('inspection')).toBe('inspection')
  })

  it('未知值回退通用', () => {
    expect(normalizeExpertRole('dba ')).toBe('general')
    expect(normalizeExpertRole(undefined)).toBe('general')
    expect(normalizeExpertRole(1)).toBe('general')
  })
})

describe('composeRolePrompt', () => {
  it('通用角色保持原文', () => {
    expect(composeRolePrompt('general', '查一下慢查询')).toBe('查一下慢查询')
    expect(composeRolePrompt(undefined, '查一下慢查询')).toBe('查一下慢查询')
  })

  it('DBA 角色含只读约束且用户请求在后', () => {
    const prompt = composeRolePrompt('dba', '订单库为什么慢')
    expect(prompt).toContain('当前角色：DBA 专家')
    expect(prompt).toContain('不执行写操作')
    expect(prompt).toContain('ops_collaborate')
    expect(prompt.indexOf('当前角色')).toBeLessThan(prompt.indexOf('订单库为什么慢'))
    expect(prompt).toContain('## 用户请求')
  })

  it('主机与巡检角色包含各自关注点', () => {
    const host = composeRolePrompt('host', '看下负载')
    expect(host).toContain('SSH 指标')
    expect(host).toContain('ops_ssh_run_script')
    expect(host).toContain('不执行未经审批')

    const inspection = composeRolePrompt('inspection', '昨天哪些任务失败')
    expect(inspection).toContain('任务历史')
    expect(inspection).toContain('不触发任务')
  })

  it('未知角色按通用处理', () => {
    expect(composeRolePrompt('unknown', '问题')).toBe('问题')
  })
})
