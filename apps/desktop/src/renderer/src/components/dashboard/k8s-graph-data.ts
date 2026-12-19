export type ClusterEnv = 'prod' | 'staging' | 'test'
export type ServerKind = 'cp' | 'worker'
export type ServerStatus = 'ready' | 'warn' | 'bad'

export interface PodSample {
  name: string
  state: 'Running'
}

export interface ServerAlert {
  level: 'Warning' | 'Critical'
  message: string
  meta: string
}

export interface ServerNode {
  /** 全局唯一 id：clusterId/name */
  id: string
  clusterId: string
  name: string
  /** 图谱上展示的短标签（控制面 cp-01 / 工作节点 node-01） */
  label: string
  kind: ServerKind
  status: ServerStatus
  /** 节点负载百分比（CPU、内存较高者），null 表示失联 */
  load: number | null
  cpu: number | null
  mem: number | null
  ip: string
  zone: string
  kubelet: string
  os: string
  heartbeat: string
  podCount: number
  podCapacity: number
  pods: PodSample[]
  alert?: ServerAlert
}

export interface ClusterNode {
  id: string
  name: string
  env: ClusterEnv
  envLabel: string
  region: string
  version: string
  healthy: boolean
  /** 环形布局半径（会被画布尺寸自适应缩放） */
  radius: number
  cpu: number
  mem: number
  podsReady: number
  podsTotal: number
  nodesReady: number
  nodesTotal: number
  controlPlane: number
  workers: number
  servers: ServerNode[]
}

export interface ClusterSpec {
  name: string
  env: ClusterEnv
  envLabel: string
  region: string
  version: string
  /** 服务器名前缀：prod / bj / gz / stg / test */
  prefix: string
  healthy: boolean
  radius: number
  ipBase: string
  podsReady: number
  podsTotal: number
  cpLoads: number[]
  workerLoads: (number | null)[]
  workerPods: number[]
  overrides?: Record<string, Partial<ServerNode>>
}

const POD_POOL: string[][] = [
  ['api-gateway-7c9f6b8d4-x2km', 'order-service-6f8c9d5b7-9x4lp', 'checkout-api-6d9f4b8c7-7x2qm', 'redis-0'],
  ['ingress-nginx-controller-5d8f7c6b9-h4w2n', 'payment-service-84c7d9f6b-t6p9r', 'user-center-6b8c7d5f9-j2s8k', 'mysql-0'],
  ['prometheus-node-exporter-x7k2p', 'api-gateway-7c9f6b8d4-q8z3r', 'inventory-service-5f7b6c8d9-m3x2v', 'kafka-1'],
  ['fluent-bit-9d6c8b7a5-w5n4q', 'order-service-6f8c9d5b7-k2m6p', 'cart-service-7d9e8f6a4-v9t2c', 'postgres-1'],
  ['coredns-7db6d8f4b-8p2xk', 'checkout-api-6d9f4b8c7-b4n7w', 'search-service-8c7d6f5e9-y2q8m', 'elasticsearch-0'],
  ['metrics-server-6d8b7f9c5-z3x6k', 'api-gateway-7c9f6b8d4-t4n8p', 'notify-service-5e8f7c6d9-r7w2k', 'rabbitmq-0']
]

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n)
}

function clampPct(v: number): number {
  return Math.max(2, Math.min(99, Math.round(v)))
}

function buildPods(kind: ServerKind, label: string, seedIdx: number): PodSample[] {
  if (kind === 'cp') {
    const comps = ['kube-apiserver', 'etcd', 'kube-scheduler', 'kube-controller-manager']
    return comps.map((name) => ({ name: `${name}-${label}`, state: 'Running' as const }))
  }
  const pool = POD_POOL[seedIdx % POD_POOL.length]
  return pool.slice(0, 4).map((name) => ({ name, state: 'Running' as const }))
}

