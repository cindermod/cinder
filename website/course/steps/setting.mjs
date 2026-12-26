import { addAfter, addBefore, addImport, change, fill } from '../edit.mjs';

const SECOND = '// your second setting goes here';
const ASK = '// your question about the switch goes here';
// Adds the settings and everything they need. If the reader has some already, nothing changes.
export const withSettings = (last, text) =>
  last?.includes('definePluginSettings(')
    ? last
    : change(
        last,
        [addImport, '@utils/types', 'OptionType'],
        [addImport, '@api/Settings', 'definePluginSettings'],
        [addBefore, 'export default', text],
        [addAfter, 'authors:', '    settings,'],
      );
const GREETING = ({ from, to }) => `const settings = definePluginSettings({
    greeting: {
        type: OptionType.STRING,
        description: ${JSON.stringify(`What ${from} turns into`)},
        default: ${JSON.stringify(to)},
    },
});`;
const SWAP = ({ from, to }) => `const settings = definePluginSettings({
    swap: {
        type: OptionType.BOOLEAN,
        description: ${JSON.stringify(`Turn ${from} into ${to}`)},
        default: true,
    },
    ${SECOND}
});`;
const WORD = `word: {
    type: OptionType.STRING,
    description: "Tell me when someone writes this word",
    default: "",
},`;
const SWITCH = 'if (!settings.store.swap) return;';
// The second text in the reader's line.
const SLOT = /^(\s*message\.content = .*?\.replace(?:All)?\("(?:[^"\\\n]|\\.)*", )("(?:[^"\\\n]|\\.)*"|[\w.]+)(\).*)$/m;

// When the reader wants another change later on, our lines about it say the new one.
export function reword(code, old, next) {
  const text = (value) => JSON.stringify(value);
  for (const [before, after] of [
    [`description: ${text(`What ${old.from} turns into`)}`, `description: ${text(`What ${next.from} turns into`)}`],
    [`description: ${text(`Turn ${old.from} into ${old.to}`)}`, `description: ${text(`Turn ${next.from} into ${next.to}`)}`],
    [`default: ${text(old.to)}`, `default: ${text(next.to)}`],
    [`if (!message.content.includes(${text(old.from)})) return;`, `if (!message.content.includes(${text(next.from)})) return;`],
  ])
    code = code.replace(before, () => after);
  return code;
}

