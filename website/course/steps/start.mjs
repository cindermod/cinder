import { ends, opening } from './lines.mjs';

export default {
  id: 'start',
  levels: {
    first: {
      aside: true,
      title: 'What a plugin is',
      what: 'We look at a small finished plugin and watch it work. You don’t have to write anything yet.',
      why: 'A [[plugin]] is a small file that teaches Discord something new. This one turns `o/` into a waving hand. It helps to see where we are going first: in the next steps you build a plugin like this yourself, line by line.',
      about: 'This is [[code]]: instructions for a computer, written as text. Click a line to read what it does. You don’t need to remember any of it now.',
      code: () => `import definePlugin from "@utils/types";

export default definePlugin({
    name: "HelloWave",
    description: "Turns o/ into a waving hand",
    authors: [{ name: "Cinder" }],

    onBeforeMessageSend(channelId, message) {
        message.content = message.content.replaceAll("o/", "👋");
    },
});`,
      isNew: () => true,
      lines: [
        ...opening,
        ['name:', 'What the plugin is called. You see this name in Cinder’s list of plugins.'],
        ['description:', 'One sentence for people who wonder what the plugin does.'],
        ['authors:', 'Who made it. Your own name will be here soon.'],
        ['onBeforeMessageSend(', 'Now it gets interesting: “before a message is sent, do this”. Cinder looks for this name each time you send something.'],
        ['message.content =', 'Takes the text of the message and puts 👋 wherever it finds o/. The result is what gets sent.'],
        ...ends,
      ],
      task: 'Write `hi o/` in the chat and press Send. Look at what arrives.',
      hint: 'The chat is the box with “Message” in it. The o is the letter o, and the / is a slash. Together they look like somebody who waves.',
      show: { sends: 'hi o/', text: 'We sent it for you. You typed o/, the plugin saw it on its way out, and a hand arrived.' },
      async check({ chat }) {
        const sent = chat.filter(({ from }) => !from); // Robin writes there too
        if (sent.some(({ typed, text }) => typed !== text)) return { ok: true, say: 'You sent one thing and another one arrived. That was the plugin.' };
        if (!sent.length) return { say: 'Nothing was sent yet. Write hi o/ in the chat, then press Send.' };
        return { say: `You sent “${sent.at(-1).typed}”. There is no o/ in it, so the plugin left it alone. Try hi o/.` };
      },
      learned: 'A plugin is a text file. Cinder reads it and does what it says at the right moment.',
    },
  },
};
