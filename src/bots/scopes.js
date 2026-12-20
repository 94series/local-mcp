export const BOT_LIFECYCLE_TOOLS = Object.freeze(["bot_inbox_claim", "bot_reply", "bot_heartbeat"]);
export const BOT_READ_TOOLS = Object.freeze(["list_directory", "read_file", "search_files"]);
export const BOT_ALLOWED_SCOPES = Object.freeze([...BOT_LIFECYCLE_TOOLS, ...BOT_READ_TOOLS]);
