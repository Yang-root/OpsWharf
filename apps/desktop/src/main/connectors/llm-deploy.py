"""Fixed Linux LLM deployment template. Reads one JSON payload on stdin, emits one JSON line <= 32 KiB on stdout."""
import http.client
import json
import os
from pathlib import Path
import platform
import re
import shutil
import signal
import ssl
import stat
import subprocess
import sys
import threading
import time

MAX_STDOUT_BYTES = 32 * 1024
MAX_TOKEN_BYTES = 4096
ALLOWED_ENDPOINTS = {
    'docker': ('registry-1.docker.io', 443, '/v2/'),
    'huggingface': ('huggingface.co', 443, '/'),
    'https://hf-mirror.com': ('hf-mirror.com', 443, '/'),
    'modelscope': ('modelscope.cn', 443, '/'),
    'ollama': ('registry.ollama.ai', 443, '/')
}
SERVICE_RE = re.compile(r'^[a-z0-9][a-z0-9_-]{0,47}$')
GGUF_NAME_RE = re.compile(r'^[a-zA-Z0-9][a-zA-Z0-9._-]{0,199}\.gguf$')
SECRET_RE = re.compile(
    r'password|passwd|passphrase|\b(?:pwd|pass)\s*[:=]|bearer\s|token|secret|credential|auth|cookie|'
    r'private.?key|api.?key|access.?key|://\S+@|-----BEGIN|\b(?:hf_[A-Za-z0-9]{16,}|ms-[A-Za-z0-9_-]{16,}|sk-ow-[A-Za-z0-9_-]{16,})\b',
    re.I
)
OOM_RE = re.compile(r'out of memory|cuda out of memory|oomkilled|oom-killer|torch\.cuda\.OutOfMemoryError', re.I)
ERR_RE = re.compile(r'\b(?:error|failed|exception|traceback|fatal|denied|unhealthy|oom)\b', re.I)


def require(cond, code='precondition'):
    if not cond:
        raise ValueError(code)


def home_dir():
    raw = os.environ.get('HOME') or str(Path.home())
    return Path(raw).resolve()


def run_quiet(argv, timeout=60, env=None):
    """Run subprocess suppressing stdout, draining stderr in a daemon thread so timeout strictly enforces proc.kill()."""
    proc = subprocess.Popen(
        argv,
        shell=False,
        stdin=subprocess.DEVNULL,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.PIPE,
        env=env
    )
    tail = bytearray()

    def drain_stderr():
        assert proc.stderr is not None
        try:
            while True:
                chunk = proc.stderr.read(4096)
                if not chunk:
                    break
                tail.extend(chunk)
                if len(tail) > 2048:
                    del tail[:-2048]
        except Exception:
            pass

    reader = threading.Thread(target=drain_stderr, daemon=True)
    reader.start()
    try:
        code = proc.wait(timeout=max(1.0, float(timeout)))
        reader.join(timeout=2.0)
        return code, tail.decode('utf-8', errors='replace')
    except subprocess.TimeoutExpired:
        try:
            proc.kill()
            proc.wait(timeout=5.0)
        except Exception:
            pass
        reader.join(timeout=2.0)
        raise TimeoutError('subprocess timeout')
    except Exception:
        try:
            proc.kill()
            proc.wait(timeout=2.0)
        except Exception:
            pass
        reader.join(timeout=1.0)
        raise


def run_capture(argv, timeout=20, env=None, stdin_bytes=None):
    res = subprocess.run(
        argv,
        shell=False,
        input=stdin_bytes,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        timeout=timeout,
        env=env
    )
    out = res.stdout[:65536].decode('utf-8', errors='replace')
    err = res.stderr[-2048:].decode('utf-8', errors='replace')
    return res.returncode, out, err


def docker_env(extra=None):
    env = dict(os.environ)
    for key in ('DOCKER_CONTEXT', 'DOCKER_HOST', 'DOCKER_TLS_VERIFY', 'DOCKER_CERT_PATH'):
        env.pop(key, None)
    if extra:
        env.update(extra)
    return env


def docker_cmd(*args):
    return [shutil.which('docker') or 'docker', '--host', 'unix:///var/run/docker.sock', *args]


def safe_dir_path(raw, allow_create=False):
    require(isinstance(raw, str) and len(raw) > 0 and '..' not in raw, 'path')
    expanded = raw.replace('$HOME', str(home_dir()), 1) if raw.startswith('$HOME') else raw
    path = Path(expanded)
    require(path.is_absolute(), 'path')
    for parent in [path, *path.parents]:
        if parent.exists() and parent.is_symlink():
            raise ValueError('symlink')
    if allow_create:
        path.mkdir(parents=True, exist_ok=True, mode=0o750)
    if path.exists():
        st = path.lstat()
        require(stat.S_ISDIR(st.st_mode) and not stat.S_ISLNK(st.st_mode), 'path')
        if os.name == 'posix':
            require((st.st_mode & 0o002) == 0, 'permission')
        require(path.resolve() == path, 'symlink')
    return path


def service_cache_dir(cache_root_raw, service_name, allow_create=False):
    require(isinstance(service_name, str) and SERVICE_RE.match(service_name), 'service')
    home = home_dir()
    root = safe_dir_path(cache_root_raw or '$HOME/.opswharf-llm', allow_create=False)
    root_resolved = root.resolve()
    require(root_resolved == home or home in root_resolved.parents, 'cache_scope')
    if allow_create:
        root.mkdir(parents=True, exist_ok=True, mode=0o750)
    services = root / 'services'
    if allow_create:
        services.mkdir(parents=True, exist_ok=True, mode=0o750)
    target = services / service_name
    if allow_create:
        target.mkdir(parents=True, exist_ok=True, mode=0o750)
    if target.exists():
        require(not target.is_symlink() and target.resolve() == target, 'symlink')
    return root, target


