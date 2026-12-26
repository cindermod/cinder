const GRACE = `/*
 * Shrug, a made-up plugin for Vencord
 * Copyright (c) 2024 Grace
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import definePlugin from "@utils/types";
import { Menu } from "@webpack/common";

export default definePlugin({
    name: "Shrug",
    description: "Turns :shrug: into ¯\\\\_(ツ)_/¯",
    authors: [{ name: "Grace", id: 100000000000000002n }],

    patches: [{
        find: "sendMessage(",
        replacement: {
            match: /sendMessage\\((\\i),(\\i)/,
            replace: "$self.shrug($2),$&",
        },
    }],

    shrug(message) {
        message.content = message.content.replaceAll(":shrug:", "¯\\\\_(ツ)_/¯");
    },

    contextMenus: {
        message(children, { message }) {
            children.push(
                <Menu.MenuItem
                    id="shrug-copy"
                    label="Copy with a shrug"
                    action={() => navigator.clipboard.writeText(message.content + " ¯\\\\_(ツ)_/¯")}
                />
            );
        },
    },
});`;
const DONE = GRACE.replace('import definePlugin', 'import { copyWithToast } from "@utils/clipboard";\nimport definePlugin')
  .replace('id: 100000000000000002n }]', 'id: 100000000000000002n }, { name: "Ada", id: 100000000000000001n }]')
  .replace(/ {4}patches: [\s\S]*?\n {4}\}\],\n\n {4}shrug\(message\)/, '    onBeforeMessageSend(channelId, message)')
  .replace(
    /children\.push\([\s\S]*?\n {12}\);/,
    () => `children.push(Menu.MenuItem({
                id: "shrug-copy",
                label: "Copy with a shrug",
                action: () => copyWithToast(message.content + " ¯\\\\_(ツ)_/¯"),
            }));`,
  );

export default {
  id: 'port',
  levels: {
    often: {
      aside: true,
      broken: true,
      title: 'Port a plugin from Vencord',
      what: 'You’ll turn a plugin written for Vencord into one that runs here.',
      why: 'Vencord has many plugins, and most of their logic carries over. Anything that touches the web page doesn’t, because Discord Phoenix doesn’t have one.',
      about: '`patches` rewrite webpack code, so you use a hook instead. [[JSX]] needs a build, so your own file calls the function directly. Browser objects such as `navigator` don’t exist, but Cinder has functions that do the same job.',
      code: () => GRACE,
      isNew: () => true,
      lines: [
        ['/*', 'The licence lines. They stay with the code, no matter who changes it.'],
        ['*/', 'The end of the comment.'],
        ['* Copyright', 'Whose work it is.'],
        ['* SPDX', 'The licence, in a form that programs can read.'],
        ['*', 'What the file is.'],
        ['import { copyWithToast', 'Copies text through Discord itself and says so.'],
        ['patches:', 'Changes to Discord’s web code. They do nothing here.'],
        ['authors:', 'Grace’s credit, which has to stay. The long number is a made-up ID.'],
        ['find:', 'Which webpack module to change.'],
        ['replacement:', 'What to change in it.'],
        ['match:', 'The place in that code.'],
        ['replace:', 'The new code, which calls shrug before a message is sent.'],
        ['shrug(message)', 'The logic itself. This part can stay as it is.'],
        ['<Menu.MenuItem', 'JSX. Here it becomes Menu.MenuItem({ with the same facts inside.'],
        ['id=', 'In an object, this is id: "shrug-copy", with a comma.'],
        ['label=', 'What people see.'],
        ['action=', 'What a click does. navigator doesn’t exist here.'],
        ['/>', 'The end of the element.'],
        [');', 'The end of the call.'],
      ],
      reference: ['Porting in the reference', 'port-a-vencord-plugin'],
      task: ['Remove the patches, and make `:shrug:` work in messages without them.', 'Make the menu entry copy with `copyWithToast` from `@utils/clipboard`.', 'Keep Grace’s credit and licence lines, and add yourself to the authors.'],
      hint: 'The patch called shrug(message) before each message was sent. There’s a hook that runs at exactly that moment and gets the message as its second argument.',
      fuller: 'Delete `patches` and rename `shrug(message)` to `onBeforeMessageSend(channelId, message)`, but keep its body. The element becomes `Menu.MenuItem({ id, label, action })`, and the action calls `copyWithToast` with the text.',
      show: {
        code: () => DONE,
        text: 'The logic is still Grace’s. Only how it connects to Discord has changed. Ada is made up, so use your own name.',
      },
      more: [
        ['Before you port another plugin', ['Look at its patches. If they only react to a certain moment, such as sending a message, there’s usually a hook for it.', 'If they change how something looks, check the reference for a place where you can draw.', 'The [plugin status](https://github.com/cindermod/cinder/blob/main/docs/plugin-status.md) tells you what’s already there and what isn’t possible.']],
        ['If you share a port', 'Vencord’s plugins are under the GPL, version 3 or later, and so is Cinder. You may change and share them if you keep the copyright lines and use the same licence for your version.'],
      ],
      async check({ plugin, code, send, menu, click }) {
        if (/^\s*patches\s*:/m.test(code)) return { say: 'The patches are still there. Nothing here reads them.', line: 'patches' };
        const { text } = await send('no idea :shrug:');
        if (text !== 'no idea ¯\\_(ツ)_/¯') return { say: `I sent “no idea :shrug:”, but “${text}” arrived.`, line: 'message.content =' };
        const { items } = await menu('hello');
        if (!items.length) return { say: ':shrug: works. The menu entry is missing.', line: 'contextMenus:' };
        const { copies } = await click(items[0].id);
        if (copies[0] !== 'hello ¯\\_(ツ)_/¯') return { say: `I clicked “${items[0].label}” on “hello” and got ${JSON.stringify(copies[0] ?? 'nothing')}.`, line: 'action:' };
        if (!plugin.authors.some(({ name }) => name === 'Grace') || !code.includes('Copyright (c) 2024 Grace') || !code.includes('GPL-3.0-or-later'))
          return { say: 'It works, but Grace’s name or the licence lines are gone. Those have to stay.', line: 'authors:' };
        if (plugin.authors.length < 2) return { say: 'It works, and Grace is credited. You did the port, so add yourself too.', line: 'authors:' };
        return { ok: true, say: 'It runs without patches, without JSX and without a browser, and both of you are credited.' };
      },
      learned: 'Keep the logic and the credit. Replace the patch with a hook, the element with a call and the browser with Cinder’s functions.',
    },
  },
};
