"""Fixed Linux read-only server health probe. Reads one JSON payload on stdin, emits one JSON line <= 64 KiB on stdout."""
import datetime
import json
import os
import platform
import re
import shutil
import socket
import subprocess
import sys
import threading
import time

for _stream in (sys.stdout, sys.stderr):
    if hasattr(_stream, 'reconfigure'):
        try:
            _stream.reconfigure(encoding='utf-8', errors='replace')
        except Exception:
            pass

MAX_STDOUT_BYTES = 64 * 1024
TOTAL_BUDGET_SEC = 12.0
SAMPLE_WINDOW_SEC = 0.3
MAX_CORES = 128
MAX_GPUS = 16
MAX_GPU_PROCS = 32
MAX_MOUNTS = 32
MAX_DISK_IO = 16
MAX_SMART_DISKS = 8
MAX_NICS = 32
MAX_LISTENERS = 50
MAX_OOM_EVENTS = 10
MAX_ZOMBIES = 10
MAX_FAILED_UNITS = 20

VALID_SECTIONS = ('cpu', 'gpu', 'memory', 'disk', 'network', 'process')
SMART_BLOCK_RE = re.compile(r'^(?:sd[a-z]+|nvme\d+n\d+|vd[a-z]+|hd[a-z]+|xvd[a-z]+)$')
EXCLUDED_FS_EXACT = {
    'cifs', 'autofs', 'proc', 'sysfs', 'devtmpfs', 'tmpfs', 'devpts',
    'overlay', 'squashfs', 'tracefs', 'debugfs', 'securityfs', 'pstore',
    'mqueue', 'hugetlbfs', 'configfs', 'bpf', 'ramfs', 'rpc_pipefs',
    'binfmt_misc', 'efivarfs', 'nsfs', 'fusectl', 'selinuxfs', 'iso9660'
}
EXCLUDED_FS_PREFIXES = ('nfs', 'smb', 'fuse', 'cgroup')

PROC_ROOT = '/proc'
SYS_ROOT = '/sys'
ETC_ROOT = '/etc'
STATVFS = getattr(os, 'statvfs', None)
SAFE_ENV = {'PATH': '/usr/sbin:/usr/bin:/sbin:/bin', 'LC_ALL': 'C'}


class BudgetExceeded(Exception):
    pass


def _read_text(path, limit=131072):
    try:
        with open(path, 'r', encoding='utf-8', errors='replace') as fh:
            return fh.read(limit)
    except OSError:
        return None


def _to_float(raw):
    if raw is None:
        return None
    s = str(raw).strip()
    if not s or s.upper() in ('N/A', '[N/A]', 'NONE', 'UNKNOWN', '[NOT SUPPORTED]'):
        return None
    try:
        val = float(s)
        return val if val == val and val not in (float('inf'), float('-inf')) else None
    except ValueError:
        return None


def _to_int(raw):
    val = _to_float(raw)
    return int(round(val)) if val is not None else None


def _excluded_fs(fs_type):
    ft = (fs_type or '').strip().lower()
    if not ft or ft in EXCLUDED_FS_EXACT:
        return True
    return any(ft.startswith(prefix) for prefix in EXCLUDED_FS_PREFIXES)


def _decode_mount_path(raw):
    return raw.replace('\\040', ' ').replace('\\011', '\t').replace('\\012', '\n').replace('\\134', '\\')


def _make_runner(deadline):
    def remaining():
        return deadline - time.monotonic()

    def run_ro(argv, timeout=2.5, max_bytes=32768):
        rem = remaining()
        if rem < 0.35:
            raise BudgetExceeded('总时间预算不足')
        eff_timeout = min(float(timeout), max(0.2, rem))
        exe = shutil.which(argv[0], path=SAFE_ENV.get('PATH')) or argv[0]
        try:
            proc = subprocess.Popen(
                [exe, *argv[1:]],
                shell=False,
                stdin=subprocess.DEVNULL,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                env=SAFE_ENV
            )
        except FileNotFoundError:
            return None, '', 'not_found', False
        except PermissionError:
            return None, '', 'permission_denied', False
        except OSError as exc:
            return None, '', str(exc)[:200], False

        out_buf = bytearray()
        err_buf = bytearray()
        state = {'truncated': False}

        def drain(stream, target, cap, mark_trunc):
            if stream is None:
                return
            try:
                while True:
                    chunk = stream.read(4096)
                    if not chunk:
                        break
                    room = cap - len(target)
                    if room > 0:
                        target.extend(chunk[:room])
                        if len(chunk) > room and mark_trunc:
                            state['truncated'] = True
                    elif mark_trunc:
                        state['truncated'] = True
            except Exception:
                pass

        t_out = threading.Thread(target=drain, args=(proc.stdout, out_buf, max_bytes, True), daemon=True)
        t_err = threading.Thread(target=drain, args=(proc.stderr, err_buf, 2048, False), daemon=True)
        t_out.start()
        t_err.start()
        try:
            code = proc.wait(timeout=eff_timeout)
            t_out.join(timeout=1.0)
            t_err.join(timeout=1.0)
            return (
                code,
                out_buf.decode('utf-8', errors='replace'),
                err_buf.decode('utf-8', errors='replace'),
                state['truncated']
            )
        except subprocess.TimeoutExpired:
            try:
                proc.kill()
                proc.wait(timeout=1.0)
            except Exception:
                pass
            t_out.join(timeout=0.5)
            t_err.join(timeout=0.5)
            raise BudgetExceeded('命令执行超时')
        finally:
            for pipe in (proc.stdout, proc.stderr):
                if pipe is not None:
                    try:
                        pipe.close()
                    except Exception:
                        pass

    return remaining, run_ro


def _read_proc_stat():
    raw = _read_text(os.path.join(PROC_ROOT, 'stat'))
    if not raw:
        return None
    totals = {}
    for line in raw.splitlines():
        if not line.startswith('cpu'):
            continue
        parts = line.split()
        key = parts[0]
        if key != 'cpu' and not key[3:].isdigit():
            continue
        nums = [int(x) for x in parts[1:11] if x.isdigit()]
        if len(nums) >= 4:
            while len(nums) < 8:
                nums.append(0)
            totals[key] = nums
    return totals if totals else None


def _diff_cpu_sample(t0, t1):
    if not t0 or not t1 or 'cpu' not in t0 or 'cpu' not in t1:
        return None, None, None, None, None, [], False

    def calc(a, b):
        d = [max(0, b[i] - a[i]) for i in range(min(len(a), len(b)))]
        total = sum(d)
        if total <= 0:
            return None
        user = (d[0] + d[1]) / total * 100.0
        system = (d[2] + (d[5] if len(d) > 5 else 0) + (d[6] if len(d) > 6 else 0)) / total * 100.0
        idle = d[3] / total * 100.0
        iowait = (d[4] if len(d) > 4 else 0) / total * 100.0
        busy = max(0.0, min(100.0, (total - d[3] - (d[4] if len(d) > 4 else 0)) / total * 100.0))
        return round(busy, 1), round(user, 1), round(system, 1), round(iowait, 1), round(idle, 1)

    overall = calc(t0['cpu'], t1['cpu'])
    usage, user_p, sys_p, io_p, idle_p = overall if overall else (None, None, None, None, None)

    core_keys = sorted(
        (k for k in t0.keys() if k != 'cpu' and k in t1),
        key=lambda k: int(k[3:])
    )
    truncated = len(core_keys) > MAX_CORES
    per_core = []
    for key in core_keys[:MAX_CORES]:
        res = calc(t0[key], t1[key])
        per_core.append(res[0] if res is not None else 0.0)
    return usage, user_p, sys_p, io_p, idle_p, per_core, truncated


