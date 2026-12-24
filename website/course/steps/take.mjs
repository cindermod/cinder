import { creditProblem } from './credit.mjs';

async function check({ plugin, saved }) {
  const problem = creditProblem(plugin.authors);
  if (problem) return problem;
  if (plugin.authors.length === 1 && plugin.authors[0].name === 'Ada' && plugin.authors[0].id === '100000000000000001')
    return { say: 'The author is still Ada, whom we made up. Put your own name there before you share it.', line: 'authors:' };
  if (!plugin.description.trim()) return { say: 'The description is empty. Say in one sentence what the plugin does.', line: 'description:' };
  if (!saved) return { say: `${plugin.name} is ready. Press “Download” to get the file.` };
  return { ok: true, say: `You have ${plugin.name} on your computer. It is yours: keep it, change it, share it.` };
}
const PLACES =
  'Cinder has a folder for plugins of your own, called `userplugins`. Windows: press the Windows key and R together, type `%LOCALAPPDATA%\\Cinder` and press Enter. macOS: in the Finder choose Go, then Go to Folder, and type `~/Library/Application Support/Cinder`. Linux: `~/.local/share/cinder`. If you use Discord PTB or Canary, open the folder `ptb` or `canary` in there first. If there is no folder called `userplugins` in it, make one. Put your file in there.';
const ASKS =
  'Close Discord completely and open it again. Cinder has found a new file, and it asks if it may run it: “Run MyPlugin.js?”, with the name of your file. It asks because a plugin can read your messages and write in your name, and anybody could have put a file there. This one is yours, so choose Allow. The other button, “Keep it off”, leaves it off. On a Mac the question can come as a bar at the top or as a notification: press Decide there, and then Allow. After one more restart it runs. You find it on Cinder’s Plugins page in Discord’s settings, with its switch and its settings. If you change the file later, Cinder asks again.';
const DISCORD =
  'On [our Discord server](discord) there is a channel called #share-plugins. Post your file there with a sentence about what it does. You get answers from people who tried it, and you can ask when something doesn’t work.';
const HONEST =
  'Say it when your plugin sends something to another website, keeps something about people or messages on the computer, or takes away a warning. People decide with that if they want it. Yours from this course does none of that, unless you added it.';

