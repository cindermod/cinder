//! Lists and panels on Linux: the member list's, DM list's and channel list's rows, the voice rows'
//! names, the account panel's cards, and the functions behind the native plugins that change such
//! places. No Python finder, cinder-scan only (patcher/cinder_symbols.py LINUX_RUST_ONLY).
//!
//!   - channel_list_item: the sidebar item's builder, `(&item, ...)`, the function using
//!     "sidebar-channel" and "APP_CHANNEL_APP_RUNNING" that builds no "ch-name" label; fields
//!     channel_item_id and channel_item_name, the item's channel id and name.
//!   - channel_list_label: the name label of a channel row, `(out, &ElementId, ArcInner<str>*, len)`,
//!     called with the key "ch-name" by the row builder (the function with the row's buttons
//!     "ch-chat-ix" and "ch-inv-ix").
//!   - channel_list_click: what a click on a voice or stage channel's row runs, `(&mut Window, &mut App,
//!     &row, ..)`. Its fourth argument is not the event here; click_event_now, `(out Option<ClickEvent>)`,
//!     gives the one being handled.
//!   - channel_list_msg: what handles a message a row of the list sends, `(&captures, &AnyMsg, &mut Window,
//!     &mut App)`: a text channel's click is the message "open", kind 1 with the channel's id at +0x18.
//!   - member_row_a..d: the member rows' builders, `(out, &props, ...)`, in address order; fields
//!     member_row_*_name, where each one's props hold the shown name.
//!   - dm_row_render: `(out, &DmRowView, &row, &mut Window, &mut Context)`; fields dm_row_channel and
//!     dm_row_name, the row's channel id and name (an Arc<str>).
//!   - voice_user_row, voice_name_leaf, role_text_color: a voice row, the closure that styles its
//!     name, and the Div::text_color that uses.
//!   - voice_name_styled: what makes the name's element of the voice rows in the channel list,
//!     `(out, &key, element, &style, ..)`; the style has the name's colours, the guild and the user.
//!   - user_panels_child_call, user_panels_child: the call that puts the first card into the account
//!     panel's host, and what it calls, a copy of ui_child_any.
//!   - typing_dots_anim, typing_dots_anim_ret: gpui's animation driver as the typing dots call it.
//!   - rtc_panel_text, rtc_status_label: the voice panel's status line.
//!   - slider_new, volume_slider_call_ret, volume_to_slider_position: a user's volume slider.
//!   - profile_roles_count, profile_roles_section: a profile's list of roles.
//!   - forum_default_layout, forum_default_sort: a forum's defaults, `(store, channel id)`.
//!   - user_profile_open: `(&mut Window, &request, &mut App, &entity)`.
//!   - dm_sort_key, dm_order_update, dm_order_rebuild: the DM list's order. On Linux the update is
//!     inlined into the function that keeps every order of the state, `(out, &mut State, ...)`; that
//!     one is dm_order_update here. Fields dm_key_flag, dm_key_channel (the key's) and
//!     dm_order_version, the state's counter whose change makes every order be built anew.
//!
//! What the runtime takes for granted about arguments and layouts is checked here in the code that
//! uses it. Every step must give exactly one answer, or the finder misses.
use super::native;
use super::util::{one, parse_int, rip_target, rmatch, Fields, Miss, Scan, DESKTOP_SRC, R};
use crate::dis::Ins;
use crate::miss;
use std::collections::BTreeSet;
use std::sync::Arc;

const CRATES_SRC: &str = "external/+desktop_crates+ld_desktop_src/misc/incubator/libdiscord/crates/";
const MEMBER_ROWS: [&str; 4] = ["member_row_a", "member_row_b", "member_row_c", "member_row_d"];

pub fn symbol(s: &Scan, name: &str) -> R<u64> {
    Ok(match name {
        "channel_list_item" => item(s)?.0,
        "channel_list_label" => label(s)?,
        "channel_list_click" => click(s)?.0,
        "click_event_now" => click(s)?.1,
        "channel_list_msg" => list_msg(s)?,
        "member_row_a" | "member_row_b" | "member_row_c" | "member_row_d" => {
            let k = MEMBER_ROWS.iter().position(|n| *n == name).unwrap();
            let rows = member_rows(s)?;
            match rows.get(k) {
                Some(r) => r.0,
                None => miss!("{name}: this build has {} member row builders", rows.len()),
            }
        }
        "dm_row_render" => dm_row(s)?.0,
        "voice_user_row" => voice(s)?.0,
        "voice_name_leaf" => voice(s)?.1,
        "role_text_color" => voice(s)?.2,
        "voice_name_styled" => voice_name_styled(s)?,
        "user_panels_child_call" => panels(s)?.0,
        "user_panels_child" => panels(s)?.1,
        "typing_dots_anim" => typing_dots(s)?.0,
        "typing_dots_anim_ret" => typing_dots(s)?.1,
        "rtc_panel_text" => call_timer(s)?.0,
        "rtc_status_label" => call_timer(s)?.1,
        "slider_new" => volume(s)?.0,
        "volume_slider_call_ret" => volume(s)?.1,
        "volume_to_slider_position" => volume_curve(s)?,
        "profile_roles_count" => roles(s)?.0,
        "profile_roles_section" => roles(s)?.1,
        "forum_default_layout" => forum(s)?.0,
        "forum_default_sort" => forum(s)?.1,
        "user_profile_open" => profile_open(s)?,
        "dm_sort_key" => dm_order(s)?.key,
        "dm_order_update" => dm_order(s)?.update,
        "dm_order_rebuild" => dm_order(s)?.rebuild,
        _ => return Err(Miss::Error(format!("lists has no {name}"))),
    })
}

pub fn item_fields(s: &Scan) -> R<Fields> {
    let v = item(s)?;
    Ok(vec![("channel_item_id".into(), v.1), ("channel_item_name".into(), v.2)])
}

pub fn member_fields(s: &Scan) -> R<Fields> {
    let names = ["member_row_a_name", "member_row_b_name", "member_row_c_name", "member_row_d_name"];
    Ok(member_rows(s)?.iter().zip(names).map(|(r, n)| (n.to_string(), r.1)).collect())
}

pub fn dm_row_fields(s: &Scan) -> R<Fields> {
    let v = dm_row(s)?;
    Ok(vec![("dm_row_channel".into(), v.1), ("dm_row_name".into(), v.2)])
}

pub fn dm_order_fields(s: &Scan) -> R<Fields> {
    let v = dm_order(s)?;
    Ok(vec![("dm_key_flag".into(), v.flag), ("dm_key_channel".into(), v.channel), ("dm_order_version".into(), v.version)])
}

// ---- reading code

fn is(x: &Ins, mnemonic: &str, op_str: &str) -> bool { x.mnemonic == mnemonic && x.op_str == op_str }

fn num(s: &str) -> i64 { parse_int(s).unwrap_or(-1) }

/// The one target of a `call` with a fixed one.
fn target(s: &Scan, x: &Ins) -> Option<u64> { s.lx_direct(std::slice::from_ref(x)).first().copied() }

/// The functions called in `ins` that start where they are called and are at most `max` bytes.
fn small_callees(s: &Scan, ins: &[Ins], max: u64) -> BTreeSet<u64> {
    s.lx_direct(ins).into_iter().filter(|&f| s.lx_fn(f).is_some_and(|(b, e)| b == f && e - b <= max)).collect()
}

/// Indexes of the instructions that load the address of the string `text` (which may go on).
fn loads(s: &Scan, ins: &[Ins], text: &str) -> Vec<usize> {
    let at: BTreeSet<u64> = s.strings(text).into_iter().collect();
    (0..ins.len()).filter(|&k| ins[k].mnemonic == "lea" && rip_target(&ins[k]).is_some_and(|t| at.contains(&t))).collect()
}

/// The functions using every one of `texts`.
fn using(s: &Scan, texts: &[&str]) -> BTreeSet<u64> {
    let mut it = texts.iter().map(|t| s.string_funcs(t));
    let first = it.next().unwrap_or_default();
    it.fold(first, |a, b| a.intersection(&b).copied().collect())
}

/// A register's 64-bit name, for a name of any width ("r13b", "r13d", "eax", "cl"); "" for no register.
fn wide(reg: &str) -> String {
    if let Some(m) = rmatch(r"(r\d+)[bwd]?$", reg) { return m[1].to_string(); }
    let base = match reg {
        "al" | "ax" | "eax" | "rax" => "rax",
        "bl" | "bx" | "ebx" | "rbx" => "rbx",
        "cl" | "cx" | "ecx" | "rcx" => "rcx",
        "dl" | "dx" | "edx" | "rdx" => "rdx",
        "sil" | "si" | "esi" | "rsi" => "rsi",
        "dil" | "di" | "edi" | "rdi" => "rdi",
        "bpl" | "bp" | "ebp" | "rbp" => "rbp",
        _ => "",
    };
    base.to_string()
}

/// The register an instruction writes (its first operand), as `wide`; "" for none.
fn writes(x: &Ins) -> String {
    if matches!(x.mnemonic.as_str(), "cmp" | "test" | "push" | "call" | "jmp") { return String::new(); }
    wide(x.op_str.split(',').next().unwrap_or(""))
}

/// Up to where `ins` first writes `reg` (a 64-bit name).
fn until_written<'a>(ins: &'a [Ins], reg: &str) -> &'a [Ins] {
    &ins[..ins.iter().position(|x| writes(x) == reg).unwrap_or(ins.len())]
}

/// The f32 or f64 constant `x` reads.
fn f32_at(s: &Scan, x: &Ins) -> Option<f32> {
    let b = s.img.read(rip_target(x)?, 4);
    Some(f32::from_le_bytes(b.get(..4)?.try_into().ok()?))
}
fn f64_at(s: &Scan, x: &Ins) -> Option<f64> {
    let b = s.img.read(rip_target(x)?, 8);
    Some(f64::from_le_bytes(b.get(..8)?.try_into().ok()?))
}

// ---- the channel list

const LABEL_KEY: &str = "ch-name";

