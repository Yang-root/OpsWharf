# 109 超级 SSH 智能体本地验收

2026-12-20 在 develop 分支 0665e80 和当前未提交工作区上验证。测试使用模拟 SSH 连接器、临时文件和独立 Electron 用户目录。没有连接实际 SSH 主机、修改系统服务、安装软件包或调用外部模型。

## 使用方式

重启桌面开发进程，在 AI 助手的 Agent 模式选定一台已保存的 SSH 连接。可以先提问「检查这台主机的磁盘、inode 和失败服务，只取证，不修改」，再根据证据发起明确变更。在「AI 治理与用量」中可以分别禁用 SSH 脚本、服务操作、文件写入、配置变更与恢复、主机维护、存储清理。

修复配置时，要求先展示目标、原哈希和差异。批准后保存回执里的 backup.path、before、after。需要恢复时提供这三个值并再次确认反向差异。若现场已变，请先重新取证。新文件没有原版本，不会自动删除。

## 交付与约束

- `src/main/ai/mcp/tools/maintenance.tools.ts`、`ssh-guard.ts` 和 `registry.ts` 提供 12 个新增工具，总计 103 个。原 `ops_sftp_write` 迁移到相同文件保护流程。六个手册支持按实际目标组合步骤。主机概览采集 CPU、负载、内存、挂载点及 inode、监听、网络摘要、内核限制、失败单元、定时任务与常用包。缺失命令进入 missing 列表。进程仅显示按内存排序的前 25 项，不带完整命令行。
- `src/main/services/ssh-maintenance.ts` 使用受控执行器启动 `src/main/connectors/ssh-maintenance.py`。远端需 Linux 和 /usr/bin/python3，部分指标依赖 procps、iproute2、systemd 及 dpkg。回环连接检查只允许 127.0.0.1 的单个端口，每个工具实例每台主机每分钟最多八次。tlsName 用于校验证书域名和信任链。无效证书不给出未经验证的有效期。
- 仅接受 home 内本人所有的普通 UTF-8 文件，限 64 KiB，扩展名 conf、ini、properties、json、yaml、yml、txt，log 仅读。禁止隐藏路径、链接、多重硬链接、可执行或对组和其他用户可写的文件。读取最多 100 行、4,096 字符。支持整份文本及唯一片段替换，JSON 额外校验语法。差异超过 6,000 字符拒绝。原 Agent 写入上限从 256 KiB 收紧为 64 KiB，图形 SFTP 未改。
- 计划有效两分钟，缓存至多 32 项。审批后复核范围、任务、连接修订、治理和原状态，使用部署共享锁。覆盖前在远端 home 的 .opswharf-backups 下保留 0600 备份，写后读取并核对哈希、模式和组。恢复按路径、旧哈希和新哈希定位备份，防止覆盖后续变更。备份需按现场保留策略人工管理。原子替换不承诺保留扩展属性、ACL 或自定义安全标签，有这些要求的配置须人工操作。
- `ops_host_change_plan/apply` 仅支持安装 jq、tree、unzip 中单个允许包，已安装时只复验。新装需要可用的 APT 源、root 身份及仅涉及该包的模拟结果，不自动提权或追加依赖。Nginx 重载需配置检查、主进程一致、服务活跃并出现新子进程。DNS 缓存刷新仅适用 systemd-resolved，验证缓存为空。服务、包和缓存操作不做盲目逆向操作。
- `ssh.tools.ts`、`docker.tools.ts`、`script.service.ts`、`service.service.ts` 和 `storage-governance.service.ts` 复用原有执行链路。审批绑定目标环境，生产强制二次确认。脚本按高风险处理，检查主脚本、验证脚本和参数，并在上传前拒绝 UID 0。审批后通过 `models/ssh-command-audit.ts` 将完整脚本和验证内容加密写入用户数据目录 ssh-command-audit 下以运行编号命名的 .enc 文件，归档失败阻止执行。普通审计保留编号、哈希和结果，脚本输出脱敏后截断。危险词和敏感字段检测属于辅助保护，不能隔离任意程序，仍需审核每次脚本及验证逻辑。
- `ai/cross-module.ts`、`agent-task/acp-outcome.ts`、`ai/engine.ts`、`governance.model.ts` 和 `AiGovernancePopover.tsx` 将范围、审计、治理和任务结果连接起来。脚本未验证不能视为达成目标。文件哈希只证明文件写入，服务和业务健康仍应依据端口、日志或独立指标复核。执行中取消、断线或缺失回执需要人工核对实际状态，不能假定远端已停止或回滚。

## 执行记录

在 apps/desktop 下运行以下命令。Python 离线测试使用 Python 3.13，测试脚本需要 3.11 或更高版本。

```powershell
$cache = Join-Path (Get-Location) 'node_modules/.cache/opswharf-109'
npm.cmd run typecheck
& .\node_modules\.bin\electron-vite.cmd build --outDir "$cache/build"
& .\node_modules\.bin\vitest.cmd run --exclude '**/*.integration.test.ts' --maxWorkers=3
node scripts/smoke-super-ssh-agent.cjs "$cache/build"
node scripts/smoke-project-release.cjs "$cache/build"
node scripts/smoke-k8s-graph.cjs "$cache/build"
node scripts/smoke-k8s-plan.cjs "$cache/build"
node scripts/smoke-deploy-docker.cjs
foreach ($n in @('navigation','sftp-graphical','alert-trace','deployment-preview','agent-task-progress','workflow','inspection-plan')) {
  & .\node_modules\.bin\electron.cmd "scripts/smoke-$n.cjs" "$cache/build"
}
```

| 项目 | 结果 |
|---|---|
| 类型检查、隔离构建 | 通过 |
| 非集成全量 | 193 个文件，1,630 项全部通过 |
| 109 专项 | 7 项 Python 离线测试、10 个文件的 105 项 Vitest 测试、隔离桌面治理开关与回读均通过。Vitest 计入全量 |
| 旧功能回归 | 其余 11 组冒烟全部通过 |
| 工作区检查 | src、scripts、索引和架构文档的 git diff --check 通过 |

覆盖非法参数、链接和敏感路径、内容超限、备份篡改、目标锁冲突、审批拒绝与过期、任务切换或取消、策略与修订变化、计划重放、日志注入、凭据过滤、加密失败、缺失验证、端口不可达、超时与部分失败。首次全量发现存储清理给旧接口多传空参数，已保留原 UI 调用形式并重跑通过。

## 未覆盖项

Windows 文件测试使用临时目录与 POSIX 描述符适配器。尚未实测 Linux 内核的 O_NOFOLLOW、目录同步、ACL、真实 SSH 与远端权限。系统命令、TLS、包源、服务状态、操作系统加密和故障场景使用替身或模拟结果。未运行依赖外部资源的集成测试。上线前应在隔离 Linux 主机上联调配置写入和恢复、服务复验、取消及断线接管，并实际核对包模拟结果和生产确认。
