# localmcp.net 国内访问排查与多线路方案

本文记录 `localmcp.net` 与隧道子域名（`mcp-*.localmcp.net`）在国内访问失败的只读排查证据、根因定性，以及按既有资产优先排序的可落地方案。**涉及购买域名、修改线上 DNS、调整 Cloudflare 安全/TLS 开关或改动稳定热备隧道 `localmcp-4060-stable` 的操作，均须用户拍板后再执行。**

---

## 1. 现状与根因定性

### 1.1 用户实测现象
- 全国 334 个检测点中 135 个访问失败。
- `localmcp.net` 解析至两个 Cloudflare Free Anycast IP：`104.21.16.1`（国内可达但 1–2 秒较慢）与 `104.21.32.1`（国内连接后下载超时 10 秒失败，失败点几乎全落在 `104.21.32.1`）。
- 境外访问正常。

### 1.2 Cloudflare 与源站只读审计（2026-12-22）
- **Zone**：`localmcp.net`（ID `23b8229f5836bf8dc0d8a10a89b164a4`），**Free Website** 套餐，`status: active`，NS 为 `elaine.ns.cloudflare.com` / `gordon.ns.cloudflare.com`（原注册商 Xin Net）。
- **DNS 记录（13 条，HTTP/HTTPS 记录全部开启橙云 `proxied: true`）**：
  - `localmcp.net` / `www.localmcp.net` / `*.localmcp.net`：`A -> 85.189.45.79`、`AAAA -> 2001:df1:7880:6::409`（`proxied: true`）
  - `dl.localmcp.net`：`CNAME -> public.r2.dev`（R2 桶 `localmcp-releases`，`proxied: true`）
  - `mcp-4060-29bh.localmcp.net`：`CNAME -> 0f17e43e-8c95-4949-a4ab-586592a304d6.cfargotunnel.com`（隧道 `mcp-local-control`，`proxied: true`）
  - `mcp-4060-cli.localmcp.net`：`CNAME -> ceb2ee59-4fca-4221-96ae-7dd5757b9c9d.cfargotunnel.com`（`proxied: true`）
  - `mcp-4060-stable.localmcp.net`：`CNAME -> b74ab42e-ad92-4fbb-8797-fb59c0ccc327.cfargotunnel.com`（**稳定热备，严禁改动**）
- **Zone 关键设置**：`ssl: full`、`ech: on`、`http3: on`、`ipv6: on`、`tls_1_3: on`、`min_tls_version: 1.0`、Universal SSL CA 为 `lets_encrypt`。
- **Cloudflare for SaaS（`custom_hostnames`）**：未开通（API 返回 `403 [1404] No quota has been allocated`），因此当前**不能**直接使用 CNAME 优选域名接入。
- **隧道落点**：深圳出口（`14.127.6.188` / `14.127.7.51`）的 `cloudflared` 连接均落在美西 `lax13` / `lax12` / `lax08` / `sjc01` / `sjc05` / `sjc07` / `sjc11`，进一步放大国内用户的端到端往返延迟。
- **香港源站 `85.189.45.79`（`quietphoenix-hk`，AS139659 LUCIDACLOUD）**：
  - Nginx 已存在 `localmcp.net` 与 `www.localmcp.net` 站点配置（`/www/server/panel/vhost/nginx/localmcp.net.conf`），并已运行 `frps`（`bindPort=57001` TLS、`vhostHTTPPort=40800`、`vhostHTTPSPort=40443`、`28787` 供 `mcp-win.quietphoenix.top` 使用）。
  - **关键风险提醒**：源站 `/www/server/panel/vhost/cert/localmcp.net/fullchain.pem` 当前是 **Cloudflare Origin CA 证书**（`notAfter=Dec 5 11:22:00 2041 GMT`），浏览器不信任该根证书；直连 `85.189.45.79` 会触发 `SEC_E_UNTRUSTED_ROOT`。**切换灰云直连前必须先为 `localmcp.net` 签发 Let's Encrypt / ZeroSSL 等公信证书。**
