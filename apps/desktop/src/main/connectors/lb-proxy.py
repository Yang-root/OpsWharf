"""Fixed SSH helper. Reads one internally validated plan, never returns existing configuration."""
import concurrent.futures
import fcntl
import hashlib
import http.client
import json
import os
from pathlib import Path
import re
import signal
import socket
import ssl
import stat
import subprocess
import sys
import tempfile
import time


def require(ok, code):
    if not ok:
        raise ValueError(code)


def execute(*cmd):
    return subprocess.run(cmd, timeout=10, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                          stderr=subprocess.DEVNULL, env={'PATH': '/usr/sbin:/usr/bin:/sbin:/bin'}).returncode == 0


def check_path(path, directory=False):
    s = path.lstat()
    require(path.resolve() == path and s.st_uid == 0 and not s.st_mode & 0o022 and
            (stat.S_ISDIR(s.st_mode) if directory else stat.S_ISREG(s.st_mode) and s.st_size <= 2097152), 'permission')


def read(path):
    check_path(path)
    return path.read_bytes()


def stage(path, data, mode=0o600):
    with tempfile.NamedTemporaryFile(dir=path.parent, prefix='.opslb-', delete=False) as f:
        os.fchmod(f.fileno(), mode)
        f.write(data)
        f.flush()
        os.fsync(f.fileno())
        return Path(f.name)


def replace(path, data, mode):
    if data:
        tmp = stage(path, data, mode)
        try:
            if path.exists() and hasattr(os, 'chown'):
                owner = path.stat()
                os.chown(tmp, owner.st_uid, owner.st_gid)
            os.replace(tmp, path)
        finally:
            tmp.unlink(missing_ok=True)
    elif path.exists():
        path.unlink()


def probe(addr, port, listener, health):
    start = time.monotonic()
    code = 0
    try:
        with socket.create_connection((addr, port), health['timeoutMs'] / 1000) as sock:
            if health['type'] == 'tcp':
                return 200, int(1000 * (time.monotonic() - start))
            conn = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT) if listener == 'https' else None
            if conn:
                # Local loopback tests the handshake. Certificate lifetime is checked separately.
                conn.check_hostname = False
                conn.verify_mode = ssl.CERT_NONE
            with (conn.wrap_socket(sock) if conn else sock) as stream:
                stream.sendall(('GET ' + health['path'] + ' HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n').encode())
                res = http.client.HTTPResponse(stream)
                res.begin()
                code = res.status
                res.close()
    except (OSError, http.client.HTTPException):
        pass
    return code, int(1000 * (time.monotonic() - start))


