# 本机模拟服务器

在自己电脑的 Docker 里跑一整套自建中继（Logto、中继、frps、Caddy），用来在买服务器之前测试，或者改完代码后联调。和正式部署用的是同一份 `docker-compose.yml`，区别只有三点：

- 域名用 [sslip.io](https://sslip.io)：`relay.192-168-5-8.sslip.io` 会解析成 `192.168.5.8`，不需要自己配 DNS。同一 Wi-Fi 下的手机也能访问。
- 证书由 Caddy 自己的本地 CA 签发，所以要先让电脑和手机信任这个 CA（见下文）。
- Logto 管理后台在 `https://admin.<你的IP>.sslip.io`，电脑和同一 Wi-Fi 下的手机都能打开。

## 启动

```sh
infra/relay-node/deploy/local/up.sh
```

脚本会用本机的局域网 IP 生成域名，然后构建并启动容器，最后导出 `caddy-root.crt`。

换了 Wi-Fi、IP 变了，就重新跑一次。Logto 的用户和应用都会保留，本地 CA 也不变，不用重新信任。但 API 资源的标识符不能修改，要在后台新建一个，标识符填新的 `https://relay.<新IP>.sslip.io`，再删掉旧的。下面 T3 Code 用的三个变量也要换成新地址。

开着代理软件（Shadowrocket、Clash 等）时，要给 `sslip.io` 加一条直连规则（如 `DOMAIN-SUFFIX,sslip.io,DIRECT`）。否则请求会被送到远端代理节点，访问不到你的局域网，表现为连接被重置或证书握手失败。如果代理用的是 fake-ip 模式，光加直连规则还不够，还要让它返回真实 IP。Shadowrocket 在 `[General]` 里加 `always-real-ip = *.sslip.io`，Clash 是 `fake-ip-filter` 里加 `+.sslip.io`。

## 第一次启动后配置 Logto

打开 `https://admin.<你的IP>.sslip.io`，按正式部署 README 第 4 节操作：

1. 注册管理员。
2. 添加 API 资源，标识符填 `https://relay.<你的IP>.sslip.io`。
3. 添加 Native 应用，重定向 URI 填 `http://127.0.0.1:34338/callback` 和 `budingcode://oauth/callback`。
4. 在「用户管理」里建一个测试用户。

管理后台用的是 HTTPS，并且会从 `https://auth.…` 读数据，所以打开后台的设备要先信任本地 CA，否则会报证书错误或者页面空白。

管理后台在局域网内也能打开。注册好管理员后，后台需要登录才能用。

## 信任本地 CA

**Mac：**

```sh
security add-trusted-cert -r trustRoot -k ~/Library/Keychains/login.keychain-db infra/relay-node/deploy/local/caddy-root.crt
```

浏览器和 T3 Code 的界面从此信任它。命令行和桌面端主进程用的是 Node，Node 不读钥匙串，还要设置：

```sh
export NODE_EXTRA_CA_CERTS="$PWD/infra/relay-node/deploy/local/caddy-root.crt"
```

桌面端是从访达启动的，拿不到终端里的变量。先执行 `launchctl setenv NODE_EXTRA_CA_CERTS <上面的路径>`，再打开 App。

**iPhone：** 用 Safari 打开 `http://ca.<你的IP>.sslip.io`（必须是 Safari），允许下载描述文件。然后在「设置」顶部点「已下载描述文件」安装，再到「设置 → 通用 → 关于本机 → 证书信任设置」里打开它。

## 让 T3 Code 用模拟服务器

```sh
T3CODE_RELAY_URL=https://relay.<你的IP>.sslip.io
T3CODE_OIDC_ISSUER=https://auth.<你的IP>.sslip.io/oidc
T3CODE_OIDC_CLIENT_ID=<Native 应用的 ID>
```

用法和正式服务器完全一样。不想动真实数据时，命令行可以加 `--base-dir` 指向一个临时目录：

```sh
t3 connect link --base-dir /tmp/t3-test
t3 serve --base-dir /tmp/t3-test --port 13773
t3 connect status --base-dir /tmp/t3-test
```

## 停止和清理

```sh
cd infra/relay-node/deploy
docker compose -p t3relay-local --env-file local/local.env -f docker-compose.yml down      # 停止，数据保留
docker compose -p t3relay-local --env-file local/local.env -f docker-compose.yml down -v   # 连数据一起删
```

删掉数据后，Logto 要重新配置，`caddy-root.crt` 也会换新，需要重新信任。

## dev 数据目录里的中继关联

`vp run dev` 的数据目录是 `~/.t3/dev`，不在仓库里，所有分支共用。在本分支里关联过自建中继后，`~/.t3/dev/secrets/cloud-*`、`dpop-proof-*` 和 `~/.t3/dev/frpc/` 会记住这次关联。切到不支持 frp 的分支（比如上游 main）再跑 dev，服务端会把 frp 令牌当成 Cloudflare 隧道令牌去启动 cloudflared，结果 Relay client 以 exit 255 不停崩溃重启，agent 活动推送也会超时。

最后一次关联留下的文件存在 `data/t3-dev-link/` 里。回到本分支继续开发时，拷回去：

```sh
cp -R infra/relay-node/deploy/local/data/t3-dev-link/secrets/. ~/.t3/dev/secrets/
cp -R infra/relay-node/deploy/local/data/t3-dev-link/frpc ~/.t3/dev/
```

离开本分支前，先停掉 dev，把最新的关联存回来，再从 `~/.t3/dev` 里移除：

```sh
rm -rf infra/relay-node/deploy/local/data/t3-dev-link && mkdir -p infra/relay-node/deploy/local/data/t3-dev-link/secrets
mv ~/.t3/dev/secrets/cloud-* ~/.t3/dev/secrets/dpop-proof-* infra/relay-node/deploy/local/data/t3-dev-link/secrets/
mv ~/.t3/dev/frpc infra/relay-node/deploy/local/data/t3-dev-link/
```

`data/t3-dev-link/` 是被忽略的目录，更新后要用 `git add -f` 提交。
