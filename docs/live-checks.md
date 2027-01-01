# Live checks still to do

Plugins whose rows in `PROGRESS.md` or `docs/plugin-status.md` still say they were not checked
live. Each list is what to do in Phoenix with Cinder (Windows) and what should happen. Once a
plugin passes, drop it here and change its rows to "checked live". Plugins with an open PR keep
their live check in the PR.

Use accounts whose owners agreed to the test, and a private test server. Write down the settings you
change and put them back afterwards. Do each step with the plugin off first, so you know what Discord
does by itself. For loud sounds (VolumeBooster, NotificationVolume), mute the speakers and compare
recordings instead of listening. Note pass, fail or blocked for each check, with the Cinder commit and
the Discord build. Leave out names, messages and raw logs.

Most need another account to test with: "the other account" below.

## NoOnboardingDelay (stock: nothing to check in Cinder)

Marked stock from the 2.0.101989 code (docs/plugin-status.md): Phoenix's onboarding cover waits
only for the onboarding data. To confirm it, join a server that has onboarding (or rejoin one):
- the cover ("Welcome to ...", "Let's customize your experience") should move on as soon as the
  subtitle replaces the spinner, with no fixed 3 s wait as on the web client.
- If it does wait a fixed time, the row goes back to todo with what was seen.

## FriendInvites
Phoenix's command picker does not list these: type them in full and send.
1. `/create friend invite`: a message only you see: `discord.gg/<code> · Expires: <when> ·
   Max uses: ...`. Open the link from the other account: it offers to add you as a friend.
2. `/view friend invites`: lists the invite from step 1 (link, expiry, "Times used: 1/..." after
   the other account opened it).
3. `/revoke friend invites`: "All friend invites have been revoked." `/view friend invites` then
   says "You have no active friend invites!", and the link from step 1 no longer works.

## NoProfileThemes
Passed on Windows (2.0.102170): a themed profile opened from the member list, with the plugin off and on. Left:
1. A person who has set another theme for a server: open their profile there, freshly loaded. Neither theme shows.
2. Your own profile, if you have a theme: unchanged.

## NewGuildSettings (show all channels)

Changes settings of the account: only on an account whose owner agreed.
1. Join a community server that shows only some of its channels to new members. After a few seconds all
   channels are in the list, and "Show All Channels" in the server's menu is ticked.
2. Untick it: it stays unticked, also after a restart.
3. "Apply NewGuildSettings" in the server's menu ticks it again.
4. A server that is no community, and one with the plugin's setting off: nothing but the notification
   settings changes. The log has no "could not show all channels".

## AccountPanelServerProfile
Windows, 2.0.101989. In a server, then in a DM. The account row is the line bottom left with your avatar,
name, status and the mute, deafen and settings buttons.
1. Plugin on: right-click your name. A menu with "View Server Profile" opens at the mouse, and it opens
   your profile in that server. In a DM the item is there but disabled.
2. The row sits exactly where it does with the plugin off, and so does the channel list above it.
3. At 100 %, 125 % and 150 % Windows scaling, each of these does the same as with the plugin off:
   - a left click on the avatar or the name opens the account popout, and its status menu works;
   - a left click on mute, deafen and settings, and Tab and Enter on them;
   - a middle click opens no menu.
   A right-click anywhere on the row, its top edge too, opens the plugin's menu.
4. In a voice channel, the panel with the channel's name, disconnect and the camera and screen buttons
   shows above the row. Right: a right-click on the row opens the menu, on that panel it opens none,
   and all the panel's buttons work with a left click. Wrong: the menu opens from the panel, a button
   there does nothing, or the row no longer opens the menu. Leave the call: as in step 1.
5. With SpotifyControls on and a song playing: its player and the menu both work.
6. Under an open modal or popout: no menu. Plugin off: no menu, without a restart.
7. With the plugin back on, switch accounts. While Cinder cannot tell which account is active, neither the
   account panel nor the profile menu should offer View Server Profile. Once the new account is confirmed,
   try both menus in a server. Each should open that account's profile for the current server.
8. If the menu stays open through a sign-out or switching the plugin off and on, its old item
   should do nothing. Open the menu again to see the current profile.
The log has `ui: right-click layer over the account panel's row is in (64 px)` once, when the panel is
first drawn with the plugin on, and no `right-click layer failed`.

