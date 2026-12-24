import { addAfter } from '../edit.mjs';
import { ends, opening } from './lines.mjs';
import name from './name.mjs';

const LINE = '    authors: [{ name: "Your name" }],';
const before = () => name.levels.first.show.code(name.levels.first.code());

// What is wrong with an author entry, or null. Also for the levels that have this inside of a larger step.
export function creditProblem(authors, placeholder) {
  const line = 'authors:';
  if (!authors.length) return { say: 'I can’t find an author. The line starts with authors: and has your name in it.', line };
  const mine = authors.find((author) => author.name.trim() && author.name !== placeholder);
  if (!mine) return { say: `The name is still “${authors[0].name}”. Put your own there, between the quotation marks.`, line };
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
      why: 'You made it, so you should get the credit. People who use it can also see whom to ask when something doesn’t work. Without this line nobody knows where the plugin came from.',
      about: 'There is one new line. The square brackets [ ] hold a list, because a plugin can have more than one author. In the list is an [[object]] with your name.',
      code: (last) => (last?.includes('authors:') ? last : addAfter(last ?? '', 'description:', LINE) ?? addAfter(before(), 'description:', LINE)),
      isNew: (line) => line.startsWith('authors:'),
      lines: [
        ...opening,
        ['name:', 'The name you chose in the last step.'],
        ['description:', 'Your sentence. The comma at its end is needed now, because another line follows.'],
        ['authors:', 'The list of people who made the plugin. Each one stands between { and }, with a name and, if you like, a Discord ID.'],
        ...ends,
      ],
      task: 'Write your name where it says Your name. The name you use on Discord is a good choice. You can add your Discord [[ID]] too, then the line looks like this: `authors: [{ name: "Ada", id: 100000000000000001n }],`',
      more: [
        ['What is the ID for, and where do I find it?', 'Names can change, and two people can have the same one. Your ID stays yours. In Discord open the settings, then Advanced, and switch on Developer Mode. Then right-click your own name and choose Copy User ID. It is not a secret: everybody on Discord can copy it the same way. A name alone works too.'],
        ['Why is there an n after the number?', 'Computers round very long numbers, and your ID would end up being somebody else’s. The n says: keep every digit.'],
        ['What if I build on somebody else’s plugin?', 'Keep their name and add yours after a comma: `authors: [{ name: "Grace" }, { name: "Ada" }],`. If their file starts with a few lines about copyright and license, leave those at the top. They are the condition for using the work.'],
      ],
      hint: 'Change only what is between the quotation marks after name: in the line that starts with authors.',
      show: {
        code: (code) => code.replace(/^\s*authors:.*$/m, '    authors: [{ name: "Ada", id: 100000000000000001n }],'),
        text: 'We put in Ada and a made-up ID. Change it to your own name before you go on: it is your plugin.',
      },
      async check({ plugin }) {
        const problem = creditProblem(plugin.authors, 'Your name');
        if (problem) return problem;
        const all = plugin.authors.map((author) => author.name);
        return { ok: true, say: `It says “by ${all.join(', ')}”. Everybody who sees the plugin sees that too.` };
      },
      learned: 'authors is a list of the people who made the plugin. Yours starts with you.',
    },
  },
};
