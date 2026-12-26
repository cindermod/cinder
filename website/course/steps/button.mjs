import { addAtEnd, addImport, change, fill } from '../edit.mjs';

const TEXT = '"your text goes here"';
const PLACE = '// your entry goes here';
const SLOT = /^(\s*action: \(\) => copyWithToast\()(.*)(\),?)$/m;
const FIRST = `    contextMenus: {
        message(children, { message }) {
            children.push(Menu.MenuItem({
                id: "copy-greeting",
                label: "Copy with a greeting",
                icon: "Copy",
                action: () => copyWithToast(${TEXT}),
            }));
        },
    },`;
const SOME = `    contextMenus: {
        message(children, { message }) {
            ${PLACE}
        },
    },`;
const EMPTY = 'if (!message.content) return;';
const QUOTE = 'const quote = message.content.split("\\n").map(line => "> " + line).join("\\n");';
const ENTRY = `children.push(Menu.MenuItem({
    id: "helper-quote",
    label: "Copy as quote",
    icon: "Copy",
    action: () => copyWithToast(quote),
}));`;
const add = (last, text) =>
  last.includes('contextMenus:')
    ? last
    : change(last, [addImport, '@webpack/common', 'Menu'], [addImport, '@utils/clipboard', 'copyWithToast'], [addAtEnd, text]);