def validate_offline_dir(raw, framework):
    if not raw:
        return dict(checked=False, path=None, exists=None, valid=None, reason=None)
    try:
        path = safe_dir_path(raw, allow_create=False)
        if not path.exists():
            return dict(checked=True, path=str(path), exists=False, valid=False, reason='离线目录不存在')
        if framework == 'vllm':
            cfg = path / 'config.json'
            if not cfg.exists() or cfg.is_symlink() or not cfg.is_file():
                return dict(checked=True, path=str(path), exists=True, valid=False, reason='缺少 config.json')
            return dict(checked=True, path=str(path), exists=True, valid=True, reason=None)
        ggufs = [
            p for p in sorted(path.iterdir())
            if p.is_file() and not p.is_symlink() and GGUF_NAME_RE.match(p.name)
        ]
        if not ggufs:
            return dict(checked=True, path=str(path), exists=True, valid=False, reason='离线目录缺少合法 .gguf 模型文件')
        return dict(checked=True, path=str(path), exists=True, valid=True, reason=None, gguf=ggufs[0].name)
    except ValueError as exc:
        return dict(checked=True, path=str(raw), exists=False, valid=False, reason=f'目录校验失败（{exc}）')


def validate_host_token_file(raw):
    if not raw:
        return None
    require(isinstance(raw, str) and '..' not in raw, 'token_path')
    home = home_dir()
    if raw.startswith('~/'):
        path = home / raw[2:]
    else:
        path = Path(raw)
    require(path.is_absolute(), 'token_path')
    require(not path.is_symlink(), 'token_symlink')
    for parent in path.parents:
        if parent.exists() and parent.is_symlink():
            raise ValueError('token_symlink')
    resolved = path.resolve()
    require(resolved == path, 'token_symlink')
    require(home in resolved.parents, 'token_scope')
    flags = os.O_RDONLY | getattr(os, 'O_NOFOLLOW', 0)
    fd = os.open(str(path), flags)
    try:
        info = os.fstat(fd)
        require(stat.S_ISREG(info.st_mode), 'token_type')
        require(1 <= info.st_size <= MAX_TOKEN_BYTES, 'token_size')
        if os.name == 'posix':
            require(info.st_uid == os.geteuid(), 'token_owner')
            require(stat.S_IMODE(info.st_mode) == 0o600, 'token_mode')
    finally:
        os.close(fd)
    return str(resolved)


def probe_token_file(raw):
    if not raw:
        return dict(checked=False, path=None, valid=None, reason=None)
    try:
        resolved = validate_host_token_file(raw)
        return dict(checked=True, path=resolved, valid=True, reason=None)
    except Exception as exc:
        return dict(checked=True, path=str(raw), valid=False, reason=f'Token 文件校验失败（{exc}）')


def read_os_release():
    os_id = None
    version = None
    stream = False
    path = Path('/etc/os-release')
    if path.is_file():
        for line in path.read_text(encoding='utf-8', errors='ignore').splitlines():
            if line.startswith('ID='):
                os_id = line.split('=', 1)[1].strip().strip('"')
            elif line.startswith('VERSION_ID='):
                version = line.split('=', 1)[1].strip().strip('"')
            elif line.startswith('NAME=') and 'CentOS Stream' in line:
                stream = True
    if os_id == 'centos' and stream:
        os_id = 'centos-stream'
    return os_id, version


def read_mem_available_kib():
    path = Path('/proc/meminfo')
    if not path.is_file():
        return None
    for line in path.read_text(encoding='utf-8', errors='ignore').splitlines():
        if line.startswith('MemAvailable:'):
            parts = line.split()
            if len(parts) >= 2 and parts[1].isdigit():
                return int(parts[1])
    return None


def check_port_listening(port):
    """Strictly check listening TCP ports via ss; return 'unknown' if ss is unavailable or fails."""
    ss_bin = shutil.which('ss')
    if not ss_bin:
        return 'unknown'
    code, out, _ = run_capture([ss_bin, '-H', '-ltn'], timeout=10)
    if code != 0:
        return 'unknown'
    listening = set()
    for line in out.splitlines():
        parts = line.split()
        if len(parts) >= 4:
            addr = parts[3]
            tail = addr.rsplit(':', 1)[-1]
            if tail.isdigit():
                listening.add(int(tail))
    return 'listening' if port in listening else 'not_listening'


def probe_gpu():
    smi = shutil.which('nvidia-smi')
    if not smi:
        return dict(count=0, devices=[])
    code, out, _ = run_capture([
        smi,
        '--query-gpu=index,name,driver_version,memory.total,memory.free',
        '--format=csv,noheader,nounits'
    ], timeout=10)
    if code != 0 or not out.strip():
        return dict(count=0, devices=[])
    devices = []
    for line in out.strip().splitlines():
        parts = [p.strip() for p in line.split(',')]
        if len(parts) < 5:
            continue
        try:
            devices.append(dict(
                index=int(parts[0]),
                name=parts[1][:80],
                driverVersion=parts[2] or None,
                memoryTotalMiB=int(float(parts[3])) if parts[3] else None,
                memoryFreeMiB=int(float(parts[4])) if parts[4] else None
            ))
        except ValueError:
            continue
    return dict(count=len(devices), devices=devices)


