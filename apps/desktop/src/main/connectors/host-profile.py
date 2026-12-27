import datetime
import json
import os
import platform
import re
import shutil
import socket
import subprocess
import sys
import time

try:
    sys.stdout.reconfigure(encoding='utf-8', errors='replace')
except Exception:
    pass

SECTIONS = [
    'system', 'compute', 'storage', 'network', 'services',
    'containers', 'databases', 'scheduled', 'certificates', 'apps'
]
MAX_CMD_BYTES = 65536
BUDGET_SEC = 11.5
START = time.monotonic()
WARNINGS = []
TRUNCATED = False
MAX_ITEMS = 30

SECRET_PATTERNS = [
    re.compile(r'-----BEGIN [A-Z ]*PRIVATE KEY-----.*?-----END [A-Z ]*PRIVATE KEY-----', re.S),
    re.compile(
        r'(?i)\b(password|passwd|pwd|passphrase|token|secret|api[_-]?key|access[_-]?key|authorization|credential)\b(\s*[:=]\s*)("[^"]*"|\'[^\']*\'|\S+)'
    ),
    re.compile(r'(?i)(bearer\s+)[A-Za-z0-9._~+/\-=]+'),
    re.compile(r'(://)[^/@\s]+:[^/@\s]+@'),
    re.compile(r'\bAKIA[0-9A-Z]{16}\b'),
    re.compile(r'\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b'),
    re.compile(r'\bsk-[A-Za-z0-9_-]{12,}\b'),
]
CONTROL_RE = re.compile(r'[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]')


def add_warning(message):
    text = clean_text(message, 180)
    if not text:
        return
    if text not in WARNINGS and len(WARNINGS) < 20:
        WARNINGS.append(text)


def time_left():
    return BUDGET_SEC - (time.monotonic() - START)


def clean_text(value, limit=200):
    if value is None:
        return ''
    text = value if isinstance(value, str) else str(value)
    for index, pattern in enumerate(SECRET_PATTERNS):
        if index == 1:
            text = pattern.sub(lambda m: m.group(1) + m.group(2) + '***', text)
        elif pattern.groups == 1:
            text = pattern.sub(r'\1***', text)
        else:
            text = pattern.sub('***', text)
    text = CONTROL_RE.sub(' ', text)
    text = re.sub(r'\s+', ' ', text).strip()
    if len(text) > limit:
        text = text[:limit]
    return text


def int_or_none(value):
    try:
        return int(float(value))
    except Exception:
        return None


def float_or_none(value):
    try:
        number = float(value)
        return number if number == number else None
    except Exception:
        return None


def read_text(path, limit=8192):
    try:
        with open(path, 'r', encoding='utf-8', errors='replace') as handle:
            return handle.read(limit)
    except Exception:
        return ''


def run_command(args, timeout=1.5):
    if not args or not os.path.isabs(args[0]) or time_left() <= 0.25:
        return None, '', ''
    try:
        completed = subprocess.run(
            args,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            timeout=min(timeout, max(0.2, time_left())),
            check=False,
        )
        out = completed.stdout[:MAX_CMD_BYTES].decode('utf-8', 'replace')
        err = completed.stderr[:4096].decode('utf-8', 'replace')
        return completed.returncode, out, err
    except Exception as exc:
        return None, '', str(exc)


def read_os_release():
    data = {}
    for line in read_text('/etc/os-release', 4096).splitlines():
        if '=' not in line or line.lstrip().startswith('#'):
            continue
        key, value = line.split('=', 1)
        data[key.strip()] = value.strip().strip('"\'')
    return data


def collect_system():
    os_release = read_os_release()
    uptime = None
    raw = read_text('/proc/uptime', 256).split()
    if raw:
        uptime = round(float_or_none(raw[0]) or 0.0, 1)
    package_managers = [name for name in ('apt-get', 'dnf', 'yum', 'apk', 'pacman', 'zypper') if shutil.which(name)]
    init_system = 'systemd' if os.path.isdir('/run/systemd/system') else ('openrc' if shutil.which('rc-service') else 'unknown')
    try:
        timezone = clean_text(datetime.datetime.now().astimezone().tzname() or '', 40)
    except Exception:
        timezone = ''
    uname = platform.uname()
    return {
        'hostname': clean_text(socket.gethostname(), 120),
        'osName': clean_text(os_release.get('PRETTY_NAME') or uname.system, 120),
        'osId': clean_text(os_release.get('ID') or '', 40),
        'osVersion': clean_text(os_release.get('VERSION_ID') or '', 40),
        'kernel': clean_text(uname.release, 80),
        'arch': clean_text(uname.machine, 40),
        'uptimeSec': uptime,
        'timezone': timezone,
        'shell': clean_text(os.environ.get('SHELL', ''), 80),
        'packageManagers': package_managers,
        'initSystem': init_system,
    }


