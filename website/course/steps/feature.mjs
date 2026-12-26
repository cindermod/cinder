import { addAfter, addWithin, fill } from '../edit.mjs';

const GAP = '// your idea goes here';
async function check({ code, start, plugin, send, receive, menu, click, power, set }) {
  if (code.trim() === start.trim()) return { say: 'The code hasn’t changed yet. Pick an idea or use your own, and add something.' };
  if (code.includes(GAP)) return { say: 'You haven’t added your idea yet. If you don’t know where to start, press “Help me”.', line: GAP };
  for (const text of ['', 'hello', 'hi o/ a -> b', 'two\nlines', 'https://example.com', '👋🏽']) {
    await send(text);
    await receive(text);
    for (const { id } of (await menu(text)).items) await click(id);
  }
  for (const { key, type, value } of plugin.settings) if (typeof value === 'string' && type >= 0) await set(key, '');
  await send('hello');
  await receive('hello');
  await power(false);
  const left = await receive('ping o/ hello');
  if (left.toasts.length) return { say: 'It runs, but after I turned it off, your plugin still reacted to Robin. What’s missing in stop?', line: 'stop()' };
  await power(true);
  return {
    ok: true,
    say: `${plugin.name} runs with your change. I tried six messages, every button and the switch, and nothing broke. Only you can tell if it does what you had in mind, so try it in the chat.`,
  };
}
const REFERENCE = ['Everything Cinder offers', 'api'];
const read = ['Find a plugin in the [library](/library) that does something similar.', 'Open its folder among [Cinder’s own plugins](https://github.com/cindermod/cinder/tree/main/runtime/plugins).', 'Look for the lines you know. You don’t have to understand all of it.'];

// Where an idea goes: behind the line that changes the message, or first thing in one of the plugin's functions.
const behind = (code) => addAfter(code, 'message.content =', `        ${GAP}`, false);
const first = (name) => (code) => addWithin(code, name, `            ${GAP}`);
const idea = (title, text, into, blocks, recipe) => ({
  title,
  text,
  into,
  blocks: () => blocks,
  recipe,
  answer: (recipe ?? blocks.map((_, i) => i)).map((i) => blocks[i][0]).join(recipe ? '' : '\n'),
});
const CONTENT = ['message.content', 'The text of the message. You need it twice, like in your first line.'];
const IS = [' = ', 'Puts what is on the right into what is on the left.'];
const ENTRY = (id, label, what) => `children.push(Menu.MenuItem({
    id: "${id}",
    label: "${label}",
    icon: "Copy",
    action: () => copyWithToast(${what}),
}));`;

const shared = {
  id: 'feature',
  free: true,
  gap: GAP,
  code: (last) => last,
  isNew: (line) => line === GAP,
  lines: [
    [GAP, 'The empty spot for your idea. If you want to put it somewhere else, remove this line and write it there.'],
    ['message.content =', 'One more change to the text of the message.'],
  ],
  check,
};
const show = (text) => ({ code: (code, words, one) => (one.into(code) === null ? code : fill(code.includes(GAP) ? code : one.into(code), GAP, one.answer)), text });

