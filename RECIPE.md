# Personal

A dark, "ocean" themed Herdr window for working on many repos with coding agents. A narrow left sidebar lists spaces and agents, a tab bar with back/forward arrows sits on top, and a right-hand panel stack (hidden until opened) holds files, git changes, Linear issues, repos, a git graph, notes and Teams chats. A status bar at the bottom shows usage limits and Spotify.

## What you see

- Left sidebar, 268px: a brand block (46px), the Spaces / Agents lists, and a 37px footer.
- Top row, 42px: back/forward arrows (76px), the tab bar, and a panel toggle (36px).
- Centre: the active tab's panes.
- Right panel, 368px, hidden by default: one panel at a time, picked from the tab bar.
- Bottom row, 28px: workspace status, usage limits (355px) and Spotify (250px).
- Theme `ocean` (`themes/ocean.json`), canvas background, blurred window, no system title bar.

## How it behaves

- The panel stack shows one of: Files (`better-files`), Changes (`gitview`), Issues (`linear-issues`, Linear), Repos (`hurbie-repos`), Git graph (`git-graph`), Notes (`quick-notes`), Teams (`teams-chats`).
- The Repos panel groups hurbie repos by area or feature, opens a changes card for every repo with pending changes, and offers stage, discard, commit, sync and merge.
- The sidebar's bell button opens the agent inbox (`huntaway-inbox`, if installed) and shows a red dot while an agent is blocked or done.

## Built from

- Layout: `layouts/Personal.json`, cloned from Herdr's `main` layout (0.1.18). Theme: `themes/ocean.json`.
- Mods, all in `mods/`: `back-and-forward` (PostHog, MIT), `better-files`, `better-sidebar`, `better-tabs`, `linear-issues`, `git-graph`, `gitview`, `hurbie-repos`, `quick-notes`, `spotify-mpris` (Jeff Arese, MIT), `teams-chats`, `usage-limits`, `workspace-status-left` (a clone of Herdr's `workspace-status`).
- Shipped Herdr mods used and not included: `workspace-chrome`.

## Watch out

- Not included: the compiled helpers `mods/gitview/bin/herdr-gitview` and `mods/linear-issues/bin/herdr-linear`, and `mods/gitview/config.json` (it holds machine paths). The Changes and Issues panels need them from their original sources.
- `hurbie-repos` assumes a hurbie workspace (`~/hurbie_contexts/<name>`) and a GitLab token on the machine. It runs `git` and `curl`.
- `teams-chats` signs in to Microsoft Graph with a device code and keeps its token under the Herdr home's `data/`.
- `linear-issues` needs a Linear sign-in. `usage-limits` reads local agent session files. `spotify-mpris` needs Linux MPRIS.
- Several mods run programs (`exec`) and reach the network.

## Done when

- `herdr-app check` passes for each folder in `mods/`.
- `layout.switch {name: "Personal"}` shows the three regions: sidebar, tab bar with work area, status bar.
- Opening the Repos panel lists the repos of a hurbie workspace.
