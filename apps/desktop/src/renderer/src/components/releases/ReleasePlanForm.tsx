import { Loader2, Rocket } from 'lucide-react'
import type {
  ConnectionSummary,
  DeployHealthType,
  Environment,
  ReleaseApplication
} from '@shared/api'
import { ENV_LABEL, ENV_ORDER } from './releaseUtils'

const DEFAULT_COMPOSE = `services:
  app:
    image: nginx:\${IMAGE_TAG}
    restart: unless-stopped
    ports:
      - "8080:80"
`

export interface Draft {
  id: string | null
  name: string
  description: string
  env: Environment
  connectionId: string
  project: string
  composeContent: string
  envText: string
  artifactEnvKey: string
  healthType: DeployHealthType
  healthUrl: string
  healthWindowSec: string
  healthIntervalSec: string
  autoRollback: boolean
  webhookProd: boolean
  tagPatternsText: string
  registryUrl: string
  registryUsername: string
  registryPassword: string
  registryPull: boolean
  verifyImages: boolean
  migrationNote: string
  observationEnabled: boolean
  observationWindowSec: string
  observationIntervalSec: string
  observationHttpUrl: string
  observationMaxErrorRate: string
  observationMaxLatencyMs: string
  observationKeywordsText: string
}

export function parseEnvText(text: string): Array<{ key: string; value: string }> {
  const items: Array<{ key: string; value: string }> = []
  for (const raw of text.split('\n')) {
    const line = raw.trim()
    if (!line || line.startsWith('#')) continue
    const index = line.indexOf('=')
    const key = (index >= 0 ? line.slice(0, index) : line).trim()
    if (!key) continue
    items.push({ key, value: index >= 0 ? line.slice(index + 1) : '' })
  }
  return items
}

export function toDraft(app: ReleaseApplication | null): Draft {
  if (!app) {
    return {
      id: null,
      name: '',
      description: '',
      env: 'test',
      connectionId: '',
      project: '',
      composeContent: DEFAULT_COMPOSE,
      envText: '',
      artifactEnvKey: 'IMAGE_TAG',
      healthType: 'compose',
      healthUrl: '',
      healthWindowSec: '60',
      healthIntervalSec: '3',
      autoRollback: false,
      webhookProd: false,
      tagPatternsText: '',
      registryUrl: '',
      registryUsername: '',
      registryPassword: '',
      registryPull: false,
      verifyImages: false,
      migrationNote: '',
      observationEnabled: false,
      observationWindowSec: '300',
      observationIntervalSec: '15',
      observationHttpUrl: '',
      observationMaxErrorRate: '5',
      observationMaxLatencyMs: '2000',
      observationKeywordsText: 'ERROR, panic, Exception, OutOfMemory'
    }
  }
  return {
    id: app.id,
    name: app.name,
    description: app.description,
    env: app.env,
    connectionId: app.connectionId,
    project: app.project,
    composeContent: app.composeContent,
    envText: app.envVars.map((item) => `${item.key}=${item.value}`).join('\n'),
    artifactEnvKey: app.artifactEnvKey,
    healthType: app.health.type,
    healthUrl: app.health.url ?? '',
    healthWindowSec: String(Math.round(app.health.windowMs / 1000)),
    healthIntervalSec: String(Math.round(app.health.intervalMs / 1000)),
    autoRollback: app.autoRollback === true,
    webhookProd: app.webhookProd === true,
    tagPatternsText: app.tagPatterns.join(', '),
    registryUrl: app.registry?.url ?? '',
    registryUsername: app.registry?.username ?? '',
    registryPassword: '',
    registryPull: app.registry?.pull === true,
    verifyImages: app.verifyImages === true,
    migrationNote: app.migrationNote ?? '',
    observationEnabled: app.observation?.enabled === true,
    observationWindowSec: String(app.observation?.windowSec ?? 300),
    observationIntervalSec: String(app.observation?.intervalSec ?? 15),
    observationHttpUrl: app.observation?.httpUrl ?? '',
    observationMaxErrorRate: String(app.observation?.maxErrorRatePercent ?? 5),
    observationMaxLatencyMs: String(app.observation?.maxLatencyMs ?? 2000),
    observationKeywordsText: (app.observation?.errorKeywords ?? []).join(', ')
  }
}