export default {
  id: 'setting',
  levels: {
    first: {
      title: 'Let people choose',
      what: 'You’ll give your plugin a setting, so everyone who uses it can pick their own text.',
      why: 'Not everyone wants the same text as you. Without a setting, they’d have to change your code. With one, they can type into a field, and Cinder remembers it.',
      about: 'The new part above your plugin describes the setting. Inside the plugin, the word `settings` connects the two. The first lines use an [[import]] to get what we need.',
      code: (last, words) => withSettings(last, GREETING(words)),
      isNew: (line) => /^(import \{ definePluginSettings|import definePlugin, |const settings|greeting: \{|type:|description: "What .* turns into"|default:|settings,|message\.content =)/.test(line),
      lines: [
        ['import definePlugin, {', 'The line you know, with one more piece: OptionType, the list of kinds that a setting can have.'],
        ['description: "What ', 'The sentence next to the field. It says what the setting changes.'],
        ['message.content =', 'Your line from before. Its second text never changes. That’s where the setting goes.'],
      ],
      slot: SLOT,
      single: true,
      task: ['Find the line that replaces your text.', 'Remove the second text, including its quotation marks, and write `settings.store.greeting` there.', 'Change the field in the practice Discord and send a message.'],
      hint: 'greeting is the name of the setting, and settings.store is where its value is kept. It doesn’t need quotation marks, because it isn’t [[text]] itself. It’s the place where the text is kept.',
      blocks: () => [['settings.store.greeting', 'What someone typed into the field, or our example until they do.']],
      show: {
        code: (code) => code.replace(SLOT, '$1settings.store.greeting$3'),
        text: 'The code now uses the setting instead of the fixed text. It reads it for each message, so a change takes effect right away.',
      },
      async check({ plugin, set, send, words: { from } }) {
        const line = 'message.content =';
        if (!plugin.settings.some(({ key }) => key === 'greeting'))
          return { say: 'I can’t find the setting called greeting. The word settings, followed by a comma, has to be inside the plugin.', line: 'settings,' };
        const first = await send(`hi ${from}`);
        if (first.text === `hi ${from}`) return { say: `I sent “hi ${from}”, but it arrived unchanged. Is the line that replaces it still there?`, line };
        await set('greeting', 'ahoy');
        const { text } = await send(`hi ${from}`);
        if (text.includes('settings.store')) return { say: `“${text}” arrived. Remove the quotation marks around settings.store.greeting. They turn it into plain text.`, line };
        if (text !== 'hi ahoy') return { say: `I put “ahoy” into the field and sent “hi ${from}”, but “${text}” arrived. The line still doesn’t use the setting.`, line };
        return { ok: true, say: `I put “ahoy” into the field, sent “hi ${from}”, and “hi ahoy” arrived. Now people can choose.` };
      },
      learned: 'A setting has a kind, a description and a default. settings.store gives you what someone chose.',
    },
    some: {
      title: 'Settings',
      what: 'You’ll add two settings: a switch for the change, and a word that the plugin will listen for later.',
      why: 'Nobody should have to edit your file to change how it works. Cinder draws the page, saves the values and gives them back to you. You only describe them.',
      about: '`definePluginSettings` takes an object with one entry for each setting. `settings.store.swap` is always the current value, so read it where you need it and don’t copy it at the start.',
      code: (last, words) => (last.includes('definePluginSettings(') ? last : change(withSettings(last, SWAP(words)), [addAfter, 'onBeforeMessageSend(', `        ${ASK}`])),
      isNew: (line) => /^(import \{ definePluginSettings|import definePlugin, |const settings|swap: \{|word: \{|type:|description: "T(urn .* into|ell me when)|default:|settings,|\/\/ your (second|question)|if \(!settings)/.test(line),
      lines: [
        ['import definePlugin, {', 'OptionType names the kinds of settings: BOOLEAN, STRING, NUMBER, SELECT and SLIDER.'],
        [SECOND, 'The second setting goes here, with the same four parts as the first one.'],
        [ASK, 'The function has to end here if the switch is off.'],
      ],
      gap: ASK,
      gaps: [ASK, SECOND],
      rows: true,
      task: ['If the switch `swap` is off, messages stay as they are.', 'Add a second setting called `word`. Make it a STRING with an empty default. You’ll use it in a later step.'],
      hint: 'The first one is a condition, like the one with the backtick. The second one is a copy of the swap block with a different name, type and default.',
      blocks: () => [
        [SWITCH, 'The ! means “not”: if the switch isn’t on, stop here.', ASK],
        [WORD, 'A text field. It starts empty, so the plugin doesn’t listen for anything until someone fills it in.', SECOND],
      ],
      begin: [SWITCH, 'The switch works now. Next, add the second setting.'],
      show: {
        code: (code) => fill(fill(code, ASK, SWITCH), SECOND, WORD),
        text: 'The code checks the switch first, for each message. The new setting already has its field, but nothing reads it yet.',
      },
      async check({ plugin, set, send, words: { from } }) {
        const word = plugin.settings.find(({ key }) => key === 'word');
        const typed = `a ${from} b`;
        await set('swap', false);
        const off = await send(typed);
        await set('swap', true);
        const on = await send(typed);
        if (off.text !== typed) return { say: `I turned swap off and sent “${typed}”, but it was changed anyway.`, line: 'onBeforeMessageSend(' };
        if (on.text === typed) return { say: `With swap on, “${typed}” should have been changed, but it wasn’t.`, line: 'onBeforeMessageSend(' };
        if (!word) return { say: 'The switch works. The second setting, word, isn’t there yet.', line: 'const settings =' };
        if (typeof word.value !== 'string' || word.value) return { say: 'word is there. It should be a STRING with "" as its default.', line: 'word: {' };
        return { ok: true, say: 'The switch does what it says, and word has a field.' };
      },
      learned: 'Describe a setting once, and read it from settings.store at the moment you need it.',
    },
  },
};
