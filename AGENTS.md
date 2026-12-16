# AGENTS.md: TextDrop

Instructions for AI coding agents (Claude Code, Codex, Cursor, Copilot, etc.) working in this repo. `CLAUDE.md` imports this file, so this is the single source of truth. Edit this file, not CLAUDE.md.

## Project status (updated 2026-12-16)

**Built, deployed and in use.** It's live at https://wildurbear.github.io/TD/ and the owner confirmed it works between their real computers on 2026-12-16. They're now trying it in real-world use and will report changes. Future work is maintenance or features they ask for, not finishing the build.

## What this is

A static, client-only web app for sending text between two computers' browsers over a direct WebRTC connection. The main use is a relay loop: the owner runs commands on a computer that has no AI assistant, sends the output to a computer that does, and sends the assistant's next command back.

It's a sibling of Squish (`wildurbear/IC`, an image-compressor PWA) and follows the same rules:

- **Plain HTML/CSS/JS. No `package.json`, no npm, no bundler, no framework, no build step.** If you find yourself writing `package.json`, stop.
- **No backend and no server-side storage.** The only third-party services are the public PeerJS broker and TURN relay. They pass connection details or encrypted packets and never store message text. Don't add anything that stores or logs text off-device (analytics, error reporting, a paste API, etc.).
- **No CDN scripts.** Dependencies are vendored into `public/vendor/`.

## Files

```
public/                        ← the deployed site; nothing outside it ships
  index.html                   two screens: #home (create/join) and #room (log + composer)
  app.js                       all logic in one classic script, no modules
  style.css                    dark theme; design tokens in :root (same palette as Squish)
  sw.js                        cache-first app shell, same-origin GET only
  manifest.json                PWA manifest
  vendor/peerjs.min.js         PeerJS 1.5.5 (MIT, see vendor/PEERJS-LICENSE)
  icons/                       icon-192, icon-512, apple-touch-icon (generated with PIL: white ⇄ on #5865f2)
.github/workflows/deploy.yml   deploys public/ to GitHub Pages on push to main
.claude/launch.json            Claude Code preview config (static server, port 8418)
AGENTS.md                      this file
CLAUDE.md                      imports AGENTS.md
README.md                      user-facing docs
```

## Architecture (read before editing app.js)

- **Pairing:** the room code (e.g. `amber-otter-4821`) maps to the PeerJS ID `textdrop-v1-<code>` on the public broker `0.peerjs.com`. Each device first tries to **claim** that ID. Success means it's the **host**. An `unavailable-id` error means the room already has a host, so the device tears down, registers with a random ID as a **guest**, and `connect()`s to the host. The host relays `msg` packets to its other guests, so rooms with three or more devices work.
- **Generations:** every (re)connect starts with `teardown()`, which bumps the module-level `generation`. Every Peer and DataConnection callback captures `gen` and returns early if it's stale. **Keep this pattern for any new callback.** Stale callbacks firing after a reconnect is the main source of bugs in this kind of code.
- **Recovery:** a guest that loses the host (connection `close`/`error`, `peer-unavailable`, or no data for `DEAD_AFTER_MS` = 12s) calls `scheduleRetry()`, which restarts from the top. That means a guest may become the new host. A host that loses the broker calls `peer.reconnect()`, and open data channels keep working meanwhile. Backoff runs from 1.5s up to 10s. Measured takeover: about 1.8s after a normal tab close, about 17s after a crash or network drop.
- **Wire protocol:** plain objects over PeerJS's default `binary` serialization, which chunks large payloads automatically. Connections must be opened with `reliable: true`, because PeerJS defaults to unreliable.
  - `{t:'hello', name}`: sent on open and on rename
  - `{t:'ping'}`: every `HEARTBEAT_MS` = 4s
  - `{t:'msg', id, text, from}`: `id` is a UUID, and receivers dedupe on it
  - `{t:'ack', id}`: sent back by the receiver and shown as "✓ delivered"

  Peer data is untrusted, so validate every field's type before using it. If you change the protocol incompatibly, bump the `ID_PREFIX` version (`textdrop-v1-`) so old and new clients don't pair.
