import { learningOverview, changeLearning, setAutoLearning, autoLearnPending } from '../services/learning.service'
import type { IpcMain } from 'electron'
import type {
  AgentTaskApproveInput,
  AgentTaskCancelInput,
  AgentTaskEventsInput,
  AgentTaskListInput,
  AgentTaskQueryInput,
  AgentTaskRetryInput,
  AgentTaskTakeoverInput
} from '../../shared/api'
import { agentTaskService } from '../services/agent-task.service'

/** Agent 任务查询、审批、取消、重试与人工接管入口；入参由服务统一校验。 */
export function registerAgentTaskController(ipc: IpcMain): void {
  ipc.handle('learning:overview', () => learningOverview())
  ipc.handle('learning:change', (_event,input:import('../../shared/api').LearningChange) => changeLearning(input))
  ipc.handle('learning:setAuto', (_event,enabled:unknown) => setAutoLearning(enabled))
  // 启动后后台处理关闭自动学习期间或升级前留下的草稿；失败不打断启动
  if (typeof setImmediate === 'function') setImmediate(() => void autoLearnPending())
  ipc.handle('agentTask:list', (_event, input?: AgentTaskListInput) => agentTaskService.list(input))
  ipc.handle('agentTask:get', (_event, input: AgentTaskQueryInput) => agentTaskService.get(input))
  ipc.handle('agentTask:background', (_event, input: AgentTaskQueryInput) => agentTaskService.background(input))
  ipc.handle('agentTask:events', (_event, input: AgentTaskEventsInput) =>
    agentTaskService.events(input)
  )
  ipc.handle('agentTask:cancel', (_event, input: AgentTaskCancelInput) =>
    agentTaskService.cancel(input)
  )
  ipc.handle('agentTask:approve', (_event, input: AgentTaskApproveInput) =>
    agentTaskService.approve(input)
  )
  ipc.handle('agentTask:retryStep', (_event, input: AgentTaskRetryInput) =>
    agentTaskService.retryStep(input)
  )
  ipc.handle('agentTask:takeover', (_event, input: AgentTaskTakeoverInput) =>
    agentTaskService.takeover(input)
  )
}
