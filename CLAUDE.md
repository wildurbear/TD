# CLAUDE.md — TextDrop

## What this is

A static, client-only web app for sending text between two computers' browsers. The main use is shuttling terminal output from a machine without Claude to one with Claude and sending commands back. It's a sibling project of Squish (wildurbear/IC) and follows the same rules: plain HTML/CSS/JS, **no package.json, no build step, no backend.** Deployed to GitHub Pages from `public/`.

## Files

```
public/
  index.html     two screens: #home (create/join) and #room (log + composer)
  app.js         all logic
  style.css      dark theme, same tokens as Squish
  sw.js          cache-first app shell (same-origin GET only)
  manifest.json
  vendor/peerjs.min.js   PeerJS 1.5.5, vendored (MIT, see PEERJS-LICENSE)
  icons/         generated with PIL: white ⇄ arrows on #5865f2
.github/workflows/deploy.yml   Pages deploy (copy of Squish's)
.claude/launch.json            static server on port 8418
```

## Architecture (read before editing app.js)

- **Pairing:** room code → PeerJS ID `textdrop-v1-<code>` on the public broker `0.peerjs.com`. Each device first tries to *claim* that ID. Success means it's the **host**. An `unavailable-id` error means someone already hosts the room, so it tears down, registers with a random ID as a **guest**, and `connect()`s to the host. The host relays `msg` packets to its other guests.
- **Generations:** every (re)connect calls `teardown()`, which bumps `generation`. All Peer and DataConnection callbacks capture `gen` and bail out if it's stale. Keep this pattern for any new callback.
- **Recovery:** if a guest loses the host (close event, `peer-unavailable`, or no heartbeat for 12s), `scheduleRetry()` restarts from the top, so the guest may become the new host. If the host loses the broker, it calls `peer.reconnect()`, and open data channels keep working meanwhile. Retry backoff goes from 1.5s up to 10s.
- **Wire protocol** (objects over PeerJS `binary` serialization, which chunks large payloads automatically; connections are opened with `reliable: true`, since PeerJS defaults to unreliable):
  `{t:'hello', name}`, `{t:'ping'}` every 4s, `{t:'msg', id, text, from}`, `{t:'ack', id}`. Validate every field: data comes from another device.
- **Rendering:** message text is untrusted, so use `textContent` only and never `innerHTML`.
- **Storage:** history goes in `sessionStorage['td:history:<room>']` (capped at 200 messages, halves itself on quota errors). Device name and the auto-copy setting go in `localStorage`. Nothing else is persisted, and there's no server storage. Keep it that way.
- **Clipboard:** auto-copy uses `navigator.clipboard.writeText`. If it's blocked (no focus or user activation, which Firefox enforces), the text is kept in `pendingCopy` and copied on the next `pointerdown` or window `focus`.
- PeerJS `debug: 0` on purpose: the expected "ID is taken" step would otherwise log as console errors.

## Maintenance rules

- After any change under `public/`, **bump `CACHE` in `public/sw.js`** (currently `textdrop-v1`).
- Don't add npm, a bundler, or a CDN script. If PeerJS needs updating, replace `public/vendor/peerjs.min.js` with the `dist/peerjs.min.js` from the npm tarball (`npm pack peerjs@x.y.z`, outside the repo).
- Pages setup needs the repo to be public and Settings → Pages → Source = GitHub Actions. `enablement: true` alone can't create the site (that was true for Squish).

## Testing

There's no test suite in the repo, because Playwright would mean npm. The build was verified on 2026-12-16 with a throwaway Playwright script (headless Chromium, separate browser contexts as separate devices, against `python3 -m http.server 8418 --directory public`):
pairing in about 1s; a 394 KB, 6000-line message with tabs, emoji, and HTML-like text arrived byte-identical and wasn't rendered as HTML; delivered acks; the Copy button and auto-copy; reload keeps history and reconnects in under 1s; host leaving → guest takes over; a 3-device relay; join-code normalization ("  Amber Otter 4821 " → `amber-otter-4821`); zero console errors.
Not yet tested: real two-machine use across different networks, and Firefox/Safari (the dev machine has Firefox).