- **既有备用域名资产 `quietphoenix.top`**：
  - `quietphoenix.top` / `www.quietphoenix.top` / `*.quietphoenix.top`：`A -> 85.189.45.79`（**灰云直连 HK**）。
  - `dl-cn.localmcp.quietphoenix.top`：`CNAME -> dl-cn.localmcp.quietphoenix.top.eo.dnse2.com`（已接入**腾讯云 EdgeOne**）。
  - `_esaauth.quietphoenix.top`：已存在**阿里云 ESA** 验证 TXT。
  - `mcp-win.quietphoenix.top` / `mcp-mac.quietphoenix.top` / `mcp.quietphoenix.top`：`CNAME -> cfargotunnel.com`（橙云）。

### 1.3 国内与境外多点实测证据（Globalping 公开 API）
- `localmcp.net`（CF Free Anycast，ID `2TU8qWyRfGRY6XxIV00021jHS`）：
  - CN 13/15 在 10s 内返回 `200`（总耗时 `570–3241ms`，TLS `177–321ms`）；
  - 2 个失败节点均为 **TCP 连接超时 15s**：北京 ASN 37963（`104.21.16.1`，`15001ms`）、西安 ASN 134768（`104.21.32.1`，`15000ms`）；
  - 香港 `89ms`（TLS `9ms`），美国 Buffalo `207ms`（TLS `35ms`）。
- `mcp-4060-29bh.localmcp.net`（CF Tunnel，ID `2II6nGdXCjhScCuSJ00021jHT`）：
  - CN 9/10 返回 `200`（总耗时 `964–1984ms`，TLS `193–491ms`）；
  - 上海 ASN 17621 在 `104.21.16.1` 上 TLS 耗时 `6138ms` 后于 `14999ms` TTFB 超时；
  - 香港 `1099ms`、美国 `553ms`。
- `www.quietphoenix.top`（HK 直连 `85.189.45.79`，ID `2O8UrWg1v7CLFk0gS00021jHT`）：
  - **CN 10/10 全部返回 `200`**，TLS 仅 `18–101ms`（中位约 `56ms`），总耗时大多 `174–708ms`（广州 `174ms`、上海 `307ms`、杭州 `317ms`、北京 `368ms`；仅十堰 1 例 `5321ms`）；
  - 香港 `52ms`、美国洛杉矶 `504ms`。
- `dl-cn.localmcp.quietphoenix.top`（腾讯云 EdgeOne，ID `2VKiElvh6rSjcaEPR00021jHT`）：
  - **CN 10/10 全部返回 `200`**，TLS 仅 `23–75ms`（中位约 `30ms`）。
- **ICMP Ping 对比（CN 10 节点）**：
  - `104.21.32.1`（ID `26C5fTgZjDTZrvbpo00021jHT`）：`169–236ms`，0% 丢包
  - `104.21.16.1`（ID `2u9A7xvleifvn5tHA00021jHU`）：`196–299ms`，0% 丢包
  - `85.189.45.79`（ID `2fuUKLd9W71yGCUVD00021jHU`）：**`13.3–53.0ms`**（比 CF 快 5–15 倍；杭州 ASN 37963 单轮 25% ICMP 丢包但 HTTPS `200` 仅 `317ms`）

### 1.4 结论
**并非 `localmcp.net` 域名本身被针对性封禁**，而是 **Cloudflare Free 共享 Anycast IP 段（`104.21.16.1` / `104.21.32.1`）在国内运营商网络下存在高延迟、TCP/TTFB 超时与线路干扰**，且叠加了两个放大因素：
1. `localmcp.net` 开启了 `ech: on` 与 `http3: on`，在国内部分宽带/移动端更容易出现 TLS 握手慢或 QUIC 丢包卡死。
2. 深圳端 `cloudflared` 隧道回源绕道美西（`LAX`/`SJC`），单请求多出 300–600ms 跨境绕路。

---

