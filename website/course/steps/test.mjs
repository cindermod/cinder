const SHORT = `import definePlugin from "@utils/types";

const letters = new Intl.Segmenter("en");

export default definePlugin({
    name: "ShortNote",
    description: "!short cuts a message to 20 characters",
    authors: [{ name: "Cinder" }],

    onBeforeMessageSend(channelId, message) {
        const text = message.content.replace("!short ", "");
        message.content = text.slice(0, 20);
    },
});`;

export default {
  id: 'test',
  levels: {
    often: {
      aside: true,
      broken: true,
      title: 'Test it without Discord',
      what: 'You’ll fix a plugin until it passes a list of test cases, and see how to do the same on your own computer.',
      why: 'Starting Discord for every change is slow, and you only see the case you thought of. Cinder’s tests run a plugin against a practice Discord in a second, as this page does.',
      about: 'Two things surprise people. Cinder runs plugins in QuickJS instead of a browser, so parts of `Intl` are missing. JavaScript also counts an emoji as two characters, so `slice` can cut one in half.',
      code: () => SHORT,
      isNew: () => true,
      lines: [
        ['const letters', 'Runs when the file is loaded. Intl.Segmenter doesn’t exist in Cinder, so nothing after this line runs.'],
        ['const text', 'Removes the command, wherever it is.'],
        ['const all', 'Array.from uses whole characters, so an emoji counts as one.'],
        ['message.content =', 'Cuts every message, not only the ones with !short.'],
      ],
      reference: ['Testing in the reference', 'testing'],
      task: ['`!short` followed by long text gives the first 20 characters of that text.', 'A message without `!short` stays as it is.', 'So does a message with `!short` somewhere in the middle.', '25 emoji after `!short` become 20 whole ones.'],
      hint: 'Array.from(text) splits text into whole characters without Intl. startsWith decides which messages are yours.',
      fuller: 'Delete the line with Intl.Segmenter. Return early if the message doesn’t start with `"!short "`. Then make a list with `Array.from(message.content.slice(7))`, and assign `list.slice(0, 20).join("")` to `message.content`.',
      show: {
        code: () =>
          SHORT.replace('const letters = new Intl.Segmenter("en");\n\n', '').replace(
            /^ {8}const text[\s\S]*?slice\(0, 20\);$/m,
            '        if (!message.content.startsWith("!short ")) return;\n        const all = Array.from(message.content.slice(7));\n        message.content = all.slice(0, 20).join("");',
          ),
        text: 'Return early, cut off the command by its length and count whole characters.',
      },
      more: [
        [
          'If you want to run tests on your own computer',
          [
            'You need Node.js and a copy of [Cinder’s repository](https://github.com/cindermod/cinder). The commands run in its folder.',
            { say: 'Get the tools:', copy: 'npm ci --prefix runtime/tools' },
            { say: 'Make a plugin and its test:', copy: 'node runtime/tools/new-plugin.mjs ShortNote --author Ada' },
            { say: 'Run the test:', copy: 'node runtime/test/shortNote_test.mjs' },
          ],
        ],
        ['If you only want to check one file', [{ say: 'This loads it in simulated versions of Discord for computers and phones, and tells you where it starts and what’s missing:', copy: 'node runtime/tools/check-plugin.mjs FILE' }]],
        ['Before you call it tested', 'Try the message it’s made for, one it should leave alone, an empty one and one with emoji. Then turn it off and check what’s left behind.'],
      ],
      async check({ send }) {
        const line = 'message.content =';
        for (const [text, wanted, why] of [
          ['!short abcdefghijklmnopqrstuvwxyz', 'abcdefghijklmnopqrst', 'It should be the first 20 characters after the command.'],
          ['a message without the command', 'a message without the command', 'Without !short, it should stay as it is.'],
          ['say !short in front to cut it', 'say !short in front to cut it', 'The command only counts at the start.'],
          [`!short ${'👋'.repeat(25)}`, '👋'.repeat(20), 'To people, an emoji is one character.'],
        ]) {
          const result = await send(text);
          if (result.error) break;
          if (result.text !== wanted) return { say: `Sent: “${text}”. Arrived: “${result.text}”. ${why}`, line };
        }
        return { ok: true, say: 'All four cases pass.' };
      },
      learned: 'Test the case it’s made for, the one it must leave alone and the unusual one. You can do all of that without Discord.',
    },
  },
};
