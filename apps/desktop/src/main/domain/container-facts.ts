interface Sample {
  state: string
  health?: string
  status?: string
  exitCode?: number | null
}

// 只解释单次采样。正常结束不等于常驻服务可用，是否接受由具体场景决定。
export function containerFacts(sample: Sample) {
  const { state, health } = sample
  const match = state === 'exited' && /^Exited \((\d+)\)(?:\s|$)/i.exec(sample.status?.trim() ?? '')
  const exitCode = sample.exitCode ?? (match ? Number(match[1]) : null)
  const running = state === 'running'
  const unhealthy = health === 'unhealthy'
  const abnormal = unhealthy || state === 'dead' || state === 'restarting' ||
    (state === 'exited' && exitCode !== null && exitCode !== 0)
  const completed = state === 'exited' && exitCode === 0 && !unhealthy
  const healthy = running && health === 'healthy'
  const missing = abnormal || completed || healthy ? undefined
    : state === 'exited' ? '退出码未知'
    : !running ? '未取得运行状态确认'
    : health === 'starting' ? '健康检查启动中'
    : '缺少明确健康检查结果'
  return { running, healthy, abnormal, completed, exitCode, missing }
}
