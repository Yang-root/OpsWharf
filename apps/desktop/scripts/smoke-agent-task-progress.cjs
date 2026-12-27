// 仅模拟 IPC：验证单轮回复流内的任务进度块、折叠、步骤详情、审批拒绝、取消与断线补齐。
const { app, ipcMain } = require('electron')
const { mkdtempSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join, resolve } = require('node:path')
const assert = require('node:assert/strict')
const profile = mkdtempSync(join(tmpdir(), 'ops104-'))
app.setPath('userData', profile)
app.setPath('sessionData', profile)
app.setAppPath(join(__dirname, '..'))
for (const key of Object.keys(process.env)) {
  if (/^(OPSWHARF_|DSH_|DEEPSEEK_|AWS_|OPS_TEST_|ELECTRON_RENDERER_URL)/.test(key)) delete process.env[key]
}

const T0 = 1_800_000_000_000
const at = () => T0 + 1000
const state = { detail: null, events: [], seq: 0 }
const decisions = []
const calls = { approve: [], cancel: 0, takeover: 0, events: [], resumes: [] }
let wc = null
let nextTaskId = 't1'

function step(id, index, title, status, extra = {}) {
  return {
    id,
    index,
    title,
    description: `${title} 的具体操作与边界`,
    status,
    dependsOn: [],
    toolHints: [],
    expectedOutcome: `${title} 返回可验证结果`,
    risk: 'read',
    approvalRequired: false,
    attempts: status === 'pending' ? 0 : 1,
    maxAttempts: 2,
    evidenceRefs: [],
    artifactRefs: [],
    ...(status === 'in_progress' || status === 'awaiting_approval' || status === 'done' || status === 'failed'
      ? { startedAt: T0, finishedAt: status === 'in_progress' || status === 'awaiting_approval' ? undefined : T0 + 800 }
      : {}),
    ...extra
  }
}

function plan(taskId, version, steps, extra = {}) {
  return {
    id: `plan-${taskId}-${version}`,
    taskId,
    version,
    title: '任务计划',
    goal: '检查主机状态',
    mode: 'agent',
    assumptions: [],
    constraints: [],
    steps,
    planHash: String(version).padStart(64, version === 1 ? 'a' : 'b'),
    createdAt: T0,
    updatedAt: T0,
    ...extra
  }
}

function detail(taskOverrides, steps, planExtra = {}) {
  const task = {
    id: 't1',
    title: '检查主机状态',
    goal: '检查主机状态',
    mode: 'agent',
    driver: 'internal',
    status: 'running',
    planVersion: 1,
    budget: {
      maxSteps: 12,
      maxModelCalls: 24,
      maxToolCalls: 30,
      maxReplans: 2,
      stepTimeoutMs: 120000,
      taskTimeoutMs: 900000,
      usedModelCalls: 2,
      usedToolCalls: 1,
      usedReplans: 0
    },
    modelRef: { providerId: 'deepseek-official', modelId: 'deepseek-flash' },
    role: 'general',
    createdAt: T0,
    startedAt: T0,
    ...taskOverrides
  }
  state.detail = {
    task,
    plan: plan(task.id, 1, steps, { ...planExtra, ...(taskOverrides.planVersion ? { version: taskOverrides.planVersion } : {}) }),
    approval: null
  }
  state.events = []
  state.seq = 0
  return state.detail
}

function eventObject(type, payload, stepId) {
  state.seq += 1
  return {
    id: `evt-${state.seq}`,
    taskId: state.detail.task.id,
    ...(stepId ? { stepId } : {}),
    seq: state.seq,
    type,
    payload,
    createdAt: T0 + state.seq * 100
  }
}

function appendQuiet(type, payload, stepId) {
  const event = eventObject(type, payload, stepId)
  state.events.push(event)
  return event
}

function pushEvent(type, payload, stepId) {
  const event = appendQuiet(type, payload, stepId)
  wc.send('agentTask:event', { taskId: state.detail.task.id, event, background: !!state.detail.task.backgroundAt })
  return event
}

