// What somebody can want from their plugin, asked in the first step. The choice brings a name and a sentence to begin with,
// and `step` is where that part is built in each course. All courses build the other parts too.
export const wants = {
  change: {
    title: 'Change what I write',
    text: 'You type one thing, and something else is sent.',
    name: 'QuickSwap',
    description: 'Swaps a shortcut for what I really mean',
    step: { first: 'send', some: 'send', often: 'send' },
  },
  button: {
    title: 'A button in the message menu',
    text: 'You right-click a message, and your own button is in the menu.',
    name: 'HandyCopy',
    description: 'Copies a message the way I like it',
    step: { first: 'button', some: 'button', often: 'api' },
  },
  react: {
    title: 'React to messages',
    text: 'Something happens when someone writes a certain word.',
    name: 'WordWatch',
    description: 'Tells me when someone writes a certain word',
    step: { first: 'event', some: 'event', often: 'tidy' },
  },
  tool: {
    title: 'A small tool with settings',
    text: 'People who use it can choose how it works.',
    name: 'WritingTool',
    description: 'A small writing tool with its own settings',
    step: { first: 'setting', some: 'setting', often: 'api' },
  },
  own: {
    title: 'My own idea',
    text: 'You learn the parts first, then build what you have in mind.',
    name: 'BrightIdea',
    description: 'Does what I’ve always wanted Discord to do',
    step: { first: 'feature', some: 'feature', often: 'feature' },
  },
};

// The facts for a choice. What the reader has written themselves stays.
export function wish(own, want) {
  const examples = (key) => Object.values(wants).map((one) => one[key]);
  const next = { ...own, want };
  for (const key of ['name', 'description']) if (own[key] === undefined || examples(key).includes(own[key])) next[key] = wants[want][key];
  return next;
}

const bare = (name) => name.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
// What is odd about a name, in one sentence. With `bad` the plugin can't stay like this. `taken` are the names of Cinder's plugins.
export function nameProblem(name, taken = []) {
  if (!name.trim()) return { bad: true, say: 'Your plugin needs a name, or nobody will find it in the list.' };
  const same = taken.find((one) => bare(one) === bare(name));
  if (same) return { bad: true, say: `Cinder already has a plugin called ${same}, and two plugins with the same name get in each other’s way.` };
  if (/["'`\\]/.test(name)) return { say: 'This works, but quotation marks in a name are hard to search for.' };
  if (/\s/.test(name.trim())) return { say: `This works, but most plugin names are one word: ${name.trim().replace(/\s+(.)/g, (_, letter) => letter.toUpperCase())}.` };
  if (name.length > 30) return { say: 'This works, but a shorter name is quicker to read in the list.' };
  return null;
}
