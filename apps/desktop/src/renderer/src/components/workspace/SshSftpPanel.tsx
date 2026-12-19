import { sftpLayout, SFTP_MIN as MIN_WIDTH, SFTP_MAX as MAX_WIDTH } from '../../lib/sftp-layout'
import {
  AlertTriangle,
  ArrowUp,
  CheckCircle2,
  Copy,
  Download,
  File,
  Folder,
  FolderOpen,
  FolderPlus,
  HardDrive,
  Info,
  Link2,
  Lock,
  Pencil,
  RefreshCw,
  Server,
  Terminal,
  Trash2,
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
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  type SetStateAction
} from 'react'
import { createPortal } from 'react-dom'
import type {
  SshDirEntry,
  SshRemoteStatResult,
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
  /** 将转义后的远程路径写入当前终端输入，不执行命令。 */
  onInsertTerminal?: (text: string) => void
}

type RemoteDialogState =
  | { kind: 'delete'; entries: SshDirEntry[]; busy: boolean; error: string | null }
  | {
      kind: 'rename'
      entry: SshDirEntry
      value: string
      busy: boolean
      error: string | null
    }
  | {
      kind: 'properties'
      entry: SshDirEntry
      loading: boolean
      stat: SshRemoteStatResult | null
      error: string | null
    }
  | {
      kind: 'permissions'
      entry: SshDirEntry
      loading: boolean
      saving: boolean
      stat: SshRemoteStatResult | null
      mode: number
      modeText: string
      error: string | null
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
const LOCAL_WIDTH_KEY = 'opswharf.sftpLocalWidth.v2'
const LOCAL_MIN_WIDTH = 150
const REMOTE_MIN_WIDTH = 150
const SPLIT_HANDLE_WIDTH = 3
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

const PERMISSION_GROUPS = [
  { label: '所有者', shift: 6 },
  { label: '用户组', shift: 3 },
  { label: '其他', shift: 0 }
] as const

function formatPermission(mode: number): string {
  return (mode & 0o7777).toString(8).padStart(3, '0')
}

function parsePermissionText(text: string): number | null {
  if (!/^[0-7]{3,4}$/.test(text)) return null
  const value = Number.parseInt(text, 8)
  return value <= 0o7777 ? value : null
}

function quoteShellPath(path: string): string {
  if (/^[A-Za-z0-9_./@%+:=,-]+$/.test(path)) return path
  return `'${path.replace(/'/g, `'\\''`)}'`
}

function entryTypeLabel(stat: SshRemoteStatResult): string {
  if (stat.isSymbolicLink) return '符号链接'
  if (stat.type === 'dir') return '目录'
  if (stat.type === 'file') return '普通文件'
  return '其他'
}

function ContextMenuItem({
  icon,
  label,
  hint,
  disabled,
  danger,
  onClick
}: {
  icon: ReactNode
  label: string
  hint?: string
  disabled?: boolean
  danger?: boolean
  onClick: () => void
}) {
  return (
    <button
      type="button"
      role="menuitem"
      disabled={disabled}
      onClick={onClick}
      className={`flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[12px] transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
        danger ? 'text-danger hover:enabled:bg-danger/10' : 'text-ink hover:enabled:bg-panel-soft'
      }`}
    >
      <span className="shrink-0 text-muted">{icon}</span>
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {hint && <span className="shrink-0 text-[10px] text-muted">{hint}</span>}
    </button>
  )
}

function clampWidth(value: number, min = MIN_WIDTH): number {
  return Math.min(MAX_WIDTH, Math.max(min, Math.round(value)))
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

function clampLocalWidth(value: number, panelWidth: number): number {
  const max = Math.max(LOCAL_MIN_WIDTH, panelWidth - REMOTE_MIN_WIDTH - SPLIT_HANDLE_WIDTH)
  return Math.min(max, Math.max(LOCAL_MIN_WIDTH, Math.round(value)))
}

function readLocalWidth(): number | null {
  try {
    const parsed = Number(localStorage.getItem(LOCAL_WIDTH_KEY))
    if (Number.isFinite(parsed) && parsed > 0) return Math.round(parsed)
  } catch {
    // 本地存储不可用时使用对半分栏
  }
  return null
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

export function SshSftpPanel({
  sessionId,
  homePath,
  connected,
  sftpAvailable,
  onInsertTerminal
}: SshSftpPanelProps) {
  const [width, setWidth] = useState(readWidth)
  const [localWidthPref, setLocalWidthPref] = useState<number | null>(readLocalWidth)
  const [localOpen, setLocalOpen] = useState(false)
  const [expandedWidth, setExpandedWidth] = useState<number | null>(null)
  const [available, setAvailable] = useState(Infinity)
  const panel = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const parent = panel.current?.parentElement
    if (!parent) return
    const observer = new ResizeObserver(([entry]) => {
      if (entry.contentRect.width > 0) setAvailable(entry.contentRect.width)
    })
    observer.observe(parent)
    return () => observer.disconnect()
  }, [])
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
  const [remoteMenu, setRemoteMenu] = useState<{
    x: number
    y: number
    entryName: string
  } | null>(null)
  const [remoteDialog, setRemoteDialog] = useState<RemoteDialogState | null>(null)

  const localPathRef = useRef('')
  const remotePathRef = useRef('')
  const queueRef = useRef<PendingTransfer[]>([])
  const pumpingRef = useRef(false)
  const localWidthRef = useRef(0)

  useEffect(() => {
    try {
      localStorage.setItem(WIDTH_KEY, String(width))
    } catch {
      // 本地存储不可用时仅影响宽度持久化
    }
  }, [width])

  useEffect(() => {
    if (localWidthPref === null) return
    try {
      localStorage.setItem(LOCAL_WIDTH_KEY, String(localWidthPref))
    } catch {
      // 本地存储不可用时仅影响分栏宽度持久化
    }
  }, [localWidthPref])

  useEffect(() => {
    if (!remoteMenu) return
    const onPointerDown = (event: MouseEvent): void => {
      const target = event.target as HTMLElement | null
      if (target?.closest('[data-sftp-menu]')) return
      setRemoteMenu(null)
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setRemoteMenu(null)
    }
    const close = (): void => setRemoteMenu(null)
    window.addEventListener('mousedown', onPointerDown)
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('blur', close)
    window.addEventListener('resize', close)
    return () => {
      window.removeEventListener('mousedown', onPointerDown)
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('blur', close)
      window.removeEventListener('resize', close)
    }
  }, [remoteMenu])

  useEffect(() => {
    if (!remoteDialog) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      if (remoteDialog.kind === 'delete' && remoteDialog.busy) return
      if (remoteDialog.kind === 'rename' && remoteDialog.busy) return
      if (remoteDialog.kind === 'permissions' && remoteDialog.saving) return
      setRemoteDialog(null)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [remoteDialog])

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
    event: DragEvent<HTMLElement>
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

  function remoteTargets(entryName: string): SshDirEntry[] {
    if (remoteSelected.has(entryName)) {
      return remote.entries.filter((entry) => remoteSelected.has(entry.name))
    }
    return remote.entries.filter((entry) => entry.name === entryName)
  }

  function openRemoteContextMenu(event: ReactMouseEvent, entry: SshDirEntry): void {
    event.preventDefault()
    event.stopPropagation()
    if (!remoteSelected.has(entry.name)) setRemoteSelected(new Set([entry.name]))
    setRemoteMenu({ x: event.clientX, y: event.clientY, entryName: entry.name })
  }

  async function openRemoteEntry(entry: SshDirEntry): Promise<void> {
    setRemoteMenu(null)
    if (!sessionId) return
    const remotePath = joinRemotePath(remote.path, entry.name)
    if (entry.type === 'dir') {
      await loadRemote(remotePath)
      return
    }
    setNotice({ text: `正在打开 ${entry.name}…`, danger: false })
    try {
      await window.api.ssh.openRemoteFile({ sessionId, remotePath })
      setNotice({ text: `已用系统默认程序打开 ${entry.name}`, danger: false })
    } catch (error) {
      setNotice({ text: toMessage(error), danger: true })
    }
  }

  function downloadRemoteTargets(entries: SshDirEntry[]): void {
    setRemoteMenu(null)
    if (!canDownload || entries.length === 0) return
    startDownload(
      entries.map((entry) => joinRemotePath(remote.path, entry.name)),
      local.path,
      summarizeNames(entries.map((entry) => entry.name))
    )
  }

  async function copyRemotePaths(entries: SshDirEntry[]): Promise<void> {
    setRemoteMenu(null)
    if (entries.length === 0) return
    const text = entries.map((entry) => joinRemotePath(remote.path, entry.name)).join('\n')
    try {
      await navigator.clipboard.writeText(text)
      setNotice({ text: `已复制 ${entries.length} 个远程路径`, danger: false })
    } catch {
      setNotice({ text: '复制到剪贴板失败', danger: true })
    }
  }

  function insertRemotePathsToTerminal(entries: SshDirEntry[]): void {
    setRemoteMenu(null)
    if (entries.length === 0) return
    if (!onInsertTerminal) {
      setNotice({ text: '终端当前不可用，无法写入路径', danger: true })
      return
    }
    const text = `${entries
      .map((entry) => quoteShellPath(joinRemotePath(remote.path, entry.name)))
      .join(' ')} `
    onInsertTerminal(text)
    setNotice({ text: '路径已写入终端输入，未执行命令', danger: false })
  }

  function requestDeleteRemote(entries: SshDirEntry[]): void {
    setRemoteMenu(null)
    if (entries.length === 0 || !sessionId) return
    setRemoteDialog({ kind: 'delete', entries, busy: false, error: null })
  }

  async function confirmDeleteRemote(): Promise<void> {
    if (!sessionId || !remoteDialog || remoteDialog.kind !== 'delete' || remoteDialog.busy) return
    const entries = remoteDialog.entries
    setRemoteDialog((prev) =>
      prev && prev.kind === 'delete' ? { ...prev, busy: true, error: null } : prev
    )
    try {
      const result = await window.api.ssh.deleteRemote({
        sessionId,
        remotePaths: entries.map((entry) => joinRemotePath(remote.path, entry.name))
      })
      setRemoteDialog(null)
      await loadRemote(remote.path)
      if (result.failed > 0) {
        const first = result.errors[0]
        setNotice({
          text: `已删除 ${result.deleted} 项，${result.failed} 项失败${
            first ? `：${baseName(first.name)}（${first.message}）` : ''
          }`,
          danger: true
        })
      } else {
        setNotice({ text: `已删除 ${result.deleted} 项`, danger: false })
      }
    } catch (error) {
      setRemoteDialog((prev) =>
        prev && prev.kind === 'delete'
          ? { ...prev, busy: false, error: toMessage(error) }
          : prev
      )
    }
  }

  function requestRenameRemote(entry: SshDirEntry): void {
    setRemoteMenu(null)
    if (!sessionId) return
    setRemoteDialog({
      kind: 'rename',
      entry,
      value: entry.name,
      busy: false,
      error: null
    })
  }

  async function confirmRenameRemote(): Promise<void> {
    if (!sessionId || !remoteDialog || remoteDialog.kind !== 'rename' || remoteDialog.busy) return
    const { entry } = remoteDialog
    const newName = remoteDialog.value.trim()
    if (!newName) {
      setRemoteDialog((prev) =>
        prev && prev.kind === 'rename' ? { ...prev, error: '名称不能为空' } : prev
      )
      return
    }
    if (newName === entry.name) {
      setRemoteDialog(null)
      return
    }
    setRemoteDialog((prev) =>
      prev && prev.kind === 'rename' ? { ...prev, busy: true, error: null } : prev
    )
    try {
      await window.api.ssh.renameRemote({
        sessionId,
        remotePath: joinRemotePath(remote.path, entry.name),
        newName
      })
      setRemoteDialog(null)
      await loadRemote(remote.path)
      setNotice({ text: `已重命名为 ${newName}`, danger: false })
    } catch (error) {
      setRemoteDialog((prev) =>
        prev && prev.kind === 'rename'
          ? { ...prev, busy: false, error: toMessage(error) }
          : prev
      )
    }
  }

  async function requestPropertiesRemote(entry: SshDirEntry): Promise<void> {
    setRemoteMenu(null)
    if (!sessionId) return
    setRemoteDialog({ kind: 'properties', entry, loading: true, stat: null, error: null })
    try {
      const stat = await window.api.ssh.statRemote({
        sessionId,
        remotePath: joinRemotePath(remote.path, entry.name)
      })
      setRemoteDialog((prev) =>
        prev && prev.kind === 'properties' && prev.entry.name === entry.name
          ? { ...prev, loading: false, stat, error: null }
          : prev
      )
    } catch (error) {
      setRemoteDialog((prev) =>
        prev && prev.kind === 'properties' && prev.entry.name === entry.name
          ? { ...prev, loading: false, error: toMessage(error) }
          : prev
      )
    }
  }

  async function requestPermissionsRemote(entry: SshDirEntry): Promise<void> {
    setRemoteMenu(null)
    if (!sessionId) return
    setRemoteDialog({
      kind: 'permissions',
      entry,
      loading: true,
      saving: false,
      stat: null,
      mode: 0o644,
      modeText: '644',
      error: null
    })
    try {
      const stat = await window.api.ssh.statRemote({
        sessionId,
        remotePath: joinRemotePath(remote.path, entry.name)
      })
      const bits = stat.mode & 0o7777
      setRemoteDialog((prev) =>
        prev && prev.kind === 'permissions' && prev.entry.name === entry.name
          ? {
              ...prev,
              loading: false,
              stat,
              mode: bits,
              modeText: formatPermission(bits),
              error: null
            }
          : prev
      )
    } catch (error) {
      setRemoteDialog((prev) =>
        prev && prev.kind === 'permissions' && prev.entry.name === entry.name
          ? { ...prev, loading: false, error: toMessage(error) }
          : prev
      )
    }
  }

  async function confirmPermissionsRemote(): Promise<void> {
    if (
      !sessionId ||
      !remoteDialog ||
      remoteDialog.kind !== 'permissions' ||
      remoteDialog.loading ||
      remoteDialog.saving
    ) {
      return
    }
    const parsed = parsePermissionText(remoteDialog.modeText)
    if (parsed === null) {
      setRemoteDialog((prev) =>
        prev && prev.kind === 'permissions'
          ? { ...prev, error: '请输入 3-4 位八进制权限，例如 755' }
          : prev
      )
      return
    }
    const { entry } = remoteDialog
    setRemoteDialog((prev) =>
      prev && prev.kind === 'permissions' ? { ...prev, saving: true, error: null } : prev
    )
    try {
      await window.api.ssh.chmodRemote({
        sessionId,
        remotePath: joinRemotePath(remote.path, entry.name),
        mode: parsed
      })
      setRemoteDialog(null)
      setNotice({ text: `已将 ${entry.name} 权限更新为 ${parsed.toString(8)}`, danger: false })
    } catch (error) {
      setRemoteDialog((prev) =>
        prev && prev.kind === 'permissions'
          ? { ...prev, saving: false, error: toMessage(error) }
          : prev
      )
    }
  }

  function togglePermission(mode: number, modeText: string, shift: number, offset: number, checked: boolean): {
    mode: number
    modeText: string
  } {
    const base = parsePermissionText(modeText) ?? mode
    const bit = 1 << (shift + offset)
    const next = checked ? base | bit : base & ~bit
    return { mode: next, modeText: formatPermission(next) }
  }

  function dismissTask(id: string): void {
    setTasks((prev) => prev.filter((task) => task.id !== id))
  }

  function clearFinishedTasks(): void {
    setTasks((prev) => prev.filter((task) => task.status === 'queued' || task.status === 'running'))
  }

  const hasFinished = tasks.some((task) => task.status !== 'queued' && task.status !== 'running')
  const { displayWidth, minWidth, maxWidth } = sftpLayout(width, localOpen, expandedWidth, available)
  const maxLocalWidth = Math.max(LOCAL_MIN_WIDTH, displayWidth - REMOTE_MIN_WIDTH - SPLIT_HANDLE_WIDTH)
  const defaultLocalWidth = Math.round((displayWidth - SPLIT_HANDLE_WIDTH) / 2)
  const localWidth =
    localWidthPref === null ? defaultLocalWidth : clampLocalWidth(localWidthPref, displayWidth)
  localWidthRef.current = localWidth

  function resetLocalWidth(): void {
    setLocalWidthPref(null)
    try {
      localStorage.removeItem(LOCAL_WIDTH_KEY)
    } catch {
      // 本地存储不可用时无需清理
    }
  }
  const menuEntry = remoteMenu
    ? remote.entries.find((entry) => entry.name === remoteMenu.entryName) ?? null
    : null
  const menuTargets = menuEntry ? remoteTargets(menuEntry.name) : []
  const remoteEmpty = !sftpAvailable
    ? 'SFTP 不可用，仅终端模式。目录浏览需要目标机开启 sftp subsystem。'
    : !connected || !sessionId
      ? 'SSH 会话未连接，重连后可用。'
      : null

  return (
    <div ref={panel} className="flex min-h-0 shrink-0">
      <ResizeHandle
        label="SFTP 面板宽度"
        value={displayWidth}
        min={minWidth}
        max={maxWidth}
        reverse
        onDrag={dx => {
          const next = Math.min(maxWidth, clampWidth(displayWidth - dx, minWidth))
          if (localOpen) setExpandedWidth(next)
          else setWidth(next)
        }}
        onReset={() => localOpen ? setExpandedWidth(null) : setWidth(DEFAULT_WIDTH)}
      />
      <aside
        data-sftp-panel
        data-local-open={localOpen ? 'true' : 'false'}
        style={{ width: displayWidth }}
        className="@container/sftp flex min-h-0 flex-col border-l border-line bg-panel"
      >
        <div className="flex shrink-0 items-center gap-1.5 border-b border-line px-2.5 py-2">
          <span className="flex shrink-0 items-center gap-1.5 text-[12px] font-medium text-ink">
            <HardDrive size={13} className="text-brand" />
            SFTP
          </span>
          <span
            title="远程文件浏览 · 点击「本地目录」可展开双栏，拖拽或上传即可在远端与本地间传输"
            className="hidden min-w-0 flex-1 truncate text-[11px] text-muted @min-[520px]/sftp:inline"
          >
            远程文件
          </span>
          <div className="ml-auto flex shrink-0 items-center gap-1">
            <button
              type="button"
              data-sftp-toggle-local
              aria-pressed={localOpen}
              aria-label={localOpen ? '收起本地目录' : '本地目录'}
              onClick={() => { setExpandedWidth(null); setLocalOpen(open => !open) }}
              title={localOpen ? '隐藏本地文件目录' : '显示本地文件目录'}
              className={`btn h-6 px-1.5 text-[11px] ${localOpen ? 'btn-primary' : 'btn-secondary'}`}
            >
              <FolderOpen size={11} />
              <span className="hidden @min-[420px]/sftp:inline">
                {localOpen ? '收起本地' : '本地目录'}
              </span>
            </button>
            <button
              type="button"
              aria-label="上传文件"
              onClick={() => void handlePickUpload()}
              disabled={!canUpload || picking}
              title="选择本地文件上传到远程当前目录"
              className="btn btn-secondary h-6 px-1.5 text-[11px]"
            >
              <Upload size={11} />
              <span className="hidden @min-[420px]/sftp:inline">
                {picking ? '选择中…' : '上传文件'}
              </span>
            </button>
            <button
              type="button"
              aria-label="下载所选"
              title={'下载所选到 ' + (local.path || '本地目录')}
              disabled={!canDownload || !remoteSelected.size}
              className="btn btn-secondary h-6 px-1.5 text-[11px]"
              onClick={() => downloadRemoteTargets(remote.entries.filter(entry => remoteSelected.has(entry.name)))}
            >
              <Download size={11} />
              <span className="hidden @min-[520px]/sftp:inline">下载所选</span>
            </button>
            <button
              type="button"
              aria-label="新建目录"
              onClick={() => setMkdirOpen((open) => !open)}
              disabled={!canUpload || mkdirBusy}
              title="在远程当前目录新建文件夹"
              className="btn btn-secondary h-6 px-1.5 text-[11px]"
            >
              <FolderPlus size={11} />
              <span className="hidden @min-[420px]/sftp:inline">新建目录</span>
            </button>
          </div>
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
          {localOpen && (
            <>
            <section
              data-sftp-local-pane
              style={{ width: localWidth }}
              className="flex min-h-0 min-w-0 shrink-0 flex-col"
            >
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
                  <div
                    key={entry.name}
                    role="button"
                    tabIndex={0}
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
                    onKeyDown={(event) => {
                      if (event.key === 'Enter' || event.key === ' ') {
                        event.preventDefault()
                        toggleSelection(setLocalSelected, entry.name, event.ctrlKey || event.metaKey)
                      }
                    }}
                    title={`${joinLocalPath(local.path, entry.name)}${
                      entry.modifiedAt ? `\n修改时间：${formatTime(entry.modifiedAt)}` : ''
                    }`}
                    className={`flex w-full cursor-pointer select-none items-center gap-1.5 rounded-md px-1.5 py-1 text-left transition-colors outline-none focus-visible:ring-1 focus-visible:ring-brand/50 ${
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
                  </div>
                )
              })}
                {!local.loading && !local.error && local.entries.length === 0 && (
                  <p className="px-2 py-6 text-center text-[12px] text-muted">空目录</p>
                )}
              </div>
            </section>
            <ResizeHandle
              label="本地/远程分栏宽度"
              value={localWidth}
              min={LOCAL_MIN_WIDTH}
              max={maxLocalWidth}
              onDrag={(dx) =>
                setLocalWidthPref(clampLocalWidth(localWidthRef.current + dx, displayWidth))
              }
              onReset={resetLocalWidth}
            />
            </>
          )}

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
                placeholder="/"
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
                    <div
                      key={entry.name}
                      role="button"
                      tabIndex={0}
                      data-sftp-remote-entry={entry.name}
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
                      onContextMenu={(event) => openRemoteContextMenu(event, entry)}
                      onAuxClick={(event) => {
                        if (event.button !== 1) return
                        event.preventDefault()
                        insertRemotePathsToTerminal(remoteTargets(entry.name))
                      }}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter' || event.key === ' ') {
                          event.preventDefault()
                          toggleSelection(
                            setRemoteSelected,
                            entry.name,
                            event.ctrlKey || event.metaKey
                          )
                        }
                      }}
                      title={`${joinRemotePath(remote.path, entry.name)}${
                        entry.modifiedAt ? `\n修改时间：${formatTime(entry.modifiedAt)}` : ''
                      }`}
                      className={`flex w-full cursor-pointer select-none items-center gap-1.5 rounded-md px-1.5 py-1 text-left transition-colors outline-none focus-visible:ring-1 focus-visible:ring-brand/50 ${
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
                    </div>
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

        {remoteMenu &&
          menuEntry &&
          createPortal(
            <div
              data-sftp-menu
              role="menu"
              aria-label="远程条目操作"
              style={{
                left: Math.max(8, Math.min(remoteMenu.x, window.innerWidth - 228)),
                top: Math.max(8, Math.min(remoteMenu.y, window.innerHeight - 312))
              }}
              onContextMenu={(event) => event.preventDefault()}
              className="fixed z-[90] w-[220px] rounded-xl border border-line bg-panel p-1 shadow-[var(--app-shadow-pop)]"
            >
              <ContextMenuItem
                icon={<FolderOpen size={13} />}
                label="打开"
                disabled={menuTargets.length !== 1}
                onClick={() => void openRemoteEntry(menuTargets[0])}
              />
              <ContextMenuItem
                icon={<Download size={13} />}
                label="下载"
                disabled={!canDownload || menuTargets.length === 0}
                onClick={() => downloadRemoteTargets(menuTargets)}
              />
              <ContextMenuItem
                icon={<Trash2 size={13} />}
                label="删除"
                danger
                disabled={!sessionId || menuTargets.length === 0}
                onClick={() => requestDeleteRemote(menuTargets)}
              />
              <ContextMenuItem
                icon={<Pencil size={13} />}
                label="重命名"
                disabled={menuTargets.length !== 1}
                onClick={() => requestRenameRemote(menuTargets[0])}
              />
              <div className="my-1 border-t border-line" />
              <ContextMenuItem
                icon={<Copy size={13} />}
                label="复制文件路径"
                disabled={menuTargets.length === 0}
                onClick={() => void copyRemotePaths(menuTargets)}
              />
              <ContextMenuItem
                icon={<Terminal size={13} />}
                label="路径写入终端"
                hint="中键"
                disabled={!onInsertTerminal || menuTargets.length === 0}
                onClick={() => insertRemotePathsToTerminal(menuTargets)}
              />
              <div className="my-1 border-t border-line" />
              <ContextMenuItem
                icon={<Info size={13} />}
                label="属性"
                disabled={menuTargets.length !== 1}
                onClick={() => void requestPropertiesRemote(menuTargets[0])}
              />
              <ContextMenuItem
                icon={<Lock size={13} />}
                label="权限"
                disabled={menuTargets.length !== 1}
                onClick={() => void requestPermissionsRemote(menuTargets[0])}
              />
            </div>,
            document.body
          )}

        {remoteDialog &&
          createPortal(
            <div
              className="dialog-backdrop"
              onMouseDown={(event) => {
                if (event.target !== event.currentTarget) return
                if (remoteDialog.kind === 'delete' && remoteDialog.busy) return
                if (remoteDialog.kind === 'rename' && remoteDialog.busy) return
                if (remoteDialog.kind === 'permissions' && remoteDialog.saving) return
                setRemoteDialog(null)
              }}
            >
              <div
                data-sftp-dialog={remoteDialog.kind}
                role="dialog"
                aria-modal="true"
                className="w-full max-w-[460px] overflow-hidden rounded-2xl border border-line bg-panel shadow-[var(--app-shadow-pop)]"
              >
                {remoteDialog.kind === 'delete' && (
                  <>
                    <div className="flex items-center gap-2.5 border-b border-line px-4 py-3">
                      <span className="grid h-8 w-8 shrink-0 place-items-center rounded-xl bg-danger/10 text-danger">
                        <Trash2 size={15} />
                      </span>
                      <h3 className="min-w-0 flex-1 text-[13px] font-semibold text-ink">
                        删除远程条目
                      </h3>
                      <button
                        type="button"
                        onClick={() => setRemoteDialog(null)}
                        disabled={remoteDialog.busy}
                        aria-label="关闭"
                        className="icon-btn h-6 w-6"
                      >
                        <X size={13} />
                      </button>
                    </div>
                    <div className="space-y-2 px-4 py-3">
                      <p className="text-[12px] leading-5 text-muted">
                        确定永久删除以下 {remoteDialog.entries.length} 项？目录将递归删除，操作不可恢复。
                      </p>
                      <div className="max-h-36 space-y-0.5 overflow-y-auto rounded-lg border border-line bg-panel-soft/30 p-1.5 font-mono text-[11px] text-ink">
                        {remoteDialog.entries.map((entry) => (
                          <p key={entry.name} className="truncate" title={entry.name}>
                            {entry.type === 'dir' ? `${entry.name}/` : entry.name}
                          </p>
                        ))}
                      </div>
                      {remoteDialog.error && (
                        <p className="text-[12px] text-danger">{remoteDialog.error}</p>
                      )}
                    </div>
                    <div className="flex justify-end gap-1.5 border-t border-line px-4 py-2.5">
                      <button
                        type="button"
                        onClick={() => setRemoteDialog(null)}
                        disabled={remoteDialog.busy}
                        className="btn btn-secondary h-7 px-2.5 text-[12px]"
                      >
                        取消
                      </button>
                      <button
                        type="button"
                        onClick={() => void confirmDeleteRemote()}
                        disabled={remoteDialog.busy}
                        className="btn btn-danger h-7 px-2.5 text-[12px]"
                      >
                        {remoteDialog.busy ? '删除中…' : '确认删除'}
                      </button>
                    </div>
                  </>
                )}

                {remoteDialog.kind === 'rename' && (
                  <>
                    <div className="flex items-center gap-2.5 border-b border-line px-4 py-3">
                      <span className="grid h-8 w-8 shrink-0 place-items-center rounded-xl bg-brand-soft text-brand">
                        <Pencil size={15} />
                      </span>
                      <h3 className="min-w-0 flex-1 text-[13px] font-semibold text-ink">
                        重命名远程条目
                      </h3>
                      <button
                        type="button"
                        onClick={() => setRemoteDialog(null)}
                        disabled={remoteDialog.busy}
                        aria-label="关闭"
                        className="icon-btn h-6 w-6"
                      >
                        <X size={13} />
                      </button>
                    </div>
                    <div className="space-y-2 px-4 py-3">
                      <p className="truncate font-mono text-[11px] text-muted" title={remoteDialog.entry.name}>
                        当前名称：{remoteDialog.entry.name}
                      </p>
                      <input
                        value={remoteDialog.value}
                        onChange={(event) =>
                          setRemoteDialog((prev) =>
                            prev && prev.kind === 'rename'
                              ? { ...prev, value: event.target.value, error: null }
                              : prev
                          )
                        }
                        onKeyDown={(event) => {
                          if (event.key === 'Enter') void confirmRenameRemote()
                        }}
                        disabled={remoteDialog.busy}
                        autoFocus
                        spellCheck={false}
                        aria-label="新名称"
                        className="field h-8 w-full font-mono text-[12px]"
                      />
                      {remoteDialog.error && (
                        <p className="text-[12px] text-danger">{remoteDialog.error}</p>
                      )}
                    </div>
                    <div className="flex justify-end gap-1.5 border-t border-line px-4 py-2.5">
                      <button
                        type="button"
                        onClick={() => setRemoteDialog(null)}
                        disabled={remoteDialog.busy}
                        className="btn btn-secondary h-7 px-2.5 text-[12px]"
                      >
                        取消
                      </button>
                      <button
                        type="button"
                        onClick={() => void confirmRenameRemote()}
                        disabled={remoteDialog.busy || !remoteDialog.value.trim()}
                        className="btn btn-primary h-7 px-2.5 text-[12px]"
                      >
                        {remoteDialog.busy ? '重命名中…' : '重命名'}
                      </button>
                    </div>
                  </>
                )}

                {remoteDialog.kind === 'properties' && (
                  <>
                    <div className="flex items-center gap-2.5 border-b border-line px-4 py-3">
                      <span className="grid h-8 w-8 shrink-0 place-items-center rounded-xl bg-brand-soft text-brand">
                        <Info size={15} />
                      </span>
                      <h3 className="min-w-0 flex-1 truncate text-[13px] font-semibold text-ink">
                        属性 · {remoteDialog.entry.name}
                      </h3>
                      <button
                        type="button"
                        onClick={() => setRemoteDialog(null)}
                        aria-label="关闭"
                        className="icon-btn h-6 w-6"
                      >
                        <X size={13} />
                      </button>
                    </div>
                    <div className="space-y-1.5 px-4 py-3">
                      {remoteDialog.loading && (
                        <p className="py-4 text-center text-[12px] text-muted">正在读取属性…</p>
                      )}
                      {remoteDialog.error && (
                        <p className="text-[12px] text-danger">{remoteDialog.error}</p>
                      )}
                      {remoteDialog.stat &&
                        [
                          ['名称', remoteDialog.stat.name],
                          ['完整路径', remoteDialog.stat.path],
                          ['类型', entryTypeLabel(remoteDialog.stat)],
                          [
                            '大小',
                            `${formatSize(remoteDialog.stat.size)}（${remoteDialog.stat.size} 字节）`
                          ],
                          [
                            '修改时间',
                            remoteDialog.stat.modifiedAt
                              ? formatTime(remoteDialog.stat.modifiedAt)
                              : '—'
                          ],
                          [
                            '访问时间',
                            remoteDialog.stat.accessedAt
                              ? formatTime(remoteDialog.stat.accessedAt)
                              : '—'
                          ],
                          ['权限', formatPermission(remoteDialog.stat.mode)],
                          ['用户 / 组', `${remoteDialog.stat.uid} / ${remoteDialog.stat.gid}`],
                          ...(remoteDialog.stat.linkTarget
                            ? [['链接目标', remoteDialog.stat.linkTarget]]
                            : [])
                        ].map(([label, value]) => (
                          <div key={label} className="flex gap-3 text-[12px]">
                            <span className="w-16 shrink-0 text-muted">{label}</span>
                            <span
                              className={`min-w-0 flex-1 break-all text-ink ${
                                label === '完整路径' || label === '名称' || label === '链接目标'
                                  ? 'font-mono text-[11px]'
                                  : ''
                              }`}
                            >
                              {value}
                            </span>
                          </div>
                        ))}
                    </div>
                    <div className="flex justify-end border-t border-line px-4 py-2.5">
                      <button
                        type="button"
                        onClick={() => setRemoteDialog(null)}
                        className="btn btn-secondary h-7 px-2.5 text-[12px]"
                      >
                        关闭
                      </button>
                    </div>
                  </>
                )}

                {remoteDialog.kind === 'permissions' && (
                  <>
                    <div className="flex items-center gap-2.5 border-b border-line px-4 py-3">
                      <span className="grid h-8 w-8 shrink-0 place-items-center rounded-xl bg-brand-soft text-brand">
                        <Lock size={15} />
                      </span>
                      <h3 className="min-w-0 flex-1 truncate text-[13px] font-semibold text-ink">
                        权限 · {remoteDialog.entry.name}
                      </h3>
                      <button
                        type="button"
                        onClick={() => setRemoteDialog(null)}
                        disabled={remoteDialog.saving}
                        aria-label="关闭"
                        className="icon-btn h-6 w-6"
                      >
                        <X size={13} />
                      </button>
                    </div>
                    <div className="space-y-2.5 px-4 py-3">
                      {remoteDialog.loading && (
                        <p className="py-4 text-center text-[12px] text-muted">正在读取权限…</p>
                      )}
                      {remoteDialog.error && (
                        <p className="text-[12px] text-danger">{remoteDialog.error}</p>
                      )}
                      {!remoteDialog.loading && (
                        <>
                          <p className="truncate font-mono text-[11px] text-muted" title={remoteDialog.entry.name}>
                            {joinRemotePath(remote.path, remoteDialog.entry.name)}
                          </p>
                          <div className="space-y-1.5 rounded-lg border border-line bg-panel-soft/30 p-2.5">
                            {PERMISSION_GROUPS.map((group) => (
                              <div key={group.label} className="flex items-center gap-3">
                                <span className="w-12 shrink-0 text-[12px] text-muted">
                                  {group.label}
                                </span>
                                {[
                                  { label: '读', offset: 2 },
                                  { label: '写', offset: 1 },
                                  { label: '执行', offset: 0 }
                                ].map((bit) => (
                                  <label
                                    key={bit.offset}
                                    className="flex cursor-pointer items-center gap-1 text-[12px] text-ink"
                                  >
                                    <input
                                      type="checkbox"
                                      checked={
                                        (remoteDialog.mode & (1 << (group.shift + bit.offset))) !== 0
                                      }
                                      disabled={remoteDialog.saving}
                                      onChange={(event) => {
                                        setRemoteDialog((prev) => {
                                          if (!prev || prev.kind !== 'permissions') return prev
                                          const next = togglePermission(
                                            prev.mode,
                                            prev.modeText,
                                            group.shift,
                                            bit.offset,
                                            event.target.checked
                                          )
                                          return { ...prev, ...next, error: null }
                                        })
                                      }}
                                      className="h-3.5 w-3.5 accent-brand"
                                    />
                                    {bit.label}
                                  </label>
                                ))}
                              </div>
                            ))}
                          </div>
                          <div className="flex items-center gap-2">
                            <label htmlFor="sftp-permission-mode" className="text-[12px] text-muted">
                              八进制权限
                            </label>
                            <input
                              id="sftp-permission-mode"
                              value={remoteDialog.modeText}
                              onChange={(event) => {
                                const text = event.target.value.replace(/[^0-7]/g, '').slice(0, 4)
                                setRemoteDialog((prev) => {
                                  if (!prev || prev.kind !== 'permissions') return prev
                                  const parsed = parsePermissionText(text)
                                  return {
                                    ...prev,
                                    modeText: text,
                                    ...(parsed !== null ? { mode: parsed } : {}),
                                    error: null
                                  }
                                })
                              }}
                              disabled={remoteDialog.saving}
                              spellCheck={false}
                              inputMode="numeric"
                              aria-label="八进制权限"
                              className="field h-7 w-20 font-mono text-[12px]"
                            />
                            <span className="text-[11px] text-muted">如 644、755、600</span>
                          </div>
                        </>
                      )}
                    </div>
                    <div className="flex justify-end gap-1.5 border-t border-line px-4 py-2.5">
                      <button
                        type="button"
                        onClick={() => setRemoteDialog(null)}
                        disabled={remoteDialog.saving}
                        className="btn btn-secondary h-7 px-2.5 text-[12px]"
                      >
                        取消
                      </button>
                      <button
                        type="button"
                        onClick={() => void confirmPermissionsRemote()}
                        disabled={remoteDialog.loading || remoteDialog.saving}
                        className="btn btn-primary h-7 px-2.5 text-[12px]"
                      >
                        {remoteDialog.saving ? '保存中…' : '保存权限'}
                      </button>
                    </div>
                  </>
                )}
              </div>
            </div>,
            document.body
          )}

        <footer className="flex h-7 shrink-0 items-center gap-2 border-t border-line px-2.5 text-[11px] text-muted">
          <span
            className={`min-w-0 flex-1 truncate ${
              notice?.danger ? 'text-danger' : notice ? 'text-brand' : ''
            }`}
            title={notice?.text}
          >
            {notice?.text ?? (localOpen ? '拖拽文件或文件夹到另一栏即可传输' : '点击「本地目录」显示本机文件 · 拖拽或上传即可在远端与本地间传输')}
          </span>
          {local.truncated && <span className="shrink-0">本地仅显示前 1000 项</span>}
        </footer>
      </aside>
    </div>
  )
}
