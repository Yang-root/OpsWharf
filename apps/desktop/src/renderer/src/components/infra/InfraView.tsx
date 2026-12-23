import { useEffect, useState } from 'react'
import { KubeWizard } from './KubeWizard'
import { useUiStore } from '../../stores/ui.store'
import { Boxes, CheckCircle2, CircleAlert, Database, History, Loader2, RefreshCw, Search, ShieldCheck, Upload } from 'lucide-react'
import {
  infraKinds, type InfraAction, type InfraJob, type InfraKind, type InfraProfile, type InfraRead,
  type InfraRow, type InfraSnapshot
} from '@shared/infra'

const clusterKinds: InfraKind[] = [
  'pods', 'deployments', 'statefulsets', 'daemonsets', 'jobs', 'services', 'ingresses', 'persistentvolumeclaims', 'events'
]
const storeKinds: InfraKind[] = ['objects', 'versions', 'governance']
const stateLabels = {
  pending: '待确认', running: '执行中', cancelled: '已取消', unknown: '待核对', verified: '已验证', failed: '失败'
}
const actionLabels = {
  scale: '扩缩容', image: '更换镜像', revert: '还原字段', upload: '上传',
  download: '下载', deleteVersion: '删除版本'
}
const envLabels = { prod: '生产', test: '测试', local: '本地' }
const panel = 'rounded-2xl border border-line bg-panel shadow-[var(--app-shadow-card)] p-3'
const button = 'btn btn-secondary h-7 px-2 text-[12px]'
const primary = 'btn btn-primary h-8 px-3 text-[12px]'
const date = (value?: string) => value ? new Date(value).toLocaleString() : '时间未知'
const errorText = (error: unknown) => error instanceof Error ? error.message : '请求失败，未取得有效结果'

function Setup({ empty }: { empty: boolean }) {
  return (
    <details className={panel} open={empty || undefined}>
      <summary className="cursor-pointer font-medium">{empty ? '尚未配置目标 · 查看接入方式' : '本机 Kubernetes 与对象存储接入说明'}</summary>
      <p className="my-2 leading-5 text-muted">
        在本机为应用进程配置下列环境变量并重启。每个目标对应一个命名空间或桶，将 DEMO 替换为目标代号。
        默认只读，写操作另需同前缀的 WRITABLE=true 和逐次确认。环境可用 local、test 或 prod。
      </p>
      <div className="grid gap-3 xl:grid-cols-2">
        <section className="min-w-0 rounded-md bg-canvas p-3">
          <div className="mb-2 flex items-center gap-2 font-medium"><Boxes size={14} /> Kubernetes</div>
          <pre className="overflow-auto leading-5">{[
            'OPSWHARF_K8S_DEMO_ENDPOINT=https://cluster.example:6443',
            'OPSWHARF_K8S_DEMO_ENV=test',
            'OPSWHARF_K8S_DEMO_CONTEXT=demo',
            'OPSWHARF_K8S_DEMO_NAMESPACE=testing'
          ].join('\n')}</pre>
          <p className="mt-2 text-muted">需要 PATH 中的 kubectl 和可信 kubeconfig。地址须与 context 一致。</p>
        </section>
        <section className="min-w-0 rounded-md bg-canvas p-3">
          <div className="mb-2 flex items-center gap-2 font-medium"><Database size={14} /> MinIO / S3</div>
          <pre className="overflow-auto leading-5">{[
            'OPSWHARF_S3_DEMO_ENDPOINT=https://storage.example',
            'OPSWHARF_S3_DEMO_ENV=test',
            'OPSWHARF_S3_DEMO_BUCKET=artifacts',
            'OPSWHARF_S3_DEMO_REGION=us-east-1'
          ].join('\n')}</pre>
          <p className="mt-2 leading-5 text-muted">由本机密钥管理器注入同前缀的 ACCESS_KEY 和 SECRET_KEY。仅回环地址允许 HTTP。</p>
        </section>
      </div>
    </details>
  )
}

