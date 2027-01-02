# VolumeBooster: a boosted volume does not survive a restart

Status: VolumeBooster raises the user/stream volume sliders past 200% (`runtime/plugins/volumeBooster/native.cpp`),
but after a restart the volume comes back as 200%. Vencord keeps it in two ways:
- it clamps to 200 only what it sends to Discord's synced Audio Context Settings;
- it stops the MediaEngineStore from overwriting a local volume above 200 with the synced one.

Static triage (2026-12-19). Nothing here has been checked live.

## Found (2.0.101989 unless noted)

| What | Where | Notes |
|---|---|---|
| Legacy `MediaEngineStore` migration | `0x9a933d0`, `0x9a94670` | Reads the old JSON keys `localMutes` / `localVolumes` into Phoenix's own `local_mutes` / `local_volumes`. Clamps each volume with `maxsd 0` / `minsd [0x141ef7c0]` (200.0), and checks against 100.0 at `0x142750e0`. Probably runs once, at migration. The old `native.cpp` note's loader `0x7ff3710` (build not recorded) is likely this function: lifting its clamp changed nothing, which fits a one-time migration. |
| Persisted voice settings deserializer | `0xdbf3ef0` | Fields `mode`, `shortcut`, `mute`, `deaf`, `local_mutes`, `local_volumes`, `toggleStates`, ... No 200.0 reference, so this load does not clamp. |
| Slider curve copies | `0xa1409be`, `0xa2d92a4`, `0xa2de706` (others nearby: `0xa16865b` voice settings, `0xa23b4bf`, `0xa2dc030`) | The same pow/log volume→position curve as `volume_to_slider_position`, each capped with `minsd 200.0`. The plugin hooks only one copy, so a slider or meter built on another copy shows a boosted volume as 200. Display only. |
| A settings edit validated to [0, 200] | `ops/settings/edits.rs`, `0xc9d50c0` at `0xc9d6cc8` | A settings edit outside [0, 200] takes the error branch. Not established which setting this is (`voice_and_video.soundboard_volume` is among the function's strings). |
| Volume setter used by the slider | `0x530112e` on 2.0.101321 (from native.cpp) | Does not clamp. Not located on 989 yet. |

All 200.0 users on 989 come from a scan of rip-relative operands pointing at `0x141ef7c0`; `img.refs` only indexes `lea`.

## Hypothesis

As on web, the per-user volume also lives in the synced user settings proto (`audio_context_settings`: user and stream maps of {muted, volume}). Either:
- the proto carries 200, because Phoenix or the server clamps it on send; or
- Phoenix clamps it when it applies the proto.

After startup the proto is applied over `local_volumes` and replaces the boosted value. The proto's apply path has no string anchors (prost), so it was not found statically.

## Done (2026-12-20): Vencord's sync rule

`plugins/volumeBooster/index.ts` and `sync.ts`:
- Outgoing `PATCH /users/@me/settings-proto/1`: each `audio_context_settings` volume over 200 is
  written as 200, in place (the same 4 bytes; every other byte of the proto is kept). The real
  value is kept in the DataStore (`VolumeBooster_syncedVolumes`, per account id) with the
  `modified_at` that was sent.
- Incoming (READY's `user_settings_proto`, the GET/PATCH answers, `USER_SETTINGS_PROTO_UPDATE`
  type 1): an entry at 200 with that same `modified_at` gets the kept value back before Phoenix
  reads it. A newer `modified_at` means it was changed elsewhere: the record is dropped (READY and
  gateway updates only); an older one (a late echo) changes nothing. Only a key's last entry
  counts, as in a protobuf map.
- A REST answer carries no account and answers come in any order: it is changed only when every
  settings request in flight was made under the current account, and once requests of two
  accounts were in flight together, no answer is changed until that batch has been answered; a
  request with no answer in 2 minutes means its answer could still come at any time, so from then
  on no answer of that kind (GET or PATCH) is changed until Discord restarts. The same for both
  when the plugin is turned on during a session (also off and on again): requests from before it
  were not seen. An answer with no request seen is left alone; Phoenix's GETs may never show up as
  requests. In all of these READY and the gateway updates still put volumes back; what is lost is
  only the PATCH answer's echo, so a volume over 200 changed then may show 200 until the next
  restart or update.
- Every volume over 200 is capped on the way out: every entry for a key and every volume field in
  an entry, a value split over several messages included (protobuf merges them). Only the one that
  counts (the last) is kept.
- A proto that does not parse strictly (varints over 64 bits, field numbers out of range, wrong
  wire types on the fields read, a volume that isn't finite) is left as it is (one warning). The
  plugin is off by default.
- Logged: what was capped and kept, how many entries Phoenix itself sent at 200, what was put back. Never whose volume.

## Seen live (2027-01-02, Windows, 2.0.102170)

- Phoenix sends a volume over 200 as 200 itself ("sent at 200% as Phoenix had them"), so there was
  never a real value to keep.
- It takes a volume over 200 from READY as it is: the slider shows it.

- It makes a menu's slider once and keeps it, and neither the slider's constructor nor the curve is asked
  again when the volume changes.
- It sends nothing when a volume goes from one value over 200 to another, or from 200 to more: both are
  200 to it.

So the value is taken where it is set. The slider's change goes through the curve's way back, which is the
function right behind the curve, in the handler of the menu's item (`0x45edbe0` is the call). That handler
has the person's id and whether it is their stream.

A volume kept for the wrong person, slider or account would make somebody suddenly louder. So these hold:
- The handler is only read when its code is one of two known ones, byte by byte (2.0.102170 and PTB
  2.0.102154, Canary 2.0.102348). On another build nothing new is kept over a restart; the log says so when
  the way back isn't found.
- What was set before the login that is there now doesn't count. The native list is emptied when it is
  read, so this doesn't depend on the computer's clock.
- The volume is kept with the time it was set. The entry at 200 that isn't newer than that is the one; a
  newer one was changed on another device and wins.
- Turning the plugin off forgets every kept volume: one turned down to exactly 200 meanwhile isn't sent by
  Discord, and would come back louder than chosen.
  One case stays: the plugin was turned off while Discord was closed, or Discord ran without Cinder for a
  while, and somebody was set to exactly 200 then. The plugin can't see that, so the kept volume comes back.
- Discord doesn't limit a volume that was put back for it: it syncs it as it is (seen live). The plugin's own
  limit can miss a request: on a busy start a call was cut off by its time budget (seen live). So
  `core/volume_limit.h` is the last step for every settings request, without JavaScript and also with the
  plugin off. It only touches volumes over 200.
- Discord's program has its own copy of the settings and sends a `user_settings_version` at its sign-in. With it
  READY came without `user_settings_proto` (two starts); with the version left out READY had them (one start).
  So while volumes are kept, the plugin leaves that version out.
- That own copy keeps a volume over 200 that was put back: after a restart with the plugin off, Discord had it
  again and sent it with the next change. That is why the limit also holds with the plugin off.
- Answers to requests have no account in them, so a volume without its entry's own `modified_at` isn't put
  back from those.

The steps below were written before that and are only needed if this isn't enough.

## What a live run should log to decide

1. **Hook the `0xdbf3ef0` deserializer's result**, or the first read of `local_volumes`, and log each (user id, volume) at startup. If it shows >200, the local store keeps the boost and something later overwrites it.
2. **Hook the local volume setter on 989** (find it from the slider's change handler, as `0x530112e` on 321). Log every call with its value and `_ReturnAddress()` from startup to READY plus a few seconds. A call with 200 for a boosted user, from outside the slider, is the overwrite path; its return address names the caller to patch, as Vencord does in MediaEngineStore.
3. **Log the user settings proto**, both sent and received:
   - REST `PATCH /users/@me/settings-proto/1` and the gateway `USER_SETTINGS_PROTO_UPDATE` / READY `user_settings_proto` (the http/gateway hooks exist).
   - Decode `audio_context_settings` and record whether a boosted user's volume goes out and comes back as >200 or 200.
   - This shows whether the clamp is on send (fix: send ≤200 and keep the local value, as Vencord does) or on apply.
4. If 1 shows 200 already at load: the save path clamps. Log the serializer's input (the persisted voice struct's writer, near `0xdbee510` / `0xdbf3ef0`).
