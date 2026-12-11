import type {
  DeployEnvVar,
  Environment,
  ReleaseApplicationInput
} from '../../shared/api'
import { assertProjectName } from '../connectors/docker.connector'
import {
  assertComposeContent,
  assertDeployEnv,
  assertDeployHealth
} from './deploy.model'

const ENVIRONMENTS: Environment[] = ['local', 'test', 'prod']
const ARTIFACT_KEY = /^[A-Z_][A-Z0-9_]{0,63}$/
const IMAGE_TAG = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/

export function assertReleaseEnvironment(value: unknown): Environment {
  if (!ENVIRONMENTS.includes(value as Environment)) throw new Error('环境必须是 local / test / prod')
  return value as Environment
}

export function assertArtifactEnvKey(value: unknown): string {
  const key = typeof value === 'string' && value.trim() ? value.trim() : 'IMAGE_TAG'
  if (!ARTIFACT_KEY.test(key)) throw new Error('制品环境变量名无效，只允许大写字母、数字与下划线')
  return key
}

export function assertImageTag(value: unknown): string {
  const tag = typeof value === 'string' ? value.trim() : ''
  if (!IMAGE_TAG.test(tag)) throw new Error('镜像 tag 无效，只允许字母、数字、点、下划线与短横线')
  return tag
}

export function validateReleaseApplication(input: ReleaseApplicationInput): ReleaseApplicationInput {
  if (!input || typeof input !== 'object') throw new Error('应用参数无效')
  const id = typeof input.id === 'string' && input.id.trim() ? input.id.trim() : undefined
  const name = typeof input.name === 'string' ? input.name.trim() : ''
  if (!name || name.length > 60) throw new Error('应用名称不能为空且不超过 60 字')
  const description =
    typeof input.description === 'string' ? input.description.slice(0, 500) : ''
  const connectionId =
    typeof input.connectionId === 'string' ? input.connectionId.trim() : ''
  if (!connectionId) throw new Error('连接 ID 不能为空')
  return {
    ...(id ? { id } : {}),
    name,
    description,
    env: assertReleaseEnvironment(input.env),
    connectionId,
    project: assertProjectName(input.project),
    composeContent: assertComposeContent(input.composeContent),
    envVars: assertDeployEnv(input.envVars),
    health: assertDeployHealth(input.health),
    artifactEnvKey: assertArtifactEnvKey(input.artifactEnvKey)
  }
}

/** 发布时把镜像 tag 合并进环境变量，不修改 Compose 正文。 */
export function mergeImageTag(
  envVars: DeployEnvVar[],
  artifactEnvKey: string,
  imageTag: string
): DeployEnvVar[] {
  const next = envVars.filter((item) => item.key !== artifactEnvKey)
  next.push({ key: artifactEnvKey, value: assertImageTag(imageTag) })
  return next
}
