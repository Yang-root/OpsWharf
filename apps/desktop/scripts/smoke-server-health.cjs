// 118 服务器状态监测面板隔离桌面走查脚本（临时 userData + Mock IPC，零真实 SSH）
const { app, ipcMain } = require('electron')
const { mkdtempSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join, resolve } = require('node:path')
const assert = require('node:assert/strict')
const { openView } = require('./navigation.cjs')

const profile = mkdtempSync(join(tmpdir(), 'ops118-'))
app.setPath('userData', profile)
app.setPath('sessionData', profile)
app.setAppPath(join(__dirname, '..'))
for (const key of Object.keys(process.env)) {
  if (/^(OPSWHARF_|DSH_|DEEPSEEK_|AWS_|OPS_TEST_|ELECTRON_RENDERER_URL)/.test(key)) delete process.env[key]
}

const at = new Date().toISOString()
const host = {
  id: 'gpu-host-1',
  name: '测试 GPU 服务器',
  type: 'ssh',
  env: 'test',
  host: '10.0.1.88',
  port: 22,
  username: 'ops_admin',
  updatedAt: at
}

let snapshotCalls = 0
let cancelCalls = 0
const errors = []
const handle = ipcMain.handle.bind(ipcMain)

const overrides = {
  'ai:status': () => ({ configured: true, state: 'ready', model: '本地模拟' }),
  'ai:usage': () => ({ agent: { percent: 5 }, copilot: { percent: 3 } }),
  'connections:list': () => [host],
  'serverHealth:snapshot': (_, input) => {
    snapshotCalls += 1
    const now = Date.now()
    return {
      connectionId: input?.connectionId ?? host.id,
      connectionName: host.name,
      env: host.env,
      targetRevision: at,
      collectedAt: now,
      durationMs: 128,
      ok: true,
      degraded: false,
      pythonAvailable: true,
      overallStatus: 'warning',
      requestedSections: ['cpu', 'gpu', 'memory', 'disk', 'network', 'process'],
      missing: [],
      anomalies: [
        {
          id: 'gpu-temp-0',
          section: 'gpu',
          severity: 'warning',
          title: 'GPU #0 温度偏高（85℃）',
          detail: 'NVIDIA A10 温度偏高',
          alertUnsupportedHint: '一期告警规则仅支持 4 项基础主机指标，GPU 温度暂不支持告警阈值'
        }
      ],
      evidenceRef: 'health:22222222-2222-4222-8222-222222222222',
      untrusted: true,
      suspicious: false,
      summary: 'CPU 32.0%，内存 64%，磁盘峰值 72%/inode 45%，GPU 1卡/78%，异常 1 项',
      cpu: {
        modelName: 'Intel Xeon Platinum',
        physicalCores: 8,
        logicalCores: 16,
        arch: 'x86_64',
        usagePercent: 32,
        userPercent: 22,
        systemPercent: 8,
        iowaitPercent: 2,
        idlePercent: 68,
        perCorePercent: [30, 34, 28, 36],
        perCoreTruncated: false,
        load1: 1.4,
        load5: 1.2,
        load15: 1.0,
        loadPerCpu: 0.088,
        uptimeSeconds: 172800,
        osPrettyName: 'Ubuntu 24.04 LTS',
        kernelRelease: '6.8.0-45-generic',
        hostname: 'gpu-box-01',
        timeSync: { synced: true, source: 'timedatectl', offsetMs: 1.2, serverTimeIso: at },
        topCpuProcesses: [
          { pid: 101, ppid: 1, user: 'ops_admin', state: 'R', cpuPercent: 18.2, memPercent: 4.1, rssBytes: 512e6, comm: 'vllm' }
        ]
      },
      gpu: {
        status: 'available',
        reason: '检测到 1 张 NVIDIA GPU',
        driverVersion: '550.54.14',
        cudaVersion: '12.4',
        count: 1,
        gpus: [
          {
            index: 0,
            uuid: 'GPU-mock-0',
            name: 'NVIDIA A10',
            utilizationGpuPercent: 78,
            utilizationMemoryPercent: 52,
            memoryUsedMiB: 16384,
            memoryTotalMiB: 24576,
            memoryUsedPercent: 66.7,
            temperatureC: 85,
            powerDrawW: 120,
            powerLimitW: 150,
            fanSpeedPercent: 60,
            pstate: 'P0',
            eccMode: 'Enabled',
            eccErrors: { volatileCorrected: 0, volatileUncorrected: 0, aggregateCorrected: 0, aggregateUncorrected: 0 },
            healthAlerts: ['温度偏高（85℃）']
          }
        ],
        processes: [{ gpuIndex: 0, pid: 101, processName: 'vllm', usedMemoryMiB: 16000 }],
        suggestions: []
      },
      memory: {
        totalBytes: 64e9,
        usedBytes: 41e9,
        availableBytes: 23e9,
        freeBytes: 12e9,
        cachedBytes: 9e9,
        buffersBytes: 2e9,
        usedPercent: 64.1,
        swapTotalBytes: 8e9,
        swapUsedBytes: 512e6,
        swapFreeBytes: 7.488e9,
        swapUsedPercent: 6.4,
        oomKillCount: 0,
        recentOomEvents: []
      },
      disk: {
        mounts: [
          {
            device: '/dev/nvme0n1p1',
            mountPoint: '/',
            fsType: 'ext4',
            totalBytes: 500e9,
            usedBytes: 360e9,
            availableBytes: 140e9,
            usedPercent: 72.0,
            inodeTotal: 1000000,
            inodeUsed: 450000,
            inodeUsedPercent: 45.0,
            mountState: 'rw'
          }
        ],
        maxUsedPercent: 72.0,
        maxUsedMount: '/',
        maxInodeUsedPercent: 45.0,
        maxInodeMount: '/',
        io: [{ device: 'nvme0n1', readBytesPerSec: 12e6, writeBytesPerSec: 4e6, readIops: 120, writeIops: 45, avgAwaitMs: 1.4, utilPercent: 18.2 }],
        totalReadBytesPerSec: 12e6,
        totalWriteBytesPerSec: 4e6,
        storageHealth: {
          smart: { available: true, devices: [{ device: '/dev/nvme0n1', model: null, health: 'PASSED', tempC: 38, wearPercent: 4 }] },
          raid: { available: false, summary: '未配置 Linux 软 RAID', arrays: [] },
          lvm: { available: false, reason: '未检测到 LVM 卷组', vgs: [] }
        }
      },
      network: {
        interfaces: [
          {
            name: 'eth0',
            operState: 'up',
            speedMbps: 10000,
            ipv4: ['10.0.1.88'],
            rxBytesPerSec: 25e6,
            txBytesPerSec: 8e6,
            rxTotalBytes: 9e10,
            txTotalBytes: 4e10,
            rxErrors: 0,
            txErrors: 0,
            rxDropped: 0,
            txDropped: 0
          }
        ],
        totalRxBytesPerSec: 25e6,
        totalTxBytesPerSec: 8e6,
        connections: { established: 34, timeWait: 6, closeWait: 0, listen: 5, synRecv: 0, total: 45 },
        listeners: [{ proto: 'tcp', bindAddress: '127.0.0.1', port: 8000, processName: 'vllm' }],
        listenersTruncated: false,
        tcpStats: { retransSegs: 4, inErrs: 0, outRsts: 1, retransRatePercent: 0.02 },
        dns: {
          ok: true,
          resolverCount: 1,
          nameservers: ['127.0.0.53'],
          hostnameResolved: true,
          localhostResolved: true,
          latencyMs: 0.8,
          note: '零公网外联：仅核对 /etc/resolv.conf 解析器配置与本机 hostname/localhost 本地解析'
        }
      },
      process: {
        totalProcesses: 132,
        runningProcesses: 3,
        sleepingProcesses: 129,
        threadCount: 412,
        zombieCount: 0,
        zombies: [],
        topCpu: [{ pid: 101, ppid: 1, user: 'ops_admin', state: 'R', cpuPercent: 18.2, memPercent: 4.1, rssBytes: 512e6, comm: 'vllm' }],
        topMemory: [{ pid: 101, ppid: 1, user: 'ops_admin', state: 'R', cpuPercent: 18.2, memPercent: 4.1, rssBytes: 512e6, comm: 'vllm' }],
        fd: { allocated: 8192, max: 1048576, usedPercent: 0.78 },
        failedUnits: { available: true, count: 0, units: [] }
      }
    }
  },
  'serverHealth:history': (_, input) => {
    const now = Date.now()
    const pts = [
      { at: now - 30000, cpuUsagePercent: 25, load1: 1.1, memoryUsedPercent: 61, diskMaxUsedPercent: 72, diskMaxInodePercent: 45, diskReadBps: 8e6, diskWriteBps: 2e6, netRxBps: 18e6, netTxBps: 5e6, gpuMaxUtilPercent: 62, gpuVramUsedPercent: 65, gpuMaxTempC: 80 },
      { at: now - 15000, cpuUsagePercent: 29, load1: 1.3, memoryUsedPercent: 63, diskMaxUsedPercent: 72, diskMaxInodePercent: 45, diskReadBps: 10e6, diskWriteBps: 3e6, netRxBps: 22e6, netTxBps: 7e6, gpuMaxUtilPercent: 70, gpuVramUsedPercent: 66, gpuMaxTempC: 82 },
      { at: now, cpuUsagePercent: 32, load1: 1.4, memoryUsedPercent: 64.1, diskMaxUsedPercent: 72, diskMaxInodePercent: 45, diskReadBps: 12e6, diskWriteBps: 4e6, netRxBps: 25e6, netTxBps: 8e6, gpuMaxUtilPercent: 78, gpuVramUsedPercent: 66.7, gpuMaxTempC: 85 }
    ]
    return {
      connectionId: input?.connectionId ?? host.id,
      connectionName: host.name,
      targetRevision: at,
      windowMinutes: input?.minutes ?? 30,
      sampleCount: pts.length,
      updatedAt: now,
      stale: false,
      stats: { cpuAvg: 28.7, cpuMax: 32, load1Max: 1.4, memoryAvg: 62.7, memoryMax: 64.1, diskMaxUsedPercent: 72, diskMaxInodePercent: 45, netPeakRxBps: 25e6, netPeakTxBps: 8e6, gpuAvgUtilPercent: 70, gpuMaxVramPercent: 66.7, gpuMaxTempC: 85 },
      points: pts,
      summary: '近 30 分钟共 3 个采样点，CPU 均值 28.7% / 峰值 32%'
    }
  },
  'serverHealth:cancel': () => {
    cancelCalls += 1
  }
}

