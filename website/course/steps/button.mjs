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
      what: 'You add your own entry to the menu of a message. One click copies an answer that you can paste.',
      why: 'Until now your plugin waited for you to send something. With a button, people decide themselves when it does its work. The menu of a message fits well, because it already belongs to one message.',
      about: '`contextMenus` says that the plugin adds to menus, and `message` says to which one. `Menu.MenuItem` is the entry itself, an [[object]] with facts about it. What stands behind the `=>` happens on a click, and not before.',
      code: (last) => add(last, FIRST),
      isNew: fresh,
      lines: [
        ['import { copyWithToast', 'Fetches a function that copies a text and says so on the screen.'],
        ['import { Menu', 'Fetches what we need to add to a menu.'],
        ['contextMenus: {', 'Here come the plugin’s entries for menus. The menu that a right-click opens is called a context menu.'],
        ['message(children', 'Cinder calls this when somebody opens the menu of a message. children is the list of entries, and message is the message that was clicked.'],
        ['children.push(', 'push adds something at the end of a list. Here it is one entry for the menu.'],
        ['action:', 'What happens on a click. What stands in the last brackets is copied.'],
      ],
      slot: SLOT,
      gap: TEXT,
      task: ['Right-click Robin’s message in the practice Discord and try your button.', 'Now let it copy the text from your setting, then a space, then the message. Write that where “your text goes here” stands.'],
      hint: 'A + puts two texts together. You need three texts, so there are two +. A space is a text too: `" "`.',
      blocks: () => [
        ['settings.store.greeting', 'The text from your setting.'],
        [' + ', 'Puts two texts together.'],
        ['" "', 'A text with one space in it. Without it the two would stick to each other.'],
        ['message.content', 'The text of the message that was clicked.'],
      ],
      recipe: [0, 1, 2, 1, 3],
      begin: ['settings.store.greeting', 'The first text is there. What is missing is the space and the message, each with a + before it.'],
      show: {
        code: (code) => code.replace(SLOT, '$1settings.store.greeting + " " + message.content$3'),
        text: 'Three texts are put together: the one from the setting, a space and the message. The result is copied.',
      },
      async check({ menu, click, set }) {
        const line = 'action:';
        await set('greeting', 'ahoy');
        const { items } = await menu('good morning');
        if (!items.length) return { say: 'I opened the menu of a message, and there was nothing from your plugin in it.', line: 'contextMenus:' };
        const { copies } = await click(items[0].id);
        if (!copies.length) return { say: `I clicked “${items[0].label}”, and nothing was copied.`, line };
        if (copies[0] === 'your text goes here') return { say: 'The button works, but it still copies our example. Say what it should copy instead.', line };
        if (copies[0] === 'good morning') return { say: 'I clicked the button on “good morning”, and exactly that was copied. The text from the setting is missing.', line };
        if (copies[0] === 'ahoygood morning') return { say: 'Both texts are there! They stick to each other, though: put " " and another + between them.', line };
        if (copies[0] !== 'ahoy good morning') return { say: `I set the text to “ahoy”, clicked on “good morning”, and hoped for “ahoy good morning”. What was copied is “${copies[0]}”.`, line };
        return { ok: true, say: `“${items[0].label}” copied “ahoy good morning”. Your plugin has its first button.` };
      },
      learned: 'A menu entry has a label for people, an id for the computer and an action for the click.',
    },
    some: {
      title: 'A button in the message menu',
      what: 'You add “Copy as quote” to the menu of a message.',
      why: 'Hooks work on their own. A menu entry lets people decide when something happens, and it comes with the message it is about.',
      about: 'Cinder calls this function each time the menu opens. `children` holds Discord’s own entries, and you push yours: `Menu.MenuItem({ ... })` with an id, a label, an icon and an action.',
      code: (last) => add(last, SOME),
      isNew: fresh,
      lines: [
        ['import { copyWithToast', 'Copies a text through Discord, and says so on the screen.'],
        ['import { Menu', 'Has the parts that a menu is made of.'],
        [PLACE, 'Make the quote here, then push your entry.'],
        ['if (!message.content)', 'An empty text counts as “no”. A picture without text gets no button.'],
        ['const quote', 'Lines apart, a mark in front of each, and together again.'],
      ],
      gap: PLACE,
      rows: true,
      task: ['Push an entry that copies the message as a quote: `> ` in front of every line, also when there are several.', 'A message without text, such as a picture, gets no button.'],
      hint: 'split makes a list of lines, map changes each one, and join puts them back together. A line break is written as `"\\n"`. For a message without text, return before the push.',
      blocks: () => [
        [EMPTY, 'Ends the function for a message without text, so that nothing is added.'],
        [QUOTE, 'Makes a list of lines, puts the mark in front of each one, and makes one text of them again.'],
        [ENTRY, 'Adds the entry. The function behind action runs on a click, and copies the quote.'],
      ],
      begin: [EMPTY, 'Messages without text are out of the way. Now make the quote and push the entry.'],
      show: {
        code: (code) => fill(code, PLACE, `${EMPTY}\n${QUOTE}\n${ENTRY}`),
        text: 'The check for an empty text comes before anything is added. Then the quote is made, and the entry copies it.',
      },
      async check({ menu, click, code }) {
        const line = 'action:';
        const { items } = await menu('one\ntwo');
        if (!items.length) return { say: 'I opened the menu of a message with two lines, and your button wasn’t there.', line: code.includes(PLACE) ? PLACE : 'contextMenus:' };
        const { copies } = await click(items[0].id);
        if (!copies.length) return { say: `I clicked “${items[0].label}”, and nothing was copied.`, line };
        if (copies[0] === '> one\ntwo') return { say: 'The first line is a quote, the second one isn’t. Every line needs its own mark.', line };
        if (copies[0] !== '> one\n> two') return { say: `I clicked on a message with the lines “one” and “two” and got ${JSON.stringify(copies[0])}. I hoped for ${JSON.stringify('> one\n> two')}.`, line };
        if ((await menu('')).items.length) return { say: 'Quoting works. But a message without text still has the button.', line: 'message(children' };
        return { ok: true, say: 'Both lines were quoted, and an empty message has no button.' };
      },
      learned: 'The menu is built anew each time it opens, so you can decide for each message what is in it.',
    },
  },
};
