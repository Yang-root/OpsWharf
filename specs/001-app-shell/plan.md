# 001 技术方案

## 选型

| 项 | 方案 | 理由 |
|---|---|---|
| 构建 | electron-vite | 一套配置驱动主进程 / preload / 渲染进程，热更新开箱可用 |
| 渲染 | React 19 + TypeScript | 与后续工作区组件生态一致 |
| 样式 | Tailwind CSS v4（`@theme`） | 用 CSS 变量定义暗色 token，避免额外配置文件 |
| 状态 | Zustand | 记布局宽度、AI 模式，轻量且不侵入组件 |
| 图标 | lucide-react | 体积可控，风格统一 |

## 目录影响

```
apps/desktop/
├─ electron.vite.config.ts
├─ tsconfig.json
└─ src/
   ├─ main/
   │  ├─ index.ts
   │  ├─ controllers/app.controller.ts
   │  └─ services/app.service.ts
   ├─ preload/index.ts + index.d.ts
   └─ renderer/
      ├─ index.html
      └─ src/
         ├─ main.tsx / App.tsx / styles.css
         ├─ stores/layout.store.ts
         └─ components/{layout,sidebar,workspace,ai}/*.tsx
```

## 关键决策

1. **单 tsconfig**：P0 规模小，主进程与渲染进程共用一个 `strict` 配置，`types: ["node"]` + DOM lib。后续接入连接器时如出现类型互相污染，再拆 `tsconfig.node.json` / `tsconfig.web.json`。
2. **系统标题栏**：不做 frameless，避免 P0 引入窗口控制按钮、拖拽区域等额外复杂度。
3. **暗色为唯一主题**：token 已按变量定义，后续加亮色只需补一组变量。
4. **不引入 UI 组件库**：P0 只用少量基础组件，手写成本低于引入 Ant Design 后的样式覆盖成本。后续表单复杂化时再评估 Radix。

## 风险

- Electron 二进制下载受网络影响：安装时设置 `ELECTRON_MIRROR` 使用国内镜像。
- Tailwind v4 与 PostCSS 旧配置不兼容：本项目直接使用 `@tailwindcss/vite` 插件，不建 `tailwind.config.js`。
