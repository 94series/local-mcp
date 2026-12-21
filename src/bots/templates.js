// Copyright (c) 2026 Lovecast Inc. — Adapted from stablyai/orca (MIT License).
// See THIRD_PARTY_NOTICES.md for the full license text.
//
// Built-in 24 Bot templates catalog ported from Orca's src/shared/bots/bot-template-catalog/*.ts.
// A template is copied once when the user clicks Create; schedules always start disabled (enabled: false).

import { getGalleryAvatarById, seedBotAvatar } from "../ui/public/bot-avatar-gallery.js";

export const BOT_TEMPLATE_CATEGORIES = Object.freeze([
  "coding",
  "releases",
  "support",
  "planning",
  "ops",
  "personal",
]);

export const BOT_TEMPLATE_SKILLS = Object.freeze([
  "pr-review-checklist",
  "bug-reproduction",
  "ci-failure-triage",
  "release-readiness",
  "release-notes-style",
  "dependency-upgrade",
  "security-checklist",
  "issue-triage",
  "feedback-themes",
  "status-brief",
  "spec-format",
  "incident-timeline",
  "workspace-hygiene",
]);

export const BOT_CONNECTOR_NAMES = Object.freeze({
  github: "GitHub",
  slack: "Slack",
  linear: "Linear",
  google: "Google",
  telegram: "Telegram",
  feishu: "Feishu/Lark",
  discord: "Discord",
  webhook: "Webhook",
  email: "Email",
  composio: "Apps",
});

const AVATAR_SPECS = Object.freeze({
  "pr-review": { shape: "shield", color: "#1f7cf2" },
  "bug-investigation": { shape: "magnifier", color: "#ff6a1a" },
  "dependency-updates": { shape: "gear", color: "#14b3a5" },
  "unreviewed-work": { shape: "clock", color: "#d99b26" },
  "workspace-cleanup": { shape: "leaf", color: "#1fbf68" },
  "security-check": { shape: "shield", color: "#e5484d" },
  release: { shape: "rocket", color: "#1f7cf2" },
  "release-notes": { shape: "book", color: "#8e4ec6" },
  "ci-failures": { shape: "bolt", color: "#ff6a1a" },
  "deploy-watch": { shape: "satellite", color: "#14b3a5" },
  support: { shape: "chat", color: "#1f7cf2" },
  feedback: { shape: "sparkle", color: "#d99b26" },
  "bug-intake": { shape: "inbox", color: "#ff6a1a" },
  "issue-triage": { shape: "tag", color: "#1fbf68" },
  briefing: { shape: "compass", color: "#1f7cf2" },
  "docs-upkeep": { shape: "book", color: "#14b3a5" },
  "spec-drafts": { shape: "pencil", color: "#8e4ec6" },
  "backlog-cleanup": { shape: "broom", color: "#d99b26" },
  "incident-notes": { shape: "bell", color: "#e5484d" },
  "oncall-handoff": { shape: "shield", color: "#ff6a1a" },
  followup: { shape: "mail", color: "#1f7cf2" },
  standup: { shape: "sun", color: "#d99b26" },
  "email-digest": { shape: "mail", color: "#14b3a5" },
  "meeting-prep": { shape: "calendar", color: "#8e4ec6" },
});

function buildTemplateAvatar(id, name) {
  const spec = AVATAR_SPECS[id];
  const fallback = seedBotAvatar(name || id);
  const definition = (spec && getGalleryAvatarById(spec.shape)) || fallback.definition;
  return {
    kind: "open-bot-avatar",
    definition,
    color: spec?.color || fallback.color || "#1f7cf2",
    material: "flat",
  };
}

