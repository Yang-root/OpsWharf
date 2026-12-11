# 050 实施计划

1. 共享类型：应用、发布预览、发布记录、回滚输入。
2. 模型：应用名/项目/镜像 tag/制品变量校验；环境变量与健康检查复用 deploy.model。
3. 持久化：`release-apps.json`、`releases.json`，原子写，发布记录保留 200 条。
4. 服务层：应用 CRUD、发布预览（调用 prepareDeploy）、发布执行（executeDeploy + 轮询）、回滚、审计。
5. IPC/Preload：`releases:*` 通道。
6. Agent：列表/详情只读；发布/回滚写工具强制审批与 scope 校验。
7. 界面：左侧「发布中心」，应用列表、编辑表单、发布预览/确认、历史与回滚。
8. 测试：模型单测、仓储单测、发布服务单测（mock deploy）、D3 真机发布/回滚、构建回归。