function buildServer(
  cluster: ClusterSpec,
  kind: ServerKind,
  index: number,
  load: number | null
): ServerNode {
  const label = kind === 'cp' ? `cp-${pad2(index + 1)}` : `node-${pad2(index + 1)}`
  const name = `${cluster.prefix}-${label}`
  const key = `${kind}:${index}`
  const override = cluster.overrides?.[key] ?? {}
  const status: ServerStatus = load == null ? 'bad' : load >= 85 ? 'warn' : 'ready'
  const zone = `zone-${['a', 'b', 'c'][index % 3]}`
  const ip =
    kind === 'cp'
      ? `${cluster.ipBase}.0.${11 + index}`
      : `${cluster.ipBase}.${['1', '2', '3'][index % 3]}.${10 + index}`
  const podCount = load == null ? 0 : (override.podCount ?? cluster.workerPods[index % cluster.workerPods.length] ?? 12)
  const cpu = load == null ? null : override.cpu ?? (kind === 'cp' ? clampPct(load - 4) : load)
  const mem =
    load == null
      ? null
      : override.mem ?? (kind === 'cp' ? load : clampPct(load - ((index % 3) * 3 + 2)))
  const kubelet = override.kubelet ?? cluster.version
  const heartbeat = load == null ? '4 分钟前（超时）' : override.heartbeat ?? `${10 + (index % 5) * 2} 秒前`
  const alert: ServerAlert | undefined =
    override.alert ??
    (status === 'warn'
      ? {
          level: 'Warning',
          message: `CPU 使用率 ${cpu}%，超过阈值 85%`,
          meta: 'Warning · 已持续 12 分钟'
        }
      : status === 'bad'
        ? {
            level: 'Critical',
            message: 'kubelet 心跳超时，节点状态变为 NotReady',
            meta: 'Critical · 已持续 4 分钟'
          }
        : undefined)

  return {
    id: `${cluster.name}/${name}`,
    clusterId: cluster.name,
    name,
    label,
    kind,
    status,
    load,
    cpu,
    mem,
    ip,
    zone,
    kubelet,
    os: 'Ubuntu 22.04 LTS',
    heartbeat,
    podCount,
    podCapacity: 110,
    pods: load == null ? [] : buildPods(kind, label, index),
    alert,
    ...override
  }
}

function buildCluster(spec: ClusterSpec): ClusterNode {
  const cpServers = spec.cpLoads.map((load, i) => buildServer(spec, 'cp', i, load))
  const workerServers = spec.workerLoads.map((load, i) => buildServer(spec, 'worker', i, load))
  const servers = [...cpServers, ...workerServers]
  const live = servers.filter((s) => s.cpu != null && s.mem != null)
  const cpu = Math.round(live.reduce((sum, s) => sum + (s.cpu ?? 0), 0) / Math.max(1, live.length))
  const mem = Math.round(live.reduce((sum, s) => sum + (s.mem ?? 0), 0) / Math.max(1, live.length))
  const nodesReady = servers.filter((s) => s.status !== 'bad').length

  return {
    id: spec.name,
    name: spec.name,
    env: spec.env,
    envLabel: spec.envLabel,
    region: spec.region,
    version: spec.version,
    healthy: spec.healthy,
    radius: spec.radius,
    cpu,
    mem,
    podsReady: spec.podsReady,
    podsTotal: spec.podsTotal,
    nodesReady,
    nodesTotal: servers.length,
    controlPlane: cpServers.length,
    workers: workerServers.length,
    servers
  }
}