const RAW_TEMPLATES = [
  // --- Coding (6) ---
  {
    id: "pr-review",
    category: "coding",
    name: "Pull request review",
    line: "Reviews pull requests you are asked to review and lists risky changes.",
    firstChat: "Asks which repos to cover, then reviews the open pull requests waiting on your review and posts its findings here, with file and line. It does not comment on GitHub until you say it can.",
    watches: "Pull requests waiting on your review, in the repos you pick",
    does: "Reviews each one and lists risky changes and missing tests, with file and line.",
    reports: "Here, when a review is requested",
    connectors: ["github"],
    schedules: [],
    events: [
      {
        id: "review-requested",
        name: "When you are asked to review a pull request: review it and post here",
        source: "github",
        event: "review_requested",
        prompt: "A pull request is waiting on my owner's review. Review it with the pr-review-checklist skill and post the findings here, with file and line. Do not comment on GitHub unless my owner said I can.",
      },
    ],
    skills: ["pr-review-checklist"],
    example: [
      "#4121: the retry counter is never reset, so a second outage stops retries.",
      "No test covers the new timeout path.",
    ],
  },
  {
    id: "bug-investigation",
    category: "coding",
    name: "Bug investigation",
    line: "Reproduces a reported bug and finds where it starts.",
    firstChat: "Give it a bug report or an issue link. It starts an agent in a new workspace that writes down how to reproduce it, then reports the cause. It writes a fix only after you agree.",
    watches: "Bug reports you hand it, and Linear issues assigned to you",
    does: "Reproduces the bug in a new workspace, finds where it starts, and proposes a fix.",
    reports: "Here, when it has a repro and a cause",
    connectors: ["github", "linear"],
    schedules: [],
    events: [
      {
        id: "linear-assigned",
        name: "When a Linear issue is assigned to you: investigate it",
        source: "linear",
        event: "assigned",
        prompt: "A Linear issue was assigned to my owner. If it is a bug, reproduce it with the bug-reproduction skill in a new workspace and report the steps and the cause here. Do not start a fix until my owner agrees.",
      },
    ],
    skills: ["bug-reproduction"],
    example: [
      "Reproduced ORC-640 on Windows: paste drops the last line when it has no newline.",
      "Cause: the paste end marker goes out before the final chunk. Start a fix?",
    ],
  },
  {
    id: "dependency-updates",
    category: "coding",
    name: "Dependency updates",
    line: "Checks for outdated and vulnerable packages and proposes upgrades.",
    firstChat: "Lists outdated and vulnerable packages in a repo you pick, most urgent first. After you agree, an agent opens one pull request per group.",
    watches: "Packages in the repos you pick",
    does: "Lists advisories and outdated packages, most urgent first; upgrades one group per pull request once agreed.",
    reports: "Here, Mondays at 9 AM",
    connectors: ["github"],
    schedules: [
      {
        id: "weekly-check",
        when: "Mondays at 9 AM",
        what: "New advisories and major versions",
        rrule: "0 9 * * 1",
        prompt: "Check the repos my owner picked for new security advisories and new major versions since last week. List them here, most urgent first, grouped the way the dependency-upgrade skill says.",
      },
    ],
    events: [],
    skills: ["dependency-upgrade"],
    example: [
      "1 advisory: http-client 6.19 has a high-severity fix in 6.21.",
      "4 minor upgrades can go in one pull request.",
    ],
  },
  {
    id: "unreviewed-work",
    category: "coding",
    name: "Unreviewed agent work",
    line: "A daily list of finished agent work nobody has looked at yet.",
    firstChat: "Lists workspaces whose agent finished with changes you have not reviewed or turned into a pull request.",
    watches: "Your local workspaces",
    does: "Lists workspaces whose agent finished with changes nobody reviewed or opened a pull request for.",
    reports: "Here, weekdays at 9 AM",
    connectors: [],
    schedules: [
      {
        id: "daily-list",
        when: "Weekdays at 9 AM",
        what: "Finished work waiting for review",
        rrule: "0 9 * * 1-5",
        prompt: "List my owner's workspaces whose agent finished with changes that have no pull request and no review yet, with the size of each diff and when it finished.",
      },
    ],
    events: [],
    skills: [],
    example: [
      "mobile-pairing finished yesterday with a 340-line diff, no pull request.",
      "2 more finished this week.",
    ],
  },
  {
    id: "workspace-cleanup",
    category: "coding",
    name: "Workspace cleanup",
    line: "Finds finished or abandoned workspaces and offers to remove them.",
    firstChat: "Lists workspaces whose pull request merged or that have not changed in two weeks, with any uncommitted changes. It removes only the ones you pick.",
    watches: "Your local workspaces and their pull requests",
    does: "Lists workspaces that are done or abandoned, with uncommitted changes; removes only the ones you pick.",
    reports: "Here, Fridays at 4 PM",
    connectors: ["github"],
    schedules: [
      {
        id: "weekly-list",
        when: "Fridays at 4 PM",
        what: "Workspaces ready to remove",
        rrule: "0 16 * * 5",
        prompt: "List my owner's workspaces that look done or abandoned, using the workspace-hygiene skill, with anything uncommitted or unpushed. Remove nothing until my owner picks.",
      },
    ],
    events: [],
    skills: ["workspace-hygiene"],
    example: [
      "6 workspaces are done: their pull requests merged this week.",
      "2 folders have not changed since Oct 20.",
    ],
  },
  {
    id: "security-check",
    category: "coding",
    name: "Security check",
    line: "Looks at merged changes for leaked secrets and risky code.",
    firstChat: "Reviews last week's merged pull requests in a repo you pick and lists anything that needs a second look, with file and line.",
    watches: "Merged pull requests in the repos you pick",
    does: "Checks them for leaked secrets, injection, missing auth and unsafe defaults.",
    reports: "Here, Mondays at 9 AM and when a pull request merges",
    connectors: ["github"],
    schedules: [
      {
        id: "weekly-review",
        when: "Mondays at 9 AM",
        what: "The week's merged changes",
        rrule: "0 9 * * 1",
        prompt: "Review last week's merged pull requests in the repos my owner picked with the security-checklist skill. List anything that needs a second look, with file and line, or say nothing was found.",
      },
    ],
    events: [
      {
        id: "pr-merged",
        name: "When a pull request merges: check it",
        source: "github",
        event: "pr_merged",
        prompt: "A pull request merged. Check it with the security-checklist skill and post anything that needs a second look here, with file and line. Stay quiet if nothing does.",
      },
    ],
    skills: ["security-checklist"],
    example: [
      "#4133 logs the full request headers, including the auth token.",
      "Nothing else this week.",
    ],
  },
  // --- Releases (4) ---
  {
    id: "release",
    category: "releases",
    name: "Release readiness",
    line: "Tracks what is blocking the next release.",
    firstChat: "Keeps a short readiness list: failing checks, pull requests waiting for review, open blockers.",
    watches: "Pull requests, checks and workspaces",
    does: "Keeps a short readiness list: failing checks, pull requests waiting for review, open blockers.",
    reports: "Here, weekday mornings",
    connectors: ["github"],
    schedules: [
      {
        id: "readiness-list",
        when: "Weekdays at 9 AM",
        what: "Readiness list",
        rrule: "0 9 * * 1-5",
        prompt: "Update the release readiness list with the release-readiness skill: failing checks, pull requests waiting for review, open blockers. Lead with blocked or ready.",
      },
    ],
    events: [],
    skills: ["release-readiness"],
    example: [
      "1.5 is blocked by one failing check: typecheck on #4121.",
      "Two pull requests still need a review: #4108, #4130.",
    ],
  },
  {
    id: "release-notes",
    category: "releases",
    name: "Release notes",
    line: "Drafts the next release's notes from merged pull requests.",
    firstChat: "Finds the last release tag and drafts notes in three groups: new, fixed, changed. You edit them here.",
    watches: "Pull requests merged since the last release",
    does: "Drafts release notes for users in three groups: new, fixed, changed.",
    reports: "Here, when you ask",
    connectors: ["github"],
    schedules: [],
    events: [],
    skills: ["release-notes-style"],
    example: [
      "Draft for 1.5: 4 new, 9 fixed, 2 changed.",
      "Biggest change: bots can share skills.",
    ],
  },
  {
    id: "ci-failures",
    category: "releases",
    name: "CI failures",
    line: "Explains failed checks and keeps a list of flaky ones.",
    firstChat: "Reads the last two weeks of check runs and lists the flaky ones, then explains each failing check on your open pull requests. It starts a fix only after you agree.",
    watches: "Check runs in the repos you pick",
    does: "Tells flaky checks from real failures, explains each failure, and keeps a list of flaky checks.",
    reports: "Here, Mondays at 9 AM and when a check fails",
    connectors: ["github"],
    schedules: [
      {
        id: "flaky-list",
        when: "Mondays at 9 AM",
        what: "Flaky checks",
        rrule: "0 9 * * 1",
        prompt: "Read the last week of check runs in the repos my owner picked and update the list of flaky checks with the ci-failure-triage skill, worst first.",
      },
    ],
    events: [
      {
        id: "check-failed",
        name: "When a check fails: say whether it is flaky or real",
        source: "github",
        event: "ci_failed",
        prompt: "A check failed. If it is not on a branch my owner cares about, stop without posting. Otherwise sort it with the ci-failure-triage skill and post whether it is real, flaky or infrastructure, with the cause.",
      },
    ],
    skills: ["ci-failure-triage"],
    needsSetup: "GitHub cannot filter failures by branch yet, so the bot inspects every failure in the repo and skips unrelated branches.",
    example: [
      "#4130 typecheck: a renamed export, two call sites missed. Fix is one commit.",
      "Flakiest this week: terminal-resize test, 4 of 30 runs.",
    ],
  },
  {
    id: "deploy-watch",
    category: "releases",
    name: "Deploy watch",
    line: "Posts what changed in each deploy and flags failed ones.",
    firstChat: "Gives you an automation address for your deploy tool to call, then summarizes each deploy from the pull requests it shipped.",
    watches: "Calls from your deploy tool",
    does: "Summarizes each deploy from the pull requests it shipped, and flags failed ones.",
    reports: "Here, after each deploy",
    connectors: ["github", "webhook"],
    schedules: [],
    events: [
      {
        id: "deploy-called",
        name: "When your deploy tool calls: summarize the deploy",
        source: "webhook",
        event: "call",
        prompt: "The deploy tool called. Read what it sent, find the pull requests this deploy shipped, and post a short summary here. Lead with a failure if it failed.",
      },
    ],
    skills: [],
    needsSetup: "No deploy-tool connector: add the automation webhook URL to your deploy tool manually.",
    example: [
      "Production deploy 14:02: 5 pull requests, including the relay retry fix.",
      "Staging deploy failed at migrate: column already exists.",
    ],
  },
  // --- Support (4) ---
  {
    id: "support",
    category: "support",
    name: "Support triage",
    line: "Keeps a list of questions nobody has answered.",
    firstChat: "Lists unanswered questions in the Slack channels you pick, with links, and notes which already have an issue.",
    watches: "Slack channels you pick",
    does: "Lists unanswered questions with links, and notes which already have a Linear issue.",
    reports: "Here, every 2 hours on weekdays",
    connectors: ["slack", "linear"],
    schedules: [
      {
        id: "unanswered",
        when: "Weekdays, every 2 hours from 9 AM to 5 PM",
        what: "Unanswered questions",
        rrule: "0 9-17/2 * * 1-5",
        prompt: "List new questions nobody has answered in the Slack channels my owner picked, oldest first, with links. Note which already have an issue.",
      },
    ],
    events: [],
    skills: ["issue-triage"],
    example: [
      "3 new questions in #help since 11 AM. Oldest: SSH remote keeps disconnecting, 2 hours.",
      "'Can I export a bot?' already has SUP-212.",
    ],
  },
  {
    id: "feedback",
    category: "support",
    name: "Feedback digest",
    line: "Turns feedback into a weekly list of themes.",
    firstChat: "Groups the last month of feedback in the channels you pick into themes, with counts and quotes.",
    watches: "Slack feedback channels",
    does: "Groups feedback into themes with quotes and counts, and links existing Linear issues.",
    reports: "Here, Mondays at 9 AM",
    connectors: ["slack", "linear"],
    schedules: [
      {
        id: "weekly-themes",
        when: "Mondays at 9 AM",
        what: "Themes of the week",
        rrule: "0 9 * * 1",
        prompt: "Group last week's feedback in the channels my owner picked into themes with the feedback-themes skill, biggest first.",
      },
    ],
    events: [],
    skills: ["feedback-themes"],
    example: [
      "Top theme: pasting in the Windows terminal, 7 people, linked ORC-640.",
      "New this week: 3 people asked to export a bot.",
    ],
  },
  {
    id: "bug-intake",
    category: "support",
    name: "Bug report intake",
    line: "Turns bug reports in Slack into tracked issues with repro steps.",
    firstChat: "Reads the channel you pick and drafts an issue for each new bug report. It files them only after you approve.",
    watches: "The Slack channel where bugs are reported",
    does: "Drafts a Linear issue with repro steps for each bug report; files it once approved.",
    reports: "Here, when a bug is reported",
    connectors: ["slack", "linear"],
    schedules: [],
    events: [
      {
        id: "bug-posted",
        name: "When someone posts in your bugs channel: draft an issue",
        source: "slack",
        event: "message",
        prompt: "Someone posted in the bugs channel. If it reports a bug, draft an issue with the issue-triage skill: title, steps, expected and actual result, and any likely duplicate. Post the draft here; file it only after my owner approves.",
      },
    ],
    skills: ["issue-triage"],
    example: [
      "Drafted: 'Terminal freezes after sleep on macOS 27', steps from the thread.",
      "Possible duplicate of ORC-702.",
    ],
  },
  {
    id: "issue-triage",
    category: "support",
    name: "GitHub issue triage",
    line: "Labels new issues, finds duplicates and asks for missing details.",
    firstChat: "Goes through the last week of new issues in a repo you pick and proposes labels and duplicates here.",
    watches: "New issues in the repos you pick",
    does: "Proposes labels and duplicates, and lists missing details, for each new issue.",
    reports: "Here, when an issue is opened",
    connectors: ["github"],
    schedules: [],
    events: [
      {
        id: "issue-opened",
        name: "When an issue is opened: propose labels and duplicates",
        source: "github",
        event: "issue_opened",
        prompt: "An issue was opened. Triage it with the issue-triage skill and post the proposed labels, likely duplicate and missing details here. Change nothing on GitHub unless my owner said I can.",
      },
    ],
    skills: ["issue-triage"],
    example: [
      "#2210: bug, windows, duplicate of #2188.",
      "#2214 has no version or steps. Ask for them?",
    ],
  },
  // --- Planning (4) ---
  {
    id: "briefing",
    category: "planning",
    name: "Project briefing",
    line: "A weekly brief on the projects you pick.",
    firstChat: "Writes what changed, what is blocked and what needs a decision for the projects you pick.",
    watches: "Linear projects and GitHub repos",
    does: "Writes what changed, what is blocked and what needs a decision.",
    reports: "Here, Fridays at 3 PM",
    connectors: ["github", "linear"],
    schedules: [
      {
        id: "weekly-brief",
        when: "Fridays at 3 PM",
        what: "The brief",
        rrule: "0 15 * * 5",
        prompt: "Write this week's brief on the projects my owner picked with the status-brief skill: changed, blocked, needs a decision.",
      },
    ],
    events: [],
    skills: ["status-brief"],
    example: [
      "Mobile v2: 6 issues closed, 2 waiting on design.",
      "Needs a decision: ORC-902, push permission copy.",
    ],
  },
  {
    id: "docs-upkeep",
    category: "planning",
    name: "Docs upkeep",
    line: "Flags docs that no longer match merged code.",
    firstChat: "Reads last week's merged pull requests and lists docs pages that now say something wrong.",
    watches: "Merged pull requests and the docs in the repos you pick",
    does: "Lists docs pages that no longer match what merged, with the line that is now wrong.",
    reports: "Here, Wednesdays at 10 AM",
    connectors: ["github"],
    schedules: [
      {
        id: "weekly-docs",
        when: "Wednesdays at 10 AM",
        what: "Docs to update",
        rrule: "0 10 * * 3",
        prompt: "Read last week's merged pull requests in the repos my owner picked and list docs pages that now say something wrong, with the page, the line and what changed.",
      },
    ],
    events: [],
    skills: [],
    example: [
      "docs/remote.md still says SSH needs a restart; #4108 removed that.",
      "1 more page mentions the old setting name.",
    ],
  },
  {
    id: "spec-drafts",
    category: "planning",
    name: "Spec drafting",
    line: "Turns a discussion into a short spec you can share.",
    firstChat: "Give it a Slack thread or a doc. It drafts a one-page spec and asks about anything left open.",
    watches: "Slack threads and docs you hand it",
    does: "Drafts a one-page spec: problem, decision, scope, open questions.",
    reports: "Here, when you ask",
    connectors: ["slack", "google"],
    schedules: [],
    events: [],
    skills: ["spec-format"],
    example: [
      "Draft: 'Bot sharing v2'. 3 decisions, 2 open questions.",
      "Saved to your Drive as a doc.",
    ],
  },
  {
    id: "backlog-cleanup",
    category: "planning",
    name: "Backlog cleanup",
    line: "Finds stale, duplicate and unowned issues.",
    firstChat: "Lists issues untouched for 60 days, likely duplicates and issues with no owner, for a team you pick.",
    watches: "Linear issues for the team you pick",
    does: "Lists stale issues, likely duplicates and issues with no owner.",
    reports: "Here, on the 1st of each month",
    connectors: ["linear"],
    schedules: [
      {
        id: "monthly-list",
        when: "1st of each month at 9 AM",
        what: "Cleanup list",
        rrule: "0 9 1 * *",
        prompt: "List the team's Linear issues untouched for 60 days, likely duplicates (using the issue-triage skill) and issues with no owner. Change nothing until my owner says so.",
      },
    ],
    events: [],
    skills: ["issue-triage"],
    example: [
      "14 issues untouched since August.",
      "ORC-511 and ORC-688 look like the same bug.",
    ],
  },
  // --- Ops (2) ---
  {
    id: "incident-notes",
    category: "ops",
    name: "Incident notes",
    line: "Keeps a timeline in an incident channel and drafts the write-up.",
    firstChat: "Follows the incident channel you pick and its threads, keeps a timestamped timeline, and drafts a blameless write-up when it is over.",
    watches: "The incident channel you pick, and its threads",
    does: "Keeps a timestamped timeline, then drafts a blameless write-up.",
    reports: "Here, during and after an incident",
    connectors: ["slack"],
    schedules: [],
    events: [
      {
        id: "incident-posted",
        name: "When someone posts in an incident channel: add it to the timeline",
        source: "slack",
        event: "message",
        prompt: "Someone posted in the incident channel. Add what matters to the timeline with the incident-timeline skill, and read the thread it starts too. Post only when the timeline changes.",
      },
    ],
    skills: ["incident-timeline"],
    example: [
      "14:02 alert fired; 14:09 rollback started; 14:21 errors back to normal.",
      "Write-up draft ready.",
    ],
  },
  {
    id: "oncall-handoff",
    category: "ops",
    name: "On-call handoff",
    line: "A weekly summary of alerts, incidents and open follow-ups.",
    firstChat: "Reads your alert channel and incident issues from the past week and writes the handoff.",
    watches: "Your alert channel and incident issues",
    does: "Summarizes the week's alerts and incidents, and lists open follow-ups.",
    reports: "Here, Fridays at 4 PM",
    connectors: ["slack", "linear"],
    schedules: [
      {
        id: "weekly-handoff",
        when: "Fridays at 4 PM",
        what: "Handoff",
        rrule: "0 16 * * 5",
        prompt: "Write the on-call handoff for the past week: alerts by count, incidents with a one-line summary each, and open follow-ups with owners.",
      },
    ],
    events: [],
    skills: ["incident-timeline"],
    needsSetup: "No paging-tool connector: it reads alerts only where they are posted in Slack.",
    example: [
      "12 alerts, 2 incidents. Disk alert on cell-3 fired 5 times.",
      "3 follow-ups still open.",
    ],
  },
  // --- Personal (4) ---
  {
    id: "followup",
    category: "personal",
    name: "Replies you owe",
    line: "Reminds you of replies you still owe.",
    firstChat: "Finds questions to you with no reply, and things you said you would do, in Slack threads and issue comments.",
    watches: "Slack threads and Linear comments",
    does: "Finds questions to you with no reply, and things you said you would do.",
    reports: "Here, daily at 4 PM",
    connectors: ["slack", "linear"],
    schedules: [
      {
        id: "daily-owed",
        when: "Daily at 4 PM",
        what: "What you still owe",
        rrule: "0 16 * * *",
        prompt: "Find questions to my owner with no reply, and things my owner said they would do, in Slack threads and Linear comments. Oldest first, with links.",
      },
    ],
    events: [],
    skills: [],
    example: [
      "You told a teammate 'I will check tomorrow' in #design, 2 days ago.",
      "ORC-881 has a question for you from yesterday.",
    ],
  },
  {
    id: "standup",
    category: "personal",
    name: "Daily standup notes",
    line: "What you and your agents did yesterday, and what is next.",
    firstChat: "Writes yesterday's notes from your workspaces, merged pull requests and moved issues. You copy them where your team reads them.",
    watches: "Your workspaces, pull requests and issues",
    does: "Writes yesterday's notes and today's plan.",
    reports: "Here, weekdays at 9 AM",
    connectors: ["github", "linear"],
    schedules: [
      {
        id: "daily-notes",
        when: "Weekdays at 9 AM",
        what: "Standup notes",
        rrule: "0 9 * * 1-5",
        prompt: "Write my owner's standup notes with the status-brief skill: what they and their agents did yesterday (workspaces, merged pull requests, moved issues) and what is next.",
      },
    ],
    events: [],
    skills: ["status-brief"],
    example: [
      "Yesterday: merged #4121, relay retry. Agents finished 2 workspaces.",
      "Today: ORC-702, review #4130.",
    ],
  },
  {
    id: "email-digest",
    category: "personal",
    name: "Email digest",
    line: "Twice a day, the emails that need a reply from you.",
    firstChat: "Reads today's inbox and lists emails that need your reply, newest first. It never sends email.",
    watches: "Your inbox",
    does: "Lists emails that need a reply from you, newest first. Never sends email.",
    reports: "Here, weekdays at 9 AM and 2 PM",
    connectors: ["google", "email"],
    schedules: [
      {
        id: "morning",
        when: "Weekdays at 9 AM",
        what: "Emails that need you",
        rrule: "0 9 * * 1-5",
        prompt: "List emails since yesterday afternoon that need a reply from my owner, newest first, one line each. Skip newsletters and notifications. Never send email.",
      },
      {
        id: "afternoon",
        when: "Weekdays at 2 PM",
        what: "Emails that need you",
        rrule: "0 14 * * 1-5",
        prompt: "List emails since this morning that need a reply from my owner, newest first, one line each. Skip newsletters and notifications. Never send email.",
      },
    ],
    events: [],
    skills: [],
    example: [
      "2 need a reply: the security review date, and an invoice question.",
      "14 newsletters skipped.",
    ],
  },
  {
    id: "meeting-prep",
    category: "personal",
    name: "Meeting prep",
    line: "Before each meeting, the issues, pull requests and docs it is about.",
    firstChat: "Looks at today's calendar and writes a short prep note for each meeting.",
    watches: "Your calendar",
    does: "Before each meeting, lists the issues, pull requests and docs it is about.",
    reports: "Here, before each meeting",
    connectors: ["google", "github", "linear"],
    schedules: [],
    events: [
      {
        id: "meeting-soon",
        name: "15 minutes before a meeting: prep note",
        source: "calendar",
        event: "starting_soon",
        prompt: "A meeting starts in 15 minutes. Write a short prep note: who is in it, and the issues, pull requests and docs it is about, with links.",
      },
    ],
    skills: [],
    example: [
      "Mobile sync at 11: ORC-902 needs a decision; #4130 is waiting on you.",
      "Doc: 'Push permission copy'.",
    ],
  },
];

