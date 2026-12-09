// Actions on the window and on the Claude terminal. Artifacts are only read, never written.
import { agents, focused, hc, run, panes } from "herdr";

const isClaude = (agent) => agent.program?.key === "claude" || /claude/i.test(agent.app ?? "");

// The Claude agent to send commands to: the focused one, else the most recently active one.
// Falls back to the last focused terminal (a Claude inside the container may not report as an agent).
export function pickTarget(lastTerminal) {
  const claudes = agents().filter(isClaude);
  const agent = claudes.find((a) => a.focused) ?? [...claudes].sort((a, b) => b.seq - a.seq)[0];
  if (agent) return { terminal: agent.address, label: `${agent.program?.name ?? "Claude"} · ${agent.tab_name || agent.space_name}` };
  return lastTerminal ? { terminal: lastTerminal, label: `terminal ${lastTerminal}` } : null;
}

export function focusedTerminal() {
  return focused()?.terminal ?? null;
}

// A fresh session clears the conversation first, so research never sees the ticket.
export async function sendCommand(terminal, command, fresh, cx) {
  if (fresh) {
    const cleared = await hc(["send", terminal, "/clear"]);
    if (cleared.code !== 0) return cleared;
    await cx.sleep(1500);
  }
  return hc(["send", terminal, command]);
}

// One viewer pane at a time: close the open one before showing the next artifact.
export function openArtifact(path) {
  for (const pane of panes().filter((p) => p.mod === "qrspi")) run("pane.close", { pane: pane.pane });
  run("pane.split", { direction: "right", mod: "qrspi", props: { file: path } });
}
