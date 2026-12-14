import type { InspectionReport, ScheduledAnalysis } from '../../shared/api'
import { aiEngine } from '../ai/engine'
import {
  buildAnalysisPrompt,
  detectInspectionAnomalies,
  parseAnalysisResponse
} from './inspection-analysis'

export const ANALYSIS_TIMEOUT_MS = 90_000

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** 引擎未就绪类错误记为 unavailable；其余调用 / 返回错误记为 failed。 */
function isUnavailable(message: string): boolean {
  return /未启动|未配置|没有可用窗口|initialize|请先配置/i.test(message)
}

/**
 * 定时任务运行后的 AI 分析。
 * 确定性异常始终返回；模型失败只影响摘要字段，不改变巡检结果。
 */
export async function analyzeScheduledRun(
  report: InspectionReport,
  timeoutMs = ANALYSIS_TIMEOUT_MS
): Promise<ScheduledAnalysis> {
  const started = Date.now()
  const anomalies = detectInspectionAnomalies(report)

  try {
    const result = await aiEngine.analyze(buildAnalysisPrompt(report, anomalies), timeoutMs)
    const parsed = parseAnalysisResponse(result.text)
    return {
      status: 'ok',
      summary: parsed.summary,
      findings: parsed.findings,
      recommendations: parsed.recommendations,
      anomalies,
      model: result.model,
      durationMs: Date.now() - started,
      ...(parsed.degraded ? { degraded: true } : {})
    }
  } catch (error) {
    const message = errorMessage(error)
    return {
      status: isUnavailable(message) ? 'unavailable' : 'failed',
      summary: '',
      findings: [],
      recommendations: [],
      anomalies,
      model: null,
      durationMs: Date.now() - started,
      error: message.slice(0, 500)
    }
  }
}