/// The sidebar item's builder, its item's channel id and name.
fn item(s: &Scan) -> R<Arc<(u64, i64, i64)>> {
    s.memo("_lx_channel_item", || {
        let labels = s.string_funcs(LABEL_KEY);
        let f = one(using(s, &["sidebar-channel", "APP_CHANNEL_APP_RUNNING"]).difference(&labels).copied(), "channel_list_item")?;
        let (id, name) = item_layout(&s.lx_body(f, None)?)?;
        Ok((f, id, name))
    })
}

/// The builder keeps the id in a stack slot at once, and hands it on with the first text of the item
/// it copies: a SmolStr (24 bytes, tag 0x19 for a shared one, which it clones instead).
fn item_layout(ins: &[Ins]) -> R<(i64, i64)> {
    let first_call = ins.iter().position(|x| x.mnemonic == "call").unwrap_or(ins.len());
    let head = &ins[..first_call];
    let mut ids = BTreeSet::new();
    for (k, x) in until_written(head, "rdi").iter().enumerate() {
        let Some(m) = rmatch(r"(r\w+), qword ptr \[rdi \+ (0x[0-9a-f]+)\]$", &x.op_str).filter(|_| x.mnemonic == "mov") else { continue };
        let Some(y) = head.get(k + 1) else { continue };
        if let Some(t) = rmatch(&format!(r"(qword ptr \[rsp \+ 0x[0-9a-f]+\]), {}$", &m[1]), &y.op_str).filter(|_| y.mnemonic == "mov") {
            ids.insert((num(&m[2]), t[1].to_string()));
        }
    }
    let (id, slot) = one(ids, "channel_item_id: what the item builder keeps of its item")?;
    let kept = one(head.iter().filter(|x| x.mnemonic == "mov").filter_map(|x| rmatch(r"(r\w+), rdi$", &x.op_str).map(|m| m[1].to_string())),
                   "the item builder's item")?;
    // The first text: `lea rsi, [item + N]; cmp byte ptr [item + N], 0x19; je`.
    let text = ins.windows(2).enumerate().find_map(|(k, w)| {
        let m = rmatch(&format!(r"rsi, \[{kept} \+ (0x[0-9a-f]+)\]$"), &w[0].op_str).filter(|_| w[0].mnemonic == "lea")?;
        is(&w[1], "cmp", &format!("byte ptr [{kept} + {}], 0x19", &m[1])).then(|| (k, num(&m[1])))
    });
    let Some((k, name)) = text else { miss!("channel_item_name: the item builder copies no text of its item") };
    let after = &ins[k..(k + 40).min(ins.len())];
    let call = after.iter().position(|x| x.mnemonic == "call").unwrap_or(0);
    if !after[..call].iter().any(|x| is(x, "mov", &format!("rdi, {slot}"))) {
        miss!("channel_item_name: the item's text at {name:#x} does not go with its channel id");
    }
    Ok((id, name))
}

/// The row builder: the function with the buttons on a channel's row.
fn row_builder(s: &Scan) -> R<u64> { one(using(s, &["ch-chat-ix", "ch-inv-ix"]), "the channel row's builder") }

/// `label(out, &ElementId{ 5, id, "ch-name" }, ArcInner<str>*, len)`.
fn label(s: &Scan) -> R<u64> {
    let ins = s.lx_body(row_builder(s)?, None)?;
    let mut hits = BTreeSet::new();
    for k in loads(s, &ins, LABEL_KEY) {
        let run = &ins[k.saturating_sub(4)..(k + 16).min(ins.len())];
        let Some(end) = run.iter().position(|x| x.mnemonic == "call") else { continue };
        if !label_call(&run[..end]) { continue; }
        if let Some(f) = target(s, &run[end]) { hits.insert(f); }
    }
    one(hits, "channel_list_label")
}

/// Whether the instructions before a call build the ElementId the runtime reads (its kind 5, the
/// channel's id at +8, the static SmolStr "ch-name" at +0x10) and hand on a counted Arc and its length.
fn label_call(run: &[Ins]) -> bool {
    let Some(m) = run.iter().find_map(|x| rmatch(r"byte ptr \[(r\w+) \+ 0x10\], 0x18$", &x.op_str).filter(|_| x.mnemonic == "mov")) else { return false };
    let at = &m[1];
    let has = |mn: &str, pat: String| run.iter().any(|x| x.mnemonic == mn && rmatch(&pat, &x.op_str).is_some());
    has("mov", format!(r"qword ptr \[{at} \+ 0x18\], r\w+$")) && has("mov", format!(r"qword ptr \[{at} \+ 0x20\], 7$"))
        && has("mov", format!(r"qword ptr \[{at} \+ 8\], r\w+$")) && has("mov", format!(r"byte ptr \[{at}\], 5$"))
        && has("lock inc", r"qword ptr \[rdx\]$".into())
        && has("mov", r"rcx, qword ptr \[".into()) && has("mov", r"rsi, r\w+$".into()) && has("mov", r"rdi, r\w+$".into())
}

/// The row's click. Its builder hands the click's captures, 0x30 bytes with the channel's id at
/// +0x20, to a helper that boxes them; the closure's call only puts its arguments into another
/// order, `(&captures, x, window, app)` to `(window, app, &captures, x)`, and jumps there.
fn click(s: &Scan) -> R<Arc<(u64, u64)>> { s.memo("_lx_channel_click", || find_click(s)) }

fn find_click(s: &Scan) -> R<(u64, u64)> {
    const REORDER: [&str; 6] = ["rax, rsi", "r8, rdi", "rdi, rdx", "rsi, rcx", "rdx, r8", "rcx, rax"];
    let ins = s.lx_body(row_builder(s)?, None)?;
    let mut hits = BTreeSet::new();
    for (k, x) in ins.iter().enumerate().filter(|(_, x)| x.mnemonic == "call") {
        let before = &ins[k.saturating_sub(16)..k];
        let run = &before[before.iter().rposition(|y| y.mnemonic == "call").map_or(0, |j| j + 1)..];
        let Some(m) = run.iter().find_map(|y| rmatch(r"qword ptr \[rdx \+ 0x20\], (r\w+)$", &y.op_str).filter(|_| y.mnemonic == "mov")) else { continue };
        if m[1] == *"rsp" { continue; }
        let Some(f) = target(s, x).filter(|&f| s.lx_fn(f).is_some_and(|(b, e)| b == f && e - b <= 0x400)) else { continue };
        for v in s.lx_body(f, None)?.iter().filter(|x| x.mnemonic == "lea").filter_map(rip_target) {
            // {drop, 0x30, 8, call_once, call_mut, call}
            if v % 8 != 0 || s.qword(v + 8) != 0x30 || s.qword(v + 16) != 8 || s.qword(v + 32) != s.qword(v + 40) { continue; }
            let Some((b, e)) = s.lx_fn(s.qword(v + 40)) else { continue };
            let call = s.disasm(b, e.min(b + 0x20))?;
            if call.len() < 7 || call[6].mnemonic != "jmp" || !(0..6).all(|i| is(&call[i], "mov", REORDER[i])) { continue; }
            if let Some(t) = parse_int(&call[6].op_str) { hits.insert(t as u64); }
        }
    }
    let f = one(hits, "channel_list_click")?;
    if !s.lx_fn(f).is_some_and(|(b, _)| b == f) { miss!("channel_list_click: {f:#x} is not a function"); }
    // With a key held, the click asks for the event at once, an Option whose None is 0xff at +0x2e.
    let mut events = BTreeSet::new();
    for c in small_callees(s, &s.lx_body(f, None)?, 0x800) {
        if let Some(t) = event_getter(&s.lx_body(c, Some(0x80))?).and_then(|x| target(s, &x)) { events.insert(t); }
    }
    let event = one(events, "click_event_now")?;
    // gpui's ClickEvent: +0x2e is 0 or 1 for the mouse's, whose count is at +8, 2 for a key's, 3 for a screen reader's.
    if s.lx_scan(r"\x80\x7e\x2e\x02\x74.\x48\x83\x7e\x08\x01", None, None).is_empty() {
        miss!("channel_list_click: the click event is not laid out as known");
    }
    Ok((f, event))
}

/// The call that fills an Option<ClickEvent>, looked at right after.
fn event_getter(ins: &[Ins]) -> Option<Ins> {
    ins.windows(4).find_map(|w| {
        let m = rmatch(r"(r\w+), \[rsp \+ 0x[0-9a-f]+\]$", &w[0].op_str).filter(|_| w[0].mnemonic == "lea")?;
        (is(&w[1], "mov", &format!("rdi, {}", &m[1])) && w[2].mnemonic == "call" && is(&w[3], "cmp", &format!("byte ptr [{} + 0x2e], 0xff", &m[1])))
            .then(|| w[2].clone())
    })
}

/// The handler of the list's messages. A row of a text channel, thread or category sends its list a
/// message, an Arc<dyn Any> `(ptr, vtable)`; the handler gets the ChannelListMsg out of it (the only
/// function naming the type, in the panic of a wrong one), copies it and hands the copy to the view.
/// The same closure exists for another view, so its hand-over has to name ChannelListManaView.
fn list_msg(s: &Scan) -> R<u64> {
    const VIEW: &str = "discord_desktop_channel_list::mana_list::ChannelListManaView";
    let get = one(s.string_funcs("discord_desktop_channel_list_view::msg::ChannelListMsg"), "the channel list's message")?;
    if !msg_getter(&s.lx_body(get, None)?) { miss!("channel_list_msg: the message is not in its Arc as known"); }
    let views = s.string_funcs(VIEW);
    let mut hits = BTreeSet::new();
    for site in s.lx_callers(get) {
        let Some((f, e)) = s.lx_fn(site).filter(|(b, e)| e - b <= 0x100) else { continue };
        // {drop, size, 8, call_once, call_mut, call}
        if !s.qword_hits(f).iter().any(|&at| s.qword(at + 8) == f && s.qword(at.wrapping_sub(16)) == 8) { continue; }
        let Some((copy, hand)) = msg_handler(&s.disasm(f, e)?, get, &|x| target(s, x)) else { continue };
        let mut reached = BTreeSet::from([hand]);
        for _ in 0..2 {
            for g in reached.clone() { reached.extend(small_callees(s, &s.lx_body(g, None)?, 0x400)); }
        }
        if reached.intersection(&views).next().is_some() { hits.insert((f, copy)); }
    }
    let (f, copy) = one(hits, "channel_list_msg")?;
    let whole = s.func_of(copy)?;
    let open = super::menus::switch_table(&s.disasm(copy, copy + 0x40)?)
        .and_then(|(table, _)| super::menus::case(s, table, 1, whole));
    let Some(at) = open else { miss!("channel_list_msg: no copy of the message \"open\"") };
    if !opens(&s.disasm(at, (at + 0x40).min(whole.1))?) { miss!("channel_list_msg: the message \"open\" is not laid out as known"); }
    Ok(f)
}

