// Linear's GraphQL API through curl, for what the helper has no action for. curl reads
// LINEAR_API_KEY from the shell environment, so the mod never sees the key.
import { exec } from "herdr";

const CURL_SCRIPT =
  'printf %s "$1" | curl -sS --max-time 20 https://api.linear.app/graphql -H "Authorization: $LINEAR_API_KEY" -H "Content-Type: application/json" --data-binary @-';

export async function linearQuery(query, variables = {}) {
  // The app's own environment has no key; an interactive shell reads it from ~/.bashrc, as the helper does.
  const result = await exec("bash", ["-ic", CURL_SCRIPT, "bash", JSON.stringify({ query, variables })], { timeout: 30000 });
  let answer;
  try {
    answer = JSON.parse(result.stdout);
  } catch {
    throw new Error(result.stderr?.trim() || "Linear gave no answer.");
  }
  if (answer.errors?.length) throw new Error(answer.errors[0].message);
  return answer.data;
}
