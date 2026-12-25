import { addAtEnd, addBefore, addImport, change, fill } from '../edit.mjs';
import { calmFor } from './send.mjs';

const SAY = '// your message goes here';
const PLACE = '// what has to happen goes here';
const COUNT = ({ from }) => `    flux: {
        MESSAGE_CREATE({ message }) {
            if (!message.content.includes(${JSON.stringify(from)})) return;
            count = count + 1;
            ${SAY}
        },
    },`;
const WORD = `    flux: {
        MESSAGE_CREATE({ message }) {
            ${PLACE}
        },
    },`;
const ROWS = [
  ['const word = settings.store.word.toLowerCase();', 'The word from the setting, in small letters. That makes the comparison fair.'],
  ['if (!word || !message.content.toLowerCase().includes(word)) return;', 'Stops if the setting is empty, or if the word isn’t in the message. The || means “or”.'],
  ['if (message.author.id === AuthenticationStore.getId()) return;', 'Stops for your own messages: they come in as events too.'],
  ['showToast(message.author.username + ": " + message.content);', 'Says who wrote what, for a moment, on the screen.'],
];

export default {
  id: 'event',
  levels: {
    first: {
      title: 'When something happens',
      what: 'Your plugin starts to listen: it notices when somebody else writes your text, and it counts.',
      why: 'So far only you could set it off. Discord also tells every app what happens elsewhere: somebody writes, somebody joins. Such a happening is called an [[event]], and a plugin can listen for it.',
      about: '`flux` is the place for events, and `MESSAGE_CREATE` is Discord’s name for “there is a new message”. Above the plugin there is a new line with `let`: a place to keep a number.',
      code: (last, words) =>
        last.includes('MESSAGE_CREATE')
          ? last
          : change(last, [addImport, '@webpack/common', 'showToast'], [addBefore, 'export default', 'let count = 0;'], [addAtEnd, COUNT(words)]),
      isNew: (line) => /^(import \{ Menu, showToast|let count|flux: \{|MESSAGE_CREATE|if \(!message|count =|showToast|\/\/ your message)/.test(line),
      lines: [
        ['import { Menu', 'The line you know, with one more piece: showToast, for a short message on the screen.'],
        ['let count', 'A place to keep a number. It stands outside of the plugin, so that the number is still there when the next message comes.'],
        ['if (!message.content.includes(', 'The ! turns the question around: if your text is not in the message, stop here.'],
        ['count = count + 1', 'Takes the number, adds one and keeps the result. In code, = means “becomes”.'],
        [SAY, 'The empty place. Your line replaces this one.'],
        ['showToast(', 'Shows a short message at the edge of the window. It goes away by itself, like toast that pops up.'],
      ],
      gap: SAY,
      task: ['Write the line that shows the number. It could say `So far: 3`.', 'Let Robin write your text twice in the practice Discord, and see what comes up.'],
      hint: 'showToast shows what stands in its brackets. You have put texts together with + before, and a number works the same way. The word count gets no quotation marks.',
      blocks: () => [
        ['showToast(', 'Shows a short message. What it says comes next.'],
        ['"So far: "', 'A text. You can change the words.'],
        [' + ', 'Puts the text and the number together.'],
        ['count', 'The number, as it is at that moment.'],
        [');', 'Closes the bracket and ends the line.'],
      ],
      recipe: [0, 1, 2, 3, 4],
      begin: ['showToast("So far: " + ', 'The text is there. What is missing is the number, and the bracket at the end.'],
      show: {
        code: (code) => fill(code, SAY, 'showToast("So far: " + count);'),
        text: 'The text comes first, then the number as it is at that moment.',
      },
      more: [
        ['If you wonder about your own messages', 'Discord tells you about them too. But yours go out changed, so your text isn’t in them any more. Only the others are counted.'],
        ['When you want to know what a plugin sees', 'It sees what your Discord sees: new messages in your servers and direct messages. Stop early for everything you don’t need, as the line with if does.'],
      ],
      async check({ receive, code, words: { from } }) {
        const line = 'showToast(';
        if (code.includes(SAY)) return { say: 'It counts already, but it says nothing yet. Your line is still missing.', line: SAY };
        const calm = await receive(calmFor(from));
        const one = await receive(`hello ${from}`);
        const two = await receive(`${from} ${from}`);
        if (calm.toasts.length) return { say: `Robin wrote “${calmFor(from)}”, and your plugin reacted. It should only do that for “${from}”.`, line: 'if (!message' };
        if (!one.toasts.length) return { say: `Robin wrote “hello ${from}”, and no message came up.`, line };
        if (one.toasts[0].includes('count')) return { say: `The message says “${one.toasts[0]}”. Take count out of the quotation marks: then it is the number and not the word.`, line };
        if (!/1/.test(one.toasts[0])) return { say: `Robin wrote it once, and the message says “${one.toasts[0]}”. The number isn’t in it yet.`, line };
        if (!/2/.test(two.toasts[0] ?? '')) return { say: `Robin wrote a second message, and yours says “${two.toasts[0] ?? ''}”. Is one added each time?`, line: 'count =' };
        return { ok: true, say: `Robin wrote it twice, and your plugin said “${one.toasts[0]}” and “${two.toasts[0]}”.` };
      },
      learned: 'An event is something that happens. Your plugin names the ones it wants to hear about.',
    },
    some: {
      title: 'React to new messages',
      what: 'You tell people when somebody writes the word from the setting.',
      why: 'Discord sends an [[event]] for everything that happens. Under `flux` you name the ones you want. They come from all channels, so most of the work is to decide what to ignore.',
      about: 'The message has arrived already and stays as it is: a handler only watches. `message.author` is the person who wrote it, and `AuthenticationStore.getId()` gives you your own [[ID]].',
      code: (last) =>
        last.includes('MESSAGE_CREATE')
          ? last
          : change(last, [addImport, '@webpack/common', 'showToast'], [addImport, '@webpack/common', 'AuthenticationStore'], [addAtEnd, WORD]),
      isNew: (line) => /^(import \{ Menu, showToast|flux: \{|MESSAGE_CREATE|showToast|\/\/ what has|const word|if \(!word|if \(message\.author)/.test(line),
      lines: [
        ['import { Menu', 'Three things from one module: entries for menus, short messages, and who you are.'],
        [PLACE, 'Decide here what to ignore, then show the message.'],
      ],
      gap: PLACE,
      rows: true,
      task: ['Show a toast when a message has `settings.store.word` in it, in capital or small letters.', 'Say nothing if the setting is empty.', 'Say nothing about your own messages.'],
      hint: 'toLowerCase on both sides makes the comparison fair. Every text includes the empty text, so ask for that case on its own.',
      blocks: () => ROWS,
      begin: [ROWS[0][0], 'The word is ready to compare. Now stop for everything that you don’t want, and show the rest.'],
      show: {
        code: (code) => fill(code, PLACE, ROWS.map(([row]) => row).join('\n')),
        text: 'Three reasons to stop, and what is left gets shown.',
      },
      async check({ set, receive, send, code }) {
        const line = code.includes(PLACE) ? PLACE : 'MESSAGE_CREATE(';
        await set('word', 'Cinder');
        const hit = await receive('i like cinder a lot');
        const miss = await receive('good morning');
        const mine = await send('cinder is mine');
        await set('word', '');
        const empty = await receive('anything');
        if (!hit.toasts.length) return { say: 'I set the word to “Cinder”, and Robin wrote “i like cinder a lot”. Nothing came up.', line };
        if (miss.toasts.length) return { say: 'The word was “Cinder”, and “good morning” was reported all the same.', line };
        if (mine.toasts.length) return { say: 'You sent “cinder is mine” yourself, and it was reported. Your own messages come in as events too.', line };
        if (empty.toasts.length) return { say: 'With an empty setting, every message is reported: each text includes the empty text.', line };
        return { ok: true, say: `Robin’s message came up as “${hit.toasts[0]}”. The other three stayed quiet.` };
      },
      learned: 'Events come from everywhere. Leave early, and remember that you hear yourself too.',
    },
  },
};
