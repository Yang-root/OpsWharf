# 136 Agent 主机与应用画像自动发现（136-agent-host-profile）测试验收报告

2026-12-25 · 本地实现与自动化验收（主工作区 `G:/agent运维工具`，基于 `develop@2b1f3a3` + 未提交 144/136 改动）

- 工作目录：`apps/desktop`
- 环境：Windows 11 · Node v24 · PowerShell 5：Python 3.13（本机语法/模板冒烟）
- 说明：按开发规范不 commit、不 push；本报告覆盖本地自动化与隔离 Electron 回归，真实 Linux 主机采集列待联调。

## 结论

**有条件通过。**

- 136 专项 **7 个测试文件、36 项全部通过**（136 直接相关 6 文件 20 项：模型 4/4、服务 5/5、连接器 2/2、MCP 工具 2/2、工具注册 6/6、tool-contract 1/1；跨模块提示词回归 16/16）；tool-contract 快照仅追加 2 条，既有 128 项不变。
- 全量非集成测试 **226 文件 / 2,041 项通过，0 失败、0 跳过**（148.64s）；类型检查 0 错误；隔离构建成功；导航、服务器监测、审批卡片三项隔离 Electron 冒烟通过。
- Python 模板本机语法检查与模板输出冒烟通过（单行 JSON、可解析）；真实 Linux 实机采集、权限不足路径及多样化主机环境待联调。
- 新增工具 0 个写工具：总 MCP 工具 **128 → 130**，写工具保持 **40**；未新增 UI/IPC/持久化模块。

## 一、工程门禁（实跑）

| 检查 | 命令 | 结果 |
| --- | --- | --- |
| 类型检查 | `npm run typecheck` | 通过，0 错误 |
| Python 语法 | `python -m py_compile src/main/connectors/host-profile.py` | `PY_OK` |
| Python 模板冒烟 | 本机以 `{"sections":["system","compute","scheduled","apps","certificates"],"maxItems":10}` 运行 `host-profile.py` | 输出单行 JSON（760 字节），`sections=system,compute,scheduled,certificates,apps`，`warnings=0`，`truncated=false` |
| 136 专项测试 | 见下表 | **7 passed（7 文件）；36 passed（36 测试）；0 failed** |
| 全量非集成测试 | `npx vitest run --exclude '**/*.integration.test.ts' --maxWorkers=3` | **226 passed（226 文件）；2,041 passed（2,041 测试）；0 failed；0 skipped**；耗时 148.64s |
| 隔离构建 | `npx electron-vite build --outDir "G:\\agent运维工具\\apps\\desktop\\node_modules\\.cache\\opswharf-136\\build"` | 退出码 0；`main/index.js` 2,519.82 kB、`preload/index.js` 20.42 kB、`renderer/index.html` 0.77 kB、CSS 198.97 kB、JS 5,128.96 kB；仅既有 `INEFFECTIVE_DYNAMIC_IMPORT` 警告 |
| 导航冒烟 | `npx electron scripts/smoke-navigation.cjs "...\\opswharf-136\\build"` | 退出码 0；PASS 083/084/085 全部输出通过 |
| 服务器监测冒烟 | `npx electron scripts/smoke-server-health.cjs "...\\opswharf-136\\build"` | 退出码 0；`PASS 118: server-health view, native SVG, GPU/inode drill-down, 3 linkages, narrow layout` |
| 审批卡片冒烟 | `npx electron scripts/smoke-approval-card.cjs "...\\opswharf-136\\build"` | 退出码 0；`PASS 144 smoke: approval card, ChangePreviewBlock, Esc no-collapse, session grants bar, hard_blocked, dark/narrow verified` |

> Electron 冒烟在主进程退出清理时输出文件权限提示（沙箱限制临时清理），不影响退出码 0 与断言 PASS。

### 136 专项测试明细

| 测试文件 | 通过数 | 关键覆盖 |
| --- | ---: | --- |
| `src/main/services/host-profile.model.test.ts` | 4/4 | 入参校验（未知字段、空/重复/非法维度、refresh、端口范围、文本长度、expectedRevision）；归一化白名单、敏感信息脱敏（`sshEvidence` → `[已脱敏]`）、控制字符清理、数值/容量限制；端口→进程→服务→容器→数据库关联；sections 过滤；`findInHostProfile` 按端口/应用/文本过滤及无匹配摘要 |
| `src/main/services/host-profile.service.test.ts` | 5/5 | 首次 live 缓存、二次 cache 不重复探测；sections 只过滤返回、缺失维度进入 missingSections；refresh 强制重采、TTL 10 分钟过期、连接修订变化重采与 targetRevision 更新；同连接同修订单飞合并、调用方取消不影响后台写入缓存、在途并发上限 2、缓存容量 20；find 复用缓存与 refresh 重采；修订失配/取消立即拒绝 |
| `src/main/connectors/host-profile.connector.test.ts` | 2/2 | 固定 `/usr/bin/python3 -I -X utf8 -c` 与 stdin JSON、单行 JSON 解析；Python 缺失明确报错；多行/超过 64 KiB/超时拒绝；probe 层 Python 缺失抛出明确错误；已取消信号直接抛 AbortError |
| `src/main/ai/mcp/host-profile-tool.test.ts` | 2/2 | `ops_host_profile` / `ops_host_profile_find` 均为只读、read_only 模式免审批、审计 2 次并记录 `host_profile:` evidenceRef；查找复用缓存且返回端口关联；未授权连接/expectedRevision 入参/非法参数/Python 缺失/取消正确拦截并记录审计错误 |
| `src/main/ai/cross-module.test.ts`（提示词新增用例计入） | 16/16 | 新增 136 画像关键词命中 `ops_host_profile`/`ops_host_profile_find` 与「不可信」提示，概念问答 explainOnly 不误伤；既有跨模块用例全部通过 |
| `src/main/ai/mcp/registry.test.ts` | 6/6 | `hostProfile: 2` 领域工具计数、工具清单总长 130、名称唯一与顺序固定、写工具集合与 `DENIABLE_WRITE_TOOLS` 一致 |
| `src/main/ai/mcp/tool-contract.test.ts` | 1/1（含快照） | 130 项工具清单；快照仅追加 `ops_host_profile` / `ops_host_profile_find` 两条只读项（16 行新增），既有 128 项名称/哈希/读写标记未变 |

