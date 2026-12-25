# Write a plugin for Cinder

Cinder is a client mod for Phoenix, Discord's native desktop app. A plugin is one TypeScript file in the shape of Vencord's, and it runs in QuickJS. There is no browser: no DOM, no CSS, no webpack patches, no React.

## From an empty folder to a tested plugin

1. Read what is out of scope, using read_doc with the name "agents" and the section "Out of scope".
2. Get the source and what the tests need (Git and Node.js 24 or newer):

```sh
git clone --recursive https://github.com/cindermod/cinder.git
cd cinder
git switch develop
git submodule update --init --recursive
npm ci --prefix runtime/tools
```

3. Create the plugin and its test. Replace Alice with the name of the person whose plugin it is, and ask them if you don't know it. An AI is not an author.

```sh
node runtime/tools/new-plugin.mjs MyPlugin --author Alice
```

4. Look up what you need: search_docs for a task ("message menu item"), get_api for a name ("sendBotMessage"). If get_api doesn't know a name, Cinder doesn't have it, even if Vencord does.
5. Change `runtime/plugins/myPlugin/index.ts` and `runtime/test/myPlugin_test.mjs` together.
6. Fill in `privacy` and `security`: write a short sentence for everything the plugin sends, stores or weakens. Empty lists mean that there is nothing to declare. For the rules, use read_doc with the name "writing-plugins" and the section "Privacy and security notes".
7. Run the test and the check, which tries the plugin on every system with a made-up Discord:

```sh
node runtime/test/myPlugin_test.mjs
node runtime/tools/check-plugin.mjs runtime/plugins/myPlugin/index.ts
```

8. Tell the person what you ran. These checks don't prove that the plugin works in the real Discord. If nobody has tried it there, say so.

## A complete example

`runtime/plugins/wave/index.ts`:

```ts
@@file:plugins/wave/index.ts@@
```

`runtime/test/wave_test.mjs`:

```js
@@file:test/wave_test.mjs@@
```

## What to read next

- read_doc "writing-plugins": the whole guide. It is long, so read one section at a time.
- read_doc "docs-fields": every field of a plugin. read_doc "docs-imports": every module.
- read_doc "docs-testing": tests, and what to look at before you share a plugin.
- read_doc "docs-vencord": how to port a Vencord plugin.
- read_doc "themes": a theme is one file with colours, without code.

Only clone, install, build or run something on somebody's computer if they want you to. Don't open an issue or a pull request unless they ask for it.
