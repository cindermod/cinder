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
      what: 'Here is another plugin, and it is broken. You find out why and repair it. Your own one is safe: it comes back in the next step.',
      why: 'Things break every day, for everybody who writes code. An error isn’t a sign that you did badly. It is the computer telling you where it got stuck.',
      about: 'An error says two things: where to look, and what the computer didn’t understand. The mistake can also be in the line above. Repair one thing, look again, then repair the next.',
      code: () => LOUD,
      isNew: () => true,
      lines: [
        ['name:', 'The name of this plugin. Compare the end of the line with the one below.'],
        ['if (', 'Asks if the message starts with !loud. Read each word slowly.'],
        ['message.content =', 'slice(6) leaves out the first six letters, which are !loud and the space. toUpperCase makes the rest capital letters.'],
      ],
      task: ['Read the error below the code, and repair the first mistake.', 'Send `!loud hello`: now the second mistake shows up.', 'Repair that one too.'],
      hint: 'First: every fact in the list ends with a comma. Second: look at how message is spelled, and compare it with the line above it.',
      show: {
        code: (code) => code.replace('name: "LoudVoice"\n', 'name: "LoudVoice",\n').replace('mesage.', 'message.'),
        text: 'A comma was missing after the name, and message had only one s. Both are among the most common mistakes there are.',
      },
      more: [
        ['When something breaks in the real Discord', 'Cinder writes errors into a file, its log. The reference says [where it is](/docs-files#the-log). The error names your plugin and the line.'],
        ['When you can’t find the mistake', 'Take away what you added last and see if it works again. Then you know where to look. And you can always ask on our Discord server.'],
      ],
      async check({ send }) {
        const line = 'if (';
        const loud = await send('!loud hello');
        const calm = await send('hello');
        if (loud.text !== 'HELLO') return { say: `I sent “!loud hello” and hoped for “HELLO”. What arrived was “${loud.text}”.`, line };
        if (calm.text !== 'hello') return { say: `I sent “hello”, and “${calm.text}” arrived. Only messages that start with !loud should change.`, line };
        return { ok: true, say: '“!loud hello” arrived as “HELLO”. You repaired somebody else’s code.' };
      },
      learned: 'An error tells you where to look. One at a time, from top to bottom.',
    },
    some: {
      aside: true,
      title: 'When something breaks',
      what: 'This plugin works in its author’s test and fails for everybody else. You find out why. Your own code comes back in the next step.',
      why: 'Your plugin sees every message that somebody sends, also those that you never thought of. If a hook throws, Cinder catches it and the message goes out unchanged, so nobody sees what happened. You find it in the log.',
      about: 'It adds a link to every ticket, such as `#42`. The error names a line and says what the code tried to do with something that isn’t there.',
      code: () => TICKET,
      isNew: () => true,
      lines: [
        ['const found =', 'The list that match gives, or null if there is no ticket in the message.'],
        ['if (!found)', 'No ticket: stop here.'],
        ['const number =', 'match gives a list: the whole hit, then what is in the round brackets. [1] takes the second one.'],
        ['message.content =', 'Adds the link at the end.'],
      ],
      task: ['Send `see #42`, then `hello`, and read the error.', 'Repair it: messages without a ticket go out unchanged, and those with one still get their link.'],
      hint: 'match returns null if it finds nothing, and null has no [1].',
      fuller: 'Keep the result of `match` first: `const found = message.content.match(/#(\\d+)/);`. Without a hit it is `null`, so `if (!found) return;` ends the function. After that, `found[1]` is there.',
      show: {
        code: (code) => code.replace(/^(\s*)const number = (.*)\[1\];$/m, '$1const found = $2;\n$1if (!found) return;\n$1const number = found[1];'),
        text: 'The result is looked at before it is used. That one line is missing in a great many plugins.',
      },
      more: [
        ['When you look into Cinder’s log', 'You find the kind of error, the line and the name of your plugin. What somebody wrote is never in it, because people share that file. So don’t log messages or names yourself.'],
      ],
      async check({ send }) {
        const line = 'const number =';
        const ticket = await send('see #42');
        const plain = await send('hello');
        if (ticket.text !== 'see #42 https://example.com/tickets/42') return { say: `I sent “see #42”, and “${ticket.text}” arrived. The link should be at the end.`, line };
        if (plain.text !== 'hello') return { say: `I sent “hello”, and “${plain.text}” arrived.`, line };
        return { ok: true, say: 'Tickets get their link, and everything else goes out in peace.' };
      },
      learned: 'Ask what happens with the message you didn’t expect. Check a result before you use it.',
    },
  },
};