def probe_docker():
    if not shutil.which('docker'):
        return dict(cliInstalled=False, daemonVersion=None, nvidiaRuntime=False)
    env = docker_env()
    code, ver, _ = run_capture(docker_cmd('version', '--format', '{{.Server.Version}}'), timeout=10, env=env)
    daemon = ver.strip() if code == 0 and ver.strip() else None
    nvidia_rt = False
    if daemon:
        rc, info_out, _ = run_capture(docker_cmd('info', '--format', '{{json .Runtimes}}'), timeout=10, env=env)
        if rc == 0 and 'nvidia' in info_out.lower():
            nvidia_rt = True
    return dict(cliInstalled=True, daemonVersion=daemon, nvidiaRuntime=nvidia_rt)


def probe_toolkit():
    installed = bool(shutil.which('nvidia-ctk') or shutil.which('nvidia-container-runtime'))
    cdi = Path('/etc/cdi/nvidia.yaml').is_file() or Path('/var/run/cdi/nvidia.yaml').is_file()
    return dict(installed=installed, cdiConfigured=cdi)


def probe_network(source, hf_mirror=None):
    if not source or source == 'offline':
        return dict(checked=False, endpoint=None, reachable=None)
    key = hf_mirror if (source == 'huggingface' and hf_mirror in ALLOWED_ENDPOINTS) else source
    if key not in ALLOWED_ENDPOINTS:
        return dict(checked=False, endpoint=None, reachable=None)
    host, port, path = ALLOWED_ENDPOINTS[key]
    endpoint = f'https://{host}'
    try:
        ctx = ssl.create_default_context()
        conn = http.client.HTTPSConnection(host, port, timeout=5, context=ctx)
        conn.request('HEAD', path)
        resp = conn.getresponse()
        resp.read(1)
        conn.close()
        return dict(checked=True, endpoint=endpoint, reachable=(resp.status < 500))
    except Exception:
        return dict(checked=True, endpoint=endpoint, reachable=False)


def inspect_container(name):
    code, out, _ = run_capture(docker_cmd('inspect', name), timeout=10, env=docker_env())
    if code != 0 or not out.strip():
        return None
    try:
        arr = json.loads(out)
        return arr[0] if isinstance(arr, list) and arr else None
    except json.JSONDecodeError:
        return None


def verify_managed_labels(info, service_name, expected_deploy_id=None):
    if not isinstance(info, dict):
        return False
    labels = (info.get('Config') or {}).get('Labels') or {}
    if labels.get('opswharf.managed') != 'llm-deploy':
        return False
    if labels.get('opswharf.llm.service') != service_name:
        return False
    if expected_deploy_id and labels.get('opswharf.llm.deploy_id') != expected_deploy_id:
        return False
    return True


def is_container_running(info):
    if not isinstance(info, dict):
        return False
    return bool((info.get('State') or {}).get('Running') is True)


def http_json(port, method, path, body=None, api_key=None, timeout=15):
    headers = {'Host': '127.0.0.1'}
    if api_key:
        headers['Authorization'] = f'Bearer {api_key}'
    payload = None
    if body is not None:
        payload = json.dumps(body).encode('utf-8')
        headers['Content-Type'] = 'application/json'
        headers['Content-Length'] = str(len(payload))
    conn = http.client.HTTPConnection('127.0.0.1', port, timeout=timeout)
    try:
        conn.request(method, path, body=payload, headers=headers)
        resp = conn.getresponse()
        raw = resp.read(32768).decode('utf-8', errors='replace')
        data = None
        try:
            data = json.loads(raw)
        except Exception:
            data = None
        return resp.status, data
    finally:
        conn.close()


def redact_preview(text, limit=128):
    if not isinstance(text, str):
        return ''
    clean = re.sub(r'[\x00-\x08\x0b-\x1f\x7f]', '', text).strip()
    if SECRET_RE.search(clean):
        return '[已脱敏]'
    return clean[:limit]


def wait_for_ollama_ready(container_name, port, timeout_sec):
    deadline = time.monotonic() + max(5, min(60, timeout_sec))
    while time.monotonic() < deadline:
        info = inspect_container(container_name)
        if not is_container_running(info):
            raise RuntimeError('ollama_container_exited')
        try:
            st, _ = http_json(port, 'GET', '/api/version', timeout=5)
            if st == 200:
                return
        except Exception:
            pass
        time.sleep(min(1.0, max(0.2, deadline - time.monotonic())))
    raise RuntimeError('ollama_daemon_not_ready')