def _read_diskstats():
    raw = _read_text(os.path.join(PROC_ROOT, 'diskstats'))
    if not raw:
        return None
    out = {}
    for line in raw.splitlines():
        parts = line.split()
        if len(parts) < 14:
            continue
        dev = parts[2]
        if not SMART_BLOCK_RE.match(dev):
            continue
        try:
            reads = int(parts[3])
            sectors_read = int(parts[5])
            ms_read = int(parts[6])
            writes = int(parts[7])
            sectors_written = int(parts[9])
            ms_write = int(parts[10])
            io_ms = int(parts[12])
            out[dev] = (reads, sectors_read, ms_read, writes, sectors_written, ms_write, io_ms)
        except ValueError:
            continue
    return out


def _read_net_dev():
    raw = _read_text(os.path.join(PROC_ROOT, 'net/dev'))
    if not raw:
        return None
    out = {}
    for line in raw.splitlines()[2:]:
        if ':' not in line:
            continue
        name, rest = line.split(':', 1)
        name = name.strip()
        parts = rest.split()
        if len(parts) < 16:
            continue
        try:
            out[name] = (
                int(parts[0]), int(parts[2]), int(parts[3]),
                int(parts[8]), int(parts[10]), int(parts[11])
            )
        except ValueError:
            continue
    return out


def _collect_processes_raw(run_ro, missing, section_name):
    try:
        code, out, err, _ = run_ro(
            ['ps', '-eo', 'pid=,ppid=,user:32=,stat=,pcpu=,pmem=,rss=,comm='],
            timeout=2.5,
            max_bytes=65536
        )
    except BudgetExceeded:
        missing.append({'section': section_name, 'item': 'ps', 'code': 'timeout', 'reason': '进程采集超出总时间预算'})
        return None
    if code != 0 or not out:
        missing.append({
            'section': section_name,
            'item': 'ps',
            'code': 'missing_tool' if code is None else 'error',
            'reason': '未找到 ps 命令或进程列表采集失败' if code is None else (err.strip()[:120] or 'ps 执行失败')
        })
        return None
    rows = []
    for line in out.splitlines():
        parts = line.strip().split(None, 7)
        if len(parts) < 8:
            continue
        pid = _to_int(parts[0])
        ppid = _to_int(parts[1])
        if pid is None or ppid is None:
            continue
        rss_kb = _to_int(parts[6])
        rows.append({
            'pid': pid,
            'ppid': ppid,
            'user': parts[2][:32],
            'state': parts[3][:8],
            'cpuPercent': _to_float(parts[4]),
            'memPercent': _to_float(parts[5]),
            'rssBytes': rss_kb * 1024 if rss_kb is not None else None,
            'comm': parts[7].strip()[:64]
        })
    return rows


def _collect_cpu(run_ro, remaining, stat_t0, stat_t1, proc_rows, top_n, missing):
    cpuinfo = _read_text(os.path.join(PROC_ROOT, 'cpuinfo')) or ''
    model_name = None
    phys_ids = set()
    core_pairs = set()
    logical = 0
    cur_phys = None
    cur_core = None
    for line in cpuinfo.splitlines():
        if ':' not in line:
            if cur_phys is not None and cur_core is not None:
                core_pairs.add((cur_phys, cur_core))
            cur_phys = None
            cur_core = None
            continue
        k, v = [p.strip() for p in line.split(':', 1)]
        if k == 'processor':
            logical += 1
        elif k == 'model name' and not model_name and v:
            model_name = v[:128]
        elif k == 'physical id':
            cur_phys = v
            phys_ids.add(v)
        elif k == 'core id':
            cur_core = v
    if cur_phys is not None and cur_core is not None:
        core_pairs.add((cur_phys, cur_core))
    logical_cores = logical if logical > 0 else os.cpu_count()
    physical_cores = len(core_pairs) if core_pairs else (len(phys_ids) if phys_ids else logical_cores)

    load1 = load5 = load15 = None
    load_raw = _read_text(os.path.join(PROC_ROOT, 'loadavg'))
    if load_raw:
        lp = load_raw.split()
        if len(lp) >= 3:
            load1, load5, load15 = _to_float(lp[0]), _to_float(lp[1]), _to_float(lp[2])
    elif hasattr(os, 'getloadavg'):
        try:
            l1, l5, l15 = os.getloadavg()
            load1, load5, load15 = round(l1, 2), round(l5, 2), round(l15, 2)
        except OSError:
            pass

    uptime_sec = None
    up_raw = _read_text(os.path.join(PROC_ROOT, 'uptime'))
    if up_raw:
        up_val = _to_float(up_raw.split()[0])
        if up_val is not None:
            uptime_sec = int(up_val)

    os_pretty = None
    os_rel = _read_text(os.path.join(ETC_ROOT, 'os-release'))
    if os_rel:
        for line in os_rel.splitlines():
            if line.startswith('PRETTY_NAME='):
                os_pretty = line.split('=', 1)[1].strip().strip('"').strip("'")[:128]
                break

    usage, user_p, sys_p, io_p, idle_p, per_core, per_core_trunc = _diff_cpu_sample(stat_t0, stat_t1)

    time_sync = {
        'synced': None,
        'source': None,
        'offsetMs': None,
        'serverTimeIso': datetime.datetime.now(datetime.timezone.utc).isoformat()
    }
    if remaining() >= 0.8:
        try:
            code, out, _, _ = run_ro(
                ['timedatectl', 'show', '--property=NTPSynchronized', '--property=NTP'],
                timeout=1.5,
                max_bytes=2048
            )
            if code == 0 and out:
                kv = dict(line.split('=', 1) for line in out.splitlines() if '=' in line)
                if 'NTPSynchronized' in kv:
                    time_sync['synced'] = kv['NTPSynchronized'].strip().lower() == 'yes'
                    time_sync['source'] = 'timedatectl'
            else:
                c2, out2, _, _ = run_ro(['chronyc', 'tracking'], timeout=1.5, max_bytes=2048)
                if c2 == 0 and out2:
                    time_sync['source'] = 'chronyc'
                    for line in out2.splitlines():
                        if line.startswith('Leap status'):
                            time_sync['synced'] = 'normal' in line.lower()
                        elif line.startswith('System time'):
                            m = re.search(r'([0-9.]+)\s+seconds\s+(fast|slow)', line)
                            if m:
                                ms = float(m.group(1)) * 1000.0
                                time_sync['offsetMs'] = round(ms if m.group(2) == 'fast' else -ms, 3)
                else:
                    time_sync['reason'] = '未检测到 timedatectl 或 chronyc'
                    missing.append({'section': 'cpu', 'item': 'timeSync', 'code': 'missing_tool', 'reason': '未检测到 timedatectl/chronyc，无法确认 NTP 同步状态'})
        except BudgetExceeded:
            time_sync['reason'] = '采集总时间预算不足，已跳过时间同步检查'
            missing.append({'section': 'cpu', 'item': 'timeSync', 'code': 'timeout', 'reason': '采集总时间预算不足，已跳过时间同步检查'})
    else:
        time_sync['reason'] = '采集总时间预算不足，已跳过时间同步检查'
        missing.append({'section': 'cpu', 'item': 'timeSync', 'code': 'timeout', 'reason': '采集总时间预算不足，已跳过时间同步检查'})

    top_cpu = sorted(
        proc_rows or [],
        key=lambda r: (r['cpuPercent'] if r['cpuPercent'] is not None else -1.0),
        reverse=True
    )[:min(top_n, 10)]

    return {
        'modelName': model_name,
        'physicalCores': physical_cores,
        'logicalCores': logical_cores,
        'arch': platform.machine() or None,
        'usagePercent': usage,
        'userPercent': user_p,
        'systemPercent': sys_p,
        'iowaitPercent': io_p,
        'idlePercent': idle_p,
        'perCorePercent': per_core,
        'perCoreTruncated': per_core_trunc,
        'load1': load1,
        'load5': load5,
        'load15': load15,
        'loadPerCpu': round(load1 / logical_cores, 3) if (load1 is not None and logical_cores) else None,
        'uptimeSeconds': uptime_sec,
        'osPrettyName': os_pretty,
        'kernelRelease': platform.release() or None,
        'hostname': socket.gethostname()[:128] if socket.gethostname() else None,
        'timeSync': time_sync,
        'topCpuProcesses': top_cpu
    }