export function splitPatterns(text: string): string[] {
  return text
    .split(/[,，\n]/)
    .map((item) => item.trim())
    .filter(Boolean)
}

interface ReleasePlanFormProps {
  draft: Draft
  connections: ConnectionSummary[]
  hasRegistrySecret: boolean
  busy: string | null
  onChange: (updater: (draft: Draft) => Draft) => void
  onSave: () => void
  onCancel: () => void
}

export function ReleasePlanForm({
  draft,
  connections,
  hasRegistrySecret,
  busy,
  onChange,
  onSave,
  onCancel
}: ReleasePlanFormProps) {
  const draftConnections = connections.filter((item) => item.env === draft.env)

  const setDraftEnv = (env: Environment): void => {
    onChange((current) => {
      const candidates = connections.filter((item) => item.env === env)
      const connectionId = candidates.some((item) => item.id === current.connectionId)
        ? current.connectionId
        : (candidates[0]?.id ?? '')
      return { ...current, env, connectionId }
    })
  }

  return (
    <section className="rounded-2xl border border-line bg-panel shadow-[var(--app-shadow-card)] p-4">
      <div className="flex items-center gap-2">
        <Rocket size={14} className="text-brand" />
        <h2 className="text-[13px] font-semibold text-ink">
          {draft.id ? '编辑发布应用' : '新建发布应用'}
        </h2>
        <button
          type="button"
          onClick={onCancel}
          className="btn btn-ghost ml-auto h-7 px-2 text-[12px]"
        >
          取消
        </button>
      </div>

      <div className="mt-3 grid grid-cols-[110px_1fr] items-center gap-x-3 gap-y-2 text-[12px]">
        <span className="text-muted">名称 *</span>
        <input
          value={draft.name}
          onChange={(event) =>
            onChange((current) => ({ ...current, name: event.target.value }))
          }
          placeholder="如 订单服务"
          className="h-7 rounded border border-line bg-panel px-2"
          aria-label="应用名称"
        />
        <span className="text-muted">说明</span>
        <input
          value={draft.description}
          onChange={(event) =>
            onChange((current) => ({ ...current, description: event.target.value }))
          }
          className="h-7 rounded border border-line bg-panel px-2"
          aria-label="应用说明"
        />
        <span className="text-muted">环境 *</span>
        <select
          value={draft.env}
          onChange={(event) => setDraftEnv(event.target.value as Environment)}
          className="h-7 rounded border border-line bg-panel px-2"
          aria-label="应用环境"
        >
          {ENV_ORDER.map((env) => (
            <option key={env} value={env}>
              {ENV_LABEL[env]}
            </option>
          ))}
        </select>
        <span className="text-muted">SSH 连接 *</span>
        <select
          value={draft.connectionId}
          onChange={(event) =>
            onChange((current) => ({ ...current, connectionId: event.target.value }))
          }
          className="h-7 rounded border border-line bg-panel px-2"
          aria-label="SSH 连接"
        >
          <option value="">请选择</option>
          {draftConnections.map((item) => (
            <option key={item.id} value={item.id}>
              {item.name}（{ENV_LABEL[item.env]}）
            </option>
          ))}
        </select>
        <span className="text-muted">Compose 项目 *</span>
        <input
          value={draft.project}
          onChange={(event) =>
            onChange((current) => ({ ...current, project: event.target.value }))
          }
          placeholder="如 order-service"
          className="h-7 rounded border border-line bg-panel px-2"
          aria-label="Compose 项目"
        />
        <span className="text-muted">制品变量</span>
        <input
          value={draft.artifactEnvKey}
          onChange={(event) =>
            onChange((current) => ({ ...current, artifactEnvKey: event.target.value }))
          }
          placeholder="IMAGE_TAG"
          className="h-7 rounded border border-line bg-panel px-2"
          aria-label="制品环境变量名"
        />
        <span className="text-muted">环境变量</span>
        <textarea
          value={draft.envText}
          onChange={(event) =>
            onChange((current) => ({ ...current, envText: event.target.value }))
          }
          placeholder={'每行一个 KEY=VALUE；发布时自动注入制品变量'}
          className="h-20 w-full rounded border border-line bg-panel px-2 py-1 font-mono text-[12px]"
          aria-label="环境变量"
        />
        <span className="text-muted">健康检查</span>
        <div className="flex items-center gap-2">
          <select
            value={draft.healthType}
            onChange={(event) =>
              onChange((current) => ({
                ...current,
                healthType: event.target.value as DeployHealthType
              }))
            }
            className="h-7 rounded border border-line bg-panel px-2"
            aria-label="健康检查类型"
          >
            <option value="compose">Compose 服务状态</option>
            <option value="http">HTTP 探测</option>
          </select>
          {draft.healthType === 'http' && (
            <input
              value={draft.healthUrl}
              onChange={(event) =>
                onChange((current) => ({ ...current, healthUrl: event.target.value }))
              }
              placeholder="http://127.0.0.1:8080/health"
              className="h-7 min-w-0 flex-1 rounded border border-line bg-panel px-2"
              aria-label="健康检查 URL"
            />
          )}
        </div>
        <span className="text-muted">观察窗口 / 间隔</span>
        <div className="flex items-center gap-2">
          <input
            value={draft.healthWindowSec}
            onChange={(event) =>
              onChange((current) => ({ ...current, healthWindowSec: event.target.value }))
            }
            className="h-7 w-20 rounded border border-line bg-panel px-2"
            aria-label="健康观察窗口秒"
          />
          <span className="text-muted">秒 /</span>
          <input
            value={draft.healthIntervalSec}
            onChange={(event) =>
              onChange((current) => ({ ...current, healthIntervalSec: event.target.value }))
            }
            className="h-7 w-20 rounded border border-line bg-panel px-2"
            aria-label="健康轮询间隔秒"
          />
          <span className="text-muted">秒</span>
        </div>
        <span className="self-start pt-1 text-muted">Compose 内容 *</span>
        <textarea
          value={draft.composeContent}
          onChange={(event) =>
            onChange((current) => ({ ...current, composeContent: event.target.value }))
          }
          className="h-44 w-full rounded border border-line bg-panel px-2 py-1 font-mono text-[12px]"
          aria-label="Compose 内容"
        />
        <span className="self-start pt-1 text-muted">发布治理</span>
        <div className="flex flex-col gap-1 text-[12px]">
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={draft.autoRollback}
              onChange={(event) =>
                onChange((current) => ({ ...current, autoRollback: event.target.checked }))
              }
              aria-label="失败自动回滚"
            />
            <span>发布失败时自动回滚到上一成功版本</span>
          </label>
          {draft.env === 'prod' && (
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={draft.webhookProd}
                onChange={(event) =>
                  onChange((current) => ({ ...current, webhookProd: event.target.checked }))
                }
                aria-label="允许 Webhook 生产发布"
              />
              <span>允许 CI/CD Webhook 触发生产发布</span>
            </label>
          )}
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={draft.verifyImages}
              onChange={(event) =>
                onChange((current) => ({ ...current, verifyImages: event.target.checked }))
              }
              aria-label="发布前校验镜像"
            />
            <span>发布前校验镜像存在与 digest，执行前再次比对</span>
          </label>
        </div>
        <span className="self-start pt-1 text-muted">制品策略</span>
        <div className="flex flex-col gap-1.5 text-[12px]">
          <input
            value={draft.tagPatternsText}
            onChange={(event) =>
              onChange((current) => ({ ...current, tagPatternsText: event.target.value }))
            }
            placeholder="tag 白名单 glob，逗号分隔，如 v*、release-?；留空不限制"
            className="h-7 rounded border border-line bg-panel px-2"
            aria-label="镜像 tag 白名单"
          />
          <div className="grid grid-cols-[120px_1fr_1fr] items-center gap-1.5">
            <input
              value={draft.registryUrl}
              onChange={(event) =>
                onChange((current) => ({ ...current, registryUrl: event.target.value }))
              }
              placeholder="仓库地址（可选）"
              className="h-7 rounded border border-line bg-panel px-2"
              aria-label="镜像仓库地址"
            />
            <input
              value={draft.registryUsername}
              onChange={(event) =>
                onChange((current) => ({ ...current, registryUsername: event.target.value }))
              }
              placeholder="仓库用户名"
              className="h-7 rounded border border-line bg-panel px-2"
              aria-label="镜像仓库用户名"
            />
            <input
              type="password"
              value={draft.registryPassword}
              onChange={(event) =>
                onChange((current) => ({ ...current, registryPassword: event.target.value }))
              }
              placeholder={
                draft.id ? '仓库密码（留空保持已保存）' : '仓库密码（仅写入）'
              }
              className="h-7 rounded border border-line bg-panel px-2"
              aria-label="镜像仓库密码"
            />
          </div>
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={draft.registryPull}
              onChange={(event) =>
                onChange((current) => ({ ...current, registryPull: event.target.checked }))
              }
              aria-label="发布前自动拉取镜像"
            />
            <span className="text-muted">
              开启制品校验时，缺失镜像先从仓库登录并拉取
              {draft.id && hasRegistrySecret ? '（已保存密码）' : ''}
            </span>
          </label>
        </div>
        <span className="self-start pt-1 text-muted">迁移步骤</span>
        <textarea
          value={draft.migrationNote}
          onChange={(event) =>
            onChange((current) => ({ ...current, migrationNote: event.target.value }))
          }
          placeholder="登记需要人工确认的迁移/回滚步骤；留空表示无需迁移"
          className="h-16 w-full rounded border border-line bg-panel px-2 py-1 text-[12px]"
          aria-label="迁移步骤说明"
        />
        <span className="self-start pt-1 text-muted">发布后观察</span>
        <div className="flex flex-col gap-1.5 text-[12px]">
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={draft.observationEnabled}
              onChange={(event) =>
                onChange((current) => ({ ...current, observationEnabled: event.target.checked }))
              }
              aria-label="启用发布后观察"
            />
            <span>发布成功后观察容器、HTTP 成功率/延迟与错误日志关键字</span>
          </label>
          {draft.observationEnabled && (
            <>
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-muted">窗口</span>
                <input
                  value={draft.observationWindowSec}
                  onChange={(event) =>
                    onChange((current) => ({
                      ...current,
                      observationWindowSec: event.target.value
                    }))
                  }
                  className="h-7 w-20 rounded border border-line bg-panel px-2"
                  aria-label="观察窗口秒"
                />
                <span className="text-muted">秒 / 间隔</span>
                <input
                  value={draft.observationIntervalSec}
                  onChange={(event) =>
                    onChange((current) => ({
                      ...current,
                      observationIntervalSec: event.target.value
                    }))
                  }
                  className="h-7 w-16 rounded border border-line bg-panel px-2"
                  aria-label="观察间隔秒"
                />
                <span className="text-muted">秒</span>
              </div>
              <input
                value={draft.observationHttpUrl}
                onChange={(event) =>
                  onChange((current) => ({
                    ...current,
                    observationHttpUrl: event.target.value
                  }))
                }
                placeholder="HTTP 观察地址（留空使用健康检查 URL）"
                className="h-7 rounded border border-line bg-panel px-2"
                aria-label="观察 HTTP 地址"
              />
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-muted">错误率上限</span>
                <input
                  value={draft.observationMaxErrorRate}
                  onChange={(event) =>
                    onChange((current) => ({
                      ...current,
                      observationMaxErrorRate: event.target.value
                    }))
                  }
                  className="h-7 w-16 rounded border border-line bg-panel px-2"
                  aria-label="观察错误率上限"
                />
                <span className="text-muted">% / 平均延迟上限</span>
                <input
                  value={draft.observationMaxLatencyMs}
                  onChange={(event) =>
                    onChange((current) => ({
                      ...current,
                      observationMaxLatencyMs: event.target.value
                    }))
                  }
                  className="h-7 w-20 rounded border border-line bg-panel px-2"
                  aria-label="观察延迟上限"
                />
                <span className="text-muted">ms</span>
              </div>
              <input
                value={draft.observationKeywordsText}
                onChange={(event) =>
                  onChange((current) => ({
                    ...current,
                    observationKeywordsText: event.target.value
                  }))
                }
                placeholder="错误日志关键字，逗号分隔"
                className="h-7 rounded border border-line bg-panel px-2"
                aria-label="错误日志关键字"
              />
            </>
          )}
        </div>
      </div>

      <div className="mt-3 flex items-center gap-2">
        <button
          type="button"
          onClick={onSave}
          disabled={busy !== null}
          className="btn btn-primary h-7 px-3 text-[12px]"
        >
          {busy === 'save' ? <Loader2 size={12} className="animate-spin" /> : null}
          保存应用
        </button>
        <span className="text-[11px] text-muted">
          保存时会校验连接、Compose 内容与环境变量；制品变量在发布时注入镜像 tag。
        </span>
      </div>
    </section>
  )
}
