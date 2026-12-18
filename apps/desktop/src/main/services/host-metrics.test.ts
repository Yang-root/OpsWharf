import { expect, it } from 'vitest'
import type { DiagnosisStep, InspectionReportItem, SshMetrics } from '../../shared/api'
import { hostIndicators, hostMetricRows, missingHostIndicators } from '../../shared/host-metrics'
import { evaluateFindings, extractMetricsSignals } from './diagnosis.model'
import { resolveAlertMetricValue } from './alert.model'

const host: SshMetrics = {
  load1: 1.998, cpuCount: 2, load5: null, load15: null,
  memoryUsed: 7999, memoryTotal: 10000, diskUsed: 0, diskTotal: 1024,
  uptimeSeconds: null, netRxBytes: null, netTxBytes: null
}

it('告警与诊断基于相同比值，未达到阈值时不能因显示舍入触发', () => {
  const item = { metrics: host } as InspectionReportItem
  const signals = extractMetricsSignals(host)
  expect(signals.memoryPercent).toBeCloseTo(79.99)
  expect(signals.loadPerCpu).toBeCloseTo(0.999)
  for (const key of ['memoryPercent', 'loadPerCpu', 'diskPercent', 'load1'] as const) {
    expect(resolveAlertMetricValue(key, item)).toBe(signals[key])
  }
  const findings = (metrics: SshMetrics) => evaluateFindings([{ id: 'ssh', signals: extractMetricsSignals(metrics) } as DiagnosisStep])
  expect(findings(host)).toHaveLength(0)
  expect(findings({ ...host, memoryUsed: 8000, load1: 2 })).toHaveLength(2)
  expect(missingHostIndicators(host)).toBeUndefined()
  expect(hostMetricRows(host)).toContainEqual(['磁盘','0 B / 1.0 KB（0.0%）'])
})

it('缺失、越界或无效的数据不参与判定，有效零值保留', () => {
  const metrics = { ...host, cpuCount: 1.5, load1: 0, diskUsed: 1025, memoryTotal: 0 }
  expect(extractMetricsSignals(metrics)).toEqual({ load1: 0 })
  expect(missingHostIndicators(metrics)).toContain('每核负载、内存使用率、磁盘使用率')
  expect(resolveAlertMetricValue('diskPercent', { metrics } as InspectionReportItem)).toBeNull()
  expect(hostIndicators({ load1: Infinity, memoryUsed: -1, memoryTotal: 1, uptimeSeconds: NaN }))
    .toEqual({ load1: null, loadPerCpu: null, memoryPercent: null, diskPercent: null, hostUptimeSeconds: null })
})
