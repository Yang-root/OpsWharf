import { describe, expect, it } from 'vitest'
import type { DockerContainerInfo } from '../../shared/api'
import {
  evaluateComposeDrift,
  evaluateDiskCheck,
  evaluateMemoryCheck,
  evaluatePortCheck
} from './release.precheck'

function container(overrides: Partial<DockerContainerInfo> = {}): DockerContainerInfo {
  return {
    id: 'container-1',
    name: 'shop-app-1',
    image: 'nginx:v1',
    state: 'running',
    status: 'Up',
    ports: '0.0.0.0:8080->80/tcp',
    project: 'shop',
    service: 'app',
    health: 'healthy',
    createdAt: '2026-01-01T00:00:00.000Z',
    ...overrides
  }
}

describe('发布前检查判定', () => {
  it('磁盘与内存按停止/警告/通过/人工分级', () => {
    expect(evaluateDiskCheck(null).status).toBe('manual')
    expect(evaluateDiskCheck(400 * 1024).status).toBe('blocked')
    expect(evaluateDiskCheck(800 * 1024).status).toBe('warn')
    expect(evaluateDiskCheck(2 * 1024 * 1024).status).toBe('pass')

    expect(evaluateMemoryCheck(null).status).toBe('manual')
    expect(evaluateMemoryCheck(100 * 1024).status).toBe('blocked')
    expect(evaluateMemoryCheck(200 * 1024).status).toBe('warn')
    expect(evaluateMemoryCheck(512 * 1024).status).toBe('pass')
  })

  it('端口冲突区分其他项目与同项目重建', () => {
    expect(evaluatePortCheck([], ['8080'], []).status).toBe('pass')

    const conflict = evaluatePortCheck(['8080'], ['8080'], [])
    expect(conflict.status).toBe('blocked')
    expect(conflict.detail).toContain('8080')

    const sameProject = evaluatePortCheck(['8080'], [], ['8080'])
    expect(sameProject.status).toBe('pass')
    expect(sameProject.detail).toContain('重建')

    expect(evaluatePortCheck(['8080'], ['9090'], []).status).toBe('pass')
  })

  it('Compose 差异：首次发布/一致通过，镜像变化警告', () => {
    expect(evaluateComposeDrift(['nginx:v2'], []).status).toBe('pass')

    const same = evaluateComposeDrift(['nginx:v1'], [container()])
    expect(same.status).toBe('pass')

    const changed = evaluateComposeDrift(['nginx:v2'], [container()])
    expect(changed.status).toBe('warn')
    expect(changed.detail).toContain('nginx:v2')
    expect(changed.detail).toContain('nginx:v1')

    expect(evaluateComposeDrift([], [container()]).status).toBe('warn')
  })
})
