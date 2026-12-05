# 第三方许可声明

本项目（OpsWharf）以 MIT 协议发布，见 [LICENSE](./LICENSE)。下列第三方组件各有自己的许可，分发本项目或其安装包时须一并保留其版权与许可声明。

## 随应用运行的核心组件

### @deepseek-ai/dsh 0.2.3-alpha.2

- 用途：AI 引擎运行时。主进程以子进程方式启动它，通过 ACP 驱动 Copilot / Agent；打包时随安装包分发。
- 许可：MIT
- 版权：Copyright (c) 2026 DeepSeek
- 完整文本：`apps/desktop/node_modules/@deepseek-ai/dsh/LICENSE`（npm 包内自带，未在本仓库复制）。分发安装包时必须保留该文件及其中的版权声明。

### vendor/deepseek-harness

- 用途：DSH 源码的本地只读参考副本，用于核对 ACP 与插件接口。
- 状态：**未纳入本仓库**（见 `.gitignore`），不随本项目分发。
- 许可：MIT，Copyright (c) 2026 DeepSeek，条款与上一条相同。若将来把该目录并入分发物，须同样保留其 `LICENSE`。

## 其他依赖

`mysql2`、`pg`、`ioredis`、`ssh2`、`mongodb`、`react`、`react-dom`、`zustand`、`codemirror` 及 `@codemirror/*`、`@xterm/*`、`croner`、`sql-formatter`、`lucide-react`、`electron`、`electron-vite`、`vite`、`vitest`、`tailwindcss` 等，均为 MIT / Apache-2.0 / BSD / ISC 一类宽松许可。各包完整条款见对应目录下的 `LICENSE`；生成安装包时由 electron-builder 汇总为第三方许可文件。

## 模型与数据

本仓库不含任何模型权重。AI 能力通过用户自带的 API Key 调用外部模型服务，相关服务条款由模型提供方决定。