export default {
  id: 'feature',
  levels: {
    first: {
      ...shared,
      title: 'What else should it do?',
      what: 'Now it’s up to you. You’ll add something to your plugin that nobody told you to write.',
      why: 'People learn to code by wanting something and trying until it works. You know enough for that now: hooks, settings, conditions, buttons and events.',
      about: 'Pick an idea, and we’ll add an empty spot where it belongs. You can also do something else entirely, anywhere you like in the code.',
      ask: 'Which one do you want to build?',
      ideas: [
        idea('One more shortcut', '`<3` becomes a heart.', behind, [CONTENT, IS, ['.replaceAll("<3", "❤️");', 'Goes after the text. It finds <3 and puts a heart there instead. You can use other characters.']], [0, 1, 0, 2]),
        idea('Say good morning', 'A short message pops up when someone writes “good morning”.', first('MESSAGE_CREATE('), [
          ['if (message.content.includes("good morning")) ', 'Checks if these words are in the message. What follows only happens if they are.'],
          ['showToast("Good morning to you too!");', 'Shows a short message on the screen. The words are up to you.'],
        ], [0, 1]),
        idea('A second button', 'It copies a message in capital letters.', first('message(children'), [
          ['children.push(Menu.MenuItem({ ', 'Starts another menu entry.'],
          ['id: "copy-loud", label: "Copy in capitals", icon: "Copy", ', 'Its facts: its own name, the words people see and the picture.'],
          ['action: () => copyWithToast(message.content.toUpperCase()) ', 'What a click does. toUpperCase makes all letters uppercase.'],
          ['}));', 'Closes everything that was opened.'],
        ], [0, 1, 2, 3]),
      ],
      task: ['Pick an idea, or think of one yourself.', 'Write it, and try it after every small change.', 'Press Check to see if anything broke.'],
      hint: 'Copy a line that does almost what you want, and change it. That’s how most code starts, even for people who do this for a living.',
      show: show('This is one way to build the idea. Change it until it feels like yours.'),
      reference: REFERENCE,
      more: [['If you want to see how others did it', read]],
      learned: 'Write a small piece, try it, then write the next one. That’s all there is to it, and it never changes.',
    },
    some: {
      ...shared,
      rows: true,
      title: 'What else should it do?',
      what: 'You’ll add something of your own to the plugin.',
      why: 'You know the parts now: hooks, settings, menus, events and clean-up. It gets interesting when you put them together to make something you want.',
      about: 'Pick an idea, and we’ll add an empty spot where it belongs, or do something else. Look things up as you go, because nobody knows all the names by heart.',
      ask: 'Which one do you want to build?',
      ideas: [
        idea('Tidy dots', '`...` becomes one character, `…`.', behind, [['message.content = message.content.replaceAll("...", "…");', 'One more change, after yours.']]),
        idea('A quiet night', 'No toasts between 22:00 and 7:00.', first('MESSAGE_CREATE('), [
          ['const hour = new Date().getHours();', 'The current hour, from 0 to 23.'],
          ['if (hour >= 22 || hour < 7) return;', 'The night goes past midnight, so it’s “after 22 or before 7”.'],
        ]),
        idea('How long is it?', 'A menu entry copies how many characters a message has.', first('message(children'), [
          ['const size = Array.from(message.content).length;', 'Makes a list of the characters and counts them. This way, an emoji counts as one.'],
          [ENTRY('helper-size', 'Copy the length', 'String(size)'), 'Another entry. String turns the number into text.'],
        ]),
      ],
      task: ['Pick an idea, or think of one yourself.', 'Build the smallest version you can try.', 'If people might want it to work differently, make it a setting.'],
      hint: 'Write down in one sentence when it should happen. “When I send”, “when someone writes” and “when I click” are three different places in the code.',
      show: show('This is the smallest version of the idea. You can build on it.'),
      reference: REFERENCE,
      more: [['If you want to see how others did it', read]],
      learned: 'First decide when it happens, then build the smallest version, then add settings.',
    },
    often: {
      ...shared,
      title: 'What else should it do?',
      what: 'You’ll add your own feature.',
      why: 'So far, we’ve set the goal for each step. Here, the check only looks for things no plugin should do: throw an error, or keep running after it’s turned off.',
      about: 'Need a goal? You could let people send a message anyway from the menu, hold back a message that’s the same as the last one, or count the held-back messages and show the number on start.',
      isNew: () => false,
      gap: undefined,
      task: ['Decide when it happens: on send, on an event or on a click.', 'Build it, and add a setting if people might want it to work differently.'],
      hint: 'Each of the three goals fits into a hook or menu that the plugin already has.',
      fuller: 'For the repeated message, keep the last text at the top level and compare it in the send hook. Return `{ cancel: true }` if it’s the same, and clear it in `stop`.',
      show: {
        code: (code) => {
          const kept = addWithin(code.replace(/^const recent = \[\];$/m, 'const recent = [];\nlet last = "";'), 'onBeforeMessageSend(', '        if (message.content === last) return { cancel: true };\n        last = message.content;');
          return kept && code.includes('const recent = [];') && !code.includes('let last') ? kept.replace(/^( *)recent\.length = 0;$/m, '$1recent.length = 0;\n$1last = "";') : code;
        },
        text: 'We chose the second goal: you can’t send the same message twice in a row.',
      },
      reference: REFERENCE,
      more: [['If you want to see how others did it', read]],
      learned: 'Pick the moment first. The rest is ordinary code.',
    },
  },
};
