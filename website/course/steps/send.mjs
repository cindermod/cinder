import { addAtEnd, fill } from '../edit.mjs';
import { ends, opening } from './lines.mjs';

const GAP = '// your line goes here';
const PLACE = '// your code goes here';
const empty = (gap) => `    onBeforeMessageSend(channelId, message) {
        ${gap}
    },`;
const HOOK = `    onBeforeMessageSend(channelId, message) {
        if (/\\bTODO\\b/.test(message.content)) return { cancel: true };
        message.content = message.content.trimEnd();
    },`;

// The reader's two texts as the end of our line. In the second one, a $ before some signs has a meaning of its own.
const swap = ({ from, to }) => `.replaceAll(${JSON.stringify(from)}, ${JSON.stringify(to.replace(/\$(?=[$&`'])/g, '$$$$'))});`;
const hook = 'onBeforeMessageSend(';
const GUARD = 'if (message.content.includes("`")) return;';

// A message that has nothing to do with the reader's text.
export const calmFor = (from) => ['good morning', '12 47', 'xyz'].find((text) => !text.includes(from)) ?? '';

const wordless = ({ from, to }) => {
  if (!from.trim() || !to.trim()) return { say: 'First, fill in both fields above. One of them is still empty.' };
  if (from === to) return { say: `You want “${from}” to become “${to}”. Those are the same, so nobody would see a difference.` };
  return null;
};
// Tries the change that the reader wants. Returns what is wrong, or null.
async function swaps({ send, words: { from, to }, code }) {
  const number = code.split('\n').findIndex((line) => line.trim().startsWith(hook)) + 2;
  if (number < 2) return { say: 'I can’t find onBeforeMessageSend anymore. Without it, Cinder doesn’t know when to run your code.' };
  for (const typed of [`hi ${from}`, `${from} and ${from}`]) {
    const { text, stopped } = await send(typed);
    const wanted = typed.replaceAll(from, () => to);
    if (stopped) return { say: `I sent “${typed}”, and your plugin stopped the message. It should have sent “${wanted}”.`, number };
    if (text === typed) return { say: `I sent “${typed}”. It arrived unchanged, but it should have been “${wanted}”. Does your line put the new text back into message.content?`, number };
    if (text !== wanted) return { say: `I sent “${typed}”. “${text}” arrived, but it should be “${wanted}”.${typed.startsWith('hi') ? '' : ' replace only changes the first match, while replaceAll changes them all.'}`, number };
  }
  const calm = calmFor(from);
  const { text } = await send(calm);
  return text === calm ? null : { say: `I sent “${calm}”, and “${text}” arrived. A message without “${from}” should stay as it is.`, number };
}