def parse_meminfo():
    values = {}
    for line in read_text('/proc/meminfo', 8192).splitlines():
        if ':' not in line:
            continue
        key, rest = line.split(':', 1)
        parts = rest.strip().split()
        if parts and parts[0].isdigit():
            values[key.strip()] = int(parts[0]) * 1024
    return values


def collect_gpu():
    nvidia_smi = shutil.which('nvidia-smi')
    if not nvidia_smi:
        return {'available': False, 'items': [], 'reason': '未安装 nvidia-smi 或未检测到 NVIDIA GPU'}
    code, out, err = run_command(
        [nvidia_smi, '--query-gpu=name,driver_version,memory.total', '--format=csv,noheader,nounits'],
        1.5,
    )
    if code != 0:
        detail = clean_text(err or 'nvidia-smi 查询失败', 160)
        add_warning('GPU 信息采集失败：' + detail)
        return {'available': False, 'items': [], 'reason': detail}
    items = []
    for line in out.splitlines():
        line = line.strip()
        if not line:
            continue
        parts = [item.strip() for item in line.split(',')]
        if len(parts) < 3:
            continue
        items.append({
            'name': clean_text(parts[0], 120),
            'driverVersion': clean_text(parts[1], 40),
            'memoryTotalMb': float_or_none(parts[2]),
        })
        if len(items) >= 8:
            break
    if not items:
        return {'available': False, 'items': [], 'reason': 'nvidia-smi 未返回 GPU 信息'}
    return {'available': True, 'items': items, 'reason': ''}


def collect_compute():
    cpu_model = ''
    for line in read_text('/proc/cpuinfo', 16384).splitlines():
        if line.lower().startswith('model name'):
            if ':' in line:
                cpu_model = line.split(':', 1)[1].strip()
            break
    meminfo = parse_meminfo()
    total = meminfo.get('MemTotal')
    available = meminfo.get('MemAvailable')
    used_percent = None
    if total and available is not None and total > 0:
        used_percent = round((total - available) / total * 100, 1)
    load = []
    load_parts = read_text('/proc/loadavg', 256).split()
    for item in load_parts[:3]:
        number = float_or_none(item)
        if number is not None:
            load.append(round(number, 2))
    return {
        'cpuModel': clean_text(cpu_model or platform.processor() or '', 160),
        'cores': os.cpu_count(),
        'loadAverage': load,
        'memory': {
            'totalBytes': total,
            'availableBytes': available,
            'usedPercent': used_percent,
        },
        'gpu': collect_gpu(),
    }


def unescape_mount(value):
    return value.replace('\\040', ' ').replace('\\011', '\t').replace('\\134', '\\')


