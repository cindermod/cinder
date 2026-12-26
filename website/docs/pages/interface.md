# Things on screen

Discord's native app has no web page inside. You still write elements as in React, and Cinder draws them.

## Elements

A plugin's element is written with JSX, or with `React.createElement` in plain JavaScript. Both of these give the same button:

```tsx With JSX, in a .tsx file
import { Button } from "@components/Button";

const button = <Button onClick={() => console.log("Clicked")}>Press me</Button>;
```

```js In a user plugin
import { Button } from "@components/Button";

const button = Button({ onClick: () => console.log("Clicked"), children: "Press me" });
```

### Which tags work

- `div`, `span`, `p`, `a`, `strong`, `b` and other boxes and texts.
- `img`, with a `width` and a `height`. The picture has to be public on the web, as PNG, JPEG, GIF or BMP.
- `svg` as a small icon in one colour.
- `input` for text and `textarea`, with `value`, `placeholder` and `onChange`.

### Which styles work

Write them into `style`. There are no CSS classes, except [Margins](#components-margins-margins).

- **Layout:** `display: "flex"`, `flexDirection`, `justifyContent`, `alignItems`, `gap`, `padding`, `margin`.
- **Size and place:** `width`, `height`, `maxHeight`, `position`, `top`, `right`, `bottom`, `left`, `zIndex`, `overflow`.
- **Look:** `color`, `background`, `borderRadius`, `fontSize`, `fontWeight`, `textAlign`, `textTransform`.

A colour is written as `#rrggbb` or `rgb()`, or as one of Discord's variables such as `var(--text-muted)`.

### Clicks

Every element can have `onClick`, `onContextMenu`, `onMouseEnter` and `onMouseLeave`. Focus, selected text and keys on an element don't work yet. For keys, use [keybinds](/docs-fields#keybinds).

### More about elements {guide: Elements in Phoenix's UI}

Elements are drawn again after an event, a change of state and once a second. The plugin guide has every detail.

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

They only keep their state inside an element that Cinder draws, such as a window, a chat button or an accessory.

## Menus

Use the field [contextMenus](/docs-fields#contextmenus) with one of the names below. The first argument is the list of items, the second says what was clicked.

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

`Menu` comes from `@webpack/common`. An `id` can have 23 characters, longer ones are cut. A menu inside a menu is shown as "Parent: Child".

### Items

- **Menu.MenuItem** has `id`, `label`, `action`, and if you like `icon`, `disabled` and `color="danger"`.
- **Menu.MenuGroup** and **Menu.MenuSeparator** keep items together.
- **Menu.MenuCheckboxItem** and **Menu.MenuRadioItem** are shown as normal items in a menu you open yourself.
- **Menu.MenuControlItem** with a **Menu.MenuSliderControl** becomes three items: the value, lower and higher.

`icon` is the name of one of Discord's icons, such as `"Copy"`, `"Eye"` or `"Trash"`. An own SVG can leave the place empty.

### Taking an item out

Remove it from `children` and also name it in [hidesMenuItems](/docs-fields#hidesmenuitems). Report, Copy ID and everything about safety or blocked users always stay.

## Names of the menus {group: menus}

- `message`: a message. You get `{ message, channel }`.
- `message-actions` {stub}: Vencord’s name for the row of buttons on a message. Nothing opens it here.
- `search-result`: a message in the search results. You get `{ message, channel }`. It needs the plugin FullSearchContext.
- `user-context`: a user, in the list of members, on a picture or in private chats. You get `{ user, guildId }`.
- `user-profile-actions`: the "..." menu in a profile. You get `{ user, guildId }`.
- `channel-context`: a channel of a server. You get `{ channel, guild }`.
- `gdm-context`: a group chat. You get `{ channel }`.
- `guild-context` {on: Windows only}: the icon of a server. You get `{ guild }`. Icons of items aren't shown there.
- `dev-context`: a role in a profile. You get its `{ id }`.
- `expression-picker`: an emoji in the emoji picker. The emoji is in `target.dataset`.
- `thread-context` {stub}: Vencord’s name for the menu of a thread. Nothing opens it here.
- `stream-context` {stub}: Vencord’s name for the menu of a stream. Discord’s native app has no such menu.

## `@api/ContextMenu`

### `addContextMenuPatch(name, patch)`

The same as the field `contextMenus`, for a menu that you only sometimes change. Call it in `start()`, otherwise it isn't used.

### `removeContextMenuPatch(name, patch)`

Takes the change away again.

### `findGroupChildrenByChildId(id, children)`

Finds the group that has the item with this ID, so that you can put yours next to it. You get `null` when there is none.

```tsx
const group = findGroupChildrenByChildId("copy-text", children) ?? children;
group.push(<Menu.MenuItem id="my-item" label="My item" action={run} />);
```

### More of `@api/ContextMenu`

- `hasServerMenus`: says if plugins can add to the menu of a server on this system.
- `addGlobalContextMenuPatch` {stub}: in Vencord it changes every menu.
- `removeGlobalContextMenuPatch` {stub}: its counterpart.

## `@api/ChatButtons`

Buttons next to the message box, left of Discord's own. The field `chatBarButton` does the same.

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

The button itself. `tooltip` is the text above it, `onClick` and `onContextMenu` run for the left and right mouse button, and `children` is the icon.

### `addChatBarButton(id, render, icon)`

Adds a button while the plugin runs.

### `removeChatBarButton(id)`

Takes it away again.

### More of `@api/ChatButtons`

- `ChatBarButtonMap` {inner}: the list of all buttons.
- `_injectButtons` {stub}: Vencord’s web patches call it.

## `@utils/modal`

A modal is a window inside Discord. It closes with its own buttons or a click next to it.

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

Opens a window and returns its key. `render(props)` gives the content, and `props.onClose` closes it. `options` can have a `modalKey` of your own and `onCloseCallback`.

### `openModalWhenReady(render, options)` {on: Not on macOS}

The same for a window that opens by itself at the start. It waits until Discord has drawn something. `onSeen` runs when the user closed it, and `onUnavailable` when it couldn't be shown.

### `openModalLazy(factory, options)` {on: Not on macOS}

The same when the content still has to load. `factory` returns a promise of `render`.

### `closeModal(key)`

Closes the window with this key.

### More of `@utils/modal`

- `closeAllModals`: closes every window that plugins opened.
- `hasModalOpen(key)`: says if this window is open.
- `isModalWaiting(key)`: says if it still waits in `openModalWhenReady`.
- `ModalRoot`: the window itself. `size` says how wide it is.
- `ModalHeader`: the row at the top.
- `ModalContent`: the middle. It scrolls when it is higher than 520 pixels.
- `ModalFooter`: the row at the bottom, with the buttons on the right.
- `ModalCloseButton`: the ✕. Give it `onClick`.
- `ModalSize`: `SMALL`, `MEDIUM`, `LARGE` and `DYNAMIC`, which is as wide as its content.
- `ModalTransitionState`: Vencord’s states of the animation. It’s always `ENTERED` here.
- `Modals`: all these parts in one object, as some Vencord plugins want them.
- `ModalAPI`: the functions in one object, for the same reason.
- `openMediaModal` {stub}: use [openImageModal](/docs-imports#utils-discord-openimagemodal) for a picture.

## `@api/Notices`

A notice is the bar across the top of Discord. One is shown at a time, and the others wait.

### `showNotice`

Shows a notice with an optional button. It stays until somebody closes it, the plugin is switched off or another account signs in.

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

- `popNotice`: closes the notice that is shown.
- `NoticeColors`: the colours, for example `INFO`, `WARNING` and `DANGER`.
- `dismissNotice(notice)`: takes one notice away.
- `removeNotices(match)`: takes away every notice for which your function says `true`.
- `currentNotice`: the notice that is shown now.
- `noticesQueue`: the ones that wait.
- `nextNotice` {inner}: shows the next one. Cinder calls it for you.
- `noticeAccount` {inner}: tells the notices who signed in.
- `noticeAccountNow` {since: 1.0.1}: the account that is signed in now, for a notice that is only shown after some waiting.
- `VENCORD_NOTICE_TYPE` {inner}: Vencord’s name for this kind of notice.
- `_renderNotice` {stub}: Vencord’s web patches call it.

## `@api/Notifications`

### `showNotification`

Shows a notification: from the system while you are in another program, and a short message inside Discord otherwise. The user can change that in Cinder's settings. `onClick` only works for the one from the system.

```ts
import { showNotification } from "@api/Notifications";

showNotification({ title: "Timer", body: "Your tea is ready." });
```

### More of `@api/Notifications`

- `getNotificationLog`: the last notifications. `noPersist: true` in a notification keeps it out of this list.
- `useLogs`: the same list inside a component.
- `requestPermission`: always says yes, because Cinder needs no permission.

## `@api/Badges`

Badges in a profile. Only people with your plugin see them.

### `addProfileBadge(badge)`

Adds a badge. `iconSrc` has to be a picture on `cdn.discordapp.com`. `shouldShow({ userId, guildId })` says in which profiles it is shown.

```ts
import { addProfileBadge } from "@api/Badges";

addProfileBadge({
    description: "My friend",
    iconSrc: "https://cdn.discordapp.com/emojis/100000000000000001.png",
    shouldShow: ({ userId }) => userId === "100000000000000002"
});
```

### `removeProfileBadge(badge)`

Takes the badge away again. Use the same object as for adding it.

### More of `@api/Badges`

- `BadgePosition`: `START` or `END`, before or after the others.
- `BadgeRarity`: the colour in the list "Your badges".
- `_getBadges` {inner}: puts the badges for a profile together.
- `badgeIcon` {inner}: turns an address into what Discord needs.

## `@api/MemberListDecorators`

### `addMemberListDecorator(id, render, onlyIn)`

Shows text or an icon after a name in the list of members and in private chats. `onlyIn` can be `"guilds"` or `"dms"`.

- **In a server,** `render` gets `{ type: "guild", user, guildId, isOwner }`.
- **In private chats,** it gets `{ type: "dm", user, channel }`.

```tsx
import { addMemberListDecorator } from "@api/MemberListDecorators";

addMemberListDecorator("bots", ({ user }) => user.bot ? " (a bot)" : null);
```

### `removeMemberListDecorator(id)`

Takes it away again.

### More of `@api/MemberListDecorators`

- `decoratorsFactories` {inner}: the list of all decorators.

## `@api/ServerList`

### `addServerListElement(position, render)`

Adds an element to the column with your servers. `ServerListRenderPosition.Above` is below the Home button.

### `removeServerListElement(position, render)`

Takes it away again. Use the same function as for adding it.

### More of `@api/ServerList`

- `ServerListRenderPosition`: `Above` and `In`. Use `Above`, because an element at `In` isn’t shown yet.
- `renderAll` {stub}: Vencord’s web patches call it.

## `@api/Assets` {on: Windows only}

### `addAssetOverride(path, replacement)`

Shows another file in place of one of Discord's own pictures or animations. `replacement` is the path of another file of Discord, or `{ data }` with an SVG or JSON as text. Icons that are on screen change after a restart.

```ts
import { addAssetOverride } from "@api/Assets";

addAssetOverride("lottie/icons/Gif.json", "lottie/icons/Gift.json");
```

### `removeAssetOverride(path)`

Puts Discord's own file back. Do this in `stop()`.

### More of `@api/Assets`

- `assetOverridesSupported`: says if it works in this version of Discord.
- `assetOverridesPlatformSupported`: says if it can work on this system.

## `@api/LoadingQuotes` {on: Windows only}

### `setLoadingQuotes`

Sets the sentences that Discord shows while it connects. `id` is the name of your plugin. With `discord: true`, Discord's own sentences are shown too.

### `removeLoadingQuotes(id)`

Takes them away again.

### More of `@api/LoadingQuotes`

- `loadingQuotesSupported`: says if it works in this version of Discord.
- `loadingQuotesPlatformSupported`: says if it can work on this system.

## Components

These are Vencord's own components, drawn by Cinder. Each has its own module.

```tsx
import { Card } from "@components/Card";
import { Heading } from "@components/Heading";
import { Paragraph } from "@components/Paragraph";

const box = (
    <Card defaultPadding>
        <Heading tag="h3">A title</Heading>
        <Paragraph>And a text under it.</Paragraph>
    </Card>
);
```

## `@components/Button`

- `Button`: a button. `variant` is its colour, such as `primary`, `secondary` or `dangerPrimary`, and `size` is `small`, `medium` or `large`.
- `LinkButton`: a button that opens the address in `href`.
- `TextButton`: a button without a background.

## `@components/Card`

- `Card`: a box with a background. `variant` is `normal`, `warning`, `danger`, `success` or `brand`.

## `@components/CodeBlock`

- `CodeBlock`: a block of code, without colours. The code goes into `content`.
- `InlineCode`: a piece of code inside a sentence.

## `@components/ConfirmModal`

- `ConfirmModal` {on: Not on macOS}: a window with a question and two buttons. [confirmAction](/docs-imports#utils-discord-confirmaction) is easier.

## `@components/Divider`

- `Divider`: a thin line across.

## `@components/ErrorBoundary`

- `ErrorBoundary`: shows something else when an element fails. Use `ErrorBoundary.wrap(Component)`, because the children of the tag itself are already drawn when it runs.
- `default`: the same.

## `@components/ErrorCard`

- `ErrorCard`: a red `Card`.

## `@components/Flex`

- `Flex`: puts its children next to each other. `gap` is the space between them, and `flexDirection` can be `"column"`.

## `@components/FormSwitch`

- `FormSwitch`: a switch with a `title` and a `description`. It takes `value` and `onChange`.

## `@components/Grid`

- `Grid`: puts its children into rows, with as many in each row as `columns` says.

## `@components/Heading`

- `Heading`: a title. `tag` goes from `h1` to `h6`.

## `@components/Link`

- `Link`: a link that opens in the browser, or in Discord when it leads there.

## `@components/Paragraph`

- `Paragraph`: a small text.

## `@components/PhoenixIcon`

- `PhoenixIcon`: one of Discord's own icons, by `name`, with a `color` and a `size`. It also works where only text is shown.

## `@components/Span`

- `Span`: a small text inside a line.

## `@components/Switch`

- `Switch`: only the switch. It takes `checked`, `onChange` and `disabled`.

## `@components/Text`

- `Text`: a text with a `size` from `xxs` to `xxl` and a `weight` such as `medium` or `bold`.
- `BaseText`: the same.
- `TextSizes`: how many pixels each size has.
- `TextWeights`: how bold each weight is.

## `@components/TooltipContainer`

- `TooltipContainer`: shows `text` when the mouse is over its children.

## `@components/UserLook` {since: 1.0.1}

Shows a person as Discord does. Both elements take a `user`, from [fetchUserLook](/docs-imports#webpack-common-fetchuserlook) or a store, and load nothing but the pictures.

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

- `UserAvatar`: the avatar with its decoration, `size` pixels wide. Until the picture is there, you see a letter, or your own `fallback`. `decoration={false}` leaves the decoration out.
- `StyledName`: the name in the colours its owner chose, or as plain text without any. `name` shows another text in the same look. Give it a `fontSize`, because without one it can be 16.
- `nameColors(displayNameStyles)`: only the colours, as a list of numbers. It's empty if there are none.

On Windows, avatars, decorations and names can move as they do in Discord. On macOS and Linux, and where Cinder doesn't know Discord's own elements yet, they stand still, and names have colours but no fonts or effects.

## `@components/margins`

- `Margins`: names of distances, for `className`, for example `Margins.top8`. The numbers are 8, 16 and 20.
- `generateMarginCss` {stub}: there is no CSS.

## Themes

A plugin can't bring CSS. A theme is a file of its own that changes Discord's colours, and people [switch it on](/install#themes) in Cinder settings. The [guide for themes](https://github.com/cindermod/cinder/blob/main/docs/themes.md) shows how to write one.

For the colours of your own elements, use Discord's variables such as `var(--text-default)`. They follow the theme.