def check_health_once(port, expected_model, api_key=None):
    status, data = http_json(port, 'GET', '/v1/models', api_key=api_key, timeout=10)
    if status != 200 or not isinstance(data, dict):
        return dict(modelsEndpointOk=False, expectedModelPresent=False, inferenceOk=False, latencyMs=None, sampleOutputPreview=None)
    items = data.get('data') if isinstance(data.get('data'), list) else []
    model_ids = [str(item.get('id', '')) for item in items if isinstance(item, dict)]
    matched = any(mid == expected_model or mid.startswith(expected_model + ':') for mid in model_ids)
    if not matched:
        return dict(modelsEndpointOk=True, expectedModelPresent=False, inferenceOk=False, latencyMs=None, sampleOutputPreview=None)
    start = time.monotonic()
    st2, res2 = http_json(
        port,
        'POST',
        '/v1/chat/completions',
        body={
            'model': expected_model,
            'messages': [{'role': 'user', 'content': 'Reply with OK.'}],
            'max_tokens': 8,
            'temperature': 0,
            'stream': False
        },
        api_key=api_key,
        timeout=30
    )
    latency_ms = int((time.monotonic() - start) * 1000)
    if st2 != 200 or not isinstance(res2, dict):
        return dict(modelsEndpointOk=True, expectedModelPresent=True, inferenceOk=False, latencyMs=latency_ms, sampleOutputPreview=None)
    choices = res2.get('choices') if isinstance(res2.get('choices'), list) else []
    content = ''
    if choices and isinstance(choices[0], dict):
        msg = choices[0].get('message')
        if isinstance(msg, dict) and isinstance(msg.get('content'), str):
            content = msg['content']
    ok = bool(content.strip())
    return dict(
        modelsEndpointOk=True,
        expectedModelPresent=True,
        inferenceOk=ok,
        latencyMs=latency_ms,
        sampleOutputPreview=redact_preview(content, 128) if ok else None
    )


def wait_for_health(container_name, port, expected_model, timeout_sec, api_key=None):
    deadline = time.monotonic() + timeout_sec
    last = dict(containerRunning=False, modelsEndpointOk=False, expectedModelPresent=False, inferenceOk=False, latencyMs=None, sampleOutputPreview=None)
    while time.monotonic() < deadline:
        info = inspect_container(container_name)
        running = is_container_running(info)
        if not running:
            last['containerRunning'] = False
            return False, last
        try:
            res = check_health_once(port, expected_model, api_key=api_key)
            last = dict(containerRunning=True, **res)
            if res['modelsEndpointOk'] and res['expectedModelPresent'] and res['inferenceOk']:
                return True, last
        except Exception:
            last['containerRunning'] = True
        time.sleep(min(3.0, max(0.2, deadline - time.monotonic())))
    return False, last


def action_probe(spec):
    framework = spec['framework']
    port = int(spec['port'])
    os_id, os_ver = read_os_release()
    home = home_dir()
    cache_raw = spec.get('modelCacheRoot') or '$HOME/.opswharf-llm'
    cache_expanded = cache_raw.replace('$HOME', str(home), 1) if cache_raw.startswith('$HOME') else cache_raw
    cache_path = Path(cache_expanded)
    in_home = False
    try:
        resolved_cache = cache_path.resolve()
        in_home = (resolved_cache == home or home in resolved_cache.parents)
    except Exception:
        in_home = False
    disk_target = cache_path if cache_path.exists() else home
    try:
        usage = shutil.disk_usage(str(disk_target))
        free_kib = usage.free // 1024
        writable = in_home and os.access(str(disk_target), os.W_OK | os.X_OK)
    except OSError:
        free_kib = None
        writable = False
    docker_info = probe_docker()
    port_state = check_port_listening(port)
    owned = False
    service_name = spec.get('serviceName')
    if port_state == 'listening' and service_name and docker_info.get('daemonVersion'):
        cinfo = inspect_container(f'opswharf-llm-{service_name}')
        owned = verify_managed_labels(cinfo, service_name)
    offline_info = validate_offline_dir(spec.get('offlineModelDir'), framework)
    token_info = probe_token_file(spec.get('hostTokenFile'))
    return dict(
        host=dict(
            os=os_id,
            version=os_ver,
            arch=platform.machine() or None,
            kernel=platform.release() or None,
            cpuCount=os.cpu_count(),
            memoryAvailableKiB=read_mem_available_kib(),
            homeWritable=os.access(str(home), os.W_OK | os.X_OK),
            pythonVersion=platform.python_version()
        ),
        docker=docker_info,
        gpu=probe_gpu(),
        toolkit=probe_toolkit(),
        disk=dict(path=str(cache_path), freeKiB=free_kib, writable=writable),
        port=dict(port=port, state=port_state, ownedByManagedService=owned),
        network=probe_network(spec.get('modelSource'), spec.get('hfMirror')),
        offlineDir=dict(
            checked=offline_info['checked'],
            path=offline_info['path'],
            exists=offline_info['exists'],
            valid=offline_info['valid'],
            reason=offline_info['reason']
        ),
        tokenFile=token_info
    )


def prepull_vllm_weights(spec, cache_dir, token_path, timeout):
    source = spec['modelSource']
    if source == 'offline':
        return
    image = spec['image']
    model = spec['model']
    argv = docker_cmd(
        'run', '--rm',
        '--security-opt', 'no-new-privileges:true',
        '-v', f'{cache_dir}:/root/.cache'
    )
    if source == 'huggingface':
        if spec.get('hfMirror'):
            argv.extend(['-e', f'HF_ENDPOINT={spec["hfMirror"]}'])
        if token_path:
            argv.extend(['-v', f'{token_path}:/run/secrets/hf_token:ro', '-e', 'HF_TOKEN_PATH=/run/secrets/hf_token'])
        py = 'from huggingface_hub import snapshot_download; import sys; snapshot_download(repo_id=sys.argv[1], local_dir="/root/.cache/model")'
        argv.extend(['--entrypoint', 'python3', image, '-c', py, model])
    elif source == 'modelscope':
        if token_path:
            argv.extend(['-v', f'{token_path}:/run/secrets/ms_token:ro'])
            py = (
                'import pathlib, sys; '
                'from modelscope.hub.api import HubApi; '
                'from modelscope import snapshot_download; '
                'HubApi().login(pathlib.Path("/run/secrets/ms_token").read_text().strip()); '
                'snapshot_download(sys.argv[1], local_dir="/root/.cache/model")'
            )
        else:
            py = 'import sys; from modelscope import snapshot_download; snapshot_download(sys.argv[1], local_dir="/root/.cache/model")'
        argv.extend(['--entrypoint', 'python3', image, '-c', py, model])
    else:
        return
    code, err = run_quiet(argv, timeout=timeout, env=docker_env())
    if code != 0:
        raise RuntimeError('model_pull_failed:' + redact_preview(err, 160))


