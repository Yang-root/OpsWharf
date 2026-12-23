// Offline only. Python 3.11+ for unittest.enterContext.
const { spawnSync } = require('node:child_process')
const { join } = require('node:path')
function run(command, args) {
  const result = spawnSync(command, args, { cwd: join(__dirname, '..'), windowsHide: true, stdio: 'inherit' })
  if (result.error) throw result.error
  if (result.status !== 0) process.exit(result.status || 1)
}
if (!process.versions.electron) {
  run(process.platform === 'win32' ? 'python' : 'python3', ['scripts/check-ssh-maintenance.py'])
  run(process.execPath, ['node_modules/vitest/vitest.mjs', 'run', '--maxWorkers=3',
    'ssh-maintenance.test.ts', 'ssh-command-audit.test.ts', 'script-tool.test.ts', 'script.service.test.ts', 'service.service.test.ts',
    'storage-governance.service.test.ts', 'governance.model.test.ts', 'cross-module.test.ts',
    'src/main/ai/mcp/registry.test.ts', 'src/main/ai/mcp/tool-contract.test.ts'])
  if (process.argv[2]) run(require('electron'), [__filename, require('node:path').resolve(process.argv[2])])
} else {
  const { app } = require('electron')
  const { openView } = require('./navigation.cjs')
  const profile = require('node:fs').mkdtempSync(join(require('node:os').tmpdir(), 'ops109-'))
  app.setPath('userData', profile)
  app.setPath('sessionData', profile)
  app.setAppPath(join(__dirname, '..'))
  for (const key of Object.keys(process.env)) {
    if (/^(OPSWHARF_|KUBECONFIG|DSH_|DEEPSEEK_|AWS_|OPS_TEST_|ELECTRON_RENDERER_URL)/.test(key)) delete process.env[key]
  }
  const fail = error => { console.error(error); app.exit(1) }
  setTimeout(() => fail(Error('SSH governance smoke timeout')), 30000)
  app.once('browser-window-created', (_, win) => {
    win.show = () => {}
    const wc = win.webContents
    wc.setBackgroundThrottling(false)
    wc.once('did-finish-load', async () => {
      const js = code => wc.executeJavaScript(code)
      const wait = ms => new Promise(r => setTimeout(r, ms))
      async function check(code) {
        for (let i = 0; i < 80; i++) {
          if (await js('Boolean(' + code + ')')) return
          await wait(60)
        }
        throw Error(code)
      }
      try {
        await wait(750)
        await openView(js, '打开 AI 助手')
        const trigger = 'document.querySelector("[aria-label=\'AI 治理与用量\']")'
        await check(trigger)
        await js(trigger + '.click()')
        for (const name of ['配置变更', '配置恢复', '主机维护', '服务操作', 'SSH 脚本', '存储清理']) {
          await check('document.body.innerText.includes(' + JSON.stringify('禁止 ' + name) + ')')
        }
        const box = '[...document.querySelectorAll("label")].find(l => l.textContent.includes("禁止 主机维护"))?.querySelector("input")'
        await check(box + '?.disabled === false')
        await js(box + '.click()')
        await check(box + '?.checked === true')
        await js(trigger + '.click()')
        await wait(150)
        await js(trigger + '.click()')
        await check(box + '?.checked === true')
        console.log('PASS 109 governance flags and policy readback')
        app.exit(0)
      } catch (error) { fail(error) }
    })
  })
  require(join(process.argv[2], 'main', 'index.js'))
}