const overrides = {
  'connections:list': () => [],
  'ai:status': () => ({
    state: 'ready',
    configured: true,
    imageInput: false,
    version: null,
    provider: 'deepseek-official',
    model: '本地模拟',
    error: null
  }),
  'ai:start': () => ({ sessionId: 'mock-agent', copilotSessionId: 'mock-copilot' }),
  'ai:approval': (_, input) => decisions.push(input),
  'ai:listApprovalGrants': () => [],
  'ai:prompt': (_,input) => {
    if (input.resume) calls.resumes.push(input)
    return { accepted: true, taskId: nextTaskId }
  },
  'agentTask:list': () => state.detail ? [{...state.detail.task,stepCount:state.detail.plan.steps.length,
    doneCount:state.detail.plan.steps.filter(s=>s.status==='done').length}] : [],
  'agentTask:background': (_, input) => {
    assert.equal(input.taskId,state.detail.task.id)
    state.detail.task.backgroundAt=Date.now()
    pushEvent('background',{at:state.detail.task.backgroundAt})
    return state.detail
  },
  'ai:usage': () => ({
    agent: { used: null, size: null, percent: 7, peakUsed: null, samples: 0, requests: 1, toolCalls: 1, updatedAt: null },
    copilot: { used: null, size: null, percent: 3, peakUsed: null, samples: 0, requests: 0, toolCalls: 0, updatedAt: null }
  }),
  'ai:models': () => ({ providers: [], active: null, presets: [], imageInput: false, error: null }),
  'agentTask:get': (_, input) => {
    if (!state.detail || input?.taskId !== state.detail.task.id) throw Error('任务不存在或已删除')
    return state.detail
  },
  'agentTask:events': (_, input) => {
    if (!state.detail || input?.taskId !== state.detail.task.id) throw Error('任务不存在或已删除')
    const afterSeq = input.afterSeq ?? 0
    calls.events.push(afterSeq)
    return state.events.filter((item) => item.seq > afterSeq).slice(0, input.limit ?? 200)
  },
  'agentTask:approve': (_, input) => {
    calls.approve.push(input)
    if (!state.detail || input?.taskId !== state.detail.task.id) throw Error('任务不存在或已删除')
    if (input.optionId !== null) throw Error('模拟审批只支持拒绝路径')
    const approval = state.detail.approval
    const stepItem = state.detail.plan.steps.find((item) => item.id === approval?.stepId)
    state.detail.approval = null
    if (stepItem) {
      stepItem.status = 'failed'
      stepItem.error = '审批被拒绝，未执行'
      stepItem.finishedAt = at()
      pushEvent('step_updated', { stepId: stepItem.id, status: 'failed', title: stepItem.title, error: stepItem.error }, stepItem.id)
    }
    pushEvent('approval', {
      approvalId: input.approvalId,
      stepId: approval?.stepId ?? '',
      title: approval?.title ?? '审批',
      risk: approval?.risk ?? 'medium',
      status: 'denied'
    }, approval?.stepId)
    state.detail.task.status = 'failed'
    state.detail.task.finishedAt = at()
    state.detail.task.result = {
      summary: '任务未完全成功：1 个步骤失败，0 个步骤阻塞',
      unresolved: ['执行修复脚本（failed）：审批被拒绝，未执行'],
      evidenceRefs: [],
      artifactRefs: []
    }
    pushEvent('finished', { status: 'failed', summary: state.detail.task.result.summary })
    return state.detail
  },
  'agentTask:cancel': (_, input) => {
    calls.cancel += 1
    if (!state.detail || input?.taskId !== state.detail.task.id) throw Error('任务不存在或已删除')
    for (const stepItem of state.detail.plan.steps) {
      if (['pending', 'in_progress', 'awaiting_approval', 'blocked'].includes(stepItem.status)) {
        const active = stepItem.status === 'in_progress' || stepItem.status === 'awaiting_approval'
        stepItem.status = 'cancelled'
        stepItem.finishedAt = at()
        stepItem.summary = active ? '任务已取消；已下发的操作结果可能仍会生效，需人工核对' : '任务已取消，未执行'
        pushEvent('step_updated', { stepId: stepItem.id, status: 'cancelled', title: stepItem.title, summary: stepItem.summary }, stepItem.id)
      }
    }
    state.detail.task.status = 'cancelled'
    state.detail.task.finishedAt = at()
    state.detail.task.result = {
      summary: '任务已取消',
      unresolved: [],
      evidenceRefs: [],
      artifactRefs: []
    }
    pushEvent('finished', { status: 'cancelled', summary: '任务已取消' })
    return state.detail
  },
  'agentTask:takeover': (_, input) => {
    calls.takeover += 1
    if (!state.detail || input?.taskId !== state.detail.task.id) throw Error('任务不存在或已删除')
    state.detail.task.status = 'manual_takeover'
    state.detail.task.finishedAt = at()
    pushEvent('finished', { status: 'manual_takeover', summary: '已转人工接管' })
    return state.detail
  },
  'agentTask:retryStep': (_, input) => {
    if (!state.detail || input?.taskId !== state.detail.task.id) throw Error('任务不存在或已删除')
    return state.detail
  }
}

