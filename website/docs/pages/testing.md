# Tests

A test runs your plugin without Discord, in a second or two. You need [Cinder's source](https://github.com/cindermod/cinder/blob/main/docs/development.md#get-the-source) and Node.js for it.

```sh
npm ci --prefix runtime/tools
node runtime/tools/new-plugin.mjs MyPlugin --author Alice
node runtime/test/myPlugin_test.mjs
```

The second line writes the plugin and a first test for it. The chapter about [tests](/dev-testing) explains each line of one.

## What a test can do

A test starts Cinder's real JavaScript with a made-up Discord behind it. Then it does what Discord would do, and looks at the result.

- Give the plugin an event, and look at what it made of it.
- Send a message, and look at the text that goes out.
- Open a menu, and click your item.
- Change a setting, or switch the plugin off.

### Everything about tests {guide: Testing}

The parts that all tests share are in `runtime/test/harness.mjs`. A test fails by itself when your plugin logs an error or calls something that Cinder doesn't have.

## Run the tests

```sh Only yours
node runtime/test/run_all.mjs myPlugin
```

```sh All of them
node runtime/test/run_all.mjs
```

`-v` also shows what each test prints. Run it this way before you share something: it leaves out things that Node.js has and Cinder doesn't, such as `Intl.DateTimeFormat`.

## Try it in Discord

A test can't see if something looks right. [Reload while Discord runs](/docs-files#reload-while-discord-runs) says how to try a change quickly.

### Before you share it

- Switch the plugin off and on again. Is everything gone, and does it come back?
- Try it with an empty message, a very long one and with emojis.
- Look into [the log](/docs-files#the-log). Is there anything of a person in it?
- Fill in [privacy](/docs-fields#privacy) and [security](/docs-fields#security).
