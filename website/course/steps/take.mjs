import { nameProblem } from '../wants.mjs';
import { creditProblem } from './credit.mjs';

async function check({ plugin, saved, taken }) {
  const name = nameProblem(plugin.name, taken);
  if (name?.bad) return { say: name.say, line: 'name:' };
  const problem = creditProblem(plugin.authors);
  if (problem) return problem;
  if (!plugin.description.trim()) return { say: 'The description is empty. Say in one sentence what the plugin does.', line: 'description:' };
  if (!saved) return { say: `${plugin.name} is ready. Press “Download” to get the file.` };
  return { ok: true, say: `You have ${plugin.name} on your computer. It’s yours to keep, change and share.` };
}
const DISCORD = [
  'Join [our Discord server](discord).',
  'Post your file in the #share-plugins channel, with a sentence about what it does.',
  'People can try it and tell you what they think. You can also ask for help if something doesn’t work.',
];
const HONEST = [
  'Does it send anything to another website? Say what it sends, and where.',
  'Does it store anything about people or messages on the computer? Say what.',
  'Does it remove a warning? Say that too. People use this to decide whether they want your plugin.',
];
const REVIEW = 'A reviewer checks that it does what it says, stops cleanly, has a test and credits everyone. When it’s accepted, you’ll get the Contributor role on our server.';

export default {
  id: 'take',
  levels: {
    first: {
      title: 'Take it with you',
      what: 'You’ll save your plugin as a file, add it to the real Cinder and share it if you like.',
      why: 'Until now, it only existed on this page. As a file, it’s yours. It works without us, and you can change it or give it to someone else whenever you want.',
      about: 'This is your whole plugin. Read it from top to bottom once more. It may have looked like a secret code at first, but now you know what each line is for.',
      code: (last) => last,
      task: ['Press “Download” and save the file.', 'Follow the numbered steps below to put the file in the right place.'],
      hint: 'The button is below the code. The file has your plugin’s name and ends in .js.',
      take: true,
      place: true,
      more: [
        ['If you want to show it to others', DISCORD],
        ['If it does something people should know about', HONEST],
        ['If you want it to become part of Cinder', ['Ask on [our Discord server](discord) first. Someone will help you get started.', 'You’ll submit your code on GitHub as a [[pull request]]. Someone will try it and tell you if anything is missing.', 'When it’s accepted, everyone gets it in the next version, with your name on it. You’ll also get the Contributor role on our server.']],
      ],
      check,
      learned: 'You made a plugin! It has a name, an author, a setting and a button, and it knows when to stop.',
    },
    some: {
      title: 'Take it with you',
      what: 'You’ll save the plugin, run it in the real Cinder and decide who gets it.',
      why: 'The practice Discord shows that your logic works. To find out whether it feels right, you need the real one.',
      about: 'Your own plugin is a single plain JavaScript file. Cinder loads it as it is, without a [[compiler]].',
      code: (last) => last,
      task: ['Press “Download” and save the file.', 'Follow the numbered steps below.', 'If you change the code after that, download it again.'],
      hint: 'The button is below the code. If something is still missing, the check tells you which line.',
      take: true,
      place: true,
      more: [
        ['If it doesn’t work', ['Open Cinder’s log: `cindercore.log` in the same Cinder folder.', 'On a Mac, it’s called `cinder.log`.', 'Look for “user plugin”. The kind of error and the line come after it.', 'Read the file before you share it with anyone.']],
        ['If you want to share it', DISCORD],
        ['If it does something people should know about', HONEST],
        [
          'If you want it to become part of Cinder',
          [
            'Get Cinder’s [[repository]] from [GitHub](https://github.com/cindermod/cinder). Cinder’s own plugins are TypeScript files, each with a test.',
            { say: 'Create both files, then move your code into them:', copy: 'node runtime/tools/new-plugin.mjs MyPlugin' },
            'Open a [[pull request]] against the `develop` branch. [Contributing](https://github.com/cindermod/cinder/blob/main/CONTRIBUTING.md) has the details.',
            REVIEW,
          ],
        ],
      ],
      check,
      learned: 'It takes one file, one folder and one question from Cinder. From there, it’s up to you.',
    },
    often: {
      title: 'Ship it',
      what: 'You’ll run the plugin in the real client, and choose between keeping it as your own file and opening a pull request.',
      why: 'Your own file runs as it is, once the user has allowed it. A plugin in Cinder is compiled, tested and reviewed, and everyone gets it with an update.',
      about: 'As your own file, it stays plain JavaScript. In the [[repository]], each plugin has a test and its own folder with an `index.ts` or `index.tsx`, where you can use types and JSX.',
      code: (last) => last,
      task: ['Download the file.', 'Follow the numbered steps below to run it in the real client.'],
      hint: 'If the check still finds something, it tells you which line. If you change the code, download it again.',
      take: true,
      place: true,
      more: [
        ['If you share it without a pull request', DISCORD],
        ['If it does something people should know about', HONEST],
        [
          'If you want to propose it for Cinder',
          [
            'Clone [Cinder](https://github.com/cindermod/cinder) and start a branch from `develop`.',
            { say: 'Get the tools:', copy: 'npm ci --prefix runtime/tools' },
            { say: 'Create the plugin and its test:', copy: 'node runtime/tools/new-plugin.mjs MyPlugin --author Ada' },
            { say: 'Run the test:', copy: 'node runtime/test/myPlugin_test.mjs' },
            'To see it in Discord, you need to build Cinder. [The guide](https://github.com/cindermod/cinder/blob/main/docs/building.md) shows you how.',
          ],
        ],
        [
          'Before you open the pull request',
          [
            { say: 'Use this format for the title:', copy: 'plugin(MyPlugin): say what it does' },
            'Say what you tested, what you didn’t test and which outside services it contacts.',
            'Don’t include anything private in code, tests or pictures. Only use made-up names and IDs.',
            'Open the [[pull request]] against `develop`.',
            REVIEW,
          ],
        ],
      ],
      check,
      learned: 'You can use the same code in two ways: as your own file today, and as a pull request when you want others to have it too.',
    },
  },
};
