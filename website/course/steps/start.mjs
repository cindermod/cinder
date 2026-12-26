import { ends, opening } from './lines.mjs';

export default {
  id: 'start',
  levels: {
    first: {
      aside: true,
      title: 'What a plugin is',
      what: 'You’ll look at a small finished plugin and watch it work. You don’t have to write any code yet.',
      why: 'It helps to see where we’re going. This one turns `o/` into a waving hand, and in the next steps you’ll build your own, line by line.',
      about: 'This is [[code]]: instructions for a computer, written as text. Select a line to read what it does. You don’t need to remember any of it yet.',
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
        ['description:', 'One sentence that tells people what the plugin does.'],
        ['authors:', 'Who made it. In your own plugin, your name will be here.'],
        ['onBeforeMessageSend(', 'This is where it gets interesting. It means “before a message is sent, do this”, and Cinder looks for this name each time you send something.'],
        ['message.content =', 'Takes the message text and replaces every o/ with 👋. The result is what gets sent.'],
        ...ends,
      ],
      task: ['Type `hi o/` in the chat below.', 'Press Enter.', 'Look at what was sent, then press Check.'],
      hint: 'The chat is the box that says “Message”. Type the letter o, then a slash. Together, they look like someone waving.',
      show: { sends: 'hi o/', text: 'We sent it for you. The plugin saw o/ on its way out and turned it into a waving hand.' },
      async check({ chat }) {
        const sent = chat.filter(({ from }) => !from); // Robin writes there too
        if (sent.some(({ typed, text }) => typed !== text)) return { ok: true, say: 'You typed one thing, and something else was sent. That was the plugin at work.' };
        if (!sent.length) return { say: 'Nothing was sent yet. Type hi o/ in the chat, then press Enter.' };
        return { say: `You sent “${sent.at(-1).typed}”. There’s no o/ in it, so the plugin left it alone. Try hi o/.` };
      },
      learned: 'A plugin is a text file. Cinder reads it and does what it says at the right time.',
    },
  },
};
