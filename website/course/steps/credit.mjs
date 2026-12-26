import { addAfter } from '../edit.mjs';
import { ends, opening } from './lines.mjs';

const LINE = '    authors: [{ name: "Ada" }],';

// What is wrong with the authors, or null. Ada is our example, so her name alone isn't an answer.
export function creditProblem(authors) {
  const line = 'authors:';
  if (!authors.length) return { say: 'I can’t find an author. The line should start with authors: and have your name in it.', line };
  const mine = authors.find((author) => author.name.trim() && author.name !== 'Ada');
  if (!mine) return { say: authors[0].name.trim() ? 'The author is still Ada, our made-up example. If your name really is Ada, add the first letter of your last name.' : 'The author doesn’t have a name yet. Add yours.', line };
  const { id, idKind } = mine;
  if (id === null) return null;
  if (idKind === 'string') return { say: 'Your name is there, but the ID is in quotation marks. Remove them and add an n after the last digit.', line };
  if (idKind === 'number')
    return { say: `Your name is there, but the ID needs an n after the last digit. Without it, the computer rounds long numbers. It turned yours into ${BigInt(id)}.`, line };
  if (!/^\d{17,20}$/.test(id))
    return { say: `Your name is there. A Discord ID has 17 to 20 digits, but this one has ${id.length}. Copy it again, or leave the ID out.`, line };
  return null;
}

export default {
  id: 'credit',
  levels: {
    first: {
      title: 'Put your name on it',
      what: 'You’ll add one line that says who made the plugin: you.',
      why: 'You made it, so you should get the credit. It also shows people who to ask if something doesn’t work.',
      about: 'There’s one new line. The square brackets [ ] hold a list, because a plugin can have more than one author. The list has an [[object]] with a name in it.',
      code: (last) => (last.includes('authors:') ? last : addAfter(last, 'description:', LINE)),
      isNew: (line) => line.startsWith('authors:'),
      lines: [
        ...opening,
        ['name:', 'The name you chose for your plugin.'],
        ['description:', 'Your sentence. It now needs a comma at the end, because another line follows.'],
        ['authors:', 'The list of people who made the plugin. Each person goes between { and }. Ada is made up, so put your own name here.'],
        ...ends,
      ],
      fields: [['author', 'Your name']],
      task: 'Replace Ada with your own name. The name you use on Discord is a good choice.',
      hint: 'Use the field, or find the line that starts with authors and change the text in quotation marks after name:.',
      more: [
        ['If you build on someone else’s plugin', ['Keep their name and add yours after a comma: `authors: [{ name: "Grace" }, { name: "Ada" }],`', 'Leave the copyright and licence lines at the top of their file. You’re only allowed to use their work if you keep them.']],
      ],
      async check({ plugin }) {
        const problem = creditProblem(plugin.authors);
        if (problem) return problem;
        return { ok: true, say: `It says “by ${plugin.authors.map((author) => author.name).join(', ')}”. Everyone who sees the plugin will see that too.` };
      },
      learned: 'authors is a list of the people who made the plugin. Yours starts with you.',
    },
  },
};