def prepull_ollama_modelscope(spec, service_dir, token_path, timeout):
    """Download ModelScope GGUF into service-isolated subdir using short-lived --rm container with :ro token mount."""
    ms_dir = service_dir / 'ms-gguf'
    ms_dir.mkdir(parents=True, exist_ok=True, mode=0o750)
    model = spec['model']
    argv = docker_cmd(
        'run', '--rm',
        '--security-opt', 'no-new-privileges:true',
        '-v', f'{ms_dir}:/ms_out'
    )
    if token_path:
        argv.extend(['-v', f'{token_path}:/run/secrets/ms_token:ro'])
        py = (
            'import pathlib, sys; '
            'from modelscope.hub.api import HubApi; '
            'from modelscope import snapshot_download; '
            'HubApi().login(pathlib.Path("/run/secrets/ms_token").read_text().strip()); '
            'snapshot_download(sys.argv[1], allow_patterns=["*.gguf"], local_dir="/ms_out")'
        )
    else:
        py = 'import sys; from modelscope import snapshot_download; snapshot_download(sys.argv[1], allow_patterns=["*.gguf"], local_dir="/ms_out")'
    argv.extend(['--entrypoint', 'python3', spec['image'], '-c', py, model])
    code, err = run_quiet(argv, timeout=timeout, env=docker_env())
    if code != 0:
        raise RuntimeError('ollama_modelscope_pull_failed:' + redact_preview(err, 160))
    ggufs = [
        p for p in sorted(ms_dir.iterdir())
        if p.is_file() and not p.is_symlink() and GGUF_NAME_RE.match(p.name)
    ]
    require(len(ggufs) > 0, 'modelscope_gguf_missing')
    return ms_dir, ggufs[0].name


def build_run_args(spec, deploy_id, version, service_dir, container_name):
    framework = spec['framework']
    service_name = spec['serviceName']
    port = int(spec['port'])
    bind_host = spec['bindHost']
    require(bind_host == '127.0.0.1', 'bind_host')
    params = spec.get('params') or {}
    container_port = 11434 if framework == 'ollama' else 8000

    argv = docker_cmd(
        'run', '-d',
        '--name', container_name,
        '--security-opt', 'no-new-privileges:true',
        '--label', 'opswharf.managed=llm-deploy',
        '--label', f'opswharf.llm.service={service_name}',
        '--label', f'opswharf.llm.deploy_id={deploy_id}',
        '--label', f'opswharf.llm.framework={framework}',
        '--label', f'opswharf.llm.version={version}',
        '-p', f'127.0.0.1:{port}:{container_port}'
    )

    if framework == 'ollama':
        ollama_dir = service_dir / 'ollama'
        ollama_dir.mkdir(parents=True, exist_ok=True, mode=0o750)
        argv.extend(['-v', f'{ollama_dir}:/root/.ollama'])
        if spec['accelerator'] == 'gpu':
            argv.extend(['--gpus', 'all'])
        if spec['modelSource'] == 'offline':
            offline_path = safe_dir_path(spec['offlineModelDir'], allow_create=False)
            argv.extend(['-v', f'{offline_path}:/offline:ro'])
        elif spec['modelSource'] == 'modelscope':
            ms_dir = service_dir / 'ms-gguf'
            argv.extend(['-v', f'{ms_dir}:/ms_gguf:ro'])
        if params.get('keepAlive') is not None:
            argv.extend(['-e', f'OLLAMA_KEEP_ALIVE={params["keepAlive"]}'])
        if params.get('numParallel') is not None:
            argv.extend(['-e', f'OLLAMA_NUM_PARALLEL={params["numParallel"]}'])
        argv.append(spec['image'])
        return argv

    # vLLM
    cache_dir = service_dir / 'cache'
    cache_dir.mkdir(parents=True, exist_ok=True, mode=0o750)
    shm_gib = int(params.get('shmSizeGiB') or 2)
    argv.extend([
        '--gpus', 'all',
        '--shm-size', f'{shm_gib}g',
        '-v', f'{cache_dir}:/root/.cache',
        '-e', 'VLLM_API_KEY'
    ])
    if spec['modelSource'] == 'offline':
        offline_path = safe_dir_path(spec['offlineModelDir'], allow_create=False)
        argv.extend(['-v', f'{offline_path}:/offline:ro'])
        model_arg = '/offline'
    else:
        argv.extend(['-e', 'HF_HUB_OFFLINE=1'])
        if spec['modelSource'] == 'modelscope':
            argv.extend(['-e', 'VLLM_USE_MODELSCOPE=true'])
        model_arg = '/root/.cache/model'

    argv.append(spec['image'])
    argv.extend(['--model', model_arg, '--host', '0.0.0.0', '--port', '8000', '--served-model-name', spec['servedModelName']])
    if params.get('tensorParallelSize'):
        argv.extend(['--tensor-parallel-size', str(params['tensorParallelSize'])])
    if params.get('gpuMemoryUtilization') is not None:
        argv.extend(['--gpu-memory-utilization', str(params['gpuMemoryUtilization'])])
    if params.get('maxModelLen'):
        argv.extend(['--max-model-len', str(params['maxModelLen'])])
    if params.get('dtype'):
        argv.extend(['--dtype', str(params['dtype'])])
    if params.get('quantization'):
        argv.extend(['--quantization', str(params['quantization'])])
    return argv


