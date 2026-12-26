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
const MENU = (entry) => `    contextMenus: {
        message(children, { message }) {
${entry}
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
      what: 'You’ll replace the fixed word with a setting, say why a message was held back and add an entry to the message menu.',
      why: 'Most plugins are made of these three things. Cinder draws them with Discord’s own parts, so you pass it data instead of page elements.',
      about: 'The [[API]] follows Vencord’s names: `definePluginSettings`, `contextMenus`, `showToast`. Your own plugin file isn’t compiled, so it can’t use [[JSX]]. Call `Menu.MenuItem({ ... })` as a function instead.',
      code: (last) => last,
      isNew: (line) => /^(import \{|import definePlugin, |const (settings|words|found|safe|guild|link)|words: \{|tell: \{|type:|description: "(Hold back|Say why)|default:|settings,|contextMenus:|message\(|return new|if \((found|settings)|return \{|children|id: "|label:|icon:|action:)/.test(line),
      lines: [['import definePlugin, {', 'OptionType also has NUMBER, SELECT, SLIDER, CUSTOM and COMPONENT.']],
      reference: ['Every module in the reference', 'api'],
      task: [
        'Add a `words` setting, a STRING with `TODO, WIP` as its default. Hold a message back if it contains one of them as a whole word.',
        'Add a `tell` setting, a BOOLEAN that’s on by default. When it’s on, a toast names the word.',
        'Add a menu entry that copies the link to a message: `https://discord.com/channels/SERVER/CHANNEL/MESSAGE`.',
      ],
      hint: 'Leave out empty words, and escape special characters before a word becomes a pattern. A direct message has `@me` as its server. An older message may not have a `guild_id`, but `ChannelStore.getChannel(message.channel_id)` knows it.',
      more: [
        ['If you’re stuck on the words', ['Make the list with `settings.store.words.split(",").map(word => word.trim()).filter(Boolean)`.', 'Put a backslash before special characters, then build the pattern with `\\b` on both sides.']],
        ['If you’re stuck on the link', ['The server is `message.guild_id ?? ChannelStore.getChannel(message.channel_id)?.guild_id ?? "@me"`.', 'Push `Menu.MenuItem({ id, label, icon: "Copy", action: () => copyWithToast(link) })`.']],
      ],
      show: {
        code: (code) => {
          if (code.includes('definePluginSettings(') || code.includes('contextMenus:')) return code;
          const checked = code.replace(/^\s*if \(.*cancel: true.*$/m, () => HOOK);
          return change(
            withSettings(checked === code ? null : checked, SETTINGS),
            [addImport, '@webpack/common', 'ChannelStore'],
            [addImport, '@webpack/common', 'Menu'],
            [addImport, '@webpack/common', 'showToast'],
            [addImport, '@utils/clipboard', 'copyWithToast'],
            [addAtEnd, MENU(LINK)],
          );
        },
        text: 'The settings are read for each message, so a change takes effect right away. The word is escaped before it becomes a pattern. The link gets the server from the message, or from the channel if it isn’t there.',
      },
      async check({ send, set, menu, click }) {
        const line = 'onBeforeMessageSend(';
        const second = await send('this is WIP');
        if (!second.stopped) return { say: '“this is WIP” was sent, even though WIP is in the setting.', line };
        if (!second.toasts.some((text) => text.includes('WIP'))) return { say: '“this is WIP” was held back, but no toast named the word.', line };
        if ((await send('my TODOS')).stopped) return { say: '“my TODOS” was held back. Only whole words count.', line };
        await set('tell', false);
        if ((await send('TODO: this')).toasts.length) return { say: 'tell is off, but there was still a toast.', line };
        await set('words', 'a.b, ,');
        if (!(await send('see a.b here')).stopped) return { say: '“see a.b here” was sent, even though “a.b” is in the list.', line };
        if ((await send('see axb here')).stopped) return { say: 'With “a.b” in the list, “see axb here” was held back. You need to escape the dot.', line };
        await set('words', '');
        if ((await send('hello')).stopped) return { say: 'With an empty list, “hello” was held back. An empty word matches everywhere.', line };
        const { items } = await menu('good morning');
        if (!items.length) return { say: 'The hook works. Your plugin hasn’t added an entry to the message menu yet.', line: 'contextMenus:' };
        const { copies } = await click(items[0].id);
        if (!/^https:\/\/discord\.com\/channels\/@me\/1\/\d{17,20}$/.test(copies[0] ?? ''))
          return { say: `I clicked “${items[0].label}” on a direct message and got ${JSON.stringify(copies[0] ?? 'nothing')}. It should be https://discord.com/channels/@me/1/ followed by the message’s ID.`, line: 'contextMenus:' };
        const server = await menu('good evening', true);
        const link = server.items.length ? (await click(server.items[0].id)).copies[0] : undefined;
        if (!/^https:\/\/discord\.com\/channels\/3\/2\/\d{17,20}$/.test(link ?? ''))
          return { say: `Direct messages work. A message from a server that came without guild_id gave ${JSON.stringify(link ?? 'nothing')}. The channel knows the server: ChannelStore.getChannel.`, line: 'contextMenus:' };
        return { ok: true, say: 'Whole words, special characters, an empty list, the toast and the link all work.' };
      },
      learned: 'You provide the data, and Cinder draws it with Discord’s own parts.',
    },
  },
};
