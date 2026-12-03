export const product = {
  name: 'Legatus',
  baselineTools: ["find_action", "list_jobs", "read_result"],
  updateTool: "update_status",
  updateToolsSince: "0.1.9",
  mcpName: 'legatus-mcp',
  repo: 'Draciste/Legatus',
  id: 1470803594,
  minimum: '22.0.0',
  meta: 'scripts/RELEASE.json',
  runtime: 'scripts/agents-sdk',
  cli: 'scripts/openai-agents.mjs',
  mcp: 'scripts/openai-workbench-mcp.mjs',
  updater: 'scripts/update',
  verify: 'scripts/release-status.mjs',
  skill: 'SKILL.md'
};