def prepare_ollama_model(spec, container_name, timeout, ms_gguf_name=None):
    source = spec['modelSource']
    model = spec['model']
    params = spec.get('params') or {}
    if source == 'offline' or source == 'modelscope':
        if source == 'offline':
            offline_info = validate_offline_dir(spec.get('offlineModelDir'), 'ollama')
            require(offline_info.get('valid') and offline_info.get('gguf'), 'offline_gguf')
            gguf_path = f'/offline/{offline_info["gguf"]}'
        else:
            require(ms_gguf_name and GGUF_NAME_RE.match(ms_gguf_name), 'modelscope_gguf')
            gguf_path = f'/ms_gguf/{ms_gguf_name}'
        lines = [f'FROM {gguf_path}']
        if params.get('numCtx'):
            lines.append(f'PARAMETER num_ctx {int(params["numCtx"])}')
        modelfile = ('\n'.join(lines) + '\n').encode('utf-8')
        code, _, err = run_capture(
            docker_cmd('exec', '-i', container_name, 'ollama', 'create', model, '-f', '-'),
            timeout=timeout,
            env=docker_env(),
            stdin_bytes=modelfile
        )
        if code != 0:
            raise RuntimeError('ollama_create_failed:' + redact_preview(err, 160))
        return
    target_ref = model
    if source == 'huggingface' and not model.startswith('hf.co/'):
        target_ref = f'hf.co/{model}'
    code, err = run_quiet(docker_cmd('exec', container_name, 'ollama', 'pull', target_ref), timeout=timeout, env=docker_env())
    if code != 0:
        raise RuntimeError('ollama_pull_failed:' + redact_preview(err, 160))


def cleanup_stale_prev(prev_name, service_name):
    """Safely clean up a non-running managed -prev container for the same service."""
    prev_info = inspect_container(prev_name)
    if prev_info is None:
        return
    require(verify_managed_labels(prev_info, service_name), 'conflict_prev_container')
    require(not is_container_running(prev_info), 'conflict_prev_running')
    rc_rm, _ = run_quiet(docker_cmd('rm', '-f', prev_name), timeout=15, env=docker_env())
    require(rc_rm == 0, 'cleanup_prev_failed')


def action_pull_and_start(req):
    spec = req['spec']
    deploy_id = req['deployId']
    version = int(req['version'])
    api_key = (req.get('runtimeSecret') or {}).get('vllmApiKey')
    service_name = spec['serviceName']
    container_name = f'opswharf-llm-{service_name}'
    prev_name = f'{container_name}-prev'
    timeout_sec = int(spec['startupTimeoutSec'])
    deadline = time.monotonic() + timeout_sec

    _, service_dir = service_cache_dir(spec.get('modelCacheRoot'), service_name, allow_create=True)
    token_path = validate_host_token_file(spec.get('hostTokenFile'))

    existing = inspect_container(container_name)
    if existing is not None:
        require(verify_managed_labels(existing, service_name), 'conflict_container')
    # 核对并安全清理本服务非运行态残留 -prev（兼容跨版本回滚与升级失败后二次升级，防 -prev 死锁）
    cleanup_stale_prev(prev_name, service_name)

    # 1. Pull image before touching existing container
    code, err = run_quiet(docker_cmd('pull', spec['image']), timeout=max(30, int(deadline - time.monotonic())), env=docker_env())
    if code != 0:
        return dict(status='failed', healthStatus='skipped', healthFailureConfirmed=True, phase='pull_image',
                    error='镜像拉取失败：' + redact_preview(err, 160))

    # 2. Pre-pull weights using ephemeral --rm container (isolating :ro token)
    ms_gguf_name = None
    if spec['framework'] == 'vllm' and spec['modelSource'] != 'offline':
        cache_dir = service_dir / 'cache'
        cache_dir.mkdir(parents=True, exist_ok=True, mode=0o750)
        try:
            prepull_vllm_weights(spec, cache_dir, token_path, timeout=max(30, int(deadline - time.monotonic())))
        except Exception as exc:
            return dict(status='failed', healthStatus='skipped', healthFailureConfirmed=True, phase='pull_model',
                        error='模型权重拉取失败：' + redact_preview(str(exc), 160))
    elif spec['framework'] == 'ollama' and spec['modelSource'] == 'modelscope':
        try:
            _, ms_gguf_name = prepull_ollama_modelscope(spec, service_dir, token_path, timeout=max(30, int(deadline - time.monotonic())))
        except Exception as exc:
            return dict(status='failed', healthStatus='skipped', healthFailureConfirmed=True, phase='pull_model',
                        error='Ollama ModelScope GGUF 拉取失败：' + redact_preview(str(exc), 160))

    # 3. Stop & rename previous managed container to free port & VRAM
    had_prev = False
    if existing is not None:
        run_quiet(docker_cmd('stop', container_name), timeout=30, env=docker_env())
        rc, _ = run_quiet(docker_cmd('rename', container_name, prev_name), timeout=15, env=docker_env())
        if rc != 0:
            return dict(status='manual_takeover', healthStatus='skipped', phase='switch_prev',
                        error='旧受管容器重命名失败，请人工核对容器状态')
        had_prev = True

    # 4. Start new managed container (vLLM key passed strictly via -e VLLM_API_KEY + child env, never argv)
    run_args = build_run_args(spec, deploy_id, version, service_dir, container_name)
    env_extra = {'VLLM_API_KEY': api_key} if (spec['framework'] == 'vllm' and api_key) else None
    rc, start_err = run_quiet(run_args, timeout=60, env=docker_env(env_extra))
    if rc != 0:
        run_quiet(docker_cmd('rm', '-f', container_name), timeout=15, env=docker_env())
        restored = False
        if had_prev and req.get('restorePrevOnFailure'):
            restored = restore_prev_container(prev_name, container_name)
        return dict(status='failed', healthStatus='failed', healthFailureConfirmed=True, phase='start',
                    restoredPrev=restored, error='容器启动失败：' + redact_preview(start_err, 160))

    # 5. For Ollama, wait for daemon /api/version readiness then pull/create model inside container
    if spec['framework'] == 'ollama':
        try:
            wait_for_ollama_ready(container_name, int(spec['port']), max(5, int(deadline - time.monotonic())))
            prepare_ollama_model(spec, container_name, timeout=max(30, int(deadline - time.monotonic())), ms_gguf_name=ms_gguf_name)
        except Exception as exc:
            run_quiet(docker_cmd('rm', '-f', container_name), timeout=15, env=docker_env())
            restored = False
            if had_prev and req.get('restorePrevOnFailure'):
                restored = restore_prev_container(prev_name, container_name)
            return dict(status='failed', healthStatus='failed', healthFailureConfirmed=True, phase='pull_model',
                        restoredPrev=restored, error='Ollama 模型加载失败：' + redact_preview(str(exc), 160))

    # 6. Dual health verification: /v1/models + test inference
    passed, verify_info = wait_for_health(
        container_name,
        int(spec['port']),
        spec['servedModelName'],
        max(1, int(deadline - time.monotonic())),
        api_key=api_key if spec['framework'] == 'vllm' else None
    )
    if passed:
        if had_prev:
            run_quiet(docker_cmd('rm', '-f', prev_name), timeout=15, env=docker_env())
        return dict(status='succeeded', healthStatus='passed', verified=True, verify=verify_info)

    # Health check failed deterministically -> cleanup failed container
    run_quiet(docker_cmd('rm', '-f', container_name), timeout=15, env=docker_env())
    restored = False
    if had_prev and req.get('restorePrevOnFailure'):
        restored = restore_prev_container(prev_name, container_name)
    return dict(
        status='failed',
        healthStatus='failed',
        healthFailureConfirmed=True,
        verified=False,
        verify=verify_info,
        restoredPrev=restored,
        error='健康检查未通过（/v1/models 或测试推理失败）'
    )