def _detect_pci_gpu_vendors():
    pci_dir = os.path.join(SYS_ROOT, 'bus', 'pci', 'devices')
    has_nvidia = False
    has_amd = False
    try:
        entries = os.listdir(pci_dir)
    except OSError:
        return False, False
    for dev in entries[:512]:
        vendor = (_read_text(os.path.join(pci_dir, dev, 'vendor'), 32) or '').strip().lower()
        cls = (_read_text(os.path.join(pci_dir, dev, 'class'), 32) or '').strip().lower()
        # PCI display controller class 0x03xxxx
        if not cls.startswith('0x03'):
            continue
        if vendor == '0x10de':
            has_nvidia = True
        elif vendor == '0x1002':
            has_amd = True
    return has_nvidia, has_amd


def _collect_gpu(run_ro, remaining, missing):
    has_nvidia_pci, has_amd_pci = _detect_pci_gpu_vendors()
    if remaining() < 0.5:
        missing.append({'section': 'gpu', 'item': 'nvidia-smi', 'code': 'timeout', 'reason': '采集总时间预算不足，跳过 GPU 探测'})
        return {
            'status': 'error',
            'reason': '采集总时间预算不足，未能完成 GPU 探测',
            'driverVersion': None,
            'cudaVersion': None,
            'count': 0,
            'gpus': [],
            'processes': [],
            'suggestions': []
        }

    query_fields = (
        'index,uuid,name,driver_version,utilization.gpu,utilization.memory,'
        'memory.used,memory.total,temperature.gpu,power.draw,power.limit,'
        'fan.speed,pstate,ecc.mode.current,'
        'ecc.errors.corrected.volatile.total,ecc.errors.uncorrected.volatile.total,'
        'ecc.errors.corrected.aggregate.total,ecc.errors.uncorrected.aggregate.total'
    )
    try:
        code, out, err, _ = run_ro(
            ['nvidia-smi', f'--query-gpu={query_fields}', '--format=csv,noheader,nounits'],
            timeout=2.5,
            max_bytes=16384
        )
    except BudgetExceeded:
        missing.append({'section': 'gpu', 'item': 'nvidia-smi', 'code': 'timeout', 'reason': 'nvidia-smi 执行超时'})
        return {
            'status': 'error',
            'reason': 'nvidia-smi 执行超时，未能读取 GPU 状态',
            'driverVersion': None,
            'cudaVersion': None,
            'count': 0,
            'gpus': [],
            'processes': [],
            'suggestions': []
        }

    if code is None:
        if has_nvidia_pci:
            return {
                'status': 'driver_missing',
                'reason': '检测到 NVIDIA PCI 显卡硬件，但系统未安装 nvidia-smi 或未加载 NVIDIA 驱动',
                'driverVersion': None,
                'cudaVersion': None,
                'count': 0,
                'gpus': [],
                'processes': [],
                'suggestions': [
                    '核对内核模块与驱动包状态（如 lsmod | grep nvidia）',
                    '如需安装或修复 NVIDIA 驱动，请通过 Agent 发起受控审批变更或按主机发行版手册人工处理'
                ]
            }
        reason = '未检测到独立 NVIDIA GPU（检测到 AMD 显示设备，一期暂仅采集 NVIDIA 指标）' if has_amd_pci else '当前主机未检测到独立 NVIDIA GPU'
        return {
            'status': 'no_gpu',
            'reason': reason,
            'driverVersion': None,
            'cudaVersion': None,
            'count': 0,
            'gpus': [],
            'processes': [],
            'suggestions': []
        }

    combined_err = (err or out or '').strip()
    lower_err = combined_err.lower()
    if code != 0:
        if 'permission' in lower_err or 'insufficient permissions' in lower_err or 'access denied' in lower_err:
            return {
                'status': 'permission_denied',
                'reason': '当前 SSH 登录账号权限不足，无法访问 NVIDIA 驱动设备',
                'driverVersion': None,
                'cudaVersion': None,
                'count': 0,
                'gpus': [],
                'processes': [],
                'suggestions': ['确认登录账号已加入 video/render 等设备访问组或人工核对 /dev/nvidia* 权限']
            }
        if (
            'has failed because it couldn\'t communicate with the nvidia driver' in lower_err
            or 'driver/library version mismatch' in lower_err
            or 'no devices were found' in lower_err
        ):
            if has_nvidia_pci or 'mismatch' in lower_err or 'communicate with the nvidia driver' in lower_err:
                return {
                    'status': 'driver_missing',
                    'reason': 'NVIDIA 驱动未加载、版本不匹配或通信失败',
                    'driverVersion': None,
                    'cudaVersion': None,
                    'count': 0,
                    'gpus': [],
                    'processes': [],
                    'suggestions': [
                        '核对内核升级后 DKMS 驱动模块是否匹配，必要时按受控审批流程修复或重启后复验'
                    ]
                }
            return {
                'status': 'no_gpu',
                'reason': '未检测到可用 NVIDIA GPU 设备',
                'driverVersion': None,
                'cudaVersion': None,
                'count': 0,
                'gpus': [],
                'processes': [],
                'suggestions': []
            }
        missing.append({'section': 'gpu', 'item': 'nvidia-smi', 'code': 'error', 'reason': combined_err[:180] or 'nvidia-smi 返回非零退出码'})
        return {
            'status': 'error',
            'reason': combined_err[:180] or 'nvidia-smi 执行失败',
            'driverVersion': None,
            'cudaVersion': None,
            'count': 0,
            'gpus': [],
            'processes': [],
            'suggestions': []
        }

    gpus = []
    driver_version = None
    uuid_to_idx = {}
    for line in out.splitlines():
        if not line.strip() or len(gpus) >= MAX_GPUS:
            continue
        cols = [c.strip() for c in line.split(',')]
        if len(cols) < 12:
            continue
        idx = _to_int(cols[0])
        if idx is None:
            idx = len(gpus)
        uuid = cols[1][:64] if cols[1] else None
        if uuid:
            uuid_to_idx[uuid] = idx
        if not driver_version and len(cols) > 3 and cols[3]:
            driver_version = cols[3][:32]
        mem_used = _to_float(cols[6])
        mem_total = _to_float(cols[7])
        mem_pct = round(mem_used / mem_total * 100.0, 1) if (mem_used is not None and mem_total and mem_total > 0) else None
        temp_c = _to_float(cols[8])
        vol_unc = _to_int(cols[15]) if len(cols) > 15 else None
        agg_unc = _to_int(cols[17]) if len(cols) > 17 else None
        alerts = []
        if temp_c is not None and temp_c >= 85:
            alerts.append(f'温度偏高（{temp_c:.0f}℃）')
        if vol_unc and vol_unc > 0:
            alerts.append(f'易失不可纠 ECC 错误 {vol_unc}')
        if agg_unc and agg_unc > 0:
            alerts.append(f'累计不可纠 ECC 错误 {agg_unc}')
        gpus.append({
            'index': idx,
            'uuid': uuid,
            'name': (cols[2] or 'NVIDIA GPU')[:96],
            'utilizationGpuPercent': _to_float(cols[4]),
            'utilizationMemoryPercent': _to_float(cols[5]),
            'memoryUsedMiB': mem_used,
            'memoryTotalMiB': mem_total,
            'memoryUsedPercent': mem_pct,
            'temperatureC': temp_c,
            'powerDrawW': _to_float(cols[9]),
            'powerLimitW': _to_float(cols[10]),
            'fanSpeedPercent': _to_float(cols[11]),
            'pstate': cols[12][:16] if len(cols) > 12 and cols[12] and cols[12].upper() != 'N/A' else None,
            'eccMode': cols[13][:16] if len(cols) > 13 and cols[13] and cols[13].upper() not in ('N/A', '[N/A]') else None,
            'eccErrors': {
                'volatileCorrected': _to_int(cols[14]) if len(cols) > 14 else None,
                'volatileUncorrected': vol_unc,
                'aggregateCorrected': _to_int(cols[16]) if len(cols) > 16 else None,
                'aggregateUncorrected': agg_unc
            },
            'healthAlerts': alerts
        })

    if not gpus:
        return {
            'status': 'no_gpu',
            'reason': 'nvidia-smi 未返回可用 GPU 设备',
            'driverVersion': driver_version,
            'cudaVersion': None,
            'count': 0,
            'gpus': [],
            'processes': [],
            'suggestions': []
        }

    cuda_version = None
    if remaining() >= 0.8:
        try:
            c_hdr, out_hdr, _, _ = run_ro(['nvidia-smi'], timeout=1.5, max_bytes=4096)
            if c_hdr == 0 and out_hdr:
                m = re.search(r'CUDA Version:\s*([0-9.]+)', out_hdr)
                if m:
                    cuda_version = m.group(1)
        except BudgetExceeded:
            pass

    processes = []
    if remaining() >= 0.8:
        try:
            c_proc, out_proc, _, _ = run_ro(
                ['nvidia-smi', '--query-compute-apps=gpu_uuid,pid,process_name,used_gpu_memory', '--format=csv,noheader,nounits'],
                timeout=1.5,
                max_bytes=8192
            )
            if c_proc == 0 and out_proc:
                for line in out_proc.splitlines():
                    if not line.strip() or len(processes) >= MAX_GPU_PROCS:
                        continue
                    cols = [c.strip() for c in line.split(',')]
                    if len(cols) < 4:
                        continue
                    pid = _to_int(cols[1])
                    if pid is None:
                        continue
                    proc_base = os.path.basename(cols[2])[:64] if cols[2] else 'unknown'
                    processes.append({
                        'gpuIndex': uuid_to_idx.get(cols[0]),
                        'pid': pid,
                        'processName': proc_base,
                        'usedMemoryMiB': _to_float(cols[3])
                    })
        except BudgetExceeded:
            missing.append({'section': 'gpu', 'item': 'gpuProcesses', 'code': 'timeout', 'reason': '总时间预算不足，已跳过 GPU 进程采集'})

    return {
        'status': 'available',
        'reason': f'检测到 {len(gpus)} 张 NVIDIA GPU',
        'driverVersion': driver_version,
        'cudaVersion': cuda_version,
        'count': len(gpus),
        'gpus': gpus,
        'processes': processes,
        'suggestions': []
    }