def collect_storage():
    pseudo = {
        'proc', 'sysfs', 'devtmpfs', 'devpts', 'tmpfs', 'cgroup', 'cgroup2', 'pstore',
        'securityfs', 'debugfs', 'tracefs', 'configfs', 'fusectl', 'mqueue',
        'hugetlbfs', 'autofs', 'binfmt_misc', 'rpc_pipefs', 'nfsd', 'fuse', 'fuse.gvfsd-fuse',
    }
    mounts = []
    seen = set()
    total_count = 0
    for line in read_text('/proc/mounts', 32768).splitlines():
        parts = line.split()
        if len(parts) < 4:
            continue
        device, mount_point, fs_type, options = (
            unescape_mount(parts[0]), unescape_mount(parts[1]), parts[2], parts[3]
        )
        if fs_type in pseudo or any(fs_type.startswith(prefix) for prefix in ('fuse.', 'overlayfs')):
            continue
        if mount_point in ('/proc', '/sys', '/dev', '/run') or mount_point.startswith(('/proc/', '/sys/', '/dev/', '/run/', '/snap/')):
            continue
        key = (device, mount_point)
        if key in seen:
            continue
        seen.add(key)
        total_count += 1
        if len(mounts) >= MAX_ITEMS:
            continue
        try:
            stat = os.statvfs(mount_point)
            frsize = stat.f_frsize or stat.f_bsize
            total_bytes = stat.f_blocks * frsize
            used_bytes = (stat.f_blocks - stat.f_bfree) * frsize
            avail_bytes = stat.f_bavail * frsize
            denominator = used_bytes + avail_bytes
            used_percent = round(used_bytes / denominator * 100, 1) if denominator > 0 else None
            inode_percent = (
                round((stat.f_files - stat.f_ffree) / stat.f_files * 100, 1)
                if stat.f_files > 0 else None
            )
        except Exception:
            total_bytes = used_bytes = used_percent = inode_percent = None
        mounts.append({
            'device': clean_text(device, 120),
            'mountPoint': clean_text(mount_point, 160),
            'fsType': clean_text(fs_type, 40),
            'totalBytes': total_bytes,
            'usedBytes': used_bytes,
            'usedPercent': used_percent,
            'inodeUsedPercent': inode_percent,
            'readonly': 'ro' in options.split(','),
        })
    if total_count > len(mounts):
        add_warning('挂载点数量超过上限，已截断')
    return {'mounts': mounts, 'totalCount': total_count}


def collect_network():
    addresses_by_iface = {}
    ip_bin = shutil.which('ip')
    if ip_bin:
        code, out, _ = run_command([ip_bin, '-o', '-4', 'addr', 'show'], 1.0)
        if code == 0:
            for line in out.splitlines():
                parts = line.split()
                if len(parts) >= 4 and parts[2] == 'inet':
                    iface = parts[1].split('@')[0].rstrip(':')
                    address = parts[3].split('/')[0]
                    bucket = addresses_by_iface.setdefault(iface, [])
                    if len(bucket) < 4 and address:
                        bucket.append(clean_text(address, 60))
    interfaces = []
    try:
        names = sorted(os.listdir('/sys/class/net'))[:20]
    except Exception:
        names = []
    for name in names:
        base = '/sys/class/net/' + name
        state = clean_text(read_text(base + '/operstate', 64) or 'unknown', 40)
        mtu = int_or_none(read_text(base + '/mtu', 32).strip())
        interfaces.append({
            'name': clean_text(name, 64),
            'state': state,
            'addresses': addresses_by_iface.get(name, []),
            'mtu': mtu,
        })

    listeners = []
    seen = set()
    total_count = 0
    ss_bin = shutil.which('ss')
    if ss_bin and time_left() > 0.3:
        code, out, err = run_command([ss_bin, '-H', '-lntup'], 1.5)
        if code == 0:
            for line in out.splitlines():
                parts = line.split()
                if len(parts) < 5:
                    continue
                local = parts[4]
                if ':' not in local:
                    continue
                address, port_text = local.rsplit(':', 1)
                port = int_or_none(port_text)
                if port is None or port < 0 or port > 65535:
                    continue
                address = clean_text(address.strip('[]').split('%')[0] or '*', 80)
                protocol = clean_text(parts[0], 16)
                process = ''
                pid = None
                rest = ' '.join(parts[5:])
                proc_match = re.search(r'users:\(\("([^"]+)"', rest)
                if proc_match:
                    process = clean_text(proc_match.group(1), 80)
                pid_match = re.search(r'pid=(\d+)', rest)
                if pid_match:
                    pid = int_or_none(pid_match.group(1))
                key = (protocol, address, port, process, pid)
                if key in seen:
                    continue
                seen.add(key)
                total_count += 1
                if len(listeners) < 50:
                    listeners.append({
                        'protocol': protocol,
                        'address': address,
                        'port': port,
                        'process': process,
                        'pid': pid,
                    })
        else:
            add_warning('ss 不可用，端口归属进程未完整采集')
    else:
        add_warning('ss 不可用，端口归属进程未完整采集')
    if not listeners and time_left() > 0.2:
        for path, proto in (('/proc/net/tcp', 'tcp'), ('/proc/net/tcp6', 'tcp6')):
            for line in read_text(path, 32768).splitlines()[1:]:
                parts = line.split()
                if len(parts) < 4 or parts[3] != '0A':
                    continue
                local = parts[1]
                if ':' not in local:
                    continue
                _, port_hex = local.rsplit(':', 1)
                try:
                    port = int(port_hex, 16)
                except Exception:
                    continue
                key = (proto, '*', port, '', None)
                if key in seen:
                    continue
                seen.add(key)
                total_count += 1
                if len(listeners) < 50:
                    listeners.append({
                        'protocol': proto,
                        'address': '*',
                        'port': port,
                        'process': '',
                        'pid': None,
                    })
    if total_count > len(listeners):
        add_warning('监听端口数量超过上限，已截断')
    return {'interfaces': interfaces, 'listeners': listeners, 'totalListenerCount': total_count}


