import { addAfter } from '../edit.mjs';
import { inCode } from '../hidden.mjs';

const SLOT = /^(\s*if \(message\.content\.includes\()([^\n]*?)(\)\) return;.*)$/m;

export default {
  id: 'if',
  levels: {
    first: {
      title: 'Only when it should',
      what: 'Your plugin learns to decide: some messages stay as they are.',
      why: ({ from }) => `Try it: send \`https://example.com/${inCode(from)}/1\`. Your plugin changes the address too, and then the link is broken. A plugin has to know when to do nothing.`,
      about: '`if` means the same as in English. The question stands between the round brackets: is this text in the message? If the answer is yes, `return` ends the [[function]] right there, and the lines below it are skipped.',
      code: (last) => (SLOT.test(last) ? last : addAfter(last, 'onBeforeMessageSend(', '        if (message.content.includes("???")) return;')),
      isNew: (line) => line.startsWith('if (message'),
      lines: [['if (message', 'If this text is in the message, stop here. includes looks for it, and return ends the instructions early.']],
      slot: SLOT,
      single: true,
      gap: '"???"',
      task: ['Think: which piece of text is in every web address, but not in a normal message?', 'Write it where the `???` stands, between the quotation marks.', 'Send the address again.'],
      hint: 'Look at two addresses, such as https://example.com and http://example.org. What do both of them have?',
      blocks: () => [
        ['"://"', 'The three signs between the kind of address and its name. Hardly anything else has them.'],
        ['"http"', 'The beginning of a web address. It works, but messages about http itself stay unchanged too.'],
      ],
      show: {
        code: (code) => code.replace('includes("???")', 'includes("://")'),
        text: 'Every web address has :// in it, and hardly anything else does. Those messages now go out as you typed them.',
      },
      async check({ send, code, words: { from } }) {
        const line = 'if (';
        if (code.includes('"???"')) return { say: 'The question still looks for ???. What do all web addresses have?', line };
        const address = `look: https://example.com/${from}/1`;
        const link = await send(address);
        if (link.text !== address) return { say: `I sent “${address}”, and “${link.text}” arrived. The question didn’t notice the address.`, line };
        if (/:\/\/|http/.test(from)) return { ok: true, say: 'The address arrived in one piece. Your plugin decides for itself.' };
        for (const typed of [`hi ${from}`, `a photo/drawing ${from}`])
          if ((await send(typed)).text === typed) return { say: `The address is safe. But “${typed}” stays as it is now, too. Look for something that only addresses have.`, line };
        return { ok: true, say: `The address arrived in one piece, and “hi ${from}” is still changed. Your plugin decides for itself.` };
      },
      learned: 'if asks a question, and return stops early. Most plugins begin by deciding what they leave alone.',
    },
  },
};