- **Rendering:** message text is untrusted input from another machine. Use `textContent` only, never `innerHTML`, `insertAdjacentHTML`, or markdown rendering.
- **Storage:** history goes in `sessionStorage['td:history:<room>']` (this tab only, cleared on close, capped at `MAX_HISTORY` = 200, halves itself on quota errors). `localStorage` holds only `td:name` (device name) and `td:autocopy`. Nothing else is persisted.
- **Clipboard:** auto-copy calls `navigator.clipboard.writeText`. When that's blocked (no focus or user activation; Firefox enforces activation), the text waits in `pendingCopy` and is copied on the next `pointerdown` or window `focus`. **Paste & send** uses `readText()` and falls back to telling the user to press Ctrl+V.
- **Limits:** `MAX_TEXT_BYTES` = 25 MB per message.
- **Logging:** PeerJS is created with `debug: 0` on purpose. The expected "ID is taken" step in pairing would otherwise show up as console errors. The app's own `console.warn` calls stay.

## Rules for making changes

1. **After any change under `public/`, bump `CACHE` in `public/sw.js`** (currently `textdrop-v1` → `textdrop-v2`, …). Otherwise installed copies keep serving the old build. Changes outside `public/` don't need a bump.
2. Keep the no-build, no-npm, no-backend constraints above. To update PeerJS, run `npm pack peerjs@x.y.z` in a temp directory **outside the repo**, copy `package/dist/peerjs.min.js` over `public/vendor/peerjs.min.js`, update the version noted here and in README.md, and re-test pairing.
3. Use relative URLs only (`app.js`, not `/app.js`). The site is served from the `/TD/` subpath.
4. The app has to work in a secure context: HTTPS or `localhost`. The clipboard API, service worker and `crypto.randomUUID` all need it, and `randomUUID` has a fallback.
5. Desktop browsers are the main target (both ends are computers), but keep the layout usable at phone width. There's a breakpoint at 640px in `style.css`.
6. Update this file's status and test notes when you ship something, and README.md when user-visible behavior changes.

## Running and testing

Run locally (there's nothing to install):

```
python3 -m http.server 8418 --directory public
```

Open `http://localhost:8418` in two separate browser profiles or contexts. Two tabs in one profile also work, because each tab has its own sessionStorage. Pairing needs internet access to reach `0.peerjs.com`.

There's no test suite in the repo, because Playwright would mean npm. Test with a throwaway Playwright script **outside the repo**: use one `browser.newContext()` per simulated device and drive the UI. The following were verified that way on 2026-12-16, locally and against the live site:

- pairing in about 1s
- a 394 KB, 6,000-line message with tabs, emoji and HTML-like text arrives byte-identical and isn't rendered as HTML
- delivered acks
- the Copy button and auto-copy put the exact text on the clipboard
- reload keeps history and reconnects in under 1s
- when the host leaves, a guest takes over
- three-device relay
- join-code normalization (`"  Amber Otter 4821 "` → `amber-otter-4821`)
- zero console errors

Not yet covered by automated tests: Firefox and Safari, and peers on different networks (the TURN fallback). The owner is covering these in real-world use.

To set large text in a test, assign `textarea.value` and dispatch an `input` event. Playwright's `fill()` times out on hundreds of KB.

## Deployment

Every push to `main` runs `.github/workflows/deploy.yml`, which uploads `public/` to GitHub Pages. The repo is public (free-plan Pages requirement). The Pages site was created on 2026-12-16 with `gh api -X POST repos/wildurbear/TD/pages -f build_type=workflow`, because the workflow's `enablement: true` can't create it. If deploys start failing at `configure-pages`, check that Settings → Pages → Source is still "GitHub Actions". Check run status with `gh run list -R wildurbear/TD`.

## When you're the assistant on the receiving end of TextDrop

The owner may paste output that came through TextDrop from another computer, then copy your reply back to run there. You can't see or run anything on that machine. Make each round trip count:

- **Ask for exactly what you need.** Give commands that produce the output you need in one go, not a long back-and-forth.
- **One copyable code block per step.** Put everything to run in a single block. Chain related commands with `&&` or `;` when that's safe. Keep commentary outside the block.
- **Ask for errors and context too.** Append `2>&1` so error output comes back with the rest, and print context such as `uname -a`, versions or `pwd` when the environment is unknown. Don't assume the other machine's OS, shell or installed tools. Ask, or detect them with a command.
- **Keep output a sensible size.** Use `| head -n 200`, `tail`, `grep` or specific flags so the output stays useful. TextDrop handles megabytes, but you have to read all of it.
- **Avoid commands that need interaction.** Pagers, editors and prompts don't work well in this loop. Use flags like `--no-pager`, `-y` (only when that's safe) or `cat` instead of `less`.
- **Spell out anything risky.** For destructive or system-changing commands (deleting files, changing system config, `sudo`, package installs), say what the command does before the code block. Prefer read-only investigation first.
- **Never ask for secrets to be sent through.** Tell the owner to leave out tokens, passwords and private keys, and to redact them in output they relay.
