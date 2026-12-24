import { addAtEnd, addImport, change } from '../edit.mjs';
import { withSettings } from './setting.mjs';

const SETTINGS = `const settings = definePluginSettings({
    words: {
        type: OptionType.STRING,
        description: "Hold back messages with one of these words, separated by commas",
        default: "TODO, WIP",
    },
    tell: {
        type: OptionType.BOOLEAN,
        description: "Say why a message was held back",
        default: true,
    },
});`;
const MENU = `    contextMenus: {
        message(children, { message }) {
            // Your entry goes here.
        },
    },`;
const LINK = `            const guild = message.guild_id ?? ChannelStore.getChannel(message.channel_id)?.guild_id ?? "@me";
            const link = \`https://discord.com/channels/\${guild}/\${message.channel_id}/\${message.id}\`;
            children.push(Menu.MenuItem({
                id: "draft-link",
                label: "Copy message link",
                icon: "Copy",
                action: () => copyWithToast(link),
            }));`;
const HOOK = `        const words = settings.store.words.split(",").map(word => word.trim()).filter(Boolean);
        const found = words.find(word => {
            const safe = word.replace(/[.*+?^\${}()|[\\]\\\\]/g, "\\\\$&");
            return new RegExp("\\\\b" + safe + "\\\\b").test(message.content);
        });
        if (found) {
            if (settings.store.tell) showToast("Held back: " + found);
            return { cancel: true };
        }`;

export default {
  id: 'api',
  levels: {
    often: {
      title: 'Settings, menus and toasts',
      what: 'You replace the fixed word with a setting, say why a message was held back, and add an entry to the message menu.',
      why: 'These three are what most plugins are made of. Cinder draws them with Discord’s own parts, so you hand over data and never an element of a page.',
      about: 'The [[API]] follows Vencord’s names: `definePluginSettings`, `contextMenus`, `showToast`. What differs is that nothing renders in a browser. A plugin file of your own isn’t compiled either, so there is no JSX in it: call `Menu.MenuItem({ ... })` as a function. The [reference](https://github.com/cindermod/cinder/blob/main/docs/writing-plugins.md#api) lists every module and what is missing.',
      code: (last) =>
        last.includes('contextMenus:')
          ? last
          : change(
              withSettings(last, SETTINGS),
              [addImport, '@webpack/common', 'ChannelStore'],
              [addImport, '@webpack/common', 'Menu'],
              [addImport, '@webpack/common', 'showToast'],
              [addImport, '@utils/clipboard', 'copyWithToast'],
              [addAtEnd, MENU],
            ),
      isNew: (line) => /^(import \{|import definePlugin, |const settings|words: \{|tell: \{|type:|description: "(Hold back|Say why)|default:|settings,|contextMenus:|message\(|\/\/)/.test(line),
      lines: [
        ['import definePlugin, {', 'OptionType also has NUMBER, SELECT, SLIDER, CUSTOM and COMPONENT.'],
        ['//', 'A comment. Put your entry in its place.'],
      ],
      task: 'Three things. Hold a message back if it has any of the words in `settings.store.words` as a whole word: they can have special characters in them, and the list can be empty. If `tell` is on, show a toast with the word that was found. And add a menu entry that copies the link to a message: `https://discord.com/channels/@me/CHANNEL/MESSAGE`, with the ID of the server instead of `@me` if it was written in one. Messages from the history come without `guild_id`, but their channel knows it: `ChannelStore.getChannel(message.channel_id)?.guild_id`.',
      hint: 'split, trim, and filter out what is empty, or “” matches everything. Escape a word before it goes into new RegExp. The message has id, channel_id and only sometimes guild_id: if it is missing, ask the channel.',
      fuller: 'Make the list with `settings.store.words.split(",").map(word => word.trim()).filter(Boolean)`. Look for the first hit with `words.find(...)`, and build the pattern from the word with `\\b` on both sides, after replacing special characters by themselves with a backslash in front. If something was found, call `showToast` when `settings.store.tell` is on, and return `{ cancel: true }`. In the menu, the server is `message.guild_id ?? ChannelStore.getChannel(message.channel_id)?.guild_id ?? "@me"`: a direct message has none in either place. Then push `Menu.MenuItem({ id, label, icon: "Copy", action: () => copyWithToast(link) })`.',
      show: {
        code: (code) => code.replace(/^\s*if \(.*cancel: true.*$/m, () => HOOK).replace(/^\s*\/\/ Your entry goes here\.$/m, () => LINK),
        text: 'The settings are read for each message, so a change counts at once. The word is escaped before it becomes a pattern. The link asks the message for its server, then the channel.',
      },
      async check({ send, set, menu, click }) {
        const line = 'onBeforeMessageSend(';
        const second = await send('this is WIP');
        if (!second.stopped) return { say: '“this is WIP” went out, and WIP is in the setting.', line };
        if (!second.toasts.some((text) => text.includes('WIP'))) return { say: '“this is WIP” was held back, but no toast named the word.', line };
        if ((await send('my TODOS')).stopped) return { say: '“my TODOS” was held back. Only whole words count.', line };
        await set('tell', false);
        if ((await send('TODO: this')).toasts.length) return { say: 'tell is off, and there was a toast all the same.', line };
        await set('words', 'a.b, ,');
        if (!(await send('see a.b here')).stopped) return { say: 'With “a.b” in the list, “see a.b here” went out.', line };
        if ((await send('see axb here')).stopped) return { say: 'With “a.b” in the list, “see axb here” was held back. The dot has to be escaped.', line };
        await set('words', '');
        if ((await send('hello')).stopped) return { say: 'With an empty list, “hello” was held back. An empty word matches everywhere.', line };
        const { items } = await menu('good morning');
        if (!items.length) return { say: 'The hook is right. The menu of a message has no entry from your plugin yet.', line: 'contextMenus:' };
        const { copies } = await click(items[0].id);
        if (!/^https:\/\/discord\.com\/channels\/@me\/1\/\d{17,20}$/.test(copies[0] ?? ''))
          return { say: `I clicked “${items[0].label}” on a direct message and got ${JSON.stringify(copies[0] ?? 'nothing')}. It should be https://discord.com/channels/@me/1/ and the ID of the message.`, line: 'contextMenus:' };
        const server = await menu('good evening', true);
        const link = server.items.length ? (await click(server.items[0].id)).copies[0] : undefined;
        if (!/^https:\/\/discord\.com\/channels\/3\/2\/\d{17,20}$/.test(link ?? ''))
          return { say: `Direct messages work. Then I took a message from a server that came without guild_id, as those from the history do, and got ${JSON.stringify(link ?? 'nothing')}. The channel knows the server: ChannelStore.getChannel.`, line: 'contextMenus:' };
        return { ok: true, say: 'Whole words, special characters, an empty list, the toast and the link: all as they should be.' };
      },
      learned: 'You hand over data, and Cinder draws it with Discord’s own parts.',
    },
  },
};
