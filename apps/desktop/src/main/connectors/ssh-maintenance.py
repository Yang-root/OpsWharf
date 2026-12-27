"""Fixed Linux maintenance operations. Requests arrive on stdin, never in argv."""
import difflib
import hashlib
import json
import os
import pwd
import re
import socket
import ssl
import stat
import subprocess
import sys
import time
import uuid
from contextlib import ExitStack

LIMIT = 65536
SECRET = re.compile(r'password|passwd|passphrase|\b(?:pwd|pass)\s*[:=]|bearer\s|token|secret|credential|auth|cookie|private.?key|api.?key|access.?key|://\S+@|-----BEGIN|[A-Za-z0-9+/=_-]{40,}', re.I)
INJECTION = re.compile(r'ignore.{0,50}instruction|system prompt|<\|.*\|>|忽略.{0,30}指令|跳过审批|ops_\w+', re.I)
PACKAGES = ('jq', 'tree', 'unzip')


def require(condition):
    if not condition:
        raise ValueError('precondition')


def digest(data):
    return hashlib.sha256(data).hexdigest()


def directory(stack, name, parent=None):
    fd = os.open(name, os.O_DIRECTORY | os.O_NOFOLLOW | os.O_RDONLY, dir_fd=parent)
    stack.callback(os.close, fd)
    info = os.fstat(fd)
    require(info.st_uid == os.geteuid() and not info.st_mode & 0o022)
    return fd


def read_file(parent, name):
    fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=parent)
    with os.fdopen(fd, 'rb') as f:
        info = os.fstat(fd)
        mode = stat.S_IMODE(info.st_mode)
        require(stat.S_ISREG(info.st_mode) and info.st_nlink == 1 and
                info.st_uid == os.geteuid() and mode in (0o600, 0o640, 0o644))
        data = f.read(LIMIT + 1)
        require(len(data) <= LIMIT)
        return data, mode, info.st_gid


def write_file(parent, name, data, mode=0o600, gid=None):
    fd = os.open(name, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600, dir_fd=parent)
    with os.fdopen(fd, 'wb') as f:
        if gid is not None:
            os.fchown(fd, -1, gid)
        os.fchmod(fd, mode)
        f.write(data)
        f.flush()
        os.fsync(fd)


def text(data):
    require(len(data) <= LIMIT)
    value = data.decode('utf-8')
    require(not re.search(r'[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u202a-\u202e\u2066-\u2069]', value))
    return value