def _collect_memory(run_ro, remaining, missing):
    meminfo = _read_text(os.path.join(PROC_ROOT, 'meminfo'))
    if not meminfo:
        missing.append({'section': 'memory', 'item': 'meminfo', 'code': 'error', 'reason': '无法读取 /proc/meminfo'})
        return None
    kv = {}
    for line in meminfo.splitlines():
        if ':' not in line:
            continue
        k, v = line.split(':', 1)
        parts = v.strip().split()
        if parts and parts[0].isdigit():
            val = int(parts[0])
            if len(parts) > 1 and parts[1].lower() == 'kb':
                val *= 1024
            kv[k.strip()] = val

    total = kv.get('MemTotal')
    free = kv.get('MemFree')
    available = kv.get('MemAvailable')
    buffers = kv.get('Buffers')
    cached = kv.get('Cached')
    reclaimable = kv.get('SReclaimable', 0)
    if total is not None:
        if available is not None:
            used = max(0, total - available)
        elif free is not None:
            used = max(0, total - free - (buffers or 0) - (cached or 0) - reclaimable)
        else:
            used = None
    else:
        used = None

    swap_total = kv.get('SwapTotal')
    swap_free = kv.get('SwapFree')
    swap_used = max(0, swap_total - swap_free) if (swap_total is not None and swap_free is not None) else None

    oom_kills = None
    vmstat = _read_text(os.path.join(PROC_ROOT, 'vmstat'))
    if vmstat:
        for line in vmstat.splitlines():
            if line.startswith('oom_kill '):
                oom_kills = _to_int(line.split()[1])
                break

    recent_oom = []
    oom_reason = None
    if remaining() >= 1.0:
        try:
            code, out, err, _ = run_ro(
                ['journalctl', '-k', '-n', '200', '--no-pager', '-o', 'short-iso'],
                timeout=1.5,
                max_bytes=32768
            )
            if code != 0 or not out:
                code, out, err, _ = run_ro(['dmesg', '-T'], timeout=1.5, max_bytes=32768)
            if code == 0 and out is not None:
                for line in out.splitlines():
                    low = line.lower()
                    if 'out of memory' in low or 'killed process' in low or 'oom-killer' in low:
                        recent_oom.append(line.strip()[:220])
                recent_oom = recent_oom[-MAX_OOM_EVENTS:]
            else:
                low_err = (err or '').lower()
                if 'operation not permitted' in low_err or 'permission denied' in low_err or 'no journal files' in low_err:
                    oom_reason = '当前账号无权读取内核 OOM 日志（dmesg_restrict 或非 systemd-journal 组）'
                    missing.append({'section': 'memory', 'item': 'oomLog', 'code': 'permission_denied', 'reason': oom_reason})
                else:
                    oom_reason = '无法读取内核 OOM 日志（缺少 journalctl/dmesg 或受限）'
                    missing.append({'section': 'memory', 'item': 'oomLog', 'code': 'missing_tool', 'reason': oom_reason})
        except BudgetExceeded:
            oom_reason = '采集总时间预算不足，已跳过内核 OOM 日志检查'
            missing.append({'section': 'memory', 'item': 'oomLog', 'code': 'timeout', 'reason': oom_reason})
    else:
        oom_reason = '采集总时间预算不足，已跳过内核 OOM 日志检查'
        missing.append({'section': 'memory', 'item': 'oomLog', 'code': 'timeout', 'reason': oom_reason})

    return {
        'totalBytes': total,
        'usedBytes': used,
        'availableBytes': available,
        'freeBytes': free,
        'cachedBytes': cached,
        'buffersBytes': buffers,
        'usedPercent': round(used / total * 100.0, 1) if (used is not None and total and total > 0) else None,
        'swapTotalBytes': swap_total,
        'swapUsedBytes': swap_used,
        'swapFreeBytes': swap_free,
        'swapUsedPercent': round(swap_used / swap_total * 100.0, 1) if (swap_used is not None and swap_total and swap_total > 0) else None,
        'oomKillCount': oom_kills,
        'recentOomEvents': recent_oom,
        **({'oomLogUnavailableReason': oom_reason} if oom_reason else {})
    }


