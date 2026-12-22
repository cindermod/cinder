# Solo plugin checks in Windows Sandbox

Allow 30 minutes per round. Start with cases 1–6. Use a fresh disposable guest, a test account and **a test server’s #general** only. Confirm you can remove your test posts and that routine notifications are muted for the fixture channel. If anyone else could be disturbed, skip every action that could send. Never test in a DM, mention anyone, or use real personal data.

## Five minutes to prepare

1. Note the Discord build and Cinder revision. Open **Ctrl+Shift+F10 → Plugins**. Start with all six plugins below off. Disable other optional text transforms, including automatic translation. Close settings and wait for saves to finish. Use an empty composer.
2. Use a guest without host log or screen mirroring. Keep the helper and all test data inside it. If needed, copy just [solo-check.ps1](../sandbox/solo-check.ps1) and [test-solo-check.ps1](../sandbox/test-solo-check.ps1) into a guest folder. In that folder run the fixture test once, then start case 1 with Discord already open.

```powershell
powershell.exe -NoProfile -File .\test-solo-check.ps1
powershell.exe -NoProfile -File .\solo-check.ps1 -Case 1 -DisposableGuest
```

3. Run the second command again for each case, changing the number. For case 5, do the off baseline before running the command. Wait for **START observed**. Do the action, clean up, return to PowerShell and press Enter. Require **settings restored** and **STOP observed** before continuing. Record the screen result separately. Do not edit settings during the run.

The [helper](../sandbox/solo-check.ps1) runs under the default Windows Sandbox guest account. It temporarily replaces one plugin’s options in the guest’s Cinder settings. It checks new lines in `vpcore.log` and restores the original file bytes on normal completion. It never clicks, sends, reads chat history or exports logs. Each transition has a 12-second timeout. An unexpected save, log error, timeout, interruption or **INCOMPLETE** means stop, remove any test posts, discard the guest and record the case as blocked. Never use a personal profile. If scripts are unavailable, use the same settings manually and restore them after each case.

## First round · cases 1–6

The helper applies the settings in each row. For manual checks, first record the original values and enable only the named plugin. Keep the other five off.

| Case and settings | Action in #general | What to record and how to reset |
| --- | --- | --- |
| 1 · ClearURLs · no options | Allow the remote rules to load. Send `<https://example.com/?utm_source=trial&keep=1>` once. Open **Edit** on that post. | The raw URL keeps `keep=1` and loses `utm_source`. A draft or shortened display cannot prove this. Cancel Edit and delete only your post. If rules could not load, record blocked. |
| 2 · NoReplyMention · **Only ping the listed users / roles**, both lists empty, inverse Shift off | Check those values in the plugin page without changing them. Close it. Do not send a reply. | Record settings and lifecycle only. The decision occurs on send. Leave actual ping suppression for two consenting accounts in a mentions-only channel. A self-reply cannot prove it. |
| 3 · MessageClickActions · double-click edit on, double-click reply, modifier and Backspace delete off | Use your own ordinary test post or send `forge edit`. Right-click once, dismiss the menu and double-click the message body without modifiers. | Expect the editor with the original text. Press Esc and remove your fixture. If the build reports message clicks off, record blocked. Leave reply and delete untested. |
| 4 · TextReplace · one simple rule with Find `forgeblue`, Replace `forgegreen`, condition empty, no regex rules | Type `a forgeblue` in **Rule Tester**, then send the same text once in the channel. | Both show `a forgegreen`. Record tester and send separately. Delete the post. Remove the temporary rule if set manually. |
| 5 · NoMaskedUrlPaste · no options | Before enabling, select `abc` in a fresh draft and paste `https://example.com/`. Clear it. Repeat with the plugin on. | Off normally produces `[abc](https://example.com/)`. On should leave only the plain URL. If the baseline was already plain, record inconclusive. Clear the draft without sending. |
| 6 · GifPaste · no options | Only where an accidental GIF send is approved. Verify the current launch recorded a successful GIF pick hook locally. Type `test`, then click one harmless GIF without Shift. Never try the off click. | Expect one draft with the word, a space and the GIF link, and no new post. Note whether the picker closed. Clear the draft. If sent, remove it immediately and record failure. Skip if the hook or permission is uncertain. |

## Five minutes to close each round

Confirm all six switches are off again. Remove leftover posts and drafts. Report only the build, revision, case number, start and stop status, **pass / fail / partial / blocked**, a short synthetic observation and cleanup status. Never include accounts, IDs, raw lines, screenshots or settings files. A clean lifecycle alone counts as partial. For a reproducible failure, file the numbered steps with expected and observed behavior, then link the issue from the draft release notes.

## Follow-up rounds without sending

Book each table separately. Use the same guest safeguards and case command as above. Start with all optional plugins in these tables off. Use existing synthetic fixtures in the same private channel. Collect any off baseline **before** starting that case. If the fixture, permission, button or build support is missing, record blocked. Do not send anything to prepare these cases. Undo the UI action before pressing Enter in PowerShell.