def restore_prev_container(prev_name, container_name):
    rc1, _ = run_quiet(docker_cmd('rename', prev_name, container_name), timeout=15, env=docker_env())
    if rc1 != 0:
        return False
    rc2, _ = run_quiet(docker_cmd('start', container_name), timeout=30, env=docker_env())
    return rc2 == 0


def action_verify(req):
    spec = req['spec']
    service_name = spec['serviceName']
    deploy_id = req.get('expectedDeployId')
    container_name = f'opswharf-llm-{service_name}'
    api_key = (req.get('runtimeSecret') or {}).get('vllmApiKey')
    info = inspect_container(container_name)
    if not verify_managed_labels(info, service_name, deploy_id):
        return dict(
            ok=False, containerRunning=False, modelsEndpointOk=False,
            expectedModelPresent=False, inferenceOk=False, latencyMs=None,
            sampleOutputPreview=None, error='未找到匹配的受管推理容器'
        )
    if not is_container_running(info):
        return dict(
            ok=False, containerRunning=False, modelsEndpointOk=False,
            expectedModelPresent=False, inferenceOk=False, latencyMs=None,
            sampleOutputPreview=None, error='受管推理容器未处于运行态'
        )
    try:
        res = check_health_once(int(spec['port']), spec['servedModelName'], api_key=api_key if spec['framework'] == 'vllm' else None)
        ok = bool(res['modelsEndpointOk'] and res['expectedModelPresent'] and res['inferenceOk'])
        return dict(ok=ok, containerRunning=True, **res)
    except Exception:
        return dict(
            ok=False, containerRunning=True, modelsEndpointOk=False,
            expectedModelPresent=False, inferenceOk=False, latencyMs=None,
            sampleOutputPreview=None, error='本地健康检查请求失败'
        )


def action_logs(req):
    spec = req['spec']
    service_name = spec['serviceName']
    deploy_id = req.get('expectedDeployId')
    tail = max(20, min(500, int(req.get('tail') or 100)))
    container_name = f'opswharf-llm-{service_name}'
    info = inspect_container(container_name)
    require(verify_managed_labels(info, service_name, deploy_id), 'container_mismatch')
    code, out, err = run_capture(docker_cmd('logs', '--tail', str(tail), container_name), timeout=15, env=docker_env())
    if code != 0:
        raise RuntimeError('logs_failed')
    combined = (out + '\n' + err).strip()
    lines = [ln for ln in combined.splitlines() if ln.strip()]
    error_lines = sum(1 for ln in lines if ERR_RE.search(ln))
    oom = any(OOM_RE.search(ln) for ln in lines)
    safe_lines = [('[已脱敏]' if SECRET_RE.search(ln) else ln) for ln in lines]
    tail_text = '\n'.join(safe_lines)[-2048:]
    return dict(lineCount=len(lines), errorLines=error_lines, oomDetected=oom, tailSummary=tail_text)


