# One Windows session for Cinder’s outstanding live checks

Use Windows x64 with Phoenix `2.0.101989`. Sections 1 to 3 need Cinder main at `3f115bb8` or newer, section 4 needs main at `2493047d` or newer. This plan records no live results. “Merged” describes the code in main on 22 December 2026. Run pending PRs separately on their own test builds after the main checks. See [live checks](live-checks.md) for individual follow-ups. Skip a missing build and record the reason.

Use two consenting test accounts with a shared private server. Start with no friendship or accepted DM thread. Prepare a forum, a video attachment, two empty voice channels, a stage and a text channel. Save the original settings. Record each result as pass, fail, blocked or inconclusive with the build and a short observation. Omit account details, message contents and raw logs.

## 1. Check requests before opening a DM

**NoPendingCount · [#229](https://github.com/cindermod/cinder/pull/229) merged**

- **Setup** · Enable message requests for this test server. With the plugin off, note the Friends, Message Requests and combined counts.
- **Steps** · Have the second tester send a friend request and a DM. Confirm both land as requests. For the first row leave the plugin off. Enable it for the other three rows. Restart after each setting change. Record each badge separately.

| Hide friend count | Hide message count | Friends badge added | Combined count added |
|---|---|---|---|
| Off | Off | 1 | 2 |
| On | On | 0 | 0 |
| Off | On | 1 | 1 |
| On | Off | 0 | 1 |

- **Expect** · Both requests remain accessible. The Message Requests row keeps its own badge. Nitro offers stay unchanged. Mark a total you cannot locate as unobserved.
- **Reset** · Disable the plugin, restart and verify the original counts with both requests still pending. Clear the friend request and accept the test DM for calls. Restore privacy settings.

## 2. Use the same DM for sound and idle checks

**NotificationVolume · [#230](https://github.com/cindermod/cinder/pull/230) and [#250](https://github.com/cindermod/cinder/pull/250) merged**

- **Setup** · Keep output muted, monitoring off and recording gain fixed. Capture only agreed test sounds on an isolated recording channel. Compare waveforms. Leave VolumeBooster off.
- **Steps** · With the plugin off, then at 100%, 50% and 0%, trigger a message, mute and unmute, an incoming DM ring and a join and leave. Change the slider mid-call and repeat a join or leave.
- **Expect** · Record each sound separately. At 100% it matches baseline, at 50% it is quieter and at 0% it disappears. The incoming call stays visible and answerable. At 0%, compare a controlled voice sample, soundboard and Go Live audio against baseline. Their levels should stay unchanged. The next join or leave should follow the new setting.
- **Reset** · Disable the plugin and verify baseline levels return. Stop capture and discard the recording after scoring.

**DisableCallIdle · [#231](https://github.com/cindermod/cinder/pull/231) merged**

- **Setup** · Start a DM call with the plugin off. Have the other tester leave.
- **Steps** · Stay alone without input for over three minutes. Record the disconnect time. Repeat with the plugin enabled for at least as long.
- **Expect** · The enabled call stays connected beyond the baseline timeout. If both calls stay connected, mark inconclusive. Server AFK moves are outside this check.
- **Reset** · Hang up and restore the plugin setting.

**VolumeBooster · [#213](https://github.com/cindermod/cinder/pull/213) merged**

- **Setup** · Use an account that Inimi has approved for synced volume changes and a second client signed into that account. Start with a normal user volume at or below 100% and note it. **Keep every physical output muted, monitoring disabled and an isolated recording of the test sample running throughout the high-volume check, including restarts. Skip if any of these controls cannot be maintained.** Use only a quiet synthetic sample. Never listen to the boosted signal.
- **Steps** · Enable the plugin, restart, rejoin the DM call and set User Volume to 250%. Restart again and check the slider. On the other client check the synced value, then set it to 80%. Restart the test client.
- **Expect** · The local slider returns to 250% while the synced value is 200%. Record separately if Phoenix caps the outgoing value early or clamps the restored slider. The remote 80% change should persist locally after restart.
- **Reset** · Restore the original volume and verify both clients. Disable the plugin and check the slider maximum is 200%. Leave the call before stopping capture. Keep outputs muted until all boosted settings are cleared. Discard the recording after scoring.

## 3. Finish the main checks while the other tester is free

**OverrideForumDefaults · [#217](https://github.com/cindermod/cinder/pull/217) merged**

- **Setup** · Use a forum with List and Recently Active defaults. Give an older post the most recent reply so the two sort orders visibly differ.
- **Steps** · Select Gallery and Date Posted in the plugin. Reopen the forum and inspect Sort & View. Pick List locally. If available, try List on a media channel.
- **Expect** · The gallery shows the newest post first. The local List choice works. An administrator should still see the original server defaults. The media channel should honor List.
- **Reset** · Clear local overrides, disable the plugin and reopen the channels to verify their defaults. Remove test posts.

**PictureInPicture · [#212](https://github.com/cindermod/cinder/pull/212) merged**

- **Setup** · With the plugin off, start an attached video and switch channels. Record whether playback stops and whether Settings → Chat already offers **Keep video and audio playing in a floating player**.
- **Steps** · Enable the plugin and check the toggle and its initial value. Leave shared account settings untouched. If enabling the toggle is required on a shared account, mark playback blocked. Otherwise try switching channels and scrolling the video out of view. Repeat with a voice message if available.
- **Expect** · Playback continues in a floating card. Drag it, use arrow keys to move it to a corner, use Jump to Message, then close it to stop playback. An existing Discord rollout makes the plugin comparison inconclusive.
- **Reset** · Restore the original toggle before disabling the plugin. Recheck baseline playback.

**SpotifyCrack · [#214](https://github.com/cindermod/cinder/pull/214) merged**

- **Setup** · Use an existing Spotify connection with visible activity. Enable **Keep Spotify activity playing when idling** and restart. Leave custom idle timers off.
- **Steps** · Play a queue lasting over ten minutes. Verify online presence reports `spotify true`. Leave the computer untouched for over ten minutes while playback continues until Phoenix goes idle automatically.
- **Expect** · Record whether the log says Phoenix kept or dropped the activity. Either verdict is useful. This option observes the transition. A missing baseline or automatic transition is inconclusive.
- **Reset** · Stop playback and restore the setting and idle timer. Restart.

## 4. Check what was merged later

**VoiceChatDoubleClick · [#284](https://github.com/cindermod/cinder/pull/284) merged · Windows Narrator**

- **Setup** · Use empty test channels and a working Narrator configuration. With the plugin off, a single voice-channel click should join. Leave.
- **Steps** · Enable the plugin. Try single clicks a second apart, then two clicks within 500 ms on the same voice or stage row. Leave between attempts. Click two different voice rows once each. Focus a voice row and press Enter. Leave voice, refocus the row and press Space. Leave again, then focus it with Narrator and activate once with Caps Lock + Enter.
- **Expect** · For mouse input on an unjoined voice or stage channel, only the fast same-row pair joins. Keyboard and Narrator should each join immediately. Check that the current voice view, text channels and row buttons still open with one click. Record Narrator separately.
- **Reset** · Leave voice and restore Narrator and plugin settings.

**SecretRingToneEnabler · [#252](https://github.com/cindermod/cinder/pull/252) merged · second tester needed again**

- **Setup** · Use muted output and the same isolated recording setup. Seasonal event rings take priority. Defer this check during a Halloween or winter ringtone event. Restart after every setting change.
- **Steps** · Record a normal incoming ring with the plugin off. Enable it and receive two calls in the same session. Repeat across several restarts. Enable **Only play the Snow Halation Theme** and test three fresh starts.
- **Expect** · Compare recordings with known references. Both calls in one session use the same secret ring. Across sessions the beat or Snow Halation can appear. A short run may select the same ring repeatedly. Snow-only mode should select Snow Halation every time.
- **Reset** · Restore the settings, disable the plugin, restart and verify the ordinary ring returns. End the call and discard test recordings after scoring.

### Optional checks on the same fixtures

StickerPaste and NoUnblockToJump are in main. Run the other two only when there is a reviewed candidate containing that change. Record the commit. Restore the plugin settings and delete the test content after each pass.

| Candidate | Setup and steps | Expected result and cleanup |
|---|---|---|
| StickerPaste [#279](https://github.com/cindermod/cinder/pull/279) | In the private test DM, pick a permitted sticker with the plugin off. Enable it and repeat with an empty draft and then with text. Try removing the sticker and sending with Enter. | The baseline sends immediately. With the plugin on, the picker adds the sticker to the draft, preserves text and waits for Enter. Remove it with X and clear the draft. |
| IrcColors [#287](https://github.com/cindermod/cinder/pull/287) | Use test posts from both accounts, one with a colored role. Check the same author across channels and a restart. Toggle the role exception, then the DM-only option. | The same seed gives stable colors. The role exception preserves the role color. DM-only restores server colors. Disable and check both locations again. |
| RevealAllSpoilers [#297](https://github.com/cindermod/cinder/pull/297) | Post harmless text spoilers and a marked image. Compare a plain click, Ctrl-click, Ctrl-Shift-click and the message menu on fresh posts. | A plain click reveals one spoiler, Ctrl-click reveals the message and Ctrl-Shift-click reveals loaded text spoilers. The image stays covered. Disable and check that plugin reveals are hidden. |
| NoUnblockToJump [#211](https://github.com/cindermod/cinder/pull/211) | Run last, on accounts approved for temporary relationship changes. Pin one test message from each tester. Compare search and pin jumps with the second account blocked, then ignored. Check a reply jump too. | With the plugin off, confirm the normal prompt. With it on, the jump works while the relationship stays unchanged. Check a control message, remove pins and restore the original relationship. |

## Close the session

Return to the original build. Restore all saved settings. Remove test content and close the test DM. Keep only the redacted results and flag any missing build, second client, safe recording route or permission.

Use one row per observation. Duplicate the row for each notification sound, badge or input method.

| Build and OS | PR and check | Baseline | Observed | Result | Reset confirmed |
|---|---|---|---|---|---|
| | | | | | |
