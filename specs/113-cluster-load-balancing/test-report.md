# 113 集群负载均衡自动编排验收报告

2026-12-21 · Windows 桌面直连模式 · 本地验收

## 验收结果

| 检查 | 结果 |
|---|---|
| 类型检查和 Electron Vite 隔离构建 | 通过 |
| 全量非集成回归 | 197 个文件，1,737 项通过 |
| 113 专项 | 7 个文件，75 项 Vitest 通过，与全量重叠。另有 8 项 Python 测试通过 |
| 隔离桌面 | 临时配置目录中通过真实治理 IPC 禁用发布、调优和恢复，关闭浮层后重新打开核对成功 |
| 既有 17 组冒烟 | 模块桥接两组、K8s 图谱与计划、项目发布、SSH、Docker、导航、任务进度、编排、巡检、告警、故障、飞书、部署预览、SFTP 和学习闭环全部通过 |
| 负向覆盖 | 错误配置、超限、全挂、跨环境、审批失效、取消、冷却、漂移、恢复失败、CPU 无数据和权限不足 |

## 实现与使用

在 Agent 选择入口和相关 SSH 目标。先用 `ops_lb_plan` 发现指定服务、生成方案和执行预检。`ops_lb_precheck` 可重复复核。新建用 `ops_lb_apply`，按实测调优时仅用原运行编号 `sourceRunId` 和入口连接重新规划，再用 `ops_lb_adjust`。二者以五分钟内的原计划编号与哈希单次审批，生产沿用部署二次确认。审批前后核对连接、策略和差异。

`ops_lb_status` 按 runId 读取加密历史记录，`ops_lb_verify` 实时复验。显式恢复用 `ops_lb_rollback` 单独审批。执行失败自动恢复仍记为本次失败。写入结果不明、漂移、备份丢失或恢复失败均需人工接管。并发通过已有连接部署锁限制。治理面板可独立禁用发布、调优和恢复，禁用恢复也会阻止依赖自动恢复的发布和调优。

### 首期能力边界

- 代理使用同环境的 2 至 16 个已授权 SSH IPv4 后端和指定服务端口，可指向已映射的容器端口。拓扑来自授权资产和实际探测，不扫描局域网。单入口支持 HTTP、HTTPS 终止或 TCP 透传。Nginx 支持轮询、加权、最少连接、IP 保持和被动失败控制。HAProxy 增加主动检查和 HTTP Cookie 保持。
- 入口采用常规 Linux root、systemd、Python 3.8+，Nginx 要求主文件直接 include 绝对路径 /etc/nginx/conf.d/*.conf 或 stream.d/*.conf，HAProxy 使用 /etc/haproxy/haproxy.cfg。已有非受管配置禁止接管。HAProxy 保留已有内容，追加受管块。证书引用在 /etc/nginx/tls 下解析 .crt 和 .key，或在 /etc/haproxy/tls 下解析 .pem。校验有效期并提供 14 天到期预警。备份按 runId 保存在 /var/lib/opswharf-lb，恢复依赖原备份。
- 代理每轮三次采样，间隔两秒。连续失败摘除、连续成功回流，至少一个健康主节点。加权模式按 5xx、响应耗时与成功样本单步增减，范围 1 至 100，冷却 60 秒。依靠代理自身检查和显式调优计划，无后台常驻调权器。已有健康入口在 reload 期间抽样，发布后检查所有启用后端和本机监听。抽样无法证明所有长连接连续、真实流量比例或外部 TLS 信任链。
- Kubernetes 限定可写 SSH 纳管集群和既有单容器滚动 Deployment，app 标签等于部署名，端口已声明。缺少 CPU request 时须明确给出 cpuRequestMilli。按 Pod、ReplicaSet 和 Deployment 核对归属，检查 CPU 指标、恢复权限、同名资源和控制器。新建 Service、PDB、CPU HPA 以及可选 Ingress，补齐缺失探针和调度偏好。原有规则保留。HPA 最小 2、最大 50，CPU 目标 30% 至 90%，扩缩稳定窗口分别为 60 秒和 300 秒。核对滚动状态、就绪副本、EndpointSlice、PDB、HPA 实测 CPU 和外部入口地址。需要已有指标服务及相应控制器。Ingress 只引用 Secret 名称，不读取密钥和证书正文。
- Kubernetes 恢复按创建记录、资源 UID、受管标签及规格摘要复核，逆序删除新增资源，按 resourceVersion 有条件地撤销新增字段、恢复副本并核验就绪度。删除前检查和 kubectl 按名删除分两步完成，演练期间应避免外部控制器并发替换同名资源。资源状态不明时需现场核对。
- 未启用 VIP、DNS、云 LB 适配器或代理安装。未连接真实 SSH、Kubernetes、真实模型和生产业务。当前 Docker Desktop 引擎不可用。Python 用回环 HTTP/TCP 服务、临时文件和模拟系统命令，集群使用受限命令夹具。实际控制器、证书、长连接、真实业务流量和网络中断后的恢复仍需测试环境联调。

## 改动文件

以 apps/desktop 为根目录。

- src/main/services 下的 load-balancer.model、load-balancer.service、lb-proxy、lb-kube、load-balancer.test 和 learning.model。
- src/main/connectors 下的 lb-proxy.py 和 kubectl-runner.ts，src/main/models/lb.repository.ts 保存系统加密的恢复记录。
- src/main/ai 下的 mcp/tools/lb.tools、mcp/tools/context、mcp/registry、工具契约快照及注册测试、cross-module 及其测试、governance.model 和 agent-task/acp-outcome。
- src/renderer/src/components/ai/AiGovernancePopover.tsx 和 scripts 下的 check-load-balancing.py、smoke-load-balancing.cjs。
- specs/113-cluster-load-balancing、docs/规格验收索引.md 和 docs/架构调整方案.md。

## 复验命令

在 apps/desktop 的 PowerShell 中执行。

```powershell
$cache = Join-Path (Get-Location) 'node_modules/.cache/opswharf-113'
npm.cmd run typecheck
& .\node_modules\.bin\electron-vite.cmd build --outDir "$cache/build"
& .\node_modules\.bin\vitest.cmd run --exclude '**/*.integration.test.ts' --maxWorkers=3
node scripts/smoke-load-balancing.cjs "$cache/build"
node scripts/smoke-learning-loop.cjs "$cache/build"
foreach ($n in @('module-bridge-observability','module-bridge-automation','k8s-graph','project-release','k8s-plan','super-ssh-agent')) {
  node "scripts/smoke-$n.cjs" "$cache/build"
}
node scripts/smoke-deploy-docker.cjs
foreach ($n in @('navigation','agent-task-progress','workflow','inspection-plan','alert-trace','fault-analysis','feishu','deployment-preview','sftp-graphical')) {
  & .\node_modules\.bin\electron.cmd "scripts/smoke-$n.cjs" "$cache/build"
}
```

主进程变更需退出旧开发实例，在 apps/desktop 重新启动 `npm.cmd run dev`。本轮未中断已有桌面会话。
