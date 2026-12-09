# Personal: a Herdr layout

A dark, ocean-themed [Herdr](https://herdr.dev) window for working on many repos with coding agents.

![Personal layout](preview.png)

## What it gives you

- **Sidebar:** spaces and agents, with an inbox bell that shows a red dot while an agent is blocked or done.
- **Top bar:** back and forward arrows, a tab bar, and a toggle for the right-hand panel.
- **Right panel**, one at a time: Files, Linear issues, Hurbie repos, QRSPI, Notes, Todo (Google Tasks) and Teams chat notifications.
- **Bottom bar:** workspace status, agent usage limits and Spotify.

The QRSPI panel shows the current task, its artifacts and the next command to send to Claude.

The Hurbie repos panel groups repos by area or feature. It opens a changes card for each repo with pending changes, with stage, discard, commit, sync and merge.

## Install

Needs Herdr 0.1.18 or newer. Copy the folders into your Herdr home and switch to the layout:

```sh
cp layouts/Personal.json ~/.config/herdr-app/layouts/
cp themes/ocean.json ~/.config/herdr-app/themes/
cp -r mods/* ~/.config/herdr-app/mods/
herdr-app do layout.switch '{"name":"Personal"}'
```

Back up your own `mods/` first, because a mod with the same name is overwritten.

## What is not included

- Herdr's own mods (`workspace-chrome`, `pane`): they ship with Herdr.
- The compiled helper `mods/linear-issues/bin/herdr-linear`. The Issues panel needs it from its original source.

## Things to know

- Several mods run programs and reach the network: `hurbie` (`git`, `curl`, a GitLab token), `teams-chat-notifications` (a Python helper that listens to desktop notifications on the session bus), `linear-issues` (Linear sign-in) and `usage-limits` (local agent session files).
- `todo` signs in to Google Tasks with your own Google client file, which it reads from your home folder. No keys are in this repo.
- `hurbie` expects a hurbie workspace in `~/hurbie_contexts/<name>`.
- `spotify-mpris` needs Linux MPRIS.

## Credits and licenses

- `back-and-forward`: PostHog Inc, MIT.
- `spotify-mpris`: Jeff Arese, MIT.
- The icons in `hurbie` and `quick-notes` are drawn after [Lucide](https://lucide.dev) (ISC).
- The other mods have no license file. Check with their authors before reusing them.

See [RECIPE.md](RECIPE.md) for the brief to rebuild this layout from scratch.
