# Personal: a Herdr layout

A dark, ocean-themed [Herdr](https://herdr.dev) window for working on many repos with coding agents.

![Personal layout](preview.png)

The preview blurs the terminal and space names, which were private. Only the layout's chrome is readable.

## What it gives you

- **Sidebar:** spaces and agents, with an inbox bell that shows a red dot while an agent is blocked or done.
- **Top bar:** back and forward arrows, a tab bar, and a toggle for the right-hand panel.
- **Right panel**, one at a time: Files, Changes, Linear issues, Hurbie repos, Git graph, Notes and Teams chats.
- **Bottom bar:** workspace status, agent usage limits and Spotify.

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

- Herdr's own mods (`workspace-chrome`, `pane`, `changes`): they ship with Herdr.
- The compiled helpers `mods/gitview/bin/herdr-gitview` and `mods/branch-issue/bin/herdr-linear`. The Changes and Issues panels need them from their original sources.

## Things to know

- Several mods run programs and reach the network: `hurbie-repos` (`git`, `curl`, a GitLab token), `teams-chats` (Microsoft Graph sign-in), `branch-issue` (Linear sign-in) and `usage-limits` (local agent session files).
- `hurbie-repos` expects a hurbie workspace in `~/hurbie_contexts/<name>`.
- `spotify-mpris` needs Linux MPRIS.

## Credits and licenses

- `back-and-forward`: PostHog Inc, MIT.
- `spotify-mpris`: Jeff Arese, MIT.
- `git-graph` icons are drawn after [Lucide](https://lucide.dev) (ISC).
- The other mods have no license file. Check with their authors before reusing them.

See [RECIPE.md](RECIPE.md) for the brief to rebuild this layout from scratch.