const handle = ipcMain.handle.bind(ipcMain)
ipcMain.handle = (name, listener) => handle(name, overrides[name] ?? listener)

const wait = (ms) => new Promise((done) => setTimeout(done, ms))
const fail = (error) => {
  console.error(error)
  app.exit(1)
}
setTimeout(() => fail(Error('timeout')), 36000)

app.once('browser-window-created', (_, win) => {
  win.show = () => {}
  wc = win.webContents
  wc.setBackgroundThrottling(false)
  wc.once('did-finish-load', async () => {
    const js = (code) => wc.executeJavaScript(code)
    const check = async (expr) => {
      for (let i = 0; i < 70; i += 1) {
        if (await js(`Boolean(${expr})`)) return
        await wait(60)
      }
      throw Error(`断言失败：${expr}`)
    }
    const click = async (selector) => {
      const ok = await js(`(() => {
        const el = document.querySelector(${JSON.stringify(selector)})
        if (!el) return false
        el.click()
        return true
      })()`)
      assert.ok(ok, `找不到元素 ${selector}`)
      await wait(160)
    }
    const clickText = async (selector, label) => {
      const ok = await js(`(() => {
        const el = [...document.querySelectorAll(${JSON.stringify(selector)})].find(item => item.textContent.trim().startsWith(${JSON.stringify(label)}))
        if (!el || el.disabled) return false
        el.click()
        return true
      })()`)
      assert.ok(ok, `找不到可点击项 ${label}`)
      await wait(180)
    }
    const sendPrompt = async (text) => {
      const selector = '.ai-panel textarea[aria-label="排查目标"]'
      const set = await js(`(() => {
        const el = document.querySelector(${JSON.stringify(selector)})
        if (!el || el.disabled) return false
        const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set
        setter.call(el, ${JSON.stringify(text)})
        el.dispatchEvent(new Event('input', { bubbles: true }))
        return true
      })()`)
      assert.ok(set, '找不到可用的 Agent 输入框')
      await wait(160)
      const sent = await js(`(() => {
        const el = document.querySelector(${JSON.stringify(selector)})
        if (!el) return false
        el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true }))
        return true
      })()`)
      assert.ok(sent, '发送消息失败')
      await wait(220)
    }
    const finishTurn = async () => {
      wc.send('ai:event', { type: 'done', mode: 'agent', sessionId: 'mock-agent', stopReason: 'end_turn' })
      await wait(160)
    }
    const card = (id) => `document.querySelector('[data-agent-task=progress][data-task-id="${id}"]')`
    try {
      await wait(750)
      await require('./navigation.cjs').openView(js, '打开 AI 助手')
      await wait(350)
      await js('[...document.querySelectorAll("button")].find(b => b.innerText.trim()==="Agent").click()')
      await wait(350)
      // 空会话不渲染伪进度块
      assert.equal(await js('document.querySelector("[data-agent-task=progress]")'), null)

      // 第一轮：任务进度块位于对应助手回复容器内，在工具调用/思考/正文之前
      detail({}, [
        step('s1', 0, '查看连接', 'done', { summary: '返回 2 个连接' }),
        step('s2', 1, '采集主机指标', 'in_progress', { dependsOn: ['s1'] }),
        step('s3', 2, '生成结论', 'pending', { dependsOn: ['s2'] })
      ])
      nextTaskId = 't1'
      await sendPrompt('检查主机状态')
      await check(card('t1'))
      await check('document.querySelector("[data-ai-message=assistant] [data-agent-task=progress][data-task-id=t1]")')
      const order = await js('[...document.querySelectorAll("[data-ai-message]")].map(n => n.dataset.aiMessage).join(",")')
      assert.equal(order, 'user,assistant')

      // 模拟同一条助手回复里的工具调用：进度块必须排在工具调用之前
      wc.send('ai:event', {
        type: 'tool',
        mode: 'agent',
        sessionId: 'mock-agent',
        toolCallId: 'call-1',
        title: '查看主机连接',
        status: 'completed'
      })
      await check('document.querySelector("[data-ai-message=assistant]").innerText.includes("调用了 1 次工具")')
      const beforeTools = await js(`(() => {
        const html = document.querySelector('[data-ai-message=assistant]').innerHTML
        return html.indexOf('data-agent-task') >= 0 && html.indexOf('data-agent-task') < html.indexOf('调用了')
      })()`)
      assert.ok(beforeTools, '任务进度块应位于工具调用/思考过程之前')

      pushEvent('plan_updated', {
        version: 1,
        planHash: state.detail.plan.planHash,
        stepCount: 3,
        diff: { added: ['s1', 's2', 's3'], removed: [], changed: [] }
      })
      await check(card('t1') + '?.innerText.includes("还剩 2 步")')
      await check('document.querySelectorAll("[data-task-id=t1] [data-step-id]").length === 3')
      // 卡片下方不再展示说明标题与副标题
      await check(card('t1') + '?.parentElement && !' + card('t1') + '?.parentElement?.innerText.includes("智能体任务进度")')
      await check(card('t1') + '?.parentElement && !' + card('t1') + '?.parentElement?.innerText.includes("实时展示多步骤进度与完成状态。")')
      // 默认不自动展开步骤详情，保持卡片简洁
      assert.equal(await js('document.body.innerText.includes("采集主机指标 的具体操作与边界")'), false)

      // 点击步骤展开详情
      await click('[data-task-id="t1"] [data-step-id="s2"]')
      await check('document.body.innerText.includes("采集主机指标 的具体操作与边界")')
      await check('document.body.innerText.includes("采集主机指标 返回可验证结果")')

      // 折叠与展开
      await click('[aria-label="收起任务进度"]')
      await check('document.querySelectorAll("[data-task-id=t1] [data-step-id]").length === 0')
      await check(card('t1') + '?.innerText.includes("还剩 2 步")')
      await click('[aria-label="展开任务进度"]')
      await check('document.querySelectorAll("[data-task-id=t1] [data-step-id]").length === 3')

      // 步骤推进：s2 完成，s3 进行中
      const s2 = state.detail.plan.steps[1]
      s2.status = 'done'
      s2.summary = 'CPU 10% / 内存 40%'
      s2.finishedAt = at()
      pushEvent('step_updated', { stepId: 's2', status: 'done', title: s2.title, summary: s2.summary, attempts: 1 }, 's2')
      const s3 = state.detail.plan.steps[2]
      s3.status = 'in_progress'
      s3.startedAt = at()
      s3.evidenceRefs = ['tool:ops_ssh_metrics:s3:1:1']
      pushEvent('step_updated', { stepId: 's3', status: 'in_progress', title: s3.title, attempts: 1 }, 's3')
      await check(card('t1') + '?.innerText.includes("还剩 1 步")')

      // 断线补齐：中间事件未推送，仅推送最后一条，前端按 afterSeq 补齐
      appendQuiet('thought_summary', { text: '断线补齐摘要' }, 's3')
      appendQuiet('tool_call', { tool: 'ops_ssh_metrics', title: '采集指标', argsSummary: '{"connectionId":"c1"}' }, 's3')
      pushEvent('tool_result', {
        tool: 'ops_ssh_metrics',
        ok: true,
        durationMs: 12,
        summary: 'CPU 10%',
        evidenceRef: 'tool:ops_ssh_metrics:s3:1:1'
      }, 's3')
      calls.events.length = 0
      await check(card('t1') + '?.innerText.includes("还剩 1 步")')
      await wait(250)
      assert.ok(calls.events.some((afterSeq) => afterSeq > 0), '预期使用 afterSeq 补齐缺口事件')
      await click('[data-task-id="t1"] [data-step-id="s3"]')
      await check('document.body.innerText.includes("决策摘要：断线补齐摘要")')
      await check('document.body.innerText.includes("工具完成：ops_ssh_metrics")')
      await check('document.body.innerText.includes("证据 tool:ops_ssh_metrics:s3:1:1")')

      // 步骤失败 → 重规划生成新版本计划
      s3.status = 'failed'
      s3.error = '指标接口不可用'
      s3.finishedAt = at()
      pushEvent('step_updated', { stepId: 's3', status: 'failed', title: s3.title, error: s3.error, attempts: 1 }, 's3')
      await check('document.body.innerText.includes("指标接口不可用")')
      await check('document.querySelector("[data-task-id=t1] [data-step-id=s3]")?.dataset.stepStatus === "failed"')

      state.detail.task.planVersion = 2
      state.detail.plan = {
        id: 'plan-t1-2',
        taskId: 't1',
        version: 2,
        title: '任务计划',
        goal: '检查主机状态',
        mode: 'agent',
        assumptions: [],
        constraints: [],
        steps: [step('s4', 0, '改用日志确认负载', 'in_progress')],
        planHash: 'b'.repeat(64),
        reason: '步骤失败，重新规划',
        createdAt: T0,
        updatedAt: at()
      }
      pushEvent('plan_updated', {
        version: 2,
        planHash: state.detail.plan.planHash,
        stepCount: 1,
        reason: '步骤失败，重新规划',
        diff: { added: ['s4'], removed: ['s3'], changed: [] }
      })
      pushEvent('step_updated', { stepId: 's4', status: 'in_progress', title: '改用日志确认负载', attempts: 1 }, 's4')
      await check('document.querySelector("[data-task-id=t1] [data-step-id=s4]")')
      await check(card('t1') + '?.innerText.includes("改用日志确认负载")')
      assert.equal(await js('document.querySelectorAll("[data-task-id=t1] [data-step-id]").length'), 1)

      await clickText('[data-task-id=t1] button','转入后台')
      await check('!document.querySelector(".ai-panel")')
      assert.equal(calls.cancel,0)
      // 成功收敛
      const s4 = state.detail.plan.steps[0]
      s4.status = 'done'
      s4.summary = '日志确认负载正常'
      s4.finishedAt = at()
      state.detail.task.status = 'succeeded'
      state.detail.task.finishedAt = at()
      state.detail.task.result = {
        summary: '任务已完成',
        unresolved: [],
        evidenceRefs: [],
        artifactRefs: []
      }
      pushEvent('step_updated', { stepId: 's4', status: 'done', title: s4.title, summary: s4.summary, attempts: 1 }, 's4')
      pushEvent('finished', { status: 'succeeded', summary: '任务已完成' })
      await check('document.body.innerText.includes("后台任务已完成")')
      await require('./navigation.cjs').openView(js,'打开 AI 助手')
      await check('document.querySelector(".ai-panel [aria-label=任务记录]")')
      await click('.ai-panel [aria-label=任务记录]')
      await check('document.querySelector("[data-task-history]")?.innerText.includes("后台 · 已完成")')
      await click('[aria-label=关闭任务记录]')
      console.log('PASS 137: background survives drawer close, completion notice and task history')
      await check(card('t1') + '?.dataset.taskStatus === "succeeded"')
      await check(card('t1') + '?.innerText.includes("已完成 · 1/1")')
      // 任务完成后自动收起步骤列表，但可手动重新展开
      await check('document.querySelectorAll("[data-task-id=t1] [data-step-id]").length === 0')
      await click('[aria-label="展开任务进度"]')
      await check('document.querySelectorAll("[data-task-id=t1] [data-step-id]").length > 0')
      assert.equal(await js('document.querySelector("[data-task-id=t1] [aria-label=取消任务]")'), null)

      // 第二轮：审批拒绝
      await finishTurn()
      nextTaskId = 't2'
      detail(
        { id: 't2', title: '执行修复脚本任务', driver: 'internal', status: 'awaiting_approval' },
        [step('w1', 0, '执行修复脚本', 'awaiting_approval', { risk: 'write', approvalRequired: true })],
        { steps: [step('w1', 0, '执行修复脚本', 'awaiting_approval', { risk: 'write', approvalRequired: true })], planHash: 'c'.repeat(64) }
      )
      state.detail.approval = {
        id: 'ap-smoke',
        taskId: 't2',
        stepId: 'w1',
        planId: 'plan-t2-1',
        planHash: 'c'.repeat(64),
        title: '执行修复脚本（ops_ssh_run_script）',
        kind: 'execute',
        detail: '{"connectionId":"c1","script":"echo ok"}',
        risk: 'medium',
        env: 'test',
        options: [
          { optionId: 'allow_once', name: '允许执行', kind: 'allow_once' },
          { optionId: 'reject_once', name: '拒绝', kind: 'reject_once' }
        ],
        createdAt: T0,
        expiresAt: T0 + 60000
      }
      await sendPrompt('执行修复脚本')
      await check(card('t2'))
      await check('document.querySelector("[data-ai-message=assistant] [data-task-id=t2]")')
      pushEvent('approval', {
        approvalId: 'ap-smoke',
        stepId: 'w1',
        title: '执行修复脚本（ops_ssh_run_script）',
        risk: 'medium',
        env: 'test',
        detail: '{"connectionId":"c1","script":"echo ok"}',
        planHash: 'c'.repeat(64),
        status: 'requested'
      }, 'w1')
      await check('document.querySelector("[data-task-id=t2] [data-approval=\'ap-smoke\']")')
      await check('document.querySelector("[data-task-id=t2] [data-approval]")?.innerText.includes("执行修复脚本（ops_ssh_run_script）")')
      await clickText('[data-task-id="t2"] [data-approval] button', '校验指纹与任务绑定')
      await check('document.querySelector("[data-task-id=t2] [data-approval]")?.innerText.includes("计划哈希：' + 'c'.repeat(64) + '")')
      await clickText('[data-task-id="t2"] [data-approval] button', '拒绝')
      await check('document.querySelector("[data-task-id=t2] [data-approval]") === null')
      await check(card('t2') + '?.dataset.taskStatus === "failed"')
      await check(card('t2') + '?.innerText.includes("审批被拒绝，未执行")')
      assert.deepEqual(calls.approve, [{ taskId: 't2', approvalId: 'ap-smoke', optionId: null }])

      // 第三轮：取消任务
      await finishTurn()
      nextTaskId = 't3'
      detail({ id: 't3', title: '取消测试任务', status: 'running' }, [
        step('c1', 0, '查看连接', 'in_progress'),
        step('c2', 1, '采集指标', 'pending', { dependsOn: ['c1'] })
      ])
      await sendPrompt('取消测试任务')
      await check(card('t3'))
      await check('document.querySelector("[data-ai-message=assistant] [data-task-id=t3]")')
      await check(card('t3') + '?.innerText.includes("还剩 2 步")')
      await click('[data-task-id="t3"] [aria-label="取消任务"]')
      await check(card('t3') + '?.dataset.taskStatus === "cancelled"')
      await check(card('t3') + '?.innerText.includes("已取消 · 0/2")')
      await check('document.querySelector("[data-task-id=t3] [data-step-id=c1]")?.dataset.stepStatus === "cancelled"')
      await check('document.querySelector("[data-task-id=t3] [data-step-id=c2]")?.dataset.stepStatus === "cancelled"')
      assert.equal(calls.cancel, 1)
      assert.equal(calls.takeover, 0)

      // 三轮回复各自在对应助手消息容器内展示各自的任务进度块
      const perTurn = await js('[...document.querySelectorAll("[data-ai-message=assistant]")].map(node => node.querySelector("[data-agent-task=progress]")?.dataset.taskId ?? "").join(",")')
      assert.equal(perTurn, 't1,t2,t3')
      console.log('PASS 104: per-turn progress block, fold, detail, gap catch-up, replan, approval reject, cancel')
      await finishTurn()
      const send = (type, data) => wc.send('ai:event',{mode:'agent',sessionId:'mock-agent',type,...data})
      nextTaskId = undefined
      await sendPrompt('给出表格与长篇答复')
      send('revision',{text:'| 目标 | 说明 |\n| --- | --- |\n| 非常长的主机名 | `A|B` |\n| 下一行'})
      await check('document.querySelector("[data-ai-message=assistant] tbody td:last-child")?.innerText === "A|B"')
      send('delta',{text:' | 已批准 |'})
      await check('document.querySelectorAll("[data-ai-message=assistant] tbody tr").length === 2')
      send('delta',{text:'\n\n' + '长回答内容。'.repeat(250) + '末尾验证标记'})
      await finishTurn()
      await check('document.querySelector(".ai-panel").innerText.includes("末尾验证标记")')
      const pending = '[data-approval-card=pending]'
      assert.equal(await js('document.querySelectorAll("' + pending + '").length'),0)
      const resolveCard = async (approvalId, level) => {
        send('approval_resolved',{approvalId,level,title:'变更验证',toolName:'ops_service_action',
          category:'generic_write',finalRisk:'high',resolvedAt:Date.now()})
        await check('document.querySelector("[data-approval-card=resolved][data-approval-id=' + approvalId + ']")')
        await check('!document.querySelector("' + pending + '")')
      }
      const request = {id:'one',kind:'execute',title:'变更验证',env:'prod',risk:'high',requiresProdConfirm:true,
        options:[{optionId:'allow_once',kind:'allow_once',name:'批准'},{optionId:'always',kind:'allow_always',name:'永久允许'}]}
      send('approval',{request})
      send('approval',{request})
      await check('document.querySelectorAll("[data-approval-card=pending]").length === 1')
      await check('document.querySelector("[data-approval=one] .btn-primary").disabled')
      await js('window.dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",ctrlKey:true,bubbles:true,cancelable:true}))')
      assert.deepEqual(decisions,[])
      await click('[data-approval=one] input[type=checkbox]')
      await js('(()=>{const b=document.querySelector("[data-approval=one] .btn-primary");b.click();b.click()})()')
      await wait(160)
      assert.deepEqual(decisions,[{id:'one',optionId:'allow_once',confirmedProd:true}])
      await resolveCard('one','once')
      send('approval',{request:{...request,id:'two'}})
      await check('document.querySelector("[data-approval=two]")')
      await js('window.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true,cancelable:true}))')
      await wait(160)
      assert.deepEqual(decisions[1],{id:'two',optionId:null})
      await resolveCard('two','denied')
      send('approval',{request:{...request,id:'three'}})
      await check('document.querySelector("[data-approval=three]")')
      await clickText('[data-approval=three] button','退回修改')
      await clickText('[data-approval=three] button','确认退回修改')
      assert.deepEqual(decisions[2],{id:'three',optionId:null,revise:true})
      await resolveCard('three','revise')
      assert.equal(decisions.length,3)
      console.log('PASS 116: streaming table, full answer, inline approval, production, cancel and revision')
      // 恢复一条不在当前会话中的任务。打开记录或取消确认均不提交请求。
      const scope={targets:[{id:'demo-host',updatedAt:'r1'}]}
      const old=detail({id:'previous',driver:'acp',title:'重启后核对服务',status:'manual_takeover',
        backgroundAt:T0,scope},[step('check',0,'核对服务','cancelled')])
      await click('.ai-panel [aria-label=任务记录]')
      await check('document.querySelector("[data-task-history]")?.innerText.includes("重启后核对服务")')
      await clickText('[data-task-history] button','重启后核对服务')
      await check(card('previous'))
      await clickText('[data-task-history] button','只读续查')
      await check('document.querySelector("[data-confirm-dialog]")?.innerText.includes("demo-host")')
      await click('[data-confirm-dialog] [data-dialog-close]')
      assert.deepEqual(calls.resumes,[])
      await clickText('[data-task-history] button','只读续查')
      await clickText('[data-confirm-dialog] button','确认只读续查')
      await check('!document.querySelector("[data-task-history]")')
      assert.equal(calls.resumes.length,1)
      assert.deepEqual(calls.resumes[0].resume,{taskId:'previous',planHash:old.plan.planHash,confirmed:true})
      assert.deepEqual(calls.resumes[0].taskScope,scope)
      assert.deepEqual(calls.resumes[0].scopeConnectionIds,['demo-host'])
      assert.equal(decisions.length,3)
      console.log('PASS 137: prior session history, cancel confirmation, scoped read-only resumption')
      app.exit(0)
    } catch (error) {
      try {
        console.error((await js('document.body.innerText')).slice(-700))
      } catch {}
      fail(error)
    }
  })
})

require(join(resolve(process.argv[2]), 'main', 'index.js'))
