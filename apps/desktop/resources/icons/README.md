# OpsWharf 应用图标

图标将命令行提示符、AI 星标和码头水波组合在一个纯色蓝灰圆角方块内。浅、深界面使用相同的标识，四角透明。

| 文件 | 用途 |
| --- | --- |
| opswharf.svg | 唯一矢量源文件，侧栏、关于页、网页标签 |
| opswharf.ico | Windows 窗口、托盘、快捷方式。包含 16、20、24、32、40、48、64、96、128 和 256 像素 |
| opswharf.32.png | 通用托盘 |
| opswharf.256.png | 应用预览 |
| opswharf.512.png | 高分辨率窗口 |
| opswharf.1024.png | 展示与导出 |

在 `apps/desktop` 运行 `npm run icons` 可从 SVG 重新生成位图和 ICO。修改后运行 `npm run build` 和 `npm run test:icons` 校验隔离启动。发布时保留应用目录下的 `resources/icons`。Windows 安装包与可执行文件的图标资源应使用该 ICO，开发时 Electron 自身的 exe 文件保留原图标。