### Drafts and autocomplete · cases 7–11

Keep the main composer empty between checks. Make sure calendar and formatting buttons are visible. A clipboard fallback is partial.

| Case and settings | Action | Expected result and cleanup |
| --- | --- | --- |
| 7 · CharacterCounter · defaults | Type `abc`, then `d`. | The count rises from 3 to 4 beside the account limit. Clear the draft. The counter disappears. |
| 8 · SendTimestamps · replacement on | Open **Insert Timestamp**, enter `2026-12-24 18:30`, compare the local preview with your entry and choose **Insert**. | The picker closes. The draft matches the displayed raw timestamp plus a trailing space. Clear it. The send-time shortcut remains untested. |
| 9 · BetterFormatting · Superscript active, wrapper `^^` | Type `hi`. Choose **Format message → Superscript** twice. | First expect `^^hi^^`, then `hi`. Clear the draft. This checks wrapping only. |
| 10 · NoServerEmojis · Only unicode emojis | On Windows, first find a custom emoji match with the plugin off by typing a colon and its prefix. Repeat while enabled. | The custom row disappears. Type `:smile` and confirm a Unicode match remains. Clear the draft. Skip build 2.0.101321. |
| 11 · FavoriteEmojiFirst · defaults | Find a prefix with an ordinary match ahead of an existing favorite in colon autocomplete. Clear it, enable and retype the prefix. | The favorite moves first. Press Esc and clear the draft. Skip if no suitable pair exists. |

### Navigation and counts · cases 12–16

Use a short, ordinary server text channel with known history and cached counts. Remember your original position. Jump and Search make normal Discord read requests.

| Case and settings | Action | Expected result and cleanup |
| --- | --- | --- |
| 12 · JumpToTop · defaults | With send permission, scroll away from a known first post. Click **Jump to Top** in the main composer. | Verify the earliest accessible post itself. A scroll alone is inconclusive. Return to your original position. |
| 13 · DontRoundMyTimestamps · defaults | Compare an existing relative time about 7 hours 40 minutes old. Reopen the channel to refresh. | An off baseline of 8 hours ago changes to 7 hours ago. Absolute labels do not count. Return to the original view. |
| 14 · BetterSearch · Windows, defaults | In channel search, find a word shared by a reply and an unrelated post. Append `repliedToMessageId:` followed by the parent post’s numeric ID without spaces. | Only the relevant reply remains of the pair. Clear the search. Keep IDs out of reports. |
| 15 · MemberCount · default member list and tooltip on | Right-click an existing server message. If the online count is unknown, reopen the menu once. | Compare online and total members with the fixture. A question mark is inconclusive. Close the menu. Leave voice and restart-dependent settings alone. |
| 16 · ServerListIndicators · Both | Scroll to Home in the server rail. | Check the online friend and server counts immediately below Home against the known test account. Report only matches or mismatches. Restore scroll position. |

### Media and menus · cases 17–23

Use preloaded synthetic posts. Never open external search results or copy raw data. If a clip or link is missing, skip the check. Keep playback muted.

| Case and settings | Action | Expected result and cleanup |
| --- | --- | --- |
| 17 · HideMedia · defaults | Right-click a visible image post and choose **Hide Media**. | Expect **Media Hidden** instead of the image. Choose **Show Media** and confirm restoration before disabling. Hidden IDs persist. |
| 18 · ImageLink · Windows, defaults | Compare a bare image URL and a reply quoting that message with the off baseline. | Expect the URL above the image and in the quote. Score each separately. Do not follow the link. Return to the starting position. |
| 19 · PictureInPicture · Windows, defaults | Compare with off first. If status is unavailable or the shared floating-player setting is off, skip. Play an already muted test clip and scroll past it. | Look for continued playback in a floating card. Try dragging it, then **Jump to Message**. Stop playback and close the card. If it already worked while off, record inconclusive. Leave global settings unchanged. |
| 20 · ViewRaw · sort keys and strip sensitive data on | Right-click a nonempty synthetic message. Choose **View Raw**. | Check for Message Content and sorted Message Data. Close immediately without copying, recording or sharing. Some fields can still identify people. |
| 21 · ReverseImageSearch · defaults | Right-click a post with a single image and open **Search Image**. | Verify the engine choices. Close without selecting an engine or All. Navigation stays untested. |
| 22 · ReplaceGoogleSearch · replacement engine Off | Open **Search Text** on an ordinary text message. | Expect multiple engines. Close the menu without choosing one. Navigation stays untested. |
| 23 · MessageLinkEmbeds · Always use automod embeds | Use an existing unbracketed permalink to a loaded, accessible test post. Compare with the normal rich card first using **Never use automod embeds**, then disable before running this case. | Expect a smaller card with a left bar and the same author and text. Leave filters and cache untouched. Restore the earlier option after the helper exits. |