def collect_services():
    systemctl = shutil.which('systemctl')
    if not systemctl or time_left() <= 0.3:
        return {'available': False, 'items': [], 'totalCount': 0, 'reason': '未找到 systemctl 或采集超时'}
    code, out, err = run_command(
        [systemctl, 'list-units', '--type=service', '--all', '--plain', '--no-pager', '--no-legend'],
        2.0,
    )
    if code is None or code != 0:
        detail = clean_text(err or 'systemctl 不可用', 160)
        return {'available': False, 'items': [], 'totalCount': 0, 'reason': detail}
    items = []
    total_count = 0
    for raw in out.splitlines():
        line = raw.strip().lstrip('●').strip()
        if not line:
            continue
        parts = line.split(None, 4)
        if len(parts) < 4:
            continue
        total_count += 1
        if len(items) >= 50:
            continue
        items.append({
            'unit': clean_text(parts[0], 120),
            'load': clean_text(parts[1], 20),
            'active': clean_text(parts[2], 20),
            'sub': clean_text(parts[3], 20),
            'description': clean_text(parts[4] if len(parts) > 4 else '', 140),
        })
    if total_count > len(items):
        add_warning('服务单元数量超过上限，已截断')
    return {'available': True, 'items': items, 'totalCount': total_count, 'reason': ''}


def collect_containers():
    docker = shutil.which('docker')
    if not docker or time_left() <= 0.3:
        return {'available': False, 'items': [], 'totalCount': 0, 'reason': '未安装 docker 或采集超时'}
    code, out, err = run_command(
        [docker, 'ps', '-a', '--format', '{{.Names}}\t{{.Image}}\t{{.Status}}\t{{.Ports}}'],
        2.5,
    )
    if code is None or code != 0:
        detail = clean_text(err or 'docker 不可用，可能守护进程未运行或无权限', 180)
        return {'available': False, 'items': [], 'totalCount': 0, 'reason': detail}
    items = []
    total_count = 0
    for raw in out.splitlines():
        if not raw.strip():
            continue
        parts = raw.split('\t')
        total_count += 1
        if len(items) >= 40:
            continue
        while len(parts) < 4:
            parts.append('')
        items.append({
            'name': clean_text(parts[0], 80),
            'image': clean_text(parts[1], 160),
            'status': clean_text(parts[2], 80),
            'ports': clean_text(parts[3], 240),
        })
    if total_count > len(items):
        add_warning('容器数量超过上限，已截断')
    return {'available': True, 'items': items, 'totalCount': total_count, 'reason': ''}


DB_PORT_ENGINE = {
    3306: 'mysql', 3307: 'mysql', 33060: 'mysql', 5432: 'postgresql',
    6379: 'redis', 27017: 'mongodb', 27018: 'mongodb', 1433: 'sqlserver',
    9042: 'cassandra', 11211: 'memcached', 9200: 'elasticsearch',
    5672: 'rabbitmq', 15672: 'rabbitmq', 2379: 'etcd', 8123: 'clickhouse',
    9000: 'clickhouse',
}
DB_PATTERNS = [
    ('mysql', ('mysql', 'mysqld')),
    ('mariadb', ('mariadb', 'mariadbd')),
    ('postgresql', ('postgres', 'postgresql')),
    ('redis', ('redis',)),
    ('mongodb', ('mongod', 'mongo')),
    ('elasticsearch', ('elasticsearch',)),
    ('clickhouse', ('clickhouse',)),
    ('rabbitmq', ('rabbitmq',)),
    ('sqlserver', ('mssql', 'sqlservr')),
]


