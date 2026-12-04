// Preferences a person may change in mod.json under `settings` (Better Config edits them), read by
// more than one view. mod.schema.json describes each one.
export const DEFAULT_SETTINGS = {
  agent_name: "title",
  combined: true,
  git: { recheck_every: "15s" },
};
