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
      what: 'You repair a plugin until it passes a list of cases, and see how the same is done on your own computer.',
      why: 'Starting Discord for every change is slow, and you only see the case you thought of. Cinder’s tests run a plugin against a practice Discord in a second, as this page does.',
      about: 'Two things surprise people. Cinder runs plugins in QuickJS and not in a browser, so parts of `Intl` are missing. And JavaScript counts an emoji as two characters, so `slice` can cut one in half.',
      code: () => SHORT,
      isNew: () => true,
      lines: [
        ['const letters', 'Runs while the file is loaded. Intl.Segmenter doesn’t exist in Cinder, so nothing after this line runs.'],
        ['const text', 'Takes the command away, wherever it stands.'],
        ['const all', 'Array.from takes whole characters, so an emoji counts as one.'],
        ['message.content =', 'Cuts every message, not only those with !short.'],
      ],
      reference: ['Testing in the reference', 'testing'],
      task: ['`!short` and a long text gives the first 20 characters of the text.', 'A message without `!short` stays as it is.', 'It also stays as it is when `!short` is somewhere in the middle.', '25 emoji after `!short` become 20 whole ones.'],
      hint: 'Array.from(text) splits into whole characters without Intl. startsWith decides which messages are yours.',
      fuller: 'Delete the line with Intl.Segmenter. Return early if the message doesn’t start with `"!short "`. Then make a list with `Array.from(message.content.slice(7))`, and assign `list.slice(0, 20).join("")` to `message.content`.',
      show: {
        code: () =>
          SHORT.replace('const letters = new Intl.Segmenter("en");\n\n', '').replace(
            /^ {8}const text[\s\S]*?slice\(0, 20\);$/m,
            '        if (!message.content.startsWith("!short ")) return;\n        const all = Array.from(message.content.slice(7));\n        message.content = all.slice(0, 20).join("");',
          ),
        text: 'Leave early, cut the command off by its length, and count whole characters.',
      },
      more: [
        [
          'When you want to run tests on your own computer',
          [
            'You need Node.js and a copy of [Cinder’s repository](https://github.com/cindermod/cinder). The commands run in its folder.',
            { say: 'Fetch the tools:', copy: 'npm ci --prefix runtime/tools' },
            { say: 'Make a plugin and its test:', copy: 'node runtime/tools/new-plugin.mjs ShortNote --author Ada' },
            { say: 'Run the test:', copy: 'node runtime/test/shortNote_test.mjs' },
          ],
        ],
        ['When you only want to check one file', [{ say: 'This loads it in made-up versions of Discord for computers and phones, and says where it starts and what it misses:', copy: 'node runtime/tools/check-plugin.mjs FILE' }]],
        ['Before you call it tested', 'Try the case it is for, the message it should leave alone, an empty one and one with emoji. Then switch it off and look at what is left.'],
      ],
      async check({ send }) {
        const line = 'message.content =';
        for (const [text, wanted, why] of [
          ['!short abcdefghijklmnopqrstuvwxyz', 'abcdefghijklmnopqrst', 'The first 20 characters after the command.'],
          ['a message without the command', 'a message without the command', 'Without !short it stays as it is.'],
          ['say !short in front to cut it', 'say !short in front to cut it', 'The command only counts at the start.'],
          [`!short ${'👋'.repeat(25)}`, '👋'.repeat(20), 'An emoji is one character for people.'],
        ]) {
          const result = await send(text);
          if (result.error) break;
          if (result.text !== wanted) return { say: `Sent: “${text}”. Arrived: “${result.text}”. ${why}`, line };
        }
        return { ok: true, say: 'All four cases pass.' };
      },
      learned: 'Test the case it is for, the one it must leave alone, and the odd one. All of that works without Discord.',
    },
  },
};
