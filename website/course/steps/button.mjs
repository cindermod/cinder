import { addAtEnd, addImport, change } from '../edit.mjs';

const item = (id, label, action) => `    contextMenus: {
        message(children, { message }) {
            children.push(Menu.MenuItem({
                id: "${id}",
                label: "${label}",
                icon: "Copy",
                action: () => ${action},
            }));
        },
    },`;
const add = (last, text) =>
  last.includes('contextMenus:')
    ? last
    : change(last, [addImport, '@webpack/common', 'Menu'], [addImport, '@utils/clipboard', 'copyWithToast'], [addAtEnd, text]);
const fresh = (line) => /^(import \{ (copyWithToast|Menu)|contextMenus:|message\(|children\.push|id: "|label:|icon:|action:)/.test(line);

export default {
  id: 'button',
  levels: {
    first: {
      title: 'A button in a menu',
      what: 'You add your own entry to the menu of a message. One click copies an answer that you can paste.',
      why: 'Until now your plugin waited for you to send something. With a button, people decide themselves when it does its work. The menu that opens with a right-click is a good place, because it already belongs to one message.',
      about: 'There are three layers. `contextMenus` says that the plugin wants to add to menus, `message` says which one, and `Menu.MenuItem` is the entry itself, an [[object]] with facts about it. The { } around `message` takes the fact called message out of what Cinder hands over. The `=>` in the last fact is a short way to write a [[function]]: what stands after it happens on a click, and not before.',
      code: (last) => add(last, item('copy-greeting', 'Copy with a greeting', 'copyWithToast(message.content)')),
      isNew: fresh,
      lines: [
        ['contextMenus: {', 'Here come the plugin’s entries for menus. The menu that a right-click opens is called a context menu.'],
        ['message(children', 'Cinder calls this when somebody opens the menu of a message. children is the list of entries, and message is the message that was clicked.'],
        ['children.push(', 'push adds something at the end of a list. Here it is one entry for the menu.'],
      ],
      task: 'Press “Menu” beside Robin’s message and try your button: it copies the message. Now make it copy a greeting in front of it. Change `copyWithToast(message.content)` to `copyWithToast(settings.store.greeting + " " + message.content)`. You can change the label too.',
      hint: 'A + between two texts puts them together. The " " in the middle is a text with one space in it. Without it the greeting would stick to the message.',
      show: {
        code: (code) => code.replace('copyWithToast(message.content)', 'copyWithToast(settings.store.greeting + " " + message.content)'),
        text: 'Three texts are put together: the greeting from the setting, a space and the message. The result is copied.',
      },
      async check({ menu, click, set }) {
        const line = 'action:';
        await set('greeting', 'ahoy');
        const { items } = await menu('good morning');
        if (!items.length) return { say: 'I opened the menu of a message, and there was nothing from your plugin in it.', line: 'contextMenus:' };
        const { copies } = await click(items[0].id);
        if (!copies.length) return { say: `I clicked “${items[0].label}”, and nothing was copied.`, line };
        if (copies[0] === 'good morning') return { say: 'I clicked the button on “good morning”, and exactly that was copied. The greeting is missing.', line };
        if (copies[0] === 'ahoygood morning') return { say: 'The greeting is there! It sticks to the message, though: put " " and another + between them.', line };
        if (copies[0] !== 'ahoy good morning') return { say: `I set the greeting to “ahoy”, clicked on “good morning”, and hoped for “ahoy good morning”. What was copied is “${copies[0]}”.`, line };
        return { ok: true, say: `“${items[0].label}” copied “ahoy good morning”. Your plugin has its first button.` };
      },
      learned: 'A menu entry has a label for people, an id for the computer and an action for the click.',
    },
    some: {
      title: 'A button in the message menu',
      what: 'You add “Copy as quote” to the menu of a message.',
      why: 'Hooks work on their own. A menu entry lets people decide when something happens, and it comes with the message it is about.',
      about: 'Cinder calls the function under `contextMenus.message` each time the menu opens. `children` holds Discord’s own entries, and you push yours. In a plugin file of your own, call `Menu.MenuItem` as a function. [[JSX]] works only in Cinder’s [[repository]], where a [[compiler]] turns it into this.',
      code: (last) => add(last, item('helper-quote', 'Copy as quote', 'copyWithToast(message.content)')),
      isNew: fresh,
      task: 'It copies the text as it is. In Discord a quote has `> ` in front of every line, so do that for messages with several lines too. And a message without text, such as a picture, should get no button at all.',
      hint: 'split("\\n") makes a list of lines, map changes each one, join("\\n") puts them back together. For the second part, return before the push.',
      fuller: '`message.content.split("\\n")` gives you a list with one text for each line. `.map(line => "> " + line)` makes a new list from it, and `.join("\\n")` turns that into one text again. Put the whole chain into the brackets of copyWithToast. For messages without text, write `if (!message.content) return;` as the first line inside of `message(children, { message }) {`: an empty text counts as false.',
      show: {
        code: (code) =>
          code
            .replace('copyWithToast(message.content)', 'copyWithToast(message.content.split("\\n").map(line => "> " + line).join("\\n"))')
            .replace(/^(\s*message\(children.*)$/m, '$1\n            if (!message.content) return;'),
        text: 'Lines apart, a mark in front of each, and together again. The check for an empty text comes before anything is added.',
      },
      async check({ menu, click }) {
        const line = 'action:';
        const { items } = await menu('one\ntwo');
        if (!items.length) return { say: 'I opened the menu of a message with two lines, and your button wasn’t there.', line: 'contextMenus:' };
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
