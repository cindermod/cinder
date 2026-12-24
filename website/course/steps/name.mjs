import { setText } from '../edit.mjs';
import { ends, opening } from './lines.mjs';

const START = `import definePlugin from "@utils/types";

export default definePlugin({
    name: "MyPlugin",
    description: "What it does",
});`;

export default {
  id: 'name',
  levels: {
    first: {
      title: 'Give it a name',
      what: 'You start your own plugin. First it gets a name and a sentence that says what it does.',
      why: 'Cinder shows every plugin in a list with a switch. Without a name Cinder can’t tell your plugin from the others, so it wouldn’t start it. Without the sentence nobody knows what it is for, and in half a year that includes you.',
      about: 'These lines are a whole plugin already. It doesn’t do anything yet, and that is fine. What stands between { and } is an [[object]]: a group of facts, each with a name, a colon and a value. The words in quotation marks are [[text]]. The comma at the end says that another fact can follow.',
      code: () => START,
      isNew: () => true,
      lines: [
        ...opening,
        ['name:', 'The name in the list. Most plugin names are one word without spaces, with a capital letter where a new word starts: HelloWave.'],
        ['description:', 'The sentence under the name. Say what changes for the person who switches it on.'],
        ...ends,
      ],
      fields: [
        ['name', 'Name'],
        ['description', 'What it does'],
      ],
      task: 'We are going to build a greeter. Give it a name and a description of your own. Use the two fields, or write between the quotation marks in the code. Both change the same thing: watch the code while you type.',
      hint: 'Leave the quotation marks and the commas where they are and change only what is between the marks. For example: HelloWave.',
      show: {
        code: (code) => setText(setText(code, 'name', 'HelloWave') ?? START, 'description', 'Turns o/ into a waving hand'),
        text: 'We called it HelloWave and wrote what it is going to do. Only the text between the quotation marks changed.',
      },
      async check({ plugin }) {
        const name = plugin.name.trim();
        if (!name) return { say: 'The name is empty. Write something between the quotation marks after name:.', line: 'name:' };
        if (name === 'MyPlugin') return { say: 'The name is still MyPlugin. Think of one of your own and put it there.', line: 'name:' };
        if (!plugin.description?.trim()) return { say: `${name} is a fine name. The description is still empty.`, line: 'description:' };
        if (plugin.description.trim() === 'What it does')
          return { say: `${name} is a fine name. The description still says “What it does”. What will your plugin do?`, line: 'description:' };
        if (/\s/.test(name)) return { ok: true, say: `This works. One small habit of plugin makers: the name is one word, so ${name.replace(/\s+(.)/g, (_, c) => c.toUpperCase())}.` };
        return { ok: true, say: `${name} is in the list. That is your plugin.` };
      },
      learned: 'A plugin describes itself with facts: a name, a colon, a value and a comma.',
    },
  },
};

