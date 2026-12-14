import { describe, expect, it } from 'vitest'
import {
  BUILTIN_RUNBOOKS,
  RUNBOOK_TOOL_SPECS,
  resolveStepParams,
  resolveStepValues,
  validateResolvedStepParams,
  validateRunbookInput
} from './runbook.model'

describe('runbook.model 手册校验', () => {
  it('内置手册全部通过校验且工具已注册', () => {
    for (const runbook of BUILTIN_RUNBOOKS) {
      const valid = validateRunbookInput(runbook)
      expect(valid.steps.length).toBeGreaterThan(0)
      for (const step of valid.steps) {
        expect(RUNBOOK_TOOL_SPECS[step.tool]).toBeDefined()
      }
    }
  })

  it('拒绝未注册工具、重复步骤与不支持参数', () => {
    expect(() =>
      validateRunbookInput({
        name: 'bad',
        description: '',
        parameters: [],
        steps: [{ id: 's1', title: 'x', tool: 'shell.exec' as never, params: {} }]
      })
    ).toThrow('未注册的工具')

    expect(() =>
      validateRunbookInput({
        name: 'bad',
        description: '',
        parameters: [],
        steps: [
          { id: 's1', title: 'x', tool: 'ssh.metrics', params: {} },
          { id: 's1', title: 'y', tool: 'ssh.metrics', params: {} }
        ]
      })
    ).toThrow('步骤 ID 重复')

    expect(() =>
      validateRunbookInput({
        name: 'bad',
        description: '',
        parameters: [],
        steps: [{ id: 's1', title: 'x', tool: 'ssh.metrics', params: { command: 'uptime' } }]
      })
    ).toThrow('不支持参数')
  })

  it('拒绝非法参数名与默认值类型', () => {
    expect(() =>
      validateRunbookInput({
        name: 'bad',
        description: '',
        parameters: [{ name: '1bad', label: 'x', type: 'string', required: false }],
        steps: [{ id: 's1', title: 'x', tool: 'ssh.metrics', params: {} }]
      })
    ).toThrow('参数名无效')

    expect(() =>
      validateRunbookInput({
        name: 'bad',
        description: '',
        parameters: [{ name: 'lines', label: '行数', type: 'number', required: false, default: 'x' as never }],
        steps: [{ id: 's1', title: 'x', tool: 'ssh.metrics', params: {} }]
      })
    ).toThrow('默认值类型不匹配')
  })
})

describe('runbook.model 参数解析', () => {
  it('按类型解析必填、默认值与布尔值', () => {
    const values = resolveStepValues(
      { unit: 'sshd.service', lines: '100', enabled: 'true' },
      [
        { name: 'unit', label: '单元', type: 'string', required: true },
        { name: 'lines', label: '行数', type: 'number', required: false, default: 50 },
        { name: 'enabled', label: '启用', type: 'boolean', required: false }
      ]
    )
    expect(values).toEqual({ unit: 'sshd.service', lines: 100, enabled: true })
    expect(() =>
      resolveStepValues({}, [{ name: 'unit', label: '单元', type: 'string', required: true }])
    ).toThrow('缺少参数')
  })

  it('模板替换保留类型并拒绝缺失参数', () => {
    const step = { id: 's', title: 't', tool: 'service.logs' as const, params: { unit: '{{unit}}', lines: 100 } }
    expect(resolveStepParams(step, { unit: 'sshd.service' })).toEqual({
      unit: 'sshd.service',
      lines: 100
    })
    const prefixed = { ...step, params: { unit: 'prefix-{{unit}}' } }
    expect(resolveStepParams(prefixed, { unit: 'sshd.service' }).unit).toBe('prefix-sshd.service')
    expect(() =>
      resolveStepParams({ ...step, params: { unit: '{{missing}}' } }, {})
    ).toThrow('参数未提供')
  })

  it('运行时校验模板解析后的服务参数', () => {
    expect(
      validateResolvedStepParams('service.status', { unit: 'sshd.service', port: 22 })
    ).toEqual({ unit: 'sshd.service', port: 22 })
    expect(() => validateResolvedStepParams('service.status', { unit: 'a; rm -rf /' })).toThrow()
    expect(() => validateResolvedStepParams('service.action', { unit: 'sshd.service', action: 'kill' })).toThrow()
  })
})
