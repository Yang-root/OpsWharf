import { expect, it } from 'vitest'
import { analyzeAgentIntent, buildAgentTaskContract, writeRestrictionReason } from './cross-module'

it('Kubernetes 计划不开放写入，明确纳管时仍要求审批', () => {
  expect(analyzeAgentIntent('请生成创建 k3s 集群计划').readOnlyLocked).toBe(true)
  expect(analyzeAgentIntent('请纳管已有 Kubernetes 集群').mode).toBe('change')
  expect(buildAgentTaskContract({ text:'查看 k8s 状态' }).promptBlock).toContain('禁止读取 kubeconfig')
})

it('大模型部署意图正确路由，计划与禁止卸载/接入保持只读', () => {
  for (const text of [
    '请生成 Ollama 部署计划',
    '只要 vLLM 大模型部署预览',
    '检查一下大模型状态，不要卸载',
    '查看推理服务，不要接入模型'
  ]) {
    expect(analyzeAgentIntent(text).readOnlyLocked).toBe(true)
  }
  for (const text of [
    '请部署 vLLM 大模型',
    '请卸载 Ollama 推理服务',
    '将已部署的 Ollama 大模型接入模型设置'
  ]) {
    const intent = analyzeAgentIntent(text)
    expect(intent.domain).toBe('release')
    expect(intent.mode).toBe('change')
  }
  const block = buildAgentTaskContract({ text: '帮我部署 Ollama 大模型并接入模型设置' }).promptBlock
  expect(block).toContain('ops_llm_probe')
  expect(block).toContain('ops_llm_register_provider')
})

it('服务器状态监测关键词命中只读监测提示段，且不破坏概念问答 explainOnly', () => {
  for (const text of [
    '检查这台服务器的 GPU 显存和温度',
    '看看显卡 nvidia 状态有没有报错',
    '排查线上主机 OOM 和 inode 占用',
    '查看网卡流量和系统负载监测',
    '帮我做一次服务器健康状态检查'
  ]) {
    const contract = buildAgentTaskContract({ text, authorizedCount: 1 })
    expect(contract.mode).toBe('read_only')
    expect(contract.promptBlock).toContain('ops_server_health')
    expect(contract.promptBlock).toContain('ops_server_health_trend')
  }
  const concept = buildAgentTaskContract({ text: '什么叫 inode？' })
  expect(concept.promptBlock).toContain('仅提供说明')
  expect(concept.promptBlock).not.toContain('ops_server_health')
})

it('136 主机与应用画像关键词命中只读画像提示，不误伤概念问答', () => {
  for (const text of [
    '看看这台主机 8080 端口是什么服务',
    '先了解目标服务器环境和部署目录',
    '检查主机上的 cron 和证书配置'
  ]) {
    const contract = buildAgentTaskContract({ text, authorizedCount: 1 })
    expect(contract.mode).toBe('read_only')
    expect(contract.promptBlock).toContain('ops_host_profile')
    expect(contract.promptBlock).toContain('ops_host_profile_find')
    expect(contract.promptBlock).toContain('不可信')
  }
  const concept = buildAgentTaskContract({ text: '什么叫端口？' })
  expect(concept.promptBlock).toContain('仅提供说明')
  expect(concept.promptBlock).not.toContain('ops_host_profile')
})

it('生成部署计划时禁止写入，明确安装或执行时仍需审批', () => {
  for (const text of ['请生成 Docker 部署计划', '只要 Compose 部署预览', '给我 Docker 初始化计划，先不安装', '配置 Docker，不执行']) {
    expect(analyzeAgentIntent(text).readOnlyLocked).toBe(true)
  }
  for (const text of ['请安装 Docker', '请生成 Compose 部署计划并执行', '执行刚才的部署计划']) {
    expect(analyzeAgentIntent(text).mode).toBe('change')
  }
})

