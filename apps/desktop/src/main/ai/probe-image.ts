import { app } from 'electron'
import { AcpClient } from './acp-client'
import { findProvider, resolveActiveModel } from './model-settings'
import { buildLaunchConfig, ensureOpsProfile } from './profile'
import {
  readAiModelSettings,
  readConfiguredProviderKeys,
  readProviderApiKey
} from '../models/ai-model-settings.store'

/** 1x1 透明 PNG：只用于验证准入与能力，不含任何业务信息。 */
const PROBE_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

export interface ImageProbeResult {
  /** 是否可用图像输入 */
  ok: boolean
  /** 结论停在哪个阶段 */
  stage: 'credential' | 'initialize' | 'session' | 'prompt'
  message: string
  /** initialize 里 agent 声明的 promptCapabilities.image */
  imageCapability?: boolean
  /** profile 配置的模型名 */
  model?: string
  /** 是否真的发送了图片块 */
  sentImageBlock?: boolean
}

interface InitializeResult {
  agentCapabilities?: { promptCapabilities?: { image?: unknown } }
  agentInfo?: { name?: unknown; version?: unknown }
}

/**
 * 探测当前模型是否支持图像输入。
 *
 * 分两步，先便宜后昂贵：
 * 1. `initialize` 返回的 `promptCapabilities.image` 由 dsh 在握手时按 provider/model 解析，
 *    为 false 时发送图片块会被直接拒绝，因此不必花 token；
 * 2. 只有能力为 true 才真的发一次带 1x1 PNG 的 prompt，确认端到端可用。
 */
export async function probeImageInput(): Promise<ImageProbeResult> {
  const settings = await readAiModelSettings()
  const active = resolveActiveModel(settings)
  const provider = findProvider(settings, active.providerId)
  const apiKey = await readProviderApiKey(active.providerId)
  if (!apiKey) {
    return {
      ok: false,
      stage: 'credential',
      message: `尚未配置 ${provider?.label ?? active.providerId} 的模型密钥，无法探测`
    }
  }

  // 与正式启动一致：先把随包 profile 与模型生成段同步到 DSH_HOME，探针才测的是同一份配置
  await ensureOpsProfile(false, settings)
  const config = buildLaunchConfig(await readConfiguredProviderKeys(settings))
  const client = new AcpClient({
    ...config,
    onNotification: () => {},
    onRequest: () => null,
    onExit: () => {}
  })

  try {
    const init = (await client.request(
      'initialize',
      {
        protocolVersion: 1,
        clientCapabilities: {},
        clientInfo: { name: 'ops-agent-desktop', version: app.getVersion() }
      },
      60_000
    )) as InitializeResult

    const imageCapability = init?.agentCapabilities?.promptCapabilities?.image === true
    if (!imageCapability) {
      return {
        ok: false,
        stage: 'initialize',
        imageCapability: false,
        model: active.modelId,
        message: `握手阶段模型未声明图像输入能力（promptCapabilities.image=false）`
      }
    }

    const session = (await client.request(
      'session/new',
      { cwd: app.getPath('home'), mcpServers: [] },
      60_000
    )) as { sessionId?: unknown }
    const sessionId = typeof session?.sessionId === 'string' ? session.sessionId : ''
    if (!sessionId) {
      return {
        ok: false,
        stage: 'session',
        imageCapability,
        model: active.modelId,
        message: '会话创建失败，未返回 sessionId'
      }
    }

    await client.request(
      'session/prompt',
      {
        sessionId,
        prompt: [
          { type: 'text', text: '这张图片是什么颜色？只回答颜色，不要解释。' },
          { type: 'image', mimeType: 'image/png', data: PROBE_PNG_BASE64 }
        ]
      },
      120_000
    )

    return {
      ok: true,
      stage: 'prompt',
      imageCapability: true,
      model: active.modelId,
      sentImageBlock: true,
      message: '图片块被接受，模型侧已受理该 prompt'
    }
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    return {
      ok: false,
      stage: 'prompt',
      model: active.modelId,
      message: `${detail}${client.stderrTail(3) ? `｜stderr: ${client.stderrTail(3)}` : ''}`
    }
  } finally {
    await client.dispose()
  }
}
