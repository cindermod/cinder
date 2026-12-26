import { nameProblem } from '../wants.mjs';
import { creditProblem } from './credit.mjs';
import { ends } from './lines.mjs';

export const START = `import definePlugin from "@utils/types";

export default definePlugin({
    name: "QuickSwap",
    description: "Swaps a shortcut for what I really mean",
    authors: [{ name: "Ada" }],
});`;
export const FIELDS = [
  ['name', 'Name'],
  ['description', 'What it does'],
  ['author', 'Your name'],
];

const picked = { say: 'Pick one of the five first. You can change your mind later.' };
const check = async ({ want, plugin, taken }) => {
  if (!want) return picked;
  const problem = nameProblem(plugin.name, taken);
  if (problem?.bad) return { say: problem.say, line: 'name:' };
  if (!plugin.description?.trim()) return { say: 'The description is empty. One sentence is enough.', line: 'description:' };
  return creditProblem(plugin.authors) ?? { ok: true, say: `${plugin.name} exists. From now on, every step will add something to it.` };
};

export default {
  id: 'plan',
  levels: {
    first: {
      aside: true,
      quiet: true,
      plan: true,
      title: 'What should your plugin do?',
      what: 'You’ll decide what you want to make. Every step after this one builds on it.',
      why: 'A [[plugin]] starts with an idea, not with [[code]]. When you know what you want to happen, every line has a reason.',
      about: 'You’ll build all of these parts along the way, one at a time. Your choice gives the plugin its first name, and we’ll tell you when you get to its main part.',
      code: (last) => last ?? START,
      isNew: () => true,
      task: 'Pick the one you like most. If you can’t decide, go with the first one.',
      hint: 'There’s no wrong choice. With “Change what I write”, you’ll see a result the soonest.',
      check: async ({ want }) => (want ? { ok: true, say: 'Good choice. Next, we’ll look at how a plugin works.' } : picked),
      learned: 'A plugin starts with a sentence about what should happen.',
    },
    some: {
      plan: true,
      title: 'What should your plugin do?',
      what: 'You’ll decide what you want to make and give it a name, a description and an author.',
      why: 'Cinder shows each plugin with its name, what it does and who made it. Without a name, it can’t start the plugin at all.',
      about: 'This is already a complete plugin, but it doesn’t do anything yet. Cinder reads the object you pass to `definePlugin`, and its keys describe what the plugin needs.',
      code: (last) => last ?? START,
      isNew: () => true,
      lines: [
        ['import definePlugin', 'definePlugin comes from Cinder. The @ marks modules that come with Cinder, so there’s nothing to install.'],
        ['export default definePlugin({', 'Registers the plugin. Everything up to the last } is the object that describes it.'],
        ['name:', 'The name in the list, and the key that the settings are saved under. If you change it later, those settings are lost.'],
        ['description:', 'Shown under the name.'],
        ['authors:', 'The credit. It’s a list, because several people can work on one plugin. Ada is made up, so put your own name here.'],
        ...ends,
      ],
      fields: FIELDS,
      task: ['Pick what you’d like to make.', 'Change the name and the description, or keep our examples.', 'Replace Ada with your own name.'],
      hint: 'You can use the fields or edit the code. Both change the same thing.',
      check,
      learned: 'A plugin is an object. Its keys tell Cinder what it is and what it needs.',
    },
    often: {
      plan: true,
      title: 'What should your plugin do?',
      what: 'You’ll choose a direction and set up the plugin object.',
      why: 'Cinder shows the name, description and authors in its list. The name is also the key for the settings, so don’t change it later.',
      about: 'It works as in Vencord: you call `definePlugin` with one object. This editor runs plain JavaScript, so leave out types here. In [[Cinder’s repository|repository]] a plugin can be TypeScript.',
      code: (last) => last ?? START,
      isNew: () => true,
      lines: [
        ['import definePlugin', 'The same import as in Vencord. Cinder resolves it at run time, so it isn’t bundled into your plugin.'],
        ['export default definePlugin({', 'Registers the plugin. Hooks listed as keys are added on start and removed on stop.'],
        ['name:', 'Also the key for its settings.'],
        ['description:', 'Shown in the plugin list.'],
        ['authors:', 'The credit. Ada is made up, so put your own name here.'],
        ...ends,
      ],
      fields: FIELDS,
      task: ['Pick a direction.', 'Set the name and the description, and add yourself as the author.'],
      hint: 'The fields and the code change the same thing.',
      check,
      learned: 'One object describes everything: what the plugin is and when it runs.',
    },
  },
};
