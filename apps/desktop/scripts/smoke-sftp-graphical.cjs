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
  '/home/ops': {
    dirs: ['releases', 'logs'],
    files: { 'readme.txt': 'remote readme', 'extra.txt': 'delete me' }
  },
  '/home/ops/releases': { dirs: [], files: {} },
  '/home/ops/logs': { dirs: [], files: { 'app.log': 'remote log' } }
}
const host = {
  id: 'h', name: '测试主机', type: 'ssh', env: 'test', host: 'localhost', port: 22,
  updatedAt: new Date().toISOString()
}
const uploads = []
const downloads = []
const writes = []
const renames = []
const deletes = []
const chmods = []
const opened = []
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

function splitRemote(path) {
  const index = path.lastIndexOf('/')
  if (index <= 0) return { parent: '/', name: path.slice(1) }
  return { parent: path.slice(0, index), name: path.slice(index + 1) }
}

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
  'ssh:write': (_, input) => {
    writes.push(input?.data ?? '')
  },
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
      if (base.endsWith('.txt')) writeFileSync(join(input.localDir, base), 'downloaded')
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
  },
  'ssh:statRemote': (_, input) => {
    const { parent, name } = splitRemote(input.remotePath)
    const node = remoteFiles[parent]
    if (!node) throw new Error('目录不存在')
    const isDir = node.dirs.includes(name)
    if (!isDir && node.files[name] === undefined) throw new Error('文件不存在')
    return {
      path: input.remotePath,
      name,
      type: isDir ? 'dir' : 'file',
      size: isDir ? 0 : Buffer.byteLength(node.files[name]),
      modifiedAt: Date.now() - 30000,
      accessedAt: Date.now() - 10000,
      mode: isDir ? 0o040755 : 0o100644,
      uid: 1000,
      gid: 100,
      isSymbolicLink: false,
      linkTarget: null
    }
  },
  'ssh:renameRemote': (_, input) => {
    const { parent, name } = splitRemote(input.remotePath)
    const node = remoteFiles[parent]
    if (!node) throw new Error('目录不存在')
    const target = input.newName
    if (node.dirs.includes(name)) {
      node.dirs = node.dirs.map(item => (item === name ? target : item))
      remoteFiles[input.remotePath] = remoteFiles[`${parent === '/' ? '' : parent}/${target}`] || { dirs: [], files: {} }
    } else if (node.files[name] !== undefined) {
      node.files[target] = node.files[name]
      delete node.files[name]
    } else {
      throw new Error('文件不存在')
    }
    renames.push(input)
    return { path: `${parent === '/' ? '' : parent}/${target}` }
  },
  'ssh:deleteRemote': (_, input) => {
    let deleted = 0
    for (const remotePath of input.remotePaths) {
      const { parent, name } = splitRemote(remotePath)
      const node = remoteFiles[parent]
      if (!node) continue
      if (node.files[name] !== undefined) {
        delete node.files[name]
        deleted += 1
      } else {
        const index = node.dirs.indexOf(name)
        if (index >= 0) {
          node.dirs.splice(index, 1)
          delete remoteFiles[remotePath]
          deleted += 1
        }
      }
    }
    deletes.push(input.remotePaths)
    return { deleted, failed: 0, errors: [] }
  },
  'ssh:chmodRemote': (_, input) => {
    chmods.push(input)
    return { path: input.remotePath, mode: input.mode }
  },
  'ssh:openRemoteFile': (_, input) => {
    opened.push(input)
    return { path: join(localRoot, 'mock-open.txt') }
  }
}
const handle = ipcMain.handle.bind(ipcMain)
ipcMain.handle = (name, listener) => handle(name, overrides[name] ?? listener)

