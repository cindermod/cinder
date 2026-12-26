# Cinder's docs for AI tools

`https://cinder.inimi.dev/mcp` is a remote MCP server. Once you add it to your AI tool, the tool can read Cinder's docs while it
helps you write a plugin or a theme. They are the same docs as on [cinder.inimi.dev](https://cinder.inimi.dev/docs).

- It's read-only. It can't change anything, and it doesn't see your files.
- You don't need a login or a key.
- Our server's log shows that your tool sent a request, but not what it asked for. See [Privacy](https://cinder.inimi.dev/privacy#server).

## Add it

[Pick your AI tool](https://cinder.inimi.dev/developers#ai) and copy its command or address. In any other tool, add the address above as a remote MCP server ("streamable HTTP") without a login.

Then ask your AI for something, for example: "Write a Cinder plugin that turns `->` into an arrow in my messages. Start with start_here."

## What it can do

- `start_here`: walks you from an empty folder to a tested plugin, with a complete example. Read it before you write a plugin.
- `search_docs`: searches all of Cinder's docs for your words.
- `read_doc`: returns a page of the docs, or one section of it.
- `get_api`: describes one export, field or module that a plugin can use. If it isn't listed, Cinder doesn't have it.
- `list_plugins`: lists the plugins that come with Cinder and how well each one works on every system.
- `get_plugin`: tells you what a plugin does, what it says about privacy and security, and where to find its source.

AI tools make mistakes, even with these docs. Read what your AI wrote, and run the test and the check from `start_here`.

## Without MCP

If your AI can't connect to a docs server, give it one of these:

- [llms.txt](https://cinder.inimi.dev/llms.txt): a list of our docs.
- [agents.txt](https://cinder.inimi.dev/agents.txt): what Cinder is, what is in scope and how to check the work.
- [llms-full.txt](https://cinder.inimi.dev/llms-full.txt): all of the docs in one file.
