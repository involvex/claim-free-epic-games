# AGENTS.md

## Commands

- `bun install` — install deps
- `bun start` — run claimer (`src/index.ts`)
- `bun run build:exe` — `dist/claim-epicgames.exe` (embeds patchright-core/lib; external optional peers)
- `bun run typecheck` — `bun check`
- `bun fmt .` — format

## Layout

- `src/index.ts` — Epic free-games claim flow
- `src/util.ts` — helpers (`waitForCloudflare`, notify, db)
- `src/config.ts` — env-driven config
- `data/` — browser profile, screenshots, json db (gitignored)

## Conventions

- Use **Patchright** + system Chrome (`channel: "chrome"`), not vanilla Playwright
- Keep Epic runs **headed** (`SHOW=1`) for Cloudflare — headless is often blocked
- `SHOW=0` uses bundled Chromium, not `channel: "chrome"` (system Chrome headless exits 21 on `data/browser`)
- Do not set a custom `userAgent` or `addInitScript` stealth evasions

## Gotchas

- Truncated UA / Playwright CDP → Cloudflare captcha that resets after solve
- If CF still loops: delete `data/browser` and re-login
- Requires Google Chrome installed on the machine
- Compiled exe: `data/` is under `process.cwd()` (not Bun’s read-only `~BUN` FS) — run from the repo root

## Current work

Cloudflare bypass via Patchright (see README).

## Learned preferences

## Learned workspace facts

- User runs on Windows with system Chrome at `C:\Program Files\Google\Chrome\Application\chrome.exe`
