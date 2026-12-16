# CLAUDE.md: TextDrop

The project instructions for all AI agents are in AGENTS.md. Keep project facts there, not here:

@AGENTS.md

## Claude Code specifics

- `.claude/launch.json` has a `textdrop` preview config (`python3 -m http.server 8418 --directory public`). Use `http://localhost:8418`, not `127.0.0.1`: the clipboard API and the service worker need a secure context.
- `gh` is authenticated on this machine, so deploy runs can be checked with `gh run list -R wildurbear/TD`.