def _collect_disk(run_ro, remaining, disk_t0, disk_t1, elapsed_sec, missing):
    mounts_raw = _read_text(os.path.join(PROC_ROOT, 'mounts'))
    mounts = []
    seen_points = set()
    if mounts_raw and STATVFS is not None:
        for line in mounts_raw.splitlines():
            if len(mounts) >= MAX_MOUNTS:
                break
            parts = line.split()
            if len(parts) < 4:
                continue
            dev, raw_mp, fs_type, opts = parts[0], parts[1], parts[2], parts[3]
            if _excluded_fs(fs_type):
                continue
            mp = _decode_mount_path(raw_mp)
            if mp in seen_points:
                continue
            seen_points.add(mp)
            opt_set = set(opts.split(','))
            mount_state = 'ro' if 'ro' in opt_set else ('rw' if 'rw' in opt_set else 'unknown')
            try:
                st = STATVFS(mp)
                total = st.f_blocks * st.f_frsize
                avail = st.f_bavail * st.f_frsize
                free = st.f_bfree * st.f_frsize
                used = max(0, total - free)
                used_pct = round(used / total * 100.0, 1) if total > 0 else None
                in_total = st.f_files if st.f_files > 0 else None
                in_used = max(0, st.f_files - st.f_ffree) if in_total else None
                in_pct = round(in_used / in_total * 100.0, 1) if (in_used is not None and in_total) else None
                mounts.append({
                    'device': dev[:96],
                    'mountPoint': mp[:160],
                    'fsType': fs_type[:32],
                    'totalBytes': total,
                    'usedBytes': used,
                    'availableBytes': avail,
                    'usedPercent': used_pct,
                    'inodeTotal': in_total,
                    'inodeUsed': in_used,
                    'inodeUsedPercent': in_pct,
                    'mountState': mount_state
                })
            except OSError:
                continue
    elif not mounts_raw:
        missing.append({'section': 'disk', 'item': 'mounts', 'code': 'error', 'reason': '无法读取 /proc/mounts'})

    io_list = []
    total_read_bps = None
    total_write_bps = None
    if disk_t0 and disk_t1 and elapsed_sec > 0:
        r_sum = 0.0
        w_sum = 0.0
        for dev in sorted(disk_t0.keys()):
            if dev not in disk_t1 or len(io_list) >= MAX_DISK_IO:
                continue
            a, b = disk_t0[dev], disk_t1[dev]
            d_reads = max(0, b[0] - a[0])
            d_rsec = max(0, b[1] - a[1])
            d_rms = max(0, b[2] - a[2])
            d_writes = max(0, b[3] - a[3])
            d_wsec = max(0, b[4] - a[4])
            d_wms = max(0, b[5] - a[5])
            d_ioms = max(0, b[6] - a[6])
            rbps = round(d_rsec * 512.0 / elapsed_sec, 1)
            wbps = round(d_wsec * 512.0 / elapsed_sec, 1)
            d_ops = d_reads + d_writes
            await_ms = round((d_rms + d_wms) / d_ops, 2) if d_ops > 0 else 0.0
            util = round(min(100.0, (d_ioms / (elapsed_sec * 1000.0)) * 100.0), 1)
            r_sum += rbps
            w_sum += wbps
            io_list.append({
                'device': dev,
                'readBytesPerSec': rbps,
                'writeBytesPerSec': wbps,
                'readIops': round(d_reads / elapsed_sec, 1),
                'writeIops': round(d_writes / elapsed_sec, 1),
                'avgAwaitMs': await_ms,
                'utilPercent': util
            })
        if io_list:
            total_read_bps = round(r_sum, 1)
            total_write_bps = round(w_sum, 1)

    # RAID (/proc/mdstat)
    raid_arrays = []
    mdstat = _read_text(os.path.join(PROC_ROOT, 'mdstat'))
    raid_available = False
    raid_summary = None
    if mdstat:
        lines = mdstat.splitlines()
        for idx, line in enumerate(lines):
            m = re.match(r'^(md\d+)\s*:\s*(\S+)\s+(\S+)', line.strip())
            if m:
                raid_available = True
                next_line = lines[idx + 1] if idx + 1 < len(lines) else ''
                degraded = ('_' in next_line and '[' in next_line) or ('degraded' in line.lower())
                raid_arrays.append({
                    'name': m.group(1),
                    'level': m.group(3),
                    'state': 'degraded' if degraded else m.group(2),
                    'degraded': degraded
                })
        raid_summary = f'检测到 {len(raid_arrays)} 个软 RAID 阵列' if raid_arrays else '未配置 Linux 软 RAID'

    # SMART (physical block whitelist, max 8)
    smart_devices = []
    smart_available = False
    smart_reason = None
    smart_truncated = False
    block_dir = os.path.join(SYS_ROOT, 'block')
    phys_blocks = []
    try:
        all_blocks = sorted(b for b in os.listdir(block_dir) if SMART_BLOCK_RE.match(b))
        if len(all_blocks) > MAX_SMART_DISKS:
            smart_truncated = True
        phys_blocks = all_blocks[:MAX_SMART_DISKS]
    except OSError:
        phys_blocks = []

    if phys_blocks:
        if remaining() < 1.2:
            smart_reason = '采集总时间预算不足，已跳过 SMART 检查'
            missing.append({'section': 'disk', 'item': 'smart', 'code': 'timeout', 'reason': smart_reason})
        else:
            for dev in phys_blocks:
                if remaining() < 0.9:
                    smart_truncated = True
                    missing.append({'section': 'disk', 'item': 'smart', 'code': 'timeout', 'reason': '总时间预算不足，已跳过剩余磁盘 SMART 检查'})
                    break
                try:
                    c_sm, out_sm, err_sm, _ = run_ro(
                        ['smartctl', '-H', '-A', f'/dev/{dev}'],
                        timeout=1.5,
                        max_bytes=8192
                    )
                except BudgetExceeded:
                    smart_reason = 'smartctl 执行超时，已跳过剩余磁盘'
                    missing.append({'section': 'disk', 'item': 'smart', 'code': 'timeout', 'reason': smart_reason})
                    break
                if c_sm is None:
                    smart_reason = '未安装 smartctl（smartmontools），跳过 SMART 检查'
                    missing.append({'section': 'disk', 'item': 'smart', 'code': 'missing_tool', 'reason': smart_reason})
                    break
                combined = (out_sm or '') + '\n' + (err_sm or '')
                low = combined.lower()
                if 'permission denied' in low or 'operation not permitted' in low or 'open device' in low and 'failed' in low:
                    smart_reason = '当前账号无权读取块设备 SMART 信息（通常需要 root 权限，严禁自动提权）'
                    missing.append({'section': 'disk', 'item': 'smart', 'code': 'permission_denied', 'reason': smart_reason})
                    break
                smart_available = True
                health = 'UNKNOWN'
                if 'passed' in low or 'overall-health self-assessment test result: passed' in low or 'smart overall-health' in low and 'ok' in low:
                    health = 'PASSED'
                elif 'failed' in low:
                    health = 'FAILED'
                temp_c = None
                m_temp = re.search(r'(?:Temperature_Celsius|Temperature:)\s+.*?(\d{1,3})\s*(?:Celsius|C|\(|$)', combined, re.I)
                if m_temp:
                    temp_c = _to_int(m_temp.group(1))
                wear = None
                m_wear = re.search(r'Percentage Used:\s*(\d{1,3})%', combined, re.I)
                if m_wear:
                    wear = _to_int(m_wear.group(1))
                smart_devices.append({
                    'device': f'/dev/{dev}',
                    'model': None,
                    'health': health,
                    'tempC': temp_c,
                    'wearPercent': wear
                })
    else:
        smart_reason = '未检测到白名单物理块设备'

    # LVM (vgs)
    lvm_vgs = []
    lvm_available = False
    lvm_reason = None
    if remaining() >= 0.9:
        try:
            c_vg, out_vg, err_vg, _ = run_ro(
                ['vgs', '--noheadings', '--units', 'b', '--nosuffix', '--separator', '|', '-o', 'vg_name,vg_size,vg_free,pv_count,lv_count'],
                timeout=1.5,
                max_bytes=4096
            )
            if c_vg is None:
                lvm_reason = '未安装 lvm2（vgs），跳过 LVM 摘要'
            elif c_vg != 0:
                low = (err_vg or '').lower()
                if 'permission' in low or 'root' in low or 'operation not permitted' in low:
                    lvm_reason = '当前账号无权查询 LVM 卷组（严禁自动提权）'
                    missing.append({'section': 'disk', 'item': 'lvm', 'code': 'permission_denied', 'reason': lvm_reason})
                else:
                    lvm_reason = '未检测到 LVM 卷组或查询失败'
            else:
                lvm_available = True
                for line in out_vg.splitlines():
                    cols = [c.strip() for c in line.strip().split('|')]
                    if len(cols) >= 5 and cols[0]:
                        lvm_vgs.append({
                            'name': cols[0][:64],
                            'sizeBytes': _to_int(cols[1]),
                            'freeBytes': _to_int(cols[2]),
                            'pvCount': _to_int(cols[3]),
                            'lvCount': _to_int(cols[4])
                        })
        except BudgetExceeded:
            lvm_reason = '采集总时间预算不足，已跳过 LVM 检查'
            missing.append({'section': 'disk', 'item': 'lvm', 'code': 'timeout', 'reason': lvm_reason})
    else:
        lvm_reason = '采集总时间预算不足，已跳过 LVM 检查'
        missing.append({'section': 'disk', 'item': 'lvm', 'code': 'timeout', 'reason': lvm_reason})

    max_used = None
    max_used_mount = None
    max_inode = None
    max_inode_mount = None
    for m in mounts:
        if m['usedPercent'] is not None and (max_used is None or m['usedPercent'] > max_used):
            max_used = m['usedPercent']
            max_used_mount = m['mountPoint']
        if m['inodeUsedPercent'] is not None and (max_inode is None or m['inodeUsedPercent'] > max_inode):
            max_inode = m['inodeUsedPercent']
            max_inode_mount = m['mountPoint']

    if not mounts and not io_list:
        return None

    return {
        'mounts': mounts,
        'maxUsedPercent': max_used,
        'maxUsedMount': max_used_mount,
        'maxInodeUsedPercent': max_inode,
        'maxInodeMount': max_inode_mount,
        'io': io_list,
        'totalReadBytesPerSec': total_read_bps,
        'totalWriteBytesPerSec': total_write_bps,
        'storageHealth': {
            'smart': {
                'available': smart_available,
                **({'reason': smart_reason} if smart_reason else {}),
                **({'truncated': True} if smart_truncated else {}),
                'devices': smart_devices
            },
            'raid': {
                'available': raid_available,
                **({'summary': raid_summary} if raid_summary else {}),
                'arrays': raid_arrays
            },
            'lvm': {
                'available': lvm_available,
                **({'reason': lvm_reason} if lvm_reason else {}),
                'vgs': lvm_vgs
            }
        }
    }


