#!/bin/sh
set -eu

mkdir -p /var/run/sshd /var/log

# Docker Desktop / WSL2 上嵌套 overlay2 不稳定，验收环境固定用 vfs
dockerd \
  --host=unix:///var/run/docker.sock \
  --storage-driver=vfs \
  >/var/log/dockerd.log 2>&1 &
dockerd_pid=$!

cleanup() {
  kill "$dockerd_pid" 2>/dev/null || true
}
trap cleanup TERM INT

# 等待 daemon 可用；最多 60 秒
for _ in $(seq 1 60); do
  if docker info >/dev/null 2>&1; then
    break
  fi
  sleep 1
done

if ! docker info >/dev/null 2>&1; then
  echo 'dockerd 启动失败：'
  cat /var/log/dockerd.log
  exit 1
fi

# 从当前 rootfs 导入一个本地基础镜像，避免 DinD 依赖外网 Registry
if ! docker image inspect d3/busybox:local >/dev/null 2>&1; then
  root=/tmp/d3-rootfs
  rm -rf "$root"
  mkdir -p "$root/bin" "$root/lib"
  cp /bin/busybox "$root/bin/busybox"
  for applet in sh sleep date cat; do ln -s busybox "$root/bin/$applet"; done
  cp -L /lib/ld-musl-*.so.1 "$root/lib/" 2>/dev/null || true
  cp -L /lib/libc.musl-*.so.1 "$root/lib/" 2>/dev/null || true
  tar -C "$root" -c . | docker import - d3/busybox:local
fi

# 预置一个 Compose 项目与常驻容器，覆盖 P1–P4 的浏览、日志与 restart
if [ -z "$(docker ps -aq --filter name=d3-seed-api-1)" ]; then
  mkdir -p /opt/d3-seed
  cat >/opt/d3-seed/compose.yaml <<'YAML'
services:
  api:
    image: d3/busybox:local
    pull_policy: never
    command: ["/bin/sh", "-c", "while true; do echo \"d3-api heartbeat $(date +%s)\"; sleep 2; done"]
  worker:
    image: d3/busybox:local
    pull_policy: never
    command: ["/bin/sh", "-c", "while true; do echo \"d3-worker heartbeat $(date +%s)\"; sleep 3; done"]
YAML
  docker compose -p d3-seed -f /opt/d3-seed/compose.yaml up -d || true
fi

exec /usr/sbin/sshd -D -e
