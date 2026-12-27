import type { Environment as ClusterEnv } from '@shared/api'
export type { ClusterEnv }
export type { K8sGraphCluster as ClusterNode, K8sGraphNode as ServerNode } from '@shared/contracts/k8s-graph'

export const ENV_OPTIONS: { value: 'all' | ClusterEnv; label: string }[] = [
  { value: 'all', label: '全部环境' },
  { value: 'prod', label: '生产环境' },
  { value: 'local', label: '本地环境' },
  { value: 'test', label: '测试环境' }
]

/* ---------- 负载 → 链路颜色：浅蓝（低）→ 琥珀（中）→ 橙 → 红（高） ---------- */

interface ColorStop {
  a: number
  b: number
  c1: [number, number, number]
  c2: [number, number, number]
}

const STOPS: ColorStop[] = [
  { a: 25, b: 55, c1: [163, 210, 251], c2: [94, 169, 239] },
  { a: 55, b: 70, c1: [251, 191, 36], c2: [245, 158, 11] },
  { a: 70, b: 86, c1: [249, 115, 22], c2: [239, 68, 68] },
  { a: 86, b: 100, c1: [239, 68, 68], c2: [220, 38, 38] }
]

function toHex(rgb: number[]): string {
  return (
    '#' +
    rgb
      .map((v) => {
        const s = Math.round(v).toString(16)
        return s.length < 2 ? `0${s}` : s
      })
      .join('')
  )
}

export function loadColor(value: number | null): string {
  if (value == null) return '#c9c4bb'
  let seg = STOPS[STOPS.length - 1]
  for (const stop of STOPS) {
    if (value >= stop.a && value <= stop.b) {
      seg = stop
      break
    }
  }
  if (value < STOPS[0].a) seg = STOPS[0]
  const t = Math.min(1, Math.max(0, (value - seg.a) / (seg.b - seg.a)))
  return toHex([0, 1, 2].map((k) => seg.c1[k] + (seg.c2[k] - seg.c1[k]) * t))
}

export function loadLabel(value: number | null): string {
  if (value == null) return '指标不可用'
  if (value >= 85) return '高负载'
  if (value >= 70) return '负载偏高'
  if (value >= 55) return '负载中等'
  return '负载较低'
}

/** 节点在环上的角度：控制面在顶部居中，工作节点分布在其下方圆周 */
export function satelliteAngles(cpCount: number, workerCount: number): { cp: number[]; workers: number[] } {
  const cpStep = Math.min(28, 160 / Math.max(cpCount, 1))
  const cp: number[] = []
  for (let i = 0; i < cpCount; i++) cp.push(-90 + (i - (cpCount - 1) / 2) * cpStep)
  const minCp = cp.length ? Math.min(...cp) : -90
  const maxCp = cp.length ? Math.max(...cp) : -90
  const start = maxCp + 30
  const end = minCp + 330
  const workers: number[] = []
  if (workerCount === 1) {
    workers.push(start + (end - start) / 2)
  } else {
    for (let j = 0; j < workerCount; j++) workers.push(start + ((end - start) * j) / (workerCount - 1))
  }
  return { cp, workers }
}
