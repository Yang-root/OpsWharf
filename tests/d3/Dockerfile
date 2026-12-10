# 045 D3 验收主机：Docker-in-Docker + SSH，供 OpsWharf 通过 SSH 管理目标机 Docker
FROM docker:27-dind

# openssh-server 提供 SSH 入口；docker-cli-compose 确保 compose 子命令可用
RUN apk upgrade --no-cache \
    && apk add --no-cache openssh-server bash curl docker-cli-compose \
    && ssh-keygen -A \
    && mkdir -p /var/run/sshd \
    && (grep -q '^docker:' /etc/group || addgroup -S docker) \
    && adduser -D -s /bin/bash ops \
    && echo 'ops:ops_test_pwd' | chpasswd \
    && addgroup ops docker \
    && sed -i 's/^#\?PasswordAuthentication.*/PasswordAuthentication yes/' /etc/ssh/sshd_config \
    && sed -i 's/^#\?PermitRootLogin.*/PermitRootLogin no/' /etc/ssh/sshd_config

COPY entrypoint.sh /usr/local/bin/d3-entrypoint.sh
RUN chmod 0755 /usr/local/bin/d3-entrypoint.sh

EXPOSE 22 2375
ENTRYPOINT ["/usr/local/bin/d3-entrypoint.sh"]
