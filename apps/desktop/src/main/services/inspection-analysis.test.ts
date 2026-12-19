import { describe, expect, it } from 'vitest'
import type { InspectionContainerHealth, InspectionReport, InspectionReportItem } from '../../shared/api'
import {
  buildAnalysisPrompt,
  detectInspectionAnomalies,
  MAX_ANALYSIS_FINDINGS,
  MAX_ANALYSIS_PROMPT_CHARS,
  MAX_ANALYSIS_RECOMMENDATIONS,
  parseAnalysisResponse
} from './inspection-analysis'

function container(overrides: Partial<InspectionContainerHealth> = {}): InspectionContainerHealth {
  return {
    id: 'abc123def456',
    name: 'app-1',
    image: 'shop/app:1.0',
    state: 'running',
    health: 'healthy',
    project: 'shop',
    service: 'app',
    status: 'Up 2 hours (healthy)',
    ...overrides
  }
}

function item(overrides: Partial<InspectionReportItem> = {}): InspectionReportItem {
  return {
    connectionId: 'conn-ssh-1',
    name: '主机 A',
    type: 'ssh',
    ok: true,
    durationMs: 12,
    containers: [container()],
    ...overrides
  }
}

function report(items: InspectionReportItem[]): InspectionReport {
  return {
    templateId: 'ssh-docker-health',
    templateName: '容器健康巡检',
    type: 'ssh',
    startedAt: '2026-12-11T00:00:00.000Z',
    durationMs: 20,
    successCount: items.filter((entry) => entry.ok).length,
    failureCount: items.filter((entry) => !entry.ok).length,
    items
  }
}

describe('确定性异常识别', () => {
  it('正常退出或缺失退出码不自动触发故障', () => {
    const containers = ['Exited (0) 1 hour ago', 'unknown'].map(status =>
      container({ state: 'exited', status, health: 'none' }))
    expect(detectInspectionAnomalies(report([item({containers})]))).toEqual([])
  })

  it('健康容器不报异常', () => {
    expect(detectInspectionAnomalies(report([item()]))).toEqual([])
  })

  it('unhealthy / exited / dead 记为 critical，restarting 记为 warning', () => {
    const anomalies = detectInspectionAnomalies(
      report([
        item({
          containers: [
            container({ id: 'c1', name: 'bad-health', health: 'unhealthy' }),
            container({ id: 'c2', name: 'exited', state: 'exited', status: 'Exited (1)' }),
            container({ id: 'c3', name: 'dead', state: 'dead' }),
            container({ id: 'c4', name: 'restarting', state: 'restarting' })
          ]
        })
      ])
    )
    expect(anomalies).toHaveLength(4)
    expect(anomalies.map((entry) => entry.containerName)).toEqual([
      'bad-health',
      'exited',
      'dead',
      'restarting'
    ])
    expect(anomalies.slice(0, 3).every((entry) => entry.severity === 'critical')).toBe(true)
    expect(anomalies[3].severity).toBe('warning')
    expect(anomalies.every((entry) => entry.kind === 'container-health')).toBe(true)
  })

  it('连接执行失败也计入异常，且不解析容器', () => {
    const anomalies = detectInspectionAnomalies(
      report([
        item({ ok: false, error: '连接超时', containers: undefined }),
        item({ connectionId: 'conn-2', name: '主机 B', ok: true, containers: [] })
      ])
    )
    expect(anomalies).toHaveLength(1)
    expect(anomalies[0].kind).toBe('connection-failed')
    expect(anomalies[0].detail).toBe('连接超时')
  })

  it('paused / starting / 无健康检查不当作异常', () => {
    const anomalies = detectInspectionAnomalies(
      report([
        item({
          containers: [
            container({ id: 'p1', state: 'paused' }),
            container({ id: 'p2', health: 'starting' }),
            container({ id: 'p3', health: 'none' })
          ]
        })
      ])
    )
    expect(anomalies).toEqual([])
  })
})

