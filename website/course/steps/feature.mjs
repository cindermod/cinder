import { addAfter, addWithin, fill } from '../edit.mjs';

const GAP = '// your idea goes here';
async function check({ code, start, plugin, send, receive, menu, click, power, set }) {
  if (code.trim() === start.trim()) return { say: 'The code is still the one from before. Pick an idea or take your own, and add something.' };
  if (code.includes(GAP)) return { say: 'The place for your idea is still empty. If you don’t know how to begin, press “Help me”.', line: GAP };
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
  if (left.toasts.length) return { say: 'It runs. But after I switched it off, your plugin still reacted to Robin. What is missing in stop?', line: 'stop()' };
  await power(true);
  return {
    ok: true,
    say: `${plugin.name} runs with your change. I tried six messages, every button and the switch, and nothing broke. If it does what you had in mind, only you can tell: try it in the chat.`,
  };
}
const REFERENCE = ['Every piece that Cinder offers', 'api'];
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
const CONTENT = ['message.content', 'The text of the message. You need it twice, as in your first line.'];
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
    [GAP, 'The empty place for your idea. If you want it somewhere else, take this line away and write there.'],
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
      what: 'Now you decide. You add something to your plugin that nobody told you to write.',
      why: 'People learn to write code by wanting something and trying until it works. You know enough for that now: hooks, settings, questions, buttons and events.',
      about: 'Pick an idea, and we make an empty place where it belongs. Or do something else entirely, wherever you like in the code.',
      ask: 'Which one do you want to build?',
      ideas: [
        idea('One more sign', '`<3` becomes a heart.', behind, [CONTENT, IS, ['.replaceAll("<3", "❤️");', 'Belongs behind the text. It looks for <3 and puts a heart there. You can take other signs.']], [0, 1, 0, 2]),
        idea('Say good morning', 'A short message comes up when somebody writes “good morning”.', first('MESSAGE_CREATE('), [
          ['if (message.content.includes("good morning")) ', 'Asks if these words are in the message. What follows only happens if they are.'],
          ['showToast("Good morning to you too!");', 'Shows a short message on the screen. The words are up to you.'],
        ], [0, 1]),
        idea('A second button', 'It copies a message in capital letters.', first('message(children'), [
          ['children.push(Menu.MenuItem({ ', 'Begins one more entry for the menu.'],
          ['id: "copy-loud", label: "Copy in capitals", icon: "Copy", ', 'Its facts: a name of its own, the words that people see, and the picture.'],
          ['action: () => copyWithToast(message.content.toUpperCase()) ', 'What a click does. toUpperCase makes all letters big.'],
          ['}));', 'Closes everything that was opened.'],
        ], [0, 1, 2, 3]),
      ],
      task: ['Pick an idea, or think of one yourself.', 'Write it, and try it after every small change.', 'Press Check: it tells you if something broke.'],
      hint: 'Copy a line that does nearly what you want, and change it. That is how most code begins, also for people who do this for a living.',
      show: show('This is one way to build the idea. Change it until it is yours.'),
      reference: REFERENCE,
      more: [['When you want to see how others did it', read]],
      learned: 'Small piece, try, next piece. That is all there is to it, and it never changes.',
    },
    some: {
      ...shared,
      rows: true,
      title: 'What else should it do?',
      what: 'You add something of your own to the plugin.',
      why: 'You know the parts now: hooks, settings, menus, events and clean-up. Putting them together for something that you want yourself is where it gets interesting.',
      about: 'Pick an idea, and we make an empty place where it belongs. Or do something else. Look things up as you go: nobody knows the names by heart.',
      ask: 'Which one do you want to build?',
      ideas: [
        idea('Tidy dots', '`...` becomes one sign, `…`.', behind, [['message.content = message.content.replaceAll("...", "…");', 'One more change, after yours.']]),
        idea('A quiet night', 'No toasts between 22 and 7 o’clock.', first('MESSAGE_CREATE('), [
          ['const hour = new Date().getHours();', 'The hour of the clock right now, from 0 to 23.'],
          ['if (hour >= 22 || hour < 7) return;', 'The night goes past midnight, so it is “after 22 or before 7”.'],
        ]),
        idea('How long is it?', 'A menu entry copies how many characters a message has.', first('message(children'), [
          ['const size = Array.from(message.content).length;', 'A list of the characters, and how many there are. This way an emoji counts as one.'],
          [ENTRY('helper-size', 'Copy the length', 'String(size)'), 'One more entry. String makes a text out of the number.'],
        ]),
      ],
      task: ['Pick an idea, or think of one yourself.', 'Build the smallest version that you can try.', 'If people may want it differently, make it a setting.'],
      hint: 'Write down in one sentence when it should happen. “When I send”, “when somebody writes” and “when I click” are three different places in the code.',
      show: show('This is the smallest version of the idea. Go on from here.'),
      reference: REFERENCE,
      more: [['When you want to see how others did it', read]],
      learned: 'First the moment, then the smallest version, then the settings.',
    },
    often: {
      ...shared,
      title: 'What else should it do?',
      what: 'You add a feature of your own.',
      why: 'So far each step had a goal that we knew. Here the check only looks for what no plugin may do: throw, or go on after it was switched off.',
      about: 'If you need a goal: let people send a message anyway, from the menu. Or hold back one that is the same as the last. Or count what was held back, and show it on start.',
      isNew: () => false,
      gap: undefined,
      task: ['Decide when it happens: on send, on an event, or on a click.', 'Build it, and add a setting if people may want it differently.'],
      hint: 'Each of the three goals fits into a hook or a menu that the plugin has already.',
      fuller: 'For the repeated message: keep the last text at the top level, compare it in the send hook, and return `{ cancel: true }` if it is the same. Empty it in `stop`.',
      show: {
        code: (code) => {
          const kept = addWithin(code.replace(/^const recent = \[\];$/m, 'const recent = [];\nlet last = "";'), 'onBeforeMessageSend(', '        if (message.content === last) return { cancel: true };\n        last = message.content;');
          return kept && code.includes('const recent = [];') && !code.includes('let last') ? kept.replace(/^( *)recent\.length = 0;$/m, '$1recent.length = 0;\n$1last = "";') : code;
        },
        text: 'We took the second goal: the same message can’t go out twice in a row.',
      },
      reference: REFERENCE,
      more: [['When you want to see how others did it', read]],
      learned: 'Pick the moment first. The rest is ordinary code.',
    },
  },
};
