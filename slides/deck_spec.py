# -*- coding: utf-8 -*-
"""OpsWharf 项目展示 · 幻灯片构造（v0.3 大纲 / 浅色蓝主题）。

页面用一组绘图指令描述，分别渲染成 PPTX（python-pptx）和 PNG 预览（PIL），
两份输出共用同一套坐标，便于在生成前肉眼校对版式。
"""
import math
import os

HERE = os.path.dirname(os.path.abspath(__file__))
ASSETS = os.path.join(HERE, "assets")

W, H = 960, 540
ML, MR = 56, 904

# ---- 主题（参考稿：白底 + #1668FF + #12B5A5） ----
INK = (31, 42, 61)
BODY = (51, 63, 85)
DIM = (74, 86, 107)
MUTE = (138, 148, 166)
BLUE = (22, 104, 255)
BLUE_M = (92, 157, 255)
BLUE_L = (199, 220, 255)
BLUE_XL = (234, 241, 255)
TEAL = (18, 181, 165)
PURPLE = (138, 116, 214)
ORANGE = (245, 138, 43)
CARD = (246, 250, 255)
WHITE = (255, 255, 255)
EDGE = (214, 227, 245)
HL = (242, 247, 255)
WARN_BG = (255, 247, 238)
WARN_LN = (247, 214, 179)
WARN_TX = (176, 96, 24)
TEAL_BG = (232, 249, 246)

FONT = "微软雅黑"
MONO = "Consolas"


# ---------- 绘图指令 ----------
def rect(x, y, w, h, fill=None, line=None, lw=0.75, r=0):
    return dict(t="rect", x=x, y=y, w=w, h=h, fill=fill, line=line, lw=lw, r=r)


def txt(x, y, w, h, s, size=13, color=BODY, bold=False, align=0, anchor=0,
        spc=0, line=1.35, font=None, nowrap=False):
    return dict(t="text", x=x, y=y, w=w, h=h, s=s, size=size, color=color, bold=bold,
                align=align, anchor=anchor, spc=spc, line=line, font=font, nowrap=nowrap)


def pic(x, y, w, h, name):
    return dict(t="pic", x=x, y=y, w=w, h=h, name=name)


def oval(x, y, w, h, fill=None, line=None, lw=0.75):
    return dict(t="oval", x=x, y=y, w=w, h=h, fill=fill, line=line, lw=lw)


def hline(x, y, w, color, lw=0.75):
    return dict(t="hline", x=x, y=y, w=w, color=color, lw=lw)


def arrow(x, y, w, color, th=6):
    return dict(t="arrow", x=x, y=y, w=w, color=color, th=th)


def varrow(x, y, h, color, th=10):
    return dict(t="varrow", x=x, y=y, h=h, color=color, th=th)


def _is_ascii(s):
    return all(ord(c) < 128 for c in s)


def mono(x, y, w, h, s, size=9, color=BODY, bold=False, align=0):
    return txt(x, y, w, h, s, size=size, color=color, bold=bold, align=align,
               font=MONO if _is_ascii(s) else None)


def chip(x, y, s, ops, size=8, color=None, fill=None, border=None, pad=10, h=20):
    wdt = len(s) * size * (1.36 if _is_ascii(s) else 1.02) + pad * 2
    ops.append(rect(x, y, wdt, h, fill=fill or WHITE, line=border or BLUE_L, lw=0.75, r=3))
    ops.append(txt(x, y + (h - size * 1.2) / 2, wdt, size * 1.2, s, size=size,
                   color=color or DIM, align=1))
    return wdt


def pill(x, y, w, h, s, ops, size=8, color=DIM, fill=WHITE, border=BLUE_L, bold=False):
    ops.append(rect(x, y, w, h, fill=fill, line=border, lw=0.75, r=h / 2))
    ops.append(txt(x, y + (h - size * 1.2) / 2, w, size * 1.2, s, size=size, color=color,
                   bold=bold, align=1))


def card(x, y, w, h, ops, fill=CARD, line=EDGE, r=4):
    ops.append(rect(x, y, w, h, fill=fill, line=line, lw=0.75, r=r))


# ---------- 通用页头 / 页脚 ----------
TOTAL = 12


def page_head(num, title, kicker, ops):
    ops.append(rect(ML, 44, 3.5, 26, fill=BLUE))
    ops.append(txt(ML + 15, 24, 320, 14, kicker, size=9, color=BLUE, bold=True, spc=1.6))
    ops.append(txt(ML + 13, 40, 640, 34, title, size=26, color=INK, bold=True))
    ops.append(oval(742, 47, 5, 5, fill=BLUE))
    ops.append(txt(754, 38, 150, 18, "OpsWharf", size=10, color=(88, 100, 120), bold=True,
                   align=2, spc=1.2))
    ops.append(hline(ML, 92, MR - ML, EDGE, 0.75))
    ops.append(hline(ML, 92, 58, BLUE, 1.75))


def page_foot(num, ops, note="本地直连 · 受控执行"):
    ops.append(hline(ML, 500, MR - ML, (232, 238, 248), 0.6))
    ops.append(txt(ML, 508, 200, 14, f"{num} / {TOTAL}", size=8.5, color=MUTE, spc=0.4))
    ops.append(txt(640, 508, 264, 14, note, size=8.5, color=MUTE, align=2, spc=0.4))


