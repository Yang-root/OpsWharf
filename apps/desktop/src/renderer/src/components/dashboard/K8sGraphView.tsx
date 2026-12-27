import {
  ArrowRight,
  Check,
  Copy,
  Cpu,
  Maximize2,
  Minus,
  Network,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Server,
  TriangleAlert,
  X
} from 'lucide-react'
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent
} from 'react'
import {
  ENV_OPTIONS,
  loadColor,
  satelliteAngles,
  type ClusterEnv,
  type ClusterNode,
  type ServerNode
} from './k8s-graph-data'
import type { K8sGraphSnapshot } from '@shared/contracts/k8s-graph'
import { GraphImportPanel, GraphLinks, evidence, openGraphPage } from './GraphControls'
import { useUiStore } from '../../stores/ui.store'

type EnvFilter = 'all' | ClusterEnv
type Selection =
  | { kind: 'cluster'; clusterId: string }
  | { kind: 'server'; clusterId: string; serverId: string }
  | null

interface Offset {
  x: number
  y: number
}

interface Size {
  w: number
  h: number
}

interface PlacedSatellite {
  cluster: ClusterNode
  server: ServerNode
  x: number
  y: number
  seed: number
}

interface PlacedCluster {
  cluster: ClusterNode
  hubX: number
  hubY: number
  sats: PlacedSatellite[]
}

interface Scene {
  placed: PlacedCluster[]
  ghost: { x: number; y: number } | null
}

interface DragState {
  mode: 'pan' | 'cluster' | 'node'
  key: string
  pointerId: number
  startX: number
  startY: number
  originX: number
  originY: number
  moved: boolean
  select?: () => void
}

const ZOOM_MIN = 0.55
const ZOOM_MAX = 2.2

function fmt(v: number): string {
  return v.toFixed(1)
}

function rnd(n: number): number {
  const x = Math.sin(n * 127.1 + 311.7) * 43758.5453
  return x - Math.floor(x)
}

function isCp(server: ServerNode): boolean {
  return server.kind === 'cp'
}

function buildScene(
  clusters: ClusterNode[],
  envFilter: EnvFilter,
  size: Size,
  clusterOffsets: Record<string, Offset>,
  nodeOffsets: Record<string, Offset>,
  satLags: Record<string, Offset>
): Scene {
  if (size.w < 10 || size.h < 10) return { placed: [], ghost: null }
  const visible = clusters.filter((c) => envFilter === 'all' || c.env === envFilter)
  const total = visible.length + 1
  const cols = total <= 2 ? Math.max(1, total) : 3
  const rows = Math.max(1, Math.ceil(total / cols))
  const cellW = size.w / cols
  // 底部预留 22px：避免末行节点标签被左下角「链路负载」浮层遮挡
  const cellH = Math.max(1, size.h - 22) / rows

  const placed: PlacedCluster[] = visible.map((cluster, ci) => {
    const col = ci % cols
    const row = Math.floor(ci / cols)
    const cx = cellW * (col + 0.5)
    const cy = cellH * (row + 0.5)
    const fit = Math.min(
      1,
      (cellW / 2 - 26) / (cluster.radius + 20),
      (cellH / 2 - 38) / (cluster.radius + 20)
    )
    const r = Math.max(46, cluster.radius * Math.max(0.42, fit))
    const clusterOff = clusterOffsets[cluster.id] ?? { x: 0, y: 0 }
    const hubX = cx + clusterOff.x
    const hubY = cy + clusterOff.y
    const shown = cluster.servers.filter(s => s.kind === 'cp').length
    const angles = satelliteAngles(shown, cluster.servers.length - shown)
    let cpIdx = 0
    let workerIdx = 0

    const sats: PlacedSatellite[] = cluster.servers.map((server, si) => {
      const angle = isCp(server) ? angles.cp[cpIdx++] ?? -90 : angles.workers[workerIdx++] ?? 0
      const rad = (angle * Math.PI) / 180
      const nodeOff = nodeOffsets[server.id] ?? { x: 0, y: 0 }
      const lag = satLags[server.id] ?? { x: 0, y: 0 }
      return {
        cluster,
        server,
        x: hubX + r * Math.cos(rad) + nodeOff.x + lag.x,
        y: hubY + r * Math.sin(rad) + nodeOff.y + lag.y,
        seed: ci * 13 + si * 3.7 + 1
      }
    })
    return { cluster, hubX, hubY, sats }
  })

  const ghostIndex = visible.length
  const ghost = {
    x: cellW * ((ghostIndex % cols) + 0.5),
    y: cellH * (Math.floor(ghostIndex / cols) + 0.5)
  }
  return { placed, ghost }
}

function Packet({
  path,
  dur,
  begin,
  color,
  scale,
  opacity = 1
}: {
  path: string
  dur: number
  begin: number
  color: string
  scale: number
  opacity?: number
}) {
  return (
    <g opacity={opacity}>
      <animateMotion
        path={path}
        dur={`${dur.toFixed(2)}s`}
        begin={`${begin.toFixed(2)}s`}
        repeatCount="indefinite"
      />
      <circle r={6.2 * scale} fill={color} opacity={0.12} />
      <circle r={4.4 * scale} fill={color} opacity={0.24} />
      <circle r={3.0 * scale} fill={color} opacity={0.36} />
      <circle r={2.2 * scale} fill={color} />
      <circle r={1.0 * scale} fill="#ffffff" opacity={0.96} />
    </g>
  )
}

function TrailDot({
  path,
  dur,
  begin,
  color,
  r,
  opacity
}: {
  path: string
  dur: number
  begin: number
  color: string
  r: number
  opacity: number
}) {
  return (
    <g opacity={opacity}>
      <animateMotion
        path={path}
        dur={`${dur.toFixed(2)}s`}
        begin={`${begin.toFixed(2)}s`}
        repeatCount="indefinite"
      />
      <circle r={r} fill={color} />
    </g>
  )
}

/* ------------------------------ 右侧详情面板 ------------------------------ */

function usageColor(value: number): string {
  if (value >= 90) return '#dc2626'
  if (value >= 70) return '#f59e0b'
  return 'var(--app-brand)'
}

function usageTextClass(value: number): string {
  return value >= 70 ? ' is-amber' : ''
}

