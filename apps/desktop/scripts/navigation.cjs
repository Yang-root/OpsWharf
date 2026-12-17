// 按用户可见的分组查找入口，同时兼容经典侧栏。
const sections = {
  'AI 工作台': ['工作台', '打开 AI 助手'],
  '资源中心': ['连接管理', '基础设施', '存储治理', '资源依赖', '服务拓扑'],
  '自动化': ['巡检中心', '定时任务', '处理手册', '任务编排', '专项运维'],
  '监控与事件': ['仪表盘', '趋势', '告警与通知', '运维分析', '诊断剧本', '故障处理', '交接班']
}

async function openView(js, label) {
  const group = Object.keys(sections).find(key => sections[key].includes(label))
  await js(`(async () => {
    const button = name => document.querySelector('nav [aria-label="' + CSS.escape(name) + '"]')
    const label = ${JSON.stringify(label)}
    if (button(label)) return button(label).click()
    if (label === '发布中心') return button('应用管理').click()
    const parent = button(${JSON.stringify(group)})
    if (!parent) throw Error('找不到导航分组 ' + label)
    parent.click()
    for (let i = 0; i < 50 && !button(label); i++) await new Promise(r => setTimeout(r, 20))
    if (!button(label)) throw Error('找不到导航项 ' + label)
    button(label).click()
  })()`)
}
module.exports = { openView }