const fail = error => { console.error(error?.stack || error); app.exit(1) }
setTimeout(() => fail(new Error('SFTP UI timeout')), 60000)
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
    const localRow = name => `[...document.querySelectorAll('[data-sftp-local] [role="button"]')].find(b => b.textContent.includes(${JSON.stringify(name)}))`
    const remoteRow = name => `[...document.querySelectorAll('[data-sftp-remote] [role="button"]')].find(b => b.textContent.includes(${JSON.stringify(name)}))`
    async function rightClick(expr) {
      const ok = await js(`(() => {
        const el = ${expr}
        if (!el) return false
        el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 520, clientY: 320 }))
        return true
      })()`)
      assert.ok(ok, '右键目标未找到')
      await wait(140)
    }
    async function clickMenu(label) {
      const ok = await js(`(() => {
        const item = [...document.querySelectorAll('[data-sftp-menu] [role="menuitem"]')]
          .find(b => b.textContent.trim().includes(${JSON.stringify(label)}))
        if (!item || item.disabled) return false
        item.click()
        return true
      })()`)
      assert.ok(ok, '右键菜单项不可用：' + label)
      await wait(160)
    }
    async function setInput(selector, value) {
      const ok = await js(`(() => {
        const el = document.querySelector(${JSON.stringify(selector)})
        if (!el) return false
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, ${JSON.stringify(value)})
        el.dispatchEvent(new Event('input', { bubbles: true }))
        return true
      })()`)
      assert.ok(ok, '输入框未找到：' + selector)
      await wait(100)
    }
    try {
      win.setSize(1440, 920)
      await wait(700)
      await require('./navigation.cjs').openView(js, '工作台')
      await command('测试主机')
      await check('document.querySelector("[aria-label=主机监控]:not([disabled])")', 'SSH 会话就绪')
      const sftpButton = 'document.querySelector(\'main button[aria-label="SFTP 文件管理"]:enabled\')'
      await check(sftpButton + '?.getClientRects().length', 'SFTP 入口可用')
      await js(sftpButton + '.click()')
      await check('document.querySelector("[data-sftp-panel]")', 'SFTP 面板')
      await check(`document.querySelector('[data-sftp-remote]')?.innerText.includes('releases')`, '远程列表')
      await check(`document.querySelector('[data-sftp-remote]')?.innerText.includes('readme.txt')`, '远程文件')
      await check(`!document.querySelector('[data-sftp-local]')`, '默认隐藏本地目录')
      const width = await js(`document.querySelector('[data-sftp-panel]').style.width`)
      assert.equal(width, '620px')

      await clickText('本地目录', 'main')
      await check(`document.querySelector('[data-sftp-local]')?.innerText.includes('upload.txt')`, '展开后本地列表')
      await check(`document.querySelector('[data-sftp-panel]').style.width === '760px'`, '展开本地后自动加宽')
      await check(`document.querySelector('[data-sftp-toggle-local]').getAttribute('aria-pressed') === 'true'`, '本地目录按钮激活态')

      const resize = 'document.querySelector(\'[aria-label="SFTP 面板宽度"]\')'
      await key(resize, 'Home')
      await check(`document.querySelector('[data-sftp-panel]').style.width === '360px'`, '双栏允许手动收窄')
      await key(resize, 'Enter')
      await check(`document.querySelector('[data-sftp-panel]').style.width === '760px'`, '双栏复位')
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

      // 092：右键菜单与远程条目操作
      await js(`(() => {
        try {
          Object.defineProperty(navigator, 'clipboard', {
            configurable: true,
            value: { writeText: async (text) => { window.__copied = text } }
          })
        } catch {}
      })()`)
      await js(`document.querySelector('[data-sftp-remote]').click()`)
      await wait(100)

      await rightClick(remoteRow('readme.txt'))
      await check(`(() => {
        const menu = document.querySelector('[data-sftp-menu]')
        if (!menu) return false
        const text = menu.innerText
        return ['打开', '下载', '删除', '重命名', '复制文件路径', '路径写入终端', '属性', '权限'].every(item => text.includes(item))
      })()`, '远程右键菜单 8 项')
      await clickMenu('复制文件路径')
      await check(`window.__copied === '/home/ops/readme.txt'`, '复制远程路径')
      await check(`document.querySelector('[data-sftp-panel]').innerText.includes('已复制 1 个远程路径')`, '复制路径提示')

      const writesBefore = writes.length
      await rightClick(remoteRow('readme.txt'))
      await clickMenu('路径写入终端')
      assert.equal(writes.length, writesBefore + 1)
      assert.equal(writes.at(-1), '/home/ops/readme.txt ')
      await check(`document.querySelector('[data-sftp-panel]').innerText.includes('路径已写入终端输入')`, '写入终端提示')
      await js(`(() => {
        const row = ${remoteRow('readme.txt')}
        row.dispatchEvent(new MouseEvent('auxclick', { bubbles: true, cancelable: true, button: 1 }))
      })()`)
      await wait(140)
      assert.equal(writes.length, writesBefore + 2, '中键应写入终端')

      await rightClick(remoteRow('readme.txt'))
      await clickMenu('打开')
      await wait(140)
      assert.equal(opened.length, 1)
      assert.equal(opened[0].remotePath, '/home/ops/readme.txt')
      await check(`document.querySelector('[data-sftp-panel]').innerText.includes('已用系统默认程序打开 readme.txt')`, '打开文件提示')

      await rightClick(remoteRow('readme.txt'))
      await clickMenu('属性')
      await check(`(() => {
        const dialog = document.querySelector('[data-sftp-dialog="properties"]')
        if (!dialog) return false
        const text = dialog.innerText
        return text.includes('普通文件') && text.includes('644') && text.includes('1000 / 100') && text.includes('/home/ops/readme.txt')
      })()`, '属性弹窗内容')
      await clickText('关闭', '[data-sftp-dialog]')

      await rightClick(remoteRow('readme.txt'))
      await clickMenu('权限')
      await check(`document.querySelector('#sftp-permission-mode')?.value === '644'`, '权限弹窗初始八进制值')
      await setInput('#sftp-permission-mode', '755')
      await clickText('保存权限', '[data-sftp-dialog]')
      await wait(140)
      assert.equal(chmods.length, 1)
      assert.deepEqual(chmods[0], { sessionId: 'mock-session', remotePath: '/home/ops/readme.txt', mode: 0o755 })
      await check(`document.querySelector('[data-sftp-panel]').innerText.includes('权限更新为 755')`, '权限保存提示')

      await rightClick(remoteRow('readme.txt'))
      await clickMenu('重命名')
      await check(`document.querySelector('[data-sftp-dialog="rename"] input')?.value === 'readme.txt'`, '重命名弹窗初始值')
      await setInput('[data-sftp-dialog="rename"] input', 'notes.txt')
      await clickText('重命名', '[data-sftp-dialog]')
      await check(`document.querySelector('[data-sftp-remote]')?.innerText.includes('notes.txt') && !document.querySelector('[data-sftp-remote]')?.innerText.includes('readme.txt')`, '重命名后刷新')
      assert.equal(renames.length, 1)
      assert.equal(renames[0].newName, 'notes.txt')

      await rightClick(remoteRow('extra.txt'))
      await clickMenu('下载')
      await wait(620)
      assert.equal(downloads.at(-1).remotePaths[0], '/home/ops/extra.txt')
      assert.equal(downloads.at(-1).localDir, localRoot)

      await rightClick(remoteRow('extra.txt'))
      await clickMenu('删除')
      await check(`document.querySelector('[data-sftp-dialog="delete"]')?.innerText.includes('extra.txt')`, '删除确认弹窗')
      await clickText('确认删除', '[data-sftp-dialog]')
      await check(`!document.querySelector('[data-sftp-remote]')?.innerText.includes('extra.txt')`, '删除后刷新')
      assert.deepEqual(deletes.at(-1), ['/home/ops/extra.txt'])
      await check(`document.querySelector('[data-sftp-panel]').innerText.includes('已删除 1 项')`, '删除提示')

      // 092：云端（远程）条目拖到本地文件夹行，落到对应目录
      await js(`document.querySelector('[data-sftp-remote]').click()`)
      await wait(80)
      await drag(remoteRow('notes.txt'), localRow('docs'))
      await wait(620)
      assert.equal(downloads.at(-1).localDir, join(localRoot, 'docs'))
      assert.deepEqual(downloads.at(-1).remotePaths, ['/home/ops/notes.txt'])
      assert.ok(fs.existsSync(join(localRoot, 'docs', 'notes.txt')), '远程文件应下载到本地目标文件夹')

      // 092：多选时单文件菜单项禁用，Esc 关闭菜单
      await js(`${remoteRow('notes.txt')}.click()`)
      await js(`(() => { ${remoteRow('releases')}.dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: true })) })()`)
      await wait(80)
      await rightClick(remoteRow('notes.txt'))
      const multiOk = await js(`(() => {
        const items = [...document.querySelectorAll('[data-sftp-menu] [role="menuitem"]')]
        const find = label => items.find(b => b.textContent.trim().includes(label))
        return Boolean(find('重命名')?.disabled && find('属性')?.disabled && find('权限')?.disabled && find('打开')?.disabled && !find('删除')?.disabled && !find('下载')?.disabled)
      })()`)
      assert.ok(multiOk, '多选时重命名/属性/权限/打开应禁用')
      await js(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))`)
      await wait(100)
      await check(`!document.querySelector('[data-sftp-menu]')`, 'Esc 关闭右键菜单')

      await clickText('收起本地', 'main')
      await check(`!document.querySelector('[data-sftp-local]')`, '收起本地栏后隐藏')
      await check(`document.querySelector('[data-sftp-panel]').style.width === '620px'`, '收起本地后恢复宽度')
      await check(`document.querySelector('[data-sftp-toggle-local]').getAttribute('aria-pressed') === 'false'`, '本地目录按钮未激活')
      await check(`document.querySelector('[data-sftp-remote]')?.innerText.includes('releases')`, '隐藏本地后远程列表仍可见')

      console.log('PASS 093: SFTP local pane collapsed by default, toggle expands with auto width, collapse restores compact width')
      app.exit(0)
    } catch (error) { fail(error) }
  })
})
require(join(resolve(process.argv[2] || 'out'), 'main', 'index.js'))
