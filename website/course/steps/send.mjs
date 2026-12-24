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
  if (!from.trim() || !to.trim()) return { say: 'First say above what should turn into what. One of the two fields is still empty.' };
  if (from === to) return { say: `You want “${from}” to become “${to}”. That is the same, so nobody could see a difference.` };
  return null;
};
// Tries the change that the reader wants. Returns what is wrong, or null.
async function swaps({ send, words: { from, to }, code }) {
  const number = code.split('\n').findIndex((line) => line.trim().startsWith(hook)) + 2;
  if (number < 2) return { say: 'I can’t find onBeforeMessageSend any more. Without it Cinder doesn’t know when to ask your plugin.' };
  for (const typed of [`hi ${from}`, `${from} and ${from}`]) {
    const { text, stopped } = await send(typed);
    const wanted = typed.replaceAll(from, () => to);
    if (stopped) return { say: `I sent “${typed}”, and your plugin stopped the message. “${wanted}” should arrive.`, number };
    if (text === typed) return { say: `I sent “${typed}”. It arrived unchanged, but “${wanted}” should arrive. Does your line put the new text back into message.content?`, number };
    if (text !== wanted) return { say: `I sent “${typed}”. “${text}” arrived, but it should be “${wanted}”.${typed.startsWith('hi') ? '' : ' replace stops after the first one, replaceAll doesn’t.'}`, number };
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
      what: 'Your plugin gets its first ability: it changes a message right before it is sent.',
      why: 'Once a message is out, it is too late to change it. So your plugin has to be asked before.',
      about: 'Cinder looks for a [[function]] called exactly `onBeforeMessageSend`, and calls it for every message you send. Such a place is called a [[hook]]. It is there already, and what it does is up to you.',
      code: (last) => (last.includes(hook) ? last : addAtEnd(last, empty(GAP))),
      isNew: (line) => line === GAP || line.startsWith(hook) || line.startsWith('message.content ='),
      lines: [
        ...opening,
        ['name:', 'The name of your plugin.'],
        ['description:', 'Your sentence about it.'],
        ['authors:', 'You. The comma at the end is there because the plugin goes on.'],
        [hook, 'Cinder calls this before each message. It hands over two things: channelId says where the message goes, and message is the message itself. You only need the second one.'],
        [GAP, 'The empty place. Your line replaces this one. The two slashes say that it is a note for people: the computer skips it.'],
        ['message.content =', 'message.content is the text of the message. replaceAll looks for the first text in the brackets and puts the second one there instead, everywhere. The = puts the result back into the message.'],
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
      task: 'Write the one line that is missing, so that the change above happens. It goes where “your line goes here” stands. There is more than one right way: we try your plugin out and look at what arrives.',
      hint: 'Say it in words first: the text of the message should be the text of the message, with one thing replaced by another. In code, the place where it ends up comes first, then a =, then what goes in there.',
      blocks: (words) => [
        ['message.content', 'The text of the message, as you typed it. You need it twice: once to read it, once to change it.'],
        [' = ', 'Puts what is on the right into what is on the left.'],
        [swap(words), 'Belongs right behind a text. It looks for the first thing in the brackets and puts the second one there, everywhere.'],
      ],
      recipe: [0, 1, 0, 2],
      begin: ['message.content = ', 'This says: the new text of the message is … What is missing is the old text, with your change in it.'],
      show: {
        code: (code, words) => fill(code, GAP, `message.content = message.content${swap(words)}`),
        text: 'This is one way to do it. Press the new line to read what each part is for, or “Bring my code back” to go on with yours.',
      },
      async check({ send, words, code }) {
        const problem = wordless(words);
        if (problem) return problem;
        if (code.includes(GAP)) return { say: 'The empty place is still empty. If you don’t know how to begin, press “Help me”.', line: GAP };
        return (await swaps({ send, words, code })) ?? { ok: true, say: `I sent “hi ${words.from}”, and “hi ${words.to}” arrived. Other messages stay as they are. That line is yours.` };
      },
      learned: 'A hook is a moment at which Cinder asks your plugin. What you change in message is what gets sent.',
    },
    some: {
      title: 'Your first hook',
      what: 'Your plugin changes messages before they are sent, but leaves code alone.',
      why: 'Every Cinder plugin has this shape: facts about itself, then functions that Cinder calls at certain moments. Such a moment is a [[hook]]. Once you know one, the others work the same way.',
      about: '`onBeforeMessageSend` runs for each message that you send. It gets the [[ID]] of the channel, and the message as an object. You change that object: there is no need to return it.',
      code: (last) => (last.includes(hook) ? last : addAtEnd(last, empty(PLACE))),
      isNew: (line) => line === PLACE || line.startsWith(hook) || line.startsWith('message.content =') || line.startsWith('if (message.content.includes('),
      lines: [
        [hook, 'Cinder calls this before each message is sent.'],
        [PLACE, 'Your code goes here, in as many lines as you need.'],
        ['if (', 'Your condition. return ends the function early, so nothing below it happens.'],
        ['message.content =', 'content is the text. The new value is what everybody sees.'],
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
      task: ['Make the change above happen, everywhere in the message.', 'Leave messages with code alone: if the text has a backtick (`` ` ``) in it, nothing changes.'],
      hint: 'Strings have the methods includes and replaceAll. If there is a backtick, return before the line that replaces.',
      blocks: (words) => [
        [GUARD, 'If there is a backtick in the text, the function ends here and the message goes out as it is.'],
        [`message.content = message.content${swap(words)}`, 'Makes the change everywhere, and puts the new text back into the message.'],
      ],
      begin: [GUARD, 'Messages with code are out of the way now. What is missing is the change itself.'],
      show: {
        code: (code, words) => fill(code, PLACE, `${GUARD}\nmessage.content = message.content${swap(words)}`),
        text: 'The condition comes first and ends the function for messages with a backtick.',
      },
      async check({ send, words, code }) {
        const problem = wordless(words);
        if (problem) return problem;
        if (`${words.from}${words.to}`.includes('`')) return { say: 'Take two texts without a backtick, because messages with one are left alone here.' };
        if (code.includes(PLACE)) return { say: 'The place for your code is still empty. If you don’t know how to begin, press “Help me”.', line: PLACE };
        const wrong = await swaps({ send, words, code });
        if (wrong) return wrong;
        const typed = `see \`${words.from}\``;
        const { text } = await send(typed);
        if (text !== typed) return { say: `I sent “${typed}”, and “${text}” arrived. Look for the backtick before you replace.`, line: hook };
        return { ok: true, say: `“${words.from}” becomes “${words.to}”, and messages with code stay as they are.` };
      },
      learned: 'A hook gets an object and changes it. Return early for everything your plugin shouldn’t touch.',
    },
    often: {
      title: 'Where a plugin meets Discord',
      what: 'You write a send hook that can also stop a message.',
      why: 'Discord Phoenix is a native app: there is no page inside, so no DOM, no CSS selector and no webpack module to patch. Cinder hooks the app itself and hands plugins the moments as functions. Many names are the same as in Vencord.',
      about: 'Hooks are keys of the object. `onBeforeMessageSend(channelId, message)` can change `message`, return `{ cancel: true }` to stop it, or be `async`: Cinder waits for up to 5 seconds.',
      code: (last) => last,
      isNew: (line) => /^(onBeforeMessageSend\(|if \(\/|message\.content =)/.test(line),
      lines: [
        [hook, 'Runs before a message goes out. The other plugins’ hooks see your changes.'],
        ['if (', 'Decides if this message goes out.'],
        ['message.content =', 'Changes the text in place. No return value needed.'],
      ],
      reference: ['The hook in the reference', 'definepluginfields'],
      task: ['Stop messages with the word `TODO` in them. `TODOS` is another word and may pass.', 'Everything that goes out loses the spaces at its end.'],
      hint: 'A regular expression with \\b on both sides finds whole words. trimEnd removes the spaces, but it returns a new string.',
      fuller: 'Two lines are enough. If `/\\bTODO\\b/.test(message.content)`, return `{ cancel: true }`. Otherwise assign `message.content.trimEnd()` back to `message.content`, because Cinder reads the object that it gave you.',
      show: {
        code: (code) => (code.includes(hook) ? code : addAtEnd(code, HOOK)),
        text: 'Cancel first, then clean up what is left.',
      },
      async check({ send, code }) {
        if (!code.includes('onBeforeMessageSend')) return { say: 'There is no onBeforeMessageSend in the plugin yet.', line: 'export default' };
        const [open, word, spaces] = [await send('fix TODO here'), await send('my TODOS'), await send('done  ')];
        if (!open.stopped) return { say: `“fix TODO here” went out as “${open.text}”. It should be cancelled.`, line: hook };
        if (word.stopped) return { say: '“my TODOS” was cancelled. Only the whole word TODO counts.', line: 'if (' };
        if (spaces.text !== 'done') return { say: `I sent “done” with two spaces after it, and got ${JSON.stringify(spaces.text)}.`, line: hook };
        return { ok: true, say: 'Cancelled and trimmed. All three test messages did what they should.' };
      },
      learned: 'No patches: a plugin lists the moments it wants, changes what it is given, or returns { cancel: true }.',
    },
  },
};