it('构建或编写定时脚本按变更请求处理，咨询与只要方案保持只读或草稿', () => {
  for (const text of ['构建一个定时脚本', '帮我写个每天检查磁盘的 cron 脚本', '创建定时脚本并安装到 crontab']) {
    const intent = analyzeAgentIntent(text)
    expect(intent.mode).toBe('change')
    expect(writeRestrictionReason(intent)).toBeNull()
  }
  expect(analyzeAgentIntent('怎么构建一个定时脚本').mode).toBe('read_only')
  expect(analyzeAgentIntent('写一个定时脚本方案给我看').mode).toBe('draft')
})

it('定时巡检多资源请求拆分为多份计划并分项汇报', () => {
  const text = '每天早上九点检查测试环境的订单主机和数据库，失败时给我报告。'
  const intent = analyzeAgentIntent(text)
  expect(intent.domain).toBe('inspection_plan')
  expect(intent.mode).toBe('change')
  expect(intent.scheduledRequest).toBe(true)
  expect(intent.mixedResources).toBe(true)
  expect(intent.deliveryChannels).toEqual([])

  const contract = buildAgentTaskContract({ text, authorizedCount: 2 })
  expect(contract.writeBlockedReason).toBeNull()
  expect(contract.promptBlock).toContain('权限模式：变更（仍须逐次审批）')
  expect(contract.promptBlock).toContain('涉及多类资源，必须按资源类型/模板拆成多份计划')
  expect(contract.promptBlock).toContain('不得重复创建已成功的计划')
  expect(contract.promptBlock).toContain('计划创建并启用只代表计划已保存')
  expect(contract.promptBlock).toContain('不代表巡检已经执行')
  expect(contract.promptBlock).toContain('ops_task_history')
  expect(contract.promptBlock).toContain('事实')
  expect(contract.promptBlock).toContain('需人工核对')
  expect(contract.promptBlock).toContain('SQL 字段核对')
  expect(contract.promptBlock).toContain('SHOW COLUMNS FROM 表名')
  expect(contract.promptBlock).toContain('禁止按常见框架或表名猜测列名')
})

it('外发交付只按实际执行结果说明', () => {
  const text = '每天九点巡检生产主机并导出报告文件，再发到群里。'
  const contract = buildAgentTaskContract({ text, authorizedCount: 1 })
  expect(contract.deliveryChannels).toEqual(['file', 'message'])
  expect(contract.promptBlock).toContain('用户要求导出文件、消息/通知')
  expect(contract.promptBlock).toContain('仅当对应能力被实际调用并返回成功结果后')
  expect(contract.promptBlock).toContain('不得用聊天文本冒充已发送或已生成文件')
})

it('只分析先别改锁定写工具并保留证据口径', () => {
  const text = '测试环境的订单服务为什么变慢？只分析，先别改。'
  const intent = analyzeAgentIntent(text)
  expect(intent.domain).toBe('incident')
  expect(intent.mode).toBe('read_only')
  expect(intent.readOnlyLocked).toBe(true)
  expect(intent.mixedResources).toBe(false)

  const contract = buildAgentTaskContract({ text, authorizedCount: 2, incidentReferenced: true })
  expect(contract.writeBlockedReason).toContain('仅授权只读分析')
  expect(contract.promptBlock).toContain('包含事件引用')
  expect(contract.promptBlock).toContain('本地工具层会直接拦截全部写工具')
  expect(contract.promptBlock).toContain('不会弹出审批也不会执行')
  expect(contract.promptBlock).not.toContain('本轮允许在已授权范围内发起变更')
  expect(contract.promptBlock).toContain('错误字符串')
  expect(contract.promptBlock).toContain('不能单独证明根因')
  expect(contract.promptBlock).toContain('证据缺口')
})

it('锁定表达覆盖显式变更请求', () => {
  const intent = analyzeAgentIntent('把支付服务发布到生产环境，只分析先别改，不要部署')
  expect(intent.domain).toBe('release')
  expect(intent.mode).toBe('read_only')
  expect(intent.readOnlyLocked).toBe(true)
  expect(writeRestrictionReason(intent)).toContain('仅授权只读分析')
})

