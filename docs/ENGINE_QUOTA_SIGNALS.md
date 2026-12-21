# 引擎额度信号核查

核查时间：2026-12-21。下表将本机实测、项目代码支持和外部资料分开；API 资料不能证明对应桌面或 CLI 会原样暴露同一事件。额度未知不等于耗尽。HTTP 429 也可能是短期限流或容量不足，不能一律断言账户余额为零。

| 引擎或通道 | 原始信号及恢复字段 | 验证状态 |
| --- | --- | --- |
| Antigravity | 本机 `GetUserStatus` 的 `clientModelConfigs[].quotaInfo`：Gemini Neon 等仅有 `resetTime`，未返回 `remainingFraction`；Claude 型号有 `remainingFraction: 1`。隔离 CLI 实测 `gemini-4-neon-xhigh` 返回 `RESOURCE_EXHAUSTED (code 429)`、`Individual quota reached`，并给出 `Resets in 5h7m2s`。 | 原额度字段只读实测；一条隔离短文本复现耗尽。缺失值是否代表零仍未验证；相对时间按错误接收时刻估算。 |
| Codex | 本地用量解析支持 `rate_limits.primary`、`secondary`、`used_percent`、`resets_at`、`reset_after_seconds`；app-server 处理 `turn.completed` 中的失败和 `error` 事件。OpenAI API 的 429 还区分余额耗尽、支出上限和速率限制。 | 源码及 [OpenAI API 说明](https://developers.openai.com/api/docs/guides/error-codes)；Codex 本机耗尽事件未验证，API 错误不代表 Codex 必然原样返回。 |
| Claude | 原 CLI 识别 429、`rate_limit`、`too many requests`；stream-json 支持 `result.is_error` 和 `error`。官方 API 将 429 定义为 `rate_limit_error`，可能提供 `retry-after` 和重置响应头，也可能没有。 | 源码和 [官方 API 说明](https://platform.claude.com/docs/en/api/rate-limits)；本机耗尽事件未验证。 |
| DSH | HTTP RPC 从 `result.error.code`、`result.error.message` 读取错误；模型提供方的具体限额结构取决于上游。 | 源码核查；429、重置字段未实测。 |
| OpenCode | SSE 使用 `session.error`、`session.execution.failed`；上游可能传 `error.data.statusCode` 和消息。社区曾报告限流重试未发出对应事件或被包装成其他错误。 | 源码和 [上游问题](https://github.com/anomalyco/opencode/issues/10432)；本机耗尽事件未验证。 |
| WorkBuddy / CodeBuddy | CLI 使用 stream-json，日志解析中有 `providerData.error.message`；具体 429 和重置字段未见固定约定。 | 源码核查；未实测。 |
| Gemini CLI | JSON 输出和 stderr；Gemini API 的 429 可带 `RESOURCE_EXHAUSTED`，原因可能包含额度或限流。 | 源码和 [Google 说明](https://discuss.ai.google.dev/t/handling-429-503-errors-from-the-gemini-api/124640)；本机 CLI 原始耗尽事件未验证。 |
| ZCode | 原 CLI 匹配 `usage limit reached`、429、`rate_limit` 和 `quota exceeded`；app-server 使用 `turn.failed`、`state.updated` 的 `prompt_failed`。额度探测接口可返回 `limits`。 | 源码核查；未实测耗尽或重置字段。 |
| Doubao | 原 CLI 匹配 429、`rate_limit`、`too many requests`，但先前需重复出现才中止。 | 源码核查；未实测。 |
| Pi | RPC 的 `message_end.message.errorMessage`；不同模型提供方的具体错误和恢复字段不同。 | 源码核查；未实测。 |
| Cursor / Windsurf 等 desktop-ide | 共享 CLI 和桌面推送路径；具体错误由上游决定。 | 通用路径源码核查；各产品真实耗尽事件未验证。 |
| ecosystem 及 ACP 目录其他引擎 | 不同宿主和供应商可能提供各自事件、stderr 或不暴露额度接口。 | 仅核查共享接入方式；逐产品原始信号未验证。 |

统一事件包含 `type`、`engine`、`model`、`remaining`、`resetAt` 和经脱敏的 `rawExcerpt`。仅在错误上下文识别额度关键字，避免把用户或助手讨论 429 的正文当成故障。未提供的恢复时间或剩余量保持未知。

## DSH 直接 HTTP 适配器兼容说明（R06 失败关闭边界）

- `dsh.js` 的 HTTP 通道（`dsh_http`）在发送 `session/prompt` 前，必须通过 `persistDshBaseline(store, taskId, baseline, sessionId)` 将预发送事件基线与唯一 `dshRequestId` 持久化并回读校验，才能发出请求。
- 若外部或脚本直接调用 `createDshAdapter().dispatch(...)` / `pushMessage(...)` / `steer(...)` 而未传入有效的 `taskId` 与 `store`（`getTask` / `updateTask`），适配器会按**失败关闭（fail-closed）**策略在发送前拒绝并抛出 `issue: "delivery_persistence_failed"`，不会在缺少持久化任务追踪的情况下向目标会话发送消息。
- 已发出 `session/prompt` 但回执丢失（超时、连接重置、写入态失败等）时，会保留 `issue: "delivery_outcome_unknown"`（对应任务状态 `input_required`），禁止回退重发到队列或 CUA；当目标会话空闲但无匹配 `dshRequestId` 的新助手回复或空输出时，状态保持 `input_required`（`DSH_REPLY_UNVERIFIED` / `dshReplyUnverified: true`）并阻塞同会话后续队列，直到后续确认到可归属回复、明确失败或人工核查完成。