/// Whether the function that gets a message out of its Arc finds it where the runtime does: behind
/// the two counts, aligned as the vtable says.
fn msg_getter(ins: &[Ins]) -> bool {
    let run = ["rax, qword ptr [rdi]", "rcx, qword ptr [rdi + 8]", "rdx, qword ptr [rcx + 0x10]"];
    let Some(i) = ins.windows(3).position(|w| (0..3).all(|k| is(&w[k], "mov", run[k]))) else { return false };
    let rest = &ins[i + 3..ins.len().min(i + 8)];
    rest.len() == 5 && is(&rest[0], "dec", "rdx") && is(&rest[1], "and", "rdx, 0xfffffffffffffff0")
        && rest[2].mnemonic == "lea" && rmatch(r"r\w+, \[rax \+ rdx\]$", &rest[2].op_str).is_some()
        && rest[3].mnemonic == "add" && rest[3].op_str.ends_with(", 0x10")
}

/// The handler's two calls after `get` gave it the message (its second argument): the copy's, and
/// the hand-over's.
fn msg_handler(ins: &[Ins], get: u64, target: &dyn Fn(&Ins) -> Option<u64>) -> Option<(u64, u64)> {
    let calls: Vec<usize> = (0..ins.len()).filter(|&k| ins[k].mnemonic == "call").take(3).collect();
    let [a, b, c] = calls[..] else { return None };
    (target(&ins[a]) == Some(get) && ins[..a].iter().any(|x| is(x, "mov", "rdi, rsi")) && ins[a..b].iter().any(|x| is(x, "mov", "rsi, rax")))
        .then_some(())?;
    Some((target(&ins[b])?, target(&ins[c])?))
}

/// Whether this case of the message's copy is "open"'s: a flag at +1, an Option of two words at +4,
/// the channel's id at +0x18, and the kind 1.
fn opens(ins: &[Ins]) -> bool {
    let Some(m) = ins.first().filter(|x| x.mnemonic == "mov").and_then(|x| rmatch(r"r\w+, qword ptr \[(r\w+) \+ 0x18\]$", &x.op_str)) else { return false };
    let end = ins.iter().position(|x| x.mnemonic == "jmp").unwrap_or(ins.len());
    ins[..end].iter().any(|x| is(x, "cmp", &format!("dword ptr [{} + 4], 1", &m[1])))
        && ins[..end].iter().any(|x| x.mnemonic == "mov" && rmatch(r"byte ptr \[r\w+\], 1$", &x.op_str).is_some())
}

// ---- the member list

/// The member rows' builders with where their props hold the shown name, in address order.
fn member_rows(s: &Scan) -> R<Arc<Vec<(u64, i64)>>> {
    s.memo("_lx_member_rows", || {
        let mut out = Vec::new();
        for f in s.string_funcs("member-row") {
            let Some((b, e)) = s.lx_fn(f) else { continue };
            if e - b < 0x2000 { continue; }   // helpers of a row
            out.push((f, member_name(&s.disasm(b, b + 0x100)?)?));
        }
        if out.is_empty() || out.len() > MEMBER_ROWS.len() { miss!("member rows: {} builders", out.len()); }
        Ok(out)
    })
}

/// Where a row's props (its second argument) hold the name. Each builder first copies the props out,
/// in the props' order around the name: the name N (24 bytes), the user's id at N + 0x30, and from
/// N + 0x58 on the flags, one byte each, is_owner (the crown) being the seventh. The guild's id is an
/// Option at the start. The runtime counts on all of these.
fn member_name(ins: &[Ins]) -> R<i64> {
    let ins = until_written(ins, "rsi");
    let reads = |pat: &str| -> BTreeSet<i64> { ins.iter().filter_map(|x| rmatch(pat, &x.op_str).map(|m| num(&m[1]))).collect() };
    let words = reads(r"r\w+, qword ptr \[rsi \+ (0x[0-9a-f]+)\]$");
    let flags = reads(r"\w+, byte ptr \[rsi \+ (0x[0-9a-f]+)\]$");
    let name = one(reads(r"xmm\d+, xmmword ptr \[rsi \+ (0x[0-9a-f]+)\]$").into_iter()
        .filter(|n| words.contains(&(n + 0x10)) && words.contains(&(n + 0x30)) && (0x58..0x5f).all(|f| flags.contains(&(n + f)))),
        "a member row's name")?;
    if !ins.iter().any(|x| x.mnemonic == "mov" && rmatch(r"r\w+, qword ptr \[rsi\]$", &x.op_str).is_some()) {
        miss!("a member row's props do not begin with the guild");
    }
    Ok(name)
}

// ---- the DM list's rows

fn dm_row(s: &Scan) -> R<Arc<(u64, i64, i64)>> {
    s.memo("_lx_dm_row", || {
        let f = one(using(s, &["dm-wave-sending", "CLOSE_DM"]), "dm_row_render")?;
        let (channel, name) = dm_row_layout(&s.lx_body(f, Some(0x300))?)?;
        Ok((f, channel, name))
    })
}

/// The render's row (its third argument, kept in a stack slot): its first reads are the channel's id
/// and the name, an Arc<str> it counts up, with the length after it.
fn dm_row_layout(ins: &[Ins]) -> R<(i64, i64)> {
    let slot = one(ins.iter().take(30).filter(|x| x.mnemonic == "mov")
        .filter_map(|x| rmatch(r"(qword ptr \[rsp \+ 0x[0-9a-f]+\]), rdx$", &x.op_str).map(|m| m[1].to_string())), "the DM row's third argument")?;
    let load = format!(r"(r\w+), {}$", regex::escape(&slot));
    let Some((k, row)) = ins.iter().enumerate().find_map(|(k, x)| rmatch(&load, &x.op_str).filter(|_| x.mnemonic == "mov").map(|m| (k, m[1].to_string()))) else {
        miss!("dm_row_render does not read its row")
    };
    let field = format!(r"(r\w+), qword ptr \[{row} \+ (0x[0-9a-f]+)\]$");
    let reads: Vec<(usize, String, i64)> = ins[k + 1..(k + 12).min(ins.len())].iter().enumerate().filter(|(_, x)| x.mnemonic == "mov")
        .filter_map(|(i, x)| rmatch(&field, &x.op_str).map(|m| (k + 1 + i, m[1].to_string(), num(&m[2])))).collect();
    let [channel, name, len, ..] = &reads[..] else { miss!("dm_row_render: its row's id and name not found") };
    if !is(&ins[name.0 + 1], "lock inc", &format!("qword ptr [{}]", name.1)) || len.2 != name.2 + 8 {
        miss!("dm_row_render: its row's name is not an Arc<str>");
    }
    Ok((channel.2, name.2))
}

// ---- voice rows

/// The voice row, the closure styling its name, and the text_color that calls.
fn voice(s: &Scan) -> R<Arc<(u64, u64, u64)>> {
    s.memo("_lx_voice_row", || {
        let rows = s.crate_location_funcs("discord-desktop-voice", "ui/sidebar_voice/rows.rs");
        let row = one(using(s, &["voice-user-name-leaf"]).intersection(&rows).copied(), "voice_user_row")?;
        let ins = s.lx_body(row, None)?;
        // The user is the fifth argument, its id at +0x48.
        let head = &ins[..ins.len().min(60)];
        let user = one(head.iter().filter(|x| x.mnemonic == "mov").filter_map(|x| rmatch(r"(r1[2-5]|rbx|rbp), r8$", &x.op_str).map(|m| m[1].to_string())),
                       "voice_user_row's user")?;
        if !head.iter().any(|x| x.mnemonic == "mov" && x.op_str.ends_with(&format!(", qword ptr [{user} + 0x48]"))) {
            miss!("voice_user_row: the user's id is not where it was");
        }
        let mut hits = BTreeSet::new();
        for f in small_callees(s, &ins, 0x200) {
            if s.lx_ncallers(f) != 1 { continue; }
            if let Some(c) = name_leaf(s, &s.lx_body(f, None)?)? { hits.insert((f, c)); }
        }
        let (leaf, colour) = one(hits, "voice_name_leaf")?;
        Ok((row, leaf, colour))
    })
}

/// text_color, if this is `leaf(out, in, env)`: env's first word points at "is speaking"; either way
/// the name gets a colour.
fn name_leaf(s: &Scan, ins: &[Ins]) -> R<Option<u64>> {
    let speaking = ins.windows(2).position(|w| is(&w[0], "mov", "rax, qword ptr [rdx]") && is(&w[1], "cmp", "byte ptr [rax], 0"));
    if !speaking.is_some_and(|k| k < 16) { return Ok(None); }
    let calls = s.lx_direct(ins);
    for &c in &calls {
        if calls.iter().filter(|&&d| d == c).count() != 2 || !s.lx_fn(c).is_some_and(|(b, e)| b == c && e - b <= 0x100) { continue; }
        if is_text_color(&s.lx_body(c, None)?) { return Ok(Some(c)); }
    }
    Ok(None)
}

