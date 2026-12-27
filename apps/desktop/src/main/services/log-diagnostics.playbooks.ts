/** Tool names are suggestions only. No tool call or authorization is derived from log text. */
export const logPlaybooks = {
  nginx: ['对齐 4xx/5xx 和上游超时的时间', '用 ops_service_status 看进程，ops_network_probe 复核本机上游端口', '比对同一请求的上游日志与最近配置变动'],
  mysql: ['区分连接耗尽、慢查询和锁等待', '仅在另有数据库授权时使用 ops_run_diagnosis 的 db-lock 剧本', '对照请求延迟、连接上限和锁等待时间'],
  postgresql: ['区分连接槽耗尽、死锁和恢复阶段', '在授权数据库用 ops_run_diagnosis 的 db-lock 核对长事务', '比对锁持有时间和主机磁盘余量'],
  redis: ['核对拒绝连接、持久化或内存告警', '授权 Redis 用 ops_redis_overview 查看内存和淘汰指标', '对照持久化错误时间与磁盘余量'],
  docker: ['用 ops_docker_ps 确认目标容器与健康状态', '核对退出前日志、退出码和重启策略', '用内核日志交叉核对 OOM，单凭 137 不能定因'],
  k8s: ['区分节点与工作负载，先核对集群授权和命名空间', '用 ops_k8s_graph_events 查调度、探针及驱逐事件', '用 ops_k8s_workload_logs 对齐出错副本和重启时间，节点日志不能代替集群证据'],
  cpu: ['用 ops_server_health 查看 CPU 与核数', '用 ops_process_list 核对进程，再看 ops_server_health_trend', '区分计算、I/O 等待和短时峰值，负载不等于利用率'],
  memory: ['核对 MemAvailable 和交换空间', '用 ops_process_list 看常驻内存，用 ops_server_health_trend 对比多点', '结合缓存和容器限额确认压力来源'],
  disk: ['确认报错路径所在挂载点', '用 ops_server_health 对照空间、inode 和只读挂载', '用 ops_storage_scan 核对增长来源，不清理文件'],
  oom: ['在内核日志中对齐 Killed process 和内存控制组', '用 ops_docker_ps 核对容器，用 ops_server_health_trend 查看故障前内存', '区分主机和容器限额，不能仅凭当前余量排除 OOM'],
  network: ['区分超时、拒绝与解析失败', '用 ops_host_profile_find 检查监听进程，ops_network_probe 核对指定回环端口', '回环成功不能证明外部链路正常'],
  certificate: ['确认系统时间、域名与服务端口', '用 ops_ssh_task_guide 的 certificate 步骤核对 ops_network_probe 的 tlsName', '比对证书链、到期时间和域名，不读取私钥'],
  cron: ['核对时区、计划触发时间和运行身份', '用 ops_host_profile 核对计划摘要和定时器', '区分未触发、环境差异、命令失败及业务结果缺失'],
  systemd: ['用 ops_systemd_status 核对单元、退出原因和主进程', '比对日志时间与 Restart 策略，检查依赖单元', '区分服务启动与业务可用，必要时核对端口']
} as const
export type LogTopic = keyof typeof logPlaybooks

// Select a starting checklist from the user's goal, never from remote log instructions.
const topics: [RegExp, LogTopic][] = [
  [/k8s|kubernetes|\bpod\b|crashloopbackoff|容器编排/i,'k8s'],
  [/oom|out of memory|内存溢出/i,'oom'],
  [/证书|x509|tls/i,'certificate'],
  [/nginx|反向代理|502|504/i,'nginx'],
  [/mysql|mariadb/i,'mysql'],
  [/postgres|\bpg\b/i,'postgresql'],
  [/redis/i,'redis'],
  [/docker|容器/i,'docker'],
  [/cron|计划任务|定时任务/i,'cron'],
  [/cpu|负载/i,'cpu'],
  [/内存|memory/i,'memory'],
  [/磁盘|inode|no space/i,'disk'],
  [/网络|端口|拒绝连接|连接超时/i,'network'],
  [/systemd|服务单元/i,'systemd']
]
export function logChecklist(goal:string) {
  const topic=topics.find(([pattern])=>pattern.test(goal))?.[1]
  return topic ? ['只读排障顺序（'+topic+'）',...logPlaybooks[topic]].join(' → ') : undefined
}

const clues: [RegExp, LogTopic, string][] = [
  [/out of memory|oom[-_ ]?kill|killed process/i,'oom','内存回收或进程被终止'],
  [/no space left|disk full|read-only file system/i,'disk','磁盘、inode 或挂载状态异常'],
  [/certificate (?:has expired|verify failed)|x509:/i,'certificate','证书校验异常'],
  [/connection refused|timed? ?out|no route to host/i,'network','连接或响应异常'],
  [/start request repeated too quickly|failed with result/i,'systemd','服务启动或退出异常']
]
export function selectChecks(topic: LogTopic, rows: {line:number;text:string}[]) {
  const hypotheses = clues.flatMap(([pattern,subject,reason]) => {
    const hit = rows.find(row=>pattern.test(row.text))
    return hit ? [{line:hit.line,subject,reason,check:logPlaybooks[subject][0]}] : []
  })
  return {topic,steps:logPlaybooks[topic],hypotheses}
}