describe('分析提示词', () => {
  it('包含模板、异常与容器清单，并声明 JSON 输出约束', () => {
    const prompt = buildAnalysisPrompt(report([item({
      containers: [container({ health: 'unhealthy' })]
    })]), detectInspectionAnomalies(report([item({
      containers: [container({ health: 'unhealthy' })]
    })])))
    expect(prompt).toContain('容器健康巡检')
    expect(prompt).toContain('主机 A')
    expect(prompt).toContain('app-1')
    expect(prompt).toContain('unhealthy')
    expect(prompt).toContain('只输出单个 JSON 对象')
    expect(prompt).toContain('不能当作正常')
  })

  it('大结果截断到固定上限', () => {
    const rows = Array.from({ length: 50 }, (_, index) => [`row-${index}-${'x'.repeat(80)}`])
    const items = Array.from({ length: 60 }, (_, index) =>
      item({
        connectionId: `conn-${index}`,
        name: `主机 ${index}`,
        type: 'mysql',
        containers: undefined,
        query: { columns: ['payload'], rows, rowCount: 50, truncated: false }
      })
    )
    const prompt = buildAnalysisPrompt(report(items), [])
    expect(prompt.length).toBeLessThanOrEqual(MAX_ANALYSIS_PROMPT_CHARS + 20)
    expect(prompt).toContain('[报告已截断]')
    expect(prompt).toContain('主机 0')
  })

  it('单个连接只带前 5 行与固定列信息', () => {
    const rows = Array.from({ length: 50 }, (_, index) => [`row-${index}`])
    const prompt = buildAnalysisPrompt(
      report([
        item({
          type: 'mysql',
          containers: undefined,
          query: { columns: ['payload'], rows, rowCount: 50, truncated: false }
        })
      ]),
      []
    )
    expect(prompt).toContain('row-4')
    expect(prompt).not.toContain('row-5')
    expect(prompt).toContain('总行数：50')
  })
})

describe('模型输出解析', () => {
  it('解析代码块包裹的 JSON', () => {
    const parsed = parseAnalysisResponse(
      '```json\n{"summary":"磁盘接近上限","findings":[{"severity":"warning","title":"磁盘","detail":"使用 90%"}],"recommendations":["检查日志"]}\n```'
    )
    expect(parsed.degraded).toBe(false)
    expect(parsed.summary).toBe('磁盘接近上限')
    expect(parsed.findings).toEqual([{ severity: 'warning', title: '磁盘', detail: '使用 90%' }])
    expect(parsed.recommendations).toEqual(['检查日志'])
  })

  it('非法 JSON 降级为文本摘要', () => {
    const parsed = parseAnalysisResponse('主机 A 的容器 unhealthy，建议检查日志。')
    expect(parsed.degraded).toBe(true)
    expect(parsed.summary).toContain('unhealthy')
    expect(parsed.findings).toEqual([])
  })

  it('字段越界裁剪，非法严重级别回退 info', () => {
    const findings = Array.from({ length: 8 }, (_, index) => ({
      severity: index === 0 ? 'fatal' : 'critical',
      title: `发现 ${index}`,
      detail: 'd'.repeat(500)
    }))
    const recommendations = Array.from({ length: 8 }, (_, index) => `建议 ${index}`)
    const parsed = parseAnalysisResponse(
      JSON.stringify({ summary: 's', findings, recommendations })
    )
    expect(parsed.findings).toHaveLength(MAX_ANALYSIS_FINDINGS)
    expect(parsed.findings[0].severity).toBe('info')
    expect(parsed.findings[0].detail.length).toBeLessThanOrEqual(300)
    expect(parsed.recommendations).toHaveLength(MAX_ANALYSIS_RECOMMENDATIONS)
  })

  it('空摘要但有结构化字段时降级为原文摘要', () => {
    const parsed = parseAnalysisResponse('{"findings":[]}')
    expect(parsed.degraded).toBe(true)
    expect(parsed.summary.length).toBeGreaterThan(0)
  })
})