def action_stop(req):
    spec = req['spec']
    service_name = spec['serviceName']
    deploy_id = req.get('expectedDeployId')
    container_name = f'opswharf-llm-{service_name}'
    info = inspect_container(container_name)
    require(verify_managed_labels(info, service_name, deploy_id), 'container_mismatch')
    if is_container_running(info):
        rc, _ = run_quiet(docker_cmd('stop', container_name), timeout=30, env=docker_env())
        if rc != 0:
            return dict(status='manual_takeover', verified=False, portReleased=False)
    after = inspect_container(container_name)
    stopped = after is not None and not is_container_running(after)
    released = check_port_listening(int(spec['port'])) == 'not_listening'
    ok = stopped and released
    return dict(status='succeeded' if ok else 'manual_takeover', verified=ok, portReleased=released)


def other_container_uses_dir(target_dir, ignore_name):
    code, out, _ = run_capture(
        docker_cmd('ps', '-a', '--filter', 'label=opswharf.managed=llm-deploy', '--format', '{{.Names}}'),
        timeout=10,
        env=docker_env()
    )
    if code != 0:
        return True
    target_resolved = str(Path(target_dir).resolve())
    for name in [n.strip() for n in out.splitlines() if n.strip()]:
        if name == ignore_name:
            continue
        info = inspect_container(name)
        mounts = (info or {}).get('Mounts') or []
        for mount in mounts:
            src = mount.get('Source')
            if not isinstance(src, str):
                continue
            try:
                src_resolved = str(Path(src).resolve())
                if src_resolved == target_resolved or src_resolved.startswith(target_resolved + os.sep):
                    return True
            except Exception:
                return True
    return False


def action_uninstall(req):
    spec = req['spec']
    service_name = spec['serviceName']
    deploy_id = req.get('expectedDeployId')
    purge = bool(req.get('purgeWeights'))
    container_name = f'opswharf-llm-{service_name}'
    prev_name = f'{container_name}-prev'
    info = inspect_container(container_name)
    require(verify_managed_labels(info, service_name, deploy_id), 'container_mismatch')
    rc, _ = run_quiet(docker_cmd('rm', '-f', container_name), timeout=30, env=docker_env())
    if rc != 0 or inspect_container(container_name) is not None:
        return dict(status='manual_takeover', verified=False, containerRemoved=False, weightsPurged=False)

    # 同步安全清理本服务非运行态残留 -prev
    cleanup_stale_prev(prev_name, service_name)

    purged = False
    if purge:
        _, service_dir = service_cache_dir(spec.get('modelCacheRoot'), service_name, allow_create=False)
        offline_raw = spec.get('offlineModelDir')
        if offline_raw:
            offline_resolved = Path(offline_raw).resolve()
            svc_resolved = service_dir.resolve()
            require(
                svc_resolved != offline_resolved
                and offline_resolved not in svc_resolved.parents
                and svc_resolved not in offline_resolved.parents,
                'offline_dir_protected'
            )
        if service_dir.exists():
            require(not other_container_uses_dir(service_dir, container_name), 'shared_cache_in_use')
            shutil.rmtree(str(service_dir))
            purged = not service_dir.exists()
        else:
            purged = True

    return dict(status='succeeded', verified=True, containerRemoved=True, weightsPurged=purged)


def emit(payload):
    raw = json.dumps(payload, ensure_ascii=False, separators=(',', ':'))
    if len(raw.encode('utf-8')) > MAX_STDOUT_BYTES:
        if isinstance(payload, dict):
            if isinstance(payload.get('tailSummary'), str):
                payload['tailSummary'] = payload['tailSummary'][-1024:]
            if isinstance(payload.get('sampleOutputPreview'), str):
                payload['sampleOutputPreview'] = payload['sampleOutputPreview'][:64]
            raw = json.dumps(payload, ensure_ascii=False, separators=(',', ':'))
    encoded = raw.encode('utf-8')
    if len(encoded) > MAX_STDOUT_BYTES:
        raw = json.dumps(dict(status='manual_takeover', error='回执超过 32 KiB 上限'), ensure_ascii=False, separators=(',', ':'))
    sys.stdout.write(raw + '\n')
    sys.stdout.flush()


def dispatch(req):
    action = req.get('action')
    if action == 'probe':
        return action_probe(req['spec'])
    if action == 'pull_and_start':
        return action_pull_and_start(req)
    if action == 'verify':
        return action_verify(req)
    if action == 'logs':
        return action_logs(req)
    if action == 'stop':
        return action_stop(req)
    if action == 'uninstall':
        return action_uninstall(req)
    raise ValueError('unknown_action')


if __name__ == '__main__':
    if hasattr(sys.stdin, 'reconfigure'):
        sys.stdin.reconfigure(encoding='utf-8')
    if hasattr(sys.stdout, 'reconfigure'):
        sys.stdout.reconfigure(encoding='utf-8')
    if hasattr(signal, 'SIGTERM'):
        signal.signal(signal.SIGTERM, lambda *_: sys.exit(143))
    try:
        request = json.load(sys.stdin)
        require(isinstance(request, dict), 'invalid_request')
        emit(dispatch(request))
    except Exception as exc:
        emit(dict(status='failed', error=redact_preview(str(exc), 160) or 'execution_error'))
        sys.exit(1)
