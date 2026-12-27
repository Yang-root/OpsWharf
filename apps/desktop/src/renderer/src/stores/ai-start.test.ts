import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAiStore } from './ai.store'

vi.mock('../lib/ai-workspace', () => ({}))
vi.mock('./workspace.store', () => ({}))
vi.mock('./ui.store', () => ({}))
vi.mock('./connection.store', () => ({ useConnectionStore: { getState: () => ({ items: [] }) } }))

const status = vi.fn()
const start = vi.fn()
const onEvent = vi.fn()
const usage = vi.fn()
const models = vi.fn()

beforeEach(() => {
  status.mockReset()
  start.mockReset()
  onEvent.mockReset()
  usage.mockReset()
  models.mockReset()
  usage.mockResolvedValue(null)
  models.mockResolvedValue({ providers: [], active: null })
  vi.stubGlobal('window', { api: { ai: { status, start, onEvent, usage, models } } })
  useAiStore.setState({
    ...useAiStore.getInitialState(),
    status: null,
    starting: false,
    error: null,
    sessions: { agent: null, copilot: null },
    messages: { copilot: [], agent: [] }
  })
})

afterEach(() => vi.unstubAllGlobals())

it('启动初始化在已配置且未就绪时自动启动引擎并绑定会话', async () => {
  status
    .mockResolvedValueOnce({ state: 'stopped', configured: true, provider: 'deepseek-official', model: 'deepseek-flash' })
    .mockResolvedValueOnce({ state: 'ready', configured: true, provider: 'deepseek-official', model: 'deepseek-flash' })
  start.mockResolvedValueOnce({ sessionId: 'agent-1', copilotSessionId: 'copilot-1' })

  await useAiStore.getState().init()

  expect(onEvent).toHaveBeenCalledTimes(1)
  expect(start).toHaveBeenCalledTimes(1)
  expect(useAiStore.getState().sessions).toEqual({ agent: 'agent-1', copilot: 'copilot-1' })
  expect(useAiStore.getState().status?.state).toBe('ready')
})

it('已就绪且已有会话时不重复启动', async () => {
  useAiStore.setState({
    status: {
      state: 'ready',
      configured: true,
      provider: 'deepseek-official',
      model: 'deepseek-flash',
      imageInput: true,
      version: '0.2.3',
      error: null
    },
    sessions: { agent: 'agent-1', copilot: 'copilot-1' }
  })
  status.mockResolvedValueOnce({ state: 'ready', configured: true })

  await useAiStore.getState().init()

  expect(start).not.toHaveBeenCalled()
  expect(onEvent).not.toHaveBeenCalled()
})

it('未配置模型时不自动启动', async () => {
  status.mockResolvedValueOnce({ state: 'stopped', configured: false })
  await useAiStore.getState().init()
  expect(start).not.toHaveBeenCalled()
})

it('并发初始化共享同一次启动请求', async () => {
  let releaseStatus: (value: unknown) => void = () => {}
  const gate = new Promise((resolve) => {
    releaseStatus = resolve
  })
  status.mockImplementationOnce(() => gate)
  status.mockResolvedValue({ state: 'ready', configured: true })
  start.mockResolvedValue({ sessionId: 'agent-2', copilotSessionId: 'copilot-2' })

  const first = useAiStore.getState().init()
  const second = useAiStore.getState().init()
  releaseStatus({ state: 'stopped', configured: true })
  await Promise.all([first, second])

  expect(start).toHaveBeenCalledTimes(1)
  expect(useAiStore.getState().sessions).toEqual({ agent: 'agent-2', copilot: 'copilot-2' })
})