/// The voice rows of the channel list are a view of their own, which gives the name's element a style:
/// {.., +0x80 guild, +0x88 user, +0x90 / +0x94 / +0x98 the colours of a name that stands out, is under
/// the mouse, or neither, +0x9c whether it stands out}.
fn voice_name_styled(s: &Scan) -> R<u64> {
    let row = voice(s)?.0;
    let mut hits = BTreeSet::new();
    for f in s.string_funcs("voice-user-name-leaf") {
        if f == row { continue; }
        let ins = s.lx_body(f, None)?;
        for k in loads(s, &ins, "voice-user-name-leaf") {
            if let Some(t) = style_call(&ins[k + 1..]).and_then(|x| target(s, x)) { hits.insert(t); }
        }
    }
    let f = one(hits, "voice_name_styled")?;
    let picks = s.lx_scan(r"\xbd\x90\x00\x00\x00\x80\xbe\x9c\x00\x00\x00\x00\x75.\xbd\x98\x00\x00\x00", None, None);
    let mut same = 0;
    for f in picks.into_keys() {
        same += s.lx_body(f, None)?.iter().any(|x| x.mnemonic == "lea" && x.op_str == "rbp, [rax*4 + 0x94]") as u32;
    }
    if same != 1 { miss!("voice_name_styled: a name's colour is picked as known in {same} places, not one"); }
    Ok(f)
}

/// After the name's key: the user's id (the key's third word) and the guild's put into the style, with
/// its three colours, and the call given the style as its fourth argument.
fn style_call(ins: &[Ins]) -> Option<&Ins> {
    let user = ins.iter().take(8).filter_map(|x| rmatch(r"qword ptr \[rsp \+ 0x[0-9a-f]+\], (r\w+)$", &x.op_str)).nth(1)?[1].to_string();
    let last = ins.iter().position(|x| is(x, "mov", &format!("qword ptr [rcx + 0x88], {user}")))?;
    let style = ins[..last].iter().rposition(|x| x.mnemonic == "lea" && x.op_str.starts_with("rcx, [rsp"))?;
    let set = |pat: &str| ins[style..last].iter().any(|x| x.mnemonic == "mov" && rmatch(pat, &x.op_str).is_some());
    let colours = [0x90, 0x94, 0x98].iter().all(|o| set(&format!(r"dword ptr \[rcx \+ {o:#x}\], e\w+$")));
    let guild = set(r"qword ptr \[rcx \+ 0x80\], r\w+$") && set(r"byte ptr \[rcx \+ 0x9c\], \w+$");
    let call = ins[last..].iter().position(|x| x.mnemonic == "call")? + last;
    (colours && guild && !ins[last..call].iter().any(|x| writes(x) == "rcx")).then(|| &ins[call])
}

/// Div::text_color(out, in, rgba): moves a Div of 0x88 bytes and sets its style's text colour.
fn is_text_color(ins: &[Ins]) -> bool {
    ins.iter().filter(|x| is(x, "mov", "edx, 0x88")).count() == 2
        && ins.windows(3).any(|w| is(&w[0], "mov", "dword ptr [rax + 0x88], 1") && is(&w[2], "movups", "xmmword ptr [rax + 0x8c], xmm0"))
}

// ---- the account panel

/// A function's instructions without what depends on where it is: calls, branches, constants.
fn shape(s: &Scan, f: u64) -> R<Vec<(String, String)>> {
    Ok(s.lx_body(f, None)?.into_iter().map(|x| {
        let near = x.op_str.contains("[rip") || matches!(x.mnemonic.as_bytes()[0], b'j') || x.mnemonic == "call";
        let op = if near { x.op_str.split(',').next().filter(|o| x.op_str.contains(',') && !o.contains("[rip")).unwrap_or("").to_string() } else { x.op_str };
        (x.mnemonic, op)
    }).collect())
}

/// The first card's call in the account panel's builder: `child(out, &host, &card)`, after the host is
/// made. The builder uses a copy of ui_child_any that differs from it only in what it calls.
fn panels(s: &Scan) -> R<Arc<(u64, u64)>> {
    s.memo("_lx_user_panels", || {
        let f = one(using(s, &["user-panels-host", "user-panels-card"]), "the account panel's builder")?;
        let ins = s.lx_body(f, None)?;
        let host = one(loads(s, &ins, "user-panels-host"), "the account panel's host")?;
        let any = native::symbol(s, "ui_child_any")?;
        let want = shape(s, any)?;
        let mut hits = Vec::new();
        for x in ins[host..].iter().filter(|x| x.mnemonic == "call") {
            let Some(t) = target(s, x).filter(|&t| s.lx_fn(t).is_some_and(|(b, e)| b == t && e - b <= 0x100)) else { continue };
            if t == any || shape(s, t)? == want { hits.push((x.address, t)); break; }
        }
        let (at, child) = one(hits, "the account panel's first card")?;
        let head = s.img.read(at, 2);
        if head.first() != Some(&0xe8) && head.as_ref() != b"\xff\x15" { miss!("user_panels_child_call: not a call the runtime can take over"); }
        Ok((at, child))
    })
}

// ---- the typing dots

/// gpui's animation driver and where the typing dots' call to it returns.
fn typing_dots(s: &Scan) -> R<Arc<(u64, u64)>> {
    s.memo("_lx_typing_dots", || {
        let there = s.crate_location_funcs("leyline", "typing_dots_native.rs");
        let there = if there.is_empty() { s.location_funcs_any(&format!("{DESKTOP_SRC}leyline/src\\typing_dots_native.rs")) } else { there };
        let mut hits = BTreeSet::new();
        for f in there {
            let ins = s.lx_body(f, None)?;
            if loads(s, &ins, "pulse").is_empty() { continue; }
            for (k, x) in ins.iter().enumerate().filter(|(_, x)| x.mnemonic == "call") {
                let Some(t) = target(s, x) else { continue };
                if ins.get(k + 1).is_some() && dots_call(&ins[k.saturating_sub(16)..(k + 6).min(ins.len())], k.min(16)) { hits.insert((t, x.address + x.size as u64)); }
            }
        }
        let (anim, ret) = one(hits, "typing_dots_anim")?;
        if !driver_exits(&s.lx_body(anim, None)?) { miss!("typing_dots_anim {anim:#x}: its way out without an animation is not as known"); }
        Ok((anim, ret))
    })
}

/// Whether the call at `ins[k]` hands on a spec of 0x50 bytes copied to the stack as its second
/// argument, and its two results, eax (running) and xmm0 (progress), are kept.
fn dots_call(ins: &[Ins], k: usize) -> bool {
    let before = &ins[..k];
    let Some(spec) = before.iter().rev().find_map(|x| rmatch(r"rsi, \[rsp \+ (0x[0-9a-f]+)\]$", &x.op_str).filter(|_| x.mnemonic == "lea").map(|m| num(&m[1]))) else { return false };
    let stores: BTreeSet<i64> = before.iter().filter(|x| x.mnemonic == "movaps")
        .filter_map(|x| rmatch(r"xmmword ptr \[rsp \+ (0x[0-9a-f]+)\], xmm0$", &x.op_str).map(|m| num(&m[1]))).collect();
    let after = &ins[k + 1..];
    (0..5).all(|i| stores.contains(&(spec + 16 * i)))
        && after.iter().any(|x| x.mnemonic == "mov" && x.op_str.ends_with("], eax")) && after.iter().any(|x| x.mnemonic == "movss" && x.op_str.ends_with("], xmm0"))
        && after.iter().any(|x| is(x, "test", "eax, eax"))
}

/// Whether the driver answers 0 for a spec with no duration: it takes the three-state value at +0x10
/// (its nanos at +0x18, less 1_000_000_000) in its first state, and a Duration of zero (secs at 0,
/// nanos at 8), to one way out that returns 0. The runtime makes the dots' spec such a one.
fn driver_exits(ins: &[Ins]) -> bool {
    let Some(spec) = ins.iter().take(16).find_map(|x| rmatch(r"(r\w+), rsi$", &x.op_str).filter(|_| x.mnemonic == "mov").map(|m| m[1].to_string())) else { return false };
    let at = |mn: &str, pat: &str| ins.iter().position(|x| x.mnemonic == mn && rmatch(pat, &x.op_str).is_some());
    let jump = |k: usize| ins.get(k + 1).filter(|x| x.mnemonic == "je").and_then(|x| parse_int(&x.op_str));
    let Some(state) = at("mov", &format!(r"e\w+, dword ptr \[{spec} \+ 0x18\]$")) else { return false };
    let near = &ins[state..(state + 8).min(ins.len())];
    if !near.iter().any(|x| x.mnemonic == "sub" && x.op_str.ends_with(", 0x3b9aca00")) { return false; }
    let Some(test) = near.iter().position(|x| is(x, "test", "eax, eax")).map(|j| j + state) else { return false };
    let Some(out) = jump(test) else { return false };
    let Some(nanos) = at("mov", &format!(r"(e\w+), dword ptr \[{spec} \+ 8\]$")) else { return false };
    let reg = ins[nanos].op_str.split(',').next().unwrap_or("").to_string();
    let after = &ins[nanos..(nanos + 14).min(ins.len())];
    let zero = after.iter().position(|x| is(x, "test", &format!("{reg}, {reg}"))).map(|j| j + nanos);
    if !after.iter().any(|x| x.mnemonic == "mov" && x.op_str.ends_with(&format!(", {spec}"))) || zero.and_then(jump) != Some(out) { return false; }
    let Some(o) = ins.iter().position(|x| x.address as i64 == out) else { return false };
    ins[o..(o + 5).min(ins.len())].iter().any(|x| x.mnemonic == "xor" && rmatch(r"(\w+), (\w+)$", &x.op_str).is_some_and(|m| m[1] == m[2]))
}

// ---- the voice panel's status line

/// `rtc_panel_text(out, state)` of the voice panel and `rtc_status_label(out String, u8 status, locale)`.
fn call_timer(s: &Scan) -> R<Arc<(u64, u64)>> {
    s.memo("_lx_rtc_panel", || {
        let panel: BTreeSet<u64> = {
            let mut v = BTreeSet::new();
            for f in s.string_funcs("voice-panel-slide") { v.extend(s.lx_direct(&s.lx_body(f, None)?)); }
            v
        };
        let mut hits = BTreeSet::new();
        for f in s.crate_location_funcs("discord-desktop-app-api", "voice/rtc_panel_text.rs") {
            if !panel.contains(&f) || s.lx_fn(f).is_none_or(|(b, _)| b != f) { continue; }
            for c in small_callees(s, &s.lx_body(f, Some(0x400))?, 0x200) {
                if is_status_label(&s.lx_body(c, None)?) { hits.insert((f, c)); }
            }
        }
        one(hits, "rtc_panel_text")
    })
}