def _collect_network(run_ro, remaining, net_t0, net_t1, elapsed_sec, missing):
    ipv4_map = {}
    if remaining() >= 0.7:
        try:
            c_ip, out_ip, _, _ = run_ro(['ip', '-4', '-o', 'addr', 'show'], timeout=1.5, max_bytes=8192)
            if c_ip == 0 and out_ip:
                for line in out_ip.splitlines():
                    m = re.match(r'^\d+:\s+([^\s:@]+)[^\s]*\s+inet\s+([0-9.]+)/', line.strip())
                    if m:
                        ipv4_map.setdefault(m.group(1), []).append(m.group(2))
        except BudgetExceeded:
            pass

    interfaces = []
    total_rx = 0.0
    total_tx = 0.0
    has_rate = False
    if net_t1:
        for name in sorted(net_t1.keys())[:MAX_NICS]:
            cur = net_t1[name]
            prev = net_t0.get(name) if net_t0 else None
            rx_bps = tx_bps = None
            if prev and elapsed_sec > 0:
                rx_bps = round(max(0, cur[0] - prev[0]) / elapsed_sec, 1)
                tx_bps = round(max(0, cur[3] - prev[3]) / elapsed_sec, 1)
                if name != 'lo':
                    total_rx += rx_bps
                    total_tx += tx_bps
                    has_rate = True
            oper = (_read_text(os.path.join(SYS_ROOT, 'class', 'net', name, 'operstate'), 32) or '').strip().lower()
            oper_state = 'up' if oper == 'up' else ('down' if oper == 'down' else 'unknown')
            speed_raw = _to_int(_read_text(os.path.join(SYS_ROOT, 'class', 'net', name, 'speed'), 32))
            speed_mbps = speed_raw if (speed_raw is not None and speed_raw > 0) else None
            interfaces.append({
                'name': name[:32],
                'operState': oper_state,
                'speedMbps': speed_mbps,
                'ipv4': ipv4_map.get(name, [])[:4],
                'rxBytesPerSec': rx_bps,
                'txBytesPerSec': tx_bps,
                'rxTotalBytes': cur[0],
                'txTotalBytes': cur[3],
                'rxErrors': cur[1],
                'txErrors': cur[4],
                'rxDropped': cur[2],
                'txDropped': cur[5]
            })
    else:
        missing.append({'section': 'network', 'item': 'interfaces', 'code': 'error', 'reason': '无法读取 /proc/net/dev'})

    connections = {
        'established': None, 'timeWait': None, 'closeWait': None,
        'listen': None, 'synRecv': None, 'total': None
    }
    listeners = []
    listeners_truncated = False
    if remaining() >= 1.0:
        try:
            c_ss, out_ss, _, _ = run_ro(['ss', '-s'], timeout=1.5, max_bytes=4096)
            if c_ss == 0 and out_ss:
                m_tot = re.search(r'TCP:\s*(\d+)\s*\(estab\s+(\d+),\s*closed\s+\d+,\s*orphaned\s+\d+,\s*timewait\s+(\d+)\)', out_ss)
                if m_tot:
                    connections['total'] = int(m_tot.group(1))
                    connections['established'] = int(m_tot.group(2))
                    connections['timeWait'] = int(m_tot.group(3))
            c_ln, out_ln, _, _ = run_ro(['ss', '-H', '-lntup'], timeout=1.5, max_bytes=32768)
            if c_ln != 0:
                c_ln, out_ln, _, _ = run_ro(['ss', '-H', '-lntu'], timeout=1.5, max_bytes=32768)
            if c_ln == 0 and out_ln:
                lines = [ln for ln in out_ln.splitlines() if ln.strip()]
                connections['listen'] = len(lines)
                if len(lines) > MAX_LISTENERS:
                    listeners_truncated = True
                for ln in lines[:MAX_LISTENERS]:
                    parts = ln.split()
                    if len(parts) < 5:
                        continue
                    proto = parts[0][:8]
                    local = parts[4]
                    if ':' not in local:
                        continue
                    addr, port_s = local.rsplit(':', 1)
                    port = _to_int(port_s)
                    if port is None:
                        continue
                    proc_match = re.search(r'"([^"]{1,64})"', ln)
                    listeners.append({
                        'proto': proto,
                        'bindAddress': addr.strip('[]')[:64],
                        'port': port,
                        'processName': proc_match.group(1) if proc_match else None
                    })
            elif c_ln is None:
                missing.append({'section': 'network', 'item': 'ss', 'code': 'missing_tool', 'reason': '未安装 ss（iproute2），跳过连接数与监听端口统计'})
        except BudgetExceeded:
            missing.append({'section': 'network', 'item': 'ss', 'code': 'timeout', 'reason': '采集总时间预算不足，跳过监听端口统计'})

    tcp_stats = {'retransSegs': None, 'inErrs': None, 'outRsts': None, 'retransRatePercent': None}
    snmp = _read_text(os.path.join(PROC_ROOT, 'net/snmp'))
    if snmp:
        lines = snmp.splitlines()
        for i in range(len(lines) - 1):
            if lines[i].startswith('Tcp:') and lines[i + 1].startswith('Tcp:'):
                keys = lines[i].split()[1:]
                vals = lines[i + 1].split()[1:]
                kv = {k: _to_int(v) for k, v in zip(keys, vals)}
                out_segs = kv.get('OutSegs')
                retrans = kv.get('RetransSegs')
                tcp_stats['retransSegs'] = retrans
                tcp_stats['inErrs'] = kv.get('InErrs')
                tcp_stats['outRsts'] = kv.get('OutRsts')
                if retrans is not None and out_segs and out_segs > 0:
                    tcp_stats['retransRatePercent'] = round(retrans / out_segs * 100.0, 3)
                break

    # Zero public internet DNS probe: only /etc/resolv.conf + local hostname/localhost resolution
    resolv = _read_text(os.path.join(ETC_ROOT, 'resolv.conf')) or ''
    nameservers = []
    for line in resolv.splitlines():
        s = line.strip()
        if s.startswith('nameserver'):
            parts = s.split()
            if len(parts) >= 2:
                nameservers.append(parts[1][:64])
    nameservers = nameservers[:8]
    dns_start = time.monotonic()
    localhost_ok = None
    hostname_ok = None
    dns_timed_out = False
    dns_skipped = False
    if remaining() < 0.35:
        dns_skipped = True
        missing.append({'section': 'network', 'item': 'dns', 'code': 'timeout', 'reason': '采集总时间预算不足，跳过本机 DNS 解析检查'})
    else:
        res_state = {'localhost': None, 'hostname': None}

        def _resolve_local():
            try:
                socket.getaddrinfo('localhost', None)
                res_state['localhost'] = True
            except OSError:
                res_state['localhost'] = False
            try:
                hn = socket.gethostname()
                if hn:
                    socket.getaddrinfo(hn, None)
                    res_state['hostname'] = True
            except OSError:
                res_state['hostname'] = False

        t_dns = threading.Thread(target=_resolve_local, daemon=True)
        t_dns.start()
        t_dns.join(timeout=min(1.0, max(0.2, remaining())))
        if t_dns.is_alive():
            dns_timed_out = True
            localhost_ok = False
            hostname_ok = False
            missing.append({'section': 'network', 'item': 'dns', 'code': 'timeout', 'reason': '本机解析超时（≤1s）'})
        else:
            localhost_ok = res_state['localhost']
            hostname_ok = res_state['hostname']

    dns_ms = round((time.monotonic() - dns_start) * 1000.0, 1)
    if dns_skipped:
        dns_ok = None
        dns_note = '采集总时间预算不足，跳过本机 DNS 解析检查'
    elif dns_timed_out:
        dns_ok = False
        dns_note = '本机解析超时（≤1s）（零公网外联本地检查）'
    else:
        dns_ok = bool(nameservers) and (localhost_ok is True)
        dns_note = '零公网外联：仅核对 /etc/resolv.conf 解析器配置与本机 hostname/localhost 本地解析'
        if not nameservers:
            dns_note = '/etc/resolv.conf 未配置 nameserver（零公网外联本地检查）'

    return {
        'interfaces': interfaces,
        'totalRxBytesPerSec': round(total_rx, 1) if has_rate else None,
        'totalTxBytesPerSec': round(total_tx, 1) if has_rate else None,
        'connections': connections,
        'listeners': listeners,
        'listenersTruncated': listeners_truncated,
        'tcpStats': tcp_stats,
        'dns': {
            'ok': dns_ok,
            'resolverCount': len(nameservers),
            'nameservers': nameservers,
            'hostnameResolved': hostname_ok,
            'localhostResolved': localhost_ok,
            'latencyMs': dns_ms,
            'note': dns_note
        }
    }


