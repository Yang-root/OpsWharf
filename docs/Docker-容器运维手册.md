---
title: Docker 容器运维手册
version: 1.0
env: 通用
maintainer: 平台组
conditions: Docker Engine 24.0+、Compose v2
status: active
---

## 适用范围与前提

- 适用 Docker Engine 24.0 及以上、Compose v2；命令默认在宿主机执行，容器统一用 `docker ps` 查到的 ID 或名称指代。
- 排查顺序固定为：容器状态 → 资源占用 → 日志 → 网络 → 业务验证，前一步没有结论不要跳到后一步。
- 只读排查优先；涉及 restart、stop、rm、prune、volume rm 的操作，必须人工确认后执行。

## 磁盘空间不足排查

现象：容器无法启动并报 `no space left on device`，或 `docker info` 提示磁盘空间不足。

```bash
df -h /var/lib/docker
docker system df -v
du -sh /var/lib/docker/* | sort -h
```

- 判定：`Images`、`Containers`、`Volumes` 哪一项占比最高就先查哪一项；容器 json 日志单独统计 `/var/lib/docker/containers/*/*-json.log`。
- 处置：悬空镜像用 `docker image prune`，已停止容器用 `docker container prune`，构建缓存用 `docker builder prune`。
- 删除数据卷前必须 `docker volume inspect` 确认归属，禁止直接 `rm -rf /var/lib/docker`。

## 容器频繁重启排查

现象：`docker ps` 显示 `Restarting`，或状态在 `Up` 与 `Exited` 之间反复切换。

```bash
docker ps -a --filter status=restarting
docker inspect <容器> --format '{{.State.ExitCode}} {{.State.Error}}'
docker logs --tail 200 <容器>
```

- 判定：退出码 137 多为 OOM 或 SIGKILL；退出码 1 看日志首段异常堆栈；退出码 0 但仍重启，说明 restart policy 与进程预期不符。
- 处置：修正启动命令、依赖服务或配置后 `docker restart`；连续 3 次重启仍失败，应停止自动重启并转人工。
- 禁止：用 `docker update --restart=no` 掩盖问题后不再跟进。

## 内存限制与 OOMKilled

```bash
docker stats --no-stream
docker inspect <容器> --format '{{.HostConfig.Memory}} {{.State.OOMKilled}}'
```

- 判定：`OOMKilled=true` 表示容器被内核终止，不等于应用存在内存泄漏。
- 处置：先核对 limit 是否低于真实峰值，再调整 `mem_limit`；调整后观察 10 分钟，内存持续上涨才按泄漏排查。
- 禁止：为绕过问题把内存限制直接设为不限制。

## 日志过大与日志轮转

现象：单容器 json 日志超过 1GB，磁盘持续增长。

```bash
docker inspect <容器> --format '{{.LogPath}}'
ls -lh $(docker inspect <容器> --format '{{.LogPath}}')
```

- 处置：临时清理用 `truncate -s 0 <日志路径>`，不要 `rm` 正在写入的文件；长期方案在 compose 或 daemon.json 配置 `max-size=100m`、`max-file=3`。
- 判定：轮转配置需要重建容器才生效，`docker restart` 不会应用新的 log driver 配置。

## 端口占用与服务不可访问

```bash
docker port <容器>
ss -lntp | grep <端口>
docker inspect <容器> --format '{{json .NetworkSettings.Ports}}'
```

- 判定：宿主机端口被其他进程占用时容器启动会失败或映射不生效；容器内应用监听 `127.0.0.1` 时，映射到宿主机也无法访问。
- 处置：更换宿主机端口，或调整应用监听地址为 `0.0.0.0`；不要用 `--net=host` 规避端口问题。
- 验证：从宿主机 `curl -sv http://127.0.0.1:<端口>/health` 不通时，先在容器内 `curl` 同一地址做对比。

## Compose 部署与回滚

```bash
docker compose ps
docker compose config --quiet
docker compose pull && docker compose up -d
```

- 判定：`up -d` 之后必须 `docker compose ps` 显示 `running` 或 `healthy` 才算完成；命令返回 0 不代表服务可用。
- 健康探测：连续两次探测通过才算稳定，单次成功不作为恢复依据。
- 回滚：切回上一版镜像 tag 再 `up -d`，不要用 `docker compose down -v`，该命令会删除数据卷。
- 禁止：未经确认执行 `docker compose down -v`、`docker volume rm`、`docker system prune -a`。

## 镜像拉取失败排查

现象：`ImagePullBackOff`、`pull access denied`、`TLS handshake timeout`、`manifest unknown`。

```bash
docker pull <镜像>:<tag>
docker login <仓库地址>
```

- 判定：401/403 是凭据或权限问题，超时是网络或代理问题，`manifest unknown` 是 tag 不存在或拼写错误。
- 处置：确认 tag 与仓库权限；代理配置写入 daemon.json 后需要重启 docker daemon 才生效。
- 禁止：把仓库密码写进 Dockerfile、compose 文件或命令行历史。

## 容器内 DNS 与时间异常

```bash
docker exec -it <容器> cat /etc/resolv.conf
docker exec -it <容器> getent hosts <域名>
docker exec -it <容器> date
```

- 判定：DNS 解析失败先对比宿主机 `/etc/resolv.conf` 与 daemon 的 dns 配置；容器时间与宿主机偏差超过 60 秒，会导致证书校验失败与 token 失效。
- 处置：在 compose 中显式配置 `dns` 与 `/etc/localtime` 挂载；禁止在容器内用 `date -s` 修改时间。
- 验证：`getent hosts` 有结果但应用仍解析失败时，检查应用是否使用了自带的解析器或缓存。

## 健康检查与状态判定

```bash
docker inspect <容器> --format '{{json .State.Health}}'
```

- 判定：`unhealthy` 时先看 `Health.Log` 最后 5 条输出，不要直接重启掩盖问题。
- 健康检查命令必须无副作用，禁止在 healthcheck 中写数据或触发业务操作。
- 容器状态为 `exited`、`dead`、`restarting` 时，视为异常事件，需要记录容器名、退出码与时间点。

## 安全与禁止事项

- 容器内不得存放明文凭据，环境变量中的密钥仅用于本地验证，排查记录中只保留键名。
- 禁止 `docker run --privileged`，禁止把 `/var/run/docker.sock` 挂载给业务容器。
- 删除类操作必须先确认归属，执行前记录容器 ID、项目名与操作人。
- 生产变更需两人确认，执行后保留 `docker inspect` 与日志摘要，禁止只凭命令返回码判定成功。
