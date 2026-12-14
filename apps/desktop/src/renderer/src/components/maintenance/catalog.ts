import {
  Activity, ArchiveRestore, BadgeCheck, Database, FileDiff, FileKey, GitPullRequestArrow,
  HardDrive, KeyRound, Network, Server, Waypoints, type LucideIcon
} from 'lucide-react'
import type { MaintenanceKind } from '@shared/maintenance'

export type Task = Exclude<MaintenanceKind, 'verify'>
interface Entry {
  title: string
  icon: LucideIcon
  action: string
  note: string
  example?: unknown
}

export const TASKS: Record<MaintenanceKind, Entry> = {
  database: {
    title: '数据库维护', icon: Database, action: '采集指标',
    note: '读取连接压力、锁、长事务、慢查询、表容量和复制指标。Redis 检查内存与复制状态。再次采样可对比同一连接版本的上次记录。'
  },
  connectivity: {
    title: '连接诊断', icon: Network, action: '测试已保存连接',
    note: '从当前桌面端使用已有连接测试，区分域名、连接、握手与权限问题。不会修改配置。'
  },
  capacity: {
    title: '容量趋势', icon: HardDrive, action: '采样本机磁盘',
    note: '读取工作台数据所在磁盘。两次采样须间隔至少一小时，趋势按日均净增长估算。'
  },
  drift: {
    title: '配置偏移', icon: FileDiff, action: '选择基线与实例',
    note: '先选一份 JSON 对象基线，再选 1～8 份实例配置。只记录文件名与字段路径，不记录值。键名请勿包含敏感内容。每份上限 256 KiB。'
  },
  restore: {
    title: '恢复演练', icon: ArchiveRestore, action: '选择备份',
    note: '恢复独立 SQLite 快照到临时隔离目录，校验 SHA-256、结构与外键，完成后清除副本。支持不超过 256 MiB 的非 WAL 文件。'
  },
  failover: {
    title: '容灾演练', icon: Waypoints, action: '选择主备快照',
    note: '依次选择两份独立的非 WAL SQLite 快照，每份最多 256 MiB。字节一致时切换到隔离副本执行只读校验，实际业务入口保持不变。'
  },
  provision: {
    title: '隔离测试库', icon: Server, action: '从模板创建',
    note: '从非 WAL SQLite 快照（≤ 256 MiB）创建本地明文副本。限 8 个，建议使用脱敏数据。可定位副本并在工作台中只读打开，到期后须手动回收。'
  },
  verify: {
    title: '测试库管理', icon: Activity, action: '', note: ''
  },
  certificates: {
    title: '证书到期', icon: BadgeCheck, action: '选择公开证书',
    note: '本地解析 PEM 证书的有效期和指纹，剩余不足 31 天时提醒。每份最多 256 KiB，一次最多 8 份。请勿选择私钥。'
  },
  ca: {
    title: '连接 CA 盘点', icon: FileKey, action: '读取已保存 CA',
    note: '离线检查 MySQL 和 PostgreSQL 本地 CA 配置的有效期。未发起网络连接，实际入口证书需要另行验证。'
  },
  accounts: {
    title: '账号评审', icon: KeyRound, action: '导入账号清单',
    note: '按 UTC 日期筛出离职、到期、闲置 90 天和高权限账号，标注服务依赖。仅接受脱敏 JSON，不执行回收。单文件最多 100 条、256 KiB。',
    example: [{ account: 'svc-order', departed: false, privileged: true, service: true,
      dependencies: ['orders'], lastUsed: '2026-06-10', expires: null }]
  },
  patches: {
    title: '升级评审', icon: GitPullRequestArrow, action: '导入版本清单',
    note: '按已核实公告的受影响版本列表精确匹配三段数字版本，按 test、canary、prod 顺序评审。离线分析，无自动安装。JSON 最多 100 条、256 KiB。',
    example: [{ instance: 'worker-01', product: 'sample', current: '1.0.0', affected: ['1.0.0'], fixed: '1.0.1',
      stage: 'test', published: '2026-01-01', source: 'https://example.org/advisories/1' }]
  }
}

export const GROUPS: { name: string; items: Task[] }[] = [
  { name: '运行检查', items: ['database', 'connectivity', 'capacity', 'drift'] },
  { name: '恢复与演练', items: ['restore', 'failover', 'provision'] },
  { name: '治理评审', items: ['certificates', 'ca', 'accounts', 'patches'] }
]
