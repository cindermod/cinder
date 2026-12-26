const LOUD = `import definePlugin from "@utils/types";

export default definePlugin({
    name: "LoudVoice"
    description: "Makes messages that start with !loud louder",
    authors: [{ name: "Cinder" }],

    onBeforeMessageSend(channelId, message) {
        if (mesage.content.startsWith("!loud ")) {
            message.content = message.content.slice(6).toUpperCase();
        }
    },
});`;
const TICKET = `import definePlugin from "@utils/types";

export default definePlugin({
    name: "TicketLinks",
    description: "Adds the link when you mention a ticket, such as #42",
    authors: [{ name: "Cinder" }],

    onBeforeMessageSend(channelId, message) {
        const number = message.content.match(/#(\\d+)/)[1];
        message.content = message.content + " https://example.com/tickets/" + number;
    },
});`;

export default {
  id: 'break',
  levels: {
    first: {
      aside: true,
      broken: true,
      title: 'When something breaks',
      what: 'Here’s a different plugin, and it’s broken. You’ll find out why and fix it. Your own plugin is safe and comes back in the next step.',
      why: 'Things break every day for everyone who writes code. An error doesn’t mean you did badly. It’s the computer telling you where it got stuck.',
      about: 'An error tells you two things: where to look, and what the computer didn’t understand. The mistake can also be in the line above. Fix one thing, look again, then fix the next.',
      code: () => LOUD,
      isNew: () => true,
      lines: [
        ['name:', 'The name of this plugin. Compare the end of the line with the one below.'],
        ['if (', 'Checks if the message starts with !loud. Read each word slowly.'],
        ['message.content =', 'slice(6) leaves out the first six characters, which are !loud and the space. toUpperCase makes the rest uppercase.'],
      ],
      task: ['Read the error below the code, and fix the first mistake.', 'Send `!loud hello`, and the second mistake will show up.', 'Fix that one too.'],
      hint: 'For the first one, remember that every fact in the list ends with a comma. For the second, look at how message is spelled, and compare it with the line above.',
      show: {
        code: (code) => code.replace('name: "LoudVoice"\n', 'name: "LoudVoice",\n').replace('mesage.', 'message.'),
        text: 'There was no comma after the name, and message was missing an s. Both are very common mistakes.',
      },
      more: [
        ['If something breaks in the real Discord', 'Cinder writes errors to a file called the log. The reference tells you [where it is](/docs-files#the-log). The error names your plugin and the line.'],
        ['If you can’t find the mistake', 'Remove what you added last and see if it works again. Then you’ll know where to look. You can always ask on our Discord server, too.'],
      ],
      async check({ send }) {
        const line = 'if (';
        const loud = await send('!loud hello');
        const calm = await send('hello');
        if (loud.text !== 'HELLO') return { say: `I sent “!loud hello” and expected “HELLO”, but “${loud.text}” arrived.`, line };
        if (calm.text !== 'hello') return { say: `I sent “hello”, but “${calm.text}” arrived. Only messages that start with !loud should change.`, line };
        return { ok: true, say: '“!loud hello” arrived as “HELLO”. You fixed someone else’s code.' };
      },
      learned: 'An error tells you where to look. Fix them one at a time, from top to bottom.',
    },
    some: {
      aside: true,
      title: 'When something breaks',
      what: 'This plugin works in its author’s test but fails for everyone else. You’ll find out why. Your own code comes back in the next step.',
      why: 'Your plugin sees every message its user sends, including ones you never thought of. If a hook throws an error, Cinder catches it and the message is sent unchanged. Nobody sees what happened, but you’ll find it in the log.',
      about: 'It adds a link to every ticket, such as `#42`. The error names a line and says what the code tried to do with something that isn’t there.',
      code: () => TICKET,
      isNew: () => true,
      lines: [
        ['const found =', 'The list that match returns, or null if there’s no ticket in the message.'],
        ['if (!found)', 'If there’s no ticket, stop here.'],
        ['const number =', 'match returns a list: the whole match, then the part in the round brackets. [1] takes the second one.'],
        ['message.content =', 'Adds the link at the end.'],
      ],
      task: ['Send `see #42`, then `hello`, and read the error.', 'Fix it, so messages without a ticket are sent unchanged and those with one still get their link.'],
      hint: 'match returns null if it finds nothing, and null has no [1].',
      fuller: 'Keep the result of `match` first: `const found = message.content.match(/#(\\d+)/);`. If there’s no match, it’s `null`, so `if (!found) return;` ends the function. After that, `found[1]` is there.',
      show: {
        code: (code) => code.replace(/^(\s*)const number = (.*)\[1\];$/m, '$1const found = $2;\n$1if (!found) return;\n$1const number = found[1];'),
        text: 'The result is checked before it’s used. That one line is missing from a lot of plugins.',
      },
      more: [
        ['If you look in Cinder’s log', 'You’ll find the kind of error, the line and the name of your plugin. It never includes what someone wrote, because people share that file. So don’t log messages or names yourself.'],
      ],
      async check({ send }) {
        const line = 'const number =';
        const ticket = await send('see #42');
        const plain = await send('hello');
        if (ticket.text !== 'see #42 https://example.com/tickets/42') return { say: `I sent “see #42”, but “${ticket.text}” arrived. The link should be at the end.`, line };
        if (plain.text !== 'hello') return { say: `I sent “hello”, but “${plain.text}” arrived.`, line };
        return { ok: true, say: 'Tickets get their link, and everything else is sent unchanged.' };
      },
      learned: 'Think about the messages you didn’t expect, and check a result before you use it.',
    },
  },
};
