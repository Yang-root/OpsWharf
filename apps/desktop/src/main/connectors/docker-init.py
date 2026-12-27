"""Fixed host-side transaction. Never reads script text or command arguments from the model."""
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import time

CONFIG = Path('/etc/docker/daemon.json')
PACKAGES = ('docker-ce', 'docker-ce-cli', 'containerd.io', 'docker-buildx-plugin', 'docker-compose-plugin')


def run(*args, **options):
    result = subprocess.run(args, stdin=subprocess.DEVNULL,
                            stdout=subprocess.PIPE if options.get('capture') else subprocess.DEVNULL,
                            stderr=subprocess.DEVNULL, timeout=options.get('timeout', 20))
    if result.returncode:
        raise RuntimeError(args[0])
    return result.stdout.decode().strip() if options.get('capture') else ''


def check(*args):
    try:
        run(*args)
        return True
    except (RuntimeError, FileNotFoundError):
        return False


def digest(data):
    return hashlib.sha256(data).hexdigest()


def read_config():
    if CONFIG.parent.is_symlink() or CONFIG.is_symlink():
        raise ValueError('symlink')
    if CONFIG.exists():
        if not CONFIG.is_file() or CONFIG.stat().st_size > 1048576:
            raise ValueError('invalid config')
        return CONFIG.read_bytes()
    return None


def snapshot(options):
    if not Path('/run/systemd/system').is_dir():
        raise ValueError('systemd')
    before = read_config()
    config = json.loads(before) if before is not None else {}
    if not isinstance(config, dict):
        raise ValueError('invalid config')
    previous = json.dumps(config, sort_keys=True)
    if options.get('registryMirror'):
        mirrors = config.setdefault('registry-mirrors', [])
        if not isinstance(mirrors, list):
            raise ValueError('mirrors')
        if options['registryMirror'] not in mirrors:
            mirrors.append(options['registryMirror'])
    if options.get('logMaxSizeMB') is not None:
        if config.get('log-driver', 'json-file') != 'json-file':
            raise ValueError('driver')
        config['log-driver'] = 'json-file'
        log = config.setdefault('log-opts', {})
        log['max-size'] = str(options['logMaxSizeMB']) + 'm'
        log['max-file'] = str(options['logMaxFiles'])
    changed = previous != json.dumps(config, sort_keys=True)
    after = json.dumps(config, indent=2, sort_keys=True).encode() if changed else before
    docker = bool(shutil.which('docker'))
    engine = bool(shutil.which('dockerd'))
    compose = docker and check('docker', 'compose', 'version')
    if docker != engine:
        raise ValueError('partial installation')
    packages = [] if compose else (['docker-compose-plugin'] if engine else list(PACKAGES))
    if packages and not shutil.which(options['manager']):
        raise ValueError('manager')
    if not engine and (shutil.which('containerd') or shutil.which('runc')):
        raise ValueError('conflict')
    state = dict(before=digest(before) if before is not None else 'absent',
                 after=digest(after) if after is not None else 'absent',
                 packages=packages, active=check('systemctl', 'is-active', '--quiet', 'docker'),
                 enabled=check('systemctl', 'is-enabled', '--quiet', 'docker'))
    return state, before, after


def replace_config(data, validate):
    CONFIG.parent.mkdir(mode=0o755, exist_ok=True)
    fd, temp = tempfile.mkstemp(dir=str(CONFIG.parent), prefix='.opswharf-')
    try:
        with os.fdopen(fd, 'wb') as file:
            file.write(data)
            file.flush()
            os.fsync(file.fileno())
        if validate:
            run('dockerd', '--validate', '--config-file', temp)
        os.replace(temp, str(CONFIG))
    finally:
        if os.path.exists(temp):
            os.unlink(temp)


def verify():
    run('systemctl', 'is-active', '--quiet', 'docker')
    run('systemctl', 'is-enabled', '--quiet', 'docker')
    version = run('docker', '--host', 'unix:///var/run/docker.sock', 'version',
                  '--format', '{{.Server.Version}}', capture=True)
    compose = run('docker', 'compose', 'version', '--short', capture=True)
    if int(version.lstrip('v').split('.')[0]) < 1 or int(compose.lstrip('v').split('.')[0]) < 2:
        raise ValueError('version')
    return dict(engineVersion=version, composeVersion=compose)


def apply(options, expected):
    state, before, after = snapshot(options)
    if expected != state:
        return dict(status='invalidated')
    backup = None
    written = False
    phase = 'install'
    try:
        if state['packages']:
            if options['manager'] == 'apt-get':
                run('apt-get', '-y', '--no-remove', 'install', *state['packages'], timeout=480)
            else:
                run('dnf', '-y', '--setopt=gpgcheck=1', 'install', *state['packages'], timeout=480)
        phase = 'configure'
        if read_config() != before:
            raise ValueError('drift')
        if before != after:
            if before is not None:
                backup = CONFIG.with_name('daemon.json.opswharf-%d-%s' % (int(time.time() * 1000000), state['before'][:12]))
                with os.fdopen(os.open(str(backup), os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), 'wb') as file:
                    file.write(before)
                    file.flush()
                    os.fsync(file.fileno())
                if backup.read_bytes() != before:
                    raise ValueError('backup')
            replace_config(after, True)
            written = True
        phase = 'service'
        if not state['enabled']:
            run('systemctl', 'enable', 'docker')
        if written or not state['active']:
            run('systemctl', 'restart' if written else 'start', 'docker', timeout=60)
        phase = 'verify'
        versions = verify()
        if read_config() != after:
            raise ValueError('drift')
        return dict(status='succeeded', backup=backup.name if backup else None, **versions)
    except Exception:
        restored = False
        if written and read_config() == after:
            if before is None:
                CONFIG.unlink()
            else:
                if backup.read_bytes() != before:
                    raise ValueError('backup')
                replace_config(before, False)
            if state['active']:
                run('systemctl', 'restart', 'docker', timeout=60)
                verify()
                restored = read_config() == before
        complete = restored and state['enabled'] and not state['packages']
        return dict(status='rolled_back' if complete else 'manual_takeover', phase=phase,
                    backup=backup.name if backup else None)


if __name__ == '__main__':
    try:
        if os.geteuid() != 0:
            raise PermissionError()
        os.umask(0o022)
        os.environ.clear()
        os.environ.update(PATH='/usr/sbin:/usr/bin:/sbin:/bin', LC_ALL='C', DEBIAN_FRONTEND='noninteractive')
        request = json.loads(sys.argv[1])
        options = request['options']
        if 'expected' in request:
            import fcntl
            with open('/run/opswharf-docker-init.lock', 'a') as lock:
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
                result = apply(options, request['expected'])
        else:
            result = snapshot(options)[0]
        print(json.dumps(result))
    except Exception:
        sys.exit(1)
