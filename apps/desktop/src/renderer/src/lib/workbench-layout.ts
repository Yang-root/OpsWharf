// 壳层两侧留白、侧栏间隙和两根分隔条各 3px。临时限制不回写用户偏好。
export function workbenchLayout(
  width: number,
  { classicNav, sidebarWidth, aiWidth, aiCollapsed }: {
    classicNav: boolean; sidebarWidth: number; aiWidth: number; aiCollapsed: boolean
  }
) {
  const available = width - (classicNav ? 64 : 200) - 15
  const maxAssistant = Math.min(760, Math.max(320, available - 560))
  const assistant = Math.min(aiWidth, maxAssistant)
  const explorer = aiCollapsed || (width >= 1260 && available - assistant - sidebarWidth >= 560)
  return { assistant, maxAssistant, explorer }
}