/// Takes the status as a byte in its second argument, for a table of names (their lengths and addresses).
fn is_status_label(ins: &[Ins]) -> bool {
    let head = &ins[..ins.len().min(16)];
    head.iter().any(|x| is(x, "movzx", "eax, sil"))
        && head.iter().any(|x| x.mnemonic == "movzx" && rmatch(r"\w+, byte ptr \[rax \+ r\w+\]$", &x.op_str).is_some())
        && head.iter().any(|x| x.mnemonic == "mov" && rmatch(r"r\w+, qword ptr \[r\w+ \+ rax\*8\]$", &x.op_str).is_some())
}

// ---- a user's volume slider

/// The functions the user menu's volume item ("user-volume") calls, and its own.
fn volume_items(s: &Scan) -> R<BTreeSet<u64>> {
    let mut out = BTreeSet::new();
    for f in s.string_funcs("user-volume") {
        out.insert(f);
        out.extend(small_callees(s, &s.lx_body(f, None)?, 0x1000));
    }
    Ok(out)
}

/// `slider_new(out, f32 min, f32 max, f32 value)` and where the volume slider's call to it, the one
/// from 0 to 200, returns.
fn volume(s: &Scan) -> R<Arc<(u64, u64)>> {
    s.memo("_lx_volume_slider", || {
        let mut hits = BTreeSet::new();
        for f in volume_items(s)? {
            let ins = s.lx_body(f, None)?;
            for (k, x) in ins.iter().enumerate().filter(|(_, x)| x.mnemonic == "call") {
                let before = &ins[k.saturating_sub(4)..k];
                if !before.iter().any(|y| is(y, "xorps", "xmm0, xmm0"))
                    || !before.iter().any(|y| y.mnemonic == "movss" && y.op_str.starts_with("xmm1, dword ptr [rip") && f32_at(s, y) == Some(200.0)) { continue; }
                if let Some(t) = small_callees(s, std::slice::from_ref(x), 0x100).first() {
                    if is_slider_new(&s.lx_body(*t, None)?) { hits.insert((*t, x.address + x.size as u64)); }
                }
            }
        }
        one(hits, "volume_slider_call_ret (a slider from 0 to 200 in the user menu)")
    })
}

/// Keeps min and max at +0xc and +0x10 of what it makes, and the value, limited to them, at +4.
fn is_slider_new(ins: &[Ins]) -> bool {
    [r"dword ptr \[rdi \+ 0xc\], xmm\d$", r"dword ptr \[rdi \+ 0x10\], xmm\d$", r"dword ptr \[rdi \+ 4\], xmm\d$"].iter()
        .all(|p| ins.iter().any(|x| x.mnemonic == "movss" && rmatch(p, &x.op_str).is_some()))
        && ins.iter().any(|x| x.mnemonic == "maxss" && x.op_str == "xmm1, xmm2")
}

/// The volume's place on the slider, `f32 -> f32`: over 100, 100 * (1 + 20 * log10(v / 100) / 6), 200 at most.
fn volume_curve(s: &Scan) -> R<u64> {
    let mut hits = BTreeSet::new();
    for f in volume_items(s)? {
        if s.lx_fn(f).is_none_or(|(b, e)| e - b > 0x100) { continue; }
        let ins = s.lx_body(f, None)?;
        let by = |mn: &str, v: f64| ins.iter().any(|x| x.mnemonic == mn && f64_at(s, x) == Some(v));
        if by("divsd", 6.0) && by("mulsd", 20.0) && by("minsd", 200.0) { hits.insert(f); }
    }
    one(hits, "volume_to_slider_position")
}

// ---- a profile's roles

/// `count(out, roles, total, visible, f32, u8 expanded)` and the section `(six words, f32, seven more)`
/// whose tenth word is the toggle: the same "expanded" byte, or 2 for no button.
fn roles(s: &Scan) -> R<Arc<(u64, u64)>> {
    s.memo("_lx_profile_roles", || {
        let mut hits = BTreeSet::new();
        for section in s.string_funcs("pb-roles-last-") {
            if s.lx_fn(section).is_none_or(|(b, _)| b != section) { continue; }
            for caller in s.lx_callers(section).into_iter().filter_map(|c| s.lx_fn(c)).map(|f| f.0).collect::<BTreeSet<_>>() {
                let ins = s.lx_body(caller, None)?;
                for k in (0..ins.len()).filter(|&k| target(s, &ins[k]) == Some(section)) {
                    if let Some((c, flag)) = roles_count(s, &ins, k)? {
                        if toggle_is(&ins[c + 1..k], flag) { hits.insert((target(s, &ins[c]).unwrap(), section)); }
                    }
                }
            }
        }
        one(hits, "profile_roles_count")
    })
}

/// The count helper's call before the section's at ins[k], and where the view keeps "expanded".
fn roles_count(s: &Scan, ins: &[Ins], k: usize) -> R<Option<(usize, i64)>> {
    for c in (k.saturating_sub(40)..k).rev().filter(|&c| ins[c].mnemonic == "call") {
        let Some(&f) = small_callees(s, &ins[c..c + 1], 0x100).first() else { return Ok(None) };
        let body = s.lx_body(f, None)?;
        // shown = expanded ? total : visible
        if !body.windows(2).any(|w| is(&w[0], "test", "r8d, r8d") && is(&w[1], "cmovne", "rcx, rdx")) { return Ok(None); }
        let flag = ins[c.saturating_sub(8)..c].iter().rev()
            .find_map(|x| rmatch(r"r8d, byte ptr \[r\w+ \+ (0x[0-9a-f]+)\]$", &x.op_str).filter(|_| x.mnemonic == "movzx").map(|m| num(&m[1])));
        return Ok(flag.map(|v| (c, v)));
    }
    Ok(None)
}

/// Whether the section's tenth word, the fourth from the last of seven pushed, is the view's byte at
/// `flag`, or 2.
fn toggle_is(ins: &[Ins], flag: i64) -> bool {
    let pushes: Vec<&Ins> = ins.iter().filter(|x| x.mnemonic == "push").collect();
    if pushes.len() != 7 { return false; }
    let toggle = &pushes[3].op_str;
    let Some(from) = ins.iter().find_map(|x| rmatch(r"(\w+), (\w+)$", &x.op_str).filter(|m| x.mnemonic.starts_with("cmov") && wide(&m[1]) == *toggle).map(|m| wide(&m[2]))) else { return false };
    ins.iter().any(|x| x.mnemonic == "mov" && x.op_str.strip_suffix(", 2").is_some_and(|r| wide(r) == *toggle))
        && ins.iter().any(|x| x.mnemonic == "movzx" && rmatch(r"(\w+), byte ptr \[r\w+ \+ (0x[0-9a-f]+)\]$", &x.op_str).is_some_and(|m| wide(&m[1]) == from && num(&m[2]) == flag))
}

// ---- a forum's defaults

/// `forum_default_layout(store, channel) -> u8` and `forum_default_sort(store, channel) -> bool`: both
/// look the channel up and answer 2 and true for one with the flag 0x400000, else what it says.
fn forum(s: &Scan) -> R<Arc<(u64, u64)>> {
    s.memo("_lx_forum_defaults", || {
        let mut layouts = BTreeSet::new();
        for f in s.lx_scan(r"\xf7[\x80-\x87]....\x00\x00\x40\x00", Some(0x140), None).into_keys() {
            if let Some(at) = is_layout(&s.lx_body(f, None)?) { layouts.insert((f, at)); }
        }
        let (layout, at) = one(layouts, "forum_default_layout")?;
        let mut sorts = BTreeSet::new();
        for f in s.lx_scan(r"\xf6[\x80-\x87]....\x40", Some(0x100), None).into_keys() {
            if is_sort(&s.lx_body(f, None)?, at) { sorts.insert(f); }
        }
        let sort = one(sorts, "forum_default_sort")?;
        // The forum's view asks both.
        let by = |f: u64| -> BTreeSet<u64> { s.lx_callers(f).into_iter().filter_map(|c| s.lx_fn(c)).map(|f| f.0).collect() };
        if layout == sort || by(layout).is_disjoint(&by(sort)) { miss!("forum defaults: nothing asks both {layout:#x} and {sort:#x}"); }
        Ok((layout, sort))
    })
}

/// (the channel's flags, its defaults' pointer) if the function is the layout getter.
fn is_layout(ins: &[Ins]) -> Option<(i64, i64)> {
    let flags = ins.windows(2).find_map(|w| {
        let m = rmatch(r"dword ptr \[r\w+ \+ (0x[0-9a-f]+)\], 0x400000$", &w[0].op_str)?;
        (w[0].mnemonic == "test" && is(&w[1], "mov", "al, 2")).then(|| num(&m[1]))
    })?;
    // A media channel, too, is a gallery.
    ins.windows(3).find(|w| w[0].mnemonic == "cmp" && rmatch(r"word ptr \[r\w+ \+ 0x[0-9a-f]+\], 0x10$", &w[0].op_str).is_some()
                            && w[1].mnemonic == "jne" && is(&w[2], "mov", "al, 2"))?;
    // Else the channel's own, 1 or 2, or 1.
    ins.windows(3).find(|w| is(&w[0], "cmp", "al, 2") && is(&w[1], "mov", "eax, 1") && is(&w[2], "cmovb", "eax, ecx"))?;
    let own = ins.iter().position(|x| x.mnemonic == "cmp" && rmatch(r"byte ptr \[rcx \+ 0x[0-9a-f]+\], 1$", &x.op_str).is_some())?;
    let from = ins[..own].iter().rev().find_map(|x| rmatch(r"rcx, qword ptr \[r\w+ \+ r\w+ \+ (0x[0-9a-f]+)\]$", &x.op_str).filter(|_| x.mnemonic == "mov").map(|m| num(&m[1])))?;
    Some((flags, from))
}

