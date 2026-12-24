import { addAtEnd } from '../edit.mjs';
import credit, { creditProblem } from './credit.mjs';
import { ends, opening } from './lines.mjs';

const WAVE = `    onBeforeMessageSend(channelId, message) {
        message.content = message.content.replaceAll("o/", "👋");
    },`;
const before = () => credit.levels.first.show.code(credit.levels.first.code());

const helper = (rest) => `import definePlugin from "@utils/types";

export default definePlugin({
    name: "MessageHelper",
    description: "Small helpers for writing messages",
    authors: [{ name: "Your name", id: 0n }],

    onBeforeMessageSend(channelId, message) {
${rest}
    },
});`;
const guard = (rest) => `import definePlugin from "@utils/types";

export default definePlugin({
    name: "DraftGuard",
    description: "Holds back messages that aren't finished",
    authors: [{ name: "Your name", id: 0n }],

    onBeforeMessageSend(channelId, message) {
${rest}
    },
});`;
const ada = (code) => code.replace('{ name: "Your name", id: 0n }', '{ name: "Ada", id: 100000000000000001n }');
const hook = 'onBeforeMessageSend(';

export default {
  id: 'send',
  levels: {
    first: {
      title: 'Change a message',
      what: 'Your plugin gets its first ability: it changes a message right before it is sent.',
      why: 'So far Cinder knows your plugin, but the plugin does nothing. It needs to say when it wants to be asked, and what to do then. If the message were already sent, it would be too late to change it. So the right moment is before.',
      about: 'The new lines are a [[function]]: a set of instructions with a name. The name is not free to choose here. Cinder looks for exactly `onBeforeMessageSend` and calls it for every message. Such a place is called a [[hook]].',
      code: (last) => (last?.includes(hook) ? last : (last?.includes('authors:') && addAtEnd(last, WAVE)) || addAtEnd(before(), WAVE)),
      isNew: (line) => line.startsWith(hook) || line.startsWith('message.content =') || line === '},',
      lines: [
        ...opening,
        ['name:', 'The name of your plugin.'],
        ['description:', 'Your sentence about it.'],
        ['authors:', 'You. The comma at the end is there because the plugin goes on.'],
        [hook, 'Cinder calls this before each message. It hands over two things: channelId says where the message goes, and message is the message itself. We only need the second one.'],
        ['message.content =', 'message.content is the text of the message. replaceAll looks for the first text in the brackets and puts the second one there instead, everywhere. The = puts the result back into the message.'],
        ...ends,
      ],
      task: 'Send `hi o/` in the chat first: it works already. Then teach your plugin one more thing: `:)` should become `🙂`. Add a second line like the one with replaceAll, right below it.',
      hint: 'Copy the whole line that starts with message.content and paste it below. Then change what is in the two pairs of quotation marks: first what to look for, then what to put there.',
      show: {
        code: (code) => code.replace(/^(\s*message\.content = .*"o\/".*)$/m, '$1\n        message.content = message.content.replaceAll(":)", "🙂");'),
        text: 'The second line does the same as the first with other texts. They run from top to bottom, so the second one gets what the first one left.',
      },
      async check({ send }) {
        const smile = await send('fine :)');
        const wave = await send('hi o/');
        const calm = await send('good morning');
        if (calm.text !== 'good morning') return { say: `I sent “good morning”, and “${calm.text}” arrived. A message without a sign should stay as it is.`, line: 'message.content =' };
        if (smile.text === 'fine :)')
          return { say: 'I sent “fine :)”, and it arrived unchanged. Your plugin needs a line that looks for :) and puts 🙂 there.', line: 'message.content =' };
        if (smile.text !== 'fine 🙂') return { say: `I sent “fine :)” and hoped for “fine 🙂”. What arrived was “${smile.text}”. Look at the second pair of quotation marks.`, line: 'message.content =' };
        if (wave.text === 'hi o/') return { say: 'The smile works! But now o/ stays as it is. Keep the first line and add the new one below it.', line: 'message.content =' };
        const twice = await send(':) :)');
        if (twice.text !== '🙂 🙂') return { say: 'One smile works, but I sent two and only the first one changed. replace stops after the first one, replaceAll doesn’t.', line: 'message.content =' };
        return { ok: true, say: 'I sent “fine :)” and “fine 🙂” arrived. Your plugin does two things now.' };
      },
      learned: 'A hook is a moment at which Cinder asks your plugin. What you change in message is what gets sent.',
    },
    some: {
      title: 'Your first hook',
      what: 'You read a complete small plugin, put your name on it and add a condition to it.',
      why: 'Every Cinder plugin has this shape: facts about itself, then functions that Cinder calls at certain moments. A function called at such a moment is a [[hook]]. Once you know one, the others work the same way.',
      about: '`onBeforeMessageSend` runs for each message that you send, before it leaves. It gets the [[ID]] of the channel and the message as an object. You change that object: there is no need to return it. This editor runs plain JavaScript.',
      code: () => helper('        message.content = message.content.replaceAll("->", "→");'),
      isNew: () => true,
      lines: [
        ['import definePlugin', 'definePlugin comes from Cinder. The @ marks modules that Cinder brings along, so there is nothing to install.'],
        ['export default definePlugin({', 'Registers the plugin. Cinder reads the object you pass and knows from its keys what the plugin wants.'],
        ['name:', 'The name in the list, and the key under which the settings are saved. Changing it later loses them.'],
        ['description:', 'Shown under the name.'],
        ['authors:', 'The credit. An ID is a BigInt (with n), because it is longer than a normal number can hold exactly.'],
        [hook, 'Cinder calls this before each message is sent.'],
        ['if (', 'Your condition. return ends the function early, so nothing below it happens.'],
        ['message.content =', 'content is the text. The new value is what everybody sees.'],
        ...ends,
      ],
      task: 'Two things. Put your own name into `authors`, and your ID or no `id` at all. Then leave messages with code alone: if the text has a backtick (`` ` ``) in it, `->` has to stay `->`.',
      hint: 'A string has the method includes. If it finds a backtick, return before the line that replaces.',
      fuller: 'Cinder calls your function with the message and carries on with whatever the message holds afterwards. So “leave it alone” means: end the function before anything was changed. Above the line with replaceAll, ask the question with `if ( ... )`. `message.content.includes("x")` is true if the text has an x in it. Put a backtick between the quotation marks instead of the x, and `return;` after the condition. In `authors`, write `{ name: "Ada" }` with your name if you don’t want to look up your ID.',
      show: {
        code: (code) => ada(code).replace(/^(\s*message\.content = )/m, '        if (message.content.includes("`")) return;\n$1'),
        text: 'The condition comes first and ends the function for messages with a backtick. The name is made up: use yours.',
      },
      async check({ plugin, send }) {
        const arrow = await send('a -> b');
        const code = await send('see `a -> b`');
        if (arrow.text !== 'a → b') return { say: `I sent “a -> b” and expected “a → b”. What arrived was “${arrow.text}”.`, line: 'message.content =' };
        if (code.text !== 'see `a -> b`') return { say: 'I sent “see `a -> b`”, and the arrow in the code was changed. Look for the backtick before you replace.', line: hook };
        return creditProblem(plugin.authors, 'Your name') ?? { ok: true, say: 'Arrows change, code stays as it is, and your name is on it.' };
      },
      learned: 'A hook gets an object and changes it. Return early for everything your plugin shouldn’t touch.',
    },
    often: {
      title: 'Where a plugin meets Discord',
      what: 'You write a send hook that can also stop a message, and see what replaces the patches you may know from Vencord.',
      why: 'Discord Phoenix is a native app. There is no web page inside, so there is no DOM, no CSS selector and no webpack module to patch. Cinder hooks the app itself and gives plugins the moments as functions. Many names are the same as in Vencord, which is why a lot of plugins can be ported.',
      about: 'Hooks are keys of the object. This one can change `message`, return `{ cancel: true }` to keep the message from being sent, or be `async`: Cinder then waits for up to 5 seconds. Imports that start with @ are Cinder’s [[API]]. Plugins can be TypeScript, but this editor runs plain JavaScript, so leave out types here.',
      code: () => guard('        if (message.content.startsWith("wip")) return { cancel: true };'),
      isNew: () => true,
      lines: [
        ['import definePlugin', 'The same import as in Vencord. Cinder resolves it at run time, so it isn’t bundled into your plugin.'],
        ['export default definePlugin({', 'Registers the plugin. Hooks that are listed as keys are added on start and removed on stop.'],
        ['name:', 'Also the key of its settings.'],
        ['description:', 'Shown in the plugin list.'],
        ['authors:', 'The credit. IDs are BigInt. In our repository, people with several plugins have an entry in Devs.'],
        [hook, 'Runs before a message goes out. The other plugins’ hooks see your changes.'],
        ['if (', 'Decides if this message goes out.'],
        ['message.content =', 'Changes the text in place. No return value needed.'],
        ...ends,
      ],
      task: 'Make it stop messages with the word `TODO` anywhere in them instead of those that start with wip. `TODOS` is another word and may pass. Everything that goes out loses the spaces at its end. And put your own name into `authors`.',
      hint: 'A regular expression with \\b on both sides finds whole words. trimEnd removes the spaces, but it returns a new string.',
      fuller: 'There are two lines to write. The first decides: `/\\bTODO\\b/.test(message.content)` is true if TODO stands there as a word of its own, and `return { cancel: true }` stops the message. The second runs only if the first one didn’t return: assign `message.content.trimEnd()` back to `message.content`. Changing a copy has no effect, because Cinder reads the object that it gave you.',
      show: {
        code: (code) =>
          ada(code).replace(
            /^\s*if \(.*$/m,
            '        if (/\\bTODO\\b/.test(message.content)) return { cancel: true };\n        message.content = message.content.trimEnd();',
          ),
        text: 'Cancel first, then clean up what is left. The name is made up: use yours.',
      },
      async check({ plugin, send }) {
        const [open, word, spaces, wip] = [await send('fix TODO here'), await send('my TODOS'), await send('done  '), await send('wip but fine')];
        if (!open.stopped) return { say: `“fix TODO here” went out as “${open.text}”. It should be cancelled.`, line: hook };
        if (word.stopped) return { say: '“my TODOS” was cancelled. Only the whole word TODO counts.', line: 'if (' };
        if (wip.stopped) return { say: '“wip but fine” was cancelled. That rule was only the example, so it can go.', line: 'if (' };
        if (spaces.text !== 'done') return { say: `I sent “done” with two spaces after it, and got ${JSON.stringify(spaces.text)}.`, line: hook };
        return creditProblem(plugin.authors, 'Your name') ?? { ok: true, say: 'Cancelled, trimmed and credited. All four test messages did what they should.' };
      },
      learned: 'No patches: a plugin lists the moments it wants, changes what it is given, or returns { cancel: true }.',
    },
  },
};