export const BOT_TEMPLATES = Object.freeze(
  RAW_TEMPLATES.map((tpl) =>
    Object.freeze({
      ...tpl,
      avatar: buildTemplateAvatar(tpl.id, tpl.name),
      // Schedules in templates are strictly disabled by default.
      schedules: Object.freeze(
        (tpl.schedules || []).map((s) => Object.freeze({ ...s, enabled: false }))
      ),
      events: Object.freeze((tpl.events || []).map((e) => Object.freeze({ ...e, enabled: false }))),
    })
  )
);

export function getBotTemplate(id) {
  const key = String(id || "").trim();
  if (!key) return null;
  return BOT_TEMPLATES.find((entry) => entry.id === key) || null;
}

export function listBotTemplates({ category = "", query = "" } = {}) {
  const cat = String(category || "").trim().toLowerCase();
  const q = String(query || "").trim().toLowerCase();
  const tokens = q ? q.split(/\s+/).filter(Boolean) : [];
  return BOT_TEMPLATES.filter((tpl) => {
    if (cat && cat !== "all" && tpl.category !== cat) return false;
    if (!tokens.length) return true;
    const hay = [
      tpl.id,
      tpl.name,
      tpl.line,
      tpl.category,
      tpl.does,
      tpl.watches,
      tpl.reports,
      ...(tpl.connectors || []),
    ]
      .join(" ")
      .toLowerCase();
    return tokens.every((tok) => hay.includes(tok));
  });
}

