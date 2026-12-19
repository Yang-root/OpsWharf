import { describe, expect, it } from 'vitest'
import type { DiagnosisReport, DiagnosisStep } from '../../shared/api'
import { analyzeFaultLogs, hostCheckEvidence } from './fault-analysis'

const end = Date.parse('2026-12-18T12:00:00.000Z')

describe('087 故障容器日志分析', () => {
  it('按采集时刻比较前后两个 5 分钟窗口，仅保留统计和固定解释', () => {
    const analysis = analyzeFaultLogs([
      '2026-12-18T11:45:00Z ERROR old outside',
      '2026-12-18T11:52:00Z ERROR pool timeout token=private-token-1',
      '2026-12-18T11:53:10Z ERROR pool timeout password=private-pass-2',
      '2026-12-18T11:59:30Z ERROR pool timeout token=private-token-3',
      'not timestamp line'
    ].join('\n'), false, end)
    expect(analysis).toBeDefined()
    if (!analysis) throw new Error('missing analysis')
    expect(analysis.start).toBe('2026-12-18T11:50:00.000Z')
    expect(analysis.middle).toBe('2026-12-18T11:55:00.000Z')
    expect(analysis.end).toBe('2026-12-18T12:00:00.000Z')
    expect(analysis.current).toBe(1)
    expect(analysis.previous).toBe(2)
    expect(analysis.outside).toBe(1)
    expect(analysis.skippedLines).toBe(1)
    expect(analysis.truncated).toBe(false)
    expect(analysis.context.candidates[0]?.cause).toBe('连接容量不足或下游不可达')
    expect(analysis.context.facts.length).toBe(1)
    expect('patterns' in analysis).toBe(false)
    const serialized = JSON.stringify(analysis)
    expect(serialized).not.toMatch(/private-token|private-pass|pool timeout/)
  })

  it('缺基线和无错误样本都不推定服务健康', () => {
    const analysis = analyzeFaultLogs('2026-12-18T11:59:00Z INFO started', false, end)
    expect(analysis).toMatchObject({ current: 1, previous: 0, skippedLines: 0, outside: 0 })
    expect(analysis?.context.candidates).toEqual([])
    const gaps = analysis?.context.gaps.join('') ?? ''
    expect(gaps).toContain('缺少比较基线')
    expect(gaps).toContain('不能仅凭无错误样本推定服务健康')

    const emptyCurrent = analyzeFaultLogs('2026-12-18T11:52:00Z INFO old', false, end)
    expect(emptyCurrent).toMatchObject({ current: 0, previous: 1 })
    expect(emptyCurrent?.context.gaps.join('')).toContain('当前窗口无可识别记录')
  })

  it('截断与不可解析记录保持可见，分析异常不抛出', () => {
    const analysis = analyzeFaultLogs('2026-12-18T11:58:00Z INFO ok\nbroken', true, end)
    expect(analysis).toMatchObject({ truncated: true, skippedLines: 1 })
    expect(analysis?.context.gaps.join('')).toContain('已截断')
    expect(analysis?.context.gaps.join('')).toContain('1 行无法识别')
    expect(analyzeFaultLogs('x', false, Number.NaN)).toBeUndefined()
  })
})

const step = (overrides: Partial<DiagnosisStep>): DiagnosisStep => ({
  id: 'ssh-metrics',
  title: '主机资源指标',
  kind: 'ssh-metrics',
  connectionId: 'conn-1',
  connectionName: '测试主机',
  status: 'ok',
  durationMs: 1,
  summary: '负载 0.10',
  ...overrides
})

const report = (overrides: Partial<DiagnosisReport>): DiagnosisReport => ({
  id: 'report-1',
  playbookId: 'host-resource',
  playbookName: '主机资源与登录排查',
  startedAt: '2026-12-18T11:00:00.000Z',
  durationMs: 5,
  targets: [],
  steps: [],
  findings: [],
  conclusion: '未发现明显异常；共采集 2 项证据',
  scopeConnectionIds: ['conn-1'],
  ...overrides
})

describe('087 主机排查压缩证据', () => {
  it('压缩步骤、发现和结论，部分失败明确标注且不复制日志原文', () => {
    const evidence = hostCheckEvidence(report({
      steps: [
        step({ summary: '负载 0.10 token=abc' }),
        step({
          id: 'ssh-log-system',
          title: '系统日志尾部',
          kind: 'ssh-log',
          status: 'error',
          summary: '执行失败',
          error: '读取失败 password=xyz',
          evidence: {
            kind: 'log',
            source: 'system',
            lines: ['raw system log line secret'],
            matched: [],
            totalLines: 1,
            truncated: false
          }
        }),
        step({
          id: 'ssh-log-auth',
          title: '认证日志尾部',
          kind: 'ssh-log',
          status: 'skipped',
          summary: '缺少可用连接，已跳过'
        })
      ],
      findings: [{
        id: 'f1',
        severity: 'warning',
        title: '内存使用率偏高',
        detail: 'raw detail secret',
        evidenceStepIds: ['ssh-metrics']
      }]
    }))
    expect(evidence).toMatchObject({
      id: 'diagnosis',
      source: 'diagnosis',
      title: '主机资源与登录排查',
      status: 'failed',
      collectedAt: '2026-12-18T11:00:00.000Z'
    })
    expect(evidence.detail).toBeUndefined()
    expect(evidence.hostCheck?.steps.map(item => item.status)).toEqual(['ok', 'error', 'skipped'])
    expect(evidence.hostCheck?.steps[1].error).toContain('读取失败')
    expect(evidence.hostCheck?.findings).toEqual([{ severity: 'warning', title: '内存使用率偏高' }])
    const serialized = JSON.stringify(evidence)
    expect(serialized).not.toMatch(/raw system log line|raw detail|abc|xyz|secret/)
    expect(serialized).toContain('敏感字段已隐藏')
  })

  it('步骤全部完成时为已采集，空步骤按未完成处理', () => {
    expect(hostCheckEvidence(report({ steps: [step({ status: 'ok' })] })).status).toBe('ok')
    expect(hostCheckEvidence(report({ steps: [step({ status: 'warn' })] })).status).toBe('ok')
    expect(hostCheckEvidence(report({ steps: [] })).status).toBe('failed')
  })
})