# ================= 1 封面 =================
def p_cover():
    ops = [pic(0, 0, W, H, "bg_cover.png")]
    ops.append(txt(76, 92, 400, 16, "AI 运维 AGENT 工作台", size=10.5, color=BLUE,
                   bold=True, spc=2.0))
    ops.append(txt(76, 110, 400, 14, "LOCAL FIRST · CONTROLLED EXECUTION", size=7.5,
                   color=MUTE, spc=1.6, font=MONO))
    ops.append(txt(72, 130, 440, 76, "OpsWharf", size=60, color=INK, bold=True, spc=-0.5))
    ops.append(rect(76, 226, 110, 2, fill=BLUE))
    ops.append(txt(76, 244, 400, 60,
                   "让大模型在可审计的边界内\n查数据、做诊断、执行变更",
                   size=17, color=BODY, line=1.7))
    ops.append(txt(76, 322, 400, 18, "本地直连 · 无中控后台 · 模型可替换",
                   size=9, color=MUTE, spc=1.4))
    ops.append(hline(76, 356, 300, EDGE, 0.75))
    bullets = [("数据库工作台", "5 种数据源，一套 SQL 编辑器"),
               ("远程与容器", "SSH / SFTP / Docker 同一工作区"),
               ("AI 诊断", "取证有记录，执行有审批")]
    y = 366
    for t, d in bullets:
        ops.append(oval(76, y + 4, 5, 5, fill=BLUE_M))
        ops.append(txt(88, y - 2, 70, 14, t, size=8.4, color=INK, bold=True))
        ops.append(txt(164, y - 2, 260, 14, d, size=8.4, color=MUTE))
        y += 22
    ops.append(txt(76, 446, 420, 16, "AI 应用开发方向 · 项目展示 · 2026.12",
                   size=9.5, color=MUTE, spc=1.0))
    ops.append(txt(76, 464, 420, 16, "约 10 分钟 · 含 3 分钟现场演示", size=8.5, color=(170, 180, 196)))
    ops.append(pic(486, 72, 414, 360, "illo_cover.png"))
    return ops


# ================= 2 背景与痛点 =================
def p_pain():
    ops = [pic(0, 0, W, H, "bg_light.png")]
    page_head("02", "运维现场的三重割裂", "BACKGROUND", ops)

    items = [
        ("icon_term.png", "工具割裂",
         "查库用 Navicat、看缓存用 Redis 客户端、登录用 Xshell。\n同一次排障在 3–4 个窗口间切换，上下文反复重建。",
         "一次排障，4 个窗口来回切"),
        ("icon_pulse.png", "取证靠人",
         "磁盘告警先 SSH 跑 df、du，再回库对连接数与慢查询。\n证据散在截图与回滚缓冲里，复盘只能靠记忆。",
         "告警到根因，一半时间在取证"),
        ("icon_star.png", "AI 落不了地",
         "通用助手拿不到真实数据；一旦让它执行，又缺作用域、\n审批与审计，没人敢把生产放给它。",
         "给了写权限，没人敢用"),
    ]
    for i, (ic, t, d, s) in enumerate(items):
        x = 56 + i * 288
        card(x, 108, 272, 150, ops)
        ops.append(rect(x, 108, 3, 150, fill=BLUE_L))
        ops.append(pic(x + 16, 122, 24, 24, ic))
        ops.append(txt(x + 46, 126, 210, 20, t, size=12, color=INK, bold=True))
        ops.append(txt(x + 16, 162, 240, 56, d, size=9, color=DIM, line=1.62))
        ops.append(hline(x + 16, 220, 240, (226, 234, 246), 0.6))
        ops.append(txt(x + 16, 228, 240, 18, s, size=8.2, color=BLUE, bold=True))

    # 对比条
    now = ["人找工具", "人取数", "人判断", "人执行", "人记录"]
    cw = 140
    x = 108
    for i, s in enumerate(now):
        ops.append(rect(x, 286, cw, 30, fill=WHITE, line=(226, 233, 243), lw=0.75, r=4))
        ops.append(txt(x, 293, cw, 16, s, size=9, color=(120, 132, 150), align=1))
        if i < 4:
            ops.append(arrow(x + cw + 2, 301, 10, (206, 214, 226), 6))
        x += cw + 14
    ops.append(txt(56, 293, 40, 16, "现在", size=8.5, color=MUTE))

    tgt = ["模型取证", "人做决策", "受控执行", "自动留痕"]
    tw = 180
    x = 108
    for i, s in enumerate(tgt):
        ops.append(rect(x, 334, tw, 30, fill=BLUE_XL, line=BLUE_L, lw=0.9, r=4))
        ops.append(txt(x, 341, tw, 16, s, size=9.5, color=BLUE, bold=True, align=1))
        if i < 3:
            ops.append(arrow(x + tw + 2, 349, 10, BLUE_M, 6))
        x += tw + 14
    ops.append(txt(56, 341, 40, 16, "目标", size=8.5, color=BLUE, bold=True))

    ops.append(rect(ML, 422, MR - ML, 48, fill=BLUE_XL, line=None, r=4))
    ops.append(rect(ML, 422, 3.5, 48, fill=BLUE))
    ops.append(txt(ML + 18, 434, 810, 24,
                   "缺的不是又一个聊天框，而是一个能取证、能动手、但动手受管控的工作台。",
                   size=12, color=INK, bold=True))
    page_foot("02", ops)
    return ops


# ================= 3 产品定位 =================
def p_position():
    ops = [pic(0, 0, W, H, "bg_light.png")]
    page_head("03", "产品定位", "POSITIONING", ops)
    ops.append(txt(ML, 100, 560, 28, "本地直连、无中控后台的 AI 运维工作台。",
                   size=15, color=INK, bold=True))

    rows = [
        ("原则一", "本地优先", "连接、凭据、历史全部留在本机；无服务端，凭据经系统钥匙串加密，不进 AI 上下文。"),
        ("原则二", "单一出口", "UI 与 AI 工具共用同一套 Connector 层，共享连接、超时、只读守卫与审计。"),
        ("原则三", "受控执行", "模型只决定「做什么」，执行与放行留在主进程与用户手里；换模型不改变安全边界。"),
    ]
    for i, (k, t, d) in enumerate(rows):
        y = 144 + i * 84
        card(56, y, 520, 72, ops)
        ops.append(rect(56, y, 3, 72, fill=BLUE))
        ops.append(txt(72, y + 8, 60, 12, k, size=8.5, color=BLUE, bold=True, spc=0.8))
        ops.append(txt(72, y + 22, 200, 18, t, size=12, color=INK, bold=True))
        ops.append(txt(72, y + 44, 480, 22, d, size=8.6, color=DIM, line=1.45))

    ops.append(pic(600, 140, 300, 250, "illo_local.png"))
    ops.append(txt(600, 396, 300, 16, "凭据存系统钥匙串；数据与历史不出本机。", size=7.8,
                   color=MUTE))

    ops.append(rect(ML, 416, MR - ML, 56, fill=(250, 251, 253), line=EDGE, lw=0.75, r=4))
    ops.append(txt(ML + 14, 424, 70, 14, "不是什么", size=8.5, color=MUTE, bold=True, spc=0.8))
    neg = ["不是通用聊天客户端", "不是 Web 中控平台", "不是无人值守的自动修复"]
    x = 132
    for s in neg:
        ops.append(txt(x, 422, 18, 16, "×", size=9, color=ORANGE, bold=True))
        ops.append(txt(x + 15, 422, 230, 16, s, size=8.6, color=BODY))
        x += 250
    ops.append(txt(ML + 14, 446, 800, 16,
                   "没有工具调用就只是建议；凭据与业务数据不出本机；重大变更必须人工批准。",
                   size=8, color=MUTE))
    page_foot("03", ops)
    return ops


