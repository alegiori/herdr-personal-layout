# Personal

A dark, "ocean" themed Herdr window for working on many repos with coding agents. A narrow left sidebar lists spaces and agents, a tab bar with back/forward arrows sits on top, and a right-hand panel stack (hidden until opened) holds files, Linear issues, repos, notes, Todo and Teams chat notifications. A status bar at the bottom shows usage limits and Spotify.

## What you see

- Left sidebar, 268px: a brand block (46px), the Spaces / Agents lists, and a 37px footer.
- Top row, 42px: back/forward arrows (76px), the tab bar, and a panel toggle (36px).
- Centre: the active tab's panes.
- Right panel, 368px, hidden by default: one panel at a time, picked from the tab bar.
- Bottom row, 28px: workspace status, usage limits (355px) and Spotify (250px).
- Theme `ocean` (`themes/ocean.json`), canvas background, blurred window, no system title bar.

## How it behaves

- The panel stack shows one of: Files (`file-browser`), Issues (`linear-issues`, Linear), Repos (`hurbie`), QRSPI task panel (`qrspi`), Notes (`quick-notes`), Todo (`todo`, Google Tasks), Teams chat notifications (`teams-chat-notifications`).
- The Repos panel groups hurbie repos by area or feature, opens a changes card for every repo with pending changes, and offers stage, discard, commit, sync and merge.
- The sidebar's bell button opens the agent inbox (`huntaway-inbox`, if installed) and shows a red dot while an agent is blocked or done.

## Built from

- Layout: `layouts/Personal.json`, cloned from Herdr's `main` layout (0.1.18). Theme: `themes/ocean.json`.
- Mods, all in `mods/`: `back-and-forward` (PostHog, MIT), `file-browser`, `sidebar`, `better-tabs`, `linear-issues`, `hurbie`, `qrspi`, `quick-notes`, `todo`, `spotify-mpris` (Jeff Arese, MIT), `teams-chat-notifications`, `usage-limits`, `disk-usage`.
- Shipped Herdr mods used and not included: `workspace-chrome`, `workspace-status`, `pane`.

## Watch out

- Not included: the compiled helper `mods/linear-issues/bin/herdr-linear`. The Issues panel needs it from its original source.
- `hurbie` assumes a hurbie workspace (`~/hurbie_contexts/<name>`) and a GitLab token on the machine. It runs `git` and `curl`.
- `teams-chat-notifications` needs Linux with D-Bus (`busctl`) and Python 3. It saves Teams' desktop notifications and sender photos under the Herdr home's data folder. It does not sign in to Microsoft.
- `linear-issues` needs a Linear sign-in. `usage-limits`, `disk-usage` reads local agent session files. `spotify-mpris` needs Linux MPRIS.
- Several mods run programs (`exec`) and reach the network.

## Done when

- `herdr-app check` passes for each folder in `mods/`.
- `layout.switch {name: "Personal"}` shows the three regions: sidebar, tab bar with work area, status bar.
- Opening the Repos panel lists the repos of a hurbie workspace.
