import { addAfter } from '../edit.mjs';
import { ends, opening } from './lines.mjs';

const LINE = '    authors: [{ name: "Ada" }],';

// What is wrong with the authors, or null. Ada is our example, so her name alone isn't an answer.
export function creditProblem(authors) {
  const line = 'authors:';
  if (!authors.length) return { say: 'I can’t find an author. The line starts with authors: and has your name in it.', line };
  const mine = authors.find((author) => author.name.trim() && author.name !== 'Ada');
  if (!mine) return { say: authors[0].name.trim() ? 'The author is still Ada, whom we made up. If you really are Ada, add a letter of your last name.' : 'The author has no name yet. Write yours.', line };
  const { id, idKind } = mine;
  if (id === null) return null;
  if (idKind === 'string') return { say: 'Your name is there. The ID stands in quotation marks: take them away and put an n after the last digit.', line };
  if (idKind === 'number')
    return { say: `Your name is there. The ID needs an n after the last digit. Without it the computer rounds long numbers: it kept ${BigInt(id)}.`, line };
  if (!/^\d{17,20}$/.test(id))
    return { say: `Your name is there. A Discord ID has 17 to 20 digits, and this one has ${id.length}. Copy it again, or leave the ID out.`, line };
  return null;
}

export default {
  id: 'credit',
  levels: {
    first: {
      title: 'Put your name on it',
      what: 'You add one line that says who made the plugin: you.',
      why: 'You made it, so you should get the credit. People who use it also see whom to ask when something doesn’t work.',
      about: 'There is one new line. The square brackets [ ] hold a list, because a plugin can have more than one author. In the list is an [[object]] with a name.',
      code: (last) => (last.includes('authors:') ? last : addAfter(last, 'description:', LINE)),
      isNew: (line) => line.startsWith('authors:'),
      lines: [
        ...opening,
        ['name:', 'The name you chose in the last step.'],
        ['description:', 'Your sentence. The comma at its end is needed now, because another line follows.'],
        ['authors:', 'The list of people who made the plugin. Each one stands between { and }. Ada is made up: your name belongs here.'],
        ...ends,
      ],
      fields: [['author', 'Your name']],
      task: 'Put your own name where Ada stands. The name you use on Discord is a good choice.',
      hint: 'Use the field, or change what is between the quotation marks after name: in the line that starts with authors.',
      more: [
        ['When you build on somebody else’s plugin', ['Keep their name and add yours after a comma: `authors: [{ name: "Grace" }, { name: "Ada" }],`', 'Leave the lines about copyright and licence at the top of their file. They are the condition for using the work.']],
      ],
      async check({ plugin }) {
        const problem = creditProblem(plugin.authors);
        if (problem) return problem;
        return { ok: true, say: `It says “by ${plugin.authors.map((author) => author.name).join(', ')}”. Everybody who sees the plugin sees that too.` };
      },
      learned: 'authors is a list of the people who made the plugin. Yours starts with you.',
    },
  },
};
