"""Fixed Linux probe. No shell, external files as commands, or raw command errors."""
import json
import os
import re
import stat
import subprocess
import sys
import time

LIMIT = 96 * 1024


def file_tail(name):
    if not re.fullmatch(r'/var/log/(?:[A-Za-z0-9_-]+/){0,6}(?:[\w.-]+\.log(?:\.\d+)?|messages|syslog|secure|cron)', name) or '..' in name:
        raise ValueError()
    flags = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK
    fd = os.open('/', flags | os.O_DIRECTORY)
    try:
        parts = name.split('/')[1:]
        for i, part in enumerate(parts):
            child = os.open(part, flags | (os.O_DIRECTORY if i < len(parts)-1 else 0), dir_fd=fd)
            os.close(fd)
            fd = child
        return read_tail(fd)
    finally:
        os.close(fd)


def read_tail(fd):
    info = os.fstat(fd)
    if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
        raise ValueError()
    start = max(0, info.st_size - LIMIT)
    os.lseek(fd, start, os.SEEK_SET)
    data = os.read(fd, LIMIT)
    if start:
        data = data.partition(b'\n')[2]
    if b'\0' in data:
        raise ValueError()
    return data, bool(start)


def command_tail(args):
    # Absolute executables, no user shell or remote Docker context.
    env = {'PATH': '/usr/bin:/bin', 'LC_ALL': 'C', 'TZ': 'UTC', 'HOME': '/nonexistent'}
    with subprocess.Popen(args, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                          stderr=subprocess.STDOUT, env=env) as p:
        chunks = b''
        clipped = False
        total = 0
        try:
            while True:
                chunk = p.stdout.read(16384)
                if not chunk:
                    break
                total += len(chunk)
                if total > 2 * 1024 * 1024:
                    raise OverflowError()
                chunks += chunk
                if len(chunks) > LIMIT:
                    clipped = True
                    chunks = chunks[-LIMIT:]
            if p.wait() != 0:
                raise RuntimeError()
            return (chunks.partition(b'\n')[2] if clipped else chunks), clipped
        finally:
            if p.poll() is None:
                p.kill()


def probe(q):
    count = q['tail']
    if type(count) is not int or not 1 <= count <= 1000:
        raise ValueError()
    source, name = q['source'], q['name']
    if source == 'file':
        data, clipped = file_tail(name)
    else:
        if source == 'docker' and re.fullmatch('[a-f0-9]{12,64}', name):
            args = ['/usr/bin/docker', 'logs', '--timestamps', '--tail', str(count + 1)]
        elif source == 'kernel' or (source == 'unit' and re.fullmatch('[A-Za-z0-9_][A-Za-z0-9_.:@-]{0,127}', name)):
            args = ['/usr/bin/journalctl', '--no-pager', '--quiet', '--utc',
                    '-o', 'short-iso-precise', '-n', str(count + 1)]
            args += ['-k'] if source == 'kernel' else ['-u', name]
        else:
            raise ValueError()
        for key in ('since', 'until'):
            if key in q:
                stamp = int(q[key])
                args += ['--' + key, ('' if source == 'docker' else '@') +
                         str(stamp // 1000 + int(key == 'until'))]
        if source == 'docker':
            args.append(name)
        data, clipped = command_tail(args)
    lines = data.decode('utf-8', 'replace').splitlines()
    metrics = {}
    try:
        metrics['load1'] = os.getloadavg()[0]
        metrics['cores'] = os.cpu_count()
        disk = os.statvfs('/')
        metrics['rootAvailableBytes'] = disk.f_bavail * disk.f_frsize
        with open('/proc/meminfo') as f:
            for line in f:
                if line.startswith('MemAvailable:'):
                    metrics['memAvailableKiB'] = int(line.split()[1])
    except (AttributeError, OSError, ValueError, IndexError):
        pass
    config = {}
    if source == 'unit':
        try:
            raw, _ = command_tail(['/usr/bin/systemctl', 'show', '--no-pager',
                                   '-p', 'ActiveState,LoadState,Restart,UnitFileState', name])
            config = dict(line.split('=', 1) for line in raw.decode().splitlines() if '=' in line)
        except (OSError, RuntimeError, ValueError, OverflowError):
            pass
    return dict(lines=lines[-count:], truncated=clipped or len(lines) > count,
                observedAt=int(time.time()*1000), metrics=metrics, config=config)


if __name__ == '__main__':
    try:
        result = probe(json.load(sys.stdin))
        output = json.dumps(result, ensure_ascii=False, separators=(',', ':'))
        if len(output.encode()) > 192 * 1024:
            raise OverflowError()
        print(output)
    except PermissionError:
        sys.exit(11)
    except FileNotFoundError:
        sys.exit(12)
    except OverflowError:
        sys.exit(13)
    except (ValueError, OSError):
        sys.exit(14)
    except Exception:
        sys.exit(15)