def sample(spec, listener=False):
    nodes = spec['upstreams']
    h = spec['healthCheck']
    entry = spec['target']['listeners'][0]
    start = time.time()
    observations = [[] for _ in nodes]
    passed = 0
    with concurrent.futures.ThreadPoolExecutor(max_workers=17) as pool:
        for i in range(3):
            if i:
                time.sleep(h['intervalSec'])
            jobs = [pool.submit(probe, n['address'], n['port'], '', h) for n in nodes]
            if listener:
                j = pool.submit(probe, '127.0.0.1', entry['port'], entry['protocol'], h)
                passed += int(j.result()[0] == 200)
            for results, job in zip(observations, jobs):
                results.append(job.result())
    samples = []
    for node, results in zip(nodes, observations):
        successes = sum(c == 200 for c, _ in results)
        samples.append(dict(id=node['id'], successes=successes, failures=3-successes,
                            errors5xx=sum(500 <= c < 600 for c, _ in results),
                            latencyMs=sum(t for _, t in results)//3))
    active = [(n, s) for n, s in zip(nodes, samples) if not n['disabled']]
    stable = any(not n['backup'] and s['successes'] == 3 for n, s in active)
    ok = stable and all(s['successes'] >= (3 if listener else 1) for _, s in active)
    return dict(ok=ok and (not listener or passed == 3), listener=passed,
                observation=dict(start=int(start*1000), end=int(time.time()*1000), samples=samples))


def syntax(kind, path, data):
    if kind == 'haproxy':
        tmp = stage(path, data)
        try:
            require(execute('/usr/sbin/haproxy', '-c', '-f', str(tmp)), 'syntax')
        finally:
            tmp.unlink()
        return
    main = Path('/etc/nginx/nginx.conf')
    base = read(main).decode()
    pattern = r'(?m)^([ \t]*)include\s+' + re.escape(str(path.parent)) + r'/\*\.conf\s*;'
    require(len(re.findall(pattern, base)) == 1, 'syntax')
    # Preserve all other includes without exposing the new file to a concurrent reload.
    others = sorted(p for p in path.parent.glob('*.conf') if p != path)
    require(all(re.fullmatch(r'[\w.-]+', p.name) for p in others), 'syntax')
    body = '\n'.join('include ' + str(p) + ';' for p in others) + '\n' + data.decode()
    tmp = stage(main, re.sub(pattern, lambda _: body, base).encode())
    try:
        require(execute('/usr/sbin/nginx', '-t', '-c', str(tmp)), 'syntax')
    finally:
        tmp.unlink()


def running(kind):
    return execute('/usr/bin/systemctl', 'is-active', '--quiet', kind)


def reload_service(kind):
    require(execute('/usr/bin/systemctl', 'reload', kind) and running(kind), 'service')


def reload_observed(kind, spec, existing):
    if not existing:
        reload_service(kind)
        return 0
    entry = spec['target']['listeners'][0]
    health = spec['healthCheck']
    def healthy():
        return probe('127.0.0.1', entry['port'], entry['protocol'], health)[0] == 200
    # Only enforce continuity when the previous listener was healthy before the change.
    baseline = healthy()
    count = 0
    with concurrent.futures.ThreadPoolExecutor(max_workers=1) as pool:
        job = pool.submit(reload_service, kind)
        while baseline:
            require(healthy(), 'health')
            count += 1
            if job.done():
                break
            time.sleep(0.2)
        job.result()
    return count


def free(port):
    with socket.socket() as s:
        s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        try:
            s.bind(('0.0.0.0', port))
            return True
        except OSError:
            return False


def checksum(data):
    return hashlib.sha256(data).hexdigest()


def operate(req):
    spec, action = req['spec'], req['action']
    kind, ident = spec['kind'], spec['id']
    entry = spec['target']['listeners'][0]
    require(kind in ('nginx', 'haproxy') and re.fullmatch(r'opslb-[a-z0-9-]{1,40}', ident), 'permission')
    require(os.geteuid() == 0, 'permission')
    base = Path('/etc') / kind
    path = (base / ('stream.d' if entry['protocol'] == 'tcp' else 'conf.d') / (ident+'.conf')
            if kind == 'nginx' else base / 'haproxy.cfg')
    check_path(base, True)
    check_path(path.parent, True)
    lock = os.open(path.parent, os.O_RDONLY | os.O_DIRECTORY)
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        return locked(req, spec, action, kind, ident, entry, path)
    finally:
        os.close(lock)


def locked(req, spec, action, kind, ident, entry, path):
    require(running(kind), 'service')
    exists = os.path.lexists(path)
    old = read(path) if exists else b''
    mode = stat.S_IMODE(path.stat().st_mode) if exists else 0o600
    require((kind == 'nginx' or old) and not mode & 0o7000, 'permission')
    before = checksum(old)
    restoring = action in ('rollback', 'restoreCheck')
    current = restoring or action in ('verify', 'sample')
    if current:
        require(before == req['after'], 'conflict')
    if action == 'sample':
        return dict(status='ready', **sample(spec))
    warning = False
    if not restoring and entry.get('tlsRef'):
        cert = path.parents[1] if kind == 'nginx' else path.parent
        cert = cert / 'tls' / (entry['tlsRef'] + ('.crt' if kind == 'nginx' else '.pem'))
        check_path(cert)
        require(execute('/usr/bin/openssl', 'x509', '-in', str(cert), '-checkend', '0', '-noout'), 'tls')
        warning = not execute('/usr/bin/openssl', 'x509', '-in', str(cert), '-checkend', '1209600', '-noout')
    if action == 'verify':
        state = sample(spec, True)
        return dict(status='succeeded' if state['ok'] else 'unhealthy', expiresSoon=warning, **state)
    root = Path('/var/lib/opswharf-lb')
    if restoring or action == 'apply':
        require(re.fullmatch(r'[a-f0-9-]{36}', req['runId']), 'permission')
        if action == 'apply':
            root.mkdir(mode=0o700, exist_ok=True)
        check_path(root, True)
        backup = root / req['runId']
    if restoring:
        candidate = read(backup)
        require(checksum(candidate) == req['before'], 'conflict')
    else:
        block = req['block'].encode()
        marker = ('# BEGIN '+ident+'\n').encode()
        if req.get('previous'):
            require(before == req['before'] and old.count(marker) == 1, 'conflict')
            begin = old.index(marker)
            end = ('# END '+ident+'\n').encode()
            candidate = old[:begin] + block + old[old.index(end, begin)+len(end):]
        else:
            require((not exists if kind == 'nginx' else marker not in old) and free(entry['port']), 'conflict')
            candidate = block if kind == 'nginx' else old+b'\n'+block
    syntax(kind, path, candidate)
    after = checksum(candidate)
    if action == 'restoreCheck':
        return dict(ok=True, status='ready', before=before, after=after)
    if not restoring:
        state = sample(spec)
        require(state['ok'], 'health')
        if req.get('previous'):
            for prior, node, result in zip(req['previous']['upstreams'], spec['upstreams'], state['observation']['samples']):
                if node['disabled'] != prior['disabled']:
                    require(result['failures' if node['disabled'] else 'successes'] == 3, 'health')
        if action == 'inspect':
            return dict(status='ready', before=before, after=after, expiresSoon=warning, **state)
        require(action == 'apply' and req['before'] == before and req['after'] == after, 'conflict')
        with backup.open('xb') as f:
            os.fchmod(f.fileno(), 0o600)
            f.write(old)
            f.flush()
            os.fsync(f.fileno())
    require((read(path) if os.path.lexists(path) else b'') == old, 'conflict')
    try:
        replace(path, candidate, mode)
        syntax(kind, path, candidate)
        probes = reload_observed(kind, spec, bool(req.get('previous')))
        time.sleep(1)
        state = resumed(req.get('previous'), entry) if restoring else sample(spec, True)
        state['reloadProbes'] = probes
        require(state['ok'] and running(kind) and (read(path) if os.path.lexists(path) else b'') == candidate, 'health')
        return dict(status='succeeded', before=before, after=after, expiresSoon=warning, **state)
    except Exception:
        if not restoring:
            try:
                require(read(path) == candidate, 'conflict')
                replace(path, old, mode)
                reload_service(kind)
                time.sleep(1)
                require(resumed(req.get('previous'), entry)['ok'], 'health')
                return dict(ok=False, status='rolled_back')
            except Exception:
                pass
        return dict(ok=False, status='manual_takeover')


def resumed(previous, entry):
    if previous:
        return sample(previous, True)
    return dict(ok=free(entry['port']))


def interrupted(*_):
    # Allow an in-flight write to enter compensation even if the SSH channel is gone.
    signal.signal(signal.SIGTERM, signal.SIG_IGN)
    signal.signal(signal.SIGHUP, signal.SIG_IGN)
    raise InterruptedError()


if __name__ == '__main__':
    signal.signal(signal.SIGTERM, interrupted)
    signal.signal(signal.SIGHUP, interrupted)
    try:
        print(json.dumps(operate(json.load(sys.stdin))))
    except Exception as e:
        print(json.dumps(dict(ok=False, status='blocked', error=str(e) if type(e) is ValueError and
                              str(e) in ('health', 'service', 'tls', 'conflict', 'syntax') else 'permission')))
