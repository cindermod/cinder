// How to add the MCP server in each AI tool, from the official documentation of each (looked up on 2026-12-26). A tool is
// only here if its own page shows exactly these steps, or if we tried them. "Something else" has the address for the rest.
import about from './tools.json' with { type: 'json' };

export const { address } = about;
const json = JSON.stringify({ mcpServers: { cinder: { url: address } } });
const command = (text) => ({ steps: ['Run this command in a terminal.'], copy: text, what: 'the command' });

export const aiTools = [
  // https://code.claude.com/docs/en/mcp
  { id: 'claude-code', name: 'Claude Code', ...command(`claude mcp add --transport http cinder ${address}`) },
  // https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp
  {
    id: 'claude', name: 'Claude (web and app)', copy: address, what: 'the address',
    steps: ['Open claude.ai/customize/connectors.', 'Choose “+ Add”, then “Add custom connector”.', 'Paste this address and choose Continue.', 'Set “Sign-in method” to “No sign-in” and choose Add.', 'In a chat, choose +, then Connectors, and turn it on.'],
    note: 'The free plan includes one custom connector. On Team and Enterprise plans, an owner adds it under Organization settings, Connectors. On Enterprise, someone with a role that allows it can add it too.',
  },
  // https://learn.chatgpt.com/docs/extend/mcp
  { id: 'codex', name: 'Codex', ...command(`codex mcp add cinder --url ${address}`) },
  // https://cursor.com/docs/context/mcp (leads to docs.grok.com/build/agents-window/mcp)
  { id: 'cursor', name: 'Cursor', copy: json, what: 'the file', steps: ['Save this as .cursor/mcp.json in your project folder. If the file already exists, add the “cinder” part to it.'] },
  // https://code.visualstudio.com/docs/agents/reference/mcp-configuration. It says that .vscode/mcp.json is only for older setups.
  {
    id: 'vscode', name: 'VS Code with GitHub Copilot', copy: JSON.stringify({ mcpServers: { cinder: { type: 'http', url: address, tools: ['*'] } } }), what: 'the file',
    steps: ['Save this as .mcp.json in your project folder. If the file already exists, add the “cinder” part to it.'],
  },
  // https://docs.github.com/en/copilot/how-tos/copilot-cli/customize-copilot/add-mcp-servers
  { id: 'copilot-cli', name: 'Copilot CLI', ...command(`copilot mcp add --transport http cinder ${address}`) },
  // https://geminicli.com/docs/tools/mcp-server/
  { id: 'gemini-cli', name: 'Gemini CLI', ...command(`gemini mcp add --transport http cinder ${address}`), note: 'Google replaced Gemini CLI with Antigravity CLI for free and Google One accounts.' },
  // https://antigravity.google/docs/mcp
  {
    id: 'antigravity', name: 'Antigravity', copy: address, what: 'the address',
    steps: ['Open Plugins, then Installed, then MCP Servers.', 'Click “Add MCP Server” (+), then “+ Custom”.', 'Paste this address as the Server URL and click Continue.', 'Click Add.'],
  },
  // https://www.jetbrains.com/help/ai-assistant/mcp.html
  {
    id: 'jetbrains', name: 'JetBrains AI Assistant', copy: json, what: 'the settings',
    steps: ['Open Settings and go to Tools, AI Assistant, Model Context Protocol (MCP).', 'Choose Add, then HTTP, and paste this.', 'Choose OK, then Apply.'],
  },
  // https://developers.openai.com/api/docs/guides/developer-mode and https://help.openai.com/en/articles/12584461
  {
    id: 'chatgpt', name: 'ChatGPT (web)', copy: address, what: 'the address',
    steps: ['Open chatgpt.com/plugins, choose + and then “Add custom MCP server”.', 'Name it Cinder and paste this address as the Server URL.', 'Choose “No authentication”.', 'ChatGPT warns you that an untrusted server could steal what you share, or trick ChatGPT into changing or deleting data. If you trust Cinder, select “I understand and want to continue”, then “Create as a plugin”.', 'Install the plugin.'],
    note: 'According to OpenAI’s help page, this works on Business, Enterprise and Edu. On Business, only admins and owners can add it. On Enterprise and Edu, an admin has to allow it for other members.',
  },
];
