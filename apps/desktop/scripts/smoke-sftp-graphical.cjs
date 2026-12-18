// 090 图形化 SFTP 与拖拽传输走查。隔离用户目录，仅用本地临时目录与内存模拟远端，不连接真实主机。
const { app, ipcMain } = require('electron')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const { mkdtempSync, mkdirSync, writeFileSync } = fs
const { tmpdir } = require('node:os')
const { dirname, join, resolve } = require('node:path')
const profile = mkdtempSync(join(tmpdir(), 'opswharf-090-'))
app.setPath('userData', profile)
app.setPath('sessionData', profile)
app.setAppPath(join(__dirname, '..'))
for (const key of Object.keys(process.env)) {
  if (/^(OPSWHARF_|DSH_|DEEPSEEK_|AWS_|OPS_TEST_|ELECTRON_RENDERER_URL)/.test(key)) delete process.env[key]
}

const localRoot = mkdtempSync(join(tmpdir(), 'opswharf-090-local-'))
mkdirSync(join(localRoot, 'docs'))
writeFileSync(join(localRoot, 'upload.txt'), 'hello world')
writeFileSync(join(localRoot, 'docs', 'guide.md'), '# guide')
const remoteFiles = {
  '/home/ops': { dirs: ['releases', 'logs'], files: { 'readme.txt': 'remote readme' } },
  '/home/ops/releases': { dirs: [], files: {} },
  '/home/ops/logs': { dirs: [], files: { 'app.log': 'remote log' } }
}
const host = {
  id: 'h', name: '测试主机', type: 'ssh', env: 'test', host: 'localhost', port: 22,
  updatedAt: new Date().toISOString()
}
const uploads = []
const downloads = []
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

function remoteEntries(path) {
  const node = remoteFiles[path]
  if (!node) throw new Error('目录不存在')
  return [
    ...node.dirs.map(name => ({ name, type: 'dir', size: 0, modifiedAt: Date.now() - 60000 })),
    ...Object.entries(node.files).map(([name, content]) => ({
      name, type: 'file', size: Buffer.byteLength(content), modifiedAt: Date.now() - 30000
    }))
  ].sort((a, b) => (a.type === 'dir' && b.type !== 'dir' ? -1 : a.type !== 'dir' && b.type === 'dir' ? 1 : a.name.localeCompare(b.name)))
}

function localEntries(path) {
  const target = path || localRoot
  const entries = fs.readdirSync(target, { withFileTypes: true }).map(entry => {
    const full = join(target, entry.name)
    const info = fs.statSync(full)
    return {
      name: entry.name,
      type: entry.isDirectory() ? 'dir' : 'file',
      size: info.size,
      modifiedAt: Math.floor(info.mtimeMs)
    }
  }).sort((a, b) => (a.type === 'dir' && b.type !== 'dir' ? -1 : a.type !== 'dir' && b.type === 'dir' ? 1 : a.name.localeCompare(b.name)))
  return { path: target, parent: dirname(target), home: localRoot, entries, truncated: false }
}

function progress(input, direction, status, patch) {
  return {
    transferId: input.transferId, direction, status,
    totalFiles: 1, doneFiles: 0, currentName: null, transferred: 0, total: 0,
    ...patch
  }
}