const fresh = (line) => /^(import \{ (copyWithToast|Menu)|contextMenus:|message\(|children\.push|id: "|label:|icon:|action:|\/\/ your entry|const quote|if \(!message\.content\))/.test(line);

export default {
  id: 'button',
  levels: {
    first: {
      title: 'A button in a menu',
      what: 'You’ll add your own entry to the message menu. One click copies a reply you can paste.',
      why: 'Until now, your plugin waited for you to send something. With a button, people decide when it does its work. A message’s menu is a good place for it, because it already belongs to that message.',
      about: '`contextMenus` says that the plugin adds to menus, and `message` says which one. `Menu.MenuItem` is the entry itself, an [[object]] with facts about it. Whatever comes after the `=>` only happens on a click.',
      code: (last) => add(last, FIRST),
      isNew: fresh,
      lines: [
        ['import { copyWithToast', 'Gets a function that copies text and says so on the screen.'],
        ['import { Menu', 'Gets what we need to add to a menu.'],
        ['contextMenus: {', 'The plugin’s menu entries go here. The menu you open with a right-click is called a context menu.'],
        ['message(children', 'Cinder calls this when someone opens a message’s menu. children is the list of entries, and message is the message that was clicked.'],
        ['children.push(', 'push adds something to the end of a list. Here, it adds one menu entry.'],
        ['action:', 'What happens on a click. Whatever is in the last brackets gets copied.'],
      ],
      slot: SLOT,
      gap: TEXT,
      task: ['Right-click Robin’s message in the practice Discord and try your button.', 'Now make it copy the text from your setting, then a space, then the message. Write that where it says “your text goes here”.'],
      hint: 'A + joins two pieces of text. You have three pieces, so you need two + signs. A space counts as text too: `" "`.',
      blocks: () => [
        ['settings.store.greeting', 'The text from your setting.'],
        [' + ', 'Joins two pieces of text.'],
        ['" "', 'Text with only a space in it. Without it, the two pieces would be stuck together.'],
        ['message.content', 'The text of the message that was clicked.'],
      ],
      recipe: [0, 1, 2, 1, 3],
      begin: ['settings.store.greeting', 'The first piece is there. Now add the space and the message, each with a + before it.'],
      show: {
        code: (code) => code.replace(SLOT, '$1settings.store.greeting + " " + message.content$3'),
        text: 'This joins three pieces of text: the one from the setting, a space and the message. The result is copied.',
      },
      async check({ menu, click, set }) {
        const line = 'action:';
        await set('greeting', 'ahoy');
        const { items } = await menu('good morning');
        if (!items.length) return { say: 'I opened a message’s menu, but there was nothing from your plugin in it.', line: 'contextMenus:' };
        const { copies } = await click(items[0].id);
        if (!copies.length) return { say: `I clicked “${items[0].label}”, but nothing was copied.`, line };
        if (copies[0] === 'your text goes here') return { say: 'The button works, but it still copies our example. Replace it with the text it should copy.', line };
        if (copies[0] === 'good morning') return { say: 'I clicked the button on “good morning”, and only that was copied. The text from the setting is missing.', line };
        if (copies[0] === 'ahoygood morning') return { say: 'Both pieces are there! They’re stuck together, though. Put " " and another + between them.', line };
        if (copies[0] !== 'ahoy good morning') return { say: `I set the text to “ahoy”, clicked on “good morning” and expected “ahoy good morning”, but “${copies[0]}” was copied.`, line };
        return { ok: true, say: `“${items[0].label}” copied “ahoy good morning”. Your plugin has its first button.` };
      },
      learned: 'A menu entry has a label for people, an id for the computer and an action for the click.',
    },
    some: {
      title: 'A button in the message menu',
      what: 'You’ll add “Copy as quote” to the message menu.',
      why: 'Hooks run on their own. A menu entry lets people decide when something happens, and you know which message they mean.',
      about: 'Cinder calls this function each time the menu opens. `children` holds Discord’s own entries, and you push yours: `Menu.MenuItem({ ... })` with an id, a label, an icon and an action.',
      code: (last) => add(last, SOME),
      isNew: fresh,
      lines: [
        ['import { copyWithToast', 'Copies text through Discord and says so on the screen.'],
        ['import { Menu', 'Has the parts that menus are made of.'],
        [PLACE, 'Make the quote here, then push your entry.'],
        ['if (!message.content)', 'Empty text counts as “no”, so a picture without text gets no button.'],
        ['const quote', 'Splits the lines, puts a > in front of each one and joins them again.'],
      ],
      gap: PLACE,
      rows: true,
      task: ['Push an entry that copies the message as a quote, with `> ` in front of every line.', 'Messages without text, such as pictures, shouldn’t get a button.'],
      hint: 'split makes a list of lines, map changes each one, and join puts them back together. A line break is written as `"\\n"`. For a message without text, return before the push.',
      blocks: () => [
        [EMPTY, 'Ends the function for a message without text, so nothing is added.'],
        [QUOTE, 'Makes a list of lines, puts a > in front of each one and joins them again.'],
        [ENTRY, 'Adds the entry. The function after action runs on a click and copies the quote.'],
      ],
      begin: [EMPTY, 'That takes care of messages without text. Now make the quote and push the entry.'],
      show: {
        code: (code) => fill(code, PLACE, `${EMPTY}\n${QUOTE}\n${ENTRY}`),
        text: 'The check for empty text comes before anything is added. Then the code makes the quote, and the entry copies it.',
      },
      async check({ menu, click, code }) {
        const line = 'action:';
        const { items } = await menu('one\ntwo');
        if (!items.length) return { say: 'I opened the menu for a message with two lines, but your button wasn’t there.', line: code.includes(PLACE) ? PLACE : 'contextMenus:' };
        const { copies } = await click(items[0].id);
        if (!copies.length) return { say: `I clicked “${items[0].label}”, but nothing was copied.`, line };
        if (copies[0] === '> one\ntwo') return { say: 'The first line is a quote, but the second one isn’t. Every line needs its own >.', line };
        if (copies[0] !== '> one\n> two') return { say: `I clicked on a message with the lines “one” and “two” and got ${JSON.stringify(copies[0])}. I expected ${JSON.stringify('> one\n> two')}.`, line };
        if ((await menu('')).items.length) return { say: 'Quoting works, but a message without text still has the button.', line: 'message(children' };
        return { ok: true, say: 'Both lines were quoted, and an empty message has no button.' };
      },
      learned: 'The menu is rebuilt each time it opens, so you can decide what’s in it for each message.',
    },
  },
};