# ================= 4 架构 =================
def p_arch():
    ops = [pic(0, 0, W, H, "bg_light.png")]
    page_head("04", "三进程分层，唯一连接出口", "ARCHITECTURE", ops)

    def band(y, h, label, sub):
        ops.append(txt(ML, y + 6, 70, 12, label, size=9, color=DIM, bold=True, spc=0.6))
        ops.append(txt(ML, y + 22, 70, 12, sub, size=7, color=MUTE, font=MONO))
        ops.append(rect(132, y, MR - 132, h, fill=WHITE, line=EDGE, lw=0.75, r=4))

    band(104, 62, "渲染层", "RENDERER")
    xs = ((148, 148, "连接树"), (308, 140, "工作区 Tab"), (460, 130, "AI 面板"),
          (602, 292, "仪表盘 · 巡检 · 发布"))
    for (x, w, s) in xs:
        ops.append(rect(x, 120, w, 32, fill=CARD, line=BLUE_L, lw=0.75, r=3))
        ops.append(txt(x, 127, w, 18, s, size=9, color=BODY, align=1))

    ops.append(rect(300, 168, 360, 22, fill=HL, line=BLUE_L, lw=0.75, r=11))
    ops.append(txt(300, 172, 360, 15, "preload IPC 契约（白名单）", size=7.8, color=BLUE,
                   bold=True, align=1))
    ops.append(varrow(214, 168, 30, BLUE_M, 7))
    ops.append(varrow(790, 168, 30, BLUE_M, 7))

    band(198, 96, "主进程", "MAIN")
    chain = [("Controller", 158, 102, False), ("Service", 284, 94, False),
             ("Model", 402, 82, False), ("Connector", 540, 118, True)]
    for (lb, x, w, solid) in chain:
        ops.append(rect(x, 210, w, 34, fill=BLUE if solid else CARD,
                        line=BLUE if solid else BLUE_L, lw=1.0 if solid else 0.75, r=3))
        ops.append(mono(x, 218, w, 18, lb, size=9, color=WHITE if solid else BODY,
                        bold=solid, align=1))
        if not solid:
            ops.append(arrow(x + w + 6, 227, 14, BLUE_M, 6))
    ops.append(rect(680, 210, 208, 34, fill=BLUE_XL, line=BLUE, lw=1.0, r=3))
    ops.append(txt(680, 218, 208, 18, "MCP Server · 50+ 工具", size=9, color=BLUE,
                   bold=True, align=1))
    ops.append(hline(158, 254, 730, EDGE, 0.6))
    for i, s in enumerate(("Scope 作用域", "审批", "审计", "只读守卫")):
        pill(158 + i * 124, 260, 114, 22, s, ops, size=7.6, color=TEAL, border=(186, 226, 220))
    ops.append(txt(680, 262, 208, 18, "模型进程无任何执行能力", size=7.4, color=MUTE, align=1))

    ops.append(varrow(300, 296, 26, BLUE_M, 7))
    ops.append(mono(316, 300, 150, 16, "ACP / stdio JSON-RPC", size=7.5, color=BLUE_M))
    ops.append(varrow(700, 296, 26, BLUE_M, 7))
    ops.append(txt(716, 300, 160, 16, "固定命令 / 驱动", size=7.5, color=MUTE))

    ops.append(rect(132, 322, 356, 66, fill=(253, 246, 236), line=WARN_LN, lw=0.75, r=4))
    ops.append(txt(148, 331, 220, 18, "DeepSeek Harness 推理子进程", size=9, color=WARN_TX,
                   bold=True))
    ops.append(txt(148, 351, 324, 26, "只发工具调用意图；无文件、网络、命令执行权",
                   size=8, color=(150, 110, 70)))

    ops.append(rect(500, 322, 404, 66, fill=WHITE, line=EDGE, lw=0.75, r=4))
    for i, s in enumerate(("MySQL", "PostgreSQL", "SQLite", "MongoDB", "Redis", "SSH", "Docker")):
        col, row = i % 4, i // 4
        w = len(s) * 5.2 + 14
        x = 512 + col * 96
        y = 330 + row * 26
        ops.append(rect(x, y, w, 20, fill=CARD, line=BLUE_L, lw=0.6, r=3))
        ops.append(mono(x, y + 3, w, 14, s, size=6.8, color=DIM, align=1))

    ops.append(rect(ML, 400, MR - ML, 54, fill=HL, line=EDGE, lw=0.75, r=4))
    ops.append(txt(ML + 16, 407, 120, 14, "关键约束", size=8.5, color=BLUE, bold=True, spc=1.0))
    ops.append(txt(ML + 16, 423, 820, 24,
                   "不 fork 引擎源码；用 profile patch 剔除引擎自带的本地执行工具，只保留内核与协议层——"
                   "否则等于绕过全部审批。",
                   size=9, color=BODY, line=1.45))
    page_foot("04", ops)
    return ops