export default {
  id: 'take',
  levels: {
    first: {
      title: 'Take it with you',
      what: 'You save your plugin as a file, put it into the real Cinder and show it to others if you like.',
      why: 'Until now it lived in this page. As a file it is yours: it works without us, you can change it whenever you want, and you can give it to somebody else.',
      about: 'This is your whole plugin. Read it from top to bottom once more. A while ago these were strange signs, and now you can say what each line is for.',
      code: (last) => last,
      task: 'Press “Download” and save the file. Then open the numbered parts of the text one after the other: they say where the file goes and what happens next.',
      hint: 'The button is below the code. The file has the name of your plugin and ends with .js.',
      take: true,
      more: [
        ['1. Do I need anything first?', 'You need Cinder in your Discord. [Here is how to install it](/install).'],
        ['2. Where does the file go?', PLACES],
        ['3. How do I switch it on?', ASKS],
        ['4. Show it to others', DISCORD],
        ['5. Make it a part of Cinder', 'If many people would like it, you can propose it for Cinder itself. That is called a [[pull request]]: you put your code beside ours on GitHub, and somebody reads it, tries it and tells you what is missing. They look at whether it does what it says, tidies up after itself and names everybody who worked on it. When it is accepted, everybody gets it with the next version, with your name on it, and you get the role Contributor on our server. Ask on Discord first if you like: somebody will help you with the way there.'],
        ['Does it do something people should know?', HONEST],
      ],
      check,
      learned: 'You made a plugin. It has a name, an author, a setting, a button, and it knows when to stop.',
    },
    some: {
      title: 'Take it with you',
      what: 'You save the plugin, run it in the real Cinder and decide who gets it.',
      why: 'A made-up Discord shows that your logic is right. Whether it feels right, you only find out in the real one.',
      about: 'A plugin of your own is one plain JavaScript file. Cinder loads it as it is, without a [[compiler]].',
      code: (last) => last,
      task: 'Check that the name in `authors` is yours, press “Download”, and follow the numbered parts of the text.',
      hint: 'The button is below the code. If something is still missing, the check names the line.',
      fuller: 'The check wants two things: a name in `authors` that isn’t one of our examples, and that you have downloaded the file as it is now. If you change the code after that, download it again.',
      take: true,
      more: [
        ['1. Put it into Cinder', `You need [Cinder](/install). ${PLACES}`],
        ['2. Switch it on', ASKS],
        ['3. When it doesn’t work', 'Look into Cinder’s log: `cindercore.log` in the same Cinder folder, on a Mac `cinder.log`. Your plugin stands there as “user plugin” with a number, the kind of error and the line. Read the file before you share it with anybody.'],
        ['4. Share it on Discord', DISCORD],
        ['5. Propose it for Cinder', 'Cinder’s own plugins are TypeScript files in its [[repository]], each with a test. `node runtime/tools/new-plugin.mjs MyPlugin` makes both, and you move your code in. Then open a [[pull request]] against the branch `develop`. A reviewer looks at whether it does what it says, stops cleanly, has a test and credits everybody. [Contributing](https://github.com/cindermod/cinder/blob/main/CONTRIBUTING.md) has the details. When it is accepted, you get the role Contributor on our server.'],
        ['Does it do something people should know?', HONEST],
      ],
      check,
      learned: 'One file, one folder, one question from Cinder. From there it is up to you.',
    },
    often: {
      title: 'Ship it',
      what: 'You take the plugin into the real client, and choose between a file of your own and a pull request.',
      why: 'The two ways have different rules. A file of your own runs as it is, after the user allowed it. A plugin in Cinder is compiled, tested and reviewed, and everybody gets it with an update.',
      about: 'As a file of your own it stays plain JavaScript, with relative imports if you want several files. In the [[repository]] it becomes `runtime/plugins/draftGuard/index.ts` or `.tsx`, with types and JSX, and a test in `runtime/test`.',
      code: (last) => last,
      task: 'Make sure the credit is yours, and download the file. The text has both ways.',
      hint: 'If the check still finds something, it names the line. After a change, download again.',
      fuller: 'The check wants an author who isn’t one of our examples, a description, and a download of the code as it is now. Everything else on this page is for reading.',
      take: true,
      more: [
        ['A file of your own', `${PLACES} ${ASKS}`],
        ['Set up the repository', 'Clone [Cinder](https://github.com/cindermod/cinder) and start a branch from `develop`. `npm ci --prefix runtime/tools` fetches the tools, and `node runtime/tools/new-plugin.mjs DraftGuard --author Ada` makes the plugin and its test. `node runtime/test/draftGuard_test.mjs` runs it. To see it in Discord you build Cinder: [the guide](https://github.com/cindermod/cinder/blob/main/docs/building.md) says how.'],
        ['Before you open a pull request', 'The title is `plugin(DraftGuard): hold back unfinished messages`. Say what it does, what you tested and what you didn’t, and which outside services it contacts. Nothing private in code, tests or pictures: made-up names and IDs only. The [[pull request]] goes against `develop`.'],
        ['What a reviewer looks at', 'Does it do what the description says? Is everything gone after it is switched off? Is there a test for the odd case, too? Is everybody credited, with the licence kept? Does it log nothing that people wrote? When it is accepted, you get the role Contributor on our server.'],
        ['Share it without a pull request', DISCORD],
        ['Does it do something people should know?', HONEST],
      ],
      check,
      learned: 'Same code, two ways: your own file today, a pull request when others should have it too.',
    },
  },
};