function DetailPanel({
  clusters, onRemove,
  selection,
  onClose,
  onSelectCluster,
  onSelectServer,
  onGoInfra
}: {
  clusters: ClusterNode[]
  onRemove: (id:string) => void
  selection: Selection
  onClose: () => void
  onSelectCluster: (clusterId: string) => void
  onSelectServer: (clusterId: string, serverId: string) => void
  onGoInfra: () => void
}) {
  const [copied, setCopied] = useState<string | null>(null)
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current)
    }
  }, [])

  const copyText = (key: string, text: string) => {
    if (!navigator.clipboard) return
    navigator.clipboard
      .writeText(text)
      .then(() => {
        setCopied(key)
        if (timerRef.current) clearTimeout(timerRef.current)
        timerRef.current = setTimeout(() => setCopied(null), 1600)
      })
      .catch(() => {})
  }

  const cluster = selection ? clusters.find((c) => c.id === selection.clusterId) ?? null : null
  const server =
    cluster && selection?.kind === 'server'
      ? cluster.servers.find((s) => s.id === selection.serverId) ?? null
      : null

  if (!cluster) {
    return (
      <aside className="kg-inspector" aria-label="节点详情">
        <div className="kg-empty">
          <span className="kg-empty-ico">
            <Network size={22} strokeWidth={1.8} />
          </span>
          <b>点击节点查看详情</b>
          <p>选择图谱中的集群或服务器，这里会展示它的基础信息、资源使用与告警。</p>
          <ul>
            <li>拖拽节点 · 调整服务器位置</li>
            <li>拖拽空白 · 平移画布</li>
            <li>滚轮 / ± · 缩放视图</li>
            <li>双击空白 / 复位 · 恢复默认布局</li>
          </ul>
        </div>
      </aside>
    )
  }

  if (selection?.kind === 'cluster') {
    const podPct = cluster.podsTotal ? Math.round((cluster.podsReady ?? 0) / cluster.podsTotal * 100) : null
    const badServers = cluster.servers.filter((s) => s.status !== 'ready')
    return (
      <aside className="kg-inspector" aria-label="集群详情">
        <div className="kg-ins-head">
          <span className="kg-ins-icon is-cluster">
            <Network size={20} strokeWidth={1.8} />
          </span>
          <div className="kg-ins-title">
            <div className="kg-ins-name">{cluster.name}</div>
            <div className="kg-ins-role">
              {cluster.envLabel}集群 · {cluster.region} · {cluster.version}
            </div>
          </div>
          <button type="button" className="kg-ins-close" aria-label="关闭详情" title="关闭" onClick={onClose}>
            <X size={13} />
          </button>
        </div>

        <div className="kg-ins-tags">
          {cluster.healthy ? (
            <span className="kg-pill ok">
              <i className="kg-dot" />
              健康
            </span>
          ) : (
            <span className="kg-pill amber">
              <i className="kg-dot" />
              {cluster.status === 'offline' ? '不可访问' : '降级'}
            </span>
          )}
          <span className="kg-pill neutral">
            {cluster.status === 'offline' ? '节点信息不可用' : cluster.controlPlane + ' 控制面 · ' + cluster.workers + ' 工作节点'}
          </span>
        </div>

        <div className="kg-ins-sec is-first">
          <div className="kg-ins-sec-title">基础信息</div>
          <div className="kg-kv-grid">
            <div>
              <span>环境</span>
              <b>{cluster.envLabel}</b>
            </div>
            <div>
              <span>地域</span>
              <b>{cluster.region}</b>
            </div>
            <div>
              <span>K8s 版本</span>
              <b className="num">{cluster.version}</b>
            </div>
            <div>
              <span>节点就绪</span>
              <b className="num">
                {cluster.status === 'offline' ? '—' : cluster.nodesReady + ' / ' + cluster.nodesTotal}
              </b>
            </div>
            <div>
              <span>Pod 就绪</span>
              <b className="num">
                {cluster.podsReady ?? '—'} / {cluster.podsTotal ?? '—'}
              </b>
            </div>
            <div>
              <span>最近同步</span>
              <b>{new Date(cluster.observedAt).toLocaleTimeString()}</b>
            </div>
          </div>
        </div>

        <div className="kg-ins-sec">
          <div className="kg-ins-sec-title">资源使用</div>
          <div className="kg-res-row">
            <div className="kg-res-head">
              <span className="kg-rname">CPU</span>
              <span>
                <b className={`kg-rval num${usageTextClass(cluster.cpu ?? 0)}`}>{cluster.cpu == null ? '指标不可用' : cluster.cpu + '%'}</b>
                <span className="kg-rsub">集群平均</span>
              </span>
            </div>
            <div className="kg-res-track">
              <i style={{ width: (cluster.cpu ?? 0) + '%', background: loadColor(cluster.cpu) }} />
            </div>
          </div>
          <div className="kg-res-row">
            <div className="kg-res-head">
              <span className="kg-rname">内存</span>
              <span>
                <b className={`kg-rval num${usageTextClass(cluster.mem ?? 0)}`}>{cluster.mem == null ? '指标不可用' : cluster.mem + '%'}</b>
                <span className="kg-rsub">集群平均</span>
              </span>
            </div>
            <div className="kg-res-track">
              <i style={{ width: (cluster.mem ?? 0) + '%', background: loadColor(cluster.mem) }} />
            </div>
          </div>
          <div className="kg-res-row">
            <div className="kg-res-head">
              <span className="kg-rname">Pod</span>
              <span>
                <b className="kg-rval num">
                  {cluster.podsReady ?? '—'} / {cluster.podsTotal ?? '—'}
                </b>
                <span className="kg-rsub num">{podPct == null ? '—' : podPct + '%'}</span>
              </span>
            </div>
            <div className="kg-res-track">
              <i style={{ width: (podPct ?? 0) + '%', background: 'var(--app-brand)' }} />
            </div>
          </div>
        </div>

        {badServers.length > 0 && (
          <div className="kg-ins-sec">
            <div className="kg-ins-sec-title">
              异常节点 <em>{badServers.length} 台</em>
            </div>
            {badServers.map((s) => (
              <button
                key={s.id}
                type="button"
                className="kg-bad-node"
                onClick={() => onSelectServer(cluster.id, s.id)}
              >
                <span className="kg-bad-dot" />
                <span className="kg-bad-text">
                  <b>{s.name}</b>
                  <em>{s.alert?.message ?? '节点状态异常'}</em>
                </span>
                <ArrowRight size={13} />
              </button>
            ))}
          </div>
        )}

        <GraphLinks cluster={cluster} remove={() => onRemove(cluster.id)} />
        <div className="kg-ins-actions">
          <button type="button" className="kg-ibtn is-primary" onClick={onGoInfra}>
            查看集群资源
            <ArrowRight size={13} />
          </button>
          <button
            type="button"
            className="kg-ibtn"
            onClick={() => copyText('cluster', cluster.name)}
          >
            {copied === 'cluster' ? <Check size={13} /> : <Copy size={13} />}
            {copied === 'cluster' ? '已复制' : '复制集群名'}
          </button>
        </div>
      </aside>
    )
  }

  if (!server) {
    return (
      <aside className="kg-inspector" aria-label="节点详情">
        <div className="kg-empty">
          <span className="kg-empty-ico">
            <Network size={22} strokeWidth={1.8} />
          </span>
          <b>点击节点查看详情</b>
          <p>节点已不在当前筛选范围内，请重新选择图谱中的节点。</p>
        </div>
      </aside>
    )
  }

  const podPct = server.podCapacity && server.podCount != null ? Math.round(server.podCount / server.podCapacity * 100) : null
  const iconClass = isCp(server)
    ? 'is-cp'
    : server.status === 'warn'
      ? 'is-warn'
      : server.status === 'bad'
        ? 'is-bad'
        : 'is-worker'
  const ipKey = `ip-${server.id}`

  return (
    <aside className="kg-inspector" aria-label="节点详情">
      <div className="kg-ins-head">
        <span className={`kg-ins-icon ${iconClass}`}>
          {isCp(server) ? <Cpu size={20} /> : <Server size={20} />}
        </span>
        <div className="kg-ins-title">
          <div className="kg-ins-name">{server.name}</div>
          <div className="kg-ins-role">
            {isCp(server) ? '控制面服务器 · control-plane' : server.roleKnown ? '工作节点 · worker' : '未标注角色 · 计入工作节点'} · {cluster.name}
          </div>
        </div>
        <button type="button" className="kg-ins-close" aria-label="关闭详情" title="关闭" onClick={onClose}>
          <X size={13} />
        </button>
      </div>

      <div className="kg-ins-tags">
        {server.status === 'bad' ? (
          <>
            <span className="kg-pill red">
              <i className="kg-dot" />
              {server.ready}
            </span>
          </>
        ) : (
          <>
            <span className="kg-pill ok">
              <i className="kg-dot" />
              就绪
            </span>
            {server.status === 'warn' ? (
              <span className="kg-pill amber">
                <i className="kg-dot" />
                {server.conditions.join("、") || "负载偏高"}
              </span>
            ) : server.load != null && server.load >= 70 ? (
              <span className="kg-pill amber">
                <i className="kg-dot" />
                负载偏高
              </span>
            ) : null}
          </>
        )}
      </div>

      <div className="kg-ins-sec is-first">
        <div className="kg-ins-sec-title">基础信息</div>
        <div className="kg-kv-grid">
          <div>
            <span>所属集群</span>
            <button
              type="button"
              className="kg-link"
              title="查看集群详情"
              onClick={() => onSelectCluster(cluster.id)}
            >
              {cluster.name}
            </button>
          </div>
          <div>
            <span>可用区</span>
            <b>{server.zone}</b>
          </div>
          <div>
            <span>IP 地址</span>
            <b className="num">{server.ip}</b>
          </div>
          <div>
            <span>kubelet 版本</span>
            <b className="num">{server.kubelet}</b>
          </div>
          <div>
            <span>操作系统</span>
            <b>{server.os}</b>
          </div>
          <div>
            <span>最近心跳</span>
            <b>{server.heartbeat}</b>
          </div>
        </div>
      </div>

      <div className="kg-ins-sec">
        <div className="kg-ins-sec-title">资源使用</div>
        <div className="kg-res-row">
          <div className="kg-res-head">
            <span className="kg-rname">CPU</span>
            <span>
              <b className={`kg-rval num${server.cpu == null ? '' : usageTextClass(server.cpu)}`}>
                {server.cpu == null ? '—' : `${server.cpu}%`}
              </b>
              <span className="kg-rsub num">
                {server.cpu == null ? '指标不可用 · ' : ''}容量 {server.capacityCpu}
              </span>
            </span>
          </div>
          <div className="kg-res-track">
            <i
              style={{
                width: `${server.cpu ?? 0}%`,
                background: server.cpu == null ? '#c9c4bb' : usageColor(server.cpu)
              }}
            />
          </div>
        </div>
        <div className="kg-res-row">
          <div className="kg-res-head">
            <span className="kg-rname">内存</span>
            <span>
              <b className={`kg-rval num${server.mem == null ? '' : usageTextClass(server.mem)}`}>
                {server.mem == null ? '—' : `${server.mem}%`}
              </b>
              <span className="kg-rsub num">
                {server.mem == null ? '指标不可用 · ' : ''}容量 {server.capacityMem}
              </span>
            </span>
          </div>
          <div className="kg-res-track">
            <i
              style={{
                width: `${server.mem ?? 0}%`,
                background: server.mem == null ? '#c9c4bb' : usageColor(server.mem)
              }}
            />
          </div>
        </div>
        <div className="kg-res-row">
          <div className="kg-res-head">
            <span className="kg-rname">Pod</span>
            <span>
              <b className="kg-rval num">
                {server.podCount ?? '—'} / {server.podCapacity ?? '—'}
              </b>
              <span className="kg-rsub num">{podPct == null ? '—' : podPct + '%'}</span>
            </span>
          </div>
          <div className="kg-res-track">
            <i
              style={{
                width: (podPct ?? 0) + '%',
                background: server.status === 'bad' ? '#c9c4bb' : 'var(--app-brand)'
              }}
            />
          </div>
        </div>
      </div>

      {server.pods.length > 0 && (
        <div className="kg-ins-sec">
          <div className="kg-ins-sec-title">
            运行中的 Pod{' '}
            <em>
              共 {server.podCount} 个 · 展示前 {server.pods.length} 个
            </em>
          </div>
          <div className="kg-pod-list">
            {server.pods.map((pod) => (
              <button key={pod.name} className="kg-pod-row w-full" title="前往基础设施核对 Pod 日志"
                onClick={() => openGraphPage('infra',{...evidence(cluster,server),pod:pod.name})}>
                <i className="kg-pod-dot" />
                <span className="kg-pod-name">{pod.name}</span>
                <span className="kg-pod-state" style={{color:pod.ready ? undefined : 'var(--kg-amber)'}}>{pod.state}{pod.ready ? '' : ' · 未就绪'}</span>
              </button>
            ))}
          </div>
        </div>
      )}

      {server.alert && (
        <div className={`kg-alert${server.alert.level === 'Critical' ? ' is-critical' : ''}`}>
          <span className="kg-alert-ico">
            <TriangleAlert size={12} />
          </span>
          <div>
            <div className="kg-alert-text">{server.alert.message}</div>
            <div className="kg-alert-meta">{server.alert.meta}</div>
          </div>
        </div>
      )}

      <GraphLinks cluster={cluster} node={server} remove={() => onRemove(cluster.id)} />
      <div className="kg-ins-actions">
        <button type="button" className="kg-ibtn is-primary" onClick={onGoInfra}>
          查看节点详情
          <ArrowRight size={13} />
        </button>
        <button type="button" className="kg-ibtn" onClick={() => copyText(ipKey, server.ip)}>
          {copied === ipKey ? <Check size={13} /> : <Copy size={13} />}
          {copied === ipKey ? '已复制' : '复制 IP'}
        </button>
      </div>
    </aside>
  )
}