const SPECS: ClusterSpec[] = [
  {
    name: 'prod-shanghai-01',
    env: 'prod',
    envLabel: '生产',
    region: '华东 · 上海',
    version: 'v1.30.2',
    prefix: 'prod',
    healthy: true,
    radius: 126,
    ipBase: '10.20',
    podsReady: 186,
    podsTotal: 192,
    cpLoads: [42, 38, 40],
    workerLoads: [54, 53, 55, 68, 86, 60, 58, 56, 51],
    workerPods: [16, 18, 19, 24, 30, 22, 23, 21, 19],
    overrides: {
      'worker:4': {
        cpu: 86,
        mem: 78,
        ip: '10.20.2.12',
        pods: [
          { name: 'api-gateway-7c9f6b8d4-x2k', state: 'Running' },
          { name: 'order-service-6f8c9d5b7-9x4lp', state: 'Running' },
          { name: 'checkout-api-6d9f4b8c7-7x2qm', state: 'Running' },
          { name: 'redis-0', state: 'Running' }
        ]
      }
    }
  },
  {
    name: 'prod-beijing-01',
    env: 'prod',
    envLabel: '生产',
    region: '华北 · 北京',
    version: 'v1.30.2',
    prefix: 'bj',
    healthy: true,
    radius: 134,
    ipBase: '10.30',
    podsReady: 304,
    podsTotal: 312,
    cpLoads: [39, 36, 41],
    workerLoads: [44, 47, 52, 56, 60, 64, 68, 72, 78, 74, 55, 49],
    workerPods: [18, 20, 22, 24, 26, 28, 30, 32, 34, 30, 24, 20]
  },
  {
    name: 'prod-guangzhou-01',
    env: 'prod',
    envLabel: '生产',
    region: '华南 · 广州',
    version: 'v1.29.6',
    prefix: 'gz',
    healthy: false,
    radius: 126,
    ipBase: '10.40',
    podsReady: 396,
    podsTotal: 408,
    cpLoads: [48, 52, 55],
    workerLoads: [58, 62, 66, 74, 82, 68, 60, null, 54],
    workerPods: [22, 24, 26, 28, 30, 26, 24, 0, 20],
    overrides: {
      'worker:7': {
        label: 'gz-node-08',
        name: 'gz-node-08',
        podCount: 0,
        kubelet: 'v1.29.6',
        alert: {
          level: 'Critical',
          message: 'kubelet 心跳超时，节点状态变为 NotReady',
          meta: 'Critical · 已持续 4 分钟'
        }
      }
    }
  },
  {
    name: 'staging-shanghai-01',
    env: 'staging',
    envLabel: '预发',
    region: '华东 · 上海',
    version: 'v1.30.2',
    prefix: 'stg',
    healthy: true,
    radius: 100,
    ipBase: '10.50',
    podsReady: 82,
    podsTotal: 84,
    cpLoads: [34],
    workerLoads: [38, 42, 47, 61, 50],
    workerPods: [10, 12, 14, 18, 14]
  },
  {
    name: 'test-hangzhou-01',
    env: 'test',
    envLabel: '测试',
    region: '华东 · 杭州',
    version: 'v1.30.2',
    prefix: 'test',
    healthy: true,
    radius: 84,
    ipBase: '10.60',
    podsReady: 36,
    podsTotal: 36,
    cpLoads: [26],
    workerLoads: [29, 33, 37],
    workerPods: [8, 10, 12]
  }
]

export const K8S_CLUSTERS: ClusterNode[] = SPECS.map(buildCluster)

export const ENV_OPTIONS: { value: 'all' | ClusterEnv; label: string }[] = [
  { value: 'all', label: '全部环境' },
  { value: 'prod', label: '生产环境' },
  { value: 'staging', label: '预发环境' },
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
  if (value == null) return '离线'
  if (value >= 85) return '高负载'
  if (value >= 70) return '负载偏高'
  if (value >= 55) return '负载中等'
  return '负载较低'
}

/** 节点在环上的角度：控制面在顶部居中，工作节点分布在其下方圆周 */
export function satelliteAngles(cpCount: number, workerCount: number): { cp: number[]; workers: number[] } {
  const cpStep = 28
  const cp: number[] = []
  for (let i = 0; i < cpCount; i++) cp.push(-90 + (i - (cpCount - 1) / 2) * cpStep)
  const minCp = Math.min(...cp)
  const maxCp = Math.max(...cp)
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