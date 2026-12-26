# Tests

A test runs your plugin without Discord, in a second or two. You need [Cinder's source](https://github.com/cindermod/cinder/blob/main/docs/development.md#get-the-source) and Node.js.

```sh
npm ci --prefix runtime/tools
node runtime/tools/new-plugin.mjs MyPlugin --author Alice
node runtime/test/myPlugin_test.mjs
```

The second line creates the plugin and a first test for it. The chapter on [tests](/dev-testing) explains a test line by line.

## What a test can do

A test starts Cinder's real JavaScript with a made-up Discord behind it. Then it does what Discord would do and checks the result.

- Give the plugin an event, and check how it reacts.
- Send a message, and check the text that is sent.
- Open a menu and click your item.
- Change a setting, or turn the plugin off.

### Everything about tests {guide: Testing}

The parts that all tests share are in `runtime/test/harness.mjs`. A test fails automatically if your plugin logs an error or calls something Cinder doesn't have.

## Run the tests

```sh Only yours
node runtime/test/run_all.mjs myPlugin
```

```sh All of them
node runtime/test/run_all.mjs
```

`-v` also shows what each test prints. Run your tests this way before you share something. It leaves out things that Node.js has and Cinder doesn't, such as `Intl.DateTimeFormat`.

## Try it in Discord

A test can't tell if something looks right. [Reload while Discord runs](/docs-files#reload-while-discord-runs) shows you how to try a change quickly.

### Before you share it

- Turn the plugin off. Is everything gone? Does it come back when you turn it on again?
- Try it with an empty message, a very long one and one with emojis.
- Check [the log](/docs-files#the-log). Does it contain anything about a person?
- Fill in [privacy](/docs-fields#privacy) and [security](/docs-fields#security).
