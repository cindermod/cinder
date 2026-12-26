import { nameProblem } from '../wants.mjs';
import { FIELDS, START } from './plan.mjs';
import { ends, opening } from './lines.mjs';

export default {
  id: 'name',
  levels: {
    first: {
      title: 'Give it a name',
      what: 'You’ll start your own plugin. First, it needs a name and a sentence that says what it does.',
      why: 'Cinder shows every plugin in a list, with a switch. It needs the name to tell yours from the others. The description helps everyone who reads the list, including you six months from now.',
      about: 'These lines are already a complete plugin. Everything between { and } is an [[object]]: a group of facts, each with a name, a colon and a value. The words in quotation marks are [[text]].',
      code: (last) => last ?? START.replace(/\n {4}authors.*/, ''),
      isNew: () => true,
      open: true, // our example is a right answer too
      lines: [
        ...opening,
        ['name:', 'The name in the list. Most plugin names are written as one word, with a capital letter where each new word starts. The comma means that another fact follows.'],
        ['description:', 'The sentence under the name. Say what changes when someone turns the plugin on.'],
        ...ends,
      ],
      fields: FIELDS.slice(0, 2),
      task: ['Change the name to one you like.', 'Say in one sentence what your plugin will do.', 'Watch the code as you type. The fields and the code change together.'],
      hint: 'You can keep our example. If you edit the code directly, leave the quotation marks and commas where they are.',
      async check({ plugin, taken }) {
        const problem = nameProblem(plugin.name, taken);
        if (problem?.bad) return { say: problem.say, line: 'name:' };
        if (!plugin.description?.trim()) return { say: 'The name is fine. The description is still empty.', line: 'description:' };
        return { ok: true, say: `${plugin.name} is in the list. That’s your plugin!` };
      },
      learned: 'A plugin describes itself with facts: a name, a colon, a value and a comma.',
    },
  },
};
