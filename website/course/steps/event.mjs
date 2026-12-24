import { addAtEnd, addBefore, addImport, change } from '../edit.mjs';

const WAVES = `    flux: {
        MESSAGE_CREATE({ message }) {
            if (!message.content.includes("o/")) return;
            count = count + 1;
            showToast("Somebody waved!");
        },
    },`;
const WORD = `    flux: {
        MESSAGE_CREATE({ message }) {
            showToast(message.author.username + ": " + message.content);
        },
    },`;

export default {
  id: 'event',
  levels: {
    first: {
      title: 'When something happens',
      what: 'Your plugin starts to listen: it notices when somebody else waves, and it counts.',
      why: 'So far only you could set it off. Discord also tells every app what happens elsewhere: somebody writes, somebody joins. If a plugin listens, it can react to that. Such a happening is called an [[event]].',
      about: '`flux` is the place for events, and `MESSAGE_CREATE` is Discord’s name for “there is a new message”. The { } around `message` takes the fact called message out of what Cinder hands over. Above the plugin there is a new line with `let`: a place to keep a number. It stands outside of the plugin’s brackets, so that the number is still there when the next message comes.',
      code: (last) =>
        last.includes('MESSAGE_CREATE')
          ? last
          : change(last, [addImport, '@webpack/common', 'showToast'], [addBefore, 'export default', 'let count = 0;'], [addAtEnd, WAVES]),
      isNew: (line) => /^(import \{ Menu, showToast|let count|flux: \{|MESSAGE_CREATE|if \(!message|count =|showToast)/.test(line),
      lines: [
        ['import { Menu', 'The line you know, with one more piece: showToast, for a short message on the screen.'],
        ['if (!message.content.includes(', 'The ! turns the question around: if there is no o/ in the message, stop here.'],
        ['count = count + 1', 'Takes the number, adds one and keeps the result. In code, = means “becomes”.'],
        ['showToast(', 'Shows a short message at the edge of the window. It goes away by itself, like toast that pops up.'],
      ],
      task: 'Let Robin write `hello o/` and see what happens. Then let the message say how often: make it `"Waves so far: "` with the number after it.',
      hint: 'You have put texts together with + before. A number works the same way: "Waves so far: " + count. The word count gets no quotation marks.',
      show: {
        code: (code) => code.replace('showToast("Somebody waved!")', 'showToast("Waves so far: " + count)'),
        text: 'The text comes first, then the number as it is at that moment.',
      },
      more: [
        ['Does it count my own waves?', 'Discord tells you about your own messages too. But yours go out with the greeting, and there is no o/ in them any more. So only the others are counted.'],
        ['Can it see every message?', 'It sees what your Discord sees: new messages in your servers and direct messages. That is a lot, so stop early for everything you don’t need, as the line with if does.'],
      ],
      async check({ receive }) {
        const line = 'showToast(';
        const calm = await receive('good morning');
        const one = await receive('hello o/');
        const two = await receive('o/ o/');
        if (calm.toasts.length) return { say: 'Robin wrote “good morning”, and your plugin reacted. It should only do that for o/.', line: 'if (!message' };
        if (!one.toasts.length) return { say: 'Robin wrote “hello o/”, and no message came up.', line };
        if (one.toasts[0].includes('count')) return { say: `The message says “${one.toasts[0]}”. Take count out of the quotation marks: then it is the number and not the word.`, line };
        if (!/1/.test(one.toasts[0])) return { say: `Robin waved once, and the message says “${one.toasts[0]}”. The number isn’t in it yet.`, line };
        if (!/2/.test(two.toasts[0] ?? '')) return { say: `Robin waved in a second message, and yours says “${two.toasts[0] ?? ''}”. Is one added each time?`, line: 'count =' };
        return { ok: true, say: `Robin waved twice, and your plugin said “${one.toasts[0]}” and “${two.toasts[0]}”.` };
      },
      learned: 'An event is something that happens. Your plugin names the ones it wants to hear about.',
    },
    some: {
      title: 'React to new messages',
      what: 'You tell people when somebody writes the word from the setting.',
      why: 'Discord sends an [[event]] for everything that happens. Under `flux` you name the ones you want, and Cinder calls you. They come from all channels, so most of the work is to decide what to ignore.',
      about: 'An event handler only watches. The message has arrived already and stays as it is. `message.author` is the person who wrote it. `AuthenticationStore.getId()` from `@webpack/common` gives you your own [[ID]].',
      code: (last) =>
        last.includes('MESSAGE_CREATE')
          ? last
          : change(last, [addImport, '@webpack/common', 'showToast'], [addImport, '@webpack/common', 'AuthenticationStore'], [addAtEnd, WORD]),
      isNew: (line) => /^(import \{ Menu, showToast|flux: \{|MESSAGE_CREATE|showToast)/.test(line),
      lines: [['import { Menu', 'Three things from one module: entries for menus, short messages, and who you are.']],
      task: 'Right now it reports every message. Report only those that have `settings.store.word` in them, in capital or small letters. Say nothing if the setting is empty, and nothing about your own messages.',
      hint: 'toLowerCase on both sides makes the comparison fair. Every text includes the empty text, so ask for that case on its own.',
      fuller: 'Start with `const word = settings.store.word.toLowerCase();`. Then `if (!word || !message.content.toLowerCase().includes(word)) return;`: the `||` means “or”, so it stops if the word is empty or if it isn’t in the message. For your own messages, `if (message.author.id === AuthenticationStore.getId()) return;`. All three come before showToast.',
      show: {
        code: (code) =>
          code.replace(
            /^(\s*MESSAGE_CREATE\(.*)$/m,
            '$1\n            const word = settings.store.word.toLowerCase();\n            if (!word || !message.content.toLowerCase().includes(word)) return;\n            if (message.author.id === AuthenticationStore.getId()) return;',
          ),
        text: 'Three reasons to stop, and what is left gets reported.',
      },
      async check({ set, receive, send }) {
        const line = 'MESSAGE_CREATE(';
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