const overrides = {
  'connections:list': () => [host],
  'ssh:connect': () => ({ sessionId: 'mock-session', sftpAvailable: true, homePath: '/home/ops' }),
  'ssh:write': () => {},
  'ssh:resize': () => {},
  'ssh:disconnect': () => {},
  'ssh:metrics': () => null,
  'ssh:metricsHistory': () => ({ samples: [], stale: true }),
  'ssh:listTunnels': () => [],
  'ssh:listDir': (_, input) => {
    const entries = remoteEntries(input.path)
    return { path: input.path, parent: input.path === '/' ? '/' : dirname(input.path), entries }
  },
  'ssh:listLocalDir': (_, input) => localEntries(input?.path),
  'ssh:pickLocalFiles': async () => ({ paths: [join(localRoot, 'upload.txt')] }),
  'ssh:mkdir': (_, input) => {
    const target = input.remoteDir === '/' ? `/${input.name}` : `${input.remoteDir}/${input.name}`
    remoteFiles[target] = { dirs: [], files: {} }
    const parent = remoteFiles[input.remoteDir]
    if (parent && !parent.dirs.includes(input.name)) parent.dirs.push(input.name)
    return { path: target }
  },
  'ssh:sftpUpload': async (event, input) => {
    uploads.push(input)
    const name = input.localPaths[0].split(/[\\/]/).pop()
    event.sender.send('ssh:sftpTransfer', progress(input, 'upload', 'running', {
      totalFiles: 1, doneFiles: 0, currentName: name, transferred: 5, total: 11
    }))
    await sleep(450)
    event.sender.send('ssh:sftpTransfer', progress(input, 'upload', 'done', {
      totalFiles: 1, doneFiles: 1, currentName: null, transferred: 0, total: 0
    }))
    return {
      transferId: input.transferId, direction: 'upload', status: 'done',
      totalFiles: 1, doneFiles: 1, failedFiles: 0, skippedFiles: 0, errors: [], skipped: []
    }
  },
  'ssh:sftpDownload': async (event, input) => {
    downloads.push(input)
    const name = input.remotePaths[0].split('/').pop()
    event.sender.send('ssh:sftpTransfer', progress(input, 'download', 'running', {
      totalFiles: input.remotePaths.length, doneFiles: 0, currentName: name, transferred: 4, total: 8
    }))
    await sleep(450)
    for (const remotePath of input.remotePaths) {
      const base = remotePath.split('/').pop()
      if (base === 'readme.txt') writeFileSync(join(input.localDir, base), 'downloaded')
    }
    event.sender.send('ssh:sftpTransfer', progress(input, 'download', 'done', {
      totalFiles: input.remotePaths.length, doneFiles: input.remotePaths.length,
      currentName: null, transferred: 0, total: 0
    }))
    return {
      transferId: input.transferId, direction: 'download', status: 'done',
      totalFiles: input.remotePaths.length, doneFiles: input.remotePaths.length,
      failedFiles: 0, skippedFiles: 0, errors: [], skipped: []
    }
  }
}
const handle = ipcMain.handle.bind(ipcMain)
ipcMain.handle = (name, listener) => handle(name, overrides[name] ?? listener)

