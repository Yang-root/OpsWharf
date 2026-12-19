import { expect, it } from 'vitest'
import { workbenchLayout } from './workbench-layout'

const layout = { sidebarWidth: 268, aiWidth: 420, aiCollapsed: false, classicNav: false }

it('最小窗口给专业工作区保留宽度，恢复窗口时保留用户原始偏好', () => {
  const wide = { ...layout, aiWidth: 760 }
  expect(workbenchLayout(1100, wide)).toEqual({ assistant: 325, maxAssistant: 325, explorer: false })
  expect(workbenchLayout(1920, wide)).toMatchObject({ assistant: 760, explorer: true })
})

it('按两种导航的实际宽度决定是否容纳连接树', () => {
  expect(workbenchLayout(1440, layout).explorer).toBe(false)
  expect(workbenchLayout(1440, { ...layout, classicNav: true }).explorer).toBe(true)
  expect(workbenchLayout(1440, { ...layout, classicNav: true, sidebarWidth: 360, aiWidth: 600 }).explorer).toBe(false)
})

it('收起助手始终可见连接树，窄窗口打开助手可再次收起', () => {
  expect(workbenchLayout(1100, { ...layout, aiCollapsed: true }).explorer).toBe(true)
  expect(workbenchLayout(1100, layout).explorer).toBe(false)
})