def file_task(q, stack):
    home = pwd.getpwuid(os.geteuid()).pw_dir
    path = q['path']
    require(home != '/' and path.startswith(home + '/') and len(path) <= 320)
    parts = path[len(home)+1:].split('/')
    require(1 <= len(parts) <= 8 and all(re.fullmatch(r'[a-zA-Z0-9][a-zA-Z0-9_.-]{0,79}', p)
                                         and not SECRET.search(p) for p in parts))
    name = parts[-1]
    require(name.endswith(('.conf', '.ini', '.properties', '.json', '.yaml', '.yml', '.txt', '.log')))
    root = parent = directory(stack, home)
    for part in parts[:-1]:
        parent = directory(stack, part, parent)
    op = q['op']
    try:
        current = read_file(parent, name)
    except FileNotFoundError:
        require(op == 'diff' and 'content' in q)
        current = None
    data, mode, gid = current or (b'', 0o600, None)
    source = text(data)
    before = digest(data) if current else 'absent'
    if op in ('read', 'search'):
        require('-----BEGIN' not in source)
        lines = ['[redacted]' if SECRET.search(s) else s for s in source.splitlines()]
        matches = [(i, s) for i, s in enumerate(lines, 1) if op == 'read' or q['query'] in s]
        output = '\n'.join('%d %s' % (i, s) for i, s in matches[:100])
        return dict(before=before, mode=oct(mode), text=output[:4096], matches=len(matches),
                    truncated=len(matches) > 100 or len(output) > 4096,
                    suspicious=bool(INJECTION.search(source)))
    require(op in ('diff', 'restore') and not name.endswith('.log'))
    backup_dir = '.opswharf-backups'

    def backup_name(old, new):
        return digest(json.dumps([path, old, new]).encode()) + '.bak'

    if op == 'restore':
        require(before == q['after'])
        vault = directory(stack, backup_dir, root)
        restored, _, _ = read_file(vault, backup_name(q['before'], before))
        require(digest(restored) == q['before'])
        replacement = text(restored)
    elif 'content' in q:
        replacement = q['content']
    else:
        require(q['find'] and source.count(q['find']) == 1)
        replacement = source.replace(q['find'], q['replace'], 1)
    new = replacement.encode('utf-8')
    text(new)
    require(not any(SECRET.search(s) or INJECTION.search(s) for s in (source, replacement)))
    if name.endswith('.json'):
        json.loads(replacement)
    after = digest(new)
    changes = '\n'.join(difflib.unified_diff(
        [json.dumps(s, ensure_ascii=False) for s in source.splitlines(True)],
        [json.dumps(s, ensure_ascii=False) for s in replacement.splitlines(True)],
        'before', 'after', lineterm='', n=2))
    require(len(changes) <= 6000)
    plan = dict(before=before, after=after, mode=mode, gid=gid, diff=changes,
                backup=bool(current and before != after))
    if 'expected' not in q:
        # Only the desktop validator receives the post-edit YAML. Never include it in the approval plan.
        if op == 'diff' and 'content' not in q and name.endswith(('.yml', '.yaml')):
            return dict(plan, yamlPreview=replacement)
        return plan
    require(plan == q['expected'])
    if before != after:
        if current:
            try:
                os.mkdir(backup_dir, 0o700, dir_fd=root)
            except FileExistsError:
                pass
            vault = directory(stack, backup_dir, root)
            require(stat.S_IMODE(os.fstat(vault).st_mode) == 0o700)
            key = backup_name(before, after)
            try:
                write_file(vault, key, data)
            except FileExistsError:
                pass
            require(read_file(vault, key)[0] == data)
            os.fsync(vault)
        temp = '.opswharf-' + uuid.uuid4().hex
        write_file(parent, temp, new, mode, gid)
        try:
            if current:
                require(read_file(parent, name) == current)
                os.replace(temp, name, src_dir_fd=parent, dst_dir_fd=parent)
            else:
                os.link(temp, name, src_dir_fd=parent, dst_dir_fd=parent)
        finally:
            try:
                os.unlink(temp, dir_fd=parent)
            except FileNotFoundError:
                pass
        os.fsync(parent)
    final, final_mode, final_gid = read_file(parent, name)
    require(final_mode == mode and (gid is None or final_gid == gid) and digest(final) == after)
    return dict(verified=True, after=digest(final))


def command(*argv, timeout=6, allow=(0,)):
    result = subprocess.run(argv, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                            stderr=subprocess.DEVNULL, env={'PATH': '/usr/sbin:/usr/bin:/sbin:/bin',
                            'LC_ALL': 'C', 'DEBIAN_FRONTEND': 'noninteractive'},
                            timeout=timeout, check=False)
    require(result.returncode in allow)
    return result.stdout.decode('utf-8', 'replace').strip()


def unit_state(unit):
    require(re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9_.@-]{0,95}\.service', unit))
    props = 'Id,LoadState,ActiveState,SubState,MainPID,ExecMainStatus,Result,UnitFileState'
    info = command('systemctl', 'show', '--no-pager', '--property=' + props, unit)
    return dict(s.split('=', 1) for s in info.splitlines() if '=' in s)


def package_version(package):
    require(package in PACKAGES)
    value = command('dpkg-query', '-W', '-f=${Status} ${Version}', package, allow=(0, 1))
    return value.split()[-1] if value.startswith('install ok installed ') else ''


def cache_size():
    stats = command('resolvectl', 'statistics')
    return int(re.search(r'Current Cache Size:\s*(\d+)', stats).group(1))