/// Whether the function is the sort getter of the same channel record: the flag, then an Option<bool>.
fn is_sort(ins: &[Ins], (flags, defaults): (i64, i64)) -> bool {
    ins.windows(2).any(|w| is(&w[0], "mov", "al, 1") && w[1].mnemonic == "test" && rmatch(r"byte ptr \[rcx \+ (0x[0-9a-f]+)\], 0x40$", &w[1].op_str).is_some_and(|m| num(&m[1]) == flags + 2))
        && ins.iter().any(|x| is(x, "mov", &format!("rcx, qword ptr [rcx + {defaults:#x}]")))
        && ins.windows(3).any(|w| {
            let some = rmatch(r"byte ptr \[rcx \+ (0x[0-9a-f]+)\], 1$", &w[0].op_str).map(|m| num(&m[1]));
            w[0].mnemonic == "cmp" && is(&w[1], "sete", "al") && w[2].mnemonic == "and"
                && some.is_some_and(|o| w[2].op_str == format!("al, byte ptr [rcx + {:#x}]", o - 1))
        })
}

// ---- opening a user's profile

/// Where the user's profile request, its kind 2, has its fields: what the runtime makes
/// (ui/nav_menus.cpp ProfileRequest): user, server?, server, channel?, channel, from, its length; then the flag.
const REQUEST: [i64; 7] = [0x38, 8, 0x10, 0x18, 0x20, 0x28, 0x30];
const REQUEST_FLAG: i64 = 0x40;

/// `open(window, &request, app, &entity)`: copies the request, 0x68 bytes, for the entity's opener.
fn profile_open(s: &Scan) -> R<u64> {
    let mut hits = BTreeSet::new();
    for f in s.lx_scan(r"\xb9\x0d\x00\x00\x00.{0,8}\xf3\x48\xa5", Some(0xc0), None).into_keys() {
        if is_opener(&s.lx_body(f, None)?) { hits.insert(f); }
    }
    let f = one(hits, "user_profile_open")?;
    // The request's kinds, from 2; one reader opens each, one caller copies any.
    let (mut readers, mut copies) = (0, 0);
    for (b, sites) in s.lx_scan(r"[\x48-\x4d]\x83[\xe8-\xef]\x02[\xb8-\xbf]\x0a\x00\x00\x00[\x48-\x4d]\x0f\x43", None, None) {
        let Some((_, e)) = s.lx_fn(b) else { continue };
        for at in sites {
            let head = s.disasm(at, (at + 0x40).min(e))?;
            let Some(two) = kind_two(s, &head).filter(|&t| t > b && t < e) else { continue };
            let case = s.disasm(two, (two + 0x80).min(e))?;
            readers += reads_request(&case) as u32;
            copies += (copies_request(&case) && s.lx_direct(&s.disasm(b, e)?).contains(&f)) as u32;
        }
    }
    if (readers, copies) != (1, 1) {
        miss!("user_profile_open: a user's request is read as known in {readers} places and copied so in {copies}, not in one each");
    }
    Ok(f)
}

/// Asks the entity (fourth argument) for its opener, copies the request and calls that with it;
/// without one it drops the request.
fn is_opener(ins: &[Ins]) -> bool {
    let has = |mn: &str, pat: &str| ins.iter().any(|x| x.mnemonic == mn && rmatch(pat, &x.op_str).is_some());
    has("mov", r"r1[2-5], qword ptr \[rcx\]$") && has("test", r"rax, rax$") && has("call", r"r\w+$")
        && ins.iter().filter(|x| x.mnemonic == "call").take(2).filter(|x| x.op_str.starts_with("0x")).count() == 1
        && has("jmp", r"0x[0-9a-f]+$")
}

/// The case for kind 2 of the switch in `ins`: its table's first entry.
fn kind_two(s: &Scan, ins: &[Ins]) -> Option<u64> {
    let table = ins.iter().take(10).filter(|x| x.mnemonic == "lea").find_map(rip_target)?;
    ins.iter().take(12).find(|x| x.mnemonic == "movsxd")?;
    let b = s.img.read(table, 4);
    Some(table.wrapping_add_signed(i32::from_le_bytes(b.get(..4)?.try_into().ok()?) as i64))
}

/// Whether the case hands the request's fields on in the order known: `(app, user, server?, server,
/// channel?, channel, from, its length, ..)`, after a look at the flag.
fn reads_request(ins: &[Ins]) -> bool {
    let Some(call) = ins.iter().position(|x| x.mnemonic == "call") else { return false };
    let mut regs: Vec<(String, i64)> = Vec::new();   // the stack offset each register was loaded from
    let (mut pushed, mut flag, mut moved) = (Vec::new(), None, 0);
    for x in &ins[..call] {
        let from = |regs: &[(String, i64)], r: &str| regs.iter().rev().find(|v| v.0 == wide(r)).map(|v| v.1);
        if let Some(m) = rmatch(r"byte ptr \[rsp \+ (0x[0-9a-f]+)\], 0$", &x.op_str).filter(|_| x.mnemonic == "cmp") { flag = Some(num(&m[1])); }
        if x.mnemonic == "push" {
            let at = rmatch(r"qword ptr \[rsp \+ (0x[0-9a-f]+)\]$", &x.op_str).map(|m| num(&m[1]) - moved);
            pushed.push(at.or_else(|| from(&regs, &x.op_str)));
            moved += 8;
        }
        if x.mnemonic != "mov" { continue; }
        if let Some(m) = rmatch(r"(r\w+), qword ptr \[rsp \+ (0x[0-9a-f]+)\]$", &x.op_str) { regs.push((m[1].to_string(), num(&m[2]))); }
        else if let Some(m) = rmatch(r"(r\w+), (r\w+)$", &x.op_str) { let v = from(&regs, &m[2]).unwrap_or(-1); regs.push((m[1].to_string(), v)); }
    }
    let at = |r: &str| regs.iter().rev().find(|v| v.0 == r).map(|v| v.1);
    let mut args: Vec<Option<i64>> = ["rsi", "rdx", "rcx", "r8", "r9"].iter().map(|r| at(r)).collect();
    args.extend(pushed.into_iter().rev().take(2));
    let Some(base) = args.first().copied().flatten().map(|v| v - REQUEST[0]) else { return false };
    args.len() == 7 && args.iter().zip(REQUEST).all(|(a, w)| *a == Some(base + w)) && flag == Some(base + REQUEST_FLAG)
}

/// Whether the case copies exactly those fields into a request of kind 2.
fn copies_request(ins: &[Ins]) -> bool {
    let end = ins.iter().position(|x| x.mnemonic == "jmp").unwrap_or(ins.len());
    let ins = &ins[..end];
    let read: BTreeSet<(String, i64)> = ins.iter().filter(|x| x.mnemonic.starts_with("mov"))
        .filter_map(|x| rmatch(r"\w+, (\w+) ptr \[(r\w+) \+ (0x[0-9a-f]+|\d)\]$", &x.op_str).filter(|m| m[2] != *"rsp").map(|m| (m[1].to_string(), num(&m[3])))).collect();
    let mut want: BTreeSet<(String, i64)> = REQUEST[..5].iter().map(|&o| ("qword".to_string(), o)).collect();
    want.extend([("xmmword".to_string(), REQUEST[5]), ("byte".to_string(), REQUEST_FLAG)]);
    read == want && ins.iter().any(|x| x.mnemonic == "mov" && rmatch(r"qword ptr \[.*\], 2$", &x.op_str).is_some())
}

// ---- the DM list's order

struct DmOrder { key: u64, update: u64, rebuild: u64, flag: i64, channel: i64, version: i64 }

fn dm_order(s: &Scan) -> R<Arc<DmOrder>> {
    s.memo("_lx_dm_order", || {
        // The order's own code (dm_order.rs) puts changed channels in by their keys; the state's update calls both.
        let sorts = s.location_funcs_any(&format!("{CRATES_SRC}state-core/src\\dm_order.rs"));
        let mut keys = BTreeSet::new();
        for &f in &sorts {
            for c in small_callees(s, &s.lx_body(f, None)?, 0x600) {
                if let Some((flag, channel)) = sort_key(&s.lx_body(c, None)?) { keys.insert((c, flag, channel)); }
            }
        }
        let (key, flag, channel) = one(keys, "dm_sort_key")?;
        let mut updates = BTreeSet::new();
        for f in s.lx_callers(key).into_iter().filter_map(|c| s.lx_fn(c)).map(|f| f.0).collect::<BTreeSet<_>>() {
            let ins = s.lx_body(f, None)?;
            if !s.lx_direct(&ins).iter().any(|c| sorts.contains(c)) { continue; }
            if let Some(v) = order_version(&ins) { updates.insert((f, v)); }
        }
        let (update, version) = one(updates, "dm_order_update")?;
        // Built anew, the order takes the state's version; the update does so where the two differ.
        let ins = s.lx_body(update, None)?;
        let differs = format!("rax, qword ptr [rsi + {version:#x}]");
        let Some(k) = ins.iter().position(|x| is(x, "cmp", &differs)) else { miss!("dm_order_update: the order's version is not compared") };
        let Some(to) = ins.get(k + 1).filter(|x| x.mnemonic == "jne").and_then(|x| parse_int(&x.op_str)) else { miss!("dm_order_update: nothing happens when the versions differ") };
        let at = ins.iter().position(|x| x.address as i64 == to).unwrap_or(ins.len());
        let Some(rebuild) = ins[at..(at + 6).min(ins.len())].iter().find(|x| x.mnemonic == "call").and_then(|x| target(s, x)) else { miss!("dm_order_rebuild: not called when the versions differ") };
        let takes = format!(r"r\w+, qword ptr \[r\w+ \+ {version:#x}\]$");
        if !s.lx_fn(rebuild).is_some_and(|(b, _)| b == rebuild) || !s.lx_body(rebuild, None)?.iter().any(|x| x.mnemonic == "mov" && rmatch(&takes, &x.op_str).is_some()) {
            miss!("dm_order_rebuild {rebuild:#x}: does not take the state's version");
        }
        Ok(DmOrder { key, update, rebuild, flag, channel, version })
    })
}

