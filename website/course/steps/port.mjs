const GRACE = `/*
 * Shrug, a made-up plugin in Vencord's style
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
      what: 'You turn a plugin written for Vencord into one that runs here.',
      why: 'Vencord has many plugins, and most of the logic in them carries over. What doesn’t is everything that touches the web page: Discord Phoenix has none.',
      about: 'This one shows the three usual cases. `patches` rewrite Discord’s webpack code, and there is none here: use a hook. [[JSX]] needs a build: in [[Cinder’s repository|repository]] a .tsx file is fine, in a file of your own you call the function. And browser objects such as `navigator` or `document` don’t exist: Cinder has functions for what they did.',
      code: () => GRACE,
      isNew: () => true,
      lines: [
        ['/*', 'The licence lines. They stay with the code, whoever changes it.'],
        ['*/', 'The end of the comment.'],
        ['* Copyright', 'Whose work it is.'],
        ['* SPDX', 'The licence, in a form that programs can read.'],
        ['*', 'What the file is.'],
        ['import { copyWithToast', 'Copies text through Discord itself, and says so.'],
        ['patches:', 'Changes to Discord’s web code. They do nothing here.'],
        ['find:', 'Which webpack module to change.'],
        ['replacement:', 'What to change in it.'],
        ['match:', 'The place in that code.'],
        ['replace:', 'The new code: it calls shrug before a message is sent.'],
        ['shrug(message)', 'The logic itself. This part can stay as it is.'],
        ['<Menu.MenuItem', 'JSX. Here it becomes Menu.MenuItem({ with the same facts inside.'],
        ['id=', 'In an object this is id: "shrug-copy", with a comma.'],
        ['label=', 'What people see.'],
        ['action=', 'What a click does. navigator doesn’t exist here.'],
        ['/>', 'The end of the element.'],
        [');', 'The end of the call.'],
      ],
      task: 'Make all of it work here: `:shrug:` in messages, and the menu entry with `copyWithToast` from `@utils/clipboard`. Take the patches out. Keep Grace’s credit and licence lines, and add yourself to the authors.',
      hint: 'The patch called shrug(message) before each message was sent. There is a hook that is called at exactly that moment and gets the message as its second input.',
      fuller: 'Delete the whole `patches` entry and rename `shrug(message)` to `onBeforeMessageSend(channelId, message)`: its body stays. Replace the element by `Menu.MenuItem({ id: "shrug-copy", label: "Copy with a shrug", action: () => ... })`. For the action, import `copyWithToast` from "@utils/clipboard" and call it with the text. In `authors`, put a comma after Grace’s entry and add your own.',
      show: {
        code: () => DONE,
        text: 'The logic is still Grace’s, and only the ways in and out changed. Ada is made up: use your own name.',
      },
      more: [
        ['How do I know if a plugin can be ported?', 'Look at its patches. If they only get at a moment, such as sending a message, there is mostly a hook for it. If they change how something looks, check the reference for a place to draw in. The [plugin status](https://github.com/cindermod/cinder/blob/main/docs/plugin-status.md) says what is there already and what can’t be done.'],
        ['What about the licence?', 'Vencord’s plugins are under the GPL, version 3 or later, and so is Cinder. You may change and share them if the copyright lines stay and your version is under the same licence.'],
      ],
      async check({ plugin, code, send, menu, click }) {
        if (/^\s*patches\s*:/m.test(code)) return { say: 'The patches are still there. Nothing here reads them.', line: 'patches' };
        const { text } = await send('no idea :shrug:');
        if (text !== 'no idea ¯\\_(ツ)_/¯') return { say: `I sent “no idea :shrug:”, and “${text}” arrived.`, line: 'message.content =' };
        const { items } = await menu('hello');
        if (!items.length) return { say: ':shrug: works. The menu entry is missing.', line: 'contextMenus:' };
        const { copies } = await click(items[0].id);
        if (copies[0] !== 'hello ¯\\_(ツ)_/¯') return { say: `I clicked “${items[0].label}” on “hello” and got ${JSON.stringify(copies[0] ?? 'nothing')}.`, line: 'action:' };
        if (!plugin.authors.some(({ name }) => name === 'Grace') || !code.includes('Copyright (c) 2024 Grace') || !code.includes('GPL-3.0-or-later'))
          return { say: 'It works. But Grace’s name or the licence lines are gone, and those have to stay.', line: 'authors:' };
        if (plugin.authors.length < 2) return { say: 'It works, and Grace is credited. You did the port, so add yourself too.', line: 'authors:' };
        return { ok: true, say: 'It runs without patches, without JSX and without a browser, and both of you are credited.' };
      },
      learned: 'Keep the logic and the credit. Replace the patch by a hook, the element by a call, the browser by Cinder’s functions.',
    },
  },
};