def detect_engine(*values):
    text = ' '.join(str(item).lower() for item in values if item)
    for engine, needles in DB_PATTERNS:
        if any(needle in text for needle in needles):
            return engine
    return ''


def collect_databases(network, services, containers):
    items = []
    seen = set()

    def add_item(engine, source, name, port=None, process='', container='', service=''):
        key = (engine, source, name, port)
        if key in seen or len(items) >= 20:
            if key not in seen:
                seen.add(key)
            return
        seen.add(key)
        items.append({
            'engine': engine,
            'source': source,
            'name': clean_text(name, 120),
            'port': port,
            'process': clean_text(process, 80),
            'container': clean_text(container, 80),
            'service': clean_text(service, 120),
        })

    total_candidates = 0
    for listener in network.get('listeners', []):
        port = listener.get('port')
        process = listener.get('process', '')
        engine = DB_PORT_ENGINE.get(port) or detect_engine(process)
        if not engine:
            continue
        total_candidates += 1
        add_item(engine, 'listener', process or ('port ' + str(port)), port, process)

    for service in services.get('items', []):
        unit = service.get('unit', '')
        engine = detect_engine(unit, service.get('description', ''))
        if not engine:
            continue
        total_candidates += 1
        add_item(engine, 'service', unit, None, '', '', unit)

    published_re = re.compile(r'(?:0\.0\.0\.0|127\.0\.0\.1|\[::\]):(\d+)->')
    for container in containers.get('items', []):
        name = container.get('name', '')
        image = container.get('image', '')
        engine = detect_engine(name, image)
        if not engine:
            continue
        total_candidates += 1
        port_match = published_re.search(container.get('ports', ''))
        port = int_or_none(port_match.group(1)) if port_match else None
        add_item(engine, 'container', name, port, '', name)

    return {'items': items, 'totalCount': max(total_candidates, len(items))}


def parse_cron_file(path, default_user=False, max_entries=8):
    entries = []
    text = read_text(path, 16384)
    if not text:
        return entries
    for raw in text.splitlines():
        line = raw.strip()
        if not line or line.startswith('#') or re.match(r'^[A-Za-z_][A-Za-z0-9_]*\s*=', line):
            continue
        parts = line.split(None, 6 if default_user else 5)
        if default_user:
            if len(parts) < 7:
                continue
            schedule = ' '.join(parts[:5])
            user = clean_text(parts[5], 60)
            command = clean_text(parts[6], 220)
        else:
            if len(parts) < 6:
                continue
            schedule = ' '.join(parts[:5])
            user = ''
            command = clean_text(parts[5], 220)
        entries.append({
            'source': clean_text(path, 160),
            'user': user,
            'schedule': clean_text(schedule, 120),
            'command': command,
        })
        if len(entries) >= max_entries:
            break
    return entries


def collect_scheduled():
    cron_entries = []
    seen_paths = set()
    candidates = []
    if os.path.isfile('/etc/crontab'):
        candidates.append(('/etc/crontab', True))
    for directory, default_user in (
        ('/etc/cron.d', True),
        ('/var/spool/cron/crontabs', False),
        ('/var/spool/cron', False),
    ):
        try:
            names = sorted(os.listdir(directory))[:10]
        except Exception:
            names = []
        for name in names:
            path = os.path.join(directory, name)
            if os.path.isfile(path) and not name.startswith('.'):
                if directory == '/var/spool/cron' and os.path.isdir('/var/spool/cron/crontabs'):
                    continue
                candidates.append((path, default_user))
    total_cron = 0
    for path, default_user in candidates:
        if path in seen_paths:
            continue
        seen_paths.add(path)
        entries = parse_cron_file(path, default_user)
        total_cron += len(entries)
        for entry in entries:
            if not entry['user'] and not default_user:
                entry['user'] = clean_text(os.path.basename(path), 60)
            if len(cron_entries) < 30:
                cron_entries.append(entry)

    timers = []
    total_timers = 0
    systemctl = shutil.which('systemctl')
    if systemctl and time_left() > 0.3:
        code, out, _ = run_command(
            [systemctl, 'list-timers', '--all', '--no-pager', '--plain', '--no-legend'],
            1.5,
        )
        if code == 0:
            for raw in out.splitlines():
                parts = raw.split()
                if not parts:
                    continue
                index = next((i for i, token in enumerate(parts) if token.endswith('.timer')), -1)
                if index < 0:
                    continue
                total_timers += 1
                if len(timers) >= 20:
                    continue
                next_text = ' '.join(parts[:max(0, index - 1)]) if index > 0 else ''
                activates = parts[index + 1] if len(parts) > index + 1 else ''
                timers.append({
                    'unit': clean_text(parts[index], 120),
                    'next': clean_text(next_text[:120], 120),
                    'activates': clean_text(activates, 120),
                })
    if total_cron > len(cron_entries) or total_timers > len(timers):
        add_warning('定时任务数量超过上限，已截断')
    return {
        'cron': cron_entries,
        'timers': timers,
        'totalCount': len(cron_entries) + len(timers),
    }


