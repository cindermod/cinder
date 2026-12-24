import { nameProblem } from '../wants.mjs';
import { creditProblem } from './credit.mjs';

async function check({ plugin, saved, taken }) {
  const name = nameProblem(plugin.name, taken);
  if (name?.bad) return { say: name.say, line: 'name:' };
  const problem = creditProblem(plugin.authors);
  if (problem) return problem;
  if (!plugin.description.trim()) return { say: 'The description is empty. Say in one sentence what the plugin does.', line: 'description:' };
  if (!saved) return { say: `${plugin.name} is ready. Press “Download” to get the file.` };
  return { ok: true, say: `You have ${plugin.name} on your computer. It is yours: keep it, change it, share it.` };
}
const DISCORD = [
  'Join [our Discord server](discord).',
  'Post your file in the channel #share-plugins, with a sentence about what it does.',
  'People try it and answer you. You can also ask when something doesn’t work.',
];
const HONEST = [
  'Does it send something to another website? Say which one, and what.',
  'Does it keep something about people or messages on the computer? Say what.',
  'Does it take away a warning? Say that too. People decide with this if they want your plugin.',
];
const REVIEW = 'A reviewer looks if it does what it says, stops cleanly, has a test and credits everybody. When it is accepted, you get the role Contributor on our server.';

export default {
  id: 'take',
  levels: {
    first: {
      title: 'Take it with you',
      what: 'You save your plugin as a file, put it into the real Cinder and show it to others if you like.',
      why: 'Until now it lived in this page. As a file it is yours: it works without us, you can change it whenever you want, and you can give it to somebody else.',
      about: 'This is your whole plugin. Read it from top to bottom once more. A while ago these were strange signs, and now you can say what each line is for.',
      code: (last) => last,
      task: ['Press “Download” and save the file.', 'Follow the numbered steps further down: they say where the file goes.'],
      hint: 'The button is below the code. The file has the name of your plugin and ends with .js.',
      take: true,
      place: true,
      more: [
        ['When you want to show it to others', DISCORD],
        ['When it does something that people should know', HONEST],
        ['When you want it to become a part of Cinder', ['Ask on [our Discord server](discord) first. Somebody helps you with the way there.', 'Your code goes beside ours on GitHub, as a [[pull request]]. Somebody tries it and tells you what is missing.', 'When it is accepted, everybody gets it with the next version, with your name on it. You get the role Contributor on our server.']],
      ],
      check,
      learned: 'You made a plugin. It has a name, an author, a setting, a button, and it knows when to stop.',
    },
    some: {
      title: 'Take it with you',
      what: 'You save the plugin, run it in the real Cinder and decide who gets it.',
      why: 'A practice Discord shows that your logic is right. Whether it feels right, you only find out in the real one.',
      about: 'A plugin of your own is one plain JavaScript file. Cinder loads it as it is, without a [[compiler]].',
      code: (last) => last,
      task: ['Press “Download” and save the file.', 'Follow the numbered steps further down.', 'If you change the code after that, download it again.'],
      hint: 'The button is below the code. If something is still missing, the check names the line.',
      take: true,
      place: true,
      more: [
        ['When it doesn’t work', ['Open Cinder’s log: `cindercore.log` in the same Cinder folder.', 'If you have a Mac, it is called `cinder.log`.', 'Look for “user plugin”. Behind it stand the kind of error and the line.', 'Read the file before you share it with anybody.']],
        ['When you want to share it', DISCORD],
        ['When it does something that people should know', HONEST],
        [
          'When you want it to become a part of Cinder',
          [
            'Get Cinder’s [[repository]] from [GitHub](https://github.com/cindermod/cinder). Cinder’s own plugins are TypeScript files, each with a test.',
            { say: 'Make both files, and move your code in:', copy: 'node runtime/tools/new-plugin.mjs MyPlugin' },
            'Open a [[pull request]] against the branch `develop`. [Contributing](https://github.com/cindermod/cinder/blob/main/CONTRIBUTING.md) has the details.',
            REVIEW,
          ],
        ],
      ],
      check,
      learned: 'One file, one folder, one question from Cinder. From there it is up to you.',
    },
    often: {
      title: 'Ship it',
      what: 'You take the plugin into the real client, and choose between a file of your own and a pull request.',
      why: 'A file of your own runs as it is, after the user allowed it. A plugin in Cinder is compiled, tested and reviewed, and everybody gets it with an update.',
      about: 'As a file of your own it stays plain JavaScript. In the [[repository]] each plugin has a folder with an `index.ts` or `index.tsx`, with types and JSX, and a test.',
      code: (last) => last,
      task: ['Download the file.', 'Follow the numbered steps further down to run it in the real client.'],
      hint: 'If the check still finds something, it names the line. After a change, download again.',
      take: true,
      place: true,
      more: [
        ['When you share it without a pull request', DISCORD],
        ['When it does something that people should know', HONEST],
        [
          'When you want to propose it for Cinder',
          [
            'Clone [Cinder](https://github.com/cindermod/cinder) and start a branch from `develop`.',
            { say: 'Fetch the tools:', copy: 'npm ci --prefix runtime/tools' },
            { say: 'Make the plugin and its test:', copy: 'node runtime/tools/new-plugin.mjs MyPlugin --author Ada' },
            { say: 'Run the test:', copy: 'node runtime/test/myPlugin_test.mjs' },
            'To see it in Discord you build Cinder. [The guide](https://github.com/cindermod/cinder/blob/main/docs/building.md) says how.',
          ],
        ],
        [
          'Before you open the pull request',
          [
            { say: 'Give it a title in this form:', copy: 'plugin(MyPlugin): say what it does' },
            'Say what you tested, what you didn’t, and which outside services it contacts.',
            'Leave out everything private in code, tests and pictures: made-up names and IDs only.',
            'Open the [[pull request]] against `develop`.',
            REVIEW,
          ],
        ],
      ],
      check,
      learned: 'Same code, two ways: your own file today, a pull request when others should have it too.',
    },
  },
};