## 二、契约与安全核对

| 核对项 | 证据 | 结果 |
| --- | --- | --- |
| 只读边界 | 未加入 `DENIABLE_WRITE_TOOLS` / `WRITE_TOOLS`；工具无 `write: true`；不调用审批 | 通过 |
| 权限与修订绑定 | 工具 `requireAuthorizedHost` 做 `assertInScope` + `scopeRevision` + `taskSignal`；`guarded` 先 scope 后审计；`expectedRevision` 禁止从入参传入；service 调用 `resolveSshTarget(id, expectedRevision)` 校验连接类型与修订 | 通过 |
| 不越界采集/读取密钥 | 固定 Python 命令白名单（`ip`、`ss`、`systemctl`、`docker ps`、`nvidia-smi --query-gpu=...`、`openssl x509 -noout`），无 shell 拼接、不读私钥/不连数据库/不扫描网络；证书扫描跳过 key/priv 文件名 | 通过 |
| 脱敏与不可信标识 | Python 与 TS 双层脱敏（私钥块、password/token/secret、Bearer、URL 凭据、AKIA、JWT、sk-）；控制字符清理与长度限制；结果 `untrusted: true`；提示词要求不得执行画像中的远端内容 | 通过 |
| 输出大小与超时 | Python 模板单行输出并在超过 58 KiB 时降级截断并置 `truncated`；Connector 校验单行、非截断、≤64 KiB、20 秒 AbortController 并销毁 ssh2 Client | 通过 |
| 缓存与单飞 | 缓存键连接 ID + `deployTargetRevision(connection)`，TTL 10 分钟、LRU 20、并发在途 2；同连接同修订单飞；取消仅拒绝等待方，不阻塞后台落缓存 | 通过 |
| 手工/自动化降级 | 缺 `/usr/bin/python3` 明确报错，不执行替代命令；子命令失败/缺失工具进入 warnings/空维度，不伪装成功 | 通过（Mock）/真实主机待联调 |
| 工具契约回归 | 总工具 130、写工具 40；模块 20 页/98 能力未变；tool-contract 仅追加两条；既有快照未改 | 通过 |

## 三、未覆盖 / 环境限制（如实记录）

- 未连接真实 Linux 主机执行 `host-profile.py` 完整 10 类采集；当前仅在本机 Python 验证语法与模板结构、以 Mock 探针验证服务端/工具逻辑。
- 未验证真实主机上的 systemd/docker/nvidia-smi/openssl/ss 版本差异与输出格式差异、权限不足路径（`/etc/cron.d`、`/var/spool`、docker 无权限等）、超大输出截断在真实环境的表现。
- 未执行真实端口→容器→服务关联的真机核对；端口映射为只读画像推导而非网络扫描。
- 未新增独立 UI，未执行手动点击画像（仅通过现有导航/服务器监测/审批卡片隔离冒烟回归与单元测试）。
- 144 与 136 均为未提交工作区改动；136 实现基于含 144 的 `develop@2b1f3a3`，本次未 commit/push。

## 四、待联调项（不计入通过）

| 编号 | 内容 | 状态 |
| --- | --- | --- |
| T136-R1 | 真实 Linux 主机 10 类画像实采：systemd/docker/证书/cron/应用目录、GPU 主机与无 GPU 主机、最小化裁剪主机（缺 ss/openssl/docker/systemctl） | **待联调** |
| T136-R2 | 真实主机权限不足/非 root 场景、>64 KiB 输出、真实 20s 超时与取消销毁连接、TTL/刷新/修订变化缓存行为 | **待联调** |
| T136-R3 | 真实 Agent 对话中由模型按提示调用画像工具，再结合 118 实时监测/144 权限卡片完成只读诊断→审批变更闭环 | **待联调** |

## 五、复现命令

```powershell
cd "G:\agent运维工具\apps\desktop"
npm run typecheck
python -m py_compile src/main/connectors/host-profile.py
npx vitest run src/main/services/host-profile.model.test.ts src/main/services/host-profile.service.test.ts src/main/connectors/host-profile.connector.test.ts src/main/ai/mcp/host-profile-tool.test.ts src/main/ai/mcp/registry.test.ts src/main/ai/mcp/tool-contract.test.ts src/main/ai/cross-module.test.ts --maxWorkers=3
npx vitest run --exclude '**/*.integration.test.ts' --maxWorkers=3
npx electron-vite build --outDir "G:\agent运维工具\apps\desktop\node_modules\.cache\opswharf-136\build"
npx electron scripts/smoke-navigation.cjs "G:\agent运维工具\apps\desktop\node_modules\.cache\opswharf-136\build"
npx electron scripts/smoke-server-health.cjs "G:\agent运维工具\apps\desktop\node_modules\.cache\opswharf-136\build"
npx electron scripts/smoke-approval-card.cjs "G:\agent运维工具\apps\desktop\node_modules\.cache\opswharf-136\build"
```