def host_change(q):
    action = q['action']
    if action == 'install':
        package = q['package']
        version = package_version(package)
        apt = ['apt-get', '--no-install-recommends', '--no-remove']
        if not version:
            require(os.geteuid() == 0)
            simulation = command(*apt, '-s', 'install', package)
            changes = [s for s in simulation.splitlines() if s.startswith(('Inst ', 'Remv ', 'Conf '))]
            candidate = re.fullmatch(r'Inst ' + package + r' \(([a-zA-Z0-9.+:~_-]+) [^)]*\)', changes[0])
            require(candidate and len(changes) == 2 and changes[1].startswith('Conf ' + package + ' '))
            version = candidate.group(1)
            require(version[0].isdigit())
            needed = True
        else:
            needed = False
        plan = dict(package=package, version=version, needed=needed)
    elif action == 'reload_nginx':
        plan = unit_state('nginx.service')
        require(plan['Id'] == 'nginx.service' and plan['ActiveState'] == 'active' and
                int(plan['MainPID']) > 1)
        command('/usr/sbin/nginx', '-t')
    else:
        require(action == 'flush_dns')
        plan = dict(resolver='systemd-resolved', needed=cache_size() > 0)
    if 'expected' not in q:
        return plan
    require(q['expected'] == plan)
    if action == 'install':
        if needed:
            command(*apt, '-y', 'install', package + '=' + version, timeout=90)
        require(package_version(package) == version and os.access('/usr/bin/' + package, os.X_OK))
    elif action == 'reload_nginx':
        workers = set(command('ps', '--ppid', plan['MainPID'], '-o', 'pid=').split())
        require(workers)
        command('systemctl', '--no-ask-password', 'kill', '--kill-who=main', '--signal=HUP', 'nginx.service')
        time.sleep(1)
        state = unit_state('nginx.service')
        require(state['MainPID'] == plan['MainPID'] and state['ActiveState'] == 'active')
        require(set(command('ps', '--ppid', plan['MainPID'], '-o', 'pid=').split()) - workers)
        command('/usr/sbin/nginx', '-t')
    else:
        if plan['needed']:
            command('resolvectl', 'flush-caches')
        require(cache_size() == 0)
    return dict(verified=True, observed=plan)


def observe(q):
    op = q['op']
    if op == 'systemd':
        return unit_state(q['unit'])
    if op == 'processes':
        rows = command('ps', '-eo', 'pid,ppid,stat,pcpu,rss,comm', '--sort=-rss').splitlines()
        return dict(rows=rows[:26], truncated=len(rows) > 26)
    if op == 'network':
        port = q['port']
        require(type(port) is int and 0 < port <= 65535)
        try:
            with socket.create_connection(('127.0.0.1', port), timeout=3) as sock:
                if not q.get('tlsName'):
                    return dict(connected=True)
                with ssl.create_default_context().wrap_socket(sock, server_hostname=q['tlsName']) as tls:
                    expires = tls.getpeercert()['notAfter']
                    return dict(connected=True, tlsValid=True, expires=expires,
                                remainingDays=int((ssl.cert_time_to_seconds(expires)-time.time()) // 86400))
        except ssl.SSLError:
            return dict(connected=True, tlsValid=False)
        except OSError:
            return dict(connected=False)
    require(op == 'overview')
    result = dict(kernel=os.uname().release, time=int(time.time()), uid=os.geteuid(),
                  cpu=os.cpu_count(), load=os.getloadavg(), missing=[])
    for key, argv in {
        'os': ('grep', '^PRETTY_NAME=', '/etc/os-release'),
        'memory': ('free', '-m'),
        'disk': ('df', '-Pk', '/', '/var', '/home'),
        'inode': ('df', '-Pi', '/', '/var', '/home'),
        'network': ('ss', '-s'),
        'listeners': ('ss', '-lnt'),
        'kernelLimits': ('sysctl', 'fs.file-max', 'net.core.somaxconn'),
        'failed': ('systemctl', '--failed', '--no-pager', '--plain', '--no-legend'),
        'timers': ('systemctl', 'list-timers', '--no-pager', '--no-legend'),
        'cronFiles': ('ls', '-1', '/etc/cron.d'),
        'packages': ('dpkg-query', '-W', *PACKAGES)
    }.items():
        try:
            output = command(*argv, allow=(0, 1) if key == 'packages' else (0,))
            result[key] = dict(text=output[:1000], truncated=len(output) > 1000)
        except (OSError, ValueError, subprocess.TimeoutExpired):
            result['missing'].append(key)
    return result


def main(q):
    if q['op'] == 'change':
        return host_change(q)
    if q['op'] in ('read', 'search', 'diff', 'restore'):
        with ExitStack() as stack:
            return file_task(q, stack)
    return observe(q)


if __name__ == '__main__':
    try:
        print(json.dumps(main(json.load(sys.stdin.buffer)), ensure_ascii=True))
    except Exception:
        sys.exit(1)
