# TextDrop

Send text directly between two computers' browsers. Paste in command output on one machine and it shows up on the other with a **Copy** button. Then send a reply back. There's no Pastebin, no size limit to work around, no account, and nothing is stored on a server.

Built for this loop: run commands on a computer that doesn't have Claude, drop the output to the computer that does, and send the next command back.

**Live URL: https://wildurbear.github.io/TD/**

## How to use it

1. On either computer, open the site and click **Create a room**. You get a code like `amber-otter-4821` and a link.
2. On the other computer, open that link, or open the site and type the code into **Join**.
3. When the dot turns green ("Connected to …"), paste text into the box and press **Ctrl+Enter** (⌘+Enter on Mac).

Tips:

- **Bookmark the room link** on both machines. Opening the bookmark on both sides reconnects them, and the same code can be reused for as long as you like.
- **Paste & send** reads your clipboard and sends it in one click. The browser may ask for permission the first time.
- **Auto-copy incoming** puts each new message on your clipboard. If the browser blocks that because the window isn't focused, the next click on the page copies it.
- **Drop a text file** onto the page to load it into the box.
- **Wrap** toggles line wrapping for wide output, and **Expand** shows a long message in full.
- **You: …** (top right) renames this device. The other side sees that name.

## Using it with an AI assistant

The typical loop looks like this:

1. On the computer **with** the assistant, ask it for a command and send that command through TextDrop.
2. On the computer **without** the assistant, click **Copy**, run the command in a terminal, and copy the full output.
3. Click **Paste & send** to send the output back. On the assistant's side, click **Copy** (or turn on **Auto-copy incoming**) and paste the output into the chat.

Tips for smoother round trips:

- Add `2>&1` to commands so error messages come back along with normal output.
- On Linux you can copy output straight from the terminal without selecting it: `some-command 2>&1 | xclip -selection clipboard` (X11) or `| wl-copy` (Wayland). On macOS use `| pbcopy`, and on Windows `| clip`. Then click **Paste & send**.
- Tell the assistant up front which OS and shell the other computer uses.
- Don't send passwords, API tokens or private keys. Redact them from output first.

If you use an AI coding agent on this repo, its instructions are in [`AGENTS.md`](AGENTS.md). That file also includes guidance for an assistant on how to give commands that work well in this relay loop.

## How it works

- **Pairing:** both browsers register with the free public [PeerJS](https://peerjs.com) broker (`0.peerjs.com`) using an ID made from the room code. The broker only swaps connection details and never sees your text.
- **Transfer:** text goes over a direct **WebRTC data channel** between the two browsers and is DTLS-encrypted end to end. If a direct path is impossible (for example on some strict corporate networks), PeerJS falls back to its TURN relay. That relay only forwards encrypted packets and stores nothing.
- **Storage:** messages live only in the open tab (`sessionStorage`). Close the tab and they're gone. **Leave** wipes them immediately.
- **Rooms:** the first device in a room becomes its host. If the host leaves, another device takes over automatically. Three or more devices also work, because the host relays messages between them.

Anyone who knows the room code can join, so treat the code like a temporary password. Every connected device is listed in the green status line at the top.

## Tech stack

Plain HTML, CSS, and JavaScript. There's no framework, no npm, and no build step. The only dependency is PeerJS 1.5.5, which is saved in `public/vendor/peerjs.min.js` so nothing loads from a CDN. It's a PWA, so you can install it from the browser's address bar.

## Run locally

```
python3 -m http.server 8418 --directory public
```

Open `http://localhost:8418` in two different browsers, or in one normal window and one private window. Use `localhost`, not `127.0.0.1`: the clipboard and service-worker features need a secure context.

## Deploy

`.github/workflows/deploy.yml` publishes `public/` to GitHub Pages on every push to `main`. Pages is already set up for this repo: it's public, and **Settings → Pages → Source** is set to **GitHub Actions**. If deploys ever start failing at the "configure-pages" step, check that setting first.

After changing anything in `public/`, bump `CACHE` in `public/sw.js`, or installed copies keep serving the old version.
