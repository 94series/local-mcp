// Simplified Chinese localization for the 24 built-in Bot templates.
export default Object.freeze({
  "pr-review": {
    name: "PR 代码审查",
    line: "审查指派给你的 Pull Request，列出高风险改动和缺失测试。",
    firstChat: "先询问要覆盖哪些仓库，再审查等待你审核的打开 PR，并将问题定位到具体文件和行号发到这里。未经你允许，不会在 GitHub 上发表评论。",
    watches: "你所选仓库中等待你审核的 Pull Request",
    does: "逐个审查改动，列出高风险变更与缺失测试，精确到文件和行号。",
    reports: "收到审查请求时在此汇报",
    events: {
      "review-requested": {
        name: "当你被请求审查 PR 时：自动审查并发到这里",
      },
    },
    example: [
      "#4121：重试计数器从未重置，第二次故障后将不再重试。",
      "新增的超时分支缺少单元测试覆盖。",
    ],
  },
  "bug-investigation": {
    name: "缺陷排查",
    line: "复现上报的 Bug 并定位问题根因。",
    firstChat: "把 Bug 报告或 Issue 链接交给它，它会在新工作区启动智能体写出复现步骤并汇报原因。只有你同意后才会动手修复。",
    watches: "你交给它的缺陷报告，以及指派给你的 Linear Issue",
    does: "在新工作区复现问题、定位触发源头，并提出修复方案。",
    reports: "找到复现步骤和根因后在此汇报",
    events: {
      "linear-assigned": {
        name: "当 Linear Issue 指派给你时：立即排查",
      },
    },
    example: [
      "已在 Windows 复现 ORC-640：无换行符时粘贴会丢失最后一行。",
      "根因：粘贴结束标记先于最后一段数据发出。要开始修复吗？",
    ],
  },
  "dependency-updates": {
    name: "依赖更新",
    line: "检查过期或存在漏洞的依赖包并给出升级方案。",
    firstChat: "按紧急程度列出所选仓库中的过期包和安全漏洞。你确认后，会按分组各提一个 PR。",
    watches: "你所选仓库中的依赖包",
    does: "按紧急程度列出安全公告和过期依赖；你同意后按组发起 PR 升级。",
    reports: "每周一上午 9 点在此汇报",
    schedules: {
      "weekly-check": {
        when: "每周一上午 9 点",
        what: "新的安全公告与主版本更新",
      },
    },
    example: [
      "1 条安全公告：http-client 6.19 在 6.21 中修复了高危漏洞。",
      "4 个次版本升级可合并为一个 PR。",
    ],
  },
  "unreviewed-work": {
    name: "待审智能体成果",
    line: "每天汇总已完成但尚未有人审查的智能体工作。",
    firstChat: "列出智能体已完成改动、但你还没审查或未提 PR 的工作区。",
    watches: "你的本地工作区",
    does: "列出已完成但无人审查、也未发起 PR 的工作区改动。",
    reports: "每个工作日上午 9 点在此汇报",
    schedules: {
      "daily-list": {
        when: "工作日上午 9 点",
        what: "等待审查的已完成改动",
      },
    },
    example: [
      "mobile-pairing 昨天已完成，共 340 行改动，尚未提交 PR。",
      "本周另有 2 个工作区已完成。",
    ],
  },
  "workspace-cleanup": {
    name: "工作区清理",
    line: "找出已完成或长期废弃的工作区，供你选择清理。",
    firstChat: "列出 PR 已合并或两周未改动的工作区，并标出未提交变更。只会删除你选中的项目。",
    watches: "你的本地工作区及其对应的 PR",
    does: "列出已完成或废弃的工作区及未提交改动，仅删除你确认的目标。",
    reports: "每周五下午 4 点在此汇报",
    schedules: {
      "weekly-list": {
        when: "每周五下午 4 点",
        what: "待清理的工作区清单",
      },
    },
    example: [
      "6 个工作区已完成：对应 PR 已在本周合并。",
      "2 个目录自 10 月 20 日起再无变动。",
    ],
  },
  "security-check": {
    name: "安全检查",
    line: "扫描已合并改动中的密钥泄露与高风险代码。",
    firstChat: "审查所选仓库上周已合并的 PR，列出需要复核的风险点及对应文件和行号。",
    watches: "你所选仓库中已合并的 Pull Request",
    does: "排查密钥泄露、注入风险、鉴权缺失和不安全默认值。",
    reports: "每周一上午 9 点及每次 PR 合并时在此汇报",
    schedules: {
      "weekly-review": {
        when: "每周一上午 9 点",
        what: "本周已合并改动的安全审查",
      },
    },
    events: {
      "pr-merged": {
        name: "当 PR 合并时：执行安全检查",
      },
    },
    example: [
      "#4133 打印了完整请求头，其中包含认证令牌。",
      "本周未发现其他问题。",
    ],
  },
  release: {
    name: "发版就绪度",
    line: "持续跟踪阻碍下次发版的问题。",
    firstChat: "维护一份精简的发版清单：失败检查、待审 PR 和未关闭阻塞项。",
    watches: "Pull Request、CI 检查与工作区",
    does: "维护精简的发版就绪清单：失败检查、待审 PR 与阻塞项。",
    reports: "每个工作日上午在此汇报",
    schedules: {
      "readiness-list": {
        when: "工作日上午 9 点",
        what: "发版就绪清单",
      },
    },
    example: [
      "1.5 版本被 1 项失败检查阻塞：#4121 的类型检查。",
      "仍有 2 个 PR 待审查：#4108、#4130。",
    ],
  },
  "release-notes": {
    name: "版本更新说明",
    line: "根据已合并 PR 起草下一版本的更新日志。",
    firstChat: "找到上一个发版标签，按新增、修复、变更三类起草更新说明，方便你直接编辑。",
    watches: "自上次发版以来已合并的 Pull Request",
    does: "按新增、修复、变更三类起草面向用户的版本更新说明。",
    reports: "按需在此汇报",
    example: [
      "1.5 草稿：新增 4 项、修复 9 项、变更 2 项。",
      "最大变化：Bot 现在可以共享技能。",
    ],
  },
  "ci-failures": {
    name: "CI 失败分析",
    line: "解释失败的检查任务，并持续记录不稳定测试清单。",
    firstChat: "读取最近两周的检查记录列出不稳定测试，再解释打开 PR 上的每处失败。只有在你同意后才会启动修复。",
    watches: "你所选仓库中的 CI 检查运行记录",
    does: "区分不稳定测试与真实故障，解释失败原因并维护不稳定清单。",
    reports: "每周一上午 9 点及每次检查失败时在此汇报",
    schedules: {
      "flaky-list": {
        when: "每周一上午 9 点",
        what: "不稳定检查清单",
      },
    },
    events: {
      "check-failed": {
        name: "当检查失败时：判断是偶发还是真实故障",
      },
    },
    needsSetup: "GitHub 暂不支持按分支过滤失败事件，因此 Bot 会检查仓库内全部失败记录并自动跳过无关分支。",
    example: [
      "#4130 类型检查：重命名导出后漏改两处调用，一个提交即可修复。",
      "本周最不稳定：终端尺寸调整测试，30 次运行失败 4 次。",
    ],
  },
  "deploy-watch": {
    name: "部署监控",
    line: "播报每次部署包含的改动，并高亮失败部署。",
    firstChat: "生成一个供部署工具调用的自动化地址，根据部署携带的 PR 生成摘要。",
    watches: "来自部署工具的回调请求",
    does: "根据包含的 PR 汇总每次部署内容，并在失败时优先告警。",
    reports: "每次部署完成后在此汇报",
    events: {
      "deploy-called": {
        name: "当部署工具回调时：生成部署摘要",
      },
    },
    needsSetup: "当前无专用部署工具连接器，请手动将自动化 Webhook 地址填入你的部署工具。",
    example: [
      "生产部署 14:02：包含 5 个 PR，含中继重试修复。",
      "预发部署在数据库迁移阶段失败：列已存在。",
    ],
  },
  support: {
    name: "支持问题分拣",
    line: "持续汇总尚未有人回复的咨询问题。",
    firstChat: "列出所选 Slack 频道中无人回答的问题并附链接，标注哪些已关联 Issue。",
    watches: "你所选的 Slack 频道",
    does: "列出未回复问题及链接，并注明哪些已有对应的 Linear Issue。",
    reports: "工作日每 2 小时在此汇报",
    schedules: {
      unanswered: {
        when: "工作日上午 9 点至下午 5 点，每 2 小时",
        what: "未回复的问题",
      },
    },
    example: [
      "#help 自上午 11 点起新增 3 个问题。最早：SSH 远程反复断开（已等 2 小时）。",
      "“可以导出 Bot 吗？”已关联 SUP-212。",
    ],
  },
  feedback: {
    name: "反馈主题摘要",
    line: "每周将用户反馈归纳为主题清单。",
    firstChat: "将所选频道近一个月的反馈按主题归类，附带人数统计和原话摘录。",
    watches: "Slack 反馈频道",
    does: "将反馈聚类为主题，附原话和数量，并关联已有 Linear Issue。",
    reports: "每周一上午 9 点在此汇报",
    schedules: {
      "weekly-themes": {
        when: "每周一上午 9 点",
        what: "本周反馈主题",
      },
    },
    example: [
      "高频主题：Windows 终端粘贴问题，7 人提及，已关联 ORC-640。",
      "本周新增：3 人希望支持导出 Bot。",
    ],
  },
  "bug-intake": {
    name: "缺陷反馈建单",
    line: "将 Slack 中的 Bug 报告整理成带复现步骤的待建 Issue。",
    firstChat: "监听你指定的频道，为每条新 Bug 报告起草 Issue。只有在你批准后才会真正提交。",
    watches: "接收 Bug 报告的 Slack 频道",
    does: "为每条 Bug 报告起草带复现步骤的 Linear Issue，经批准后创建。",
    reports: "收到 Bug 报告时在此汇报",
    events: {
      "bug-posted": {
        name: "当有人在缺陷频道发帖时：起草 Issue",
      },
    },
    example: [
      "已起草：“macOS 27 休眠唤醒后终端卡死”，步骤已从讨论串提取。",
      "可能与 ORC-702 重复。",
    ],
  },
  "issue-triage": {
    name: "GitHub Issue 分拣",
    line: "为新 Issue 建议标签、查重并提醒补充缺失信息。",
    firstChat: "梳理所选仓库近一周的新 Issue，在这里提出标签和重复项建议。",
    watches: "你所选仓库中的新 Issue",
    does: "为每个新 Issue 建议标签、排查重复项并列出缺少的复现信息。",
    reports: "新建 Issue 时在此汇报",
    events: {
      "issue-opened": {
        name: "当新建 Issue 时：建议标签与重复项",
      },
    },
    example: [
      "#2210：bug、windows，与 #2188 重复。",
      "#2214 缺少版本号与复现步骤，需要追问吗？",
    ],
  },
  briefing: {
    name: "项目周报简报",
    line: "每周输出所选项目的进展简报。",
    firstChat: "汇总所选项目的变化、阻塞项以及需要你拍板的决策。",
    watches: "Linear 项目与 GitHub 仓库",
    does: "整理项目变化、当前阻塞及待决策事项。",
    reports: "每周五下午 3 点在此汇报",
    schedules: {
      "weekly-brief": {
        when: "每周五下午 3 点",
        what: "项目周报",
      },
    },
    example: [
      "移动端 v2：已关闭 6 个 Issue，2 项等待设计确认。",
      "待决策：ORC-902，推送权限提示文案。",
    ],
  },
  "docs-upkeep": {
    name: "文档保鲜检查",
    line: "标记与已合并代码不再一致的文档页面。",
    firstChat: "阅读上周已合并的 PR，列出内容已过时的文档页面和具体行。",
    watches: "已合并的 Pull Request 及所选仓库中的文档",
    does: "列出与新代码不符的文档页面，并指明过时段落。",
    reports: "每周三上午 10 点在此汇报",
    schedules: {
      "weekly-docs": {
        when: "每周三上午 10 点",
        what: "需要更新的文档",
      },
    },
    example: [
      "docs/remote.md 仍写着 SSH 需要重启，#4108 已移除该要求。",
      "另有 1 个页面引用了旧设置项名称。",
    ],
  },
  "spec-drafts": {
    name: "方案规格起草",
    line: "把零散讨论整理成可分享的精简规格文档。",
    firstChat: "把 Slack 讨论串或文档交给它，它会起草一页方案规格并追问尚未敲定的问题。",
    watches: "你交给它的 Slack 讨论串与文档",
    does: "起草一页式方案规格：问题、决策、范围与待决事项。",
    reports: "按需在此汇报",
    example: [
      "草稿：《Bot 共享 v2》，含 3 项决策、2 个待决问题。",
      "已保存到你的云盘文档。",
    ],
  },
  "backlog-cleanup": {
    name: "待办池清理",
    line: "找出陈旧、重复及无人认领的 Issue。",
    firstChat: "列出所选团队中 60 天未动、疑似重复和无负责人的 Issue。",
    watches: "所选团队的 Linear Issue",
    does: "筛出长期搁置、疑似重复以及无人负责的 Issue。",
    reports: "每月 1 日在此汇报",
    schedules: {
      "monthly-list": {
        when: "每月 1 日上午 9 点",
        what: "待办清理清单",
      },
    },
    example: [
      "有 14 个 Issue 自 8 月以来未再更新。",
      "ORC-511 和 ORC-688 看起来是同一个缺陷。",
    ],
  },
  "incident-notes": {
    name: "事故时间线记录",
    line: "在故障频道维护时间线并起草复盘报告。",
    firstChat: "跟踪所选故障频道及其讨论串，维护带时间戳的时间线，并在恢复后起草无指责复盘。",
    watches: "你所选的故障频道及其讨论串",
    does: "记录带时间戳的故障时间线，并起草无指责复盘文档。",
    reports: "故障期间与恢复后在此汇报",
    events: {
      "incident-posted": {
        name: "当故障频道有新消息时：补充到时间线",
      },
    },
    example: [
      "14:02 触发告警；14:09 开始回滚；14:21 错误率恢复正常。",
      "复盘报告草稿已就绪。",
    ],
  },
  "oncall-handoff": {
    name: "值班交接摘要",
    line: "每周汇总告警、事故与未闭环后续事项。",
    firstChat: "阅读过去一周的告警频道与事故 Issue，自动撰写值班交接说明。",
    watches: "你的告警频道与事故 Issue",
    does: "汇总本周告警和故障记录，并列出尚未闭环的跟进项。",
    reports: "每周五下午 4 点在此汇报",
    schedules: {
      "weekly-handoff": {
        when: "每周五下午 4 点",
        what: "值班交接摘要",
      },
    },
    needsSetup: "当前无专用寻呼工具连接器，仅读取发到 Slack 的告警消息。",
    example: [
      "共 12 条告警、2 起事故。cell-3 磁盘告警触发 5 次。",
      "仍有 3 项后续跟进待处理。",
    ],
  },
  followup: {
    name: "待回复提醒",
    line: "提醒你还有哪些消息和承诺尚未回复。",
    firstChat: "在 Slack 讨论串和 Issue 评论中找出向你提问却未回复的内容，以及你承诺要做的事项。",
    watches: "Slack 讨论串与 Linear 评论",
    does: "查找尚未回复的提问以及你曾承诺跟进的事项。",
    reports: "每天下午 4 点在此汇报",
    schedules: {
      "daily-owed": {
        when: "每天下午 4 点",
        what: "待回复与待兑现事项",
      },
    },
    example: [
      "2 天前你在 #design 回复同事“明天我查一下”，尚无后续。",
      "ORC-881 昨天有一条提问等待你回复。",
    ],
  },
  standup: {
    name: "每日站会笔记",
    line: "整理你和你的智能体昨天完成了什么，以及今天做什么。",
    firstChat: "根据工作区、已合并 PR 和已流转 Issue 自动生成昨日站会笔记，方便直接复制发给团队。",
    watches: "你的工作区、Pull Request 与 Issue",
    does: "生成昨日完成摘要与今日工作计划。",
    reports: "每个工作日上午 9 点在此汇报",
    schedules: {
      "daily-notes": {
        when: "工作日上午 9 点",
        what: "站会笔记",
      },
    },
    example: [
      "昨日：合并 #4121 中继重试修复；智能体完成 2 个工作区。",
      "今日：处理 ORC-702，审查 #4130。",
    ],
  },
  "email-digest": {
    name: "邮件精选摘要",
    line: "每天两次汇总需要你亲自回复的重要邮件。",
    firstChat: "阅读今日收件箱，按时间倒序列出需要你回复的邮件。它永远不会代发邮件。",
    watches: "你的收件箱",
    does: "按最新优先列出需要回复的邮件，绝不自动发送邮件。",
    reports: "工作日上午 9 点和下午 2 点在此汇报",
    schedules: {
      morning: {
        when: "工作日上午 9 点",
        what: "需要你处理的邮件",
      },
      afternoon: {
        when: "工作日下午 2 点",
        what: "需要你处理的邮件",
      },
    },
    example: [
      "2 封需要回复：安全评审排期、发票疑问。",
      "已自动跳过 14 封订阅通知邮件。",
    ],
  },
  "meeting-prep": {
    name: "会前准备简报",
    line: "开会前自动整理相关 Issue、PR 和文档。",
    firstChat: "查看今天的日程安排，为每场会议提前写好简短准备要点。",
    watches: "你的日程日历",
    does: "在每场会议开始前列出相关的 Issue、PR 与文档链接。",
    reports: "每场会议开始前在此汇报",
    events: {
      "meeting-soon": {
        name: "会议开始前 15 分钟：生成会前简报",
      },
    },
    example: [
      "11 点移动端同步会：ORC-902 待拍板；#4130 等待你审查。",
      "关联文档：《推送权限提示文案》。",
    ],
  },
});