## 2. 可落地方案（按既有资产优先排序）

| 优先级 | 方案 | 费用/新增资产 | 改动面 | 对现有用户连接地址影响 | 优点 / 风险与前提 |
|---|---|---|---|---|---|
| **P0（需拍板）** | **官网/静态资源走香港源站灰云直连，同时签发公信证书**（`localmcp.net` / `www.localmcp.net` 关橙云，先替换 Cloudflare Origin CA 证书为 Let's Encrypt） | **0 元**（复用现有 HK `85.189.45.79`） | 仅 HK Nginx 换证书 + CF DNS 切灰云 | **无变化**（仍为 `https://localmcp.net`） | 国内延迟从 `570–3241ms` 降至 `174–708ms`、10/10 可达；暴露源站 IP（可配合防火墙限流与 Fail2Ban）。 |
| **P1（需拍板）** | **关闭 CF Zone 的 `ech` 与（按需验证）`http3`** | **0 元** | 仅 CF Zone 两个开关，1 分钟回滚 | **无变化** | 零代码成本降低国内 TLS/QUIC 干扰；不解决 `104.21.32.1` Anycast 绕美西慢的问题。 |
| **P1（需拍板）** | **官网与安装包分发复用腾讯云 EdgeOne / 阿里云 ESA**（`dl-cn.localmcp.quietphoenix.top` 已在线） | **0 元起**（复用既有 EdgeOne / ESA） | CDN 控制台加源站与缓存规则 | 下载镜像已支持双源；官网可增加 `cn.localmcp.net` 或备用域名 | 国内 TLS 仅 `23–75ms`；注意静态资源与动态 API 区分，且主域直连备案/境外加速限制。 |
| **P2（已落地代码，待配 DNS）** | **备用域名双线路 + 客户端自动故障切换**（主地址保留 `mcp-*.localmcp.net`，备用地址支持 `PUBLIC_MCP_BACKUP_URLS` 与 `localmcp://` 多源） | **0 元**（复用 `quietphoenix.top` 子域名如 `mcp-cn.quietphoenix.top`） | 本分支已实现配置、链接生成、Origin 放行与客户端自动切线 | **兼容旧地址**（主地址不变，仅新增可选备用地址） | 主线超时/502–504 自动切备线；401/403 鉴权错误不误切。 |
| **P2（需拍板）** | **香港中转反代 / 自建 FRP 隧道接入 `*.quietphoenix.top`**（复用现有 `frps` + Nginx） | **0 元**（复用现有 HK `frps`） | 客户端切换 `frp_custom` 或新增 `mcp-*-cn.quietphoenix.top` 指向 HK | 若只作备用线则**无影响**；若替换 `mcp-*.localmcp.net` 需更新客户端连接配置 | 深圳 -> 香港 RTT ~16ms，彻底告别美西 `LAX/SJC` 绕路与 CF Free Anycast；须先确保 HK 证书与带宽充足，**不得动 `mcp-4060-stable`**。 |
| **P3（需拍板）** | **Cloudflare for SaaS（CNAME 接入）+ 优选域名 / 优选 IP** | **0 元/100 个域名**（需绑定支付方式开通额度） | 开通 SaaS + 回退源 + 维护优选 CNAME | 若用备用域名则无影响；若切主域需改 DNS | 当前账户 `custom_hostnames` 额度为 0（403 `[1404]`），且免费优选 IP 易失效/被封、长连接 SSE 稳定性一般，维护成本高于 HK 直连。 |
| **P4（需拍板）** | **新购国内备用域名（及可选 ICP 备案后接国内 CDN/云厂商）** | 域名年费 ~60–100 元 + 备案周期 1–3 周 | 购买、备案、DNS、证书、推广 | 新增地址，旧地址长期并行过渡 | 合规性与国内稳定性最高，但周期最长；建议仅在业务规模扩大且确定长期面向国内大众分发时推进。 |