ipcMain.handle = (name, listener) =>
  handle(
    name,
    overrides[name] ??
      (/^(ai:(prompt|copilot|approval|start)|ssh:connect)/.test(name)
        ? () => {
            errors.push(name)
            throw Error(name)
          }
        : listener)
  )

const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const fail = (e) => {
  console.error(e)
  app.exit(1)
}
setTimeout(() => fail(Error('118 服务器监测走查超时')), 45000)

app.once('browser-window-created', (_, win) => {
  win.show = () => {}
  const wc = win.webContents
  wc.setBackgroundThrottling(false)
  wc.on('console-message', (details) => {
    if (details.level === 'error') errors.push(details.message)
  })
  wc.once('did-finish-load', async () => {
    const js = (code) => wc.executeJavaScript(code)
    async function check(code) {
      for (let i = 0; i < 60; i += 1) {
        if (await js(`Boolean(${code})`)) return
        await wait(40)
      }
      throw Error(`检查超时: ${code}`)
    }
    try {
      win.setSize(1280, 860)
      await openView(js, '服务器监测')
      await check('document.querySelector("aside[data-view=server-health]")')
      await check('document.body.innerText.includes("NVIDIA A10")')
      await check('document.body.innerText.includes("Inode 峰值 45%")')
      await check('document.body.innerText.includes("412")')
      // 原生 SVG 趋势图存在
      await check('document.querySelector("svg[aria-label=服务器短期监测趋势图]")')
      // 零凭据与零直接写按钮
      assert.equal(await js('document.body.innerText.includes("privateKey")'), false)
      assert.ok(snapshotCalls >= 1)

      // 点击 GPU 总览卡下钻
      await js('document.querySelector("[data-overview-card=gpu]").click()')
      await check('document.querySelector("[data-section=gpu]") && !document.querySelector("[data-section=cpu]")')

      // 联动 1：让 Agent 分析（不自动发送）
      await js('[...document.querySelectorAll("button")].find(b => b.innerText.includes("让 Agent 分析")).click()')
      await check('document.querySelector("[aria-label=排查目标]")?.value.includes("<server-health-evidence>")')

      // 联动 2：设置告警阈值 -> 跳转告警页打开预填弹窗且侧栏高亮告警页，且展示 GPU 暂不支持提示
      await js('[...document.querySelectorAll("button")].find(b => b.innerText.includes("设置告警阈值")).click()')
      await check('document.querySelector("aside[data-view=alerts]")')
      await check('document.body.innerText.includes("GPU 温度暂不支持告警阈值")')
      await js('document.querySelector("button[aria-label=关闭]").click()')

      // 返回服务器监测并测试联动 3：创建定时巡检
      await openView(js, '服务器监测')
      await check('document.querySelector("aside[data-view=server-health]")')
      await js('[...document.querySelectorAll("button")].find(b => b.innerText.includes("创建定时巡检")).click()')
      await check('document.querySelector("aside[data-view=scheduled]")')
      await check('document.body.innerText.includes("新建定时任务")')
      await js('document.querySelector("button[aria-label=关闭]").click()')

      // 窄屏 1100px（含 AI 抽屉展开）+ 深色主题检查
      await openView(js, '服务器监测')
      win.setSize(1100, 720)
      await wait(250)
      const layoutInfo = await js(`(() => {
        const visibleMain = [...document.querySelectorAll('main')].find(el => el.offsetWidth > 0)
        const scroller = visibleMain?.firstElementChild
        return {
          mainWidth: visibleMain?.clientWidth ?? 0,
          scrollerScrollWidth: scroller?.scrollWidth ?? 0,
          scrollerClientWidth: scroller?.clientWidth ?? 0
        }
      })()`)
      assert.ok(layoutInfo.mainWidth > 0, 'visible main missing')
      assert.ok(
        layoutInfo.scrollerScrollWidth <= layoutInfo.scrollerClientWidth + 2,
        'server-health narrow overflow: ' + JSON.stringify(layoutInfo)
      )
      // 切换深色主题无控制台错误
      const darkBtn = 'document.querySelector("[aria-label=切换到深色模式]")'
      if (await js(`Boolean(${darkBtn})`)) {
        await js(`${darkBtn}.click()`)
        await wait(200)
      }
      assert.ok(cancelCalls >= 1)
      assert.deepEqual(errors, [])
      console.log('PASS 118: server-health view, native SVG, GPU/inode drill-down, 3 linkages, narrow layout')
      app.exit(0)
    } catch (err) {
      console.error(errors, await js('document.body.innerText.slice(0, 400)'))
      fail(err)
    }
  })
})

require(join(resolve(process.argv[2]), 'main', 'index.js'))