/// (flag, channel id) of the key `key(&mut out, state, channel)` writes: {activity in ms from
/// Discord's epoch, u64, u8 flag, id}. The id is what it also looks the channel's flags up with.
fn sort_key(ins: &[Ins]) -> Option<(i64, i64)> {
    let out = ins.iter().take(16).find_map(|x| rmatch(r"(r\w+), rdi$", &x.op_str).filter(|_| x.mnemonic == "mov").map(|m| m[1].to_string()))?;
    ins.iter().find(|x| x.mnemonic == "movabs" && x.op_str.ends_with(", 0x14aa2cab000"))?;
    let end = ins.iter().position(|x| x.mnemonic == "ret")?;
    let store = format!(r"(qword|byte) ptr \[{out}(?: \+ (0x[0-9a-f]+|\d))?\], (r?\w+)$");
    let stores: Vec<(bool, i64, String)> = ins[end.saturating_sub(16)..end].iter().filter(|x| x.mnemonic == "mov")
        .filter_map(|x| rmatch(&store, &x.op_str).map(|m| (&m[1] == "byte", m.get(2).map_or(0, |v| num(v.as_str())), m[3].to_string()))).collect();
    let flags: Vec<i64> = stores.iter().filter(|v| v.0).map(|v| v.1).collect();
    let words: Vec<&(bool, i64, String)> = stores.iter().filter(|v| !v.0).collect();
    if flags.len() != 1 || words.len() != 3 || !words.iter().any(|v| v.1 == 0) { return None; }
    let id: Vec<i64> = words.iter().filter(|v| v.1 != 0 && ins.windows(2).any(|w| is(&w[0], "mov", &format!("rsi, {}", v.2)) && w[1].mnemonic == "call"))
        .map(|v| v.1).collect();
    (id.len() == 1).then(|| (flags[0], id[0]))
}