def _collect_process(run_ro, remaining, proc_rows, top_n, missing):
    running = sleeping = 0
    zombies = []
    if proc_rows is not None:
        for row in proc_rows:
            st = row['state']
            if st.startswith('R'):
                running += 1
            elif st.startswith('Z'):
                if len(zombies) < MAX_ZOMBIES:
                    zombies.append({
                        'pid': row['pid'],
                        'ppid': row['ppid'],
                        'user': row['user'],
                        'comm': row['comm']
                    })
            elif st.startswith(('S', 'D', 'I')):
                sleeping += 1
        zombie_count = sum(1 for r in proc_rows if r['state'].startswith('Z'))
        top_cpu = sorted(proc_rows, key=lambda r: (r['cpuPercent'] if r['cpuPercent'] is not None else -1.0), reverse=True)[:top_n]
        top_mem = sorted(proc_rows, key=lambda r: (r['rssBytes'] if r['rssBytes'] is not None else -1), reverse=True)[:top_n]
        total_procs = len(proc_rows)
    else:
        zombie_count = 0
        top_cpu = []
        top_mem = []
        total_procs = None

    # 线程数优先直读 /proc/loadavg 第 4 段（running/total 中的 total），失败再回退 ps -eL 与 /proc/*/status
    thread_count = None
    load_raw = _read_text(os.path.join(PROC_ROOT, 'loadavg'))
    if load_raw:
        lp = load_raw.split()
        if len(lp) >= 4 and '/' in lp[3]:
            total_s = lp[3].split('/', 1)[1]
            if total_s.isdigit():
                thread_count = int(total_s)
    if thread_count is None and remaining() >= 0.7:
        try:
            c_th, out_th, _, _ = run_ro(['ps', '-eL', '--no-headers', '-o', 'lwp='], timeout=1.5, max_bytes=65536)
            if c_th == 0 and out_th:
                thread_count = sum(1 for ln in out_th.splitlines() if ln.strip())
        except BudgetExceeded:
            missing.append({'section': 'process', 'item': 'threadCount', 'code': 'timeout', 'reason': '总时间预算不足，跳过线程数统计'})
    if thread_count is None:
        try:
            cnt = 0
            found_any = False
            for entry in os.listdir(PROC_ROOT):
                if not entry.isdigit():
                    continue
                st_txt = _read_text(os.path.join(PROC_ROOT, entry, 'status'), 2048)
                if not st_txt:
                    continue
                m = re.search(r'^Threads:\s*(\d+)', st_txt, re.M)
                if m:
                    cnt += int(m.group(1))
                    found_any = True
            if found_any:
                thread_count = cnt
        except OSError:
            pass

    fd_alloc = fd_max = fd_pct = None
    fnr = _read_text(os.path.join(PROC_ROOT, 'sys/fs/file-nr'))
    if fnr:
        fp = fnr.split()
        if len(fp) >= 3:
            fd_alloc = _to_int(fp[0])
            fd_max = _to_int(fp[2])
    if fd_max is None:
        fmax = _read_text(os.path.join(PROC_ROOT, 'sys/fs/file-max'))
        if fmax:
            fd_max = _to_int(fmax.strip())
    if fd_alloc is not None and fd_max and fd_max > 0:
        fd_pct = round(fd_alloc / fd_max * 100.0, 2)

    failed_units = {'available': False, 'count': 0, 'units': []}
    if remaining() >= 0.8:
        try:
            c_sys, out_sys, err_sys, _ = run_ro(
                ['systemctl', '--failed', '--no-pager', '--plain', '--no-legend'],
                timeout=1.5,
                max_bytes=16384
            )
            if c_sys == 0:
                failed_units['available'] = True
                lines = [ln for ln in out_sys.splitlines() if ln.strip()]
                failed_units['count'] = len(lines)
                for ln in lines[:MAX_FAILED_UNITS]:
                    parts = ln.split(None, 4)
                    if len(parts) >= 4:
                        failed_units['units'].append({
                            'unit': parts[0][:96],
                            'loadState': parts[1][:24],
                            'activeState': parts[2][:24],
                            'subState': parts[3][:24],
                            'description': (parts[4] if len(parts) > 4 else '')[:180]
                        })
            elif c_sys is None:
                failed_units['reason'] = '未检测到 systemctl（非 systemd 主机或容器环境）'
            else:
                failed_units['reason'] = (err_sys.strip()[:140] or 'systemctl 未运行（可能为容器环境）')
        except BudgetExceeded:
            failed_units['reason'] = '采集总时间预算不足，跳过失败 systemd 单元检查'
            missing.append({'section': 'process', 'item': 'failedUnits', 'code': 'timeout', 'reason': failed_units['reason']})
    else:
        failed_units['reason'] = '采集总时间预算不足，跳过失败 systemd 单元检查'
        missing.append({'section': 'process', 'item': 'failedUnits', 'code': 'timeout', 'reason': failed_units['reason']})

    if total_procs is None and fd_alloc is None and not failed_units['available']:
        return None

    return {
        'totalProcesses': total_procs,
        'runningProcesses': running if total_procs is not None else None,
        'sleepingProcesses': sleeping if total_procs is not None else None,
        'threadCount': thread_count,
        'zombieCount': zombie_count,
        'zombies': zombies,
        'topCpu': top_cpu,
        'topMemory': top_mem,
        'fd': {
            'allocated': fd_alloc,
            'max': fd_max,
            'usedPercent': fd_pct
        },
        'failedUnits': failed_units
    }


