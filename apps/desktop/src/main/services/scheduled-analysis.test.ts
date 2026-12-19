import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { InspectionReport } from '../../shared/api'

import { analyzeScheduledRun, configureScheduledAnalysis } from './scheduled-analysis'

const analyze = vi.fn()

function report(): InspectionReport {
  return {
    templateId: 'ssh-docker-health',
    templateName: '容器健康巡检',
    type: 'ssh',
    startedAt: '2026-12-11T00:00:00.000Z',
    durationMs: 10,
    successCount: 1,
    failureCount: 0,
    items: [
      {
        connectionId: 'conn-1',
        name: '主机 A',
        type: 'ssh',
        ok: true,
        durationMs: 10,
        containers: [
          {
            id: 'c1',
            name: 'app-1',
            image: 'shop/app:1.0',
            state: 'running',
            health: 'unhealthy',
            project: 'shop',
            service: 'app',
            status: 'Up 2 hours (unhealthy)'
          }
        ]
      }
    ]
  }
}

describe('定时任务 AI 分析', () => {
  beforeEach(() => {
    analyze.mockReset()
    configureScheduledAnalysis(analyze)
  })

  it('模型返回结构化 JSON 时记录摘要与发现', async () => {
    analyze.mockResolvedValue({
      text: '{"summary":"容器不健康","findings":[{"severity":"critical","title":"app-1","detail":"unhealthy"}],"recommendations":["检查日志"]}',
      model: 'deepseek-flash'
    })

    const result = await analyzeScheduledRun(report())
    expect(result.status).toBe('ok')
    expect(result.summary).toBe('容器不健康')
    expect(result.findings).toHaveLength(1)
    expect(result.recommendations).toEqual(['检查日志'])
    expect(result.model).toBe('deepseek-flash')
    expect(result.anomalies).toHaveLength(1)
  })

  it('引擎未就绪 / initialize 超时记为不可用，并保留确定性异常', async () => {
    analyze.mockRejectedValue(new Error('AI 引擎响应超时：initialize'))

    const result = await analyzeScheduledRun(report())
    expect(result.status).toBe('unavailable')
    expect(result.error).toContain('initialize')
    expect(result.summary).toBe('')
    expect(result.anomalies.map((item) => item.containerName)).toEqual(['app-1'])
  })

  it('调用失败记为 failed，不抛出', async () => {
    analyze.mockRejectedValue(new Error('请求超时'))

    const result = await analyzeScheduledRun(report())
    expect(result.status).toBe('failed')
    expect(result.error).toBe('请求超时')
  })
  it('未注入分析器时仍保留确定性异常', async () => {
    configureScheduledAnalysis()
    const result = await analyzeScheduledRun(report())
    expect(result.status).toBe('unavailable')
    expect(result.anomalies.length).toBeGreaterThan(0)
    expect(analyze).not.toHaveBeenCalled()
  })
})
