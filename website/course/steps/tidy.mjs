import { addAtEnd, addBefore, addImport, change, fill } from '../edit.mjs';

const CLEAN = '// your clean-up line goes here';
const PLACE = '// your stop goes here';
const ends = `    start() {
        showToast("So far: " + count);
    },

    stop() {
        ${CLEAN}
    },`;
const PING = `const answerPing = ({ message }) => {
    if (message.content === "ping") showToast("pong");
};`;
const LISTEN = `    start() {
        FluxDispatcher.subscribe("MESSAGE_CREATE", answerPing);
    },

    ${PLACE}`;
const STOP = [
  ['stop() {', 'Cinder calls this when the plugin is turned off.'],
  ['    FluxDispatcher.unsubscribe("MESSAGE_CREATE", answerPing);', 'Removes the listener. It needs the same event and the same function as in start.'],
  ['},', 'Closes the function. The comma means that another key can follow.'],
];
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
      what: 'You’ll decide what happens when someone turns your plugin on or off.',
      why: 'Off has to mean off. Cinder removes the hooks, buttons and events you listed, but anything you keep yourself stays. Your plugin would still have the old number the next time it’s turned on.',
      about: '`start` and `stop` are two more names that Cinder looks for. It calls the first one when the plugin is turned on and the second one when it’s turned off. There’s nothing in stop yet.',
      code: (last) => (/^\s*stop\(\)/m.test(last) ? last : addAtEnd(last, ends)),
      isNew: (line) => /^(start\(\)|showToast\("So far: " \+ count|stop\(\)|\/\/ your clean|count = 0)/.test(line),
      lines: [
        ['start() {', 'Cinder calls this when the plugin is turned on, and each time Discord starts.'],
        ['showToast(', 'Ours says how often your text has come up so far.'],
        ['stop() {', 'Cinder calls this when the plugin is turned off. This is where you clean up.'],
        [CLEAN, 'The empty spot. Your line replaces this one.'],
      ],
      gap: CLEAN,
      task: ['Write a line in `stop` that sets the number back to 0.', 'Send your text as Robin, then turn the plugin off and on in the practice Discord’s settings.'],
      hint: 'You’ve seen how a number changes: count = count + 1. This time, it becomes 0.',
      blocks: () => [
        ['count', 'The place where the number is kept.'],
        [' = ', 'Puts what is on the right into what is on the left.'],
        ['0;', 'The number it starts with. The ; ends the line.'],
      ],
      begin: ['count = ', 'This means “the number becomes…”. All that’s missing is the new number.'],
      show: {
        code: (code) => fill(code, CLEAN, 'count = 0;'),
        text: 'When the plugin is turned off, the number goes back to 0. Next time, it starts fresh.',
      },
      more: [
        ['If your own plugin starts more things', 'Clean up everything you started or changed yourself and didn’t list in the plugin. Cinder also stops timers that were left running, but only as a safety net.'],
      ],
      async check({ receive, power, words: { from }, code }) {
        const line = code.includes(CLEAN) ? CLEAN : 'stop()';
        await receive(`hello ${from}`);
        await receive(`hello ${from}`);
        await power(false);
        const { toasts } = await power(true);
        if (!toasts.length) return { say: 'I turned the plugin off and on, but start didn’t show anything. Is showToast still in it?', line: 'start()' };
        if (!/0/.test(toasts[0])) return { say: `Robin wrote “${from}” twice. I turned the plugin off and on, and it said “${toasts[0]}”. The old number is still there.`, line };
        const next = await receive(`hello ${from}`);
        if (!/1/.test(next.toasts[0] ?? '')) return { say: 'After the fresh start, Robin wrote it once, but the number wasn’t 1.', line: 'count =' };
        return { ok: true, say: `I turned it off and on again, and it says “${toasts[0]}”. Off means off.` };
      },
      learned: 'start runs at the beginning and stop at the end. If you changed something yourself, you have to change it back.',
    },
    some: {
      title: 'Leave nothing behind',
      what: 'You’ll add a listener by hand, then make sure it’s removed again.',
      why: 'Cinder removes anything you list in the plugin, such as `flux` or `contextMenus`. Anything you add yourself in `start` stays until you remove it. This plugin answers `ping` even when it’s turned off.',
      about: '`FluxDispatcher.subscribe` does by hand what `flux` does for you. You need it if you only want to listen some of the time. The switch calls `start` and `stop`, and `start` also runs when Discord starts.',
      code: (last) =>
        last.includes('FluxDispatcher.subscribe')
          ? last
          : change(last, [addImport, '@webpack/common', 'FluxDispatcher'], [addBefore, 'export default', PING], [addAtEnd, LISTEN]),
      isNew: (line) => /^(const answerPing|if \(message\.content === "ping"|start\(\)|stop\(\)|FluxDispatcher|\/\/ your stop)/.test(line),
      lines: [[PLACE, 'The counterpart to start goes here.']],
      gap: PLACE,
      rows: true,
      once: true,
      task: ['Write the `stop` for this `start`.', 'Send `ping` as Robin while the plugin is off. It has to stay silent.'],
      hint: 'There’s an unsubscribe that takes the same two things as subscribe.',
      blocks: () => STOP,
      begin: ['stop() {\n    // remove the listener here\n},', 'The function is there. Now add the line that removes what start added.'],
      show: {
        code: (code) => fill(code, PLACE, STOP.map(([row]) => row).join('\n')),
        text: 'It’s the same event and the same function. stop removes what start adds.',
      },
      async check({ receive, power, code }) {
        const line = code.includes(PLACE) ? PLACE : 'start()';
        const pongs = async () => (await receive('ping')).toasts.filter((text) => text === 'pong').length;
        if ((await pongs()) !== 1) return { say: 'Robin wrote “ping”, but there wasn’t exactly one “pong”.', line };
        await power(false);
        if (await pongs()) return { say: 'I turned the plugin off, Robin wrote “ping”, and it still answered “pong”. The listener is still there.', line };
        await power(true);
        const again = await pongs();
        if (again !== 1) return { say: `After I turned it off and on again, one “ping” got ${again} answers.`, line };
        return { ok: true, say: 'It answers while it’s on, stays silent while it’s off and answers once when it’s back on.' };
      },
      learned: 'Use the plugin’s own keys when you can. For everything you add in start, write the opposite in stop.',
    },
    often: {
      title: 'State and clean-up',
      what: 'You’ll fix a listener that keeps running after its plugin is turned off.',
      why: 'A plugin can be turned off and on while Discord runs, but its module isn’t loaded again. Listeners from `start` and everything at the top level stay. This is the most common reason we ask for changes in a review.',
      about: 'The new part shows a warning when the same message arrives three times. Cinder removes hooks that are keys of the plugin, but not `FluxDispatcher.subscribe`. The list has a second problem: it keeps growing, and Discord can run for days.',
      code: (last) =>
        last.includes('FluxDispatcher.subscribe')
          ? last
          : change(last, [addImport, '@webpack/common', 'FluxDispatcher'], [addBefore, 'export default', 'const recent = [];'], [addAtEnd, RECENT]),
      isNew: (line) => /^(const recent|const onMessage|start\(\)|stop\(\)|FluxDispatcher|recent\.|const same|if \((same|recent))/.test(line),
      reference: ['Clean-up in the reference', 'timers-belong-to-their-plugin'],
      task: ['Don’t show a toast while the plugin is off.', 'Don’t remember old messages when it’s turned on again.', 'Only keep the last 50 messages.'],
      hint: 'unsubscribe needs the same function that was subscribed, so give it a name outside start. You can empty a const array with length = 0.',
      fuller: 'Move the arrow function to the top level as `const onMessage`. Then `start` subscribes it, and `stop` unsubscribes it and sets `recent.length = 0`. After the push, `if (recent.length > 50) recent.shift();` forgets the oldest message.',
      show: {
        code: (code) =>
          code
            .replace(/FluxDispatcher\.subscribe\("MESSAGE_CREATE", \(\{ message \}\) => \{[\s\S]*?\n {8}\}\);/, 'FluxDispatcher.subscribe("MESSAGE_CREATE", onMessage);')
            .replace('const recent = [];', () => `const recent = [];\n\n${NAMED}`)
            .replace(/(\n {8}FluxDispatcher\.subscribe\("MESSAGE_CREATE", onMessage\);\n {4}\},)/, '$1\n\n    stop() {\n        FluxDispatcher.unsubscribe("MESSAGE_CREATE", onMessage);\n        recent.length = 0;\n    },'),
        text: 'One named function is subscribed and unsubscribed. The list has a limit and is emptied on stop.',
      },
      async check({ receive, power }) {
        const line = 'start()';
        const times = async (text, n) => {
          let toasts = 0;
          for (let i = 0; i < n; i++) toasts += (await receive(text)).toasts.length;
          return toasts;
        };
        if ((await times('same', 3)) !== 1) return { say: 'Robin wrote the same message three times, but there wasn’t exactly one toast.', line };
        await times('again', 2);
        await power(false);
        if (await times('off', 3)) return { say: 'I turned the plugin off, Robin wrote the same message three times, and there was still a toast. The listener is still subscribed.', line };
        await power(true);
        if (await times('again', 1)) return { say: 'Robin wrote “again” twice before I turned the plugin off, and once after I turned it back on. It counted three, so it still remembers the old messages.', line: 'const recent' };
        await times('old', 2);
        for (let i = 0; i < 55; i++) await receive(`message ${i}`);
        if (await times('old', 1)) return { say: 'Robin wrote “old” twice, then 55 other messages, then “old” again, and it still counted all three. Keep at most 50.', line: 'const recent' };
        return { ok: true, say: 'It’s silent while it’s off, starts fresh when it’s back on and never keeps more than 50 messages.' };
      },
      learned: 'The module stays loaded when the plugin is turned off. Whatever start or the top level keeps, stop has to let go.',
    },
  },
};