## IrcColors
**Not fully tested.** In the Windows Sandbox test builds it colours the names above messages. Its settings
(steps 2 to 5) and steps 6 to 8 have no recorded result.

Windows, 2.0.101989 or 2.0.102170. In the test server, with messages from both test accounts, one with a role colour.
1. Plugin on: every name above a message has its own colour, the same in every channel and after a
   restart. A user's colour is the same as with Vencord (same seed).
2. "Apply colors only to users who don't have a predefined color": the role colour is back, the others keep theirs.
3. "Apply Color Only In DMs": Discord's colours in the server, the plugin's in a DM.
4. Another seed: other colours, within a few seconds.
5. Lightness 10 on the dark theme and 90 on the light theme: the names can still be read.
6. A name with a gradient role keeps its gradient. Nothing crashes while scrolling a long channel fast.
7. With ShowMeYourName on as well: its name, in the plugin's colour.
8. Plugin off: Discord's colours again.
9. The member list: the same colour as above that person's messages, also for somebody offline; "Replace role
   colors in the member list" off: Discord's colours, within a few seconds.
The log has `header: author name of <id> coloured`.

## RevealAllSpoilers
Passed in a Windows Sandbox test build (0.67.13, `5f30fca5`): steps 1, 2 and 4, 5 with nothing left open, and
the double click in 7. Not tried: 3, 6 and 8. Needs a patch map with `spoiler_is_open`, else it stays off.

Windows, 2.0.101989, 2.0.102170, 2.0.102335 or 2.0.102344. A test channel with messages with 0, 1 and 3 text spoilers, one with a spoiler over
several lines, one with a spoiler in an embed, and an image marked as spoiler.
1. Plugin on, Ctrl+click on the message with 3: all three open at once, no other message changes.
2. Ctrl+Shift+click: the text spoilers of the channel's last 100 to 500 messages open (as many as Cinder keeps),
   and those of the clicked message, also when it is older. The image stays hidden.
3. Message menu on one that is still closed: "Reveal Spoilers" opens it. The item is missing on open
   ones and on messages without a spoiler.
4. A plain click on a closed spoiler opens only that one, as before.
5. Open another channel and come back: only the ones opened by a plain click may still be open.
6. Rows keep the right height, scrolling a long channel stays smooth.
7. With MessageClickActions on: double-click still edits or replies, Ctrl+click does not.
8. Plugin off: the ones it opened are hidden again, Ctrl+click does nothing.
The log has `spoilers: hook MH_OK`.

## StickerPaste
Windows, 2.0.101989, 2.0.102170, 2.0.102335 or 2.0.102344. In a server or DM only the test accounts read, with a sticker you may use.
1. Plugin off, message box empty: pick a sticker in the sticker picker. It is sent at once.
2. Plugin on, message box empty: pick one. It shows above the message box and nothing is sent. Enter
   sends it; pick another and its X takes it away again.
3. Plugin on, with text in the box: the same, and the text stays.
4. Plugin on: type `:` and a sticker's name and pick it in the list, and pick one from the
   suggestions while typing: both as with the plugin off.
5. Plugin on, a sticker you can't use: as with the plugin off.
The log has `picked stickers hook: MH_OK` at startup and `a picked sticker goes in the message box`.

## SecretRingToneEnabler
Windows, 2.0.101989, 2.0.102170, 2.0.102335 or 2.0.102344. Needs the other account, to call you. Outside Discord's Halloween and winter
ringtone events (those rings win). Restart before each step: Phoenix keeps its pick until then.
1. Plugin off: the other account calls, the normal ring plays.
2. Plugin on: one of the two secret rings plays (the beat one or Snow Halation). A second call in the
   same session plays the same one. After a few restarts, both have been heard.
3. "Only play the Snow Halation Theme" on: Snow Halation, every restart (try three).
4. Plugin off again: the normal ring.
The log has `the ring is always a secret one` (or `always Snow Halation`) at startup.

