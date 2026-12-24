import { addAfter } from '../edit.mjs';

export default {
  id: 'if',
  levels: {
    first: {
      title: 'Only when it should',
      what: 'Your plugin learns to decide: some messages stay as they are.',
      why: 'Try it: send `https://example.com/photo/1`. There is an o/ in the word photo, so your plugin puts a greeting into the address, and the link is broken. A plugin has to know when to do nothing.',
      about: 'The new line is a question. `if` means the same as in English. The question stands between the round brackets: is this text in the message? If the answer is yes, `return` ends the [[function]] right there, and the lines below it are skipped.',
      code: (last) =>
        /^\s*if \(/m.test(last) ? last : addAfter(last, 'onBeforeMessageSend(', '        if (message.content.includes("???")) return;'),
      isNew: (line) => line.startsWith('if ('),
      lines: [
        ['if (', 'If this text is in the message, stop here. includes looks for it, and return ends the instructions early.'],
      ],
      task: 'The question looks for `???`, and that isn’t what we want. Which piece of text is in every web address, but not in a normal message? Put it between the quotation marks. Then send the address again.',
      hint: 'Web addresses start with http, and after that comes ://. Either of the two works.',
      show: {
        code: (code) => code.replace('includes("???")', 'includes("://")'),
        text: 'Every web address has :// in it, and hardly anything else does. Those messages now go out as you typed them.',
      },
      async check({ send }) {
        const line = 'if (';
        const link = await send('look: https://example.com/photo/1');
        const wave = await send('hi o/');
        if (link.text !== 'look: https://example.com/photo/1') return { say: `I sent “look: https://example.com/photo/1”, and “${link.text}” arrived. The question didn’t notice the address.`, line };
        if (wave.text === 'hi o/') return { say: 'The address is safe. But “hi o/” stays as it is now, too. The question says yes too often.', line };
        const plain = await send('a photo/drawing');
        if (plain.text === 'a photo/drawing') return { say: 'The address is safe, but the question also says yes to messages without one. Look for something that only addresses have.', line };
        return { ok: true, say: 'The address arrived in one piece, and “hi o/” still gets its greeting. Your plugin decides for itself.' };
      },
      learned: 'if asks a question, and return stops early. Most plugins begin by deciding what they leave alone.',
    },
  },
};
