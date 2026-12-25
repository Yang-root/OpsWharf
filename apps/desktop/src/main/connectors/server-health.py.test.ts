import { spawnSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import program from './server-health.py?raw'

function findPython(): string | null {
  for (const bin of ['python3', 'python']) {
    const res = spawnSync(bin, ['-c', 'import sys; print(sys.executable)'], { encoding: 'utf8' })
    if (res.status === 0 && res.stdout.trim()) return res.stdout.trim()
  }
  return null
}

const PYTHON = findPython()
const describePy = PYTHON ? describe : describe.skip

describePy('118 固定 Python 只读模板 server-health.py 离线校验', () => {
  let workDir = ''
  let procDir = ''
  let sysDir = ''
  let etcDir = ''
  let binDir = ''

  function writeEchoShim(name: string, lines: string[], opts: { stderr?: boolean; exitCode?: number } = {}) {
    const code = opts.exitCode ?? 0
    if (process.platform === 'win32') {
      const prefix = opts.stderr ? '1>&2 ' : ''
      const body =
        ['@echo off', ...lines.map((l) => `${prefix}echo ${l.replace(/([&|<>^%])/g, '^$1')}`), `exit /b ${code}`].join(
          '\r\n'
        ) + '\r\n'
      writeFileSync(join(binDir, `${name}.cmd`), body, 'utf8')
    } else {
      const sh = join(binDir, name)
      const redir = opts.stderr ? ' >&2' : ''
      const body =
        ['#!/bin/sh', ...lines.map((l) => `printf '%s\\n' '${l.replace(/'/g, `'\\''`)}'${redir}`), `exit ${code}`].join(
          '\n'
        ) + '\n'
      writeFileSync(sh, body, 'utf8')
      chmodSync(sh, 0o755)
    }
  }

  function writeRawShim(name: string, winCmdBody: string, posixShBody: string) {
    if (process.platform === 'win32') {
      writeFileSync(join(binDir, `${name}.cmd`), winCmdBody.replace(/\r?\n/g, '\r\n'), 'utf8')
    } else {
      const sh = join(binDir, name)
      writeFileSync(sh, posixShBody, 'utf8')
      chmodSync(sh, 0o755)
    }
  }

  function writeShim(name: string, pyBody: string) {
    const scriptPath = join(binDir, `mock_${name}.py`)
    writeFileSync(scriptPath, pyBody, 'utf8')
    if (process.platform === 'win32') {
      writeFileSync(join(binDir, `${name}.cmd`), `@echo off\r\n"${PYTHON}" "${scriptPath}" %*\r\n`, 'utf8')
    } else {
      const sh = join(binDir, name)
      writeFileSync(sh, `#!/bin/sh\nexec "${PYTHON}" "${scriptPath}" "$@"\n`, 'utf8')
      chmodSync(sh, 0o755)
    }
  }

  function cleanPythonEnv(): NodeJS.ProcessEnv {
    const env: NodeJS.ProcessEnv = { ...process.env }
    delete env.PYTHONUTF8
    delete env.PYTHONIOENCODING
    return env
  }

  function runTemplate(
    req: Record<string, unknown>,
    opts: { budgetSec?: number; sampleWindowSec?: number } = {}
  ): { status: number | null; stdout: string; parsed: Record<string, unknown> } {
    const modPath = join(workDir, 'server_health_mod.py')
    writeFileSync(modPath, program, 'utf8')
    const harness = `
import json, os, sys, types
sys.path.insert(0, ${JSON.stringify(workDir)})
import server_health_mod as m
m.PROC_ROOT = ${JSON.stringify(procDir)}
m.SYS_ROOT = ${JSON.stringify(sysDir)}
m.ETC_ROOT = ${JSON.stringify(etcDir)}
m.SAFE_ENV = {'PATH': ${JSON.stringify(binDir)} + os.pathsep + os.environ.get('PATH', ''), 'LC_ALL': 'C'}
m.TOTAL_BUDGET_SEC = ${opts.budgetSec ?? 12.0}
m.SAMPLE_WINDOW_SEC = ${opts.sampleWindowSec ?? 0.05}
def fake_statvfs(path):
    ns = types.SimpleNamespace()
    if path == '/':
        ns.f_blocks, ns.f_frsize, ns.f_bavail, ns.f_bfree = 100000, 4096, 20000, 20000
        ns.f_files, ns.f_ffree = 10000, 1000
    else:
        ns.f_blocks, ns.f_frsize, ns.f_bavail, ns.f_bfree = 50000, 4096, 40000, 40000
        ns.f_files, ns.f_ffree = 5000, 4500
    return ns
m.STATVFS = fake_statvfs
out = m.run_probe(json.loads(sys.stdin.read()))
m._emit_json(out)
`
    const res = spawnSync(PYTHON!, ['-c', harness], {
      input: JSON.stringify(req),
      encoding: 'utf8',
      env: cleanPythonEnv(),
      timeout: 35000
    })
    return {
      status: res.status,
      stdout: res.stdout,
      parsed: JSON.parse(res.stdout.trim()) as Record<string, unknown>
    }
  }

  beforeEach(() => {
    workDir = mkdtempSync(join(tmpdir(), 'opswharf-118-py-'))
    procDir = join(workDir, 'proc')
    sysDir = join(workDir, 'sys')
    etcDir = join(workDir, 'etc')
    binDir = join(workDir, 'bin')
    mkdirSync(join(procDir, 'net'), { recursive: true })
    mkdirSync(join(procDir, 'sys', 'fs'), { recursive: true })
    mkdirSync(join(sysDir, 'bus', 'pci', 'devices', 'pci_0000_01_00_0'), { recursive: true })
    mkdirSync(join(sysDir, 'block'), { recursive: true })
    mkdirSync(join(sysDir, 'class', 'net', 'eth0'), { recursive: true })
    mkdirSync(etcDir, { recursive: true })
    mkdirSync(binDir, { recursive: true })

    writeFileSync(
      join(procDir, 'cpuinfo'),
      'processor\t: 0\nphysical id\t: 0\ncore id\t: 0\nmodel name\t: Intel Xeon Test\n\nprocessor\t: 1\nphysical id\t: 0\ncore id\t: 1\nmodel name\t: Intel Xeon Test\n',
      'utf8'
    )
    writeFileSync(
      join(procDir, 'stat'),
      'cpu  1000 0 500 8500 0 0 0 0\ncpu0 500 0 250 4250 0 0 0 0\ncpu1 500 0 250 4250 0 0 0 0\n',
      'utf8'
    )
    writeFileSync(join(procDir, 'loadavg'), '1.25 0.90 0.70 2/120 555\n', 'utf8')
    writeFileSync(join(procDir, 'uptime'), '86420.5 12000.0\n', 'utf8')
    writeFileSync(
      join(procDir, 'meminfo'),
      'MemTotal:       16384000 kB\nMemFree:         2048000 kB\nMemAvailable:    6144000 kB\nBuffers:          512000 kB\nCached:          3072000 kB\nSwapTotal:       4096000 kB\nSwapFree:        3072000 kB\n',
      'utf8'
    )
    writeFileSync(join(procDir, 'vmstat'), 'nr_free_pages 1000\noom_kill 2\n', 'utf8')
    writeFileSync(
      join(procDir, 'mounts'),
      [
        '/dev/sda1 / ext4 rw,relatime 0 0',
        '/dev/nvme0n1p1 /data xfs ro,noatime 0 0',
        '10.0.0.5:/export /mnt/nfs nfs4 rw,hard 0 0',
        '//10.0.0.6/share /mnt/smb cifs rw 0 0',
        's3fs /mnt/s3 fuse.s3fs rw 0 0',
        'auto /misc autofs rw 0 0',
        'tmpfs /run tmpfs rw 0 0',
        'overlay /var/lib/docker/overlay2 overlay rw 0 0'
      ].join('\n') + '\n',
      'utf8'
    )
    writeFileSync(
      join(procDir, 'diskstats'),
      '   8 0 sda 100 0 2000 50 50 0 1000 25 0 60 75\n',
      'utf8'
    )
    writeFileSync(
      join(procDir, 'mdstat'),
      'Personalities : [raid1]\nmd0 : active raid1 sda1[0] sdb1[1]\n      1048576 blocks [2/1] [U_]\n',
      'utf8'
    )
    writeFileSync(
      join(procDir, 'net', 'dev'),
      'Inter-|   Receive |  Transmit\n face |bytes packets errs drop fifo frame compressed multicast|bytes packets errs drop fifo colls carrier compressed\n    lo: 100 1 0 0 0 0 0 0 100 1 0 0 0 0 0 0\n  eth0: 50000 100 1 2 0 0 0 0 25000 80 0 1 0 0 0 0\n',
      'utf8'
    )
    writeFileSync(
      join(procDir, 'net', 'snmp'),
      'Tcp: RtoAlgorithm ActiveOpens OutSegs RetransSegs InErrs OutRsts\nTcp: 1 10 1000 25 1 2\n',
      'utf8'
    )
    writeFileSync(join(procDir, 'sys', 'fs', 'file-nr'), '4096\t0\t100000\n', 'utf8')
    writeFileSync(join(sysDir, 'class', 'net', 'eth0', 'operstate'), 'up\n', 'utf8')
    writeFileSync(join(sysDir, 'class', 'net', 'eth0', 'speed'), '1000\n', 'utf8')
    writeFileSync(join(etcDir, 'os-release'), 'PRETTY_NAME="Ubuntu 24.04.1 LTS"\n', 'utf8')
    writeFileSync(join(etcDir, 'resolv.conf'), 'nameserver 127.0.0.53\nnameserver 10.0.0.2\n', 'utf8')

    // Create 10 physical block devices + non-physical devices to test whitelist <= 8 cap
    for (const dev of ['sda', 'sdb', 'sdc', 'sdd', 'sde', 'sdf', 'sdg', 'sdh', 'sdi', 'nvme0n1', 'loop0', 'dm-0', 'sda1']) {
      mkdirSync(join(sysDir, 'block', dev), { recursive: true })
    }
    writeFileSync(join(sysDir, 'bus', 'pci', 'devices', 'pci_0000_01_00_0', 'vendor'), '0x10de\n', 'utf8')
    writeFileSync(join(sysDir, 'bus', 'pci', 'devices', 'pci_0000_01_00_0', 'class'), '0x030200\n', 'utf8')

    writeRawShim(
      'ps',
      [
        '@echo off',
        'if "%~1"=="-eL" (',
        '  for /L %%i in (1,1,45) do echo %%i',
        '  exit /b 0',
        ')',
        'echo   101     1 ops_admin S 12.5  3.2  512000 python3',
        'echo   102     1 root     Z  0.0  0.0       0 defunct_proc',
        'echo   103     1 www-data R  2.1  1.1  102400 nginx',
        ''
      ].join('\n'),
      [
        '#!/bin/sh',
        'if [ "$1" = "-eL" ]; then',
        '  i=1; while [ "$i" -le 45 ]; do echo "$i"; i=$((i+1)); done',
        '  exit 0',
        'fi',
        "printf '%s\\n' '  101     1 ops_admin S 12.5  3.2  512000 python3'",
        "printf '%s\\n' '  102     1 root     Z  0.0  0.0       0 defunct_proc'",
        "printf '%s\\n' '  103     1 www-data R  2.1  1.1  102400 nginx'",
        ''
      ].join('\n')
    )
    writeRawShim(
      'nvidia-smi',
      [
        '@echo off',
        'if "%~1"=="--query-gpu" (',
        '  echo 0, GPU-aaaa, NVIDIA A10, 550.54.14, 65, 40, 12288, 24576, 72, 110.5, 150.0, 48, P0, Enabled, 0, 0, 2, 0',
        '  echo 1, GPU-bbbb, NVIDIA A10, 550.54.14, 15, 10, 2048, 24576, 54, 42.0, 150.0, 32, P2, Enabled, 0, 1, 0, 1',
        '  exit /b 0',
        ')',
        'if "%~1"=="--query-compute-apps" (',
        '  echo GPU-aaaa, 101, /usr/bin/python3, 12000',
        '  exit /b 0',
        ')',
        'echo ^| NVIDIA-SMI 550.54.14  Driver Version: 550.54.14  CUDA Version: 12.4 ^|',
        ''
      ].join('\n'),
      [
        '#!/bin/sh',
        'case "$1" in',
        '  --query-gpu=*)',
        "    printf '%s\\n' '0, GPU-aaaa, NVIDIA A10, 550.54.14, 65, 40, 12288, 24576, 72, 110.5, 150.0, 48, P0, Enabled, 0, 0, 2, 0'",
        "    printf '%s\\n' '1, GPU-bbbb, NVIDIA A10, 550.54.14, 15, 10, 2048, 24576, 54, 42.0, 150.0, 32, P2, Enabled, 0, 1, 0, 1'",
        '    ;;',
        '  --query-compute-apps=*)',
        "    printf '%s\\n' 'GPU-aaaa, 101, /usr/bin/python3, 12000'",
        '    ;;',
        '  *)',
        "    printf '%s\\n' '| NVIDIA-SMI 550.54.14  Driver Version: 550.54.14  CUDA Version: 12.4 |'",
        '    ;;',
        'esac',
        ''
      ].join('\n')
    )
    writeEchoShim('smartctl', [
      'SMART overall-health self-assessment test result: PASSED',
      '194 Temperature_Celsius 0x0022 065 050 000 Old_age Always - 35'
    ])
    writeEchoShim('vgs', ['vg0|107374182400|21474836480|1|2'])
    writeEchoShim('timedatectl', ['NTPSynchronized=yes', 'NTP=yes'])
    writeRawShim(
      'ss',
      [
        '@echo off',
        'if "%~1"=="-s" (',
        '  echo TCP:   42 (estab 18, closed 5, orphaned 0, timewait 4)',
        '  exit /b 0',
        ')',
        'echo tcp LISTEN 0 128 127.0.0.1:8000 0.0.0.0:* users:(("vllm",pid=101,fd=7))',
        'echo tcp LISTEN 0 128 0.0.0.0:22 0.0.0.0:* users:(("sshd",pid=10,fd=3))',
        ''
      ].join('\n'),
      [
        '#!/bin/sh',
        'if [ "$1" = "-s" ]; then',
        "  printf '%s\\n' 'TCP:   42 (estab 18, closed 5, orphaned 0, timewait 4)'",
        '  exit 0',
        'fi',
        `printf '%s\\n' 'tcp LISTEN 0 128 127.0.0.1:8000 0.0.0.0:* users:(("vllm",pid=101,fd=7))'`,
        `printf '%s\\n' 'tcp LISTEN 0 128 0.0.0.0:22 0.0.0.0:* users:(("sshd",pid=10,fd=3))'`,
        ''
      ].join('\n')
    )
    writeEchoShim('ip', ['2: eth0    inet 10.0.1.18/24 brd 10.0.1.255 scope global eth0'])
    writeEchoShim('journalctl', [
      '2026-12-25T10:00:00+0800 host kernel: Out of memory: Killed process 999 (worker) total-vm:8192kB'
    ])
    writeEchoShim('systemctl', ['ops_worker.service loaded failed failed Worker daemon failed'])
  })

  afterEach(() => {
    rmSync(workDir, { recursive: true, force: true })
  })

  it('全 6 类正常采集：含多卡 GPU、线程数、排除 NFS/CIFS/FUSE 挂载、SMART 白名单最多 8 盘、零公网 DNS', () => {
    // Windows 下每个 .cmd + python shim 冷启动较慢，测试放宽预算以覆盖全部 8 盘白名单；生产固定 12s
    const { status, stdout, parsed } = runTemplate(
      {
        sections: ['cpu', 'gpu', 'memory', 'disk', 'network', 'process'],
        topN: 10
      },
      { budgetSec: 30 }
    )
    expect(status).toBe(0)
    expect(stdout).not.toContain('\ufffd')
    expect(Buffer.byteLength(stdout, 'utf8')).toBeLessThanOrEqual(64 * 1024)
    expect(stdout.trim().includes('\n')).toBe(false)

    const gpu = parsed.gpu as Record<string, unknown>
    expect(gpu.status).toBe('available')
    expect(gpu.count).toBe(2)
    expect(gpu.driverVersion).toBe('550.54.14')
    expect(gpu.cudaVersion).toBe('12.4')

    const disk = parsed.disk as {
      mounts: Array<{ mountPoint: string; fsType: string; mountState: string }>
      storageHealth: { smart: { devices: Array<{ device: string }>; truncated?: boolean }; raid: { arrays: Array<{ degraded: boolean }> } }
    }
    // NFS/CIFS/FUSE/autofs/tmpfs/overlay 均被严格排除
    expect(disk.mounts.map((m) => m.mountPoint)).toEqual(['/', '/data'])
    expect(disk.mounts[1].mountState).toBe('ro')
    // SMART 仅扫物理块设备白名单且最多 8 盘，排除 loop0/dm-0/sda1
    expect(disk.storageHealth.smart.devices).toHaveLength(8)
    expect(disk.storageHealth.smart.truncated).toBe(true)
    expect(disk.storageHealth.smart.devices.every((d) => !/(loop|dm-|sda1)/.test(d.device))).toBe(true)
    expect(disk.storageHealth.raid.arrays[0].degraded).toBe(true)

    const proc = parsed.process as { threadCount: number; zombieCount: number; failedUnits: { count: number } }
    // 优先直读 /proc/loadavg 第 4 段（2/120 -> 120）
    expect(proc.threadCount).toBe(120)
    expect(proc.zombieCount).toBe(1)
    expect(proc.failedUnits.count).toBe(1)

    const net = parsed.network as { dns: { resolverCount: number; note: string } }
    expect(net.dns.resolverCount).toBe(2)
    expect(net.dns.note).toContain('零公网外联')
  }, 40000)

  it('检测到 NVIDIA PCI 但缺少驱动时返回 driver_missing 与受控建议，无 PCI 返回 no_gpu', () => {
    writeEchoShim(
      'nvidia-smi',
      ["NVIDIA-SMI has failed because it couldn't communicate with the NVIDIA driver."],
      { stderr: true, exitCode: 9 }
    )
    const r1 = runTemplate({ sections: ['gpu'] })
    expect(r1.stdout).not.toContain('\ufffd')
    const gpu1 = r1.parsed.gpu as { status: string; suggestions: string[] }
    expect(gpu1.status).toBe('driver_missing')
    expect(gpu1.suggestions.length).toBeGreaterThan(0)

    rmSync(join(sysDir, 'bus', 'pci', 'devices', 'pci_0000_01_00_0'), { recursive: true, force: true })
    writeEchoShim('nvidia-smi', ['No devices were found'], { stderr: true, exitCode: 6 })
    const r2 = runTemplate({ sections: ['gpu'] })
    expect(r2.stdout).not.toContain('\ufffd')
    expect((r2.parsed.gpu as { status: string }).status).toBe('no_gpu')
  }, 15000)

  it('总时间预算不足时跳过增强项并记录 missing[]，且 Popen 流式截断超大子进程输出 <= 64 KiB', () => {
    // 模拟超大输出 (> 256 KiB) 的 ps，验证 Popen 流式 max_bytes 截断与最终单行 JSON <= 64 KiB
    writeShim(
      'ps',
      `import sys
if '-eL' in sys.argv:
    print('1')
else:
    for i in range(1, 5000):
        print(f'{i} 1 root S 0.1 0.1 1024 proc_{i}_' + 'A'*40)
`
    )
    const big = runTemplate({ sections: ['process'], topN: 10 }, { budgetSec: 20 })
    expect(big.status).toBe(0)
    expect(Buffer.byteLength(big.stdout, 'utf8')).toBeLessThanOrEqual(64 * 1024)

    // 模拟预算极紧（0.8s），smartctl 慢耗时触发预算跳过并写入 missing[]
    writeShim('smartctl', `import time; time.sleep(1.5); print('PASSED')`)
    const tight = runTemplate({ sections: ['disk'] }, { budgetSec: 0.8, sampleWindowSec: 0.01 })
    expect(tight.status).toBe(0)
    const missing = tight.parsed.missing as Array<{ section: string; code: string }>
    expect(missing.some((m) => m.section === 'disk' && m.code === 'timeout')).toBe(true)
  }, 20000)

  it('socket.getaddrinfo 阻塞 3s 时在 ≤2s 内受控超时返回并标本机解析超时，且 loadavg 无第 4 段时回退 ps -eL', () => {
    // 测试 socket.getaddrinfo 阻塞 3s，daemon 线程 1s 超时受控返回
    const modPath = join(workDir, 'server_health_mod.py')
    writeFileSync(modPath, program, 'utf8')
    const harness = `
import json, os, socket, sys, time
sys.path.insert(0, ${JSON.stringify(workDir)})
import server_health_mod as m
m.PROC_ROOT = ${JSON.stringify(procDir)}
m.SYS_ROOT = ${JSON.stringify(sysDir)}
m.ETC_ROOT = ${JSON.stringify(etcDir)}
m.SAFE_ENV = {'PATH': '', 'LC_ALL': 'C'}
m.SAMPLE_WINDOW_SEC = 0.01
def slow_addr(*args, **kwargs):
    time.sleep(3.0)
    return []
socket.getaddrinfo = slow_addr
t0 = time.monotonic()
out = m.run_probe({'sections': ['network']})
elapsed = time.monotonic() - t0
m._emit_json({'elapsed': elapsed, 'out': out})
`
    const res = spawnSync(PYTHON!, ['-c', harness], { encoding: 'utf8', env: cleanPythonEnv(), timeout: 8000 })
    expect(res.status).toBe(0)
    expect(res.stdout).not.toContain('\ufffd')
    const wrapped = JSON.parse(res.stdout.trim()) as {
      elapsed: number
      out: { network: { dns: { ok: boolean; note: string } }; missing: Array<{ item: string; code: string }> }
    }
    expect(wrapped.elapsed).toBeLessThanOrEqual(2.0)
    expect(wrapped.out.network.dns.ok).toBe(false)
    expect(wrapped.out.network.dns.note).toContain('本机解析超时（≤1s）')
    expect(wrapped.out.missing.some((item) => item.item === 'dns' && item.code === 'timeout')).toBe(true)

    // loadavg 缺少第 4 段时回退 ps -eL 统计线程数（45）
    writeFileSync(join(procDir, 'loadavg'), '1.25 0.90 0.70\n', 'utf8')
    const fallbackRes = runTemplate({ sections: ['process'] }, { budgetSec: 20 })
    expect((fallbackRes.parsed.process as { threadCount: number }).threadCount).toBe(45)
  }, 15000)
})