### 推荐执行顺序（待用户拍板）
1. **立刻生效（零成本）**：在 `quietphoenix-hk` 为 `localmcp.net` / `www.localmcp.net` 申请并替换公信证书（如 Let's Encrypt），验证 `-k` 去掉后直连 `200` 正常，再把 `localmcp.net` / `www.localmcp.net` 切灰云直连 HK，同时关闭 CF Zone 的 `ech`（可选关闭 `http3` 做 A/B 复测）。
2. **隧道国内快线（不碰 `mcp-4060-stable`）**：在 `quietphoenix-hk` 上为非稳定热备节点新增 `frps` 备用域名（如 `mcp-cn.quietphoenix.top`），配合本分支已落地的 `PUBLIC_MCP_BACKUP_URLS` 作为双线路并行运行，用全国检测点复测后再决定是否推广为默认国内推荐。
3. **长期**：若需要完全摆脱 `quietphoenix.top` 个人主域依赖，再评估购买独立备用域名并走 ICP 备案。

---

## 3. 无感直连（P2P 打洞）主线：服务端 Mesh 互联 + 文件下载传输

本节与第 2 节的“公网 HTTPS 域名线路”分工明确、互补协同：
- **云端 AI（ChatGPT / Gemini / Claude 网页端与移动端）接入**：**始终走公网 HTTPS 域名线路**（依赖第 2 节的 HK 直连、关 `ech`、备用域名、`frps`），不指望 P2P——云端模型服务端无法直接对用户内网 NAT 打洞。
- **无感直连（P2P 打洞）统一聚焦两处，合并为同一条演进主线**：
  1. **服务端之间互联（Mesh 设备互联不绕 Cloudflare）**
  2. **文件下载传输（临时文件分享 `/f/<token>` + 工作台文件下载 `/remote/chat`）**
- **产品零配置原则（用户无感）**：
  - 默认走现有隧道零配置立即可用；隧道失败或高延迟（如 RTT `>= 250ms`）时自动静默尝试直连打洞，成功后无缝切流，直连中断时无感回退隧道。
  - **信令严格复用现有隧道与账号/配对令牌体系**：不要求用户自建信令服务器、不暴露 STUN/ICE/端口配置表单；界面仅显示当前连接状态（如 `LAN` / `P2P` / `云端中继` + RTT）。

### 3.1 与现有 Mesh 隧道转发的关系与本次补齐
- **已有能力（`src/peers/transport.js` + `src/peers/mcp-gateway.js`）**：
  - 已内置 4 层 Happy Eyeballs 传输引擎（`lan` → `ipv6` → `p2p_udp` → `relay`）与双向 HMAC 鉴权；跨设备工具调用与 `/api/peers/<id>/ui/*` 转发优先走 `PeerTransportManager` 活跃直连链路，直连不可用时自动走 `relay` 隧道。
  - 信令直接复用已认证的现有隧道 WebSocket（`candidates_sync` / `ipv6_punch_req` / `udp_punch_req`），并通过 `peer_link_state` 事件向界面仅推送连接状态与 RTT。
