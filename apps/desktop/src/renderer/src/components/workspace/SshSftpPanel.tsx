import {
  AlertTriangle,
  ArrowUp,
  CheckCircle2,
  Download,
  File,
  Folder,
  FolderPlus,
  HardDrive,
  Link2,
  RefreshCw,
  Server,
  Upload,
  X
} from 'lucide-react'
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type DragEvent,
  type SetStateAction
} from 'react'
import type {
  SshDirEntry,
  SshSftpTransferResult,
  SshTransferDirection,
  SshTransferIssue,
  SshTransferStatus
} from '@shared/api'
import { ResizeHandle } from '../layout/ResizeHandle'

interface SshSftpPanelProps {
  sessionId: string | null
  homePath: string | null
  connected: boolean
  sftpAvailable: boolean
}

interface LocalState {
  path: string
  input: string
  parent: string
  home: string
  entries: SshDirEntry[]
  loading: boolean
  error: string | null
  truncated: boolean
}

interface RemoteState {
  path: string
  input: string
  parent: string
  entries: SshDirEntry[]
  loading: boolean
  error: string | null
}

interface TransferTask {
  id: string
  direction: SshTransferDirection
  status: 'queued' | 'running' | SshTransferStatus
  targetDir: string
  displayName: string
  totalFiles: number
  doneFiles: number
  currentName: string | null
  transferred: number
  total: number
  error?: string
  errors: SshTransferIssue[]
  skipped: SshTransferIssue[]
  failedFiles: number
  skippedFiles: number
}

interface PendingTransfer {
  id: string
  direction: SshTransferDirection
  targetDir: string
  run: () => Promise<SshSftpTransferResult>
}

interface SftpDragPayload {
  source: 'local' | 'remote'
  paths: string[]
}

const SFTP_MIME = 'application/x-opswharf-sftp'
const WIDTH_KEY = 'opswharf.sftpWidth'
const DEFAULT_WIDTH = 620
const MIN_WIDTH = 420
const MAX_WIDTH = 960
const MAX_TASKS = 5

const EMPTY_LOCAL: LocalState = {
  path: '',
  input: '',
  parent: '',
  home: '',
  entries: [],
  loading: true,
  error: null,
  truncated: false
}

const EMPTY_REMOTE: RemoteState = {
  path: '',
  input: '',
  parent: '/',
  entries: [],
  loading: false,
  error: null
}

function toMessage(error: unknown): string {
  return error instanceof Error ? error.message : '操作失败'
}

function clampWidth(value: number): number {
  return Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, Math.round(value)))
}

function readWidth(): number {
  try {
    const parsed = Number(localStorage.getItem(WIDTH_KEY))
    if (Number.isFinite(parsed) && parsed > 0) return clampWidth(parsed)
  } catch {
    // 本地存储不可用时使用默认宽度
  }
  return DEFAULT_WIDTH
}

function createTransferId(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  return Array.from(bytes, (value) => value.toString(16).padStart(2, '0')).join('')
}

function formatSize(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return ''
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let size = value
  let index = 0
  while (size >= 1024 && index < units.length - 1) {
    size /= 1024
    index += 1
  }
  return `${size >= 10 ? size.toFixed(0) : size.toFixed(1)}${units[index]}`
}

