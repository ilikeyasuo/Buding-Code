# 自建中继部署

一台服务器上跑五个容器：

| 容器       | 作用                                       |
| ---------- | ------------------------------------------ |
| `postgres` | 中继和 Logto 的数据库                      |
| `logto`    | 账号系统（注册、登录、多用户）             |
| `relay`    | 中继 API：登录换票、环境绑定、分配隧道地址 |
| `frps`     | 隧道入口，电脑上的 frpc 连到这里           |
| `caddy`    | HTTPS，自动申请证书                        |

电脑和手机优先直连（局域网或 Tailscale），连不上时才走服务器上的隧道。

## 1. DNS

把下面三条记录都解析到服务器 IP：

- `relay.example.com`：中继
- `auth.example.com`：登录页
- `*.t.example.com`：隧道。必须是泛解析，每台电脑会分到一个 `t3-xxxx.t.example.com`

证书由 Caddy 按需申请，不需要配置 DNS 服务商的 API 密钥。

## 2. 端口

在防火墙或安全组里放行 `80`、`443`（TCP 和 UDP）和 `7000`（frpc 连接用）。

## 3. 启动

```sh
cd infra/relay-node/deploy
cp .env.example .env   # 填好域名、邮箱、数据库密码
docker compose up -d --build
```

第一次构建镜像需要几分钟。

## 4. 配置 Logto

Logto 管理后台只监听服务器本机，需要先用 SSH 转发：

```sh
ssh -L 3002:127.0.0.1:3002 你的服务器
```

然后在本机浏览器打开 `http://localhost:3002`：

1. **创建管理员账号。** 第一个注册的人就是管理员，所以部署完立刻去注册。
2. **添加 API 资源。** 位置是「API 资源 → 创建 API 资源」。标识符必须和中继地址一字不差，例如 `https://relay.example.com`：不带路径，末尾不加斜杠。中继只接受发给这个标识符的令牌。
3. **添加应用。** 位置是「应用 → 创建应用 → Native app」，名字随便取，比如 T3 Code。命令行、桌面端和手机端共用这一个应用：
   - 重定向 URI 填下面几条（每行一条）：
     - `http://127.0.0.1:34338/callback`：命令行 `t3 connect` 和桌面端
     - `budingcode://oauth/callback`：手机端（见下面「手机（iOS）」）
   - 保存后记下**应用 ID**
4. **开放注册（可选）。** 想让别人也能注册，在「登录体验」里打开注册；只给自己用就关掉。

## 5. 让 T3 Code 用这个中继

需要三个变量：

```sh
T3CODE_RELAY_URL=https://relay.example.com
T3CODE_OIDC_ISSUER=https://auth.example.com/oidc
T3CODE_OIDC_CLIENT_ID=<第 4 节第 3 步记下的应用 ID>
```

把它们写进仓库根目录的 `.env`。打包桌面端和手机端时会把它们写死进程序；只用命令行时，也可以在终端里临时设置这三个环境变量。

### 电脑

打包好的桌面端：在侧边栏点「登录」，浏览器会打开 Logto 登录页，登录后回到 T3 Code。

只用命令行：

```sh
t3 connect
```

登录后这台电脑就绑定到你的账号。电脑会自动下载 frpc，并连到 `relay.example.com:7000`，然后得到一个公网地址 `https://t3-xxxx.t.example.com`。

在国内从 GitHub 下载 frpc 可能很慢。可以自己下载 [frp 0.65.0](https://github.com/fatedier/frp/releases/tag/v0.65.0) 的 frpc，然后用 `T3CODE_FRPC_PATH=/path/to/frpc` 指定它。

### 手机（iOS）

用自己的 Apple ID 免费签名（个人团队，每 7 天要重新安装一次）。Xcode 的版本要能支持手机的 iOS 版本，太旧会提示开发者磁盘镜像挂载失败。

准备工作只做一次：

1. 在 Xcode 的「Settings → Accounts」里登录 Apple ID。选中你的 Personal Team，点「Manage Certificates…」，再点「+ → Apple Development」生成证书。
2. 查出团队 ID（10 位字母数字），就是下面这条命令输出里 `OU=` 后面那一串：
   ```sh
   security find-certificate -c "Apple Development" -p | openssl x509 -noout -subject
   ```
3. 连接 iPhone，打开它的开发者模式。用数据线连一次即可；iOS 17 以上也可以在 Xcode 的「Window → Devices and Simulators」里无线配对。然后用 `xcrun devicectl list devices` 查出手机的标识符。

然后在仓库里运行。第 5 节的三个变量也要已经写在 `.env` 里：

```sh
cd apps/mobile
export APP_VARIANT=production \
  T3CODE_IOS_PERSONAL_TEAM=1 \
  T3CODE_IOS_PERSONAL_TEAM_ID=你的团队ID \
  T3CODE_IOS_PERSONAL_TEAM_BUNDLE_ID=com.你的名字.t3code \
  T3CODE_MOBILE_SCHEME=budingcode
npx expo prebuild --clean --platform ios
xcodebuild -workspace ios/T3Code.xcworkspace -scheme T3Code -configuration Release \
  -destination id=手机标识符 -derivedDataPath ios/build \
  -allowProvisioningUpdates -allowProvisioningDeviceRegistration build
xcrun devicectl device install app --device 手机标识符 ios/build/Build/Products/Release-iphoneos/T3Code.app
```

这里不用 `vp run ios:release`。原因是工程里一旦写了团队 ID，`expo run:ios` 就不再让 Xcode 自动生成描述文件，签名会失败。

这样装上的是不依赖电脑运行的正式版。它用自己的包名和 `budingcode://` 链接，可以和官方 App 同时安装；登录重定向是 `budingcode://oauth/callback`。装好后打开 App，在「设置 → T3 账户」里登录。

个人团队签名没有推送通知和 Apple 登录，其余功能都能用。

手机和电脑在同一局域网或 Tailscale 里时会直连，不经过服务器。也可以不登录，直接用 `t3 pair` 生成的配对链接连接。

## 安全说明

- frps 没有全局密码。每条隧道各有一个密钥，frps 每次登录、建代理、心跳都会问中继，所以吊销隧道最多 30 秒就会把 frpc 踢下线。
- 每台电脑只能使用中继分配给它的子域名，不能用 TCP 代理、自定义域名或路径路由。
- Caddy 只为中继里真实存在的隧道申请证书，别人随便访问一个子域名不会消耗证书额度。

## 运维

```sh
docker compose logs -f relay frps   # 查看日志
docker compose pull && docker compose up -d --build   # 升级
```

备份时，需要备份 `postgres-data` 和 `relay-data` 两个卷。`relay-data` 里有中继的签名密钥，丢失后所有设备都要重新登录。
