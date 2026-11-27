import { app } from 'electron'
import type { AppInfo } from '../../shared/api'

export function getAppInfo(): AppInfo {
  return {
    name: app.getName(),
    version: app.getVersion(),
    platform: process.platform
  }
}
