// What the editor can offer and explain. The names and how they are called are read from Cinder's own source when the page is
// built, so the list can't get old. Only the plain sentences are written here. A name that is gone from the source isn't
// offered, and course-names.test.mjs says so. It also says when the source has something new that has no sentence yet.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const REPO = fileURLToPath(new URL('../../', import.meta.url));
const read = (file) => readFileSync(REPO + file, 'utf8');

// ---- the sentences. `put` is what comes into the code, with the cursor at the |.
const FIELDS = {
  name: ['The name of your plugin, as people see it.', 'name: "|",'],
  description: ['One sentence that tells people what it does.', 'description: "|",'],
  authors: ['Who made it: a list with a name and an ID for each person.', 'authors: [{ name: "|", id: 0n }],'],
  privacy: ['What people should know about their privacy before they switch it on.', 'privacy: [{ text: "|" }],'],
  security: ['What people should know about their security before they switch it on.', 'security: [{ text: "|" }],'],
  settings: ['The settings that you made with definePluginSettings.', 'settings,|'],
  start: ['Runs when the plugin is switched on, and each time Discord starts.', 'start() {\n    |\n},'],
  stop: ['Runs when the plugin is switched off. Take away here what start has set up.', 'stop() {\n    |\n},'],
  onBeforeMessageSend: ['Runs before a message of yours is sent. You can change its text or hold it back.', 'onBeforeMessageSend(channelId, message) {\n    |\n},'],
  onBeforeMessageEdit: ['Runs before a message that you edited is saved. You can change the new text or hold it back.', 'onBeforeMessageEdit(channelId, messageId, message) {\n    |\n},'],
  contextMenus: ['Entries of your own for the menus that a right-click opens.', 'contextMenus: {\n    |\n},'],
  flux: ['Runs when something happens in Discord, such as a new message. It can look, but it can’t change anything.', 'flux: {\n    |\n},'],
  commands: ['Commands of your own that people type after a /.', 'commands: [|],'],
  keybinds: ['Keys that your plugin reacts to. What they do stands in onKeyDown.', 'keybinds: [{ key: "|" }],'],
  onMessageClick: ['Runs when somebody clicks a message.', 'onMessageClick(message, channel, event) {\n    |\n},'],
  onChannelClick: ['Runs when somebody clicks a channel in the list of a server.', 'onChannelClick(channel, event) {\n    |\n},'],
  onOpenLink: ['Runs before a link is opened. You can return another address.', 'onOpenLink(url) {\n    |\n},'],
  renderMessageDecoration: ['Adds a short text behind the time of a message.', 'renderMessageDecoration({ message, channel, author }) {\n    |\n},'],
  messageAuthorName: ['Shows another name above a message.', 'messageAuthorName(message, name) {\n    |\n},'],
  channelListName: ['Shows another name in the list of channels.', 'channelListName(channel, name) {\n    |\n},'],
  userColor: ['Gives a name another colour.', 'userColor(kind, { guildId, userId, name }) {\n    |\n},'],
  stickerToDraft: ['Decides if a sticker that you pick goes into the message box first.', 'stickerToDraft(channelId) {\n    |\n},'],
  gateway: ['Gets what Discord’s server says before Discord sees it, and can change it.', 'gateway: {\n    |\n},'],
  gatewaySend: ['Gets what Discord tells its server over the open connection, and can change it.', 'gatewaySend: {\n    |\n},'],
  httpRequest: ['Gets a request before it goes to Discord’s server, and can change it.', 'httpRequest: {\n    |\n},'],
  httpResponse: ['Gets the answer of Discord’s server before Discord sees it, and can change it.', 'httpResponse: {\n    |\n},'],
  httpBlock: ['Stops a request, so that it is never sent.', 'httpBlock: {\n    |\n},'],
  httpUrl: ['Gives a request another address.', 'httpUrl: {\n    |\n},'],
  httpGuards: ['For plugins that protect something: says which requests they have to see.', 'httpGuards: {\n    |\n},'],
  httpRefusable: ['For plugins that protect something: requests that may be refused if the plugin can’t look at them.', 'httpRefusable: [|],'],
  required: ['For Cinder’s own parts: people can’t switch the plugin off.', 'required: true,|'],
  hidden: ['Keeps the plugin out of the list. People can’t find its switch then.', 'hidden: true,|'],
  enabledByDefault: ['Switches the plugin on without asking. Cinder’s own plugins leave it out.', 'enabledByDefault: true,|'],
};
const TYPES = {
  STRING: 'A text that people type.',
  NUMBER: 'A number that people type.',
  BIGINT: 'A very long number, such as an ID.',
  BOOLEAN: 'A switch: on or off.',
  SELECT: 'A list to pick one thing from. The choices stand in options.',
  SLIDER: 'A slider that stops at the numbers in markers.',
  COMPONENT: 'A part of the page that your plugin draws itself.',
  CUSTOM: 'Something that your plugin keeps for itself. The settings page doesn’t show it.',
};
const OPTION = {
  type: ['What kind of setting it is, such as OptionType.STRING.', 'type: OptionType.|,'],
  description: ['The sentence that people read beside the setting.', 'description: "|",'],
  default: ['What counts until somebody changes it.', 'default: |,'],
  options: ['The choices of a SELECT, each with a label and a value.', 'options: [{ label: "|", value: "", default: true }],'],
  markers: ['The numbers that a SLIDER can stop at.', 'markers: [|],'],
  multiline: ['Makes the field for a text several lines high.', 'multiline: true,|'],
  hidden: ['Keeps the setting off the page.', 'hidden: true,|'],
  disabled: ['A function that says if the setting is greyed out now.', 'disabled() {\n    |\n},'],
};
const ITEM = {
  id: ['A name for the computer. Each entry of the menu needs its own.', 'id: "|",'],
  label: ['The words that people see in the menu.', 'label: "|",'],
  action: ['What happens on a click.', 'action: () => |,'],
  icon: ['A small picture beside the words, such as "Copy" or "Eye".', 'icon: "|",'],
  color: ['"danger" makes the entry red.', 'color: "danger",|'],
  disabled: ['Greys the entry out, so that it can’t be clicked.', 'disabled: true,|'],
};
const EVENTS = {
  MESSAGE_CREATE: ['Somebody has written a message. It can be you.', 'MESSAGE_CREATE({ message }) {\n    |\n},'],
  MESSAGE_UPDATE: ['A message was edited.', 'MESSAGE_UPDATE({ message }) {\n    |\n},'],
  MESSAGE_DELETE: ['A message was deleted. You only get its ID.', 'MESSAGE_DELETE({ id, channelId }) {\n    |\n},'],
  MESSAGE_REACTION_ADD: ['Somebody has put an emoji below a message.', 'MESSAGE_REACTION_ADD({ messageId, emoji, userId }) {\n    |\n},'],
  MESSAGE_REACTION_REMOVE: ['Somebody has taken their emoji away.', 'MESSAGE_REACTION_REMOVE({ messageId, emoji, userId }) {\n    |\n},'],
  TYPING_START: ['Somebody has begun to type.', 'TYPING_START({ channelId, userId }) {\n    |\n},'],
};
const MENUS = {
  message: ['The menu of a message.', 'message(children, { message }) {\n    |\n},'],
  'user-context': ['The menu of a person.', '"user-context"(children, { user }) {\n    |\n},'],
  'channel-context': ['The menu of a channel.', '"channel-context"(children, { channel }) {\n    |\n},'],
  'guild-context': ['The menu of a server.', '"guild-context"(children, { guild }) {\n    |\n},'],
};
const MODULES = {
  '@utils/types': {
    default: ['definePlugin', 'Hands your plugin over to Cinder.', 'definePlugin({\n    |\n})'],
    OptionType: 'The kinds of settings: a text, a switch, a list and more.',
  },
  '@api/Settings': { definePluginSettings: ['Makes the settings of your plugin.', 'definePluginSettings({\n    |\n})'] },
  '@utils/clipboard': {
    copyWithToast: ['Copies a text and says so on the screen.', 'copyWithToast(|)'],
    copyToClipboard: ['Copies a text and says nothing.', 'copyToClipboard(|)'],
  },
  '@webpack/common': {
    Menu: 'The pieces that menus are made of. You need Menu.MenuItem.',
    showToast: ['Shows a short message on the screen. It goes away by itself.', 'showToast(|)'],
    Toasts: 'The kinds of short messages, such as Toasts.Type.SUCCESS.',
    AuthenticationStore: 'Knows which account you use now.',
    ChannelStore: 'Knows the channels that you can see.',
    UserStore: 'Knows the people that Discord has shown you.',
    FluxDispatcher: 'Tells you what happens in Discord, while you ask for it.',
  },
};
// What stands behind a dot. The test looks into the practice Discord if it is really there.
const MEMBERS = {
  Menu: { MenuItem: ['One entry in a menu.', 'MenuItem({\n    |\n})'] },
  'Toasts.Type': { MESSAGE: 'A plain message.', SUCCESS: 'Something worked.', FAILURE: 'Something went wrong.' },
  Toasts: { Type: 'The kinds: SUCCESS, FAILURE and MESSAGE.' },
  AuthenticationStore: { getId: ['Gives you your own ID.', 'getId()|'] },
  ChannelStore: { getChannel: ['Gives you a channel, if you have its ID.', 'getChannel(|)'] },
  UserStore: { getUser: ['Gives you a person, if you have their ID.', 'getUser(|)'], getCurrentUser: ['Gives you yourself.', 'getCurrentUser()|'] },
  FluxDispatcher: {
    subscribe: ['Calls your function each time something happens.', 'subscribe("|", )'],
    unsubscribe: ['Stops that again. It needs the same function.', 'unsubscribe("|", )'],
  },
  message: {
    content: 'The text of the message.',
    author: 'Who wrote it.',
    id: 'The ID of the message.',
    channel_id: 'The ID of the channel that it is in.',
  },
  'message.author': { username: 'The name that nobody else has.', global_name: 'The name that people see. It can be missing.', id: 'The ID of the person.' },
};

