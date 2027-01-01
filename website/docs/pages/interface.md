# Things on screen

Discord's native app has no web page inside. You still write elements like you would in React, and Cinder draws them.

## Elements

You can write a plugin's elements with JSX, or with `React.createElement` in plain JavaScript. Both of these examples make the same button:

```tsx With JSX, in a .tsx file
import { Button } from "@components/Button";

const button = <Button onClick={() => console.log("Clicked")}>Press me</Button>;
```

```js In a user plugin
import { Button } from "@components/Button";

const button = Button({ onClick: () => console.log("Clicked"), children: "Press me" });
```

### Which tags work

- `div`, `span`, `p`, `a`, `strong`, `b` and other tags for boxes and text.
- `img`, with a `width` and a `height`. The picture has to be publicly available on the web as a PNG, JPEG, GIF or BMP.
- `svg` as a small icon in one colour.
- `input` for text and `textarea`, with `value`, `placeholder` and `onChange`.

### Which styles work

Put them in `style`. There are no CSS classes, except [Margins](#components-margins-margins).

- **Layout:** `display: "flex"`, `flexDirection`, `justifyContent`, `alignItems`, `gap`, `padding`, `margin`.
- **Size and position:** `width`, `height`, `maxHeight`, `position`, `top`, `right`, `bottom`, `left`, `zIndex`, `overflow`.
- **Look:** `color`, `background`, `borderRadius`, `fontSize`, `fontWeight`, `textAlign`, `textTransform`.

Write a colour as `#rrggbb` or `rgb()`, or use one of Discord's variables such as `var(--text-muted)`.

### Clicks

Every element can have `onClick`, `onContextMenu`, `onMouseEnter` and `onMouseLeave`. Focus, text selection and key presses on an element don't work yet. For keys, use [keybinds](/docs-fields#keybinds).

### More about elements {guide: Elements in Phoenix's UI}

Elements are redrawn after an event, after a state change and once a second. The plugin guide has every detail.

## Hooks

`useState`, `useEffect`, `useRef`, `useMemo`, `useCallback` and `useReducer` work as in React. Import them from [@webpack/common](/docs-imports#webpack-common).

```tsx
import { Button } from "@components/Button";
import { useState } from "@webpack/common";

function Counter() {
    const [count, setCount] = useState(0);
    return <Button onClick={() => setCount(count + 1)}>Clicked {count} times</Button>;
}
```

They only keep their state inside an element Cinder draws, such as a window, a chat button or an accessory.

## Menus

Use the field [contextMenus](/docs-fields#contextmenus) with one of the names below. The first argument is the list of items, and the second tells you what was clicked.

```tsx
contextMenus: {
    "user-context"(children, { user }) {
        children.push(
            <Menu.MenuItem id="my-name" label="Copy name"
                action={() => copyWithToast(user.username)} />
        );
    }
}
```

`Menu` comes from `@webpack/common`. An `id` can have up to 23 characters, and longer ones are cut off. A menu inside a menu is shown as "Parent: Child".

### Items

- **Menu.MenuItem** has `id`, `label` and `action`. `icon`, `disabled` and `color="danger"` are optional.
- **Menu.MenuGroup** and **Menu.MenuSeparator** keep items together.
- **Menu.MenuCheckboxItem** and **Menu.MenuRadioItem** are shown as normal items in a menu you open yourself.
- **Menu.MenuControlItem** with a **Menu.MenuSliderControl** becomes three items: the value, lower and higher.

`icon` is the name of one of Discord's icons, such as `"Copy"`, `"Eye"` or `"Trash"`. If you use your own SVG, the icon may not appear.

### Taking an item out

Remove it from `children` and list it in [hidesMenuItems](/docs-fields#hidesmenuitems). Report, Copy ID and everything about safety or blocked users always stay.

## Names of the menus {group: menus}

- `message`: a message. You get `{ message, channel }`.
- `message-actions` {stub}: Vencord’s name for the row of buttons on a message. It’s never opened here.
- `search-result`: a message in the search results. You get `{ message, channel }`. It needs the FullSearchContext plugin.
- `user-context`: a user in the member list, on an avatar or in private chats. You get `{ user, guildId, channel }`. The `channel` is your private chat with them or, in a server and from version 1.1.0, the channel you're looking at.
- `user-profile-actions`: the "..." menu in a profile. You get `{ user, guildId }`.
- `channel-context`: a channel in a server. You get `{ channel, guild }`.
- `gdm-context`: a group chat. You get `{ channel }`.
- `guild-context` {on: Windows only}: the icon of a server. You get `{ guild }`. Icons of items aren't shown there.
- `dev-context`: a role in a profile. You get its `{ id }`.
- `expression-picker`: an emoji in the emoji picker. The emoji is in `target.dataset`.
- `thread-context` {stub}: Vencord’s name for the menu of a thread. It’s never opened here.
- `stream-context` {stub}: Vencord’s name for the menu of a stream. Discord’s native app has no such menu.

## `@api/ContextMenu`

### `addContextMenuPatch(name, patch)`

The same as the `contextMenus` field, for a menu you only change some of the time. Call it in `start()`, or it won't be used.

### `removeContextMenuPatch(name, patch)`

Removes the change.

### `findGroupChildrenByChildId(id, children)`

Finds the group that has the item with this ID, so you can put yours next to it. You get `null` if there isn't one.

```tsx
const group = findGroupChildrenByChildId("copy-text", children) ?? children;
group.push(<Menu.MenuItem id="my-item" label="My item" action={run} />);
```

Next to its neighbours is only possible in a message's menu. In the others your item comes at the end, and these IDs are found:

- a person: `user-profile`, `mention`, and in a private chat `call` and `close-dm`
- a group: `mark-channel-read`, `leave-channel`
- a channel {since: 1.2.0}: `mark-channel-read`, `mute-channel`, `channel-notifications`, `edit-channel`
- a category {since: 1.2.0}: `mark-channel-read`, `edit-category`
- a server {since: 1.2.0}: `privacy`

### More of `@api/ContextMenu`

- `hasServerMenus`: tells you whether plugins can add to a server's menu on this system.
- `addGlobalContextMenuPatch` {stub}: in Vencord it changes every menu.
- `removeGlobalContextMenuPatch` {stub}: its counterpart.

## `@api/ChatButtons`

Buttons next to the message box, to the left of Discord's own. The `chatBarButton` field does the same.

```tsx
chatBarButton: {
    icon: () => <PhoenixIcon name="Clock" />,
    render: ({ channel, isEmpty }) => (
        <ChatBarButton tooltip="What time is it?" onClick={() => showToast(new Date().toString())}>
            <PhoenixIcon name="Clock" size={20} />
        </ChatBarButton>
    )
}
```

### `ChatBarButton`

The button itself. `tooltip` is the text above it, and `children` is the icon. `onClick` runs on a left-click and `onContextMenu` on a right-click.

### `addChatBarButton(id, render, icon)`

Adds a button while the plugin runs.

### `removeChatBarButton(id)`

Removes it.

### More of `@api/ChatButtons`

- `ChatBarButtonMap` {inner}: the list of all buttons.
- `_injectButtons` {stub}: Vencord’s web patches call it.

## `@api/HeaderBar` {on: Windows only}

Buttons at the top of a channel, to the left of Discord's own. The `headerBarButton` field does the same.

```tsx
const ClockIcon = () => <PhoenixIcon name="Clock" size={20} />;

headerBarButton: {
    icon: ClockIcon,
    render: ({ channel }) => (
        <ChannelToolbarButton tooltip="Which channel is this?" icon={ClockIcon} onClick={() => showToast(channel.name)} />
    )
}
```

`render` gets the open channel. Return `null` for a channel that gets no button. A button with a higher `priority` stands further left.

### `ChannelToolbarButton`

The button itself. `tooltip` is the text under it, and `icon` is its icon.

`selected` draws it as switched on. `onClick` runs on a left-click and `onContextMenu` on a right-click.

### `HeaderBarButton` {since: 1.2.0}

The same button for plugins from Equicord, where it's in the title bar. In Cinder it's at the top of the channel too. `iconSize` is the size of its icon, and with `tooltip={null}` it has no text.

### `addChannelToolbarButton(id, render, priority)`

Adds a button while the plugin runs.

### `removeChannelToolbarButton(id)`

Removes it.

### `channelToolbarWorks()`

Tells you whether Cinder can draw these buttons here. If not, use a button next to the message box or a menu.

### More of `@api/HeaderBar`

- `ChannelToolbarButtonMap` {inner}: the list of all buttons.

## `@api/MessagePopover` {on: Windows only}

Buttons in the bar that comes up over a message under the mouse, after the quick reactions. The `messagePopoverButton` field does the same.

```tsx
const ClockIcon = () => <PhoenixIcon name="Clock" size={20} />;

messagePopoverButton: {
    icon: ClockIcon,
    render: message => ({
        label: "When was this?",
        icon: ClockIcon,
        onClick: () => showToast(new Date(message.timestamp).toString())
    })
}
```

`render` gets the message and returns the button: `label` is the text above it, `onClick` runs on a left-click and `onContextMenu` on a right-click. Return `null` for a message that gets no button.

### `addMessagePopoverButton(id, render, icon)`

Adds a button while the plugin runs.

### `removeMessagePopoverButton(id)`

Removes it.

### `messagePopoverWorks()`

Tells you whether Cinder can draw these buttons here. If not, offer the same in the message’s menu.

### More of `@api/MessagePopover`

- `MessagePopoverButtonMap` {inner}: the list of all buttons.
- `_buildPopoverElements` {inner}: the buttons for one message.

## `@utils/modal`

A modal is a window inside Discord. It closes with its own buttons or when you click outside it.

```tsx
import { Button } from "@components/Button";
import { ModalCloseButton, ModalContent, ModalFooter, ModalHeader, ModalRoot, ModalSize, openModal } from "@utils/modal";

openModal(props => (
    <ModalRoot {...props} size={ModalSize.SMALL}>
        <ModalHeader>
            <strong>Hello</strong>
            <ModalCloseButton onClick={props.onClose} />
        </ModalHeader>
        <ModalContent>This is my window.</ModalContent>
        <ModalFooter>
            <Button onClick={props.onClose}>OK</Button>
        </ModalFooter>
    </ModalRoot>
));
```

### `openModal(render, options)` {on: Not on macOS}

Opens a window and returns its key. `render(props)` returns the content, and `props.onClose` closes the window. `options` can include your own `modalKey` and an `onCloseCallback`.

### `openModalWhenReady(render, options)` {on: Not on macOS}

The same for a window that opens on its own at startup. It waits until Discord has drawn something. `onSeen` runs when the user closes it, and `onUnavailable` runs if it couldn't be shown.

### `openModalLazy(factory, options)` {on: Not on macOS}

The same for when the content still has to load. `factory` returns a promise of `render`.

### `closeModal(key)`

Closes the window with this key.

### More of `@utils/modal`

- `closeAllModals`: closes every window opened by plugins.
- `hasModalOpen(key)`: tells you whether this window is open.
- `isModalWaiting(key)`: tells you whether it's still waiting in `openModalWhenReady`.
- `ModalRoot`: the window itself. `size` sets its width.
- `ModalHeader`: the row at the top.
- `ModalContent`: the middle. It scrolls when it's taller than 520 pixels.
- `ModalFooter`: the row at the bottom, with the buttons on the right.
- `ModalCloseButton`: the ✕. Give it `onClick`.
- `ModalSize`: `SMALL`, `MEDIUM`, `LARGE` and `DYNAMIC`, which is as wide as its content.
- `ModalTransitionState`: Vencord’s animation states. It’s always `ENTERED` here.
- `Modals`: all these parts in one object, because some Vencord plugins expect it.
- `ModalAPI`: the functions in one object, for the same reason.
- `openMediaModal` {stub}: use [openImageModal](/docs-imports#utils-discord-openimagemodal) for a picture.

## `@api/Notices`

A notice is the bar across the top of Discord. One is shown at a time, and the others wait.

### `showNotice`

Shows a notice with an optional button. It stays until someone closes it, the plugin is turned off or a different account signs in.

```ts
import { NoticeColors, showNotice } from "@api/Notices";

showNotice({
    message: "There is something new.",
    color: NoticeColors.INFO,
    buttonText: "Show me",
    callback: ({ dismiss }) => dismiss()
});
```

### More of `@api/Notices`

- `popNotice`: closes the current notice.
- `NoticeColors`: the colours, for example `INFO`, `WARNING` and `DANGER`.
- `dismissNotice(notice)`: removes one notice.
- `removeNotices(match)`: removes every notice for which your function returns `true`.
- `currentNotice`: the notice that is currently shown.
- `noticesQueue`: the notices that are waiting.
- `nextNotice` {inner}: shows the next one. Cinder calls it for you.
- `noticeAccount` {inner}: tells the notices who signed in.
- `noticeAccountNow` {since: 1.0.1}: the account that is currently signed in, for a notice that is only shown after a while.
- `VENCORD_NOTICE_TYPE` {inner}: Vencord’s name for this kind of notice.
- `_renderNotice` {stub}: Vencord’s web patches call it.

## `@api/Notifications`

### `showNotification`

Shows a system notification while you're in another program, and a short message inside Discord otherwise. The user can change that in Cinder's settings. `onClick` only works for system notifications.

```ts
import { showNotification } from "@api/Notifications";

showNotification({ title: "Timer", body: "Your tea is ready." });
```

### More of `@api/Notifications`

- `getNotificationLog`: the most recent notifications. `noPersist: true` in a notification keeps it out of this list.
- `useLogs`: the same list inside a component.
- `requestPermission`: always says yes, because Cinder doesn't need permission.

## `@api/Badges`

Badges in a profile. Only people with your plugin see them.

### `addProfileBadge(badge)`

Adds a badge. `iconSrc` has to be a picture on `cdn.discordapp.com`. `shouldShow({ userId, guildId })` decides which profiles it's shown in.

```ts
import { addProfileBadge } from "@api/Badges";

addProfileBadge({
    description: "My friend",
    iconSrc: "https://cdn.discordapp.com/emojis/100000000000000001.png",
    shouldShow: ({ userId }) => userId === "100000000000000002"
});
```

### `removeProfileBadge(badge)`

Removes the badge. Use the same object you added.

### More of `@api/Badges`

- `BadgePosition`: `START` or `END`, before or after the others.
- `BadgeRarity`: the colour in the list "Your badges".
- `_getBadges` {inner}: collects the badges for a profile.
- `badgeIcon` {inner}: turns an address into what Discord needs.

## `@api/MemberListDecorators`

### `addMemberListDecorator(id, render, onlyIn)`

Shows text or an icon after a name in the member list and in private chats. `onlyIn` can be `"guilds"` or `"dms"`.

- **In a server,** `render` gets `{ type: "guild", user, guildId, isOwner }`.
- **In private chats,** it gets `{ type: "dm", user, channel }`.

```tsx
import { addMemberListDecorator } from "@api/MemberListDecorators";

addMemberListDecorator("bots", ({ user }) => user.bot ? " (a bot)" : null);
```

### `removeMemberListDecorator(id)`

Removes it.

### More of `@api/MemberListDecorators`

- `decoratorsFactories` {inner}: the list of all decorators.

## `@api/ServerList`

### `addServerListElement(position, render)`

Adds an element to the column with your servers. `ServerListRenderPosition.Above` is below the Home button.

### `removeServerListElement(position, render)`

Removes it. Use the same function you added.

### More of `@api/ServerList`

- `ServerListRenderPosition`: `Above` and `In`. Use `Above`, because an element at `In` isn’t shown yet.
- `renderAll` {stub}: Vencord’s web patches call it.

## `@api/Assets` {on: Windows only}

### `addAssetOverride(path, replacement)`

Shows a different file instead of one of Discord's own pictures or animations. `replacement` is the path of another Discord file, or `{ data }` with an SVG or JSON as text. Icons that are on screen change after a restart.

```ts
import { addAssetOverride } from "@api/Assets";

addAssetOverride("lottie/icons/Gif.json", "lottie/icons/Gift.json");
```

### `removeAssetOverride(path)`

Puts Discord's own file back. Do this in `stop()`.

### More of `@api/Assets`

- `assetOverridesSupported`: tells you whether it works in this version of Discord.
- `assetOverridesPlatformSupported`: tells you whether it can work on this system.

## `@api/LoadingQuotes` {on: Windows only}

### `setLoadingQuotes`

Sets the sentences that Discord shows while it connects. `id` is the name of your plugin. With `discord: true`, Discord's own sentences are shown too.

### `removeLoadingQuotes(id)`

Removes them.

### More of `@api/LoadingQuotes`

- `loadingQuotesSupported`: tells you whether it works in this version of Discord.
- `loadingQuotesPlatformSupported`: tells you whether it can work on this system.

## Components

These are Vencord's own components, drawn by Cinder. Each has its own module.

```tsx
import { Card } from "@components/Card";
import { Heading } from "@components/Heading";
import { Paragraph } from "@components/Paragraph";

const box = (
    <Card defaultPadding>
        <Heading tag="h3">A title</Heading>
        <Paragraph>And some text below it.</Paragraph>
    </Card>
);
```

## `@components/Button`

- `Button`: a button. `variant` is its colour, such as `primary`, `secondary` or `dangerPrimary`, and `size` is `small`, `medium` or `large`.
- `LinkButton`: a button that opens the address in `href`.
- `TextButton`: a button without a background.

## `@components/Card`

- `Card`: a box with a background. `variant` is `normal`, `warning`, `danger`, `success` or `brand`.

## `@components/CheckedTextInput` {since: 1.2.0}

- `CheckedTextInput`: a field for text that says what is wrong. `validate` gives `true` or a text, and `onChange` only runs if it was `true`.

## `@components/CodeBlock`

- `CodeBlock`: a block of code, without colours. The code goes in `content`.
- `InlineCode`: a piece of code inside a sentence.

## `@components/ConfirmModal`

- `ConfirmModal` {on: Not on macOS}: a window with a question and two buttons. [confirmAction](/docs-imports#utils-discord-confirmaction) is easier.

## `@components/Divider`

- `Divider`: a thin line across.

## `@components/ErrorBoundary`

- `ErrorBoundary`: shows something else when an element fails. Use `ErrorBoundary.wrap(Component)`, because the tag's own children are already drawn when it runs.
- `default`: the same.

## `@components/ErrorCard`

- `ErrorCard`: a red `Card`.

## `@components/ExpandableCard` {since: 1.2.0}

- `ExpandableSection`: a card that opens with a click. Its children always show, and `renderContent` draws what is inside.

## `@components/Flex`

- `Flex`: puts its children next to each other. `gap` is the space between them, and `flexDirection` can be `"column"`.

## `@components/FormSwitch`

- `FormSwitch`: a switch with a `title` and a `description`. It takes `value` and `onChange`.

## `@components/Grid`

- `Grid`: arranges its children in rows. `columns` sets how many go in each row.

## `@components/Heading`

- `Heading`: a title. `tag` goes from `h1` to `h6`.
- `HeadingPrimary` {since: 1.2.0}: a `Heading` with `h2`.
- `HeadingSecondary` {since: 1.2.0}: a `Heading` with `h3`.
- `HeadingTertiary` {since: 1.2.0}: a `Heading` with `h4`.

## `@components/Icons` {since: 1.2.0}

Vencord's icons, as in `<CopyIcon width={16} height={16} color="var(--text-muted)" />`. They are 24 pixels wide and take the colour of the text around them. In a menu, you see the icon of Discord's own that comes closest.

- `BackupRestoreIcon`, `ClockIcon`, `CloudDownloadIcon`, `CloudIcon`, `CloudUploadIcon`, `CogWheel`, `CopyIcon`, `CopyIdIcon`, `DeleteIcon`, `DownArrow`, `EyeIcon`, `FolderIcon`, `GithubIcon`, `HistoryIcon`, `ImageIcon`, `ImageInvisible`, `ImageVisible`, `InfoIcon`, `LinkIcon`, `LogIcon`, `MainSettingsIcon`, `Microphone`, `NoEntrySignIcon`, `NotesIcon`, `OpenExternalIcon`, `OwnerCrownIcon`, `PaintbrushIcon`, `PatchHelperIcon`, `PencilIcon`, `PlaceholderIcon`, `PluginsIcon`, `PlusIcon`, `ReplyIcon`, `RestartIcon`, `RightArrow`, `SafetyIcon`, `ScreenshareIcon`, `SearchIcon`, `StarFilled`, `StarOutlined`, `TopRightArrow`, `UpArrowIcon`, `UpdaterIcon`, `UploadIcon`, `VesktopSettingsIcon`, `WebsiteIcon`: Vencord's.
- `AtIcon`, `AttachmentIcon`, `BookCheckIcon`, `BookmarkIcon`, `CheckmarkLargeBoldIcon`, `ChevronSmallDownIcon`, `ChevronSmallLeftIcon`, `ChevronSmallRightIcon`, `ChevronSmallUpIcon`, `ColorPaletteIcon`, `DoubleCheckmarkIcon`, `EyeSlashIcon`, `FireIcon`, `GifIcon`, `HeadphonesIcon`, `LogsIcon`, `MagnifyingGlassIcon`, `PinIcon`, `QrCodeIcon`, `RemixIcon`, `ResetIcon`, `RobotIcon`, `ShieldIcon`, `StickerIcon`, `TextIcon`, `TrashIcon`, `UserIcon`, `VideoIcon`, `WarningIcon`, `WindowTopOutlineIcon`, `XLargeBoldIcon`, `XSmallIcon`: from Equicord, a fork of Vencord.
- `DiscordIconSizes`: how many pixels each size has.

## `@api/Styles` {since: 1.2.0}

Vencord turns a plugin's style sheets on and off with this. Cinder can't use them, because there is no web page, so nothing here changes anything. Use the `style` of an [element](#which-styles-work).

- `enableStyle(name)`, `disableStyle(name)`, `toggleStyle(name)` {stub}: always `false`.
- `isStyleEnabled(name)` {stub}: always `false`.
- `setStyleClassNames(name, classNames)` {stub}: for class names in a style sheet.
- `managedStyleRootNode` {stub}: where Vencord puts them.
- `classNameFactory(prefix)`: the same as in [@utils/css](/docs-imports#utils-css).

## `@components/Link`

- `Link`: a link that opens in the browser, or in Discord if it leads there.

## `@components/List` {since: 1.2.0}

- `UnorderedList`, `OrderedList`: a list with dots or with numbers. Each child is one line.

## `@components/Notice` {since: 1.2.0}

- `Notice`: a coloured box with an icon and a text. `variant` is `info`, `warning`, `danger` or `positive`, and `action` stands at the right. It's from Equicord.
- `NoticeVariants`: the names of the colours.

## `@components/Paragraph`

- `Paragraph`: small text.

## `@components/PhoenixIcon`

- `PhoenixIcon`: one of Discord's own icons, by `name`, with a `color` and a `size`. It also works where only text is shown.

## `@components/Span`

- `Span`: small text inside a line.

## `@components/Switch`

- `Switch`: only the switch. It takes `checked`, `onChange` and `disabled`.

## `@components/Text`

- `Text`: text with a `size` from `xxs` to `xxl` and a `weight` such as `medium` or `bold`.
- `BaseText`: the same.
- `TextSizes`: how many pixels each size has.
- `TextWeights`: how bold each weight is.

## `@components/TooltipContainer`

- `TooltipContainer`: shows `text` when the mouse is over its children.

## `@components/UserLook` {since: 1.0.1}

Shows a person the way Discord does. Both elements take a `user` from [fetchUserLook](/docs-imports#webpack-common-fetchuserlook) or a store, and only load the pictures.

```tsx
import { StyledName, UserAvatar } from "@components/UserLook";
import { UserStore } from "@webpack/common";

const user = UserStore.getCurrentUser();
const me = (
    <div>
        <UserAvatar user={user} size={40} />
        <StyledName user={user} style={{ fontSize: 16 }} />
    </div>
);
```

- `UserAvatar`: the avatar with its decoration, `size` pixels wide. Until the picture has loaded, you see a letter or your own `fallback`. `decoration={false}` leaves the decoration out.
- `StyledName`: the name in the colours its owner chose, or as plain text if they didn't choose any. `name` shows different text in the same style. Give it a `fontSize`, because without one it can be 16.
- `nameColors(displayNameStyles)`: only the colours, as a list of numbers. It's empty if there are none.

On Windows, avatars, decorations and names can move as they do in Discord. On macOS and Linux, and where Cinder doesn't know Discord's own elements yet, they don't move, and names have colours but no fonts or effects.

## `@components/margins`

- `Margins`: spacing names for `className`, for example `Margins.top8`. The numbers are 8, 16 and 20.
- `generateMarginCss` {stub}: there is no CSS.

## Themes

A plugin can't include CSS. A theme is a separate file that changes Discord's colours, and people [turn it on](/install#themes) in Cinder settings. The [guide for themes](https://github.com/cindermod/cinder/blob/main/docs/themes.md) shows how to write one.

For the colours of your own elements, use Discord's variables such as `var(--text-default)`. They follow the theme.
