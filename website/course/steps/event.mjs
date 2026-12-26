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
  ['const word = settings.store.word.toLowerCase();', 'The word from the setting, in lowercase. That way, capital letters don’t matter.'],
  ['if (!word || !message.content.toLowerCase().includes(word)) return;', 'Stops if the setting is empty, or if the word isn’t in the message. The || means “or”.'],
  ['if (message.author.id === AuthenticationStore.getId()) return;', 'Stops if it’s your own message, because those arrive as events too.'],
  ['showToast(message.author.username + ": " + message.content);', 'Briefly shows on the screen who wrote what.'],
];

export default {
  id: 'event',
  levels: {
    first: {
      title: 'When something happens',
      what: 'You’ll make your plugin listen. It’ll notice when someone else writes your text and count how often.',
      why: 'So far, only you could trigger it. Discord also tells every app what happens elsewhere, such as when someone sends a message or joins. This is called an [[event]], and a plugin can listen for it.',
      about: '`flux` is the place for events, and `MESSAGE_CREATE` is Discord’s name for “there’s a new message”. Above the plugin, there’s a new line with `let`, which is a place to keep a number.',
      code: (last, words) =>
        last.includes('MESSAGE_CREATE')
          ? last
          : change(last, [addImport, '@webpack/common', 'showToast'], [addBefore, 'export default', 'let count = 0;'], [addAtEnd, COUNT(words)]),
      isNew: (line) => /^(import \{ Menu, showToast|let count|flux: \{|MESSAGE_CREATE|if \(!message|count =|showToast|\/\/ your message)/.test(line),
      lines: [
        ['import { Menu', 'The line you know, with one more piece: showToast, for a short message on the screen.'],
        ['let count', 'A place to keep a number. It’s outside the plugin, so the number is still there when the next message arrives.'],
        ['if (!message.content.includes(', 'The ! turns the question around: if your text isn’t in the message, stop here.'],
        ['count = count + 1', 'Takes the number, adds one and keeps the result. In code, = means “becomes”.'],
        [SAY, 'The empty spot. Your line replaces this one.'],
        ['showToast(', 'Shows a short message at the edge of the window. It pops up like toast, which is where the name comes from, and disappears on its own.'],
      ],
      gap: SAY,
      task: ['Write the line that shows the number. It could say `So far: 3`.', 'Send your text twice as Robin in the practice Discord, and see what pops up.'],
      hint: 'showToast shows whatever is in its brackets. You’ve joined text with + before, and it works the same way with a number. Don’t put quotation marks around the word count.',
      blocks: () => [
        ['showToast(', 'Shows a short message. What it says comes next.'],
        ['"So far: "', 'Some text. You can change the words.'],
        [' + ', 'Joins the text and the number.'],
        ['count', 'The number at that moment.'],
        [');', 'Closes the bracket and ends the line.'],
      ],
      recipe: [0, 1, 2, 3, 4],
      begin: ['showToast("So far: " + ', 'The text is there. Now add the number and the bracket at the end.'],
      show: {
        code: (code) => fill(code, SAY, 'showToast("So far: " + count);'),
        text: 'The text comes first, then the number at that moment.',
      },
      more: [
        ['If you’re wondering about your own messages', 'Discord tells you about them too. But your plugin changes yours before they’re sent, so your text isn’t in them anymore. Only other people’s messages are counted.'],
        ['If you want to know what a plugin sees', 'It sees what your Discord sees: new messages in your servers and direct messages. Stop early for everything you don’t need, like the line with if does.'],
      ],
      async check({ receive, code, words: { from } }) {
        const line = 'showToast(';
        if (code.includes(SAY)) return { say: 'It’s already counting, but it doesn’t say anything yet. Your line is still missing.', line: SAY };
        const calm = await receive(calmFor(from));
        const one = await receive(`hello ${from}`);
        const two = await receive(`${from} ${from}`);
        if (calm.toasts.length) return { say: `Robin wrote “${calmFor(from)}”, and your plugin reacted. It should only do that for “${from}”.`, line: 'if (!message' };
        if (!one.toasts.length) return { say: `Robin wrote “hello ${from}”, but no message popped up.`, line };
        if (one.toasts[0].includes('count')) return { say: `The message says “${one.toasts[0]}”. Take count out of the quotation marks, so it shows the number instead of the word.`, line };
        if (!/1/.test(one.toasts[0])) return { say: `Robin wrote it once, but the message says “${one.toasts[0]}”. The number isn’t in it yet.`, line };
        if (!/2/.test(two.toasts[0] ?? '')) return { say: `Robin wrote a second message, but yours says “${two.toasts[0] ?? ''}”. Does it add one each time?`, line: 'count =' };
        return { ok: true, say: `Robin wrote it twice, and your plugin said “${one.toasts[0]}” and “${two.toasts[0]}”.` };
      },
      learned: 'An event is something that happens. Your plugin names the ones it wants to hear about.',
    },
    some: {
      title: 'React to new messages',
      what: 'You’ll show a message when someone writes the word from the setting.',
      why: 'Discord sends an [[event]] for everything that happens, and under `flux` you list the ones you want. They come from every channel, so most of the work is deciding what to ignore.',
      about: 'The message has already arrived and stays as it is, because a handler only watches. `message.author` is the person who wrote it, and `AuthenticationStore.getId()` gives you your own [[ID]].',
      code: (last) =>
        last.includes('MESSAGE_CREATE')
          ? last
          : change(last, [addImport, '@webpack/common', 'showToast'], [addImport, '@webpack/common', 'AuthenticationStore'], [addAtEnd, WORD]),
      isNew: (line) => /^(import \{ Menu, showToast|flux: \{|MESSAGE_CREATE|showToast|\/\/ what has|const word|if \(!word|if \(message\.author)/.test(line),
      lines: [
        ['import { Menu', 'Three things from one module: menu entries, short messages and who you are.'],
        [PLACE, 'Decide here what to ignore, then show the message.'],
      ],
      gap: PLACE,
      rows: true,
      task: ['Show a toast when a message contains `settings.store.word`, in uppercase or lowercase.', 'Don’t show anything if the setting is empty.', 'Don’t show anything for your own messages.'],
      hint: 'Use toLowerCase on both sides, so capital letters don’t matter. An empty word is found in every message, so check for that separately.',
      blocks: () => ROWS,
      begin: [ROWS[0][0], 'The word is ready to compare. Now stop for everything you don’t want, and show the rest.'],
      show: {
        code: (code) => fill(code, PLACE, ROWS.map(([row]) => row).join('\n')),
        text: 'There are three reasons to stop. Anything left gets shown.',
      },
      async check({ set, receive, send, code }) {
        const line = code.includes(PLACE) ? PLACE : 'MESSAGE_CREATE(';
        await set('word', 'Cinder');
        const hit = await receive('i like cinder a lot');
        const miss = await receive('good morning');
        const mine = await send('cinder is mine');
        await set('word', '');
        const empty = await receive('anything');
        if (!hit.toasts.length) return { say: 'I set the word to “Cinder”, and Robin wrote “i like cinder a lot”, but nothing popped up.', line };
        if (miss.toasts.length) return { say: 'The word was “Cinder”, but “good morning” was reported anyway.', line };
        if (mine.toasts.length) return { say: 'You sent “cinder is mine” yourself, but it was still reported. Your own messages arrive as events too.', line };
        if (empty.toasts.length) return { say: 'With an empty setting, every message is reported, because an empty word is found in every message.', line };
        return { ok: true, say: `Robin’s message showed up as “${hit.toasts[0]}”. The other three stayed quiet.` };
      },
      learned: 'Events come from everywhere. Return early, and remember that you get your own messages too.',
    },
  },
};