# ================= 5 技术栈 =================
def p_stack():
    ops = [pic(0, 0, W, H, "bg_light.png")]
    page_head("05", "基于什么做：五层技术栈", "TECH STACK", ops)

    layers = [
        ("01", "桌面运行时", "Electron 45 + electron-vite 6", "本地凭据、SSH 隧道、文件访问必须在客户端完成"),
        ("02", "前端", "React 19 + TS + Zustand + Tailwind", "CodeMirror / xterm.js 支撑 SQL、终端与日志工作区"),
        ("03", "AI 内核", "@deepseek-ai/dsh 0.2.3-alpha.2", "主进程作 ACP Client，stdio JSON-RPC 驱动推理子进程"),
        ("04", "工具协议", "MCP Server（主进程侧）", "50+ 工具统一 JSON Schema、写标记、错误码与审计"),
        ("05", "数据访问", "mysql2 / pg / node:sqlite / mongodb", "ioredis / ssh2；Docker 不接 socket，走 SSH 固定命令"),
    ]
    for i, (n, t, tech, why) in enumerate(layers):
        y = 112 + i * 58
        ops.append(rect(56, y, 196, 50, fill=BLUE_XL, line=BLUE_L, lw=0.75, r=4))
        ops.append(txt(68, y + 18, 26, 14, n, size=7.5, color=BLUE, bold=True, font=MONO))
        ops.append(txt(94, y + 15, 152, 18, t, size=9.8, color=INK, bold=True))
        ops.append(txt(272, y + 8, 380, 16, tech, size=8.4, color=BLUE, bold=True))
        ops.append(txt(272, y + 26, 380, 16, why, size=7.8, color=DIM))

    ops.append(txt(674, 104, 230, 14, "选型理由", size=8.5, color=BLUE, bold=True, spc=1.0))
    reasons = [
        ("可替换", "ACP 把模型运行时与业务工具解耦"),
        ("可审计", "工具在主进程执行，才能统一 scope、审批、审计"),
        ("本地优先", "Electron 直接管本地凭据、SSH 与文件，无需中控"),
    ]
    for i, (t, d) in enumerate(reasons):
        y = 124 + i * 66
        card(674, y, 230, 58, ops)
        ops.append(txt(686, y + 8, 206, 16, t, size=9, color=TEAL, bold=True))
        ops.append(txt(686, y + 26, 208, 26, d, size=7.6, color=DIM, line=1.45))

    ops.append(rect(674, 320, 230, 84, fill=BLUE_XL, line=None, r=4))
    ops.append(rect(674, 320, 2, 84, fill=BLUE))
    ops.append(txt(690, 320, 202, 84,
                   "技术栈决定能力上限；\n安全边界由主进程的治理层决定，\n换模型不动这一层。",
                   size=8.6, color=INK, line=1.65, anchor=1))

    ops.append(rect(ML, 408, MR - ML, 56, fill=(250, 251, 253), line=EDGE, lw=0.75, r=4))
    ops.append(txt(ML + 14, 415, 80, 14, "不是什么", size=8.5, color=MUTE, bold=True, spc=0.8))
    negs = ["不是 Navicat / Xshell / Dify 的二次开发",
            "未使用 LangChain / LangGraph 等编排框架",
            "不是把模型放进主进程：它只有协议通道"]
    for i, s in enumerate(negs):
        x = ML + 14 + i * 288
        ops.append(txt(x, 434, 12, 14, "×", size=8, color=ORANGE, bold=True))
        ops.append(txt(x + 12, 433, 268, 20, s, size=8, color=BODY))
    page_foot("05", ops)
    return ops


# ================= 6 工具调用 =================
def p_tools():
    ops = [pic(0, 0, W, H, "bg_light.png")]
    page_head("06", "工具编排：模型只有意图", "TOOLING", ops)

    ops.append(txt(ML, 100, 420, 14, "50+个 MCP 工具，按能力分九类", size=9, color=BODY, bold=True))
    cats = ["查询执行", "SSH / SFTP", "脚本执行", "Docker / Compose", "服务管理",
            "发布", "巡检诊断", "故障处置", "知识检索"]
    x = ML
    for s in cats:
        w = len(s) * 7.6 + 18
        ops.append(rect(x, 122, w, 26, fill=CARD, line=BLUE_L, lw=0.7, r=3))
        ops.append(txt(x, 127, w, 16, s, size=7.8, color=BODY, align=1))
        x += w + 7

    cards4 = [
        ("统一契约", "JSON Schema 入参、写操作显式标记、\n错误码统一，模型拿到的是摘要"),
        ("执行归属", "scope、审批、审计都在主进程；\n模型只能输出调用意图"),
        ("会话生命周期", "工具集变化按哈希重建会话，\n模型始终看得见新工具"),
        ("双模式", "Copilot 建议→确认→应用；\nAgent 多步取证→结论 + 证据链"),
    ]
    for i, (t, d) in enumerate(cards4):
        x = 56 + i * 212
        card(x, 158, 200, 76, ops)
        ops.append(txt(x + 12, 166, 180, 16, t, size=9, color=BLUE, bold=True))
        ops.append(txt(x + 12, 186, 178, 42, d, size=7.6, color=DIM, line=1.5))

    ops.append(txt(ML, 250, 220, 14, "一次工具调用的时序", size=9, color=BODY, bold=True))
    seq = [("模型意图", "发 ACP 请求", "plain"), ("MCP Server", "校验入参与写标记", "plain"),
           ("scope 校验", "越界即拒", "tint"), ("人工审批", "仅写操作 · 60 秒", "solid"),
           ("Connector", "真正执行", "plain"), ("摘要 + 审计", "回传模型", "plain")]
    w, gap = 126, 14
    x = ML
    for i, (t, s, st) in enumerate(seq):
        fill = {"plain": WHITE, "tint": BLUE_XL, "solid": BLUE}[st]
        line = {"plain": EDGE, "tint": BLUE, "solid": BLUE}[st]
        ops.append(rect(x, 276, w, 52, fill=fill, line=line, lw=1.0 if st != "plain" else 0.75, r=4))
        ops.append(txt(x, 284, w, 18, t,
                       size=9, color=WHITE if st == "solid" else (BLUE if st == "tint" else INK),
                       bold=True, align=1, font=None if not _is_ascii(t) else MONO))
        ops.append(txt(x, 304, w, 18, s, size=7.2,
                       color=(226, 236, 255) if st == "solid" else DIM, align=1))
        if i < len(seq) - 1:
            ops.append(arrow(x + w + 2, 302, 10, BLUE_M, 6))
        x += w + gap

    ops.append(rect(56, 344, 300, 54, fill=(253, 246, 236), line=WARN_LN, lw=0.75, r=4))
    ops.append(txt(68, 352, 280, 16, "拒绝也有审计", size=8.5, color=WARN_TX, bold=True))
    ops.append(txt(68, 369, 278, 22, "scope 越界、审批拒绝、超时，三种情况都落 JSONL", size=7.6,
                   color=(150, 110, 70), line=1.4))
    ops.append(rect(368, 344, 536, 54, fill=HL, line=EDGE, lw=0.75, r=4))
    ops.append(txt(380, 352, 516, 16, "普通 function calling 把执行权交给模型；这里模型只有「意图」",
                   size=8.5, color=INK, bold=True))
    ops.append(txt(380, 369, 512, 22, "换模型、换 Agent 运行时，审批、作用域与审计都不需要重写", size=7.6,
                   color=DIM))

    ops.append(txt(ML, 416, 848, 16,
                   "工具按连接类型动态加载：未连接的类型不会出现在模型可选列表里；"
                   "所有调用都会进入可视时间线。", size=8, color=MUTE))
    ops.append(txt(ML, 436, 848, 16,
                   "同一份记录，模型在上下文里看到的是摘要，用户在界面上看到的是可展开的完整步骤。",
                   size=8, color=MUTE))
    page_foot("06", ops)
    return ops