// ---- the source
const names = (text, pattern) => new Set([...text.matchAll(pattern)].map(([, ...found]) => found.find(Boolean)));

// What Cinder reads from a plugin, a setting or a menu entry, and what its modules hand out.
export function source() {
  const core = read('runtime/js/cinder.js');
  const all = core + read('runtime/js/@api/MessageEvents.js');
  const guide = read('docs/writing-plugins.md');
  const part = guide.slice(guide.indexOf('### definePlugin fields'), guide.indexOf('### Not available'));
  const heads = [...part.matchAll(/^- ((?:`[^`]+`[,/ ]*)+)/gm)].flatMap(([, spans]) => [...spans.matchAll(/`([^`]+)`/g)].map(([, span]) => span));
  const fields = {};
  for (const form of heads) {
    const name = form.match(/^[a-z]\w*/)?.[0];
    // The guide names it, and the code asks for it.
    if (name && !(name in fields) && new RegExp(`\\bp\\??\\.${name}\\b|"${name}"`).test(all)) fields[name] = form.length > 60 ? `${name}: ${form.includes('[') && form.indexOf('[') < form.indexOf('{') ? '[…]' : '{ … }'}` : form;
  }
  const table = core.match(/const OptionType = Object\.freeze\(\{([^}]*)\}\)/)[1];
  const events = core.slice(core.indexOf('function fluxAction('), core.indexOf('const fluxListeners'));
  const menu = core.slice(core.indexOf('const Menu = {'), core.indexOf('const hookStore'));
  const modules = {};
  for (const module of Object.keys(MODULES)) {
    const text = read(`runtime/js/${module}.js`);
    const lists = [...text.matchAll(/export \{([^}]*)\}/g)].flatMap(([, list]) => list.split(',').map((one) => one.trim().split(/\s+as\s+/).at(-1)));
    modules[module] = new Set([...names(text, /export (?:const|function|class) (\w+)/g), ...lists, ...(/export default/.test(text) ? ['default'] : [])]);
  }
  // How a function is called: its arguments without what they are if you leave them out.
  const call = (name) => {
    for (const text of [...Object.keys(modules).map((module) => read(`runtime/js/${module}.js`)), core]) {
      const found = text.match(new RegExp(`function ${name}\\(([^)]*)\\)`));
      if (found) return `${name}(${found[1].replace(/\s*=\s*("[^"]*"|[^,]*)/g, '')})`;
    }
    return name;
  };
  return {
    fields,
    types: names(table, /(\w+):/g),
    option: names(core, /\b(?:d|def)\??\.(\w+)|keysWhere\("(\w+)"\)/g),
    item: names(core, /\b(?:p|it)\.(\w+)/g),
    events: names(events, /case "(\w+)"/g),
    menus: names(core + guide, /(?:[`"]|menuPatches\.get\(")([a-z]+(?:-context)?)"/g),
    menu: names(menu, /^\s+(\w+): p =>/gm),
    modules,
    call,
  };
}

const entry = (name, form, said) => {
  const [text, put] = [said].flat();
  return { name, form, text, put: put ?? `${name}|` };
};
const kept = (said, there, form = (name) => name) =>
  Object.keys(said).filter((name) => there.has(name)).map((name) => entry(name, form(name), said[name]));

export function collectNames() {
  const from = source();
  const members = {};
  for (const [owner, said] of Object.entries(MEMBERS))
    members[owner] = Object.keys(said)
      .filter((name) => owner !== 'Menu' || from.menu.has(name))
      .map((name) => entry(name, [said[name]].flat()[1]?.includes('(') ? `${name}(${name === 'MenuItem' ? '{ id, label, action }' : ''})` : name, said[name]));
  const modules = {};
  for (const [module, said] of Object.entries(MODULES)) {
    const { default: main, ...rest } = said;
    modules[module] = kept(rest, from.modules[module], from.call);
    if (main && from.modules[module].has('default')) modules[module].unshift({ ...entry(main[0], `${main[0]}({ name, description, authors })`, main.slice(1)), main: true });
  }
  return {
    fields: kept(FIELDS, new Set(Object.keys(from.fields)), (name) => from.fields[name]),
    types: kept(TYPES, from.types),
    option: kept(OPTION, from.option),
    item: kept(ITEM, from.item),
    events: kept(EVENTS, from.events),
    menus: kept(MENUS, from.menus),
    modules,
    members,
  };
}

// For the test: every name that has a sentence.
export const said = { fields: FIELDS, types: TYPES, option: OPTION, item: ITEM, events: EVENTS, menus: MENUS, modules: MODULES, members: MEMBERS };