def collect_certificate_files():
    roots = [
        '/etc/letsencrypt/live',
        '/etc/nginx/ssl',
        '/etc/nginx/certs',
        '/etc/apache2/ssl',
        '/etc/pki/tls/certs',
    ]
    scanned = []
    files = []

    def scan_dir(directory, depth):
        try:
            names = sorted(os.listdir(directory))[:20]
        except Exception:
            return
        for name in names:
            if name.startswith('.'):
                continue
            path = os.path.join(directory, name)
            if os.path.isdir(path) and not os.path.islink(path) and depth > 0:
                scan_dir(path, depth - 1)
                continue
            if not os.path.isfile(path):
                continue
            lower = name.lower()
            if 'key' in lower or 'priv' in lower:
                continue
            if lower.endswith(('.crt', '.cer', '.pem')):
                files.append(path)

    for root in roots:
        if not os.path.isdir(root):
            continue
        scanned.append(root)
        scan_dir(root, 1 if root == '/etc/letsencrypt/live' else 0)
    deduped = []
    seen = set()
    for path in files:
        if path not in seen:
            seen.add(path)
            deduped.append(path)
    return scanned, deduped[:6]


def collect_certificates():
    scanned, files = collect_certificate_files()
    openssl = shutil.which('openssl')
    items = []
    total_count = len(files)
    for path in files:
        subject = issuer = not_after = fingerprint = ''
        if openssl and time_left() > 0.25:
            code, out, _ = run_command(
                [openssl, 'x509', '-in', path, '-noout', '-subject', '-issuer', '-enddate', '-fingerprint', '-sha256'],
                1.0,
            )
            if code == 0:
                for line in out.splitlines():
                    lower = line.lower()
                    if lower.startswith('subject='):
                        subject = clean_text(line.split('=', 1)[1], 180)
                    elif lower.startswith('issuer='):
                        issuer = clean_text(line.split('=', 1)[1], 180)
                    elif lower.startswith('notafter='):
                        not_after = clean_text(line.split('=', 1)[1], 80)
                    elif 'fingerprint=' in lower:
                        fingerprint = clean_text(line.split('=', 1)[1], 100)
        items.append({
            'path': clean_text(path, 180),
            'subject': subject,
            'issuer': issuer,
            'notAfter': not_after,
            'sha256': fingerprint,
        })
    if files and not openssl:
        add_warning('未安装 openssl，仅列出证书路径')
    return {'scannedDirectories': scanned, 'items': items, 'totalCount': total_count}


APP_MARKERS = [
    'docker-compose.yml', 'docker-compose.yaml', 'compose.yml', 'compose.yaml', 'Dockerfile',
    'package.json', 'requirements.txt', 'pyproject.toml', 'go.mod', 'pom.xml', 'build.gradle',
]


def detect_app_kind(markers):
    mapping = [
        (('docker-compose.yml', 'docker-compose.yaml', 'compose.yml', 'compose.yaml'), 'compose'),
        (('package.json',), 'node'),
        (('requirements.txt', 'pyproject.toml'), 'python'),
        (('go.mod',), 'go'),
        (('pom.xml', 'build.gradle'), 'java'),
        (('Dockerfile',), 'container'),
    ]
    marker_set = set(markers)
    for names, kind in mapping:
        if any(name in marker_set for name in names):
            return kind
    return 'unknown'


