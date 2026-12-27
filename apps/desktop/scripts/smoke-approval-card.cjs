// 144 对话内风险审批卡片 Electron 隔离冒烟脚本（针对隔离构建产物实跑）
const { app, ipcMain } = require('electron')
const { mkdtempSync, writeFileSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join, resolve } = require('node:path')
const assert = require('node:assert/strict')

const profile = mkdtempSync(join(tmpdir(), 'ops144-'))
app.setPath('userData', profile)
app.setPath('sessionData', profile)
app.setAppPath(join(__dirname, '..'))
for (const key of Object.keys(process.env)) {
  if (/^(OPSWHARF_|DSH_|DEEPSEEK_|AWS_|OPS_TEST_|ELECTRON_RENDERER_URL)/.test(key)) delete process.env[key]
}

const at = new Date().toISOString()
const host = { id: 'h1', name: '测试主机-01', type: 'ssh', env: 'test', host: '10.0.0.12', port: 22, updatedAt: at }
const errors = []
const approvalResponses = []
const revokeCalls = []
let activeGrants = []

const handle = ipcMain.handle.bind(ipcMain)
const overrides = {
  'ai:status': () => ({ configured: true, state: 'ready', provider: 'deepseek', model: 'mock-144', imageInput: false, error: null, version: 'mock' }),
  'ai:start': () => ({ sessionId: 'sess-144', copilotSessionId: 'cop-144' }),
  'ai:usage': () => ({ agent: { percent: 12 }, copilot: { percent: 3 } }),
  'ai:models': () => ({ providers: [], active: null, presets: [], imageInput: false, error: null }),
  'ai:policy': () => ({ deniedWriteTools: [], requireProdConfirm: true, subagentEnabled: false }),
  'ai:memory': () => ({ entries: [], total: 0, updatedAt: null }),
  'ai:governanceOverview': () => ({ at: Date.now(), partial: false, calls: 0, failures: 0, denied: 0, throttled: 0, manual: 0, p95Ms: null, overdue: 0, unknownAge: 0, alerts: [] }),
  'ai:listApprovalGrants': () => activeGrants,
  'ai:revokeApprovalGrant': (_, input) => {
    revokeCalls.push(input)
    activeGrants = []
    return { revoked: 1, grants: [] }
  },
  'ai:approval': (_, input) => {
    approvalResponses.push(input)
  },
  'connections:list': () => [host],
  'alerts:list': () => [],
  'alerts:rules': () => [],
  'scheduled:list': () => [],
  'scheduled:runs': () => []
}

ipcMain.handle = (channel, fn) =>
  handle(channel, overrides[channel] ? overrides[channel] : fn)

writeFileSync(join(profile, 'connections.json'), JSON.stringify({ version: 1, connections: [host] }))

const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const fail = (err) => {
  console.error('FAIL 144 smoke:', err)
  app.exit(1)
}
setTimeout(() => fail(new Error('144 smoke timeout (45s)')), 45_000).unref()