## VoiceChatDoubleClick
**Not fully tested.** Passed in the Windows Sandbox (#284). Nobody tried Narrator (step 6) yet.

Windows, 2.0.101989, 2.0.102170, 2.0.102335 or 2.0.102344. In the test server, with a voice, a stage and a text channel; nobody else in them.
1. Plugin off: one click on the voice channel joins. Leave it again.
2. Plugin on: one click does nothing, also after waiting a second and clicking once more. Two quick
   clicks join. The same for the stage channel.
3. While in that voice channel: one click opens its view, as with the plugin off.
4. One click on a text channel opens it, two quick ones do nothing special.
5. One click on voice channel A, then at once one on B: neither joins.
6. Keyboard: move the focus to the voice channel (Tab, arrows) and press Enter: it joins at once. With
   Narrator, its own click (Caps Lock + Enter) joins at once too.
7. The row's buttons (chat, invite, settings) work with one click.
The log has `channel click: hook MH_OK` at startup and `channel click: prevented by a plugin (click 1)`.

## NotificationVolume
Windows, 2.0.101989, 2.0.102170, 2.0.102335 or 2.0.102344. Needs the other account, for a call. Same system volume throughout.
1. Plugin on at 100: a message notification, the mute sound, the other account's incoming call ring and the
   alt joining and leaving the call are as loud as with the plugin off.
2. At 50, each of them is clearly quieter. Write down each one: the ring has a hook of its own.
   With a recording: the peak at 50 is half of the one at 100, at 25 a quarter, for the ring too.
3. At 0, each of them is silent, and the ring still shows and can be answered.
4. In the call at 0: the other account's voice, a soundboard sound and Go Live audio are as loud as before.
5. Change the slider during a call: the next join or leave uses the new volume.
6. Plugin off: everything as in step 1.
The log has `NotificationVolume: hook MH_OK` and `NotificationVolume: ring hook MH_OK` at startup.

## DisableCallIdle
Windows.
1. Plugin off: start a DM call, let the other account leave, and stay alone in it without touching
   anything. Note when Discord ends the call (about 3 minutes).
2. Plugin on: do the same and wait longer than in step 1. The call stays connected. If it also stayed
   connected in step 1, the check says nothing.

## Pictures in an open settings window
Windows and Linux. Needs this as `Cinder/userplugins/pictures.js`, then a restart, and `CINDER_DIAG` off:
```js
import definePlugin, { OptionType } from "@utils/types";
import { definePluginSettings } from "@api/Settings";
import { React } from "@webpack/common";
const h = React.createElement, N = 60;   // then 241
const pic = i => h("img", { width: 32, height: 32,
    src: `https://cdn.discordapp.com/embed/avatars/${i % 6}.png?n=${i}` });
export default definePlugin({
    name: "PicturesTest", description: "test", authors: [{ name: "test", id: 0n }],
    settings: definePluginSettings({ all: { type: OptionType.COMPONENT, description: "",
        component: () => h("div", null, Array.from({ length: N }, (_, i) => h("div", null, pic(i), ` ${i}`))) } }),
});
```
1. Open its settings and don't touch the mouse, wheel or keyboard. The pictures appear by
   themselves, a few at a time, all 60 within about 10 seconds.
2. Scroll and hover while they load: nothing jumps, and the window stays smooth.
3. Close the window while pictures still load, open it again: the rest appear by themselves.
4. In a channel without pictures of Cinder's (MessageLinkEmbeds' embeds, for example), with `N = 241`:
   240 pictures appear and one row stays blank. Every other picture Cinder keeps ready takes one of the
   240 too, also below a message that is scrolled away. Leave it open for ten minutes and count
   the requests to cdn.discordapp.com for `embed/avatars` (a proxy or the network log): 240 in all, never
   more than 6 at the same time. The CPU use goes back to what it was.
5. Close it, wait 5 seconds, open the settings of a plugin with other pictures (ReviewDB's list): they load.
6. In an open settings window, a component that changes by itself (Updater during a check) shows the
   change within a second, with no hover.

## Pictures on Linux
Every Phoenix build Cinder supports. The log has "inline icons: paint_image found", and "inline icons: first image drawn" after
the first one; no "could not draw image", no "images are left blank".
1. ServerInfo's window of a server with an icon, and ReviewDB's of anyone with reviews: the icon and avatars are
   there without moving the mouse, round where Vencord's are, in the colours Discord shows them in (red is not
   blue), and a picture with soft or see-through edges has no dark or light rim.
2. A message that links another with a picture (MessageLinkEmbeds): the card has the author's avatar and the picture,
   sharp and not stretched. Scroll it out of view and back, switch the channel and come back: still there.
3. MessageLogger with a deleted message under which a plugin's card is: Discord's own pictures in it are grey, and
   the hover shows them again.
4. Memory: open and close ServerInfo's Friends and Members tabs of ten servers, note the memory of Discord and of
   the graphics card (`nvtop`, or `/proc/PID/fdinfo`), and open the ten again. It doesn't grow the second time: up to 8 MB
   of pictures are kept, more than that goes after two minutes.
5. Leave a card with pictures open and untouched for five minutes, then hover the row: the pictures stay.
6. Play a video or scroll a long channel while 60 pictures load (PicturesTest above): it stays smooth.
   With `CINDER_DIAG=1` the "paint_line hook" lines show about the same time per call as without pictures.

## oneko
Linux: every Phoenix build Cinder supports, on X11 and on Wayland. The log has "oneko: the cat is there".
1. Switch it on: a cat in the top left corner. Move the mouse: it follows, ten steps a second, sharp at 100 % and 200 %,
   and stops a little beside the mouse. Open a menu, a settings window, a profile: it is over all of them.
2. Click, scroll and drag where the cat is: Discord gets it as if there were no cat.
3. Leave the mouse alone for a minute: the cat sleeps. `top` shows Discord as idle as without it. Move the mouse: it
   wakes, looks up and runs.
4. Another window in front: the cat stays where it is and only sits. Minimise Discord while the cat runs and bring it
   back: it goes on from there.
5. Pop a call or a chat out: the cat stays in the main window.
6. Zoom Discord with Ctrl + and Ctrl - (50 % and 150 %): the cat grows and shrinks with everything else, and still stops
   beside the mouse.
7. Switch it off: the cat is gone at once. On and off a few times quickly: at most one cat.

## NoPendingCount
Windows, 2.0.101989, 2.0.102170, 2.0.102335 or 2.0.102344. Needs the other account, not a friend of yours. Each count is its own result:
write down what each one did.
1. Plugin off: from the other account, send a friend request and a DM that lands in Message Requests. Note the
   badge on the DM list's Friends row, the one on the Message Requests row, and any other badge that
   went up by 2 (the total of both).
2. Plugin on, all settings on, restart:
   - Friends row: no badge. The request is still there under Friends > Pending.
   - The total: gone, or back to what it was before step 1.
   - Message Requests row: still there, and still with its badge (not covered yet).
   - Nitro offers count, if the account has one: unchanged (not covered yet).
3. "Hide incoming friend requests count" off, restart: the Friends row shows 1 again and the total
   counts only the friend request.
4. That one on and "Hide message requests count" off, restart: no Friends badge, and the total counts
   only the message request.
5. Plugin off, restart: every badge as in step 1.

## NoMaskedUrlPaste

Windows and Linux. In the message box, nothing has to be sent.
1. Plugin off: copy `https://example.com`, type a word, select it and paste. It becomes `[word](https://example.com)`.
2. Plugin on: the same. The word is replaced by the link.
3. Plugin on: select a word and paste text that isn't a link. The text replaces the word, as without the plugin.

## FakeProfileThemes
1. On the other account, add 3y3 colours to the bio (Vencord's FakeProfileThemes "Copy 3y3" output, or any
   bio ending in the invisible text it makes).
2. Open the other account's profile: the profile shows those colours, even though
   the other account has no Nitro.
3. "Nitro colors first" on, with a Nitro user who has both a real theme and 3y3 text: the real
   theme shows. Off: the 3y3 colours show.
4. Your own profile: left alone (Cinder does not touch the profile editor).

## AlwaysTrust on Linux

Needs a channel with a message `[a page](https://example.org/page)` to a site you never trusted, and one with a link to a
file like `https://example.com/setup.exe`. Discord only asks about a site when the link has a text of its own.
Answer "Go Back" in every dialog, so that nothing is saved.
1. Plugin off: the first link asks "Leaving Discord", the second one warns about a dangerous download.
2. Plugin on: both open without a question. The log has one line "getOnClick's trusted domain check answered yes" and one
   "getOnClick's download check answered no warning".
3. "domain" off: the first link asks again, the second opens. "file" off: the other way round.
4. A message with an attached `.exe`: the same with "file".

## UserMessagesPronouns
1. Set pronouns on the other account's user profile and send a message from it. Open its profile once (so
   Discord has fetched it). Its messages' header reads "2:41 PM  ·  they/them".
