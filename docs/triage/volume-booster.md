# VolumeBooster: a boosted volume does not survive a restart

Status: VolumeBooster raises the user/stream volume sliders past 200% (`runtime/plugins/volumeBooster/native.cpp`),
but after a restart the volume comes back as 200%. Vencord keeps it in two ways:
- it clamps to 200 only what it sends to Discord's synced Audio Context Settings;
- it stops the MediaEngineStore from overwriting a local volume above 200 with the synced one.

Static triage only (2026-12-19). Nothing here has been checked live.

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

## What a live run should log to decide

1. **Hook the `0xdbf3ef0` deserializer's result**, or the first read of `local_volumes`, and log each (user id, volume) at startup. If it shows >200, the local store keeps the boost and something later overwrites it.
2. **Hook the local volume setter on 989** (find it from the slider's change handler, as `0x530112e` on 321). Log every call with its value and `_ReturnAddress()` from startup to READY plus a few seconds. A call with 200 for a boosted user, from outside the slider, is the overwrite path; its return address names the caller to patch, as Vencord does in MediaEngineStore.
3. **Log the user settings proto**, both sent and received:
   - REST `PATCH /users/@me/settings-proto/1` and the gateway `USER_SETTINGS_PROTO_UPDATE` / READY `user_settings_proto` (the http/gateway hooks exist).
   - Decode `audio_context_settings` and record whether a boosted user's volume goes out and comes back as >200 or 200.
   - This shows whether the clamp is on send (fix: send ≤200 and keep the local value, as Vencord does) or on apply.
4. If 1 shows 200 already at load: the save path clamps. Log the serializer's input (the persisted voice struct's writer, near `0xdbee510` / `0xdbf3ef0`).
