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
  version: ['The number of your version. To replace one of Cinder’s plugins, it has to be higher than Cinder’s.', 'version: "|",'],
  privacy: ['What people should know about their privacy before they turn it on.', 'privacy: [{ text: "|" }],'],
  security: ['What people should know about their security before they turn it on.', 'security: [{ text: "|" }],'],
  settings: ['The settings you made with definePluginSettings.', 'settings,|'],
  start: ['Runs when the plugin is turned on, and each time Discord starts.', 'start() {\n    |\n},'],
  stop: ['Runs when the plugin is turned off. Undo here what start has set up.', 'stop() {\n    |\n},'],
  onBeforeMessageSend: ['Runs before one of your messages is sent. You can change its text or hold it back.', 'onBeforeMessageSend(channelId, message) {\n    |\n},'],
  onBeforeMessageEdit: ['Runs before a message you edited is saved. You can change the new text or hold it back.', 'onBeforeMessageEdit(channelId, messageId, message) {\n    |\n},'],
  contextMenus: ['Your own entries for the menus that open with a right-click.', 'contextMenus: {\n    |\n},'],
  flux: ['Runs when something happens in Discord, such as a new message. It can look, but it can’t change anything.', 'flux: {\n    |\n},'],
  commands: ['Your own commands, which people type after a /.', 'commands: [|],'],
  keybinds: ['Keys that your plugin reacts to. onKeyDown says what they do.', 'keybinds: [{ key: "|" }],'],
  onMessageClick: ['Runs when someone clicks a message.', 'onMessageClick(message, channel, event) {\n    |\n},'],
  onChannelClick: ['Runs when someone clicks a channel in a server’s channel list.', 'onChannelClick(channel, event) {\n    |\n},'],
  onOpenLink: ['Runs before a link is opened. You can return another address.', 'onOpenLink(url) {\n    |\n},'],
  renderMessageDecoration: ['Adds short text after the time of a message.', 'renderMessageDecoration({ message, channel, author }) {\n    |\n},'],
  messageAuthorName: ['Shows a different name above a message.', 'messageAuthorName(message, name) {\n    |\n},'],
  listUserName: ['Shows a different name in the member list and in private chats.', 'listUserName(user, name, { guildId, channelId }) {\n    |\n},'],
  channelListName: ['Shows a different name in the channel list.', 'channelListName(channel, name) {\n    |\n},'],
  userColor: ['Gives a name a different colour.', 'userColor(kind, { guildId, userId, name }) {\n    |\n},'],
  stickerToDraft: ['Decides whether a sticker you pick goes into the message box first.', 'stickerToDraft(channelId) {\n    |\n},'],
  gateway: ['Gets what Discord’s server says before Discord sees it, and can change it.', 'gateway: {\n    |\n},'],
  gatewaySend: ['Gets what Discord tells its server over the open connection, and can change it.', 'gatewaySend: {\n    |\n},'],
  httpRequest: ['Gets a request before it goes to Discord’s server, and can change it.', 'httpRequest: {\n    |\n},'],
  httpResponse: ['Gets the answer from Discord’s server before Discord sees it, and can change it.', 'httpResponse: {\n    |\n},'],
  httpBlock: ['Stops a request so it’s never sent.', 'httpBlock: {\n    |\n},'],
  httpUrl: ['Sends a request to a different address.', 'httpUrl: {\n    |\n},'],
  httpGuards: ['For plugins that protect something. It says which requests they have to see.', 'httpGuards: {\n    |\n},'],
  httpRefusable: ['For plugins that protect something. Lists requests that may be refused if the plugin can’t check them.', 'httpRefusable: [|],'],
  required: ['For Cinder’s own parts. People can’t turn the plugin off.', 'required: true,|'],
  hidden: ['Keeps the plugin out of the list, so people can’t find its switch.', 'hidden: true,|'],
  enabledByDefault: ['Turns the plugin on without asking. Cinder’s own plugins don’t use it.', 'enabledByDefault: true,|'],
};
const TYPES = {
  STRING: 'Text that people type.',
  NUMBER: 'A number that people type.',
  BIGINT: 'A very long number, such as an ID.',
  BOOLEAN: 'A switch: on or off.',
  SELECT: 'A list to pick one thing from. The choices go in options.',
  SLIDER: 'A slider that stops at the numbers in markers.',
  COMPONENT: 'A part of the page that your plugin draws itself.',
  CUSTOM: 'Something your plugin keeps for itself. The settings page doesn’t show it.',
};
const OPTION = {
  type: ['What kind of setting it is, such as OptionType.STRING.', 'type: OptionType.|,'],
  description: ['The sentence people read next to the setting.', 'description: "|",'],
  default: ['The value until someone changes it.', 'default: |,'],
  options: ['The choices of a SELECT, each with a label and a value.', 'options: [{ label: "|", value: "", default: true }],'],
  markers: ['The numbers a SLIDER can stop at.', 'markers: [|],'],
  multiline: ['Makes a text field several lines high.', 'multiline: true,|'],
  hidden: ['Keeps the setting off the page.', 'hidden: true,|'],
  disabled: ['A function that says whether the setting is greyed out.', 'disabled() {\n    |\n},'],
};
const ITEM = {
  id: ['A name for the computer. Each menu entry needs its own.', 'id: "|",'],
  label: ['The words people see in the menu.', 'label: "|",'],
  action: ['What happens on a click.', 'action: () => |,'],
  icon: ['A small picture next to the words, such as "Copy" or "Eye".', 'icon: "|",'],
  color: ['"danger" makes the entry red.', 'color: "danger",|'],
  disabled: ['Greys out the entry so it can’t be clicked.', 'disabled: true,|'],
};
const EVENTS = {
  MESSAGE_CREATE: ['Someone sent a message. It could be you.', 'MESSAGE_CREATE({ message }) {\n    |\n},'],
  MESSAGE_UPDATE: ['A message was edited.', 'MESSAGE_UPDATE({ message }) {\n    |\n},'],
  MESSAGE_DELETE: ['A message was deleted. You only get its ID.', 'MESSAGE_DELETE({ id, channelId }) {\n    |\n},'],
  MESSAGE_REACTION_ADD: ['Someone added a reaction to a message.', 'MESSAGE_REACTION_ADD({ messageId, emoji, userId }) {\n    |\n},'],
  MESSAGE_REACTION_REMOVE: ['Someone removed their reaction.', 'MESSAGE_REACTION_REMOVE({ messageId, emoji, userId }) {\n    |\n},'],
  TYPING_START: ['Someone started typing.', 'TYPING_START({ channelId, userId }) {\n    |\n},'],
};
const MENUS = {
  message: ['The menu for a message.', 'message(children, { message }) {\n    |\n},'],
  'user-context': ['The menu for a person.', '"user-context"(children, { user }) {\n    |\n},'],
  'channel-context': ['The menu for a channel.', '"channel-context"(children, { channel }) {\n    |\n},'],
  'guild-context': ['The menu for a server.', '"guild-context"(children, { guild }) {\n    |\n},'],
};
const MODULES = {
  '@utils/types': {
    default: ['definePlugin', 'Hands your plugin over to Cinder.', 'definePlugin({\n    |\n})'],
    OptionType: 'The kinds of settings: text, a switch, a list and more.',
  },
  '@api/Settings': { definePluginSettings: ['Creates your plugin’s settings.', 'definePluginSettings({\n    |\n})'] },
  '@utils/clipboard': {
    copyWithToast: ['Copies text and says so on the screen.', 'copyWithToast(|)'],
    copyToClipboard: ['Copies text without showing anything.', 'copyToClipboard(|)'],
  },
  '@webpack/common': {
    Menu: 'The pieces that menus are made of. You need Menu.MenuItem.',
    showToast: ['Shows a short message on the screen. It disappears on its own.', 'showToast(|)'],
    Toasts: 'The kinds of short messages, such as Toasts.Type.SUCCESS.',
    AuthenticationStore: 'Knows which account you’re using.',
    ChannelStore: 'Knows the channels you can see.',
    UserStore: 'Knows the people that Discord has shown you.',
    FluxDispatcher: 'Tells you when something happens in Discord, for as long as you ask it to.',
  },
};
// What stands behind a dot. The test looks into the practice Discord if it is really there.
const MEMBERS = {
  Menu: { MenuItem: ['One entry in a menu.', 'MenuItem({\n    |\n})'] },
  'Toasts.Type': { MESSAGE: 'A plain message.', SUCCESS: 'Something worked.', FAILURE: 'Something went wrong.' },
  Toasts: { Type: 'The kinds: SUCCESS, FAILURE and MESSAGE.' },
  AuthenticationStore: { getId: ['Gives you your own ID.', 'getId()|'] },
  ChannelStore: { getChannel: ['Gives you a channel, if you have its ID.', 'getChannel(|)'] },
  UserStore: { getUser: ['Gives you a person, if you have their ID.', 'getUser(|)'], getCurrentUser: ['Gives you your own account.', 'getCurrentUser()|'] },
  FluxDispatcher: {
    subscribe: ['Calls your function each time something happens.', 'subscribe("|", )'],
    unsubscribe: ['Stops the calls again. It needs the same function.', 'unsubscribe("|", )'],
  },
  message: {
    content: 'The text of the message.',
    author: 'Who wrote it.',
    id: 'The ID of the message.',
    channel_id: 'The ID of the channel it’s in.',
  },
  'message.author': { username: 'The unique name that nobody else has.', global_name: 'The name people see. It can be missing.', id: 'The person’s ID.' },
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
