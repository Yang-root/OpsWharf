import type { DiagnosisReport, FaultEvidenceItem } from '../../shared/api'
import { clusterLogs, safeText } from './insights-logs'

/** 只保留计数与固定规则解释。日志样本和模式正文不再复制进分析摘要。 */
export function analyzeFaultLogs(text: string, truncated: boolean, end: number): FaultEvidenceItem['logAnalysis'] {
  try {
    const result = clusterLogs({ text, truncated, end, minutes: 5, source: 'docker', unit: '容器日志', journal: false })
    const { start, middle, current, previous, skippedLines, outside, context } = result
    const facts = result.patterns.filter(p => p.current && p.error).slice(0, 4)
      .map(p => `错误模式 · 样本第 ${p.line} 行 · 本期 ${p.current} 次 · 上期 ${p.previous} 次`)
    const gaps = [...context.gaps]
    if (!context.candidates.length && current > 0) {
      gaps.push('当前窗口未命中错误模式，不能仅凭无错误样本推定服务健康。')
    }
    return {
      start, middle, end: result.end, current, previous, skippedLines, outside,
      truncated: result.truncated, context: { ...context, facts, gaps }
    }
  } catch {
    // 分析失败不改变已有容器日志的采集状态和恢复判定。
    return undefined
  }
}

export function hostCheckEvidence(report: DiagnosisReport): FaultEvidenceItem {
  const steps = report.steps.map(({ title, status, summary, error }) => ({
    title, status, summary: safeText(summary).slice(0, 240),
    ...(error ? { error: safeText(error).slice(0, 200) } : {})
  }))
  const incomplete = !steps.length || steps.some(s => s.status === 'error' || s.status === 'skipped')
  return {
    id: 'diagnosis', source: 'diagnosis', title: report.playbookName,
    collectedAt: report.startedAt, status: incomplete ? 'failed' : 'ok',
    summary: safeText(report.conclusion).slice(0, 500),
    hostCheck: {
      steps, findings: report.findings.map(({ severity, title }) => ({ severity, title }))
    }
  }
}
