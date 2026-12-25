import { nameProblem } from '../wants.mjs';
import { creditProblem } from './credit.mjs';
import { ends } from './lines.mjs';

export const START = `import definePlugin from "@utils/types";

export default definePlugin({
    name: "QuickSwap",
    description: "Swaps a short sign for what I really mean",
    authors: [{ name: "Ada" }],
});`;
export const FIELDS = [
  ['name', 'Name'],
  ['description', 'What it does'],
  ['author', 'Who makes it'],
];

const picked = { say: 'Pick one of the five first. You can change your mind later.' };
const check = async ({ want, plugin, taken }) => {
  if (!want) return picked;
  const problem = nameProblem(plugin.name, taken);
  if (problem?.bad) return { say: problem.say, line: 'name:' };
  if (!plugin.description?.trim()) return { say: 'The description is empty. One sentence is enough.', line: 'description:' };
  return creditProblem(plugin.authors) ?? { ok: true, say: `${plugin.name} exists. From here on, every step adds something to it.` };
};

export default {
  id: 'plan',
  levels: {
    first: {
      aside: true,
      quiet: true,
      plan: true,
      title: 'What should your plugin do?',
      what: 'You decide what you want to make. Every step after this one builds on it.',
      why: 'A [[plugin]] begins with a wish and not with [[code]]. If you know what should happen in the end, every line has a reason.',
      about: 'You build all of these parts on the way, one after the other. Your choice gives the plugin its first name, and we tell you when its main part comes.',
      code: (last) => last ?? START,
      isNew: () => true,
      task: 'Pick what you would like most. If you can’t decide, take the first one.',
      hint: 'There is no wrong choice. “Change what I write” shows a result the soonest.',
      check: async ({ want }) => (want ? { ok: true, say: 'Good choice. Now we look at how such a plugin works.' } : picked),
      learned: 'A plugin begins with a sentence about what should happen.',
    },
    some: {
      plan: true,
      title: 'What should your plugin do?',
      what: 'You decide what you want to make, and give it a name, a sentence and an author.',
      why: 'Cinder shows each plugin with its name, what it does and who made it. Without a name it can’t start one at all.',
      about: 'This is a whole plugin already, but it does nothing yet. Cinder reads the object that you pass to `definePlugin`, and its keys say what the plugin wants.',
      code: (last) => last ?? START,
      isNew: () => true,
      lines: [
        ['import definePlugin', 'definePlugin comes from Cinder. The @ marks modules that Cinder brings along, so there is nothing to install.'],
        ['export default definePlugin({', 'Registers the plugin. Everything up to the last } is the object that describes it.'],
        ['name:', 'The name in the list, and the key under which the settings are saved. Changing it later loses them.'],
        ['description:', 'Shown under the name.'],
        ['authors:', 'The credit. It is a list, because several people can work on one plugin. Ada is made up: your name belongs here.'],
        ...ends,
      ],
      fields: FIELDS,
      task: ['Pick what you would like to make.', 'Change the name and the sentence, or keep our examples.', 'Put your own name where Ada stands.'],
      hint: 'You can use the fields or write in the code. Both change the same thing.',
      check,
      learned: 'A plugin is an object. Its keys tell Cinder what it is and what it wants.',
    },
    often: {
      plan: true,
      title: 'What should your plugin do?',
      what: 'You choose a direction and set up the plugin object.',
      why: 'Name, description and authors are what Cinder shows in its list. The name is also the key of the settings, so it should stay the same later.',
      about: 'The shape is Vencord’s: `definePlugin` with one object. This editor runs plain JavaScript, so leave out types here. In [[Cinder’s repository|repository]] a plugin can be TypeScript.',
      code: (last) => last ?? START,
      isNew: () => true,
      lines: [
        ['import definePlugin', 'The same import as in Vencord. Cinder resolves it at run time, so it isn’t bundled into your plugin.'],
        ['export default definePlugin({', 'Registers the plugin. Hooks that are listed as keys are added on start and removed on stop.'],
        ['name:', 'Also the key of its settings.'],
        ['description:', 'Shown in the plugin list.'],
        ['authors:', 'The credit. Ada is made up: your name belongs here.'],
        ...ends,
      ],
      fields: FIELDS,
      task: ['Pick a direction.', 'Set the name, the sentence and yourself as the author.'],
      hint: 'The fields and the code change the same thing.',
      check,
      learned: 'One object describes everything: what the plugin is, and which moments it wants.',
    },
  },
};