app.on('browser-window-created', (_, win) => {
  const wc = win.webContents
  wc.on('console-message', (_e, level, msg) => {
    if (level >= 3) errors.push(`console(${level}): ${msg}`)
  })
  wc.on('render-process-gone', (_e, details) => fail(new Error(`renderer gone: ${details.reason}`)))

  wc.once('did-finish-load', async () => {
    const js = (code) => wc.executeJavaScript(code, true)
    const check = async (expr, label, timeout = 10_000) => {
      const end = Date.now() + timeout
      while (Date.now() < end) {
        if (await js(`Boolean(${expr})`)) return
        await wait(80)
      }
      throw new Error(`timeout waiting for: ${label} (${expr})`)
    }

    try {
      await check('window.api && typeof window.api.ai.listApprovalGrants === "function" && typeof window.api.ai.revokeApprovalGrant === "function"', 'preload whitelist')
      await check('document.querySelector("aside[aria-label=\\"主导航\\"]")', 'main navigation ready')

      // 1. 此时默认在首页（AI 面板收起），注入审批事件，验证顶部非阻塞提醒条 + 一键「前往审批」打开并定位卡片
      const reqId = 'smoke-appr-1'
      const previewHash = 'a'.repeat(64)
      wc.send('ai:event', {
        type: 'approval',
        mode: 'agent',
        sessionId: 'sess-144',
        request: {
          id: reqId,
          title: '更新测试机 Nginx 配置',
          kind: 'edit',
          risk: 'medium',
          env: 'test',
          expiresAt: Date.now() + 55_000,
          planHash: previewHash,
          actionHash: 'b'.repeat(64),
          toolName: 'ops_file_apply',
          category: 'file_write',
          sessionGrantEligible: true,
          sessionGrantScopeLabel: '仅限当前任务 · 测试主机-01 · 文件 / 配置变更 · 最多 10 次',
          target: { connectionId: 'h1', connectionName: '测试主机-01', env: 'test', hostSummary: '10.0.0.12:22' },
          assessment: {
            staticRisk: 'medium',
            aiRisk: 'medium',
            finalRisk: 'medium',
            elevatedByStaticRule: false,
            aiSource: 'heuristic_fallback',
            intentSummary: '更新 /home/ops/app.conf 端口配置',
            reasons: ['按 ops_file_apply 确定性基线定级为 medium'],
            impactScope: '目标：测试主机-01（测试环境）',
            precheckSummary: '预演与前置检查已通过',
            rollbackStrategy: '写前备份可恢复',
            verifyStrategy: '回读 SHA-256 哈希',
            reversibility: 'auto',
            matchedRules: []
          },
          preview: {
            previewId: 'pv-smoke-1',
            planHash: previewHash,
            previewHash,
            source: 'dry_run_135',
            tool: 'ops_file_apply',
            status: 'ready',
            intentSummary: '更新 /home/ops/app.conf 端口配置',
            target: { connectionId: 'h1', connectionName: '测试主机-01', env: 'test', resourceType: 'host_file', resourceId: '/home/ops/app.conf' },
            changes: ['listen 8080 -> 8081'],
            diffs: [{ kind: 'file', target: '/home/ops/app.conf', operation: 'update', unifiedDiff: '-listen 8080\n+listen 8081', truncated: false, untrusted: true }],
            packageChanges: [],
            affectedServices: [],
            conflicts: [],
            warnings: [],
            verification: { mode: 'automated', checks: ['回读哈希'] },
            rollback: { supported: true, automatic: false, backupWillBeCreated: true, summary: '写前备份可恢复' },
            evidenceRef: 'preview:smoke-1',
            expiresAt: Date.now() + 55_000
          },
          options: [
            { optionId: 'allow_once', name: '允许一次', kind: 'allow_once' },
            { optionId: 'allow_session', name: '本次对话允许', kind: 'allow_session' },
            { optionId: 'reject_once', name: '拒绝', kind: 'reject_once' }
          ]
        }
      })

      // 面板收起态应立即弹出顶部非阻塞提醒条，点击「前往审批」展开 AI 面板并定位到对话内卡片
      await check(`document.querySelector('[data-approval-banner="${reqId}"]')`, 'non-blocking top approval banner')
      await js(`[...document.querySelectorAll('[data-approval-banner="${reqId}"] button')].find(b => b.innerText.includes('前往审批')).click()`)

      await check(`document.querySelector('[data-approval-card="pending"][data-approval="${reqId}"]')`, 'inline approval card')
      await check(`document.querySelector('[data-change-preview="pv-smoke-1"]')`, '135 ChangePreviewBlock reused')
      const heading = await js(`document.querySelector('[data-assessment-heading]')?.textContent || ''`)
      assert.equal(heading.trim(), '确定性规则与预演风险评估')

      // 2. 验证 M144-6：按 Esc 触发审批拒绝且不收起 AI 面板
      await js(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))`)
      await check(`document.querySelector('.ai-panel')?.offsetWidth > 0`, 'AI panel stays open after Esc reject')
      await wait(150)
      assert.equal(approvalResponses.length, 1)
      assert.equal(approvalResponses[0].id, reqId)
      assert.equal(approvalResponses[0].optionId, null)

      wc.send('ai:event', {
        type: 'approval_resolved',
        mode: 'agent',
        sessionId: 'sess-144',
        approvalId: reqId,
        level: 'denied',
        title: '更新测试机 Nginx 配置',
        toolName: 'ops_file_apply',
        category: 'file_write',
        finalRisk: 'medium',
        resolvedAt: Date.now()
      })
      await check(`document.querySelector('[data-approval-card="resolved"][data-approval-id="${reqId}"]')`, 'resolved receipt card')

      // 3. 验证活跃会话授权条展示 hitCount/maxHits 与全部撤销 + 硬拦截只读卡
      activeGrants = [{
        grantId: 'grant-smoke-1',
        sessionId: 'sess-144',
        taskId: 'task-144',
        connectionId: 'h1',
        connectionName: '测试主机-01',
        env: 'test',
        fullTargetRevision: 'rev-1',
        category: 'file_write',
        categoryLabel: '文件 / 配置变更',
        maxRisk: 'medium',
        taskPlanHash: previewHash,
        createdAt: Date.now(),
        expiresAt: Date.now() + 9 * 60_000,
        hitCount: 2,
        maxHits: 10
      }]
      wc.send('ai:event', { type: 'approval_grants', mode: 'agent', sessionId: 'sess-144', grants: activeGrants })
      await check(`document.querySelector('[data-session-grants-bar]')`, 'session grants bar')
      await js(`document.querySelector('[data-session-grants-bar] button[aria-expanded]').click()`)
      await check(`document.querySelector('[data-session-grants-bar]')?.innerText.includes('已用 2/10 次')`, 'hitCount/maxHits text')
      await js(`[...document.querySelectorAll('[data-session-grants-bar] button')].find(b => b.innerText.includes('全部撤销')).click()`)
      await wait(150)
      assert.equal(revokeCalls.length, 1)
      assert.equal(revokeCalls[0].all, true)

      wc.send('ai:event', {
        type: 'approval_blocked',
        mode: 'agent',
        sessionId: 'sess-144',
        toolName: 'ops_ssh_run_script',
        category: 'terminal_script',
        title: '全盘删除拦截',
        ruleId: 'hb.destructive.find_delete',
        reason: '检测到 find / -delete，已硬拒绝',
        saferAlternatives: ['改用 ops_storage_scan'],
        blockedAt: Date.now()
      })
      await check(`document.querySelector('[data-approval-card="blocked"]')`, 'hard blocked card')
      const blockedHasAllow = await js(`document.querySelector('[data-approval-card="blocked"]').innerText.includes('允许一次')`)
      assert.equal(blockedHasAllow, false)

      // 4. 验证明暗主题切换与窄窗口下零错误
      win.setSize(960, 720)
      await wait(150)
      const darkBtn = '[aria-label="切换到深色模式"]'
      const lightBtn = '[aria-label="切换到浅色模式"]'
      const hasDark = await js(`Boolean(document.querySelector('${darkBtn}'))`)
      if (hasDark) {
        await js(`document.querySelector('${darkBtn}').click()`)
        await check(`document.querySelector('${lightBtn}')`, 'switched to dark mode')
      }

      assert.deepEqual(errors, [])
      console.log('PASS 144 smoke: approval card, ChangePreviewBlock, Esc no-collapse, session grants bar, hard_blocked, dark/narrow verified')
      app.exit(0)
    } catch (err) {
      fail(err)
    }
  })
})

require(join(resolve(process.argv[2]), 'main', 'index.js'))
