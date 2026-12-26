# Cinder for AI agents

Read this first when you work on Cinder, write a plugin for it, or help somebody use it. It is for the AI of anybody: a person
with a fork of Cinder, their own computer and their own Discord. It says what Cinder is, what belongs in it, what you can do,
where things are and how to check your work. It is short on purpose: follow the links for details, and trust the code
over a text when they disagree.

## What Cinder is

- A client mod for **Phoenix, Discord's native desktop app**. Phoenix is written in Rust and draws its own interface.
  There is no browser in it: no DOM, no CSS, no webpack, no Electron.
- Plugins are TypeScript in the shape of Vencord's (`definePlugin`, `definePluginSettings`). They run in QuickJS, not in Node or a
  browser. JSX becomes Cinder's own elements, not React.
- C++ in `runtime/` connects the plugins to Phoenix. A **patch map** says where Discord's functions are in one exact Discord build.
- What is new in each version, and what is planned for the next one: [changelog](https://cinder.inimi.dev/changelog).
- Licence: GPL-3.0-or-later. Work from Vencord keeps its authors and its licence lines.

Not the same thing: Vencord and other mods for Discord's web-based app. Their plugin ideas often carry over, their patches don't.

## Look things up

`https://cinder.inimi.dev/mcp` is a remote MCP server with these docs and the plugin API. It is read-only and doesn't need a login.
Its tools: `start_here` (call it before you write a plugin), `search_docs`, `read_doc`, `get_api`, `list_plugins` and `get_plugin`.
How to add it: [docs/mcp.md](docs/mcp.md).

## In scope

- Plugins, new or ported, that change how Discord looks or works for the person who turned them on.
- Themes, settings, the installers and the updater.
- Making a feature work on another system or a newer Discord build.
- Tests, documentation, clearer texts, accessibility, speed.

## Out of scope

Don't write these for Cinder, also not as an example or "only for testing":

- Reading, showing, storing or sending somebody's Discord login token, password or codes.
- Sending messages, friend requests, reactions or joins in bulk or without the person asking for each, and anything to raid or harass.
- Getting at what Discord's server doesn't give the account, or pretending to be another account.
- Buying things for free, or changing what others are charged.
- Hiding from people what a plugin does: undeclared outside services, tracking, code that is loaded later and never shown.
- Getting past virus protection, or telling people to turn it off.
- Discord's own files, in the repository or in an example.

Not sure? Tell the person you work for, so they can ask in an issue or in the [Discord server](https://discord.gg/qjFwxh7JRA)
before you build it. A security problem never goes there: [SECURITY.md](SECURITY.md) says how to report it.

## What you can do

- Write a plugin or a theme, or port one.
- Fix something, or make a text, a test or a guide better.
- Find a function in a new Discord build and improve the code that looks for it:
  [make a map for a new Discord build](docs/patch-maps.md#make-a-map-for-a-new-discord-build).
- Build Cinder from the checkout and try it on your person's computer, once they agree: Discord restarts for it, and client mods
  are against Discord's terms.
- Prepare a pull request against `develop`, and open it once your person wants one. The team reviews it and does the rest.

Don't open an issue or a pull request, post anything or write to anybody unless the person you work for told you to.

## Where things are

| Path | What it is |
| --- | --- |
| `runtime/plugins/<name>/` | One folder for each plugin, `index.ts` or `index.tsx` |
| `runtime/js/` | The plugin API: `@api`, `@utils`, `@webpack/common`, and Cinder's own `cinder/` |
| `runtime/core/`, `runtime/ui/`, `runtime/platform/` | The C++ side |
| `runtime/test/` | Tests that run without Discord |
| `patcher/`, `scanner/` | Finding Discord's functions in a new build, and patch maps |
| `launcher/`, `install/`, `installer/` | Start, updates, install scripts, installer windows |
| `tools/` | Checks for titles, private details, versions and tests |
| `website/` | cinder.inimi.dev |
| `docs/` | The details. Start with the files in the next table |

| You want to | Read |
| --- | --- |
| write or port a plugin | [docs/writing-plugins.md](docs/writing-plugins.md), then a small plugin such as `runtime/plugins/textReplace` |
| know if a Vencord plugin works here | [docs/plugin-status.md](docs/plugin-status.md) |
| write a plugin for desktop and phone | [docs/portable-plugin/README.md](docs/portable-plugin/README.md) |
| write a theme | [docs/themes.md](docs/themes.md). A person can also make one in the [theme builder](https://cinder.inimi.dev/theme-builder) |
| build Cinder | [docs/building.md](docs/building.md), [docs/development.md](docs/development.md) |
| understand patch maps, or make one for a new Discord build | [docs/patch-maps.md](docs/patch-maps.md) |
| help somebody install it | [docs/install.md](docs/install.md) |
| send a change | [CONTRIBUTING.md](CONTRIBUTING.md) |

Files in `docs/` with `research` or `plan` in their name are notes from the time they were written. Addresses and names in them
may be old.

## Get the source

```sh
git clone --recursive https://github.com/YOUR-NAME/cinder.git && cd cinder       # your person's fork
git remote add upstream https://github.com/cindermod/cinder.git
git fetch upstream
git switch --no-track -c my-change upstream/develop
git submodule update --init --recursive
```

New work starts from `develop`. A new fork often has only one branch, and it gets old, so take `develop` from
`upstream`. Without a fork, clone `cindermod/cinder` itself: everything but the pull request works the same.

## Write a plugin

```sh
npm ci --prefix runtime/tools
node runtime/tools/new-plugin.mjs ShowMeTheTime --author Example
node runtime/test/showMeTheTime_test.mjs
node runtime/tools/build_plugins.mjs --only showMeTheTime
```

None of this needs Discord, an account or a C++ compiler. Then change the plugin and its test together.

- Use only what [docs/writing-plugins.md](docs/writing-plugins.md) lists. If it isn't there or in `runtime/js`, it doesn't exist: don't guess
  a name from Vencord. `patches`, CSS and React components don't work.
- Everything a plugin adds has to be gone after it is turned off.
- Log no messages, names, ids or addresses. For an error, log the error object: `console.warn("[Name] what failed", e)`.
- `authors` names the people whose work it is. Ask who that is. An AI is not an author.
- Say in the description what somebody gets, and in the pull request which outside services it contacts.

## Before you say it's done

```sh
node runtime/test/<name>_test.mjs                            # the tests of what you changed
node tools/commit-title.mjs --range upstream/develop..HEAD   # titles: plugin(Name): add ...
node tools/private-check.mjs --range upstream/develop..HEAD  # nothing private, no AI lines
```

- A pull request goes against `develop`. [CONTRIBUTING.md](CONTRIBUTING.md) says what belongs in it.
- No line that credits an AI or links to a session, in commits, pull requests, issues or reviews.
- Say what you ran and what you didn't. A test with a made-up Discord doesn't show that it works in the real one: if nobody has
  tried it there, write that.

## Help somebody use Cinder

- Cinder comes only from [github.com/cindermod/cinder](https://github.com/cindermod/cinder) and
  [cinder.inimi.dev](https://cinder.inimi.dev). Don't name any other download, and don't make up a version: look at the releases page.
- Client mods are against Discord's terms. Say so when somebody asks whether it is safe for their account.
- The log is `cindercore.log` (`vpcore.log` before 1.0.0): `%LOCALAPPDATA%\Cinder\` on Windows, `~/.local/share/cinder/` on Linux. On a Mac it is `cinder.log`. Tell people to read it before they
  share it, and never ask for a login, a token or a code.
- What Cinder contacts and stores: [SECURITY.md](SECURITY.md#what-cinder-contacts).