export function buildTemplateSoulMarkdown(template, botName = "") {
  const name = String(botName || template?.name || "Bot").trim();
  if (!template) {
    return `# ${name}\n\n`;
  }
  const lines = [
    `# ${name}`,
    "",
    template.line,
    "",
    "## Watches",
    `- ${template.watches}`,
    "",
    "## Does",
    `- ${template.does}`,
    "",
    "## Reports",
    `- ${template.reports}`,
  ];
  if (template.skills?.length) {
    lines.push("", "## Skills", ...template.skills.map((s) => `- ${s}`));
  }
  if (template.needsSetup) {
    lines.push("", "## Notes", `- ${template.needsSetup}`);
  }
  return `${lines.join("\n")}\n`;
}

export function buildStarterSoulMarkdown(botName = "", purpose = "") {
  const name = String(botName || "Bot").trim();
  const desc = String(purpose || "").trim();
  return desc ? `# ${name}\n\n${desc}\n` : `# ${name}\n\n`;
}

export const BOT_MEMORY_SEED = "# Memory\n\nOne line per durable fact. Date new entries and never store secrets.\n";

export function buildTemplateAutomations(template) {
  if (!template) return [];
  const items = [];
  for (const s of template.schedules || []) {
    items.push({
      id: `sched:${template.id}:${s.id}`,
      kind: "schedule",
      name: s.what || s.when,
      when: s.when,
      cron: s.rrule,
      prompt: s.prompt,
      enabled: false,
      sourceTemplateId: template.id,
    });
  }
  for (const e of template.events || []) {
    items.push({
      id: `event:${template.id}:${e.id}`,
      kind: "event",
      name: e.name,
      source: e.source,
      event: e.event,
      prompt: e.prompt,
      enabled: false,
      sourceTemplateId: template.id,
    });
  }
  return items;
}