/* ------------------------------ 主视图 ------------------------------ */

export function K8sGraphView() {
  const destination = useUiStore(s => s.destination)
  const focusRef = destination?.section === 'k8s' ? destination.evidence : undefined
  const focusHost = destination?.section === 'sshCluster' ? destination.connectionId : undefined
  const [snapshot,setSnapshot] = useState<K8sGraphSnapshot>()
  const [importing,setImporting] = useState(false)
  const [error,setError] = useState('')
  const clusters = useMemo(() => snapshot?.clusters ?? [],[snapshot])
  const liveClusters = useRef(clusters)
  liveClusters.current = clusters
  const request = useRef(0)

  const [envFilter, setEnvFilter] = useState<EnvFilter>('all')
  const [query, setQuery] = useState('')
  const [selection, setSelection] = useState<Selection>(null)
  const [zoom, setZoom] = useState(1)
  const [pan, setPan] = useState<Offset>({ x: 0, y: 0 })
  const [clusterOffsets, setClusterOffsets] = useState<Record<string, Offset>>({})
  const [nodeOffsets, setNodeOffsets] = useState<Record<string, Offset>>({})
  const [size, setSize] = useState<Size>({ w: 0, h: 0 })
  const [panning, setPanning] = useState(false)
  const [dragKey, setDragKey] = useState<string | null>(null)
  const [satLags, setSatLags] = useState<Record<string, Offset>>({})
  const [syncing, setSyncing] = useState(true)
  const syncNote = snapshot ? new Date(snapshot.syncedAt).toLocaleString() + ' 同步' : '尚未同步'

  const canvasRef = useRef<HTMLDivElement | null>(null)
  const worldRef = useRef<HTMLDivElement | null>(null)
  const dragRef = useRef<DragState | null>(null)
  const zoomRef = useRef(zoom)
  const panRef = useRef(pan)
  const motionRef = useRef<number | null>(null)
  const velRef = useRef<{ x: number; y: number; t: number }[]>([])
  const lastBlankClick = useRef<{ t: number; x: number; y: number } | null>(null)
  const clusterOffsetsRef = useRef(clusterOffsets)
  const springRef = useRef<{
    raf: number | null
    clusterId: string | null
    dragging: boolean
    origin: Offset
    follows: Record<string, Offset>
    velocities: Record<string, Offset>
    last: number
  }>({
    raf: null,
    clusterId: null,
    dragging: false,
    origin: { x: 0, y: 0 },
    follows: {},
    velocities: {},
    last: 0
  })

  useEffect(() => {
    return () => {
      if (motionRef.current != null) cancelAnimationFrame(motionRef.current)
      if (springRef.current.raf != null) cancelAnimationFrame(springRef.current.raf)
    }
  }, [])

  useEffect(() => {
    const el = canvasRef.current
    if (!el) return
    const update = () => setSize({ w: el.clientWidth, h: el.clientHeight })
    update()
    const ro = new ResizeObserver(update)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const applyTransform = useCallback((x: number, y: number, z: number) => {
    const world = worldRef.current
    if (world) world.style.transform = `translate(${x}px, ${y}px) scale(${z})`
    const canvas = canvasRef.current
    if (canvas) canvas.style.backgroundPosition = `${11 + x}px ${11 + y}px`
  }, [])

  useLayoutEffect(() => {
    applyTransform(pan.x, pan.y, zoom)
  }, [pan, zoom, applyTransform])

  const applyZoom = useCallback(
    (factor: number, px: number, py: number) => {
      const old = zoomRef.current
      const next = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, old * factor))
      if (Math.abs(next - old) < 0.0005) return
      const p = panRef.current
      const nx = px - (px - p.x) * (next / old)
      const ny = py - (py - p.y) * (next / old)
      zoomRef.current = next
      panRef.current = { x: nx, y: ny }
      applyTransform(nx, ny, next)
      setZoom(next)
      setPan({ x: nx, y: ny })
    },
    [applyTransform]
  )

  const stopInertia = useCallback(() => {
    if (motionRef.current == null) return
    cancelAnimationFrame(motionRef.current)
    motionRef.current = null
    setPan({ x: panRef.current.x, y: panRef.current.y })
    setPanning(false)
  }, [])

  /* ---------- 集群拖拽：卫星节点软跟随弹簧 ---------- */

  const clearClusterLags = useCallback((clusterId: string) => {
    const cluster = liveClusters.current.find((c) => c.id === clusterId)
    if (!cluster) return
    setSatLags((prev) => {
      let changed = false
      const next = { ...prev }
      for (const sv of cluster.servers) {
        if (sv.id in next) {
          delete next[sv.id]
          changed = true
        }
      }
      return changed ? next : prev
    })
  }, [])

  const ensureLagTick = useCallback(() => {
    const sp = springRef.current
    if (sp.raf != null || !sp.clusterId) return
    const run = (now: number) => {
      const s = springRef.current
      const cid = s.clusterId
      if (!cid) {
        s.raf = null
        return
      }
      const cluster = liveClusters.current.find((c) => c.id === cid)
      if (!cluster) {
        s.raf = null
        s.clusterId = null
        return
      }
      const target = clusterOffsetsRef.current[cid] ?? { x: 0, y: 0 }
      const dt = Math.max(0, Math.min(32, now - s.last))
      s.last = now
      const dx = target.x - s.origin.x
      const dy = target.y - s.origin.y
      let maxLag = 0
      let maxVel = 0
      const lags: Record<string, Offset> = {}

      cluster.servers.forEach((sv, i) => {
        let x = s.follows[sv.id]?.x ?? target.x
        let y = s.follows[sv.id]?.y ?? target.y
        let vx = s.velocities[sv.id]?.x ?? 0
        let vy = s.velocities[sv.id]?.y ?? 0
        // 拖拽时卫星节点按 84%–93% 的比例软跟随，松手后再回弹贴合
        const ratio = s.dragging ? 0.84 + ((i * 17) % 11) * 0.009 : 1
        const tx = s.origin.x + dx * ratio
        const ty = s.origin.y + dy * ratio
        const w = 23 * (0.88 + ((i * 29) % 9) * 0.025)
        const zeta = 0.88
        if (dt > 0) {
          const sub = 2
          const h = dt / 1000 / sub
          for (let k = 0; k < sub; k++) {
            const ax = w * w * (tx - x) - 2 * zeta * w * vx
            const ay = w * w * (ty - y) - 2 * zeta * w * vy
            vx += ax * h
            vy += ay * h
            x += vx * h
            y += vy * h
          }
        }
        s.follows[sv.id] = { x, y }
        s.velocities[sv.id] = { x: vx, y: vy }
        const lx = x - target.x
        const ly = y - target.y
        lags[sv.id] = { x: lx, y: ly }
        const lagMag = Math.hypot(lx, ly)
        if (lagMag > maxLag) maxLag = lagMag
        const velMag = Math.hypot(vx, vy)
        if (velMag > maxVel) maxVel = velMag
      })

      setClusterOffsets({ ...clusterOffsetsRef.current })

      const settled = maxLag < 0.35 && maxVel < 22
      if (!s.dragging && settled) {
        setSatLags((prev) => {
          let changed = false
          const next = { ...prev }
          for (const sv of cluster.servers) {
            if (sv.id in next) {
              delete next[sv.id]
              changed = true
            }
          }
          return changed ? next : prev
        })
        s.raf = null
        s.clusterId = null
        s.follows = {}
        s.velocities = {}
        return
      }

      if (maxLag > 0.05 || maxVel > 2) setSatLags((prev) => ({ ...prev, ...lags }))

      if (s.dragging && settled) {
        // 拖拽中暂时停稳，停止空转；下一次移动时再启动
        s.raf = null
        return
      }
      s.raf = requestAnimationFrame(run)
    }
    sp.last = performance.now()
    sp.raf = requestAnimationFrame(run)
  }, [])

  const beginLagSession = useCallback(
    (clusterId: string, origin: Offset) => {
      const sp = springRef.current
      if (sp.raf != null) {
        cancelAnimationFrame(sp.raf)
        sp.raf = null
      }
      const prev = sp.clusterId
      if (prev) clearClusterLags(prev)
      const cluster = liveClusters.current.find((c) => c.id === clusterId)
      const follows: Record<string, Offset> = {}
      const velocities: Record<string, Offset> = {}
      if (cluster) {
        for (const sv of cluster.servers) {
          follows[sv.id] = { x: origin.x, y: origin.y }
          velocities[sv.id] = { x: 0, y: 0 }
        }
      }
      sp.clusterId = clusterId
      sp.dragging = true
      sp.origin = { x: origin.x, y: origin.y }
      sp.follows = follows
      sp.velocities = velocities
      sp.raf = null
    },
    [clearClusterLags]
  )

  const cancelLagSession = useCallback(() => {
    const sp = springRef.current
    if (sp.raf != null) cancelAnimationFrame(sp.raf)
    sp.raf = null
    sp.clusterId = null
    sp.dragging = false
    sp.follows = {}
    sp.velocities = {}
  }, [])

  useEffect(() => {
    const el = canvasRef.current
    if (!el) return
    const onWheel = (e: WheelEvent) => {
      e.preventDefault()
      stopInertia()
      const rect = el.getBoundingClientRect()
      const px = e.clientX - rect.left
      const py = e.clientY - rect.top
      applyZoom(Math.exp(-e.deltaY * 0.0012), px, py)
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [applyZoom, stopInertia])

  const resetView = useCallback(() => {
    stopInertia()
    if (motionRef.current != null) {
      cancelAnimationFrame(motionRef.current)
      motionRef.current = null
    }
    zoomRef.current = 1
    panRef.current = { x: 0, y: 0 }
    clusterOffsetsRef.current = {}
    cancelLagSession()
    setZoom(1)
    setPan({ x: 0, y: 0 })
    setPanning(false)
    setClusterOffsets({})
    setNodeOffsets({})
    setSatLags({})
    setDragKey(null)
  }, [stopInertia, cancelLagSession])

  useEffect(() => {
    if (!selection) return
    const cluster = clusters.find((c) => c.id === selection.clusterId)
    if (!cluster || (envFilter !== 'all' && cluster.env !== envFilter)) setSelection(null)
  }, [envFilter, selection, clusters])

  const zoomByButton = (factor: number) => {
    const el = canvasRef.current
    if (!el) return
    stopInertia()
    applyZoom(factor, el.clientWidth / 2, el.clientHeight / 2)
  }

  const refresh = useCallback(async (force:boolean) => {
    const seq = ++request.current
    setSyncing(true)
    setError('')
    try {
      const next = await (force ? window.api.k8sGraph.refresh() : window.api.k8sGraph.snapshot())
      if (seq !== request.current) return
      setSnapshot(next)
      const linked = focusHost ? next.clusters.find(c => c.connectionId === focusHost) : undefined
      if (focusHost && !linked) setError('图谱未找到此连接的已纳管集群。')
      if (focusRef && !next.clusters.some(c => c.id === focusRef.clusterId &&
        (!focusRef.nodeId || c.servers.some(n => n.id === focusRef.nodeId)))) {
        setError('引用的集群或节点不在本次快照中，请核对纳管范围和采集状态。')
      }
      setSelection(old => {
        const id = old?.clusterId ?? focusRef?.clusterId ?? linked?.id
        const current = next.clusters.find(c => c.id === id)
        if (!current && (focusRef || focusHost)) return null
        const target = current ?? next.clusters.find(c => c.status !== 'offline') ?? next.clusters[0]
        if (!target) return null
        const nodeId = old?.kind === 'server' ? old.serverId : old ? undefined : focusRef?.nodeId
        return nodeId && target.servers.some(n => n.id === nodeId)
          ? {kind:'server',clusterId:target.id,serverId:nodeId} : {kind:'cluster',clusterId:target.id}
      })
    } catch {
      if (seq === request.current) { setError('集群采集失败，请重新刷新'); setSnapshot(undefined) }
    } finally { if (seq === request.current) setSyncing(false) }
  },[focusRef,focusHost])
  useEffect(() => { void refresh(false); return () => { request.current++ } },[refresh])
  async function remove(id:string) {
    try {
      if (await window.api.k8sGraph.remove(id)) { setSnapshot(undefined); await refresh(true) }
    } catch { setError('未能移除集群，请核对目标或稍后重试') }
  }

  /* ---------- 画布平移 ---------- */

  const startInertia = useCallback(
    (vx0: number, vy0: number) => {
      const MAX_SPEED = 2.4
      const FRICTION = 0.0062
      const sp = Math.hypot(vx0, vy0)
      const scale = sp > MAX_SPEED ? MAX_SPEED / sp : 1
      let vx = vx0 * scale
      let vy = vy0 * scale
      let last = performance.now()
      const tick = (now: number) => {
        const dt = Math.max(0, Math.min(40, now - last))
        last = now
        if (dt > 0) {
          const decay = Math.exp(-FRICTION * dt)
          const k = (1 - decay) / FRICTION
          const nx = panRef.current.x + vx * k
          const ny = panRef.current.y + vy * k
          vx *= decay
          vy *= decay
          panRef.current = { x: nx, y: ny }
          applyTransform(nx, ny, zoomRef.current)
        }
        if (Math.hypot(vx, vy) < 0.02) {
          motionRef.current = null
          setPan({ x: panRef.current.x, y: panRef.current.y })
          setPanning(false)
          return
        }
        motionRef.current = requestAnimationFrame(tick)
      }
      motionRef.current = requestAnimationFrame(tick)
    },
    [applyTransform]
  )

  const onCanvasPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return
    const target = e.target as HTMLElement
    if (
      target.closest('[data-graph-node]') ||
      target.closest('.kg-zoom') ||
      target.closest('.kg-ghost')
    ) {
      return
    }
    if (motionRef.current != null) {
      cancelAnimationFrame(motionRef.current)
      motionRef.current = null
      setPan({ x: panRef.current.x, y: panRef.current.y })
    }
    e.currentTarget.setPointerCapture(e.pointerId)
    const now = performance.now()
    velRef.current = [{ x: e.clientX, y: e.clientY, t: now }]
    dragRef.current = {
      mode: 'pan',
      key: 'pan',
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      originX: panRef.current.x,
      originY: panRef.current.y,
      moved: false
    }
    setPanning(true)
  }

  const onCanvasPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = dragRef.current
    if (!d || d.mode !== 'pan') return
    const dx = e.clientX - d.startX
    const dy = e.clientY - d.startY
    if (!d.moved && Math.hypot(dx, dy) > 3) d.moved = true
    const next = { x: d.originX + dx, y: d.originY + dy }
    panRef.current = next
    applyTransform(next.x, next.y, zoomRef.current)
    // 记录近期轨迹用于松手后的惯性滑动
    const now = performance.now()
    const samples = velRef.current
    samples.push({ x: e.clientX, y: e.clientY, t: now })
    while (samples.length > 6 || (samples.length > 2 && now - samples[0].t > 110)) samples.shift()
  }

  const onCanvasPointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = dragRef.current
    if (!d || d.mode !== 'pan') return
    dragRef.current = null
    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId)
    } catch {
      /* ignore */
    }
    if (d.moved && e.type !== 'pointercancel') {
      const samples = velRef.current
      let vx = 0
      let vy = 0
      if (samples.length >= 2) {
        const last = samples[samples.length - 1]
        const first = samples[0]
        const dt = last.t - first.t
        // 松手前已停顿超过 80ms 则视为无初速度，避免误触发惯性滑动
        if (dt > 0 && performance.now() - last.t < 80) {
          vx = (last.x - first.x) / dt
          vy = (last.y - first.y) / dt
        }
      }
      if (Math.hypot(vx, vy) >= 0.18) {
        startInertia(vx, vy)
        return
      }
    }
    setPan({ x: panRef.current.x, y: panRef.current.y })
    setPanning(false)
    if (d?.mode === 'pan' && !d.moved) {
      const now = performance.now()
      const last = lastBlankClick.current
      if (last && now - last.t < 400 && Math.hypot(e.clientX - last.x, e.clientY - last.y) < 8) {
        // 双击空白：复位视图与节点布局
        lastBlankClick.current = null
        resetView()
      } else {
        lastBlankClick.current = { t: now, x: e.clientX, y: e.clientY }
        setSelection(null)
      }
    }
  }

  const onCanvasDoubleClick = (e: ReactMouseEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement
    if (
      target.closest('[data-graph-node]') ||
      target.closest('.kg-zoom') ||
      target.closest('.kg-ghost')
    ) {
      return
    }
    resetView()
  }

  /* ---------- 节点拖拽 ---------- */

  const startNodeDrag = (
    e: ReactPointerEvent<HTMLDivElement>,
    mode: 'cluster' | 'node',
    key: string,
    select: () => void
  ) => {
    if (e.button !== 0) return
    e.stopPropagation()
    if (motionRef.current != null) {
      cancelAnimationFrame(motionRef.current)
      motionRef.current = null
      setPan({ x: panRef.current.x, y: panRef.current.y })
      setPanning(false)
    }
    e.currentTarget.setPointerCapture(e.pointerId)
    const current = mode === 'cluster' ? clusterOffsets[key] : nodeOffsets[key]
    dragRef.current = {
      mode,
      key,
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      originX: current?.x ?? 0,
      originY: current?.y ?? 0,
      moved: false,
      select
    }
    setDragKey(key)
  }

  const moveNodeDrag = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = dragRef.current
    if (!d || d.mode === 'pan') return
    const dx = e.clientX - d.startX
    const dy = e.clientY - d.startY
    if (!d.moved && Math.hypot(dx, dy) <= 3) return
    d.moved = true
    const wx = dx / zoomRef.current
    const wy = dy / zoomRef.current
    const next = { x: d.originX + wx, y: d.originY + wy }
    if (d.mode === 'cluster') {
      const sp = springRef.current
      if (!sp.dragging || sp.clusterId !== d.key) {
        beginLagSession(d.key, { x: d.originX, y: d.originY })
      }
      clusterOffsetsRef.current = { ...clusterOffsetsRef.current, [d.key]: next }
      ensureLagTick()
    } else {
      setNodeOffsets((prev) => ({ ...prev, [d.key]: next }))
    }
  }

  const endNodeDrag = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = dragRef.current
    if (!d || d.mode === 'pan') return
    dragRef.current = null
    setDragKey(null)
    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId)
    } catch {
      /* ignore */
    }
    if (d.mode === 'cluster' && d.moved) {
      springRef.current.dragging = false
      ensureLagTick()
    }
    if (!d.moved) d.select?.()
  }

  const onNodeKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>, select: () => void) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      select()
    }
  }

  /* ---------- 派生数据 ---------- */

  const totals = useMemo(() => {
    const shown = clusters.filter(c => envFilter === 'all' || c.env === envFilter)
    const sum = (key:'nodesTotal'|'workers'|'controlPlane') => shown.reduce((v,c) => v + c[key],0)
    return {clusters:shown.length,online:shown.filter(c => c.status === 'online').length,
      degraded:shown.filter(c => c.status === 'degraded').length, offline:shown.filter(c => c.status === 'offline').length,
      servers:sum('nodesTotal'),cp:sum('controlPlane'),workers:sum('workers')}
  }, [clusters,envFilter])

  const scene = useMemo(
    () => buildScene(clusters, envFilter, size, clusterOffsets, nodeOffsets, satLags),
    [clusters, envFilter, size, clusterOffsets, nodeOffsets, satLags]
  )

  const q = query.trim().toLowerCase()

  // 仅在拖拽节点时进入“前景浮起、其余轻退”的聚焦层次
  const focus = useMemo<{
    kind: 'cluster' | 'server'
    clusterId: string
    serverId?: string
  } | null>(() => {
    if (!dragKey || q) return null
    for (const c of clusters) {
      if (c.id === dragKey) return { kind: 'cluster', clusterId: c.id }
      if (c.servers.some((s) => s.id === dragKey)) {
        return { kind: 'server', clusterId: c.id, serverId: dragKey }
      }
    }
    return null
  }, [dragKey, q, clusters])

  const clusterTextHit = (c: ClusterNode) =>
    !!q &&
    [c.id,c.name,c.region,c.envLabel,c.namespace].some(text=>text.toLowerCase().includes(q))
  const serverTextHit = (s: ServerNode) =>
    !!q &&
    [s.id,s.name,s.ip,s.zone].some(text=>text.toLowerCase().includes(q))

  const filteredClusters = clusters.filter((c) => envFilter === 'all' || c.env === envFilter)

  const onSearchKeyDown = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (e.key !== 'Enter' || !q) return
    for (const c of filteredClusters) {
      if (c.id.toLowerCase() === q || c.name.toLowerCase() === q) {
        setSelection({kind:'cluster',clusterId:c.id})
        return
      }
      const target = c.servers.find(serverTextHit)
      if (target) {
        setSelection({ kind: 'server', clusterId: c.id, serverId: target.id })
        return
      }
    }
    const targetCluster = filteredClusters.find((c) => clusterTextHit(c))
    if (targetCluster) setSelection({ kind: 'cluster', clusterId: targetCluster.id })
  }

  /* ---------- 链路 ---------- */

  const edgeTone = (clusterId: string, serverId: string): '' | 'is-primary' | 'is-context' | 'is-receded' => {
    if (!focus) return ''
    if (focus.clusterId !== clusterId) return 'is-receded'
    if (focus.kind === 'server') return focus.serverId === serverId ? 'is-primary' : 'is-context'
    return ''
  }
  const toneRank = (t: string) => (t === 'is-receded' ? 0 : t === 'is-primary' ? 2 : 1)

  const links = scene.placed
    .flatMap((p) =>
      p.sats.map((s) => ({
        ...s,
        clusterId: p.cluster.id,
        hx: p.hubX,
        hy: p.hubY,
        selected: selection?.kind === 'server' && selection.serverId === s.server.id
      }))
    )
    .sort(
      (a, b) =>
        toneRank(edgeTone(a.clusterId, a.server.id)) - toneRank(edgeTone(b.clusterId, b.server.id)) ||
        Number(a.selected) - Number(b.selected)
    )

  const renderEdge = (l: (typeof links)[number]) => {
    const { hx, hy, x: nx, y: ny, server, seed } = l
    const tone = edgeTone(l.clusterId, server.id)
    const edgeCls = `kg-edge${tone ? ` ${tone}` : ''}`
    if (server.load == null) {
      return <line key={server.id} className={edgeCls} x1={hx} y1={hy} x2={nx} y2={ny}
        stroke="var(--app-muted)" strokeWidth={1.3} strokeDasharray="3 4" />
    }

    const load = Math.min(100, server.load)
    const color = loadColor(server.load)
    const w = 1.15 + (load / 100) * 0.65
    const glowOp = 0.1 + (load / 100) * 0.1 + (l.selected ? 0.06 : 0)
    const baseOp = l.selected ? 0.96 : 0.74
    const sc = l.selected ? 1.22 : 1
    const dur = (2.9 - (load / 100) * 1.1) * (l.selected ? 0.82 : 1)
    const path = `M ${fmt(nx)} ${fmt(ny)} L ${fmt(hx)} ${fmt(hy)}`
    const phase = -(0.12 + rnd(seed) * 0.7) * dur

    return (
      <g key={`edge-${server.id}`} className={edgeCls}>
        <line
          x1={fmt(hx)}
          y1={fmt(hy)}
          x2={fmt(nx)}
          y2={fmt(ny)}
          stroke={color}
          strokeWidth={w + 4}
          opacity={glowOp}
          strokeLinecap="round"
        />
        <line
          x1={fmt(hx)}
          y1={fmt(hy)}
          x2={fmt(nx)}
          y2={fmt(ny)}
          stroke={color}
          strokeWidth={w}
          opacity={baseOp}
          strokeLinecap="round"
        />
        <g>
          <Packet path={path} dur={dur} begin={phase} color={color} scale={sc} />
          <TrailDot path={path} dur={dur} begin={phase + 0.11} color={color} r={1.9 * sc} opacity={0.55} />
          <TrailDot path={path} dur={dur} begin={phase + 0.19} color={color} r={1.35 * sc} opacity={0.34} />
          <Packet
            path={path}
            dur={dur}
            begin={phase + dur * 0.48}
            color={color}
            scale={sc * 0.64}
            opacity={0.88}
          />
        </g>
      </g>
    )
  }

  const W = size.w
  const H = size.h

  return (
    <div className="kg-page">
      <header className="kg-head">
        <div className="kg-head-left">
          <div className="kg-head-icon">
            <Network size={22} strokeWidth={1.8} />
          </div>
          <div>
            <h1 className="kg-title">K8s 资源图谱</h1>
            <p className="kg-sub">用关系图谱查看多个集群与服务器的归属关系，点击任意节点查看对应信息。</p>
            <div className="kg-meta">
              <span className="chip chip-success">
                <i className="status-dot" />
                {totals.online} 个集群在线
              </span>
              {totals.offline > 0 && <span className="chip chip-warn">{totals.offline} 个集群不可访问</span>}
              {totals.degraded > 0 && (
                <span className="chip chip-warn">{totals.degraded} 个集群降级</span>
              )}
              <span className="chip">{totals.servers} 台服务器</span>
              <span className="chip">
                {totals.cp} 控制面 · {totals.workers} 工作节点
              </span>
              <span className="kg-sync">{syncNote}</span>
            </div>
          </div>
        </div>

        <div className="kg-head-actions">
          <select
            className="kg-select"
            aria-label="按环境筛选"
            value={envFilter}
            onChange={(e) => setEnvFilter(e.target.value as EnvFilter)}
          >
            {ENV_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
          <button type="button" className="kg-btn is-strong" onClick={() => void refresh(true)} disabled={syncing}>
            <RefreshCw size={13} className={syncing ? 'kg-spin' : undefined} />
            {syncing ? '刷新中…' : '刷新'}
          </button>
        </div>
      </header>

      {importing && <GraphImportPanel close={() => setImporting(false)} onDone={() => { setImporting(false); void refresh(true) }} />}
      {error && <p role="alert" className="mx-4 text-danger">{error}</p>}
      {snapshot?.partial && <div role="status" className="mx-4 max-h-20 overflow-auto text-[12px] text-warn">
        部分数据不可用 · {[...snapshot.errors,...clusters.filter(c=>c.issues.length).map(c => c.name + ' ' + c.issues.join('、'))].join(' · ')}
      </div>}
      <div className="kg-content">
        <section className="kg-card">
          <div className="kg-card-head">
            <div>
              <div className="kg-card-title">集群关系图谱</div>
              <div className="kg-card-sub">
                {syncing ? '正在采集集群数据…' : !snapshot ? '尚无可用快照' : !clusters.length ? '尚未纳管集群' :
                  !totals.clusters ? '当前环境没有集群' : totals.clusters + ' 个集群 · ' + totals.servers + ' 台服务器 · 负载取 CPU 和内存较高值'}
              </div>
            </div>
            <div className="kg-card-tools">
              <div className="kg-legend">
                <span>
                  <i className="kg-lg-ico lg-hub">
                    <Network size={13} strokeWidth={1.8} />
                  </i>
                  集群
                </span>
                <span>
                  <i className="kg-lg-ico cp">
                    <Cpu size={13} />
                  </i>
                  控制面服务器
                </span>
                <span>
                  <i className="kg-lg-ico wk">
                    <Server size={13} />
                  </i>
                  工作节点
                </span>
              </div>
              <label className="kg-search">
                <Search size={13} />
                <input
                  type="text"
                  aria-label="搜索集群或服务器"
                  placeholder="搜索集群或服务器…"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  onKeyDown={onSearchKeyDown}
                />
                {query && (
                  <button
                    type="button"
                    className="kg-search-clear"
                    aria-label="清空搜索"
                    onClick={() => setQuery('')}
                  >
                    <X size={12} />
                  </button>
                )}
              </label>
            </div>
          </div>

          <div className="kg-body">
            <div
              ref={canvasRef}
              className={`kg-canvas${panning ? ' is-grabbing' : ''}`}
              onPointerDown={onCanvasPointerDown}
              onPointerMove={onCanvasPointerMove}
              onPointerUp={onCanvasPointerUp}
              onPointerCancel={onCanvasPointerUp}
              onDoubleClick={onCanvasDoubleClick}
              aria-label="集群关系图谱画布"
            >
              <div ref={worldRef} className="kg-world">
                <svg
                  className="kg-edges"
                  viewBox={`0 0 ${Math.max(1, W)} ${Math.max(1, H)}`}
                  width={Math.max(1, W)}
                  height={Math.max(1, H)}
                  aria-hidden
                >
                  {links.map(renderEdge)}
                </svg>

                {scene.placed.map((p) => {
                  const c = p.cluster
                  const city = c.region.split(' · ').pop() ?? c.region
                  const isSelCluster = selection?.kind === 'cluster' && selection.clusterId === c.id
                  const textMatched = clusterTextHit(c)
                  const matched = !q || textMatched || c.servers.some(serverTextHit)
                  const hubFocus = focus
                    ? focus.clusterId !== c.id
                      ? 'is-receded'
                      : focus.kind === 'cluster'
                        ? 'is-focused'
                        : 'is-related'
                    : ''
                  const hubClass = [
                    'kg-hub-wrap',
                    c.healthy ? '' : 'is-degraded',
                    dragKey === c.id ? 'is-dragging' : '',
                    isSelCluster ? 'is-selected' : '',
                    hubFocus,
                    q ? (matched ? 'is-match' : 'is-dimmed') : ''
                  ]
                    .filter(Boolean)
                    .join(' ')

                  return (
                    <div key={c.id} className="kg-cluster-group">
                      <div
                        data-graph-node="cluster"
                        role="button"
                        tabIndex={0}
                        aria-label={`集群 ${c.name}，${c.envLabel}，${c.region}，${c.status === 'offline' ? '不可访问' : c.nodesTotal + ' 台服务器'}`}
                        title={`${c.name} · ${c.envLabel} · ${c.region} · ${c.namespace}`}
                        className={hubClass}
                        style={{ left: `${fmt(p.hubX)}px`, top: `${fmt(p.hubY)}px` }}
                        onPointerDown={(e) =>
                          startNodeDrag(e, 'cluster', c.id, () =>
                            setSelection({ kind: 'cluster', clusterId: c.id })
                          )
                        }
                        onPointerMove={moveNodeDrag}
                        onPointerUp={endNodeDrag}
                        onPointerCancel={endNodeDrag}
                        onKeyDown={(e) =>
                          onNodeKeyDown(e, () => setSelection({ kind: 'cluster', clusterId: c.id }))
                        }
                      >
                        <span className="kg-hub">
                          <Network size={24} strokeWidth={1.8} />
                          <i className="kg-hub-status" />
                        </span>
                        <span className="kg-hub-name">{c.name}</span>
                        <span className="kg-hub-sub">
                          {c.envLabel} · {city} · {c.status === 'offline' ? '不可访问' : c.nodesTotal + ' 台'}
                        </span>
                      </div>

                      {p.sats.map((s) => {
                        const sv = s.server
                        const isSel = selection?.kind === 'server' && selection.serverId === sv.id
                        const satMatched = !q || textMatched || serverTextHit(sv)
                        const satFocus = focus
                          ? focus.clusterId !== c.id
                            ? 'is-receded'
                            : focus.kind === 'server'
                              ? focus.serverId === sv.id
                                ? 'is-focused'
                                : 'is-context'
                              : 'is-linked'
                          : ''
                        const cls = [
                          'kg-sat',
                          isCp(sv) ? 'is-cp' : '',
                          sv.status === 'warn' ? 'is-warn' : '',
                          sv.status === 'bad' ? 'is-bad' : '',
                          isSel ? 'is-selected' : '',
                          dragKey === sv.id ? 'is-dragging' : '',
                          satFocus,
                          q ? (satMatched ? 'is-match' : 'is-dimmed') : ''
                        ]
                          .filter(Boolean)
                          .join(' ')
                        const roleLabel = isCp(sv) ? '控制面服务器' : '工作节点'
                        const tip = [sv.name,roleLabel,sv.ready,sv.load == null ? '指标不可用' : '负载 ' + sv.load + '%'].join(' · ')
                        return (
                          <div
                            key={sv.id}
                            data-graph-node="server"
                            role="button"
                            tabIndex={0}
                            aria-label={tip}
                            title={tip}
                            className={cls}
                            style={{ left: `${fmt(s.x)}px`, top: `${fmt(s.y)}px` }}
                            onPointerDown={(e) =>
                              startNodeDrag(e, 'node', sv.id, () =>
                                setSelection({ kind: 'server', clusterId: c.id, serverId: sv.id })
                              )
                            }
                            onPointerMove={moveNodeDrag}
                            onPointerUp={endNodeDrag}
                            onPointerCancel={endNodeDrag}
                            onKeyDown={(e) =>
                              onNodeKeyDown(e, () =>
                                setSelection({ kind: 'server', clusterId: c.id, serverId: sv.id })
                              )
                            }
                          >
                            <span className="kg-tile">
                              {isCp(sv) ? <Cpu size={16} /> : <Server size={16} />}
                            </span>
                            <span className="kg-lbl">{sv.label}</span>
                          </div>
                        )
                      })}
                    </div>
                  )
                })}

                {scene.ghost && (
                  <div
                    className="kg-ghost"
                    style={{ left: `${fmt(scene.ghost.x)}px`, top: `${fmt(scene.ghost.y)}px` }}
                    title="导入 kubeconfig 或连接 SSH" role="button" tabIndex={0}
                    onClick={() => setImporting(true)} onKeyDown={e => onNodeKeyDown(e,() => setImporting(true))}
                    onPointerDown={(e) => e.stopPropagation()}
                    onDoubleClick={(e) => e.stopPropagation()}
                  >
                    <span className="kg-ghost-circle">
                      <Plus size={20} />
                    </span>
                    <span className="kg-ghost-name">接入更多集群</span>
                    <span className="kg-ghost-sub">导入 kubeconfig 即可纳管</span>
                  </div>
                )}
              </div>

              <div className="kg-flow-legend" aria-hidden>
                <span className="kg-fl-title">链路负载</span>
                <span className="kg-fl-bar-wrap">
                  <span className="kg-fl-bar" />
                  <span className="kg-fl-ticks">
                    <em>低</em>
                    <em>中</em>
                    <em>高</em>
                  </span>
                </span>
                <i className="kg-fl-sep" />
                <span className="kg-fl-item">
                  <i className="kg-fl-dead-line" />
                  指标不可用
                </span>
                <i className="kg-fl-sep" />
                <span className="kg-fl-item">
                  <i className="kg-fl-pulse" />
                  采样负载
                </span>
              </div>

              <div className="kg-zoom">
                <button type="button" aria-label="缩小" title="缩小" onClick={() => zoomByButton(1 / 1.2)}>
                  <Minus size={13} />
                </button>
                <span className="kg-pct">{Math.round(zoom * 100)}%</span>
                <button type="button" aria-label="放大" title="放大" onClick={() => zoomByButton(1.2)}>
                  <Plus size={13} />
                </button>
                <i />
                <button type="button" className="kg-reset" title="恢复默认布局与缩放" onClick={resetView}>
                  <RotateCcw size={12} />
                  复位
                </button>
                <i />
                <button type="button" aria-label="适应画布" title="适应画布" onClick={resetView}>
                  <Maximize2 size={13} />
                </button>
              </div>
            </div>

            <DetailPanel
              clusters={clusters} onRemove={id => void remove(id)}
              selection={selection}
              onClose={() => setSelection(null)}
              onSelectCluster={(clusterId) => setSelection({ kind: 'cluster', clusterId })}
              onSelectServer={(clusterId, serverId) => setSelection({ kind: 'server', clusterId, serverId })}
              onGoInfra={() => {
                const c = clusters.find(c => c.id === selection?.clusterId)
                if (c) openGraphPage('infra',evidence(c,selection?.kind === 'server' ? c.servers.find(s => s.id === selection.serverId) : undefined))
              }}
            />
          </div>
        </section>
      </div>
    </div>
  )
}
