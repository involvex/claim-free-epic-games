# claim-free-epic-games

Claims free Epic Games Store games with [Patchright](https://github.com/Kaliiiiiiiiii-Vinyzu/patchright-nodejs) (Playwright fork) driving your installed Google Chrome. Vanilla Playwright gets flagged by Cloudflare; solving the captcha then resets the page.

## Setup

```bash
bun install
```

Requires **Google Chrome** installed (used via `channel: "chrome"`).

Copy env vars into `.env` / `data/config.env` as needed (`EG_EMAIL`, `EG_PASSWORD`, `EG_OTPKEY`, …).

## Run

```bash
bun start
```

Chrome opens headed (required — headless is detected). If Cloudflare asks to verify, solve it in the window; the script waits for the store to load.

If captchas still loop after this change, wipe the automation profile once and re-login:

```powershell
Remove-Item -Recurse -Force data\browser
```

## Scripts

| Command             | Purpose                          |
| ------------------- | -------------------------------- |
| `bun start`         | Claim free games                 |
| `bun run build:exe` | Build `dist/claim-epicgames.exe` |
| `bun run typecheck` | `bun check`                      |
| `bun fmt .`         | Format                           |

`build:exe` embeds Patchright’s `lib` assets and leaves optional peers (`vite`, `kerberos`, …) external so compile stays clean. The AOT notes about runtime RegExps in `patchright-core` are harmless.

Based on [vogler/free-games-claimer](https://github.com/vogler/free-games-claimer) (`dev` / Patchright path).
