# 050 发布编排（INF-06 首期）

> 状态：待验收　　spec 编号：050　　对应待办：INF-06
> 关联：[045 Docker 受控部署](../045-docker-compose-deploy/spec.md)、[048 处理手册](../048-base08-runbook-registry/spec.md)

## 1. 目标

在 045 Compose 部署之上增加“应用 + 环境”视角的发布编排：

- 注册应用：名称、环境、SSH 连接、Compose 项目、Compose 内容、环境变量、健康检查、制品变量名。
- 发布：填写镜像 tag → 预检（复用 045）→ 二次确认 → 部署 → 健康验证 → 发布记录。
- 回滚：读取同一项目上一成功部署的 Compose 版本，重新部署并记录 `rollbackOf`。
- 发布记录可查询；Agent 提供只读列表/详情与审批后的发布/回滚工具。

首期只支持单目标、单环境、Docker Compose；不做多目标分批、灰度流量切换、审批工单和自动失败回滚。

## 2. 范围

### 做

- 应用注册与编辑、删除；按环境展示。
- 发布预览：Compose 校验、镜像列表、端口、环境变量键、警告、本次镜像 tag。
- 发布执行：复用 `prepareDeploy` / `executeDeploy`，后台等待部署结束并落发布记录。
- 回滚：按应用最近一次成功发布找到部署版本，读取归档 Compose 后重新走预览/执行。
- 生产连接逐字输入连接名；Agent 审批标识必填。
- 发布记录：状态、部署 ID、部署版本、镜像 tag、耗时、健康状态、回滚来源。
- 界面：「发布中心」列表、应用编辑、发布表单、发布历史与回滚。

### 不做

- 多目标/分批/灰度、流量权重、Kubernetes、非 Compose 制品。
- 自动失败回滚、发布窗口、工单系统、CI/CD Webhook。
- 镜像仓库推送与制品签名。

## 3. 接口

```ts
interface ReleaseApplicationInput {
  id?: string // 编辑已有应用时传入；新建留空
  name: string; description: string; env: Environment
  connectionId: string; project: string; composeContent: string
  envVars: DeployEnvVar[]; health: DeployHealthInput
  artifactEnvKey: string // 默认 IMAGE_TAG
}
interface ReleaseApplication extends ReleaseApplicationInput { id: string; createdAt: string; updatedAt: string }

interface ReleasePreviewInput { applicationId: string; imageTag: string }
interface ReleasePreview {
  previewId: string; expiresAt: string; applicationId: string; applicationName: string
  connectionId: string; connectionName: string; env: Environment; project: string
  imageTag: string; images: string[]; ports: string[]; envKeys: string[]
  warnings: string[]; deployPreview: DeployPreview
}
interface ReleaseExecuteInput { previewId: string; confirmedName?: string; approvalId?: string }
interface ReleaseRecord {
  id: string; applicationId: string; applicationName: string; env: Environment
  connectionId: string; connectionName: string; project: string
  imageTag: string; deployId: string; deployVersion: number
  status: 'running' | 'succeeded' | 'failed'; healthStatus: DeployHealthStatus
  rollbackOf: string | null; message: string
  startedAt: string; finishedAt: string | null
}
```

IPC：`releases:applications`、`releases:saveApplication`、`releases:removeApplication`、`releases:prepare`、`releases:execute`、`releases:prepareRollback`、`releases:executeRollback`、`releases:list`、`releases:detail`。

## 4. 安全

- 应用保存时校验连接存在且为 SSH、Compose 内容与环境变量；发布时再次校验。
- 发布预览 60 秒一次性；执行时复核连接名与环境、生产确认、审批标识。
- 部署内容与健康检查完全复用 045，不绕过其哈希与预检。
- 回滚只允许同一应用、同一连接/项目，且目标版本必须存在。
- 审计记录发布/回滚、应用、连接、环境、镜像 tag、部署 ID 与结果。

## 5. 验收

| 编号 | 用例 | 预期 |
|---|---|---|
| REL-01 | 保存应用与列表 | 应用按环境展示，连接/Compose/参数可读 |
| REL-02 | 发布预览 | 展示镜像、端口、变量键、警告与镜像 tag |
| REL-03 | 发布成功 | 部署成功、健康通过、发布记录 succeeded |
| REL-04 | 发布失败 | 部署失败或健康失败，记录 failed，不冒充成功 |
| REL-05 | 生产确认 | 连接名错误拒绝执行 |
| REL-06 | 回滚 | 使用上一成功版本，记录 rollbackOf |
| REL-07 | 非法应用/镜像 tag | 参数校验拒绝 |
| REL-08 | Agent 审批 | 无审批标识拒绝发布/回滚 |
| REL-09 | 构建与回归 | typecheck/build/test 通过 |