function formatTime(value: number | null): string {
  if (!value) return ''
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  const pad = (part: number): string => String(part).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

function baseName(path: string): string {
  const parts = path.split(/[\\/]/)
  return parts[parts.length - 1] || path
}

function summarizeNames(names: string[]): string {
  if (names.length === 0) return '传输'
  return names.length === 1 ? names[0] : `${names[0]} 等 ${names.length} 项`
}

function joinRemotePath(dir: string, name: string): string {
  return dir === '/' ? `/${name}` : `${dir}/${name}`
}

function joinLocalPath(dir: string, name: string): string {
  if (dir.endsWith('/') || dir.endsWith('\\')) return `${dir}${name}`
  const separator = dir.includes('\\') ? '\\' : '/'
  return `${dir}${separator}${name}`
}

function parseDragPayload(raw: string): SftpDragPayload | null {
  try {
    const value: unknown = JSON.parse(raw)
    if (!value || typeof value !== 'object') return null
    const source = (value as { source?: unknown }).source
    const paths = (value as { paths?: unknown }).paths
    if (source !== 'local' && source !== 'remote') return null
    if (!Array.isArray(paths) || paths.length === 0 || paths.length > 50) return null
    if (!paths.every((item) => typeof item === 'string' && item.length > 0)) return null
    return { source, paths }
  } catch {
    return null
  }
}

function dragTypes(event: DragEvent<HTMLElement>): string[] {
  return Array.from(event.dataTransfer.types ?? [])
}

function carriesSftpDrag(event: DragEvent<HTMLElement>): boolean {
  return dragTypes(event).includes(SFTP_MIME)
}

function carriesRemoteDrop(event: DragEvent<HTMLElement>): boolean {
  const types = dragTypes(event)
  return types.includes(SFTP_MIME) || types.includes('Files')
}

function toggleSelection(
  setter: Dispatch<SetStateAction<Set<string>>>,
  name: string,
  additive: boolean
): void {
  setter((prev) => {
    if (!additive) return new Set([name])
    const next = new Set(prev)
    if (next.has(name)) next.delete(name)
    else next.add(name)
    return next
  })
}

function trimTaskList(list: TransferTask[]): TransferTask[] {
  if (list.length <= MAX_TASKS) return list
  const kept = [...list]
  for (let index = kept.length - 1; index >= 0 && kept.length > MAX_TASKS; index -= 1) {
    const status = kept[index].status
    if (status !== 'queued' && status !== 'running') kept.splice(index, 1)
  }
  return kept
}

function statusMeta(status: TransferTask['status']): { text: string; className: string } {
  switch (status) {
    case 'queued':
      return { text: '等待中', className: 'chip' }
    case 'running':
      return { text: '传输中', className: 'chip chip-brand' }
    case 'done':
      return { text: '已完成', className: 'chip chip-success' }
    case 'partial':
      return { text: '部分完成', className: 'chip chip-warn' }
    default:
      return { text: '失败', className: 'chip chip-danger' }
  }
}

export function SshSftpPanel({ sessionId, homePath, connected, sftpAvailable }: SshSftpPanelProps) {
  const [width, setWidth] = useState(readWidth)
  const [local, setLocal] = useState<LocalState>(EMPTY_LOCAL)
  const [remote, setRemote] = useState<RemoteState>(EMPTY_REMOTE)
  const [localSelected, setLocalSelected] = useState<Set<string>>(new Set())
  const [remoteSelected, setRemoteSelected] = useState<Set<string>>(new Set())
  const [localDropTarget, setLocalDropTarget] = useState<string | null>(null)
  const [remoteDropTarget, setRemoteDropTarget] = useState<string | null>(null)
  const [tasks, setTasks] = useState<TransferTask[]>([])
  const [notice, setNotice] = useState<{ text: string; danger: boolean } | null>(null)
  const [picking, setPicking] = useState(false)
  const [mkdirOpen, setMkdirOpen] = useState(false)
  const [mkdirName, setMkdirName] = useState('')
  const [mkdirBusy, setMkdirBusy] = useState(false)

  const localPathRef = useRef('')
  const remotePathRef = useRef('')
  const queueRef = useRef<PendingTransfer[]>([])
  const pumpingRef = useRef(false)

  useEffect(() => {
    try {
      localStorage.setItem(WIDTH_KEY, String(width))
    } catch {
      // 本地存储不可用时仅影响宽度持久化
    }
  }, [width])

  const loadLocal = useCallback(async (path?: string): Promise<void> => {
    setLocal((prev) => ({ ...prev, loading: true, error: null }))
    setLocalSelected(new Set())
    try {
      const result = await window.api.ssh.listLocalDir(path ? { path } : undefined)
      localPathRef.current = result.path
      setLocal({
        path: result.path,
        input: result.path,
        parent: result.parent,
        home: result.home,
        entries: result.entries,
        loading: false,
        error: null,
        truncated: result.truncated
      })
    } catch (error) {
      setLocal((prev) => ({ ...prev, loading: false, error: toMessage(error) }))
    }
  }, [])

  const loadRemote = useCallback(
    async (path: string): Promise<void> => {
      if (!sessionId || !sftpAvailable) return
      setRemote((prev) => ({ ...prev, loading: true, error: null }))
      setRemoteSelected(new Set())
      try {
        const result = await window.api.ssh.listDir({ sessionId, path })
        remotePathRef.current = result.path
        setRemote({
          path: result.path,
          input: result.path,
          parent: result.parent,
          entries: result.entries,
          loading: false,
          error: null
        })
      } catch (error) {
        setRemote((prev) => ({ ...prev, loading: false, error: toMessage(error) }))
      }
    },
    [sessionId, sftpAvailable]
  )

  useEffect(() => {
    void loadLocal(localPathRef.current || undefined)
  }, [loadLocal])

  useEffect(() => {
    if (!sessionId || !sftpAvailable) {
      remotePathRef.current = ''
      setRemote(EMPTY_REMOTE)
      return
    }
    void loadRemote(homePath || '/')
  }, [sessionId, sftpAvailable, homePath, loadRemote])

  const patchTask = useCallback((id: string, patch: Partial<TransferTask>, trim = false): void => {
    setTasks((prev) => {
      const next = prev.map((task) => (task.id === id ? { ...task, ...patch } : task))
      return trim ? trimTaskList(next) : next
    })
  }, [])

  useEffect(() => {
    return window.api.ssh.onTransfer((event) => {
      patchTask(event.transferId, {
        status: event.status,
        totalFiles: event.totalFiles,
        doneFiles: event.doneFiles,
        currentName: event.currentName,
        transferred: event.transferred,
        total: event.total,
        ...(event.error ? { error: event.error } : {})
      })
    })
  }, [patchTask])

  const canUpload = connected && sftpAvailable && !!sessionId && !!remote.path
  const canDownload = canUpload && !!local.path

  async function pumpQueue(): Promise<void> {
    if (pumpingRef.current) return
    const next = queueRef.current.shift()
    if (!next) return
    pumpingRef.current = true
    patchTask(next.id, { status: 'running' })
    try {
      const result = await next.run()
      patchTask(
        next.id,
        {
          status: result.status,
          totalFiles: result.totalFiles,
          doneFiles: result.doneFiles,
          failedFiles: result.failedFiles,
          skippedFiles: result.skippedFiles,
          errors: result.errors,
          skipped: result.skipped,
          currentName: null,
          transferred: 0,
          total: 0,
          error: undefined
        },
        true
      )
      if (next.direction === 'upload') {
        if (remotePathRef.current === next.targetDir) void loadRemote(next.targetDir)
      } else if (localPathRef.current === next.targetDir) {
        void loadLocal(next.targetDir)
      }
    } catch (error) {
      patchTask(
        next.id,
        { status: 'error', error: toMessage(error), currentName: null, transferred: 0, total: 0 },
        true
      )
    } finally {
      pumpingRef.current = false
      if (queueRef.current.length > 0) void pumpQueue()
    }
  }

  function enqueueTask(task: TransferTask, entry: PendingTransfer): void {
    setTasks((prev) => trimTaskList([task, ...prev]))
    queueRef.current.push(entry)
    void pumpQueue()
  }

  function startUpload(localPaths: string[], remoteDir: string, displayName: string): void {
    if (!sessionId || !connected || !sftpAvailable || !remoteDir) return
    const id = createTransferId()
    const activeSession = sessionId
    setNotice(null)
    enqueueTask(
      {
        id,
        direction: 'upload',
        status: 'queued',
        targetDir: remoteDir,
        displayName,
        totalFiles: 0,
        doneFiles: 0,
        currentName: null,
        transferred: 0,
        total: 0,
        errors: [],
        skipped: [],
        failedFiles: 0,
        skippedFiles: 0
      },
      {
        id,
        direction: 'upload',
        targetDir: remoteDir,
        run: () =>
          window.api.ssh.sftpUpload({
            sessionId: activeSession,
            remoteDir,
            localPaths,
            transferId: id
          })
      }
    )
  }

  function startDownload(remotePaths: string[], localDir: string, displayName: string): void {
    if (!sessionId || !connected || !sftpAvailable || !localDir) return
    const id = createTransferId()
    const activeSession = sessionId
    setNotice(null)
    enqueueTask(
      {
        id,
        direction: 'download',
        status: 'queued',
        targetDir: localDir,
        displayName,
        totalFiles: 0,
        doneFiles: 0,
        currentName: null,
        transferred: 0,
        total: 0,
        errors: [],
        skipped: [],
        failedFiles: 0,
        skippedFiles: 0
      },
      {
        id,
        direction: 'download',
        targetDir: localDir,
        run: () =>
          window.api.ssh.sftpDownload({
            sessionId: activeSession,
            remotePaths,
            localDir,
            transferId: id
          })
      }
    )
  }

  function beginDrag(
    source: 'local' | 'remote',
    dirPath: string,
    entries: SshDirEntry[],
    selected: Set<string>,
    entry: SshDirEntry,
    event: DragEvent<HTMLButtonElement>
  ): void {
    if (!dirPath) {
      event.preventDefault()
      return
    }
    const items = selected.has(entry.name)
      ? entries.filter((item) => selected.has(item.name))
      : [entry]
    const join = source === 'local' ? joinLocalPath : joinRemotePath
    const payload: SftpDragPayload = {
      source,
      paths: items.map((item) => join(dirPath, item.name))
    }
    event.dataTransfer.setData(SFTP_MIME, JSON.stringify(payload))
    event.dataTransfer.effectAllowed = 'copy'
  }

  function clearDropHighlights(): void {
    setLocalDropTarget(null)
    setRemoteDropTarget(null)
  }

  async function handleRemoteDrop(event: DragEvent<HTMLElement>, targetDir: string): Promise<void> {
    event.preventDefault()
    event.stopPropagation()
    setRemoteDropTarget(null)
    if (!canUpload) return

    const raw = event.dataTransfer.getData(SFTP_MIME)
    if (raw) {
      const payload = parseDragPayload(raw)
      if (!payload || payload.source !== 'local' || payload.paths.length === 0) return
      startUpload(payload.paths, targetDir, summarizeNames(payload.paths.map(baseName)))
      return
    }

    const files = Array.from(event.dataTransfer.files ?? [])
    if (files.length === 0) return
    const paths: string[] = []
    const names: string[] = []
    for (const file of files) {
      try {
        const path = window.api.app.pathForFile(file)
        if (path) {
          paths.push(path)
          names.push(file.name || baseName(path))
        }
      } catch {
        // 忽略单个无法解析路径的拖入文件
      }
    }
    if (paths.length === 0) {
      setNotice({ text: '无法读取拖入文件的本地路径', danger: true })
      return
    }
    startUpload(paths, targetDir, summarizeNames(names))
  }

  function handleLocalDrop(event: DragEvent<HTMLElement>, targetDir: string): void {
    event.preventDefault()
    event.stopPropagation()
    setLocalDropTarget(null)
    if (!canDownload || !targetDir) return
    const raw = event.dataTransfer.getData(SFTP_MIME)
    if (!raw) return
    const payload = parseDragPayload(raw)
    if (!payload || payload.source !== 'remote' || payload.paths.length === 0) return
    startDownload(payload.paths, targetDir, summarizeNames(payload.paths.map(baseName)))
  }

  async function handlePickUpload(): Promise<void> {
    if (!canUpload || picking) return
    setPicking(true)
    setNotice(null)
    try {
      const picked = await window.api.ssh.pickLocalFiles({
        defaultPath: local.path || undefined
      })
      if (picked.paths.length === 0) return
      startUpload(picked.paths, remote.path, summarizeNames(picked.paths.map(baseName)))
    } catch (error) {
      setNotice({ text: toMessage(error), danger: true })
    } finally {
      setPicking(false)
    }
  }

  function handleDownloadSelected(): void {
    if (!canDownload) return
    const items = remote.entries.filter((entry) => remoteSelected.has(entry.name))
    if (items.length === 0) return
    startDownload(
      items.map((entry) => joinRemotePath(remote.path, entry.name)),
      local.path,
      summarizeNames(items.map((entry) => entry.name))
    )
  }

  async function handleMkdir(): Promise<void> {
    if (!canUpload || mkdirBusy) return
    const name = mkdirName.trim()
    if (!name || !sessionId) return
    setMkdirBusy(true)
    setNotice(null)
    try {
      const result = await window.api.ssh.mkdir({
        sessionId,
        remoteDir: remote.path,
        name
      })
      setMkdirOpen(false)
      setMkdirName('')
      await loadRemote(remote.path)
      setNotice({ text: `已创建目录 ${result.path}`, danger: false })
    } catch (error) {
      setNotice({ text: toMessage(error), danger: true })
    } finally {
      setMkdirBusy(false)
    }
  }

  function dismissTask(id: string): void {
    setTasks((prev) => prev.filter((task) => task.id !== id))
  }

  function clearFinishedTasks(): void {
    setTasks((prev) => prev.filter((task) => task.status === 'queued' || task.status === 'running'))
  }

  const hasFinished = tasks.some((task) => task.status !== 'queued' && task.status !== 'running')
  const remoteEmpty = !sftpAvailable
    ? 'SFTP 不可用，仅终端模式。目录浏览需要目标机开启 sftp subsystem。'
    : !connected || !sessionId
      ? 'SSH 会话未连接，重连后可用。'
      : null

  return (
    <div className="flex min-h-0 shrink-0">
      <ResizeHandle
        label="SFTP 面板宽度"
        value={width}
        min={MIN_WIDTH}
        max={MAX_WIDTH}
        reverse
        onDrag={(dx) => setWidth((prev) => clampWidth(prev - dx))}
        onReset={() => setWidth(DEFAULT_WIDTH)}
      />
      <aside
        data-sftp-panel
        style={{ width }}
        className="flex min-h-0 flex-col border-l border-line bg-panel"
      >
        <div className="flex shrink-0 items-center gap-2 border-b border-line px-2.5 py-2">
          <span className="flex items-center gap-1.5 text-[12px] font-medium text-ink">
            <HardDrive size={13} className="text-brand" />
            SFTP
          </span>
          <span className="min-w-0 flex-1 truncate text-[11px] text-muted">本地 ⇄ 远程 · 拖拽文件即可传输</span>
          <button
            type="button"
            onClick={() => void handlePickUpload()}
            disabled={!canUpload || picking}
            title="选择本地文件上传到远程当前目录"
            className="btn btn-secondary h-6 px-1.5 text-[11px]"
          >
            <Upload size={10} />
            {picking ? '选择中…' : '上传文件'}
          </button>
          <button
            type="button"
            onClick={handleDownloadSelected}
            disabled={!canDownload || remoteSelected.size === 0}
            title="下载所选远程条目到本地当前目录"
            className="btn btn-secondary h-6 px-1.5 text-[11px]"
          >
            <Download size={10} />
            下载所选
          </button>
          <button
            type="button"
            onClick={() => setMkdirOpen((open) => !open)}
            disabled={!canUpload || mkdirBusy}
            title="在远程当前目录新建文件夹"
            className="btn btn-secondary h-6 px-1.5 text-[11px]"
          >
            <FolderPlus size={10} />
            新建目录
          </button>
        </div>

        {mkdirOpen && canUpload && (
          <div className="flex shrink-0 items-center gap-1 border-b border-line px-2 py-1.5">
            <span className="shrink-0 text-[11px] text-muted">远程新建：</span>
            <input
              value={mkdirName}
              onChange={(event) => setMkdirName(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') void handleMkdir()
                if (event.key === 'Escape') {
                  setMkdirOpen(false)
                  setMkdirName('')
                }
              }}
              autoFocus
              spellCheck={false}
              placeholder="目录名"
              className="field h-7 min-w-0 flex-1 font-mono text-[12px]"
            />
            <button
              type="button"
              onClick={() => void handleMkdir()}
              disabled={!mkdirName.trim() || mkdirBusy}
              className="btn btn-primary h-7 px-2 text-[12px]"
            >
              确定
            </button>
            <button
              type="button"
              onClick={() => {
                setMkdirOpen(false)
                setMkdirName('')
              }}
              className="btn btn-ghost h-7 px-1.5 text-[12px]"
            >
              取消
            </button>
          </div>
        )}

        <div className="flex min-h-0 flex-1">
          <section className="flex min-h-0 min-w-0 flex-1 flex-col border-r border-line">
            <div className="flex h-9 shrink-0 items-center gap-1 border-b border-line px-1.5">
              <span className="flex shrink-0 items-center gap-1 px-1 text-[11px] font-medium text-muted">
                <HardDrive size={11} />
                本地
              </span>
              <button
                type="button"
                onClick={() => void loadLocal(local.parent)}
                disabled={!local.path || local.loading}
                title="上级目录"
                aria-label="本地上级目录"
                className="icon-btn h-6 w-6"
              >
                <ArrowUp size={12} />
              </button>
              <button
                type="button"
                onClick={() => void loadLocal(local.path || local.home || undefined)}
                disabled={local.loading}
                title="刷新本地目录"
                aria-label="刷新本地目录"
                className="icon-btn h-6 w-6"
              >
                <RefreshCw size={12} className={local.loading ? 'animate-spin' : ''} />
              </button>
              <input
                value={local.input}
                onChange={(event) =>
                  setLocal((prev) => ({ ...prev, input: event.target.value }))
                }
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && local.input.trim()) void loadLocal(local.input.trim())
                }}
                spellCheck={false}
                placeholder="本地目录路径"
                aria-label="本地路径"
                className="field h-6 min-w-0 flex-1 font-mono text-[11px]"
              />
            </div>

            <div
              data-sftp-local
              onClick={() => setLocalSelected(new Set())}
              onDragOver={(event) => {
                if (!canDownload || !carriesSftpDrag(event)) return
                event.preventDefault()
                event.dataTransfer.dropEffect = 'copy'
                setLocalDropTarget('')
              }}
              onDragLeave={(event) => {
                const next = event.relatedTarget as Node | null
                if (!next || !event.currentTarget.contains(next)) setLocalDropTarget(null)
              }}
              onDrop={(event) => handleLocalDrop(event, local.path)}
              className={`min-h-0 flex-1 overflow-y-auto p-1.5 transition-colors ${
                localDropTarget === '' ? 'bg-brand-soft/40 ring-1 ring-inset ring-brand/40' : ''
              }`}
            >
              {local.loading && local.entries.length === 0 && (
                <p className="px-2 py-3 text-[12px] text-muted">加载中…</p>
              )}
              {local.error && <p className="px-2 py-3 text-[12px] text-danger">{local.error}</p>}
              {local.entries.map((entry) => {
                const isDir = entry.type === 'dir'
                const selected = localSelected.has(entry.name)
                const dropActive = isDir && localDropTarget === entry.name
                return (
                  <button
                    key={entry.name}
                    type="button"
                    draggable={!!local.path}
                    onDragStart={(event) =>
                      beginDrag('local', local.path, local.entries, localSelected, entry, event)
                    }
                    onDragEnd={clearDropHighlights}
                    onDragEnter={(event) => {
                      if (!isDir || !canDownload || !carriesSftpDrag(event)) return
                      event.preventDefault()
                      event.stopPropagation()
                      setLocalDropTarget(entry.name)
                    }}
                    onDragOver={(event) => {
                      if (!isDir || !canDownload || !carriesSftpDrag(event)) return
                      event.preventDefault()
                      event.stopPropagation()
                      event.dataTransfer.dropEffect = 'copy'
                      setLocalDropTarget(entry.name)
                    }}
                    onDragLeave={(event) => {
                      if (!isDir) return
                      const next = event.relatedTarget as Node | null
                      if (!next || !event.currentTarget.contains(next)) {
                        setLocalDropTarget((prev) => (prev === entry.name ? '' : prev))
                      }
                    }}
                    onDrop={(event) => {
                      if (isDir) handleLocalDrop(event, joinLocalPath(local.path, entry.name))
                    }}
                    onClick={(event) => {
                      event.stopPropagation()
                      toggleSelection(setLocalSelected, entry.name, event.ctrlKey || event.metaKey)
                    }}
                    onDoubleClick={() => {
                      if (isDir) void loadLocal(joinLocalPath(local.path, entry.name))
                    }}
                    title={`${joinLocalPath(local.path, entry.name)}${
                      entry.modifiedAt ? `\n修改时间：${formatTime(entry.modifiedAt)}` : ''
                    }`}
                    className={`flex w-full items-center gap-1.5 rounded-md px-1.5 py-1 text-left transition-colors ${
                      dropActive
                        ? 'bg-brand-soft ring-1 ring-inset ring-brand/50'
                        : selected
                          ? 'bg-brand-soft'
                          : 'hover:bg-panel-soft'
                    }`}
                  >
                    {isDir ? (
                      <Folder size={13} className="shrink-0 text-warn" />
                    ) : entry.type === 'link' ? (
                      <Link2 size={12} className="shrink-0 text-muted" />
                    ) : entry.type === 'file' ? (
                      <File size={12} className="shrink-0 text-muted" />
                    ) : (
                      <File size={12} className="shrink-0 text-muted" />
                    )}
                    <span
                      className={`min-w-0 flex-1 truncate text-[12px] ${
                        selected ? 'text-brand' : 'text-ink'
                      }`}
                    >
                      {entry.name}
                    </span>
                    {!isDir && (
                      <span className="shrink-0 text-[11px] text-muted">
                        {formatSize(entry.size)}
                      </span>
                    )}
                  </button>
                )
              })}
              {!local.loading && !local.error && local.entries.length === 0 && (
                <p className="px-2 py-6 text-center text-[12px] text-muted">空目录</p>
              )}
            </div>
          </section>

          <section className="flex min-h-0 min-w-0 flex-1 flex-col">
            <div className="flex h-9 shrink-0 items-center gap-1 border-b border-line px-1.5">
              <span className="flex shrink-0 items-center gap-1 px-1 text-[11px] font-medium text-muted">
                <Server size={11} />
                远程
              </span>
              <button
                type="button"
                onClick={() => void loadRemote(remote.parent)}
                disabled={!remote.path || remote.loading || !sftpAvailable}
                title="上级目录"
                aria-label="远程上级目录"
                className="icon-btn h-6 w-6"
              >
                <ArrowUp size={12} />
              </button>
              <button
                type="button"
                onClick={() => void loadRemote(remote.path || homePath || '/')}
                disabled={!sftpAvailable || remote.loading}
                title="刷新远程目录"
                aria-label="刷新远程目录"
                className="icon-btn h-6 w-6"
              >
                <RefreshCw size={12} className={remote.loading ? 'animate-spin' : ''} />
              </button>
              <input
                value={remote.input}
                onChange={(event) =>
                  setRemote((prev) => ({ ...prev, input: event.target.value }))
                }
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && remote.input.trim()) void loadRemote(remote.input.trim())
                }}
                disabled={!sftpAvailable}
                spellCheck={false}
                placeholder="/home"
                aria-label="远程路径"
                className="field h-6 min-w-0 flex-1 font-mono text-[11px]"
              />
            </div>

            {remoteEmpty ? (
              <p className="px-3 py-4 text-[12px] leading-5 text-muted">{remoteEmpty}</p>
            ) : (
              <div
                data-sftp-remote
                onClick={() => setRemoteSelected(new Set())}
                onDragOver={(event) => {
                  if (!canUpload || !carriesRemoteDrop(event)) return
                  event.preventDefault()
                  event.dataTransfer.dropEffect = 'copy'
                  setRemoteDropTarget('')
                }}
                onDragLeave={(event) => {
                  const next = event.relatedTarget as Node | null
                  if (!next || !event.currentTarget.contains(next)) setRemoteDropTarget(null)
                }}
                onDrop={(event) => void handleRemoteDrop(event, remote.path)}
                className={`min-h-0 flex-1 overflow-y-auto p-1.5 transition-colors ${
                  remoteDropTarget === '' ? 'bg-brand-soft/40 ring-1 ring-inset ring-brand/40' : ''
                }`}
              >
                {remote.loading && remote.entries.length === 0 && (
                  <p className="px-2 py-3 text-[12px] text-muted">加载中…</p>
                )}
                {remote.error && <p className="px-2 py-3 text-[12px] text-danger">{remote.error}</p>}
                {remote.entries.map((entry) => {
                  const isDir = entry.type === 'dir'
                  const selected = remoteSelected.has(entry.name)
                  const dropActive = isDir && remoteDropTarget === entry.name
                  return (
                    <button
                      key={entry.name}
                      type="button"
                      draggable={!!remote.path}
                      onDragStart={(event) =>
                        beginDrag('remote', remote.path, remote.entries, remoteSelected, entry, event)
                      }
                      onDragEnd={clearDropHighlights}
                      onDragEnter={(event) => {
                        if (!isDir || !canUpload || !carriesRemoteDrop(event)) return
                        event.preventDefault()
                        event.stopPropagation()
                        setRemoteDropTarget(entry.name)
                      }}
                      onDragOver={(event) => {
                        if (!isDir || !canUpload || !carriesRemoteDrop(event)) return
                        event.preventDefault()
                        event.stopPropagation()
                        event.dataTransfer.dropEffect = 'copy'
                        setRemoteDropTarget(entry.name)
                      }}
                      onDragLeave={(event) => {
                        if (!isDir) return
                        const next = event.relatedTarget as Node | null
                        if (!next || !event.currentTarget.contains(next)) {
                          setRemoteDropTarget((prev) => (prev === entry.name ? '' : prev))
                        }
                      }}
                      onDrop={(event) => {
                        if (isDir) void handleRemoteDrop(event, joinRemotePath(remote.path, entry.name))
                      }}
                      onClick={(event) => {
                        event.stopPropagation()
                        toggleSelection(setRemoteSelected, entry.name, event.ctrlKey || event.metaKey)
                      }}
                      onDoubleClick={() => {
                        if (isDir) void loadRemote(joinRemotePath(remote.path, entry.name))
                      }}
                      title={`${joinRemotePath(remote.path, entry.name)}${
                        entry.modifiedAt ? `\n修改时间：${formatTime(entry.modifiedAt)}` : ''
                      }`}
                      className={`flex w-full items-center gap-1.5 rounded-md px-1.5 py-1 text-left transition-colors ${
                        dropActive
                          ? 'bg-brand-soft ring-1 ring-inset ring-brand/50'
                          : selected
                            ? 'bg-brand-soft'
                            : 'hover:bg-panel-soft'
                      }`}
                    >
                      {isDir ? (
                        <Folder size={13} className="shrink-0 text-warn" />
                      ) : entry.type === 'link' ? (
                        <Link2 size={12} className="shrink-0 text-muted" />
                      ) : (
                        <File size={12} className="shrink-0 text-muted" />
                      )}
                      <span
                        className={`min-w-0 flex-1 truncate text-[12px] ${
                          selected ? 'text-brand' : 'text-ink'
                        }`}
                      >
                        {entry.name}
                      </span>
                      {!isDir && (
                        <span className="shrink-0 text-[11px] text-muted">
                          {formatSize(entry.size)}
                        </span>
                      )}
                    </button>
                  )
                })}
                {!remote.loading && !remote.error && remote.entries.length === 0 && (
                  <p className="px-2 py-6 text-center text-[12px] text-muted">空目录</p>
                )}
              </div>
            )}
          </section>
        </div>

        {tasks.length > 0 && (
          <section data-sftp-transfers className="max-h-44 shrink-0 overflow-y-auto border-t border-line">
            <div className="sticky top-0 flex h-7 items-center justify-between gap-2 border-b border-line bg-panel px-2.5">
              <span className="text-[11px] font-medium text-muted">传输任务</span>
              <button
                type="button"
                onClick={clearFinishedTasks}
                disabled={!hasFinished}
                className="btn btn-ghost h-5 px-1.5 text-[11px]"
              >
                清空已完成
              </button>
            </div>
            <div className="space-y-1.5 p-1.5">
              {tasks.map((task) => {
                const meta = statusMeta(task.status)
                const active = task.status === 'queued' || task.status === 'running'
                const percent =
                  task.status === 'running' && task.total > 0
                    ? Math.min(100, Math.round((task.transferred / task.total) * 100))
                    : 0
                const shownErrors = task.errors.slice(0, 3)
                const shownSkipped = task.skipped.slice(0, 2)
                return (
                  <div
                    key={task.id}
                    data-sftp-task={task.direction}
                    className="rounded-lg border border-line bg-panel-soft/30 px-2 py-1.5"
                  >
                    <div className="flex items-center gap-1.5">
                      {task.direction === 'upload' ? (
                        <Upload size={11} className="shrink-0 text-brand" />
                      ) : (
                        <Download size={11} className="shrink-0 text-brand" />
                      )}
                      <span className="shrink-0 text-[11px] font-medium text-ink">
                        {task.direction === 'upload' ? '上传' : '下载'}
                      </span>
                      <span className="min-w-0 flex-1 truncate text-[11px] text-ink" title={task.displayName}>
                        {task.displayName}
                      </span>
                      <span className={meta.className}>{meta.text}</span>
                      {!active && (
                        <button
                          type="button"
                          onClick={() => dismissTask(task.id)}
                          aria-label="关闭传输任务"
                          className="icon-btn h-5 w-5"
                        >
                          <X size={10} />
                        </button>
                      )}
                    </div>
                    <p className="mt-0.5 truncate text-[11px] text-muted" title={task.targetDir}>
                      {task.direction === 'upload' ? '目标：' : '保存到：'}
                      {task.targetDir}
                    </p>
                    {task.status === 'running' && (
                      <>
                        <div className="mt-1 flex items-center gap-2">
                          <div className="h-1.5 min-w-0 flex-1 overflow-hidden rounded-full bg-panel-soft">
                            <div
                              className="h-full rounded-full bg-brand transition-[width] duration-150"
                              style={{ width: `${percent}%` }}
                            />
                          </div>
                          <span className="shrink-0 text-[11px] text-muted">
                            {task.doneFiles}/{task.totalFiles} 文件 · {percent}%
                          </span>
                        </div>
                        <p className="mt-0.5 truncate text-[11px] text-muted">
                          {task.currentName ?? '准备中…'}
                          {task.total > 0
                            ? `（${formatSize(task.transferred)} / ${formatSize(task.total)}）`
                            : ''}
                        </p>
                      </>
                    )}
                    {task.status === 'done' && (
                      <p className="mt-0.5 flex items-center gap-1 text-[11px] text-success">
                        <CheckCircle2 size={11} />
                        已完成 {task.totalFiles} 个文件
                      </p>
                    )}
                    {(task.status === 'partial' || task.status === 'error') && (
                      <div className="mt-0.5 space-y-0.5 text-[11px]">
                        <p className="flex items-center gap-1 text-muted">
                          <AlertTriangle size={11} className="text-warn" />
                          完成 {task.doneFiles}/{task.totalFiles} 个文件
                          {task.failedFiles > 0 ? ` · 失败 ${task.failedFiles} 项` : ''}
                          {task.skippedFiles > 0 ? ` · 跳过 ${task.skippedFiles} 项` : ''}
                        </p>
                        {task.error && <p className="text-danger">{task.error}</p>}
                        {shownErrors.map((issue, index) => (
                          <p
                            key={`error-${index}`}
                            className="truncate text-danger"
                            title={`${issue.name}：${issue.message}`}
                          >
                            失败 · {issue.name}：{issue.message}
                          </p>
                        ))}
                        {task.failedFiles > shownErrors.length && (
                          <p className="text-danger">另有 {task.failedFiles - shownErrors.length} 项失败</p>
                        )}
                        {shownSkipped.map((issue, index) => (
                          <p
                            key={`skip-${index}`}
                            className="truncate text-muted"
                            title={`${issue.name}：${issue.message}`}
                          >
                            跳过 · {issue.name}：{issue.message}
                          </p>
                        ))}
                        {task.skippedFiles > shownSkipped.length && (
                          <p className="text-muted">
                            另有 {task.skippedFiles - shownSkipped.length} 项跳过
                          </p>
                        )}
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          </section>
        )}

        <footer className="flex h-7 shrink-0 items-center gap-2 border-t border-line px-2.5 text-[11px] text-muted">
          <span
            className={`min-w-0 flex-1 truncate ${
              notice?.danger ? 'text-danger' : notice ? 'text-brand' : ''
            }`}
            title={notice?.text}
          >
            {notice?.text ?? '远程路径仅限 home 目录内 · 拖拽文件到对侧即可传输'}
          </span>
          {local.truncated && <span className="shrink-0">本地仅显示前 1000 项</span>}
        </footer>
      </aside>
    </div>
  )
}