function DeploymentEditor({ profileId, item, act }: {
  profileId: string; item: InfraRow; act: (input: InfraAction) => void
}) {
  const [replicas, setReplicas] = useState(String(item.replicas ?? 1))
  const [container, setContainer] = useState(item.containers?.[0]?.name ?? '')
  const [image, setImage] = useState('')
  if (!item.uid) return null
  const base = { profileId, name: item.name, uid: item.uid }
  return (
    <div className="mt-2 flex flex-wrap items-center gap-2 rounded-md bg-canvas p-2">
      <label>目标副本数</label>
      <div className="w-20">
        <input className="field" aria-label="目标副本数" type="number" min={1} max={100} value={replicas}
          onChange={(e) => setReplicas(e.target.value)} />
      </div>
      <button className={button} disabled={!replicas || +replicas === item.replicas}
        onClick={() => act({ ...base, action: 'scale', replicas: +replicas })}>预览扩缩容</button>
      <div className="w-32">
        <select className="field" aria-label="目标容器" value={container} onChange={(e) => {
          setContainer(e.target.value)
          setImage('')
        }}>
          {item.containers?.map((c) => <option key={c.name}>{c.name}</option>)}
        </select>
      </div>
      <div className="min-w-48 flex-1">
        <input className="field" aria-label="新镜像版本" value={image} maxLength={310} onChange={(e) => setImage(e.target.value)}
          placeholder="镜像:标签 或 镜像@sha256:摘要" />
      </div>
      <button className={button} disabled={!image.trim() || !container}
        onClick={() => act({ ...base, action: 'image', container, image: image.trim() })}>预览镜像更新</button>
    </div>
  )
}

function TaskHistory({ jobs, profile, act }: {
  jobs: InfraJob[]; profile?: InfraProfile; act: (input: InfraAction) => void
}) {
  return (
    <section className={panel}>
      <h2 className="mb-2 flex items-center gap-2 font-medium"><History size={14} />任务记录 · 最近 60 条</h2>
      {!jobs.length && <p className="text-muted">暂无变更或传输记录</p>}
      {jobs.map((j) => (
        <details key={j.id} className="border-t border-line py-2" open={j.state === 'running' || j.state === 'pending' || undefined}>
          <summary className="cursor-pointer break-all">
            <span className="mr-3 text-muted">{date(j.startedAt)}</span>
            <span className={j.state === 'verified' ? 'text-success' : j.state === 'unknown' || j.state === 'failed' ? 'text-warn' : 'text-muted'}>
              {stateLabels[j.state]} {j.progress !== undefined ? j.progress + '%' : ''}
            </span>
            <span className="ml-3">{actionLabels[j.action]} · {j.profileId.split('/')[1]} · {j.name || '桶根目录'}</span>
          </summary>
          <div className="mt-2 space-y-2 break-all rounded-md bg-canvas p-2">
            <p className="text-muted">{j.target} · {j.id}</p>
            {j.change && <p>{j.change.container || '副本数'} · {j.change.before} → {j.change.after}</p>}
            <p className="whitespace-pre-wrap">{j.detail}</p>
            {profile?.id === j.profileId && profile.writable && j.change && ['verified', 'unknown'].includes(j.state) &&
              <button className={button} onClick={() => act({
                profileId: j.profileId, name: j.name, action: 'revert', jobId: j.id
              })}>核对当前值并预览还原</button>}
          </div>
        </details>
      ))}
    </section>
  )
}

