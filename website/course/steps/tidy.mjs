import { addAtEnd, addBefore, addImport, change } from '../edit.mjs';

const ends = `    start() {
        showToast("Waves so far: " + count);
    },

    stop() {
    },`;
const PING = `const answerPing = ({ message }) => {
    if (message.content === "ping") showToast("pong");
};`;
const LISTEN = `    start() {
        FluxDispatcher.subscribe("MESSAGE_CREATE", answerPing);
    },`;
const RECENT = `    start() {
        FluxDispatcher.subscribe("MESSAGE_CREATE", ({ message }) => {
            recent.push(message.content);
            const same = recent.filter(text => text === message.content);
            if (same.length === 3) showToast("Three times the same message");
        });
    },`;
const NAMED = `const onMessage = ({ message }) => {
    recent.push(message.content);
    if (recent.length > 50) recent.shift();
    const same = recent.filter(text => text === message.content);
    if (same.length === 3) showToast("Three times the same message");
};`;

export default {
  id: 'tidy',
  levels: {
    first: {
      title: 'Start and stop',
      what: 'You say what happens when somebody switches your plugin on or off.',
      why: 'Every plugin has a switch, and off has to mean off. Cinder takes away the hooks, buttons and events that you listed. What you keep yourself stays, though. Let Robin wave, then switch the plugin off and on in the practice Discord: the old number is still there.',
      about: '`start` and `stop` are two more names that Cinder looks for. It calls the first one when the plugin is switched on, and the second one when it is switched off. In stop there is nothing yet.',
      code: (last) => (/^\s*stop\(\)/m.test(last) ? last : addAtEnd(last, ends)),
      isNew: (line) => /^(start\(\)|stop\(\))/.test(line),
      lines: [
        ['start() {', 'Cinder calls this when the plugin is switched on, and each time Discord starts. Ours says how many waves there were.'],
        ['stop() {', 'Cinder calls this when the plugin is switched off. Here you tidy up.'],
      ],
      task: 'Put a line into `stop` that sets the number back to 0. Then try it: wave, off, on.',
      hint: 'You have seen how a number changes: count = count + 1. This time it becomes 0. The line goes between stop() { and the } below it.',
      show: {
        code: (code) => code.replace(/^(\s*stop\(\) \{)$/m, '$1\n        count = 0;'),
        text: 'When the plugin is switched off, the number goes back to where it began. The next start is a fresh one.',
      },
      more: [
        ['What else has to be tidied up?', 'Everything you started or changed yourself and didn’t list in the plugin. Cinder also stops timers that a plugin left running. That is a safety net, and a good plugin doesn’t need it.'],
      ],
      async check({ receive, power }) {
        const line = 'stop()';
        await receive('hello o/');
        await receive('hello o/');
        await power(false);
        const { toasts } = await power(true);
        if (!toasts.length) return { say: 'I switched the plugin off and on, and start said nothing. Is showToast still in it?', line: 'start()' };
        if (!/0/.test(toasts[0])) return { say: `Robin waved twice. I switched the plugin off and on, and it said “${toasts[0]}”. The old number is still there.`, line };
        const next = await receive('hello o/');
        if (!/1/.test(next.toasts[0] ?? '')) return { say: 'After the fresh start Robin waved once, and the number wasn’t 1.', line: 'count =' };
        return { ok: true, say: `Off and on again, and it says “${toasts[0]}”. Off means off.` };
      },
      learned: 'start runs at the beginning, stop at the end. What you changed yourself, you put back yourself.',
    },
    some: {
      title: 'Leave nothing behind',
      what: 'You add a listener by hand, and then you make sure that it goes away again.',
      why: 'What you list in the plugin, such as `flux` or `contextMenus`, Cinder removes for you. What you add yourself in `start` stays until you take it away. Let Robin write `ping`, switch the plugin off, and let Robin write it again: it still answers.',
      about: '`FluxDispatcher.subscribe` does by hand what `flux` does for you. You need it when you want to listen only some of the time. `start` and `stop` are called with the switch, and when Discord starts.',
      code: (last) =>
        last.includes('FluxDispatcher.subscribe')
          ? last
          : change(last, [addImport, '@webpack/common', 'FluxDispatcher'], [addBefore, 'export default', PING], [addAtEnd, LISTEN]),
      isNew: (line) => /^(const answerPing|if \(message\.content === "ping"|start\(\)|FluxDispatcher)/.test(line),
      task: 'Write the `stop` that belongs to this `start`, so that a plugin that is off stays silent.',
      hint: 'There is an unsubscribe that takes the same two things as subscribe.',
      fuller: 'Below the `},` of start, add `stop() { FluxDispatcher.unsubscribe("MESSAGE_CREATE", answerPing); },`. It has to be the same function as in subscribe. That is why answerPing has a name of its own above the plugin: a function written into the call could never be named again.',
      show: {
        code: (code) => addAtEnd(code, '    stop() {\n        FluxDispatcher.unsubscribe("MESSAGE_CREATE", answerPing);\n    },'),
        text: 'Same event, same function. What start adds, stop takes away.',
      },
      async check({ receive, power }) {
        const line = 'start()';
        const pongs = async () => (await receive('ping')).toasts.filter((text) => text === 'pong').length;
        if ((await pongs()) !== 1) return { say: 'Robin wrote “ping”, and there should be one “pong”.', line };
        await power(false);
        if (await pongs()) return { say: 'I switched the plugin off, Robin wrote “ping”, and it answered “pong”. The listener is still there.', line };
        await power(true);
        const again = await pongs();
        if (again !== 1) return { say: `After switching it off and on again, one “ping” got ${again} answers.`, line };
        return { ok: true, say: 'It answers while it is on, stays silent while it is off, and answers once after that.' };
      },
      learned: 'Prefer the keys of the plugin. For everything you add in start, write the opposite in stop.',
    },
    often: {
      title: 'State and clean-up',
      what: 'You fix a listener that outlives its plugin.',
      why: 'A plugin can be switched off and on while Discord runs, and its module isn’t loaded again for that. Listeners from `start` and everything at the top level live on. In a review this is the most common reason for a change.',
      about: 'The new part warns when the same message comes three times. Hooks that are keys of the plugin, and timers, are removed by Cinder. `FluxDispatcher.subscribe` is not. The list has a second problem: Discord can run for days.',
      code: (last) =>
        last.includes('FluxDispatcher.subscribe')
          ? last
          : change(last, [addImport, '@webpack/common', 'FluxDispatcher'], [addBefore, 'export default', 'const recent = [];'], [addAtEnd, RECENT]),
      isNew: (line) => /^(const recent|start\(\)|FluxDispatcher|recent\.push|const same|if \(same)/.test(line),
      task: 'Make off mean off: no toast while the plugin is off, and nothing remembered when it is switched on again. And keep at most the last 50 messages.',
      hint: 'unsubscribe needs the same function that was subscribed, so give it a name outside of start. A const array can be emptied with length = 0.',
      fuller: 'Move the arrow function out of `start` to the top level: `const onMessage = ({ message }) => { ... };`. Then `start` subscribes `onMessage`, and `stop` unsubscribes it and sets `recent.length = 0`. After the push, `if (recent.length > 50) recent.shift();` forgets the oldest message.',
      show: {
        code: (code) =>
          code
            .replace(/FluxDispatcher\.subscribe\("MESSAGE_CREATE", \(\{ message \}\) => \{[\s\S]*?\n {8}\}\);/, 'FluxDispatcher.subscribe("MESSAGE_CREATE", onMessage);')
            .replace('const recent = [];', () => `const recent = [];\n\n${NAMED}`)
            .replace(/(\n {8}FluxDispatcher\.subscribe\("MESSAGE_CREATE", onMessage\);\n {4}\},)/, '$1\n\n    stop() {\n        FluxDispatcher.unsubscribe("MESSAGE_CREATE", onMessage);\n        recent.length = 0;\n    },'),
        text: 'One function with a name, subscribed and unsubscribed. The list has an upper limit and is emptied on stop.',
      },
      async check({ receive, power }) {
        const line = 'start()';
        const times = async (text, n) => {
          let toasts = 0;
          for (let i = 0; i < n; i++) toasts += (await receive(text)).toasts.length;
          return toasts;
        };
        if ((await times('same', 3)) !== 1) return { say: 'Robin wrote the same message three times, and there should be exactly one toast.', line };
        await times('again', 2);
        await power(false);
        if (await times('off', 3)) return { say: 'I switched the plugin off, Robin wrote the same three times, and the toast came. The listener is still subscribed.', line };
        await power(true);
        if (await times('again', 1)) return { say: 'Robin wrote “again” twice before I switched the plugin off, and once after I switched it on. That made three: the old messages are still remembered.', line: 'const recent' };
        await times('old', 2);
        for (let i = 0; i < 55; i++) await receive(`message ${i}`);
        if (await times('old', 1)) return { say: 'Robin wrote “old” twice, then 55 other messages, then “old” again, and it still counted all three. Keep at most 50.', line: 'const recent' };
        return { ok: true, say: 'Silent while it is off, fresh when it is on again, and never more than 50 messages.' };
      },
      learned: 'The module outlives the switch. Whatever start or the top level holds on to, stop lets go.',
    },
  },
};
