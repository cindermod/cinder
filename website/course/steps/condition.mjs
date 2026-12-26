import { addAfter } from '../edit.mjs';
import { inCode } from '../hidden.mjs';

const SLOT = /^(\s*if \(message\.content\.includes\()([^\n]*?)(\)\) return;.*)$/m;

export default {
  id: 'if',
  levels: {
    first: {
      title: 'Only when it should',
      what: 'You’ll teach your plugin to leave some messages alone.',
      why: ({ from }) => `Try it: send \`https://example.com/${inCode(from)}/1\`. Your plugin changes the address too, which breaks the link. A plugin has to know when to do nothing.`,
      about: '`if` means the same as in English. The question goes in the round brackets: is this text in the message? If the answer is yes, `return` ends the [[function]] right there and skips the lines below it.',
      code: (last) => (SLOT.test(last) ? last : addAfter(last, 'onBeforeMessageSend(', '        if (message.content.includes("???")) return;')),
      isNew: (line) => line.startsWith('if (message'),
      lines: [['if (message', 'If this text is in the message, stop here. includes looks for the text, and return ends the function early.']],
      slot: SLOT,
      single: true,
      gap: '"???"',
      task: ['Think about which piece of text is in every web address, but not in a normal message.', 'Replace `???` with it, between the quotation marks.', 'Send the address again.'],
      hint: 'Look at two addresses, such as https://example.com and http://example.org. What do they have in common?',
      blocks: () => [
        ['"://"', 'The three characters near the start of every web address. You’ll hardly ever see them anywhere else.'],
        ['"http"', 'The start of a web address. It works, but messages that mention http will stay unchanged too.'],
      ],
      show: {
        code: (code) => code.replace('includes("???")', 'includes("://")'),
        text: 'Every web address has :// in it, and hardly anything else does. Those messages are now sent as you typed them.',
      },
      async check({ send, code, words: { from } }) {
        const line = 'if (';
        if (code.includes('"???"')) return { say: 'Your plugin is still looking for ???. What do all web addresses have in common?', line };
        const address = `look: https://example.com/${from}/1`;
        const link = await send(address);
        if (link.text !== address) return { say: `I sent “${address}”, and “${link.text}” arrived. Your condition didn’t recognise the address.`, line };
        if (/:\/\/|http/.test(from)) return { ok: true, say: 'The address arrived in one piece. Your plugin now knows when to do nothing.' };
        for (const typed of [`hi ${from}`, `a photo/drawing ${from}`])
          if ((await send(typed)).text === typed) return { say: `The address is safe, but now “${typed}” isn’t changed either. Look for something that only addresses have.`, line };
        return { ok: true, say: `The address arrived in one piece, and “hi ${from}” is still changed. Your plugin now knows when to do nothing.` };
      },
      learned: 'if asks a question, and return stops early. Most plugins start by deciding what to leave alone.',
    },
  },
};