/// The state's version, if this is an update of its orders: the state is its second argument, kept in
/// the stack's first slot; it counts the version up there, and compares an order's with it.
fn order_version(ins: &[Ins]) -> Option<i64> {
    ins.iter().take(40).find(|x| is(x, "mov", "qword ptr [rsp], rsi"))?;
    let mut found = BTreeSet::new();
    for (k, x) in ins.iter().enumerate().filter(|(_, x)| x.mnemonic == "inc") {
        let Some(m) = rmatch(r"qword ptr \[rsi \+ (0x[0-9a-f]+)\]$", &x.op_str) else { continue };
        let state = ins[..k].iter().rev().find(|y| writes(y) == "rsi").is_some_and(|y| is(y, "mov", "rsi, qword ptr [rsp]"));
        let compared = ins.windows(2).any(|w| is(&w[0], "mov", "rsi, qword ptr [rsp]") && is(&w[1], "cmp", &format!("rax, qword ptr [rsi + {}]", &m[1])));
        if state && compared { found.insert(num(&m[1])); }
    }
    (found.len() == 1).then(|| found.pop_first().unwrap())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn code(lines: &[&str]) -> Vec<Ins> {
        lines.iter().enumerate().map(|(i, l)| {
            let l = l.trim();
            let (m, o) = if let Some(o) = l.strip_prefix("lock inc ") { ("lock inc", o) } else { l.split_once(' ').unwrap_or((l, "")) };
            Ins { address: i as u64, size: 1, mnemonic: m.into(), op_str: o.into() }
        }).collect()
    }

    /// `lines` with the line equal to `from` replaced.
    fn swap<'a>(lines: &[&'a str], from: &str, to: &'a str) -> Vec<&'a str> {
        assert!(lines.contains(&from), "{from}");
        lines.iter().map(|l| if *l == from { to } else { l }).collect()
    }

    const ITEM: [&str; 13] = [
        "mov r15, rsi", "mov r14, rdi", "mov rax, qword ptr [rdi + 0xd8]", "mov qword ptr [rsp + 0x38], rax", "mov rdi, rsi", "call 0x1000",
        "lea rsi, [r14 + 0x78]", "cmp byte ptr [r14 + 0x78], 0x19", "je 0x0", "movups xmm0, xmmword ptr [rsi]", "mov rdi, qword ptr [rsp + 0x38]", "call 0x2000",
        "cmp byte ptr [r14 + 0x90], 0x19"];

    #[test]
    fn a_channel_items_id_and_name_go_together() {
        assert_eq!(item_layout(&code(&ITEM)).unwrap(), (0xd8, 0x78));
        assert!(item_layout(&code(&swap(&ITEM, "mov rdi, qword ptr [rsp + 0x38]", "mov rdi, qword ptr [rsp + 0x40]"))).is_err());
        assert!(item_layout(&code(&swap(&ITEM, "mov rax, qword ptr [rdi + 0xd8]", "mov rax, qword ptr [rsi + 0xd8]"))).is_err());
    }

    #[test]
    fn a_label_is_made_with_the_id_the_runtime_reads() {
        let run = ["mov byte ptr [rbx + 0x10], 0x18", "lea rcx, [rip + 0x10]", "mov qword ptr [rbx + 0x18], rcx", "mov qword ptr [rbx + 0x20], 7",
                   "mov qword ptr [rbx + 8], rax", "mov byte ptr [rbx], 5", "mov rdx, qword ptr [rsp + 0x348]", "lock inc qword ptr [rdx]",
                   "mov rcx, qword ptr [rsp + 0x350]", "mov rdi, rbx", "mov rsi, r15"];
        assert!(label_call(&code(&run)));
        assert!(!label_call(&code(&swap(&run, "mov qword ptr [rbx + 0x20], 7", "mov qword ptr [rbx + 0x20], 8"))));
        assert!(!label_call(&code(&swap(&run, "mov qword ptr [rbx + 8], rax", "mov qword ptr [rbx + 0x28], rax"))));
    }

    #[test]
    fn a_lists_message_is_read_as_the_runtime_does() {
        let get = ["push rbx", "mov rbx, rdi", "mov rax, qword ptr [rdi]", "mov rcx, qword ptr [rdi + 8]", "mov rdx, qword ptr [rcx + 0x10]",
                   "dec rdx", "and rdx, 0xfffffffffffffff0", "lea r14, [rax + rdx]", "add r14, 0x10", "mov r15, rsp"];
        assert!(msg_getter(&code(&get)));
        assert!(!msg_getter(&code(&swap(&get, "add r14, 0x10", "add r14, 0x20"))));
        assert!(!msg_getter(&code(&get[..8])));

        let to = |x: &Ins| parse_int(&x.op_str).map(|v| v as u64);
        let run = ["mov r15, rdi", "mov rdi, rsi", "call 0x1000", "mov rdi, r12", "mov rsi, rax", "call 0x2000", "mov rdx, r12", "call 0x3000"];
        assert_eq!(msg_handler(&code(&run), 0x1000, &to), Some((0x2000, 0x3000)));
        assert_eq!(msg_handler(&code(&run), 0x1001, &to), None);
        assert_eq!(msg_handler(&code(&swap(&run, "mov rdi, rsi", "mov rdi, rdx")), 0x1000, &to), None);
        assert_eq!(msg_handler(&code(&run[..7]), 0x1000, &to), None);
    }

    #[test]
    fn the_message_open_has_its_channel_after_an_option() {
        let case = ["mov rax, qword ptr [r14 + 0x18]", "mov cl, byte ptr [r14 + 1]", "xor edx, edx", "cmp dword ptr [r14 + 4], 1", "jne 0x9",
                    "mov qword ptr [rbx + 0x18], rax", "mov byte ptr [rbx], 1", "jmp 0x20"];
        assert!(opens(&code(&case)));
        assert!(!opens(&code(&swap(&case, "mov byte ptr [rbx], 1", "mov byte ptr [rbx], 2"))));
        assert!(!opens(&code(&swap(&case, "mov rax, qword ptr [r14 + 0x18]", "mov rax, qword ptr [r14 + 8]"))));
        assert!(!opens(&code(&swap(&case, "cmp dword ptr [r14 + 4], 1", "cmp dword ptr [r14 + 8], 1"))));
    }

    #[test]
    fn a_member_rows_name_is_the_text_before_the_user_and_the_flags() {
        let mut row = vec!["mov rax, qword ptr [rsi]", "mov rax, qword ptr [rsi + 0x260]", "movups xmm0, xmmword ptr [rsi + 0x230]", "mov rax, qword ptr [rsi + 0x240]",
                           "movups xmm0, xmmword ptr [rsi + 0x270]"];
        let flags: Vec<String> = (0x288..0x28f).map(|o| format!("mov al, byte ptr [rsi + {o:#x}]")).collect();
        row.extend(flags.iter().map(|x| x.as_str()));
        assert_eq!(member_name(&code(&row)).unwrap(), 0x230);
        // is_owner missing among the flags, or the props gone before the name is read
        assert!(member_name(&code(&row[..row.len() - 1])).is_err());
        let mut gone = vec!["lea rsi, [rsp + 8]"];
        gone.extend(&row);
        assert!(member_name(&code(&gone)).is_err());
    }

    #[test]
    fn a_dm_rows_channel_and_name() {
        let row = ["mov qword ptr [rsp + 0x70], rdx", "call 0x1000", "mov rcx, qword ptr [rsp + 0x70]", "mov rax, qword ptr [rcx + 0x58]", "mov qword ptr [rsp + 0x48], rax",
                   "mov r15, qword ptr [rcx + 0x48]", "lock inc qword ptr [r15]", "jle 0x0", "mov r14, qword ptr [rcx + 0x50]"];
        assert_eq!(dm_row_layout(&code(&row)).unwrap(), (0x58, 0x48));
        assert!(dm_row_layout(&code(&swap(&row, "lock inc qword ptr [r15]", "inc qword ptr [r15]"))).is_err());
        assert!(dm_row_layout(&code(&swap(&row, "mov r14, qword ptr [rcx + 0x50]", "mov r14, qword ptr [rcx + 0x60]"))).is_err());
    }

    #[test]
    fn the_event_is_asked_for_by_the_click() {
        let f = ["lea r12, [rsp + 0x40]", "mov rdi, r12", "call 0x1000", "cmp byte ptr [r12 + 0x2e], 0xff", "je 0x0"];
        assert_eq!(event_getter(&code(&f)).unwrap().op_str, "0x1000");
        assert!(event_getter(&code(&swap(&f, "cmp byte ptr [r12 + 0x2e], 0xff", "cmp byte ptr [r12 + 0x2e], 2"))).is_none());
    }

    #[test]
    fn a_voice_rows_name_has_its_style_in_the_fourth_argument() {
        let f = ["mov qword ptr [rsp + 0xb8], rax", "mov qword ptr [rsp + 0xc0], 0x14", "mov qword ptr [rsp + 0xc8], rbx", "call 0x1000", "lea rcx, [rsp + 0x790]",
                 "mov byte ptr [rcx + 0x9c], al", "mov dword ptr [rcx + 0x90], edx", "mov dword ptr [rcx + 0x94], eax", "mov dword ptr [rcx + 0x98], eax",
                 "mov qword ptr [rcx + 0x80], rax", "mov qword ptr [rcx + 0x88], rbx", "lea rsi, [rsp + 0xb8]", "call 0x2000"];
        assert_eq!(style_call(&code(&f)).unwrap().op_str, "0x2000");
        assert!(style_call(&code(&swap(&f, "mov dword ptr [rcx + 0x98], eax", "mov dword ptr [rcx + 0xa8], eax"))).is_none());
        assert!(style_call(&code(&swap(&f, "lea rsi, [rsp + 0xb8]", "lea rcx, [rsp + 0xb8]"))).is_none());
        assert!(style_call(&code(&swap(&f, "mov qword ptr [rcx + 0x88], rbx", "mov qword ptr [rcx + 0x88], rax"))).is_none());
    }

    #[test]
    fn text_color_is_told_by_what_it_sets() {
        let f = ["mov edx, 0x88", "call 0x1000", "mov dword ptr [rax + 0x88], 1", "movups xmm0, xmmword ptr [rsp]", "movups xmmword ptr [rax + 0x8c], xmm0", "mov edx, 0x88"];
        assert!(is_text_color(&code(&f)));
        assert!(!is_text_color(&code(&swap(&f, "mov dword ptr [rax + 0x88], 1", "mov dword ptr [rax + 0x78], 1"))));
    }

    const DOTS: [&str; 13] = [
        "movaps xmmword ptr [rsp + 0x60], xmm0", "movaps xmmword ptr [rsp + 0x50], xmm0", "movaps xmmword ptr [rsp + 0x40], xmm0", "movaps xmmword ptr [rsp + 0x30], xmm0",
        "movaps xmmword ptr [rsp + 0x20], xmm0", "lea rdi, [rsp + 0xa8]", "lea rsi, [rsp + 0x20]", "mov rdx, r13", "call 0x1000", "mov dword ptr [rsp + 0x10], eax",
        "movss dword ptr [rsp + 0x14], xmm0", "test eax, eax", "sete al"];
    // Addresses are the lines' indexes: the way out is at 0x12 (18).
    const DRIVER: [&str; 21] = [
        "mov r15, rsi", "mov r13, rdi", "mov ebp, dword ptr [r15 + 0x18]", "mov ecx, ebp", "sub ecx, 0x3b9aca00", "mov eax, 2", "cmovae eax, ecx", "test eax, eax", "je 0x12",
        "mov ebp, dword ptr [r15 + 8]", "mov rax, r15", "mov rbx, qword ptr [rax]", "test rbx, rbx", "jne 0x11", "nop", "test ebp, ebp", "je 0x12", "ret",
        "mov rdi, r13", "call 0x1000", "xor r13d, r13d"];

    #[test]
    fn the_dots_call_and_the_drivers_way_out() {
        assert!(dots_call(&code(&DOTS), 8));
        assert!(!dots_call(&code(&swap(&DOTS, "movaps xmmword ptr [rsp + 0x60], xmm0", "nop")), 8));   // a smaller spec
        assert!(!dots_call(&code(&swap(&DOTS, "test eax, eax", "nop")), 8));
        assert!(driver_exits(&code(&DRIVER)));
        assert!(!driver_exits(&code(&swap(&DRIVER, "mov ebp, dword ptr [r15 + 8]", "mov ebp, dword ptr [r15 + 0x28]"))));
        assert!(!driver_exits(&code(&swap(&DRIVER, "xor r13d, r13d", "mov r13d, 1"))));
    }

    #[test]
    fn the_roles_toggle_is_the_sections_tenth_word() {
        let run = ["movzx ecx, byte ptr [rsi + 0x2c35]", "mov r11d, 2", "cmovne r11d, ecx", "push qword ptr [rsp + 0x38]", "push qword ptr [rsp + 0x78]",
                   "push qword ptr [rsp + 0x98]", "push r11", "push r10", "push rbx", "push rax"];
        assert!(toggle_is(&code(&run), 0x2c35));
        assert!(!toggle_is(&code(&run), 0x2c36));
        assert!(!toggle_is(&code(&swap(&run, "push r10", "push r11")[..9]), 0x2c35));   // six words
        let mut other = run.to_vec();
        other.swap(6, 7);   // the eleventh
        assert!(!toggle_is(&code(&other), 0x2c35));
    }

    #[test]
    fn a_forums_getters_read_the_same_channel_record() {
        let layout = ["cmp word ptr [rax + 0xbc], 0x10", "jne 0x0", "mov al, 2", "test dword ptr [rax + 0x88], 0x400000", "mov al, 2", "jne 0x0",
                      "mov rcx, qword ptr [rcx + rdx + 0xa0]", "cmp byte ptr [rcx + 0x6a], 1", "movzx ecx, byte ptr [rcx + 0x6b]", "cmp al, 2", "mov eax, 1", "cmovb eax, ecx"];
        assert_eq!(is_layout(&code(&layout)), Some((0x88, 0xa0)));
        assert_eq!(is_layout(&code(&swap(&layout, "cmp word ptr [rax + 0xbc], 0x10", "cmp word ptr [rax + 0xbc], 0xf"))), None);
        let sort = ["mov al, 1", "test byte ptr [rcx + 0x8a], 0x40", "jne 0x0", "mov rcx, qword ptr [rcx + 0xa0]", "cmp byte ptr [rcx + 0x69], 1", "sete al", "and al, byte ptr [rcx + 0x68]"];
        assert!(is_sort(&code(&sort), (0x88, 0xa0)));
        assert!(!is_sort(&code(&sort), (0x90, 0xa0)));
        assert!(!is_sort(&code(&swap(&sort, "and al, byte ptr [rcx + 0x68]", "and al, byte ptr [rcx + 0x60]")), (0x88, 0xa0)));
    }

    const READ: [&str; 18] = [
        "mov rdx, qword ptr [rsp + 0x40]", "mov rcx, qword ptr [rsp + 0x10]", "mov r8, qword ptr [rsp + 0x18]", "mov r9, qword ptr [rsp + 0x20]",
        "mov rax, qword ptr [rsp + 0x28]", "mov r10, qword ptr [rsp + 0x30]", "mov r11, qword ptr [rsp + 0x38]", "cmp byte ptr [rsp + 0x48], 0",
        "mov rsi, rdx", "mov rdx, rcx", "mov rcx, r8", "mov r8, r9", "mov r9, rax", "push r15", "push qword ptr [rsp + 0x78]", "push r11", "push r10", "call 0x1000"];

    #[test]
    fn a_profile_request_is_read_and_copied_as_known() {
        assert!(reads_request(&code(&READ)));
        assert!(!reads_request(&code(&swap(&READ, "cmp byte ptr [rsp + 0x48], 0", "cmp byte ptr [rsp + 0x49], 0"))));
        assert!(!reads_request(&code(&swap(&READ, "mov rax, qword ptr [rsp + 0x28]", "mov rax, qword ptr [rsp + 0x50]"))));
        let copy = ["mov rax, qword ptr [r12 + 0x38]", "mov rcx, qword ptr [r12 + 8]", "mov rdx, qword ptr [r12 + 0x10]", "mov rsi, qword ptr [r12 + 0x18]",
                    "mov rdi, qword ptr [r12 + 0x20]", "movups xmm0, xmmword ptr [r12 + 0x28]", "mov r8b, byte ptr [r12 + 0x40]", "mov qword ptr [rsp], 2", "jmp 0x0",
                    "mov rax, qword ptr [r12 + 0x48]"];
        assert!(copies_request(&code(&copy)));
        assert!(!copies_request(&code(&swap(&copy, "mov qword ptr [rsp], 2", "mov qword ptr [rsp], 6"))));
        assert!(!copies_request(&code(&swap(&copy, "jmp 0x0", "nop"))));   // it copies one field more
    }

    #[test]
    fn a_dm_key_and_the_states_version() {
        let key = ["mov rbx, rdi", "mov rsi, r15", "call 0x1000", "movabs rcx, 0x14aa2cab000", "mov byte ptr [rbx + 0x10], r12b", "mov qword ptr [rbx], rbp",
                   "mov qword ptr [rbx + 8], rdx", "mov qword ptr [rbx + 0x18], r15", "ret"];
        assert_eq!(sort_key(&code(&key)), Some((0x10, 0x18)));
        assert_eq!(sort_key(&code(&swap(&key, "mov rsi, r15", "mov rsi, r14"))), None);
        let update = ["mov qword ptr [rsp], rsi", "mov rsi, qword ptr [rsp]", "mov byte ptr [rsi + 0x5478], 0", "inc qword ptr [rsi + 0x5420]",
                      "mov rsi, qword ptr [rsp]", "cmp rax, qword ptr [rsi + 0x5420]"];
        assert_eq!(order_version(&code(&update)), Some(0x5420));
        assert_eq!(order_version(&code(&update[..4])), None);
        assert_eq!(order_version(&code(&swap(&update, "mov byte ptr [rsi + 0x5478], 0", "mov rsi, rax"))), None);
    }
}