export default {
  id: 'send',
  levels: {
    first: {
      title: 'Change a message',
      what: 'You’ll give your plugin its first feature: changing a message right before it’s sent.',
      why: 'Once a message has been sent, it’s too late. Your plugin has to change it before that.',
      about: 'Cinder looks for a [[function]] called exactly `onBeforeMessageSend` and runs it for every message you send. This is called a [[hook]]. We’ve already added it, and what it does is up to you.',
      code: (last) => (last.includes(hook) ? last : addAtEnd(last, empty(GAP))),
      isNew: (line) => line === GAP || line.startsWith(hook) || line.startsWith('message.content ='),
      lines: [
        ...opening,
        ['name:', 'The name of your plugin.'],
        ['description:', 'Your sentence about it.'],
        ['authors:', 'You. There’s a comma at the end because more of the plugin follows.'],
        [hook, 'Cinder calls this before each message and gives it two things. channelId says where the message is going, and message is the message itself. You only need the second one.'],
        [GAP, 'The empty spot. Your line replaces this one. The two slashes mark it as a note for people, so the computer skips it.'],
        ['message.content =', 'message.content is the text of the message. replaceAll finds the first text in the brackets everywhere and puts the second one there instead. The = puts the result back into the message.'],
        ...ends,
      ],
      gap: GAP,
      words: {
        ask: 'What should your plugin change?',
        from: 'When I write',
        to: 'it should become',
        ideas: [
          { from: 'o/', to: '👋' },
          { from: 'brb', to: 'be right back' },
          { from: ':)', to: '🙂' },
        ],
      },
      task: 'Write the missing line that makes the change above, where it says “your line goes here”. There’s more than one right way to do it. We’ll run your plugin and look at the result.',
      hint: 'Try it in words first: the new message is the old message with one thing replaced by another. In code, you write where the result goes first, then =, then the result itself.',
      blocks: (words) => [
        ['message.content', 'The text of the message, as you typed it. You need it twice: once to read it and once to change it.'],
        [' = ', 'Puts what is on the right into what is on the left.'],
        [swap(words), 'Goes right after a piece of text. It finds the first thing in the brackets everywhere and puts the second one there instead.'],
      ],
      recipe: [0, 1, 0, 2],
      begin: ['message.content = ', 'This means “the new text of the message is…”. All that’s missing is the old text with your change.'],
      show: {
        code: (code, words) => fill(code, GAP, `message.content = message.content${swap(words)}`),
        text: 'This is one way to do it. Select the new line to read what each part does, or press “Bring my code back” to continue with yours.',
      },
      async check({ send, words, code }) {
        const problem = wordless(words);
        if (problem) return problem;
        if (code.includes(GAP)) return { say: 'You haven’t added your line yet. If you don’t know where to start, press “Help me”.', line: GAP };
        return (await swaps({ send, words, code })) ?? { ok: true, say: `I sent “hi ${words.from}”, and “hi ${words.to}” arrived. Other messages stay as they are. You wrote that line yourself!` };
      },
      learned: 'A hook is a moment when Cinder runs your code. Whatever you change in message is what gets sent.',
    },
    some: {
      title: 'Your first hook',
      what: 'You’ll change messages before they’re sent, but leave code alone.',
      why: 'Every Cinder plugin looks like this: facts about itself, then functions that Cinder calls at certain moments. Those are called [[hooks|hook]]. Once you know one, the others work the same way.',
      about: '`onBeforeMessageSend` runs for each message you send. It gets the channel’s [[ID]] and the message as an object. You change that object directly, so you don’t need to return it.',
      code: (last) => (last.includes(hook) ? last : addAtEnd(last, empty(PLACE))),
      isNew: (line) => line === PLACE || line.startsWith(hook) || line.startsWith('message.content =') || line.startsWith('if (message.content.includes('),
      lines: [
        [hook, 'Cinder calls this before each message is sent.'],
        [PLACE, 'Your code goes here. Use as many lines as you need.'],
        ['if (', 'Your condition. return ends the function early, so nothing below it happens.'],
        ['message.content =', 'content is the text. The new value is what everyone sees.'],
      ],
      gap: PLACE,
      rows: true,
      words: {
        ask: 'What should your plugin change?',
        from: 'When I write',
        to: 'it should become',
        ideas: [
          { from: '->', to: '→' },
          { from: 'brb', to: 'be right back' },
          { from: '(c)', to: '©' },
        ],
      },
      task: ['Make the change above everywhere in the message.', 'Leave messages with code alone. If the text has a backtick (`` ` ``) in it, don’t change anything.'],
      hint: 'Strings have includes and replaceAll methods. If there’s a backtick, return before the line that replaces the text.',
      blocks: (words) => [
        [GUARD, 'If there’s a backtick in the text, the function ends here and the message is sent as it is.'],
        [`message.content = message.content${swap(words)}`, 'Makes the change everywhere and puts the new text back into the message.'],
      ],
      begin: [GUARD, 'That takes care of messages with code. Now you just need the change itself.'],
      show: {
        code: (code, words) => fill(code, PLACE, `${GUARD}\nmessage.content = message.content${swap(words)}`),
        text: 'The condition comes first and ends the function for messages with a backtick.',
      },
      async check({ send, words, code }) {
        const problem = wordless(words);
        if (problem) return problem;
        if (`${words.from}${words.to}`.includes('`')) return { say: 'Choose two texts without a backtick, because this plugin leaves messages with backticks alone.' };
        if (code.includes(PLACE)) return { say: 'You haven’t added your code yet. If you don’t know where to start, press “Help me”.', line: PLACE };
        const wrong = await swaps({ send, words, code });
        if (wrong) return wrong;
        const typed = `see \`${words.from}\``;
        const { text } = await send(typed);
        if (text !== typed) return { say: `I sent “${typed}”, and “${text}” arrived. Check for the backtick before you replace anything.`, line: hook };
        return { ok: true, say: `“${words.from}” becomes “${words.to}”, and messages with code stay as they are.` };
      },
      learned: 'A hook gets an object and changes it. Return early for anything your plugin shouldn’t touch.',
    },
    often: {
      title: 'Where a plugin meets Discord',
      what: 'You’ll write a send hook that can also stop a message.',
      why: 'Discord Phoenix is a native app without a web page inside, so there’s no DOM, no CSS selectors and no webpack modules to patch. Cinder hooks into the app itself and calls functions in your plugin. Many names are the same as in Vencord.',
      about: 'Hooks are keys of the object. `onBeforeMessageSend(channelId, message)` can change `message` or return `{ cancel: true }` to stop it. It can also be `async`, and Cinder will wait for up to 5 seconds.',
      code: (last) => last,
      isNew: (line) => /^(onBeforeMessageSend\(|if \(\/|message\.content =)/.test(line),
      lines: [
        [hook, 'Runs before a message is sent. Other plugins’ hooks see your changes.'],
        ['if (', 'Decides whether this message is sent.'],
        ['message.content =', 'Changes the text in place, so you don’t need to return anything.'],
      ],
      reference: ['The hook in the reference', 'definepluginfields'],
      task: ['Stop messages that contain the word `TODO`. `TODOS` is a different word and should be sent.', 'Remove spaces from the end of every message that is sent.'],
      hint: 'A regular expression with \\b on both sides finds whole words. trimEnd removes the spaces, but it returns a new string.',
      fuller: 'Two lines are enough. If `/\\bTODO\\b/.test(message.content)`, return `{ cancel: true }`. Otherwise, assign `message.content.trimEnd()` back to `message.content`, because Cinder reads the object it gave you.',
      show: {
        code: (code) => (code.includes(hook) ? code : addAtEnd(code, HOOK)),
        text: 'Cancel first, then clean up what is left.',
      },
      async check({ send, code }) {
        if (!code.includes('onBeforeMessageSend')) return { say: 'There’s no onBeforeMessageSend in the plugin yet.', line: 'export default' };
        const [open, word, spaces] = [await send('fix TODO here'), await send('my TODOS'), await send('done  ')];
        if (!open.stopped) return { say: `“fix TODO here” was sent as “${open.text}”. It should have been cancelled.`, line: hook };
        if (word.stopped) return { say: '“my TODOS” was cancelled. Only the whole word TODO counts.', line: 'if (' };
        if (spaces.text !== 'done') return { say: `I sent “done” with two spaces after it, and got ${JSON.stringify(spaces.text)}.`, line: hook };
        return { ok: true, say: 'Cancelled and trimmed. All three test messages gave the right result.' };
      },
      learned: 'There are no patches. A plugin lists the hooks it needs, then changes what it’s given or returns { cancel: true }.',
    },
  },
};