2. Set different pronouns on the other account's server profile in one server. In that server the header
   shows the server ones; in other servers and DMs, the user ones.
3. For a user without pronouns, check that only the time appears.
4. Keep a server selected and check a header from a different server or DM, then reverse the selection.
   Each header should keep the pronouns for its own conversation.

## ImageLink on Linux

Needs a message that is only a link to a picture.
1. Plugin off: only the picture shows, also after switching channels and back.
2. Plugin on: the link shows above the picture. A reply to that message quotes the link.

## ViewIcons
Clicking avatars and banners is not ported; these are menu items. "View Avatar" with the default settings and the server menu's
items passed on Windows (2.0.102170).
1. User menu: "View Avatar" opens the avatar at the size in settings (default 1024), in the format
   in settings (default webp). "Open in Browser" opens the 4096 one. An animated avatar opens as
   animated WebP whatever the format setting.
2. In a server where the user has a server avatar: "View Server Avatar" too.
3. A user with an avatar decoration: "View Avatar Decoration".
4. Group DM menu: "View Icon" for a group with an icon.
5. A user with the default avatar: "View Avatar" opens the PNG from `embed/avatars`.
6. A profile's "..." menu, for a user with a banner: "View Avatar" and "View Banner". Opened in a server
   where they have a server banner: "View Server Banner" too. No banner looks stretched.