# ================= 7 上下文 =================
def p_context():
    ops = [pic(0, 0, W, H, "bg_light.png")]
    page_head("07", "上下文是拼装出来的", "CONTEXT", ops)
    ops.append(txt(ML, 102, 560, 16, "六层拼装流水线：每层都可单独裁剪、关闭或脱敏", size=9,
                   color=BODY, bold=True))

    stages = [
        ("01", "角色提示词", "通用 / DBA / 主机 / 巡检\n只追加，不改工具集"),
        ("02", "作用域说明", "当前连接 · 环境\n只读或可写"),
        ("03", "连接级记忆", "最近 5 条脱敏摘要\n可开关 · 可清空"),
        ("04", "历史任务摘要", "压缩长会话\n保留结论与证据"),
        ("05", "附件与图片", "PDF / Word / CSV\n限 5MB · 校验文件头"),
        ("06", "用户问题", "最后拼入\n权重最高"),
    ]
    w, gap = 128, 10
    x = ML
    for i, (n, t, d) in enumerate(stages):
        ops.append(rect(x, 136, w, 92, fill=CARD if i < 5 else BLUE_XL,
                        line=EDGE if i < 5 else BLUE, lw=0.75 if i < 5 else 1.0, r=4))
        ops.append(txt(x + 10, 144, 24, 12, n, size=7, color=BLUE, bold=True, font=MONO))
        ops.append(txt(x + 10, 160, 108, 16, t, size=9.2, color=INK, bold=True))
        ops.append(txt(x + 10, 180, 110, 40, d, size=7.2, color=DIM, line=1.45))
        if i < 5:
            ops.append(arrow(x + w + 1, 182, 12, BLUE_M, 7))
        x += w + gap

    notes = [
        ("连接级记忆", "工具成功后按连接记最近 5 条脱敏摘要：重启可恢复，清空即彻底删除，变更写审计。\n"
                   "刻意不做全量对话记忆，避免旧结论污染新证据。"),
        ("角色差异化", "四类角色只追加提示词，不改工具集、不改审批规则；换角色不会换来更大权限。\n"
                   "角色是提示词前缀，不是权限等级。"),
        ("多模态输入", "PDF / Word / CSV / Markdown 在本地解析；模型不支持图片时自动降级为文字摘要。\n"
                   "降级会明说「未看图」，不假装看过。"),
        ("成本可见", "消费 ACP usage 事件，展示上下文占用、峰值与工具调用次数；超限即截断并提示。\n"
                   "截断先砍低优先级层，不砍用户当前问题。"),
    ]
    for i, (t, d) in enumerate(notes):
        x = 56 + (i % 2) * 430
        y = 248 + (i // 2) * 92
        card(x, y, 420, 84, ops)
        ops.append(txt(x + 14, y + 10, 380, 16, t, size=9.5, color=BLUE, bold=True))
        ops.append(txt(x + 14, y + 31, 392, 48, d, size=8.2, color=DIM, line=1.55))

    ops.append(txt(ML, 436, 800, 16,
                   "长文按问题选段并记录实际读取范围；未读取全文，就不声称全文已读。",
                   size=8.2, color=MUTE))
    page_foot("07", ops)
    return ops


# ================= 8 RAG =================
def p_rag():
    ops = [pic(0, 0, W, H, "bg_light.png")]
    page_head("08", "RAG：敢说不知道", "RETRIEVAL", ops)
    ops.append(pic(52, 106, 330, 246, "illo_funnel.png"))
    ops.append(txt(52, 356, 330, 30, "命中的是章节级片段，回答必须带出处；\n无匹配、冲突或过期时不硬答。",
                   size=8.2, color=MUTE, line=1.5))

    rows = [
        ("索引来源", "人工审核通过的故障复盘 + 导入的 Markdown 手册，按章节切分建档"),
        ("检索能力", "标题 / 章节 / 正文排序检索，按环境、连接、版本、适用条件多维过滤"),
        ("强制引用", "命中返回章节级引用与片段，可直接定位原文；回答必须带来源"),
    ]
    y = 104
    for t, d in rows:
        ops.append(txt(400, y, 84, 14, t, size=8.5, color=BLUE, bold=True))
        ops.append(txt(400, y + 16, 504, 28, d, size=8.2, color=DIM, line=1.45))
        y += 48

    ops.append(txt(400, 250, 300, 14, "自建评测集：38 份手册 · 76 章节 · 26 组查询", size=7.8,
                   color=MUTE))
    metrics = [("Top-1", "18/18"), ("Top-3", "18/18"), ("引用正确", "18/18"), ("无答案", "3/3")]
    for i, (k, v) in enumerate(metrics):
        x = 400 + i * 124
        card(x, 268, 114, 50, ops, fill=WHITE)
        ops.append(txt(x + 10, 274, 96, 12, k, size=7, color=MUTE))
        ops.append(txt(x + 10, 286, 96, 22, v, size=13, color=BLUE, bold=True))

    ops.append(txt(400, 328, 300, 14, "四种负例，全部显式提示，不硬答", size=8.5, color=BODY,
                   bold=True))
    x = 400
    for c in ("无匹配", "仅过期资料", "资料冲突", "来源读取失败"):
        w = len(c) * 7.6 + 16
        ops.append(rect(x, 348, w, 22, fill=WARN_BG, line=WARN_LN, lw=0.7, r=3))
        ops.append(txt(x, 353, w, 14, c, size=7.4, color=WARN_TX, align=1))
        x += w + 7

    ops.append(rect(400, 382, 504, 66, fill=HL, line=EDGE, lw=0.75, r=4))
    ops.append(txt(412, 389, 110, 14, "已知限制", size=8, color=ORANGE, bold=True, spc=0.8))
    ops.append(txt(412, 405, 480, 40,
                   "关键词检索对「含通用词但资料集没有答案」的问题会返回弱相关命中；\n"
                   "后续加相关性阈值或语义检索。文档只作参考数据，不能作为执行指令。",
                   size=7.6, color=(120, 96, 76), line=1.42))
    page_foot("08", ops)
    return ops


# ================= 9 安全治理 =================
def p_security():
    ops = [pic(0, 0, W, H, "bg_light.png")]
    page_head("09", "安全治理：敢上生产", "GOVERNANCE", ops)
    ops.append(pic(48, 110, 258, 243, "illo_gate.png"))
    ops.append(txt(48, 368, 268, 40, "安全不靠提示词约束模型，\n而靠「模型没有执行权」本身。",
                   size=8.2, color=MUTE, line=1.5))

    ops.append(txt(320, 102, 140, 14, "四层收紧", size=8.5, color=BLUE, bold=True, spc=1.0))
    layers = [
        ("L1", "默认拒绝", "所有工具默认不可用，按任务显式开放"),
        ("L2", "作用域限制", "连接、库、表、路径逐级限定，越界即拒"),
        ("L3", "执行层守卫", "SQL 解析器拦 DDL / 多语句 / 无 WHERE 写；Mongo、Redis 白名单"),
        ("L4", "系统层兜底", "生产账号只读，最后一道物理防线"),
    ]
    y = 124
    for n, t, d in layers:
        ops.append(txt(320, y - 1, 24, 14, n, size=8, color=BLUE, bold=True, font=MONO))
        ops.append(txt(348, y - 2, 130, 16, t, size=9, color=INK, bold=True))
        ops.append(txt(348, y + 13, 556, 16, d, size=8, color=DIM))
        y += 34

    ops.append(rect(320, 268, 584, 76, fill=HL, line=EDGE, lw=0.75, r=4))
    ops.append(txt(334, 275, 120, 14, "两阶段审批", size=8.5, color=BLUE, bold=True, spc=0.8))
    ops.append(txt(334, 292, 558, 46,
                   "预览生成 60 秒一次性审批 ID → 执行前复核脚本哈希、容器状态、连接信息，任一变化即拒；\n"
                   "生产环境需二次输入连接名。",
                   size=8, color=BODY, line=1.5))

    ops.append(rect(320, 352, 584, 44, fill=WHITE, line=EDGE, lw=0.75, r=4))
    ops.append(txt(334, 359, 70, 14, "审计", size=8.5, color=BLUE, bold=True, spc=0.8))
    ops.append(txt(334, 376, 556, 16,
                   "JSONL 落盘：工具名、耗时、结果状态、审批结论；脱敏，不含凭据与数据内容",
                   size=8, color=DIM))

    ops.append(rect(320, 404, 584, 58, fill=(250, 251, 253), line=EDGE, lw=0.75, r=4))
    ops.append(txt(334, 410, 120, 14, "工程细节", size=8, color=MUTE, bold=True, spc=0.8))
    ops.append(txt(334, 427, 556, 28,
                   "IPC 来源校验 · CSP · 渲染进程沙箱 · 导航与新窗口拦截；定时 AI 会话强制无工具、90 秒超时。",
                   size=7.6, color=DIM, line=1.4))
    page_foot("09", ops)
    return ops


# ================= 10 能力地图 + 演示 =================
def p_map():
    ops = [pic(0, 0, W, H, "bg_light.png")]
    page_head("10", "能力地图与 3 分钟演示", "DEMO", ops)

    quads = [
        ("icon_db.png", "数据工作台",
         "MySQL / PostgreSQL / SQLite / MongoDB / Redis；多标签 SQL、分页导出、执行计划、图表看板。\n写操作一律走审批，查询默认只读。"),
        ("icon_term.png", "远程与容器",
         "SSH 终端、SFTP、端口隧道、主机指标；受控脚本、Docker / Compose 部署与健康检查。\n隧道复用同一连接，日志按关键字检索。"),
        ("icon_pulse.png", "运维闭环",
         "定时巡检、诊断剧本、告警聚合降噪、故障恢复、发布前后检查、存储治理、交接班。\n每个剧本都有成功判定与回滚点。"),
        ("icon_star.png", "AI 能力",
         "Copilot / Agent 双模式、多 Agent 协作、上下文记忆、知识检索、附件与图片输入。\n多 Agent 可并行取证，主 Agent 汇总。"),
    ]
    for i, (ic, t, d) in enumerate(quads):
        x = 56 + (i % 2) * 430
        y = 102 + (i // 2) * 126
        card(x, y, 418, 116, ops)
        ops.append(pic(x + 14, y + 14, 24, 24, ic))
        ops.append(txt(x + 46, y + 15, 340, 20, t, size=11.5, color=INK, bold=True))
        ops.append(txt(x + 14, y + 46, 388, 64, d, size=8.4, color=DIM, line=1.55))

    ops.append(rect(ML, 368, MR - ML, 96, fill=HL, line=EDGE, lw=0.75, r=4))
    ops.append(txt(ML + 14, 376, 260, 14, "演示脚本 · 严格控制在 3 分钟", size=8.5, color=BLUE,
                   bold=True, spc=0.6))
    steps = [("建连接", "20s"), ("Copilot 出 SQL", "30s"), ("Agent 主机诊断", "60s"),
             ("写操作审批", "40s"), ("审计与知识库", "30s")]
    x = ML + 14
    for i, (s, tm) in enumerate(steps):
        ops.append(oval(x, 402, 7, 7, fill=BLUE))
        ops.append(txt(x - 4, 414, 150, 16, s, size=8.4, color=INK, bold=True))
        ops.append(txt(x - 4, 430, 150, 14, tm, size=7.2, color=MUTE))
        if i < 4:
            ops.append(arrow(x + 10, 406, 148, BLUE_L, 4))
        x += 166
    ops.append(txt(ML + 14, 448, 850, 14,
                   "现场异常不排障：直接放录屏；演示库用固定测试数据；每步只讲一个结论。",
                   size=7.4, color=MUTE))
    page_foot("10", ops)
    return ops


# ================= 11 工程化 =================
def p_engineering():
    ops = [pic(0, 0, W, H, "bg_light.png")]
    page_head("11", "工程化：按规格交付", "ENGINEERING", ops)

    stats = [("60+", "份 spec（001–062）\n每份含四件套"), ("970", "项测试通过\n64 项按环境跳过"),
             ("8.4 万", "行 TypeScript\n357 个源文件"), ("120+", "个测试文件\n含 Docker 真机套件")]
    for i, (v, lb) in enumerate(stats):
        x = 56 + i * 212
        ops.append(txt(x, 100, 190, 40, v, size=24, color=BLUE, bold=True, spc=-0.5))
        ops.append(txt(x, 142, 196, 36, lb, size=8, color=MUTE, line=1.4))

    ops.append(pic(56, 186, 226, 166, "illo_docs.png"))
    ops.append(txt(56, 358, 240, 44,
                   "每份 spec 含 spec / plan / tasks / test-report；\n阶段测试不通过，不进入下一阶段。",
                   size=7.8, color=MUTE, line=1.5))

    ops.append(hline(ML, 182, MR - ML, EDGE, 0.6))
    ops.append(oval(310, 192, 5, 5, fill=ORANGE))
    ops.append(txt(322, 188, 200, 14, "踩过的坑", size=8.5, color=ORANGE, bold=True, spc=1.0))
    pits = [
        ("引擎自带本地执行工具", "必须用 profile 显式剔除，否则等于绕过全部审批。"),
        ("部署成功但容器退出", "被误判为健康；改为连续两次探测通过才算成功。"),
    ]
    y = 208
    for t, d in pits:
        ops.append(rect(310, y, 594, 52, fill=WARN_BG, line=WARN_LN, lw=0.75, r=4))
        ops.append(txt(324, y + 8, 540, 16, t, size=9, color=WARN_TX, bold=True))
        ops.append(txt(324, y + 26, 550, 24, d, size=8, color=(140, 112, 84), line=1.45))
        y += 60

    ops.append(txt(310, 328, 200, 14, "质量数据与下一步", size=8.5, color=DIM, bold=True, spc=0.8))
    ops.append(txt(310, 346, 594, 46,
                   "RAG 评测 Top-1 / Top-3 / 引用正确均为 18/18；安全用例覆盖 scope 外拒绝、无审批写、提示注入。\n"
                   "下一步：Kubernetes / MinIO 深度接入、后台常驻执行、安装包与自动更新。",
                   size=8, color=BODY, line=1.6))

    ops.append(rect(ML, 408, MR - ML, 62, fill=BLUE_XL, line=None, r=4))
    ops.append(rect(ML, 408, 3.5, 62, fill=BLUE))
    ops.append(txt(ML + 18, 419, 810, 42,
                   "这不是一个 demo，而是一套「模型可以换、安全边界不会变」的 AI 应用工程实践。",
                   size=11.5, color=INK, bold=True, line=1.5))
    page_foot("11", ops)
    return ops


# ================= 12 词云 =================
WORDS = [
    ("Kubernetes", 33, TEAL), ("MinIO/S3", 33, TEAL), ("后台常驻", 33, TEAL),
    ("安装发布", 30, ORANGE), ("网络排障", 28, BLUE),
    ("备份恢复演练", 23, BLUE), ("证书与密钥", 23, BLUE), ("配置一致性", 23, BLUE),
    ("容量规划", 22, BLUE), ("日志聚类", 22, PURPLE), ("可观测性与拓扑", 21, PURPLE),
    ("根因分析", 18, PURPLE), ("脚本预检", 18, ORANGE), ("ChatOps", 18, PURPLE),
    ("OCR / 扫描PDF", 17, ORANGE), ("云与 CMDB", 17, BLUE), ("GPU 诊断", 17, PURPLE),
    ("账号治理", 13.5, ORANGE), ("补丁升级", 13.5, BLUE), ("数据库维护", 13.5, BLUE),
    ("环境回收", 13.5, BLUE), ("容灾演练", 13.5, BLUE), ("脚本 IDE", 13.5, ORANGE),
    ("多主机批量", 13.5, BLUE), ("Windows 服务", 13.5, BLUE),
]


def _cloud_ops(ops, box=(58, 128, 900, 402)):
    """螺旋布局的简易词云：按字号由大到小依次落位，矩形互不重叠。"""
    from PIL import ImageFont

    x0, y0, x1, y1 = box
    cx, cy = (x0 + x1) / 2, (y0 + y1) / 2
    placed = []
    font = ImageFont.truetype(r"C:\Windows\Fonts\msyhbd.ttc", 300)

    for s, size, color in WORDS:
        tw = font.getlength(s) * size / 300.0
        th = size * 1.18
        found = None
        for step in range(0, 6000):
            ang = step * 0.28
            rad = 4.6 * ang
            px = cx + rad * math.cos(ang) * 1.62
            py = cy + rad * math.sin(ang) * 0.86
            l, t = px - tw / 2, py - th / 2
            r, b = l + tw, t + th
            if l < x0 or r > x1 or t < y0 or b > y1:
                continue
            pad = 10
            if any(not (r + pad < q[0] or l - pad > q[2] or b + pad < q[1] or t - pad > q[3])
                   for q in placed):
                continue
            found = (l, t)
            placed.append((l, t, r, b))
            break
        if not found:
            found = (cx - tw / 2, cy - th / 2)
            placed.append((found[0], found[1], found[0] + tw, found[1] + th))
        ops.append(txt(found[0] - 6, found[1], tw + 12, th, s, size=size, color=color,
                       bold=True, line=1.05, nowrap=True))


def p_cloud():
    ops = [pic(0, 0, W, H, "bg_light.png")]
    page_head("11", "还没做完的，都在这里", "ROADMAP", ops)
    ops.append(txt(ML, 102, 700, 16,
                   "25 项待开发能力，按优先级排；Kubernetes、MinIO、后台常驻已有首批实现。",
                   size=8.6, color=BODY))

    _cloud_ops(ops)

    legend = [("基础设施与执行", TEAL), ("日常运维场景", BLUE), ("AI 与诊断", PURPLE),
              ("工程化与输入", ORANGE)]
    x = ML
    for s, c in legend:
        ops.append(oval(x, 419, 6, 6, fill=c))
        ops.append(txt(x + 11, 414, 110, 14, s, size=7.4, color=DIM))
        x += 116
    ops.append(txt(ML, 434, 420, 14, "字号 = 优先级；位置不代表依赖关系。", size=7.4, color=MUTE))
    ops.append(txt(620, 428, 284, 20, "谢谢 · 欢迎提问", size=11, color=INK, bold=True, align=2))
    page_foot("11", ops)
    return ops


# ================= 13 备用 =================
def p_backup():
    ops = [pic(0, 0, W, H, "bg_light.png")]
    page_head("12", "备用：演示兜底", "APPENDIX", ops)

    slots = ["01 连接树", "02 SQL 与图表", "03 工具时间线", "04 审批弹层", "05 审计记录"]
    for i, s in enumerate(slots):
        x = 56 + (i % 3) * 288
        y = 102 + (i // 3) * 116
        ops.append(rect(x, y, 272, 104, fill=(250, 252, 255), line=(190, 210, 238), lw=0.9, r=3))
        ops.append(txt(x, y + 38, 272, 16, s, size=9, color=(120, 138, 160), align=1))
        ops.append(txt(x, y + 56, 272, 14, "截图位（拖入截图即可）", size=7.2, color=(170, 184, 200),
                       align=1))

    ops.append(rect(632, 218, 272, 104, fill=BLUE_XL, line=BLUE_L, lw=0.8, r=3))
    ops.append(txt(646, 228, 240, 14, "录屏兜底", size=8.5, color=BLUE, bold=True))
    ops.append(txt(646, 246, 244, 64,
                   "3 分钟录屏（含旁白字幕）放在本页前；\n现场异常直接播放，不现场排障。",
                   size=7.4, color=DIM, line=1.45))

    info = [
        ("演示环境", "只读 MySQL · Redis · SSH 各一；Docker Desktop 可用；引擎与模型配置就绪，无需现场安装。"),
        ("数据准备", "固定测试 SQL、知识库文档、历史审计记录；演示前重置一次，避免现场数据漂移。"),
        ("指标口径", "970 项测试 / 8.4 万行 / 60+ spec / RAG 18-18 / Docker D2 30 项 · D3 14 项；均取自仓库实测。"),
    ]
    for i, (t, d) in enumerate(info):
        x = 56 + i * 288
        y = 346
        card(x, y, 272, 100, ops)
        ops.append(txt(x + 14, y + 12, 240, 16, t, size=9, color=BLUE, bold=True))
        ops.append(txt(x + 14, y + 34, 244, 60, d, size=7.8, color=DIM, line=1.6))
    page_foot("12", ops)
    return ops


PAGES = [
    ("cover", p_cover), ("02", p_pain), ("03", p_position), ("04", p_arch),
    ("05", p_stack), ("06", p_tools), ("07", p_context), ("08", p_rag),
    ("09", p_security), ("10", p_map), ("11", p_cloud), ("12", p_backup),
]

NOTES = {
    "cover": "开场（20 秒）：这是我独立开发的桌面端 AI Agent 应用，不是聊天框套壳。"
             "它把数据库、Redis、SSH、容器这些运维入口收进一个窗口，让模型在权限与审批约束下真正取数和操作。"
             "今天讲三件事：为什么做、怎么保证安全、现在能跑到什么程度。",
    "02": "45 秒：讲一个真实场景——磁盘告警，四个窗口来回切，证据散在截图里。"
          "对比条一句话带过：从「人跑四个工具」变成「模型取证 + 人做决策」。"
          "注意强调：不是让模型替人做决定，而是把它放在最耗时的取证环节。",
    "03": "40 秒：本地优先不只是隐私话术，它决定了架构——所有能力必须在客户端实现，模型反而是可替换的一层。"
          "没有服务端，审批、作用域、审计只能做在本地主进程，安全边界反而更清晰。"
          "「不是什么」三条一句话带过就够。",
    "04": "60 秒：最关键的决策是模型进程里没有任何执行能力，它只能发工具调用请求，真正执行在主进程。"
          "这样安全策略才有唯一收口；换模型甚至换 Agent 运行时，审批、作用域、审计都不用重写。",
    "05": "50 秒：常被问「这是基于哪个框架做的」。准确说：桌面骨架和业务工具自研，AI 推理内核基于 DeepSeek Harness，"
          "通过 ACP 驱动；工具协议用 MCP，但工具实现、权限、审批全在主进程。"
          "没用 LangChain，因为我要的不是把工具塞给模型，而是让模型只能「申请」执行。",
    "06": "60 秒：普通 function calling 是把执行权交给模型；这里模型只持有意图。"
          "比如它想重启容器，只能发一个请求，主进程先看 scope、再看动作是否允许、要不要人工确认，最后才执行。"
          "拒绝也会被记录——这点很多人没想到。",
    "07": "50 秒：记忆和附件是上下文膨胀的主要来源，所以做成独立可裁剪的层，而不是拼成一段长文本。"
          "连接级记忆只留最近 5 条摘要，附件只送当前问题需要的片段，模型不会因为历史太长看不到当前证据。",
    "08": "60 秒：企业知识库最怕模型拿过期文档瞎答，所以过期、冲突、无答案全部做成显式提示。"
          "评测集里专门放了同名不同版本的冲突文档和 scope 外文档；首期指标全过，"
          "但「通用词误命中」这个限制也如实写进报告。",
    "09": "60 秒：这页是我最想讲的。很多 AI 项目把安全做在提示词里，但提示词可以被绕过；"
          "这里模型根本没有执行权——每个写操作都要过预览、审批、状态复核，执行完落审计。"
          "即使被提示注入，它能做的也只是发一个会被拒绝的请求。",
    "10": "3 分钟：不逐页讲功能，直接跑主链路——连接 → 取数 → 诊断 → 审批 → 审计。"
          "重点看两件事：Agent 的工具时间线是否完整，拒绝写操作之后审计里有没有记录。"
          "异常就放录屏，别现场排障。",
    "11": "40 秒：这页不是卖惨，而是说明我知道边界在哪。下一步优先补三块：Kubernetes / MinIO 深度接入、"
          "后台常驻执行、安装包与自动更新。词云大小只代表优先级，不代表工作量。"
          "收尾一句：这些数字里我最看重测试和规格，而不是代码行数——一个人做复杂系统，最容易失控的是范围，"
          "spec 四件套和阶段测试让我能确认一个功能真的能验收。",
    "12": "备用页只在设备出问题时翻：先放录屏，再按截图位讲。",
}


def build_ops():
    return [(name, fn()) for name, fn in PAGES]