export function InfraView() {
  const destination = useUiStore(s => s.destination)
  const graph = destination?.section === 'k8s' ? destination.evidence : undefined
  const [profiles, setProfiles] = useState<InfraProfile[]>([])
  const [jobs, setJobs] = useState<InfraJob[]>([])
  const [id, setId] = useState('')
  const [kind, setKind] = useState<InfraKind>('pods')
  const [filter, setFilter] = useState('')
  const [busy, setBusy] = useState(false)
  const [acting, setActing] = useState(false)
  const [error, setError] = useState('')
  const [outcome, setOutcome] = useState<InfraJob>()
  const [edit, setEdit] = useState('')
  const [snapshot, setSnapshot] = useState<InfraSnapshot>()
  const [extra, setExtra] = useState<InfraSnapshot>()
  const profile = profiles.find((p) => p.id === id)
  const cluster = profile?.type === 'k8s'
  const running = jobs.find((j) => ['pending', 'running'].includes(j.state))

  function reset(next: InfraKind) {
    setKind(next)
    setFilter('')
    setEdit('')
    setSnapshot(undefined)
    setExtra(undefined)
    setOutcome(undefined)
    setError('')
  }

  async function load() {
    setBusy(true)
    try {
      const list = await window.api.infra.profiles()
      const first = list.find((p) => p.id === (id || graph?.clusterId)) ?? (graph ? undefined : list[0])
      setProfiles(list)
      setId(first?.id ?? '')
      reset(first?.type === 'k8s' ? 'pods' : 'objects')
      if (first && graph?.clusterId === first.id && graph.pod) setFilter(graph.pod)
      if (graph && !graph.connectionId && !first) setError('图谱目标已移除或不可访问')
      setJobs(await window.api.infra.jobs())
    } catch (e) { setError(errorText(e)) }
    finally { setBusy(false) }
  }

  useEffect(() => { void load() }, [])
  useEffect(() => {
    if (!acting && !running) return
    const timer = setInterval(() => {
      void window.api.infra.jobs().then(setJobs).catch((e) => setError(errorText(e)))
    }, 1000)
    return () => clearInterval(timer)
  }, [acting, running?.id])

  async function read(input: InfraRead, detail = false) {
    setBusy(true)
    setError('')
    setOutcome(undefined)
    setExtra(undefined)
    if (!detail) {
      setEdit('')
      setSnapshot(undefined)
    }
    try {
      const result = await window.api.infra.read(input)
      if (detail) setExtra(result)
      else setSnapshot(result)
    } catch (e) { setError(errorText(e)) }
    finally { setBusy(false) }
  }

  async function act(input: InfraAction) {
    setActing(true)
    setError('')
    setOutcome(undefined)
    try {
      const result = await window.api.infra.act(input)
      setOutcome(result)
      if (result.state === 'verified' || result.state === 'unknown') {
        if (input.action !== 'download') {
          setSnapshot(undefined)
          setExtra(undefined)
          setEdit('')
        }
      }
      setJobs(await window.api.infra.jobs())
    } catch (e) { setError(errorText(e)) }
    finally { setActing(false) }
  }

  const search = (cursor?: string) => void read({ profileId: id, kind, filter, cursor })
  const disabled = busy || acting || !!running

  return (
    <div className="h-full overflow-auto text-[12px] text-ink">
      <div className="mx-auto flex max-w-[1320px] flex-col gap-3 p-4">
        <header className="flex flex-wrap items-center gap-2">
          <Boxes size={16} className="text-brand" />
          <h1 className="text-[14px] font-semibold">基础设施</h1>
          <span className="text-muted">Kubernetes · MinIO / S3</span>
          <button className={button + ' ml-auto'} disabled={disabled} onClick={() => void load()}>
            <RefreshCw size={13} className={busy ? 'animate-spin' : ''} />刷新本地配置
          </button>
        </header>

        <KubeWizard initialId={graph?.connectionId} initialPod={graph?.pod} />
        <Setup empty={false} />
        {error && <div role="alert" className="flex items-center gap-2 rounded-md bg-danger/10 p-3 text-danger"><CircleAlert size={14} />{error}</div>}
        {(acting || running) && (
          <div className={panel + ' flex flex-wrap items-center gap-2'} role="status">
            <Loader2 className="animate-spin text-brand" size={14} />
            {running?.detail || '正在准备操作，请核对系统对话框'}
            {running?.progress !== undefined && <progress value={running.progress} max={100} />}
          </div>
        )}
        {outcome && (
          <div className={panel + ' flex items-start gap-2'} role="status">
            {outcome.state === 'verified' ? <CheckCircle2 size={15} className="shrink-0 text-success" /> : <CircleAlert size={15} className="shrink-0 text-warn" />}
            <div className="whitespace-pre-wrap break-all">{stateLabels[outcome.state]} · {outcome.detail}</div>
          </div>
        )}

        <fieldset className="min-w-0 space-y-3" disabled={disabled}>
          {profile && <section className={panel}>
            <div className="flex flex-wrap items-center gap-3">
              <div className="min-w-52 flex-1">
                <select className="field" aria-label="基础设施目标" value={id} onChange={(e) => {
                  setId(e.target.value)
                  reset(profiles.find((p) => p.id === e.target.value)?.type === 'k8s' ? 'pods' : 'objects')
                }}>
                  {profiles.map((p) => <option key={p.id} value={p.id}>
                    {p.type === 'k8s' ? 'Kubernetes' : 'MinIO / S3'} · {p.id.startsWith('file/') ? p.context : p.id.split('/')[1]} · {envLabels[p.env]} · {p.scope}
                  </option>)}
                </select>
              </div>
              <span className="break-all text-muted">{profile.context ? profile.context + ' · ' : ''}{profile.endpoint}</span>
              <span className={profile.env === 'prod' ? 'font-semibold text-danger' : 'text-brand'}>{envLabels[profile.env]}</span>
              <span className="flex items-center gap-1"><ShieldCheck size={14} />{profile.writable ? '变更需确认' : '只读'}</span>
            </div>
            <div className="my-3 flex flex-wrap gap-1">
              {(cluster ? clusterKinds : storeKinds).map((k) => (
                <button key={k} className={k === kind ? 'btn btn-primary h-7 px-2' : 'btn btn-ghost h-7 px-2'}
                  aria-pressed={k === kind} onClick={() => reset(k)}>{infraKinds[k]}</button>
              ))}
            </div>
            <form className="flex flex-wrap items-center gap-2" onSubmit={(e) => { e.preventDefault(); search() }}>
              {kind !== 'governance' && <div className="min-w-48 flex-1">
                <input className="field" aria-label={cluster ? '资源名筛选' : '对象前缀'} maxLength={1024}
                  placeholder={cluster ? '按名称筛选，可留空' : '对象前缀，如 releases/，留空为桶根目录'}
                  value={filter} onChange={(e) => {
                    setFilter(e.target.value)
                    setSnapshot(undefined)
                    setExtra(undefined)
                  }} />
              </div>}
              <button type="submit" className={primary}><Search size={13} />查询{infraKinds[kind]}</button>
              {kind === 'objects' && profile.writable &&
                <button type="button" className={button} onClick={() => void act({ profileId: id, action: 'upload', name: filter })}>
                  <Upload size={13} />上传到此前缀
                </button>}
            </form>
            <p className="mt-2 text-muted">{snapshot ? date(snapshot.at) + ' · ' + snapshot.note :
              cluster ? '按当前 context 和命名空间查询。Pod 详情支持当前及上次运行日志。' :
                '只读取选定桶。下载不覆盖已有文件，上传将回读验证 SHA-256。'}</p>
          </section>}

          {extra && <section className={panel}>
            <div className="flex items-center gap-2">
              <strong className="break-all">{extra.rows[0]?.name}</strong><span className="text-muted">{date(extra.at)}</span>
              <button className={button + ' ml-auto'} onClick={() => setExtra(undefined)}>关闭详情</button>
            </div>
            {extra.rows.map((item) => <div key={item.name}>
              <p className={item.warning ? 'my-2 text-warn' : 'my-2 text-muted'}>{item.state} · {extra.note}</p>
              <pre className="max-h-72 overflow-auto whitespace-pre-wrap break-all rounded-md bg-canvas p-2">{item.detail}</pre>
            </div>)}
          </section>}

          {snapshot && profile && <section className={panel + ' max-h-[52vh] overflow-auto'}>
            {!snapshot.rows.length && <p className="py-6 text-center text-muted">当前范围没有匹配的结果</p>}
            {snapshot.rows.map((item, index) => (
              <article key={item.uid ?? index} className="border-b border-line py-2 last:border-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="break-all font-medium">{item.name}</span>
                  <span className={item.warning ? 'text-warn' : 'text-muted'}>{item.state}</span>
                  {item.time && <span className="text-muted">{date(item.time)}</span>}
                  <div className="ml-auto flex flex-wrap gap-1">
                    {kind === 'pods' && [false, true].map((previous) => (
                      <button className={button} key={String(previous)} onClick={() => void read({
                        profileId: id, kind: 'logs', filter: item.name, previous
                      }, true)}>{previous ? '上次日志' : '当前日志'}</button>
                    ))}
                    {kind === 'deployments' && profile.writable && <button className={button}
                      onClick={() => setEdit(item.name === edit ? '' : item.name)}>{item.name === edit ? '收起' : '变更'}</button>}
                    {!cluster && item.etag && <>
                      <button className={button} onClick={() => void read({
                        profileId: id, kind: 'metadata', filter: item.name, version: item.version
                      }, true)}>元数据</button>
                      <button className={button} onClick={() => void act({ profileId: id, action: 'download',
                        name: item.name, etag: item.etag!, version: item.version })}>下载</button>
                      {profile.writable && kind === 'versions' && item.version && item.version !== 'null' &&
                        <button className="btn btn-danger h-7" onClick={() => void act({ profileId: id, action: 'deleteVersion',
                          name: item.name, etag: item.etag!, version: item.version! })}>删除此版本</button>}
                    </>}
                  </div>
                </div>
                <p className="mt-1 whitespace-pre-wrap break-all leading-5 text-muted">{item.detail}</p>
                {edit === item.name && kind === 'deployments' && profile.writable &&
                  <DeploymentEditor profileId={id} item={item} act={act} />}
              </article>
            ))}
            {snapshot.cursor && <button className={button + ' mt-2'} onClick={() => search(snapshot.cursor)}>下一页</button>}
          </section>}
          <TaskHistory jobs={jobs} profile={profile} act={act} />
        </fieldset>
      </div>
    </div>
  )
}
