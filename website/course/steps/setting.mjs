import { addAfter, addBefore, addImport, change } from '../edit.mjs';

const has = (last) => last.includes('definePluginSettings(');
const withSettings = (last, text) =>
  has(last)
    ? last
    : change(
        last,
        [addImport, '@utils/types', 'OptionType'],
        [addImport, '@api/Settings', 'definePluginSettings'],
        [addBefore, 'export default', text],
        [addAfter, 'authors:', '    settings,'],
      );
const GREETING = `const settings = definePluginSettings({
    greeting: {
        type: OptionType.STRING,
        description: "What o/ turns into",
        default: "👋",
    },
});`;
const ARROWS = `const settings = definePluginSettings({
    arrows: {
        type: OptionType.BOOLEAN,
        description: "Turn -> into an arrow",
        default: true,
    },
});`;
export { withSettings };

export default {
  id: 'setting',
  levels: {
    first: {
      title: 'Let people choose',
      what: 'Your plugin gets a setting: everybody who uses it can pick their own greeting.',
      why: 'Not everybody wants a waving hand. Without a setting people would have to change your code to get something else, and most can’t. With one they type a text into a field, and Cinder remembers it.',
      about: 'The new part above your plugin describes the setting: what kind it is, a sentence for people and what it is at the start. Inside the plugin, the word `settings` connects the two. The first lines fetch what we need for that with an [[import]].',
      code: (last) => withSettings(last, GREETING),
      isNew: (line) => /^(import \{ definePluginSettings|import definePlugin, |const settings|greeting: \{|type:|description: "What o\/|default:|settings,)/.test(line),
      lines: [
        ['import definePlugin, {', 'The line you know, with one more piece: OptionType, the list of kinds that a setting can have.'],
        ['description: "What o/', 'The sentence beside the field. It says what the setting changes.'],
      ],
      task: 'The setting is there, and there is a field for it in the practice Discord. But nothing uses it yet. In the line with `"o/"`, take out `"👋"` and write `settings.store.greeting` there, without quotation marks. Then change the field and send `hi o/`.',
      hint: 'settings.store is where the chosen values are, and greeting is the name of ours. It gets no quotation marks, because it isn’t a [[text]] itself: it is the place where the text is kept. The comma before it and the ) after it stay.',
      show: {
        code: (code) => code.replace(/(replaceAll\("o\/", )"[^"]*"\)/, '$1settings.store.greeting)'),
        text: 'Where the hand was, the code now asks for the setting. It does that for each message, so a change counts at once.',
      },
      async check({ plugin, set, send }) {
        const line = 'message.content =';
        if (!plugin.settings.some(({ key }) => key === 'greeting'))
          return { say: 'I can’t find the setting called greeting. The word settings, with a comma, has to stand inside of the plugin.', line: 'settings,' };
        const first = await send('hi o/');
        if (first.text === 'hi o/') return { say: 'I sent “hi o/”, and it arrived unchanged. Is the line with o/ still there?', line };
        await set('greeting', 'ahoy');
        const { text } = await send('hi o/');
        if (text.includes('settings.store')) return { say: `I sent “hi o/” and “${text}” arrived. Take the quotation marks around settings.store.greeting away: they make it a plain text.`, line };
        if (text !== 'hi ahoy') return { say: `I put “ahoy” into the field and sent “hi o/”. What arrived was “${text}”. The line still doesn’t ask for the setting.`, line };
        return { ok: true, say: 'I put “ahoy” into the field, sent “hi o/”, and “hi ahoy” arrived. People can choose now.' };
      },
      learned: 'A setting has a kind, a description and a default. settings.store gives you what somebody chose.',
    },
    some: {
      title: 'Settings',
      what: 'You add two settings: a switch for the arrows, and a word that the plugin will listen for later.',
      why: 'People like different things, and nobody should have to edit your file for that. Cinder draws the page, saves the values and gives them back to you. You only describe them.',
      about: '`definePluginSettings` takes an object with one entry for each setting. `settings.store.arrows` is always the current value, so read it where you need it and don’t copy it at the start.',
      code: (last) => withSettings(last, ARROWS),
      isNew: (line) => /^(import \{ definePluginSettings|import definePlugin, |const settings|arrows: \{|type:|description: "Turn ->|default:|settings,)/.test(line),
      lines: [['import definePlugin, {', 'OptionType names the kinds of settings: BOOLEAN, STRING, NUMBER, SELECT and SLIDER.']],
      task: 'Two things. If the switch `arrows` is off, messages have to stay as they are. Then add a second setting called `word`: a STRING with an empty default. We use it in a later step.',
      hint: 'The first one is a condition at the top of the hook, like the one with the backtick. The second one is a copy of the arrows block with another name, type and default, inside of the same pair of brackets.',
      fuller: 'In the hook, `if (!settings.store.arrows) return;` ends the function when the switch is off: the `!` means “not”. For the second setting, go to the `},` that closes arrows, and write below it `word: { type: OptionType.STRING, description: "Tell me when somebody writes this", default: "" },`. It has to be before the `});` that closes the settings.',
      show: {
        code: (code) =>
          code
            .replace(/^(\s*onBeforeMessageSend\(.*)$/m, '$1\n        if (!settings.store.arrows) return;')
            .replace(
              /(default: true,\n {4}},)/,
              '$1\n    word: {\n        type: OptionType.STRING,\n        description: "Tell me when somebody writes this word",\n        default: "",\n    },',
            ),
        text: 'The switch is asked first, for each message. The new setting has its field already, but nothing reads it yet.',
      },
      async check({ plugin, set, send }) {
        const word = plugin.settings.find(({ key }) => key === 'word');
        await set('arrows', false);
        const off = await send('a -> b');
        await set('arrows', true);
        const on = await send('a -> b');
        if (off.text !== 'a -> b') return { say: 'I switched arrows off and sent “a -> b”. It was changed all the same.', line: 'onBeforeMessageSend(' };
        if (on.text !== 'a → b') return { say: `With arrows on, “a -> b” should become “a → b”. What arrived was “${on.text}”.`, line: 'message.content =' };
        if (!word) return { say: 'The switch works. The second setting, word, isn’t there yet.', line: 'const settings =' };
        if (typeof word.value !== 'string' || word.value) return { say: 'word is there. It should be a STRING with "" as its default.', line: 'word: {' };
        return { ok: true, say: 'The switch does what it says, and word has a field.' };
      },
      learned: 'Describe a setting once, and read it from settings.store at the moment you need it.',
    },
  },
};
