// There is no right answer here, so the check uses the plugin in every way it knows and sees if something breaks.
async function check({ code, start, plugin, send, receive, menu, click, power, set }) {
  if (code.trim() === start.trim()) return { say: 'The code is still the one from before. Pick an idea, or take your own, and change something.' };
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
  if (left.toasts.length) return { say: 'It runs. But I switched it off, Robin wrote something, and your plugin still reacted. What is missing in stop?', line: 'stop()' };
  await power(true);
  return {
    ok: true,
    say: `${plugin.name} runs with your change. I sent six different messages, let Robin write them too, clicked every button and used the switch, and nothing broke. If it does what you had in mind, only you can tell: try it in the chat.`,
  };
}
const look = 'In the [reference](https://github.com/cindermod/cinder/blob/main/docs/writing-plugins.md#api) you find every piece that Cinder offers. Search the page for a word such as “menu” or “toast”.';
const read = 'All of [Cinder’s own plugins](https://github.com/cindermod/cinder/tree/main/runtime/plugins) can be read. Find one in the [library](/library) that does something similar, open its folder and look for the lines you know. You don’t have to understand all of it.';

export default {
  id: 'feature',
  levels: {
    first: {
      title: 'Your own idea',
      what: 'Now you decide. You add something to your plugin that nobody told you to write.',
      why: 'Following steps is a good start, but people learn to write code by wanting something and trying until it works. You know enough for that now: hooks, settings, questions, buttons and events.',
      about: 'There is no new line this time. Below are three ideas, from small to larger, with hints and without a solution. Or do something else entirely. Begin with the smallest piece that you can try out, and check it before you go on.',
      code: (last) => last,
      task: 'Pick an idea and build it. Try it in the chat after every small change. The check can’t know what you have in mind: it tells you if something broke.',
      hint: 'Copy a line that does nearly what you want, and change it. That is how most code begins, also for people who do this for a living.',
      show: {
        code: (code) => code.replace(/^(\s*message\.content = .*"o\/".*)$/m, '$1\n        message.content = message.content.replaceAll("<3", "❤️");'),
        text: 'We took the first idea: <3 becomes a heart. Your own idea is worth more than ours, so go on from here.',
      },
      more: [
        ['Small: one more sign', 'Let `<3` become ❤️. You have written a line like that before.'],
        ['Medium: a second setting', 'Make the smile a setting too. You need a second block below greeting, and a different name for it. Then use it where 🙂 is now.'],
        ['Larger: good morning', 'Show a message when somebody writes “good morning”. The place for it is where you count the waves, but the first line there stops for everything without o/. Think about where your question has to go.'],
        ['How do I find out what is possible?', look],
        ['Can I look at other plugins?', read],
      ],
      check,
      learned: 'Small piece, try, next piece. That is all there is to it, and it never changes.',
    },
    some: {
      title: 'Your own feature',
      what: 'You add something of your own to the plugin.',
      why: 'You know the parts now: hooks, settings, menus, events and clean-up. Putting them together for something that you want yourself is where it gets interesting.',
      about: 'Three ideas are below, with hints only. Look things up as you go: nobody knows the names by heart.',
      code: (last) => last,
      task: 'Build one of the ideas, or your own. The check uses every hook, button and setting and tells you if something throws or if something is left after switching off.',
      hint: 'Write down in one sentence when it should happen. “When I send”, “when somebody writes” and “when I click” are three different places in the code.',
      fuller: 'Take the first idea. “When I send” means `onBeforeMessageSend`. Add a line after the one with the arrow: `message.content = message.content.replaceAll("--", "–");`. Try it, then make it a setting: a new BOOLEAN block in the settings, and `if (settings.store.dashes)` in front of the line. For every idea it goes the same way: find the moment, do the smallest version, then add the setting.',
      show: {
        code: (code) => code.replace(/^(\s*message\.content = .*→.*)$/m, '$1\n        message.content = message.content.replaceAll("...", "…");'),
        text: 'We made three dots one character. It is small on purpose: go on with your own idea.',
      },
      more: [
        ['Small: more signs', 'Turn `--` into a dash and `...` into one character, with a switch of its own.'],
        ['Medium: several words', 'Let the setting word take a list with commas, and say in the toast which one it was.'],
        ['Larger: a quiet time', 'Say nothing between two hours that people can set. `new Date().getHours()` gives you the hour. What happens if the time goes past midnight?'],
        ['Where do I look things up?', look],
        ['Can I look at other plugins?', read],
      ],
      check,
      learned: 'First the moment, then the smallest version, then the settings.',
    },
  },
};