## FavoriteEmojiFirst and NoServerEmojis on Linux

Needs a favourite emoji and a server with emoji of its own. Type in the message box, nothing has to be sent.
1. Both off: type `:` and two letters that match a favourite that isn't first. Note the order.
2. FavoriteEmojiFirst on: the favourites come first, the rest keeps its order. The log says how many favourites there are.
3. NoServerEmojis on: no server emoji in the list, and it still has as many rows as before (when that many match).
   With "currentServer": only those of the server you are in.
4. Type fast and delete again a few times: no crash, and the list keeps up.

## Vencord settings import

Passed on Windows (2.0.102170, f099db8d2) with an export that changes two options: the list of changes, Cancel, the import, the way
back with the copy, `import-vencord.json` found at the start, and one that is too large. Left, with a test profile, not your own:
1. An export that turns plugins on: after "Import these settings" and a restart they are on.
2. A long list wraps, and the page scrolls to the buttons at the end.

## ReplyTimestamp on Linux

Needs a channel with replies.
1. Plugin on: a reply's preview shows the name and the time of the message it answers, `Name [6:39 PM]`, or a date when that
   was another day. Compare one with the time next to the message itself.
2. A reply to a deleted message shows no time.
3. Scroll through a long channel with many replies: nothing flickers or crashes.

## Translate
The translation under a message with Dismiss, the modal and the notice of Auto Translate passed on Windows (2.0.102170). Left:
1. Kagi Translate, with a Kagi session: the message menu's "Translate" shows its translation.
2. Shift-click the chat bar button: Auto Translate toggles. With it on, a message you send goes out translated, and "Auto
   Translate Enabled" shows above the button for two seconds.

## PinDMs on Linux

Needs at least three DMs. Pins are kept by Cinder, not by your account.
1. Right-click the third DM and pin it in a new category: it moves to the top at once.
2. Pin a second one, and change the order: the list follows at once, too.
3. A new message in a DM that isn't pinned: it goes to the top of the rest, below the pins.
4. Unpin both, then turn the plugin off: the list is in Discord's order again.

## ExpressionManager (stickers)
Cloning and deleting a static emoji were checked live; the sticker parts were not.
1. Message menu on a message with a custom sticker: "Clone Sticker" opens Vencord's clone dialog:
   a name field (2 to 30 characters) and the servers you own or may create expressions in that
   have a free sticker slot, as icon and name rows.
2. Click a server: the sticker is added there under the name given (the largest size under
   512 KiB). Try a name of 1 character: refused.
