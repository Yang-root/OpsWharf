"""Single-node bootstrap from a pinned, pre-staged binary. Never remove cluster data."""
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import time

SOURCE = Path('/opt/opswharf/k3s')
BINARY = Path('/usr/local/bin/k3s')
UNIT = Path('/etc/systemd/system/k3s.service')
CONFIG = Path('/etc/rancher/k3s/k3s.yaml')
SERVICE = b"""[Unit]
Description=OpsWharf single-node K3s
After=network-online.target
Wants=network-online.target
[Service]
Type=notify
ExecStart=/usr/local/bin/k3s server --write-kubeconfig-mode=600 --disable=traefik --disable=servicelb
KillMode=control-group
Delegate=yes
LimitNOFILE=1048576
TasksMax=infinity
Restart=on-failure
RestartSec=5
TimeoutStartSec=120
[Install]
WantedBy=multi-user.target
"""


def run(*args, timeout=15):
    return subprocess.run(args, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                          stderr=subprocess.DEVNULL, check=True, timeout=timeout).stdout


def digest(path):
    result = hashlib.sha256()
    with path.open('rb') as source:
        for block in iter(lambda: source.read(1048576), b''):
            result.update(block)
    return result.hexdigest()


def preflight(expected):
    if os.geteuid() != 0 or not Path('/run/systemd/system').is_dir():
        raise ValueError()
    for path in [SOURCE, *SOURCE.parents, UNIT.parent, BINARY.parent]:
        if path.is_symlink() or path.stat().st_uid != 0 or path.stat().st_mode & 0o022:
            raise ValueError()
    if not SOURCE.is_file() or digest(SOURCE) != expected or shutil.disk_usage('/var').free < 5368709120:
        raise ValueError()
    for path in [BINARY, UNIT, CONFIG.parent, Path('/var/lib/rancher/k3s'), Path('/etc/kubernetes'),
                 Path('/etc/systemd/system/k3s-agent.service'), Path('/etc/systemd/system/k3s.service.d')]:
        if path.exists() or path.is_symlink():
            raise ValueError()
    if shutil.which('k3s') or shutil.which('kubelet'):
        raise ValueError()
    if run('systemctl', 'show', 'k3s.service', '-p', 'LoadState', '--value').strip() != b'not-found':
        raise ValueError()


def ready():
    if not CONFIG.is_file() or CONFIG.stat().st_mode & 0o077:
        return False
    data = run(str(BINARY), 'kubectl', 'get', 'nodes', '-o', 'json', '--request-timeout=5s')
    nodes = json.loads(data)['items']
    return len(nodes) == 1 and any(c['type'] == 'Ready' and c['status'] == 'True'
                                   for c in nodes[0]['status']['conditions'])


def install(expected):
    binary = unit = False
    try:
        with SOURCE.open('rb') as source, BINARY.open('xb') as target:
            shutil.copyfileobj(source, target)
        if digest(BINARY) != expected:
            raise ValueError()
        binary = True
        BINARY.chmod(0o755)
        with UNIT.open('xb') as output:
            output.write(SERVICE)
        unit = True
        run('systemctl', 'daemon-reload')
        run('systemctl', 'enable', '--now', 'k3s.service', timeout=135)
        for _ in range(24):
            try:
                if ready():
                    return 'ready'
            except (subprocess.SubprocessError, ValueError, KeyError):
                pass
            time.sleep(3)
        raise ValueError()
    except Exception:
        # Stop only the exact service we installed. Preserve all generated credentials and data.
        if unit and not UNIT.is_symlink() and UNIT.read_bytes() == SERVICE and digest(BINARY) == expected:
            run('systemctl', 'disable', '--now', 'k3s.service', timeout=90)
            if run('systemctl', 'show', 'k3s.service', '-p', 'ActiveState', '--value').strip() not in (b'inactive', b'failed'):
                return 'manual'
            UNIT.unlink()
            run('systemctl', 'daemon-reload')
            unit = False
        if binary and not unit and not UNIT.exists() and not BINARY.is_symlink() and digest(BINARY) == expected:
            BINARY.unlink()
            return 'cleaned'
        return 'manual'


if __name__ == '__main__':
    os.environ.clear()
    os.environ.update(PATH='/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin', LC_ALL='C', HOME='/root')
    os.umask(0o022)
    expected, mode = sys.argv[1:]
    preflight(expected)
    print(install(expected) if mode == 'install' else 'checked')