const fail = error => { console.error(error?.stack || error); app.exit(1) }
setTimeout(() => fail(new Error('SFTP UI timeout')), 40000)
app.once('browser-window-created', (_, win) => {
  win.show = () => {}
  win.webContents.setBackgroundThrottling(false)
  win.webContents.on('console-message', (details) => {
    if (details.level === 'error') console.error('[renderer]', details.message)
  })
  win.webContents.once('did-finish-load', async () => {
    const js = code => win.webContents.executeJavaScript(code).catch((error) => {
      console.error('Failed UI script:', code.slice(0, 240))
      throw error
    })
    const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
    async function check(code, label) {
      for (let i = 0; i < 80; i += 1) {
        if (await js('Boolean(' + code + ')')) return
        await wait(50)
      }
      throw new Error((label || code) + ' missing: ' + (await js('document.body.innerText')).slice(-700))
    }
    async function key(target, keyName, ctrlKey = false) {
      await js(`${target}.dispatchEvent(new KeyboardEvent('keydown', { key: ${JSON.stringify(keyName)}, ctrlKey: ${ctrlKey}, bubbles: true, cancelable: true }))`)
      await wait(80)
    }
    async function command(label) {
      await key('document.activeElement', 'k', true)
      const input = 'document.querySelector(\'[aria-label="搜索连接或操作"]\')'
      await check(input + ' === document.activeElement', '命令面板输入框')
      await js(`Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(${input}, ${JSON.stringify(label)});
        ${input}.dispatchEvent(new Event('input', { bubbles: true }))`)
      await wait(100)
      await key(input, 'Enter')
    }
    async function clickText(text, scope = 'document') {
      const root = scope === 'document' ? 'document' : `document.querySelector(${JSON.stringify(scope)})`
      const ok = await js(`(() => {
        const button = [...${root}.querySelectorAll('button')].find(b => b.textContent.trim().includes(${JSON.stringify(text)}) && b.getClientRects().length)
        if (!button || button.disabled) return false
        button.click()
        return true
      })()`)
      assert.ok(ok, '按钮不可用：' + text)
      await wait(120)
    }
    async function drag(fromExpr, toExpr) {
      const ok = await js(`(() => {
        const source = ${fromExpr}
        const target = ${toExpr}
        if (!source || !target) return false
        const dataTransfer = new DataTransfer()
        source.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer }))
        target.dispatchEvent(new DragEvent('dragenter', { bubbles: true, cancelable: true, dataTransfer }))
        target.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer }))
        target.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer }))
        source.dispatchEvent(new DragEvent('dragend', { bubbles: true, cancelable: true, dataTransfer }))
        return true
      })()`)
      assert.ok(ok, '拖拽元素未找到')
    }
    const localRow = name => `[...document.querySelectorAll('[data-sftp-local] button')].find(b => b.textContent.includes(${JSON.stringify(name)}))`
    const remoteRow = name => `[...document.querySelectorAll('[data-sftp-remote] button')].find(b => b.textContent.includes(${JSON.stringify(name)}))`
    try {
      win.setSize(1440, 920)
      await wait(700)
      await require('./navigation.cjs').openView(js, '工作台')
      await command('测试主机')
      await check('document.querySelector("[aria-label=主机监控]:not([disabled])")', 'SSH 会话就绪')
      await clickText('SFTP', 'main')
      await check('document.querySelector("[data-sftp-panel]")', 'SFTP 面板')
      await check(`document.querySelector('[data-sftp-local]')?.innerText.includes('upload.txt')`, '本地列表')
      await check(`document.querySelector('[data-sftp-remote]')?.innerText.includes('releases')`, '远程列表')
      await check(`document.querySelector('[data-sftp-remote]')?.innerText.includes('readme.txt')`, '远程文件')
      const width = await js(`document.querySelector('[data-sftp-panel]').style.width`)
      assert.equal(width, '620px')

      await drag(localRow('upload.txt'), remoteRow('releases'))
      await check(`document.querySelector('[data-sftp-task="upload"]')?.innerText.includes('传输中')`, '上传进行中')
      await wait(250)
      await check(`document.querySelector('[data-sftp-task="upload"]')?.innerText.includes('已完成')`, '上传完成')
      assert.equal(uploads.length, 1)
      assert.equal(uploads[0].remoteDir, '/home/ops/releases')
      assert.deepEqual(uploads[0].localPaths, [join(localRoot, 'upload.txt')])
      assert.match(uploads[0].transferId, /^[a-zA-Z0-9-]{8,64}$/)

      await js(`${remoteRow('logs')}.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))`)
      await check(`document.querySelector('[data-sftp-remote]')?.innerText.includes('app.log')`, '远程进入子目录')
      await js('document.querySelector(\'[aria-label="远程上级目录"]\').click()')
      await check(`document.querySelector('[data-sftp-remote]')?.innerText.includes('releases')`, '远程返回上级')

      await drag(remoteRow('readme.txt'), `document.querySelector('[data-sftp-local]')`)
      await check(`document.querySelector('[data-sftp-task="download"]')?.innerText.includes('传输中')`, '下载进行中')
      await wait(250)
      await check(`document.querySelector('[data-sftp-task="download"]')?.innerText.includes('已完成')`, '下载完成')
      assert.equal(downloads.length, 1)
      assert.deepEqual(downloads[0].remotePaths, ['/home/ops/readme.txt'])
      assert.equal(downloads[0].localDir, localRoot)
      await check(`document.querySelector('[data-sftp-local]')?.innerText.includes('readme.txt')`, '下载后刷新本地列表')

      await clickText('上传文件', 'main')
      await wait(150)
      assert.equal(uploads.length, 2)
      assert.equal(uploads[1].remoteDir, '/home/ops')
      assert.deepEqual(uploads[1].localPaths, [join(localRoot, 'upload.txt')])
      await check(`[...document.querySelectorAll('[data-sftp-task="upload"]')].filter(el => el.innerText.includes('已完成')).length === 2`, '工具条上传完成')

      await js(`${remoteRow('readme.txt')}.click()`)
      await js(`(() => { const row = ${remoteRow('releases')}; row.dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: true })); })()`)
      await clickText('下载所选', 'main')
      await wait(150)
      assert.equal(downloads.length, 2)
      assert.deepEqual(downloads[1].remotePaths, ['/home/ops/releases', '/home/ops/readme.txt'])
      assert.equal(downloads[1].localDir, localRoot)
      await check(`[...document.querySelectorAll('[data-sftp-task="download"]')].filter(el => el.innerText.includes('已完成')).length === 2`, '工具条下载完成')
      await check('document.querySelector("[data-sftp-panel]").innerText.includes("SFTP")', '面板标题')
      console.log('PASS 090: graphical SFTP dual panes, folder-target drop, bidirectional drag, toolbar transfers')
      app.exit(0)
    } catch (error) { fail(error) }
  })
})
require(join(resolve(process.argv[2] || 'out'), 'main', 'index.js'))
