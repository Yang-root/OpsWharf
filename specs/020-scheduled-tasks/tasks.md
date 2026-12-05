# 020 任务清单

- [x] T1 共享契约：定时任务、运行记录、cron 预览、变更事件与 `DesktopApi.scheduled`。
- [x] T2 纯策略层：cron 校验与预览、任务入参归一化、状态判定、重试合并。
- [x] T3 持久化：任务与历史 JSON 仓库（原子写、坏数据过滤、历史裁剪、串行读改写）。
- [x] T4 调度服务：启动恢复、暂停 / 恢复、立即执行、并发限制、失败重试、运行历史。
- [x] T5 IPC 与 preload：7 个白名单通道 + `scheduled:changed` 事件，主进程启动 / 退出接入。
- [x] T6 定时任务 store：列表、选中、保存、删除、启停、立即执行、历史与事件订阅。
- [x] T7 定时任务视图：任务列表、详情操作、运行历史、空状态与提示。
- [x] T8 任务对话框：模板 / 连接联动、cron 预览与预设、重试与并发配置。
- [x] T9 导航接入：IconRail、App 视图切换、命令面板入口。
- [x] T10 单元测试：cron 校验、任务归一化、重试合并、状态判定、历史裁剪。
- [x] T11 spec 与任务清单：`specs/020-scheduled-tasks/` 完整记录范围、契约与验收。
- [x] T12 验证与文档：typecheck / test / build 通过，更新路线图与开发计划状态。

## 验证记录

- [x] `npm run typecheck` 通过。
- [x] `npm test` 通过：192 passed / 19 skipped（新增 scheduled-task.model 12 条、scheduled-runner 8 条）。
- [x] `npm run build` 通过（main / preload / renderer）。
- [ ] 真实环境手工验收（P5.3-13 至 P5.3-23，待测试环境后执行）。