- **本次排查发现的国内实测卡点与已落地修复**：
  1. **国内默认 STUN 失效**：实测原默认国内 STUN `stun.miwifi.com:3478` 超时（`2016–2521ms` 失败），`stun.qq.com:3478` / `stun.hitv.com:3478` / `stun.douyucdn.cn:18000` 均超时，`stun.l.google.com:19302` 在国内直连被屏蔽，导致 NAT 映射与锥型/对称型检测在无代理国内环境失败。现已实测验证并切换为 **`stun.chat.bilibili.com:3478`（复测 `50–69ms` 稳定返回真实国内出口 IP `14.127.7.51`）+ `stun.cdnbye.com:3478`（间歇可达，前轮 `349ms`、复测超时，仅作并行备份）+ `stun.cloudflare.com:3478` + `stun.l.google.com:19302`** 并行探测。注：本机开启代理/TUN 分流时，境外 STUN 可能返回代理出口 IP（如 `85.189.45.79`）而非直连出口 IP，排障时需留意分流规则。
  2. **高延迟隧道不重触发打洞**：原先首次 `p2p_udp` 打洞若因临时丢包/STUN 抖动失败，之后长期停留在慢 `relay` 上，`_ensureDirectProbeTimer` 仅重试 LAN。现已在 `PeerTransportManager` 新增 `highLatencyDirectTriggerMs`（默认 `250ms`）与 `directUpgradeCooldownMs`（默认 `60s`）：当 `relay` 延迟 `>= 250ms` 或周期探活触发且冷却已过时，自动清理旧签名与过期 STUN 缓存，静默重新发起 IPv6 / `p2p_udp` 打洞升级。
  3. **主隧道不可达时信令自救**：`PeerTransportManager`、`peerStore` 与 `PeerMcpGateway` 现支持 `backupRelayUrls` / `backupHttpUrls`（来自 `PUBLIC_MCP_BACKUP_URLS`）。主 Cloudflare 隧道超时时，信令自动切备用域名建链并随即完成直连打洞。

### 3.2 与现有 WebRTC 文件分享（`/f/<token>`）及工作台下载的关系
- **公开临时文件分享 `/f/<token>`（`src/core/file-share-p2p.js` + `src/ui/public/file-share-transport.js`）**：
  - 已有完整的三层传输：`LAN 直连 HTTP Range` → `WebRTC RTCDataChannel（64 KB 分块 + bufferedAmountLowThreshold 背压 + 字节偏移断点续传 + SHA-256 校验）` → `隧道 HTTP Range 无缝续传回退`。
  - **本次修复的国内短板**：下发给浏览器的 `DEFAULT_BROWSER_ICE_SERVERS`（`src/ui/webrtc/peer-session.js`）原先仅含 `stun.l.google.com` 与 `stun.cloudflare.com`，无任何国内 STUN；服务端 `IceAgent`（`src/ui/webrtc/stun-ice.js`）原串行解析 DNS 且包含失效的 `stun.miwifi.com`。本次同步补齐国内可达 STUN 并改为并发 DNS 解析，浏览器与服务端无需任何配置即可在国内正常收集 `srflx` 候选完成打洞。
- **工作台文件下载 `/remote/chat`（`src/ui/public/app.js` + `src/ui/api.js`）**：
  - 既有 `/remote/chat` 通过已认证 WS 自动静默协商 WebRTC DataChannel（`liveP2p`），图片预览已走 `p2pMediaFetch`；本次新增两项零配置补强：
    1. **高延迟自动触发直连**：当隧道 WS RTT `>= 250ms` 且未处于 P2P 状态时，在 15s 冷却保护下自动触发 `scheduleWebRtcUpgrade`，无须用户手动切换。
    2. **工作台下载优先走已建立的 P2P 通道**：点击工作台文件下载按钮（`data-p2p-file-download="1"`）且 WebRTC P2P 已活跃、文件体积 `<= 8 MB`（内联上限）时，直接经 `liveP2p.fetchViaP2p` 下载并保存（并计入 `p2pRpcCount`）；失败、超时或超限时直接静默回退原生 `<a download>` HTTP 隧道流式下载，不重复拉入内存。
  - **Phase 2 规划（大文件 `> 8 MB` 工作台下载）**：复用 `src/core/file-share-p2p.js` 的 `streamFileOverDataChannel` 在已认证 `/remote/chat` DataChannel 上做 64 KB 流式分块传输与 HTTP `206 Range` 断点续传回退，彻底避免大文件走 Cloudflare 隧道 10s 超时或内存缓冲峰值。

---

## 4. 本分支已落地的代码能力（零配置、不改变现有默认行为）

