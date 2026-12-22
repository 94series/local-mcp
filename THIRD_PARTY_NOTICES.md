# Third-Party Notices

This repository includes code, data structures, templates, and documentation
adapted from the following open-source project.

---

## Orca (`github.com/stablyai/orca`)

Portions of the Bot system — including the 24 built-in Bot templates catalog,
Bot home folder layout conventions (`SOUL.md`, `MEMORY.md`, `AGENTS.md`,
`CLAUDE.md`, `memory/`), first-run guidance flow, sidebar folder/search model,
cross-app Bot import source discovery and plan schema, and per-session Bot-to-CLI
MCP/instructions injection (`src/bots/cli-inject.js`) — were adapted from
Orca (commit `a3c5d0e`).

MIT License

Copyright (c) 2026 Lovecast Inc.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

---

## DroidPod (`github.com/HyunSeob/droidpod`)

Portions of the Android phone-control core under
`android/app/src/main/java/net/localmcp/mobile/phone/` and
`android/app/src/main/res/xml/accessibility_service_config.xml` — including the
accessibility screen tree, selector engine, screenshot geometry/encoding,
notification listener with RemoteInput reply, Sensitive App Guard matcher,
pause epoch guard, and structured `sent`/`not_sent`/`unknown` RPC dispatcher —
were selectively ported from DroidPod (commit `d96b593`). See
`android/UPSTREAM.md` for the exact file mapping.

MIT License

Copyright (c) 2026 HyunSeob

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
