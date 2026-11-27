import type { IpcMain } from 'electron'
import type {
  RedisAnalyzeInput,
  RedisCommandInput,
  RedisDetailInput,
  RedisOverviewInput,
  RedisScanInput,
  RedisWriteInput
} from '../../shared/api'
import { analyzeCommand, command, getOverview, inspect, scan, writeCommand } from '../services/redis.service'

export function registerRedisController(ipc: IpcMain): void {
  ipc.handle('redis:overview', (_event, input: RedisOverviewInput) => getOverview(input))
  ipc.handle('redis:scan', (_event, input: RedisScanInput) => scan(input))
  ipc.handle('redis:inspect', (_event, input: RedisDetailInput) => inspect(input))
  ipc.handle('redis:command', (_event, input: RedisCommandInput) => command(input))
  ipc.handle('redis:analyze', (_event, input: RedisAnalyzeInput) => analyzeCommand(input))
  ipc.handle('redis:write', (_event, input: RedisWriteInput) => writeCommand(input))
}