3. "Copy Sticker Link" copies the sticker's link; "Open Sticker Link" opens it. A Lottie sticker
   (Discord's built-in animated ones) has neither.
4. Cloning an animated emoji (uploaded as GIF), which is also unchecked.

## NoSystemBadge on Linux

Needs an unread DM or mention (from the other account), a desktop with a tray, and for step 3 a dock or taskbar that shows
numbers on icons (KDE Plasma's, Ubuntu's dock, Dash to Dock).
1. Plugin off, unread: the tray icon has its unread mark, and the app's icon a number.
2. Plugin on, restart, unread: the plain tray icon.
3. And no number on the app's icon.
4. Join a voice channel, mute, deafen: the tray still shows each of these.
5. Plugin off, then one more unread message: mark and number are back.
6. Plugin on with a theme that has tray icons of its own: unread shows the theme's plain icon, not its unread one.

## ImplicitRelationships
Needs an account that talks to people it isn't friends with (a new one likely has no affinities).
1. Open the plugin's settings: "Loading..." and then "Implicit — N" with rows of avatar, name and
   rank, closest first. None is a friend, blocked, a pending request, or you.
2. Users Cinder hadn't seen show "Loading..." and then their name; none stays "Loading...".
3. Turn off "sort by affinity": the list is by name, without a restart.
4. More than 25: "Show more" adds the next 25.
5. Message on someone you have a DM with opens it; on someone you have none with, a DM opens
   empty (nothing is sent) and shows in the DM list.
6. Profile opens discord.com/users/<id> in the browser; on Linux the profile opens inside Discord.
7. Offline (or the request refused): "Couldn't load your affinities" with Retry.
8. With the settings open, switch accounts: the list reloads for the new account. Message then never
   opens the old account's DM.

## NoUnblockToJump

**Not fully tested.** In the Windows Sandbox (2026-12-21), Discord started with the plugin, and it could
be switched on and off. Nobody has jumped to a message of a blocked or ignored author yet, or looked
whether that author is still blocked or ignored afterwards. That is what the steps below are for.

Windows and Linux. Needs another account you can block and ignore, with a message from it in a channel you
can see, and a message from someone you haven't blocked as a control. Judge by what the jump does:
the log line ("jumps answer allowed", once a session) comes from the first jump of any kind, so it
only says the hook runs.
1. Plugin off, control: Jump from Pins and from Search to the control message goes there.
2. Plugin off, blocked: the same jumps to the blocked account's message open "Soo... you blocked
   this person" (Phoenix's own, unchanged).
3. Plugin on, blocked: from Pins, from Search and from a reply to the message, each jump goes to the
   message with no dialog. The message still shows as blocked, and the account is still blocked.
4. Plugin on, control: the control jumps still go where they should.
5. Unblock, ignore instead, and repeat 2 and 3: no "you ignored this person" dialog with the plugin on.
6. Likely spammer (with "Are you sure?" if you moderate there): Discord sets that flag, so it can't be
   set up on demand. Check it if such a message turns up; otherwise it rests on the static checks
   (the same answer covers every reason: `test/nounblocktojump_check_test.cpp`).

## PictureInPicture
Windows and Linux. Needs a channel with a video attachment (and a voice message, if there is one). Don't turn
on the Settings > Chat toggle in a shared test account (an account setting): if the player needs it,
say so instead.
1. Plugin off: play a video, then switch channels. It stops as before, and Settings > Chat has no
   "Keep video and audio playing in a floating player" (unless Discord gave the account the
   experiment; then say so, as the rest proves less).
2. Plugin on: the log says "experiments: on". Settings > Chat shows that toggle. Note whether it is
   on by default.
3. With the toggle on: play a video and switch channels. It keeps playing in a floating card. The
   card drags, the arrow keys move it to a corner, Jump to Message goes back to it, and close stops it.
   Scrolling the video offscreen in its own channel does the same.
4. A voice message: the same.
5. Plugin off again: Settings > Chat loses the toggle, and switching channels stops the video again.
6. Logs: "experiments: 2026-11-media-picture-in-picture answered 1 (was 0; logged once)". Nothing
   else about experiments changes (other features look as before).

## The bar over a message (plugins' buttons)

Windows, a build with the fix for the several bars of a frame, View Raw, Quick Mention, Translate and Hide Media on.
- Move the mouse from one message to another ten times and look at the bar for three seconds each, without a click: the
  quick reactions stay where they are from the first moment on, and the plugins' buttons never go away.
- The same on a message with a GIF, and while messages arrive.
- Move over eight messages, then leave the mouse on the last one for ten minutes, and beside the chat for ten more:
  Discord needs as little of the processor as before. The same after scrolling, in another channel, and with another
  window in front.

## OverrideForumDefaults

Windows, 2.0.101989, 2.0.102170, 2.0.102335 or 2.0.102344 (the builds the getters were compared on). Needs a server with a forum
channel whose own default layout is List and sort is Recently Active (the channel settings), and
ideally a media channel.
Passed on 2.0.102170: with Gallery and Date Posted the forum opens as a gallery, newest post first,
and the "Sort & View" menu shows both. Left:
- In that menu pick List: the forum switches to a list (per-channel choice still works).
- Open the forum's channel settings (as an admin): its default layout and sort order still show the
  server's values (List, Recently Active), and saving another setting does not change them.
- A media channel with Default Layout "List": it shows as a list (Vencord does the same).
- Plugin off: the forum and media channel are back to the server's defaults (after reopening them).

## NoTypingAnimation

Windows and Linux. Needs the other account typing in a DM.
1. Plugin off: the dots next to "is typing" pulse.
2. Plugin on: the dots are there and stand still. The same dots elsewhere (the DM list, a member's avatar) as well.
3. Any other animation (a loading spinner, a popup opening) still moves.

## SpotifyCrack (keepSpotifyActivityOnIdle)

Any platform, with Spotify connected to the account (normal use, nothing extra is sent).
1. Turn on SpotifyCrack's "Keep Spotify activity playing when idling".
2. Play a track in Spotify; the log shows `presence sent: status online, ... spotify true`.
3. Leave the computer alone for over 10 minutes while it plays, so Phoenix goes idle by itself.
4. The log shows once either `Phoenix kept your Spotify activity when it went idle` or
   `Phoenix dropped your Spotify activity when it went idle`. Post which one.

## VolumeBooster

Windows. Changes a synced setting (a user's volume): only on an account whose owner agreed,
and set it back after.
1. With the plugin on, set a user's volume to 250% (user menu > User Volume) while in a voice
   call or DM call with them. The log shows `sent 250% as 200%, kept here`. If it shows
   `sent at 200% as Phoenix had them: 1` instead, Phoenix capped it before sending: note it.
2. Restart Discord. The log shows `READY: put back 250%`, and the slider shows 250%.
   If it was put back but the slider shows 200%, Phoenix clamps when it applies it: note it.
3. On another device (or the web client), set that user's volume to 80%. Back in Phoenix it
   stays 80% (log: `changed elsewhere, dropped`), and after a restart too.
4. Plugin off: a volume over 200 can't be set (the slider stops at 200%), nothing is logged.
5. Set the volume back to what it was.

## FakeNitro (the question where links aren't shown)

Windows. Needs an account without Nitro, and a channel of a test server where it may write but not
embed links.
1. In that channel, pick an emoji of another server and press Enter: "Hold on!" opens, the message
   stays in the box, nothing is sent. If it is sent at once instead, note what the message box gives
   Cinder for a picked emoji (`<:name:id>` is what the plugin looks for).
2. "Let it through": the window closes, a toast says to press Enter, and Enter sends the message once.
   Note whether the message box has the focus again by itself.
3. Again, and press Enter twice instead: the first opens the window, the second (more than a second
   later) sends it. Holding Enter down doesn't.
4. With a reply and a file in the box: both are still there after "Cancel".
5. "Don't show again": the plugin's setting is on, and no question comes any more. Switch it back.
6. A channel where links are shown, a direct message and an emoji of the same server: no question.

## Redraws in Cinder's own windows (Linux)

Linux, 2.0.101989. Don't switch windows during the steps: focusing Discord redraws everything, which
hides a missing redraw.
1. Open a plugin's settings from the Plugins page and flip a switch: it moves at once.
2. Type in a text field there: every letter shows as it is typed, also when nothing in the chat moves.
3. Close it: the Plugins page under it shows the change.
4. Move the mouse slowly over the buttons of a Cinder window, then leave it still on one: each button
   takes its hover colour when the mouse is on it and loses it when the mouse leaves.
5. Hold a button down: the pressed colour shows while it is held. A copy button says that it copied.
6. With the caret in no text field and the mouse outside the window, leave Discord alone for a minute in a
   quiet chat. Something of a plugin's then (a toast, a notice, a changed button) shows at once, not
   only when something else moves.

## MessageLogger: overlay, bulk deletes, attachments
Windows and Linux, 2.0.101989, with the alt in a server only the test accounts read.
1. The alt sends a text, a picture without text, a link alone and a server emoji alone, then deletes them. Linux:
   text, link and times turn red, the picture and the emoji grey; the avatar, server tag and role icon keep
   their colours, and nothing says "deleted". Windows: the text turns red, the others get the "deleted" label.
   Linux: with the mouse on a grey picture its colours are back, and gone again when it leaves.
2. Set "The style of deleted messages" to "Red overlay": both rows get a red background over their full
   width at once, the text has its normal colour, the label is gone (Linux: the pictures stay grey). Hovering the row looks normal.
3. Right-click one, Toggle Deleted Highlight: the red goes, and comes back the second time. Set the style
   back to "Red text": as in step 1.
4. A bot (or a ban with "delete the last hour") deletes several of the alt's messages at once: all stay and
   are marked. On Linux some may stay plain until the next event arrives.
5. The alt edits a message with two pictures and takes one out: both stay. Linux: that one is grey. Windows:
   "1 attachment deleted" under the message, as for a file on both.
   Clear Message History takes the second one away.
6. Dismiss a bot's "Only you can see this" answer: it goes.

## What plugins open (Linux)

Linux. Everything here is checked against a pretend Discord only.

**Links**
1. The log says "navigate: links open inside the client".
2. KeepCurrentChannel on, a server channel open, restart Discord: that channel opens again, and no browser window.
3. In a plugin's settings, click a link to a channel or message (`https://discord.com/channels/...`): Discord goes
   there. A link to another site opens the browser.
4. The same with the Friends page open, and with a direct message.
5. KeepCurrentChannel on, Discord started in the background (`--start-minimized`): no window comes up by itself, and the
   channel is there once you open Discord.

**Profiles**
1. The log says "menus: profiles open inside the client".
2. ImplicitRelationships' settings, Profile on a row: Discord's full profile opens over the settings, with the right person.
3. The same from the Friends page, so with no server and no channel open.
4. A plugin's settings, a click on its author: that person's profile, on top of the settings. Escape goes back to them. The same with
   "View Profile" of somebody in Cinder's credits.
5. AccountPanelServerProfile: your account panel, "...", "View Server Profile" in a server shows your profile there, with its roles.

**Plugins' own menus**
1. The log says "menus: plugins' own menus: ready".
2. PermissionsViewer, a role in its window: right-click opens the role menu at the mouse, and Copy Role ID works. Esc, a click
   elsewhere and an item close it. Ten times in a row, also with a menu of Discord's open just before.
3. Right after a start, before opening anything else: it opens too.
4. The same with a plugin of your own that calls `openContextMenu` from an element in the server list.

**Layers (zIndex)**
1. A plugin of your own with an element in the server list, wider than the list, with `zIndex`: it is drawn over the
   channel list, not cut off by its parent, and clicks on it go to it. (SpotifyControls uses it too, but its place above
   the account panel isn't there on Linux yet.)
2. Scroll the list under it and open one of Discord's windows: the window is on top.
3. TextReplace's settings, the mouse on a rule's label: its tooltip shows over the window, whole (a long one in lines), and goes with the
   mouse. An image with a tooltip at the right edge of a window (a badge of ReviewDB): the same.

**Tooltips of icons in text**

Needs icons in the member list or in DM rows (PlatformIndicators).
1. Rest the mouse on an icon: after a quarter of a second its text shows above it, over everything, centred. The log
   says "tooltips: on".
2. Straight to the icon beside it: the text changes at once. Off the icon: it goes.
3. Move over many icons without stopping: nothing shows, and Discord stays smooth.
4. Each of these hides a shown one: the wheel, a click, a letter typed, the mouse leaving the window (also straight to another
   program's window on top), a right-click menu.
5. UserVoiceShow, somebody in a voice channel with a long name: the text stays inside the window at its right edge.
6. Leave the mouse on an icon for a minute with `CINDER_DIAG=1`: no more whole-window redraws than without.
7. On X11 and on Wayland, and with a scaled display: the text sits over the icon, not beside it.
