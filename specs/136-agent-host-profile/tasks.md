# 136 任务清单（136-agent-host-profile）

- [x] T136-1 编写规格/计划/任务文档并确认范围（只读工具、无 UI/IPC/持久化）
- [x] T136-2 新增共享契约 `host-profile.ts` 并从 `shared/api.ts` 导出
- [x] T136-3 实现固定只读 Python 采集模板 `host-profile.py`（10 类维度、脱敏、无写命令、64 KiB 上限）
- [x] T136-4 实现 Connector `host-profile.connector.ts`（20s 超时、Abort 销毁、单行 JSON、Python 缺失明确报错）
- [x] T136-5 实现 Model `host-profile.model.ts`（入参校验、归一化/脱敏、端口关联、find 过滤）
- [x] T136-6 实现 Service `host-profile.service.ts`（修订指纹、TTL/LRU、单飞、并发上限、取消隔离、刷新）
- [x] T136-7 实现 MCP 工具 `ops_host_profile` / `ops_host_profile_find` 并注册（总 130，写工具 40 不变）
- [x] T136-8 提示词增加画像只读提示（不可信数据、按修订缓存）
- [x] T136-9 编写模型/服务/工具/连接器测试，更新 registry 与 tool-contract 快照（7 个测试文件 36 项通过）
- [x] T136-10 运行类型检查、专项、全量非集成测试（226 文件 2,041 项）、隔离构建与冒烟，更新验收索引/架构文档与 `test-report.md`

待真实环境联调（T136-R1～R3）：Linux 实机采集（含无 systemd/docker/nvidia-smi/openssl/应用的裁剪系统）、权限不足路径、真实端口/容器/应用关联、缓存并发与 144 权限卡片联动（本工具只读免审批）。