def scan_app_directory(path, output):
    try:
        entries = sorted(os.listdir(path))[:60]
    except Exception:
        return
    present = [name for name in APP_MARKERS if name in entries and os.path.isfile(os.path.join(path, name))]
    if not present:
        return
    output.append({
        'name': clean_text(os.path.basename(path) or path, 100),
        'path': clean_text(path, 180),
        'kind': detect_app_kind(present),
        'markers': present,
    })


def collect_apps():
    roots = ['/opt', '/srv', '/var/www']
    scanned = []
    items = []
    total_count = 0
    for root in roots:
        if not os.path.isdir(root):
            continue
        scanned.append(root)
        scan_app_directory(root, items)
        try:
            children = sorted(os.listdir(root))[:40]
        except Exception:
            children = []
        for name in children:
            if name.startswith('.') or name in ('lost+found', 'bin', 'lib', 'lib64', 'share', 'include', 'src'):
                continue
            path = os.path.join(root, name)
            if os.path.isdir(path) and not os.path.islink(path):
                before = len(items)
                scan_app_directory(path, items)
                if len(items) > before:
                    total_count += 1
                if len(items) >= MAX_ITEMS:
                    break
        if len(items) >= MAX_ITEMS:
            break
    if len(items) > MAX_ITEMS:
        del items[MAX_ITEMS:]
        add_warning('应用目录数量超过上限，已截断')
    return {'roots': scanned, 'items': items, 'totalCount': max(total_count, len(items))}


def shrink_payload(payload):
    global TRUNCATED

    def size_of(obj):
        return len(json.dumps(obj, ensure_ascii=False, separators=(',', ':')).encode('utf-8'))

    if size_of(payload) <= 58 * 1024:
        return payload
    TRUNCATED = True
    add_warning('画像结果超过大小上限，已截断')
    data = payload.get('data', {})
    for _ in range(12):
        if size_of(payload) <= 58 * 1024:
            break
        changed = False
        for section in data.values():
            if not isinstance(section, dict):
                continue
            for key, value in section.items():
                if isinstance(value, list) and len(value) > 1:
                    value = value[:max(1, len(value) // 2)]
                    section[key] = value
                    changed = True
                    if size_of(payload) <= 58 * 1024:
                        break
            if size_of(payload) <= 58 * 1024:
                break
        if not changed:
            break
    return payload


def main():
    global MAX_ITEMS
    raw = sys.stdin.read()
    try:
        request = json.loads(raw) if raw.strip() else {}
    except Exception:
        request = {}
    if not isinstance(request, dict):
        request = {}
    requested = request.get('sections')
    if not isinstance(requested, list) or not requested:
        requested = list(SECTIONS)
    selected = [section for section in SECTIONS if section in requested]
    if not selected:
        selected = list(SECTIONS)
    max_items = request.get('maxItems', 30)
    try:
        max_items = int(max_items)
    except Exception:
        max_items = 30
    MAX_ITEMS = max(10, min(50, max_items))

    data = {}
    if 'system' in selected:
        data['system'] = collect_system()
    if 'compute' in selected:
        data['compute'] = collect_compute()
    if 'storage' in selected:
        data['storage'] = collect_storage()
    network = None
    if 'network' in selected:
        network = collect_network()
        data['network'] = network
    services = None
    if 'services' in selected:
        services = collect_services()
        data['services'] = services
    containers = None
    if 'containers' in selected:
        containers = collect_containers()
        data['containers'] = containers
    if 'databases' in selected:
        if network is None:
            network = collect_network()
        if services is None:
            services = collect_services()
        if containers is None:
            containers = collect_containers()
        data['databases'] = collect_databases(network, services, containers)
    if 'scheduled' in selected:
        data['scheduled'] = collect_scheduled()
    if 'certificates' in selected:
        data['certificates'] = collect_certificates()
    if 'apps' in selected:
        data['apps'] = collect_apps()

    payload = {
        'version': 1,
        'sections': selected,
        'data': data,
        'warnings': WARNINGS,
        'truncated': TRUNCATED,
    }
    payload = shrink_payload(payload)
    sys.stdout.write(json.dumps(payload, ensure_ascii=False, separators=(',', ':')) + '\n')


if __name__ == '__main__':
    try:
        main()
    except Exception as exc:
        sys.stdout.write(json.dumps({'error': '主机画像采集模板失败：' + clean_text(str(exc), 200)}, ensure_ascii=False) + '\n')
        sys.exit(1)