def _trim_payload(payload):
    def size_of(obj):
        return len(json.dumps(obj, ensure_ascii=False, separators=(',', ':')).encode('utf-8'))

    if size_of(payload) <= MAX_STDOUT_BYTES:
        return payload

    payload['truncated'] = True
    net = payload.get('network')
    if isinstance(net, dict) and isinstance(net.get('listeners'), list) and len(net['listeners']) > 15:
        net['listeners'] = net['listeners'][:15]
        net['listenersTruncated'] = True
    cpu = payload.get('cpu')
    if isinstance(cpu, dict) and isinstance(cpu.get('perCorePercent'), list) and len(cpu['perCorePercent']) > 32:
        cpu['perCorePercent'] = cpu['perCorePercent'][:32]
        cpu['perCoreTruncated'] = True
    if size_of(payload) <= MAX_STDOUT_BYTES:
        return payload

    for sec_key, field, cap in (
        ('disk', 'mounts', 12),
        ('network', 'interfaces', 12),
        ('process', 'topCpu', 8),
        ('process', 'topMemory', 8),
        ('memory', 'recentOomEvents', 5),
    ):
        sec = payload.get(sec_key)
        if isinstance(sec, dict) and isinstance(sec.get(field), list) and len(sec[field]) > cap:
            sec[field] = sec[field][:cap]
    return payload


def run_probe(req):
    if not isinstance(req, dict):
        raise ValueError('invalid request')
    raw_sections = req.get('sections')
    if raw_sections is None:
        sections = list(VALID_SECTIONS)
    else:
        if not isinstance(raw_sections, list) or not raw_sections or len(raw_sections) > len(VALID_SECTIONS):
            raise ValueError('invalid sections')
        sections = []
        for s in raw_sections:
            if s not in VALID_SECTIONS or s in sections:
                raise ValueError('invalid section')
            sections.append(s)
    top_n = req.get('topN', 10)
    if not isinstance(top_n, int) or isinstance(top_n, bool) or top_n < 1 or top_n > 20:
        raise ValueError('invalid topN')

    deadline = time.monotonic() + TOTAL_BUDGET_SEC
    remaining, run_ro = _make_runner(deadline)
    missing = []

    need_delta = any(s in sections for s in ('cpu', 'disk', 'network'))
    t0_ts = time.monotonic()
    stat_t0 = _read_proc_stat() if 'cpu' in sections else None
    disk_t0 = _read_diskstats() if 'disk' in sections else None
    net_t0 = _read_net_dev() if 'network' in sections else None

    proc_rows = None
    if 'cpu' in sections or 'process' in sections:
        proc_rows = _collect_processes_raw(run_ro, missing, 'process' if 'process' in sections else 'cpu')

    gpu_data = _collect_gpu(run_ro, remaining, missing) if 'gpu' in sections else None
    mem_data = _collect_memory(run_ro, remaining, missing) if 'memory' in sections else None

    if need_delta:
        elapsed_so_far = time.monotonic() - t0_ts
        wait_needed = SAMPLE_WINDOW_SEC - elapsed_so_far
        if wait_needed > 0 and remaining() > wait_needed + 0.5:
            time.sleep(wait_needed)

    elapsed = max(0.05, time.monotonic() - t0_ts)
    stat_t1 = _read_proc_stat() if 'cpu' in sections else None
    disk_t1 = _read_diskstats() if 'disk' in sections else None
    net_t1 = _read_net_dev() if 'network' in sections else None

    payload = {
        'pythonAvailable': True,
        'requestedSections': sections,
        'missing': missing,
        'truncated': False
    }
    if 'cpu' in sections:
        payload['cpu'] = _collect_cpu(run_ro, remaining, stat_t0, stat_t1, proc_rows, top_n, missing)
    if 'gpu' in sections:
        payload['gpu'] = gpu_data
    if 'memory' in sections:
        payload['memory'] = mem_data
    if 'disk' in sections:
        payload['disk'] = _collect_disk(run_ro, remaining, disk_t0, disk_t1, elapsed, missing)
    if 'network' in sections:
        payload['network'] = _collect_network(run_ro, remaining, net_t0, net_t1, elapsed, missing)
    if 'process' in sections:
        payload['process'] = _collect_process(run_ro, remaining, proc_rows, top_n, missing)

    return _trim_payload(payload)


def _emit_json(obj):
    line = json.dumps(obj, ensure_ascii=False, separators=(',', ':')) + '\n'
    buf = getattr(sys.stdout, 'buffer', None)
    if buf is not None:
        buf.write(line.encode('utf-8', errors='replace'))
        buf.flush()
    else:
        sys.stdout.write(line)
        sys.stdout.flush()


def main():
    stdin_buf = getattr(sys.stdin, 'buffer', None)
    if stdin_buf is not None:
        raw = stdin_buf.read(65536).decode('utf-8', errors='replace')
    else:
        raw = sys.stdin.read(65536)
    req = json.loads(raw) if raw.strip() else {}
    out = run_probe(req)
    _emit_json(out)


if __name__ == '__main__':
    try:
        main()
    except Exception as exc:
        err_out = {'error': str(exc)[:240], 'pythonAvailable': True, 'missing': []}
        _emit_json(err_out)
        sys.exit(1)