it('分析疑问默认只读，不因出现发布/应用等词误判为变更', () => {
  const intent = analyzeAgentIntent('订单应用为什么昨天发布后变慢了，帮我看看')
  expect(intent.mode).toBe('read_only')
  expect(intent.readOnlyLocked).toBe(false)
  expect(writeRestrictionReason(intent)).toContain('只读查询或分析')
  expect(intent.domain).toBe('release')
})

it('草稿模式禁止提交变更', () => {
  const text = '生成一份测试环境巡检方案草稿'
  const intent = analyzeAgentIntent(text)
  expect(intent.mode).toBe('draft')
  expect(writeRestrictionReason(intent)).toContain('草稿或建议')
  const contract = buildAgentTaskContract({ text })
  expect(contract.promptBlock).toContain('权限模式：草稿/建议')
  expect(contract.promptBlock).toContain('不会弹出审批也不会执行')
})

it('发布变更要求统一预览、中断查原记录、成功后核验且不默认回滚', () => {
  const text = '把支付服务发布到测试环境，发布后检查健康状态，失败先告诉我。'
  const intent = analyzeAgentIntent(text)
  expect(intent.domain).toBe('release')
  expect(intent.mode).toBe('change')
  expect(intent.readOnlyLocked).toBe(false)

  const contract = buildAgentTaskContract({ text, authorizedCount: 3 })
  expect(contract.writeBlockedReason).toBeNull()
  expect(contract.promptBlock).toContain('统一预览')
  expect(contract.promptBlock).toContain('未确认前不得提交变更')
  expect(contract.promptBlock).toContain('禁止自动重试或再次部署')
  expect(contract.promptBlock).toContain('应用、连接、项目和版本全部匹配时，才进入健康检查')
  expect(contract.promptBlock).toContain('不得默认回滚')
  expect(contract.promptBlock).toContain('分别报告发布动作、健康检查、业务验证与回滚状态')
  expect(contract.promptBlock).toContain('未执行的验证明确标注“未执行”')
})

it('历史续查只读核对原记录且不恢复写权限', () => {
  const text = '继续刚才的发布，检查卡住的版本和结果'
  const intent = analyzeAgentIntent(text)
  expect(intent.domain).toBe('release')
  expect(intent.mode).toBe('read_only')
  expect(intent.continuation).toBe(true)
  expect(intent.historicalReference).toBe(true)
  const contract = buildAgentTaskContract({ text, authorizedCount: 2 })
  expect(contract.writeBlockedReason).toContain('只读查询或分析')
  expect(contract.promptBlock).toContain('按原任务/运行/发布/事件编号')
  expect(contract.promptBlock).toContain('不重跑已结束或结果不明的任务')
  expect(contract.promptBlock).toContain('历史编号或旧批准不授予写权限')
  expect(contract.promptBlock).toContain('不能把历史成功当作本次执行成功')
})

it('空范围与未授权提示写入任务约定', () => {
  const contract = buildAgentTaskContract({ text: '帮我看看现在是什么情况' })
  expect(contract.authorizedCount).toBe(0)
  expect(contract.promptBlock).toContain('授权连接数：0')
  expect(contract.promptBlock).toContain('未授权时仅作本地解释并提示用户选择任务范围')
  expect(contract.promptBlock).toContain('默认仅在当前对话与工作台展示结果')
  expect(contract.promptBlock).toContain('不声称已发送外部消息')
})
it('负载均衡只预览时禁止写，明确自动编排才允许进入审批',()=>{
  expect(analyzeAgentIntent('请生成负载均衡方案').readOnlyLocked).toBe(true)
  expect(analyzeAgentIntent('调整负载均衡，暂不调权').readOnlyLocked).toBe(true)
  expect(analyzeAgentIntent('订单服务流量不均，自动做负载均衡').mode).toBe('change')
})
