# 外部 Bot

外部 Bot 使用独立身份、权限和记忆。唤醒消息只包含投递引用；Bot 使用自己的令牌连接 MCP，领取任务后回复。不要把配对说明、Bot 令牌、信号地址或 Webhook 凭据发到群聊。

创建时选择一个或多个唤醒方式，系统按所选顺序尝试：

- Webhook：填写公开 HTTPS 地址与 Bearer 凭据。请求体只包含 `deliveryId`。对端接受请求不代表任务已经完成。
- 邮件：向指定地址发送仅含 `deliveryId` 的邮件。该选项仅在服务端配置邮件网关时可用。
- 信号轮询：配对说明中的专用地址只返回待领取数量。数量大于零时调用 `bot_inbox_claim`，不传 `deliveryId` 即领取下一条。

复制一次性配对说明给外部 Bot。配对令牌 15 分钟内有效，仅能使用一次；外部 Bot 应安全保存配对成功时返回的 Bot 令牌。需要更换令牌时重新生成配对说明，原令牌立即失效，之前未完成的投递需要重新发送。

配对令牌、Bot 令牌和信号地址仅保存校验哈希；出站 Webhook 需要再次使用的 Bearer 凭据保存在私有权威库中并加密封存。创建结果只展示一次配对说明。

私有权威库要求操作系统能验证本机目录和文件权限；Linux 还需要系统 `getfacl`，并使用受支持的本地文件系统。权限或文件系统无法验证时，外部 Bot 功能保持不可用。

Bot 收到唤醒后调用 `bot_inbox_claim`，传入引用或留空以领取下一条。每次领取建议生成独立的 `claimId`；如果响应中断，使用相同 `claimId` 重试可恢复同一条任务。开始处理时调用 `bot_heartbeat` 并传入 `deliveryId`；空闲时定期调用心跳，最近两分钟内收到心跳才显示在线。完成后调用 `bot_reply`，提交 `done` 或 `failed` 和结果。没有获授相应工具权限的 Bot 不能调用该工具。

通讯录会显示外部 Bot 的头像、名称、来源和对应地址。来源可在创建时选填 `source`；未填写时按唤醒方式自动推导。Webhook 只展示地址，不展示 Bearer 或签名密钥；信号轮询只展示路径 `/api/external-bots/signal`。

配对完成后，所有者或本机 MCP 客户端可以直接给外部 Bot 发消息，不必先建群聊。`agent_dispatch` 的 `target` 或 `agent_notify` 的 `to_agent` 填 Bot ID 即可；也可用 `POST /api/ui/bots/<botId>/messages`。系统会写入该 Bot 的直投收件箱并按已配置的唤醒方式通知对方。调用方可带 `wait_seconds`（最多 20 秒）等待回复，或用返回的 `deliveryId` / `taskId` 再调 `agent_result` 或 `GET /api/ui/bots/<botId>/deliveries/<deliveryId>` 取回结果。

全部唤醒方式失败或发送途中服务中断时，服务恢复后会检查权限并重试未领取的投递。中断时对端可能已经收到唤醒，因此同一引用可能重复出现；Bot 应使用领取接口和 `claimId` 处理重复唤醒。

具备本机所有者权限的 Agent 也可调用 `bot_create`。`config` 是 JSON 字符串，包含唯一 `requestId`、可选 `name`、`avatar`、`description`、`permissions`，以及按优先级排列的 `transports`。例如：

```json
{"requestId":"example-1","name":"Helper","transports":[{"type":"signal_poll"}]}
```

Webhook 项格式为 `{"type":"webhook","url":"https://example.com/wake","bearer":"..."}`。唤醒请求继续携带 `Authorization: Bearer <bearer>`。配对成功时响应还会给出一次性 `signingSecret` 与 `signatureHeader`（`X-LocalMCP-Signature-256`），值为 `t=<unix>,v1=<hex HMAC-SHA256>`，对端可用它校验原始请求体，无需再手工抄写密钥。邮件项格式为 `{"type":"email","address":"bot@example.com"}`（可选 `"format":"id"|"json"`，默认 `"id"` 仅发裸 `deliveryId` 与旧主题 `"LocalMCP delivery"`；`"json"` 发最小指针 `{botId,deliveryId,mcpUrl}` 与固定主题 `[LocalMCP:wake] <botId> <deliveryId>`，不含聊天正文、token 或主密钥；邮件中的链接仅作提示，请使用配对响应中的可信地址）。`permissions.tools` 可选，默认允许 `bot_inbox_claim`、`bot_reply`、`bot_heartbeat`；传空数组会禁用全部 Bot 工具。所有者可额外授予 `list_directory`、`read_file`、`search_files`，这些工具仍受 LocalMCP 路径范围约束，Bot 私有资料目录始终不可通过文件工具访问。重复请求不会重复创建，也不会再次显示配对凭据。

邮件网关使用服务端环境变量 `LOCALMCP_BOT_MAIL_URL`、`LOCALMCP_BOT_MAIL_TOKEN`、`LOCALMCP_BOT_MAIL_FROM` 配置。URL 必须是公开 HTTPS 地址；服务端以 Bearer 认证发送 JSON：`from`、`to`、`subject`、`text`。网关需要负责实际发信；`text` 只包含投递引用。配置不完整时，界面会显示邮件方式不可用。