- **备用域名与自动切线**：
  - `PUBLIC_MCP_BACKUP_URLS`（支持逗号/空白分隔多个 `http(s)` 地址，最多 8 个，热重载生效，自动去重并排除主 origin）。
  - `src/core/remote-links.js`：`buildRemoteWorkbenchLinks` 增量返回 `backupOrigins` / `backupPortalUrls` / `backupWorkbenchUrls` / `backupSessionUrlTemplates`；新增 `buildPublicMcpEndpointCandidates` 与 `buildRemoteSessionUrls`。
  - `src/server.js` 与 `src/core/updater-client.js`：Origin 校验白名单放行备用域名；`buildMcpRuntimeInfo` 透出 `publicMcpBackupUrls`。
  - `src/ui/public/mobile-connect-helpers.js` / `mobile-bridge.js` / `app.js`：解析 `localmcp://` 备用域名，保留 `backupOrigins`，登录/校验仅在网络错误、超时或 `502`/`503`/`504` 时自动切备线（`401`/`403` 不误切）。
- **无感直连（Mesh 互联 + 文件下载传输）国内可用化补强**：
  - `src/peers/stun.js`、`src/ui/webrtc/stun-ice.js`、`src/ui/webrtc/peer-session.js`：替换失效 `stun.miwifi.com`，补齐国内实测可达 STUN（`stun.chat.bilibili.com:3478`、`stun.cdnbye.com:3478`）并改为并发 DNS 解析。
  - `src/peers/transport.js`、`src/peers/store.js`、`src/peers/mcp-gateway.js`、`src/server.js`：支持 Mesh 备用中继信令切换（`backupRelayUrls` / `backupHttpUrls`），并在 `relay` 高延迟（`>= 250ms`）或周期探活时带冷却自动重试 IPv6 / `p2p_udp` 打洞。
  - `src/ui/public/app.js`：高延迟自动触发 WebRTC 升级，工作台下载按钮优先复用活跃 WebRTC P2P 通道并静默回退 HTTP 隧道。

---

## 5. 国内用户自查清单

1. **区分 IP 路由与域名问题**（替换测试域名）：
   ```powershell
   curl.exe -o NUL -w "16.1 code=%{http_code} total=%{time_total}\n" --resolve localmcp.net:443:104.21.16.1 --max-time 10 https://localmcp.net/
   curl.exe -o NUL -w "32.1 code=%{http_code} total=%{time_total}\n" --resolve localmcp.net:443:104.21.32.1 --max-time 10 https://localmcp.net/
   ```
   若仅 `104.21.32.1` 超时或两 IP 均慢，属 Cloudflare Free Anycast 国内路由问题，优先使用备用域名、局域网地址或自建 FRP。
2. **排查 TLS / QUIC 干扰**：若浏览器卡在 `TLS handshake` 或 HTTP/3 超时，可尝试禁用浏览器 QUIC（`chrome://flags/#enable-quic`）或让站点管理员关闭 CF 的 `ECH`。
3. **排查代理/TUN Fake-IP 冲突**：若 `nslookup` 返回 `198.18.x.x`，说明请求被本机代理软件拦截，请在规则中核实是否误分流了隧道域名或 `cloudflared` 进程。
4. **验证国内 STUN 与直连状态**：两台已配对设备互联或 `/f/<token>` 文件下载时，界面状态胶囊会自动从 `云端中继` 升级为 `LAN` 或 `P2P 直连`；若长期停留在中继，说明所在网络为严格对称型 NAT 或 UDP 受限，系统会保持走隧道兜底。
5. **配置双线路（服务端/CLI 管理员）**：在 `.env` 中设置：
   ```env
   PUBLIC_MCP_URL=https://mcp-node.localmcp.net/mcp
   PUBLIC_MCP_BACKUP_URLS=https://mcp-node-cn.example.com/mcp
   ```
   重启或触发热重载后，服务端会自动在链接生成、Origin 校验与 Mesh 备用信令中启用备用域名。
6. **验收复测方式**：变更线上 DNS/证书后，应同时用国内多省检测平台（或 Globalping `country=CN` 10–20 节点）复测 `localmcp.net` 与目标隧道子域名，确认 `104.21.32.1` 路径不再超时且整体成功率与延迟显著改善。
