# DontRoundMyTimestamps, ForceOwnerCrown, AlwaysExpandRoles (Phoenix 2.0.101321): research

Static analysis of `sandbox-phx/Discord.exe` (image base 0x140000000; every address is an RVA). Read-only, nothing
was run. Each claim is marked **high** (read in the disassembly), **medium** (strong inference) or **guess**.
Functions were mapped to
source files with `tools/xref.py` and Rust panic `Location`s, which give `file.rs:line` for most functions.

## TL;DR

| plugin | where | what to change | conf. |
|---|---|---|---|
| DontRoundMyTimestamps | `intl/src/relative.rs`, `0xc067227` (moment-style duration bucketing) | retarget its 6 `call round` (`0x10d0c030`) to `floor` (`0x10d03750`), plus 2 small fixes in the refresh-time helper `0xc0685f2` | high |
| AlwaysExpandRoles | role-count helper `0xcb11fce` and its one caller `0x1208d0a` (profile card) | 3 one-byte patches: `xor r11b,1` -> `xor r11b,0`, `cmovne` -> `cmovae`, caller `cmovne` -> `cmovo` | high (same recipe as Sunbird's `expand-profile-roles` tweak, checked against this build) |
| ForceOwnerCrown | member-row renderers `0xbd8f440`, `0xbd93a0b`, `0xf4dd4f9` | the "Server Owner" crown label is built iff `props->is_owner` (byte `props+0x29e`) and one Option is None. `is_owner` comes from the member-list row item (byte `+3`). The code that sets that byte, and any "large server" or hoisted-admin rule, was **not found** | gate medium, upstream rule unknown |

---

## 1. DontRoundMyTimestamps

Vencord calls `moment.relativeTimeRounding(Math.floor)`. Phoenix has a native port of moment's `relativeTime` in the
`intl` crate (`crates/intl/src/relative.rs`), with the same thresholds and constants. (high)

### 1.1 Functions

| RVA | role | conf. |
|---|---|---|
| `0xc067227` | **bucket(out, f64 secs /*xmm1*/, bool alt /*r8b*/)**. Size 0x25e, no panics. Callers: `0xc06872e`, `0xc0685f2` | high |
| `0xc06872e` | format(out, …, f64 secs /*xmm3*/, [rsp+0x28] alt, [rsp+0x30] **tense** (0 = bare "5 minutes", 1 = past "… ago", 2 = future "in …"; it indexes 0x2b0-byte string tables: singular forms at +0xcb0, plural forms at +0xd10, overrides at +0xf50)). Calls `0xc067227`. `relative.rs:709,720` | high |
| `0xc0676c6` | **suffixed wrapper**: `(out, rdx, r8, i64 delta_secs /*r9*/, [rsp+0x28] alt)`. tense = `(delta>0)+1`, secs = abs(delta). 12 callers. One of them, `0xa04b9d0`, is reached from `dd-message-row/.../message_row.rs`, pins and chat selection (via `0xaec74b0`), and from the `0xaef3eb0`/`0xaec65d0` chain. That is the likely `<t:x:R>` path. The others are settings (games, devices), group DM, game discovery, safety standing, devtools, the new-message view | medium-high |
| `0xc0677d9` | bare wrapper: u64 secs in r9 -> f64, tense 0 (no suffix). Its callers are `0xf2c1280` (`crates/markup/src/system.rs`: system messages such as call duration) and `0xc1bc960`. **Not** the `<t:R>` path | high |
| `0xc0685f2` | **next_change(u64 secs /*rcx*/, flag /*edx*/) -> u64**: the elapsed second at which the label will next change (refresh scheduling). `relative.rs:674`. Callers `0xc068703`, `0xc1f3a40`, `0xc313b45`, `0xc313c9c` | high |
| `0x10d0c030` | CRT `round(double)` (shift + `adc`, half away from zero). **714 callers: do not hook it globally.** No .pdata entry (leaf) | high |
| `0x10d03750` | CRT `floor(double)`: dispatcher, SSE4.1 path is `roundsd xmm0,xmm0,9` at `0x111cbaa0`. 357 callers | high |
| `0x10d03730` | CRT `ceil(double)` (`roundsd …,0x0a` at `0x111cbac0`) | high |

### 1.2 What `0xc067227` does (exact moment.js port)

```
// out: { u64 unit /*0=s 1=m 2=h 3=d 4=M 5=y*/, u64 has_count, f64 count }
s  = round(secs)                    // call @0xc06729f
m  = round(secs / 60)               // call @0xc0672b1
h  = round(secs / 3600)             // call @0xc0672c7
d  = round(secs / 86400)            // call @0xc0672dd
Mo = round(days * 4800 / 146097)    // call @0xc0672fa   (days = secs/86400, unrounded)
y  = round(Mo_raw / 12)             // call @0xc067310
ss = alt ? -1 : 44;  sT = alt ? 60 : 45
if s <= ss         -> {0, 0}        "a few seconds"
elif s < sT        -> {0, 1, s}     "{n} seconds"
elif m <= 1        -> {1, 0}        "a minute"
elif m < sT         -> {1, 1, m}     minutes end where seconds do: 60 with alt, else 45
elif h <= 1        -> {2, 0};  elif h < 22 -> {2, 1, h}
elif d <= 1        -> {3, 0};  elif d < 26 -> {3, 1, d}
elif Mo <= 1       -> {4, 0};  elif Mo < 11 -> {4, 1, Mo}
elif y <= 1        -> {5, 0};  else        -> {5, 1, y}
```

Unit seconds table at `0x15dadc00`: `1, 60, 3600, 86400, 2629746, 31556952` (moment's month and year). The
format step truncates the stored f64 with `cvttsd2si`, so the rounding happens only in those six calls. (high)

### 1.3 Change: floor instead of round

**Option A, byte patches (smallest):** retarget each `E8 rel32` from `round` to `floor`. New bytes:

| site | original | patched |
|---|---|---|
| `0xc06729f` | `e88c4dca04` | `e8acc4c904` |
| `0xc0672b1` | `e87a4dca04` | `e89ac4c904` |
| `0xc0672c7` | `e8644dca04` | `e884c4c904` |
| `0xc0672dd` | `e84e4dca04` | `e86ec4c904` |
| `0xc0672fa` | `e8314dca04` | `e851c4c904` |
| `0xc067310` | `e81b4dca04` | `e83bc4c904` |

That alone ports the plugin: "7.6 years" shows "7 years". The input is non-negative (the callers convert a u64), so
floor equals trunc.

**Refresh helper `0xc0685f2`.** It assumes rounding. For a labelled count it returns
`ceil((round(secs/unit) + 0.5) * unit)`; for a singular label ("a minute", "an hour"…) it returns
`ceil(1.5 * unit)`; then `max(secs+1, that)`. With floor the label really flips at `(floor+1)*unit` and at
`2*unit`. If you leave it alone, the label is still correct whenever it is redrawn, but:
- counts: the next refresh lands at the half-unit point, which is earlier than the real flip. The next refresh
  then lands half a unit **after** the real flip, so the label can lag by up to half a unit;
- singular labels: after `1.5*unit` the helper returns `secs+1`, so the label refreshes every second until
  `2*unit`. That is 30 s of per-second refreshes for "a minute" and 30 min of them for "an hour". It wastes
  work but gives no wrong text.

Two extra patches make it exact:
- `0xc06865b` `call round` -> `call floor`;
- `0xc068660` `addsd xmm0,[rip+…0.5]`: point the disp32 at the existing 1.0 constant
  `0x115f7340` (its displacement is at `0xc068664..67`);
- optional: `0xc068673` `mulsd xmm7,[1.5]` -> a 2.0 constant (`0x11875938` holds 2.0, 87
  code refs): new disp = `0x11875938 - 0xc06867b`.

**Option B, MinHook:** replace `0xc067227` with a C++ copy of the pseudo-code above that uses `floor`, and replace
`0xc0685f2` with "call the (hooked) bucket; count -> `(floor(secs/unit)+1)*unit`, singular -> `2*unit`, seconds ->
45; return `max(secs+1, ceil(x))`". Both are pure leaf-like functions with simple ABIs. Toggling is cleaner than
with byte patches.

**Confidence:** high that every caller of the `relative.rs` formatter (both wrappers) goes through the six rounding
sites. Medium-high that `<t:R>` uses `0xc0676c6` (seen via `0xa04b9d0` <- message_row/pins). Not checked: whether
some other label in the client computes relative time without this crate. `0xc05ff32` (`relative.rs:421-427`) has
no `round` call (it is a calendar-style formatter), so it needs no patch. `CONJURE_DURATION_*_AGO` and `DESKTOP_UPDATES_CHECKED_AGO` use their own i18n keys and were not
checked.

### 1.4 Verify live

1. Send `<t:UNIX:R>` for "now − 7 years − 8 months". Stock shows "8 years ago"; patched should show "7 years ago".
   Also check the future form: "in 2 years" for +2.7 y.
2. Edge: `now − 90 s`. Stock shows "2 minutes ago"; patched shows "a minute ago" until 120 s.
3. Breakpoint `0xc0676c6` while a `<t:R>` message is on screen to confirm it is the path (r9 = signed delta). Then
   breakpoint `0xc067227` and check xmm1 = |delta| and r8b = 0.
4. With the refresh patches, watch a "1 minute ago" label flip at exactly 120 s.

---

## 2. AlwaysExpandRoles

The profile card draws N roles plus a "View All Roles" / "Collapse Roles" toggle (`COLLAPSE_ROLES`,
`VIEW_ALL_ROLES`). Since 2.0.101056 the count logic sits in a small helper. Sunbird's
`crates/sigs/src/locate/profile_roles.rs` (`split_toggle`) describes this layout. I re-derived it on 2.0.101321 and
the shape matches. (high)

### 2.1 Chain

| RVA | role | conf. |
|---|---|---|
| `0xcb09a7b` | toggle label builder (loads `Collapse Roles` @`0x15f192f0`, `View All Roles` @`0x15f1929d`) | high |
| `0xcb0aa93` | profile roles list (only caller of the label fn) | high |
| `0x12033fd` | roles section, `dd-profile/src/nav/profile/card_body.rs`. Callers `0x11e9a4d` (about.rs), `0x1209474`, `0x120955f` | high |
| `0x1208d0a` | profile card builder (size 0x6b18). The expanded byte lives in its state at `[r12+0x26ff]` | high |
| `0xcb11fce` | **role-count helper** (single caller `0x1209393`). `(out, roles*, total /*r8*/, visible_collapsed /*r9*/, f32 /*stack*/, u8 expanded /*[rsp+0x30] at entry*/)` | high |

Helper logic: it is collapsed when `expanded` is 0 and `total` differs from `visible` (the `xor` at `0xcb12005`), and it
shows `total` when expanded, else `visible` (the `cmovne` at `0xcb12016`).
The caller, after the helper returns: if the helper gave a toggle, the expanded byte ([r12+0x26ff]) is passed to the
section as its toggle state, else 2 (no toggle button). The `cmovne` that picks it is at `0x12093e9`.

### 2.2 Patches (3 bytes)

| RVA | original | patched | effect |
|---|---|---|---|
| `0xcb12008` | `01` (imm of `xor r11b,1`) | `00` | collapsed flag = expanded byte (0 here, since nothing can set it) |
| `0xcb12018` | `45` (`cmovne`) | `43` (`cmovae`) | after `test`, CF=0, so it always moves: shown = total |
| `0x12093eb` | `45` (`cmovne`) | `40` (`cmovo`) | after `test`, OF=0, so it never moves: toggle state stays 2 (no button) |

Difference from Vencord: Vencord only defaults the state to expanded, so a "Collapse Roles" button remains. These
patches remove the toggle entirely, as Sunbird does. To keep a working collapse button instead, set the default
of the state byte `+0x26ff` to 1 where the card state is created (not located), or hook `0xcb11fce` and force its
`expanded` stack argument to 1 while leaving the caller alone.

The `0x12093eb` patch rewrites one byte inside an instruction, so it is atomic. No alignment concern.

### 2.3 Verify live

1. Open a profile popout of someone with more roles than fit. Stock shows "View All Roles". Patched should show
   every role and no toggle.
2. Breakpoint `0xcb11fce` and check r8 (total) > r9 (visible) and `[rsp+0x30]` = 0 on entry.
3. Check the other two section callers (`0x11e9a4d` about tab, `0x120955f`): they pass no helper result, so they
   should be unaffected.

---

## 3. ForceOwnerCrown

### 3.1 Where the crown label is gated (high for the code read, medium that it is the crown icon gate)

`GUILD_OWNER` / `GROUP_OWNER` tooltip helper:

| RVA | role |
|---|---|
| `0xf4ec8a4` | `owner_tooltip(out, guild_id /*rdx*/)`: rdx≠0 -> intl `GUILD_OWNER` "Server Owner", else `GROUP_OWNER` "Group Owner" (via `0x95b21b0`) |

Its three callers are the member-row renderers (all build `"member-row"` elements):

| renderer | reached from | crown test |
|---|---|---|
| `0xbd8f440` | closure `0xbd8f179` <- `0xbd99226` (`dd-channel-members/src/hosted_row.rs:120`) | `0xbd8fe73 cmp byte [rbp+0x764],0 ; je` then `0xbd8fe7c cmp byte [rbp+0x340],0xff ; jne` |
| `0xbd93a0b` | `0xbd8f23c`/`0xbd8f2ff` <- `0x10611e69` (`mana_member_list.rs:1303/1939`) | same pattern (`0xbd94491` is the tooltip call) |
| `0xf4dd4f9` | `0xf4daea3` <- `0xf4dcb3f` (channel-members-view) | `0xf4ddf79 cmp byte [rbp+0x749],0 ; je` then `0xf4ddf82 cmp byte [rbp+0x310],0xff ; jne` |

Signature (all three, Win64): `(out, const MemberRowProps* props /*rdx*/, r8, r9, [rsp+0x28]…)`. `MemberRowProps` is
~0x2a8 bytes:
- `+0x00`, `+0x08`: passed as rdx/r8 to the tooltip, which only tests rdx≠0 (guild vs group DM). Probably
  `Option<GuildId>` as tag + id or id + extra. **Not settled**, so check it live before using it as the guild id;
- `+0x68..+0x220` a 0x1b8-byte "member looks" block built by `0xf4e8075` (`member_looks.rs`);
- `+0x270` u64: row item `+0x10` copied here (`0xbd992a5` -> `0xbd9957a`), read by the renderer at `[rdx+0x270]`.
  Probably the **user id** (medium);
- **`+0x29e` u8 `is_owner`** (copied to `[rbp+0x764]` / `[rbp+0x749]`);
- `+0x2a3` u8 checked by the closures.

The tooltip condition is `props->is_owner && looks_option_at(props+0x1e8) is None`. What I traced is where the
"Server Owner" label Option (`[rbp+0x3d8]`, 0xff = None) is built. I did not trace its consumer or the Crown
icon itself. It is very likely the same decoration (label + icon), but the gate is **medium**, not high. The second operand is cloned by
`0x17f5db` from the looks block (offset 0x180) and has tag 0xff = None. Its meaning is unknown (guess: another
decoration that takes the same slot). (high for the structure, guess for its meaning)

### 3.2 Where `is_owner` comes from (medium)

Both builders copy `is_owner` from the **member-list row item** (byte `+3`, tag byte `+0` == 1 for members):
- `0xbd99226`: `movzx edx, word [r13+2]` -> `props+0x29d/+0x29e` (`0xbd994ef`, `0xbd995ed`);
- `0x10611e69`: `mov al,[r13+3]` (`0x10612952`) -> `props+0x29e` (`0x10612a66`).

The row item comes from `0xc0fd4e0` (`crates/api/src/views/members_sparse.rs:113`): a binary search over sorted user
ids that returns `Rc` payload + 0x10. **I did not find where the row's `+3` byte is computed.** I scanned the
`channel-members`, `channel-members-view`, `api/views/members*.rs` and `state-core/member_list.rs` functions for
stores at item+3 / Rc+0x13 and for member-count thresholds (1000, 250, 100, …) and found nothing that fits. So it is
**not established** whether Phoenix hides the crown in large servers at all, or which rule it uses. Candidates:
member count, lazy/op-14 list, or (unconfirmed recollection of stock Discord) hiding the crown when the server has a
**hoisted role with Administrator**. The threshold scan only covered numeric member-count rules.

### 3.3 Hook options

1. **Renderer-entry hook (recommended to try first):** MinHook `0xbd8f440`, `0xbd93a0b`, `0xf4dd4f9`. On entry,
   `rdx` = props. Set `*(u8*)(rdx+0x29e) = (owner_id(guild) == *(u64*)(rdx+0x270))`. This needs the guild id
   encoding at `props+0/+8` confirmed, and a guild-store lookup for `owner_id` (not mapped). The
   props pointer is a caller temporary, so writing to it is safe for one call. (medium)
2. **Upstream fix:** find the writer of row item byte `+3`. Next step: a hardware write breakpoint on `item+3` for
   the owner's row in a big server, or follow `0xc146290` (members_sparse builder, 0x2998 bytes, callers
   `0x83e5e07`, `0x842ee47`) into its callees `0xc0d7da0`, `0xc102320`, `0xc138530`. Row items are inline
   0x70-byte records (`imul 0x70` at `0xc0acaed`). A static scan of `0xc0a0000-0xc210000` for a `[reg+3]` byte
   store next to a `[reg+0x10]` id store is the remaining static route. If a count, "lazy list" or admin check
   gates the comparison, patch that branch. (guess)
3. Do not patch `je` at `0xbd8fe7a`: that would draw the crown on every member.

### 3.4 Verify live

1. **First, find out whether there is anything to fix.** Test (a) a server with more than 1000 members whose owner
   is visible in the member list, and (b) servers with and without a **hoisted role that has Administrator**.
   Testing only (a) can give a false "not needed". Report "not needed" only if Phoenix shows the crown in all
   cases.
2. If the crown is missing, breakpoint `0xbd8fe73` (or `0xbd94491` / `0xf4ddf79`) on the owner's row:
   - `[rbp+0x764]==0`: the upstream byte is the gate. Do 3.3 option 1 or 2.
   - `[rbp+0x764]==1` and `[rbp+0x340]!=0xff`: the second condition hides it. Identify that Option.
3. Check the same owner in a small server shows the crown (sanity check of the decision point).

---

## Notes

- Other `GUILD_OWNER` refs (`0x442ae42` boosting/monetization_creators.rs, `0x4ad0eda` safety mod_view panels.rs)
  are settings and mod-view labels, not the crown.
- There are two copies of the intl crate's date code (`0xc05…` and `0xd47…`). Only the `0xc05…` copy has
  `relative.rs`.
- `0x15d15622…` / `0x16118…` hold the English relative strings ("a few seconds ago", "in {n} years", …) used through
  the per-locale tables. They are referenced only through table pointers, not directly by code.
