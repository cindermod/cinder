# Live checks still to do

Plugins whose rows in `PROGRESS.md` or `docs/priority-status.md` still say they were not checked
live. Each list is what to do in Phoenix with Cinder (Windows) and what should happen. Once a
plugin passes, drop it here and change its rows to "checked live". Plugins with an open PR keep
their live check in the PR.

Most need a second account: "the alt" below.

## NoOnboardingDelay (stock: nothing to check in Cinder)

Marked stock from the 2.0.101989 code (docs/priority-status.md): Phoenix's onboarding cover waits
only for the onboarding data. To confirm it, join a server that has onboarding (or rejoin one):
- the cover ("Welcome to ...", "Let's customize your experience") should move on as soon as the
  subtitle replaces the spinner, with no fixed 3 s wait as on the web client.
- If it does wait a fixed time, the row goes back to todo with what was seen.

## CopyUserURLs
1. Right-click a member in the member list, an avatar in chat and a DM in the DM list. Each user
   menu ends with "Copy User URL" with the link icon.
2. Click it and paste somewhere: `<https://discord.com/users/ID>`, with the angle brackets, and
   that user's ID.

## FriendInvites
Phoenix's command picker does not list these: type them in full and send.
1. `/create friend invite`: a message only you see: `discord.gg/<code> · Expires: <when> ·
   Max uses: ...`. Open the link from the alt: it offers to add you as a friend.
2. `/view friend invites`: lists the invite from step 1 (link, expiry, "Times used: 1/..." after
   the alt opened it).
3. `/revoke friend invites`: "All friend invites have been revoked." `/view friend invites` then
   says "You have no active friend invites!", and the link from step 1 no longer works.

## NoProfileThemes
1. Find a Nitro user with a profile theme (colours behind the profile) and open their profile with
   the plugin off: the theme shows.
2. Turn the plugin on and open it again: no theme colours, and it is not themed from the avatar's
   colours either. Their server profile in a server where they set one: the same.
3. Your own profile, if you have a theme: unchanged.

## FakeProfileThemes
1. On the alt, add 3y3 colours to the bio (Vencord's FakeProfileThemes "Copy 3y3" output, or any
   bio ending in the invisible text it makes).
2. Open the alt's profile from the main account: the profile shows those colours, even though
   the alt has no Nitro.
3. "Nitro colors first" on, with a Nitro user who has both a real theme and 3y3 text: the real
   theme shows. Off: the 3y3 colours show.
4. Your own profile: left alone (Cinder does not touch the profile editor).

## UserMessagesPronouns
1. Set pronouns on the alt's user profile and send a message from it. Open its profile once (so
   Discord has fetched it). Its messages' header reads "2:41 PM  ·  they/them".
2. Set different pronouns on the alt's server profile in one server. In that server the header
   shows the server ones; in other servers and DMs, the user ones.
3. A user without pronouns: no separator, just the time.

## ViewIcons
Clicking avatars and banners is not ported; these are menu items.
1. User menu: "View Avatar" opens the avatar at the size in settings (default 1024), in the format
   in settings (default webp). "Open in Browser" opens the 4096 one. An animated avatar opens as
   animated WebP whatever the format setting.
2. In a server where the user has a server avatar: "View Server Avatar" too.
3. A user with an avatar decoration: "View Avatar Decoration".
4. Server menu: "View Icon", and "View Banner" for a server with a banner.
5. Group DM menu: "View Icon" for a group with an icon.
6. A user with the default avatar: "View Avatar" opens the PNG from `embed/avatars`.

## Translate
1. Message menu > "Translate" on a message in another language: the translation shows under the
   message with "Dismiss". Dismiss hides it.
2. The chat bar button opens the Translate modal with the four languages and Auto Translate.
3. Right-click the chat bar button: Auto Translate toggles. The first time, Vencord's notice
   explains it. With it on, a message you send goes out translated.

## ExpressionCloner (stickers; the plugin is `expressionManager`)
Cloning and deleting a static emoji were checked live; the sticker parts were not.
1. Message menu on a message with a custom sticker: "Clone Sticker" opens Vencord's clone dialog:
   a name field (2 to 30 characters) and the servers you own or may create expressions in that
   have a free sticker slot, as icon and name rows.
2. Click a server: the sticker is added there under the name given (the largest size under
   512 KiB). Try a name of 1 character: refused.
3. "Copy Sticker Link" copies the sticker's link; "Open Sticker Link" opens it. A Lottie sticker
   (Discord's built-in animated ones) has neither.
4. Cloning an animated emoji (uploaded as GIF), which is also unchecked.

## ImplicitRelationships
Needs an account that talks to people it isn't friends with (a throwaway likely has no affinities).
1. Open the plugin's settings: "Loading..." and then "Implicit — N" with rows of avatar, name and
   rank, closest first. None is a friend, blocked, a pending request, or you.
2. Users Cinder hadn't seen show "Loading..." and then their name; none stays "Loading...".
3. Turn off "sort by affinity": the list is by name, without a restart.
4. More than 25: "Show more" adds the next 25.
5. Message on someone you have a DM with opens it; on someone you have none with, a DM opens
   empty (nothing is sent) and shows in the DM list.
6. Profile opens discord.com/users/<id> in the browser.
7. Offline (or the request refused): "Couldn't load your affinities" with Retry.
8. With the settings open, switch accounts: the list reloads for the new account. Message then never
   opens the old account's DM.

## NoUnblockToJump
Windows. Needs a second account you can block and ignore, with a message from it in a channel you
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
