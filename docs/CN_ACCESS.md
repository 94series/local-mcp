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

## 3. 本分支已落地的代码能力（不改变现有默认行为）

- `PUBLIC_MCP_BACKUP_URLS`（支持逗号/空白分隔多个 `http(s)` 地址，最多 8 个，热重载自动生效，自动去重并排除与 `PUBLIC_MCP_URL` 相同的 origin）。
- `src/core/remote-links.js`：`buildRemoteWorkbenchLinks` 增量返回 `backupOrigins` / `backupPortalUrls` / `backupWorkbenchUrls` / `backupSessionUrlTemplates`；新增 `buildPublicMcpEndpointCandidates` 与 `buildRemoteSessionUrls`，保持原有字段 100% 兼容。
- `src/server.js`：Origin 校验白名单同时放行 `PUBLIC_MCP_BACKUP_URLS` 中的 origin，避免经备用域名访问被 `403 Invalid origin` 拦截。
- `src/core/updater-client.js`：`buildMcpRuntimeInfo` 透出 `publicMcpBackupUrls` 供诊断与客户端读取。
- `src/ui/public/mobile-connect-helpers.js`：`parseMobileConnectInput` 支持解析 `localmcp://` URI 中的 `backupOrigins` / `altOrigins` / `fallbackOrigins` / `fallback`；新增 `collectEndpointOriginCandidates` 与 `fetchWithOriginFallback`（仅在网络错误、超时或 `502`/`503`/`504` 时自动切换下一条线路，`401`/`403`/`400`/`404` 不误切）。
- `src/ui/public/mobile-bridge.js` & `src/ui/public/app.js`：设备记录与连接候选列表保留 `backupOrigins`，移动/内嵌端登录与会话校验失败时自动切换备用线路。

---

## 4. 国内用户自查清单

1. **区分 IP 路由与域名问题**（替换测试域名）：
   ```powershell
   curl.exe -o NUL -w "16.1 code=%{http_code} total=%{time_total}\n" --resolve localmcp.net:443:104.21.16.1 --max-time 10 https://localmcp.net/
   curl.exe -o NUL -w "32.1 code=%{http_code} total=%{time_total}\n" --resolve localmcp.net:443:104.21.32.1 --max-time 10 https://localmcp.net/
   ```
   若仅 `104.21.32.1` 超时或两 IP 均慢，属 Cloudflare Free Anycast 国内路由问题，优先使用备用域名、局域网地址或自建 FRP。
2. **排查 TLS / QUIC 干扰**：若浏览器卡在 `TLS handshake` 或 HTTP/3 超时，可尝试禁用浏览器 QUIC（`chrome://flags/#enable-quic`）或让站点管理员关闭 CF 的 `ECH`。
3. **排查代理/TUN Fake-IP 冲突**：若 `nslookup` 返回 `198.18.x.x`，说明请求被本机代理软件拦截，请在规则中核实是否误分流了隧道域名或 `cloudflared` 进程。
4. **配置双线路（服务端/CLI 管理员）**：在 `.env` 中设置：
   ```env
   PUBLIC_MCP_URL=https://mcp-node.localmcp.net/mcp
   PUBLIC_MCP_BACKUP_URLS=https://mcp-node-cn.example.com/mcp
   ```
   重启或触发热重载后，服务端会自动在链接生成与 Origin 校验中启用备用域名。
5. **验收复测方式**：变更线上 DNS/证书后，应同时用国内多省检测平台（或 Globalping `country=CN` 10–20 节点）复测 `localmcp.net` 与目标隧道子域名，确认 `104.21.32.1` 路径不再超时且整体成功率与延迟显著改善。
