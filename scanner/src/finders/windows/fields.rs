//! The struct offsets (fields) the runtime reads: fields.py's, each read again on every build from an
//! instruction that uses it, and the ones phxpatch.py works out from code (DERIVED_FIELDS), in the
//! order Python writes them.
use super::ui::{button, select, style_mut, switch, wndproc};
use super::{calls_in, clicks, gateway_ws, has, idle, lists, net_symbol, paint_line, picture, plugins, ranked, settings, text_paint, themes, user_menu};
use crate::dis::Ins;
use crate::finders::util::{one, parse_int, rip_target, rmatch, Fields, Miss, Scan, R};
use crate::finders::{resolve, FieldFinder};
use crate::miss;
use crate::patterns::detailed;
use std::collections::{BTreeMap, BTreeSet};
use std::sync::Arc;

/// One of native_fields.FIELDS: the instruction to read, as a window of instructions that occurs
/// once in the function (registers, offsets and numbers left out), and further windows for builds
/// where the first no longer fits (fields.ALT_WINDOWS).
pub struct Field { pub name: &'static str, pub func: &'static str, pub windows: &'static [Window] }

/// `pattern`: the normalized instructions; `at`: which of them holds the value; `imm`: its immediate,
/// not its memory operand's offset.
pub struct Window { pub pattern: &'static [&'static str], pub at: usize, pub imm: bool }

/// Every field, in the map's order. Each finder names the fields it could not work out (Scan::note).
pub const FIELDS: &[FieldFinder] = &[
    (by_window, None),
    (|s| named(s, "ws_message_tag", gateway_ws(s).map(|w| w.message_tag)), Some("gateway")),
    (|s| named(s, "rest_opts_size", rest_opts_size(s)), Some("net")),
    (|s| named(s, "settings_page_off", settings::page_offset(s)), Some("settings")),
    (|s| named(s, "settings_prev_off", settings::previous_page_offset(s)), Some("settings")),
    (|s| named(s, "menu_user_by_kind", user_menu::route(s).map(|x| x.0)), None),
    (widgets, Some("ui")),
    (|s| named(s, "ui_style_box", style_mut(s).map(|x| x.1)), Some("ui")),
    (|s| named(s, "ui_element_id", element_id(s)), None),
    (redraw, None),
    (listeners, None),
    (|s| named(s, "window_modifiers", window_modifiers(s)), None),
    (|s| named(s, "window_content_masks", content_masks(s)), Some("lists")),
    (|s| named(s, "spotify_poll_state", plugins::spotify_poll(s).map(|x| x.1)), None),
    (|s| named(s, "idle_timer_ms", idle::timer(s).map(|t| t.off)), Some("system")),
    (|s| named(s, "text_run_size", text_run_size(s)), Some("text")),
    (|s| named(s, "text_paint_app", text_paint_app(s)), Some("text")),
    (|s| named(s, "render_image_shift", picture::shift(s)), None),
    (|s| named(s, "theme_def_id", themes::themes(s).map(|t| t.id)), None),
];

/// One field, or a note why it is missing.
fn named(s: &Scan, name: &str, value: R<u64>) -> R<Fields> {
    Ok(match value {
        Ok(v) => vec![(name.to_string(), v as i64)],
        Err(m) => { s.note(name, m.msg()); Vec::new() }
    })
}

// ---------------------------------------------------------------- by window

/// fields.FUNC_ALIASES: a function a field is read from, and the one that replaced it on a later build
/// with the same code around the field.
const ALIASES: &[(&str, &str)] = &[("message_menu_item", "message_menu_entry_item")];

/// fields.fields' first half.
fn by_window(s: &Scan) -> R<Fields> {
    let mut out = Vec::new();
    for f in crate::tables::win_x64::FIELDS {
        match window_value(s, f) {
            Ok(v) => out.push((f.name.to_string(), v)),
            Err(m) => s.note(f.name, m.msg()),
        }
    }
    Ok(out)
}

fn window_value(s: &Scan, f: &Field) -> R<i64> {
    let alias = ALIASES.iter().find(|a| a.0 == f.func).map(|a| a.1);
    let Some(func) = resolve(s, f.func).ok().or_else(|| resolve(s, alias?).ok()) else { miss!("function {} not found", f.func) };
    let code = steps(s, func)?;
    let mut why = None;
    for w in f.windows {
        let hits: Vec<usize> = code.windows(w.pattern.len()).enumerate().filter(|(_, c)| c.iter().zip(w.pattern).all(|(c, p)| c.text == *p)).map(|(i, _)| i).collect();
        let r = match hits[..] {
            [i] => { let x = &code[i + w.at]; if w.imm { x.imm } else { x.disp }.ok_or_else(|| "no operand".to_string()) }
            _ => Err(format!("window matched {} times", hits.len())),
        };
        match r { Ok(v) => return Ok(v), Err(e) => { why.get_or_insert(e); } }
    }
    Err(Miss::Error(why.unwrap_or_else(|| "no window".into())))
}

/// An instruction as fields.norm writes it, the offset of its first memory operand and its first
/// immediate.
struct Step { text: String, disp: Option<i64>, imm: Option<i64> }

/// The instructions of a function (fields._function): to its end, or a leaf's first ret.
fn steps(s: &Scan, f: u64) -> R<Arc<Vec<Step>>> {
    s.memo(&format!("fields/{f}"), || {
        let (b, e, leaf) = match s.lx_fn(f) { Some((b, e)) => (b, e, false), None => (f, f + 0x400, true) };
        let code = s.img.read(b, e - b);
        let mut out = Vec::new();
        detailed(&code, b, |x| {
            out.push(Step { text: normalized(x.mnemonic, x.op_str), disp: x.disp, imm: x.imm });
            !(leaf && x.mnemonic == "ret")
        })?;
        Ok(out)
    })
}

/// fields.norm: memory operands become m, numbers i, registers r.
fn normalized(mnemonic: &str, ops: &str) -> String {
    let re = crate::finders::util::tre;
    let ops = re(r"\[[^\]]*\]").replace_all(ops, "m");
    let ops = re(r"\b0x[0-9a-f]+\b|\b[0-9]+\b").replace_all(&ops, "i");
    let ops = re(r"\b(r[a-z0-9]+|e[a-z]{2}|[a-d][lh]|[sd]il?|[bs]pl?|xmm[0-9]+|ymm[0-9]+)\b").replace_all(&ops, "r");
    format!("{mnemonic} {ops}")
}

// ---------------------------------------------------------------- worked out from code

/// `_rest_opts_size`: sizeof(RequestOpts), which the callers of rest_request copy theirs of just before
/// the call: `mov r8d, size; mov rcx, r; call memcpy; mov [rsp + 0x28], r`.
fn rest_opts_size(s: &Scan) -> R<u64> {
    let mut sizes = BTreeSet::new();
    for site in s.call_sites(net_symbol(s, "rest_request")?) {
        let mut ins = s.disasm(site.saturating_sub(0x60), site + 5)?;
        ins.retain(|x| x.address <= site);
        if ins.last().map(|x| x.address) != Some(site) { continue; }
        let arg6 = ins.iter().rev().filter(|x| x.mnemonic == "mov").find_map(|x| x.op_str.strip_prefix("qword ptr [rsp + 0x28], "));
        let Some(to) = arg6.map(|r| format!("rcx, {r}")) else { continue };
        for w in ins.windows(3) {
            if w[0].mnemonic != "mov" || w[1].mnemonic != "mov" || w[1].op_str != to || w[2].mnemonic != "call" { continue; }
            let size = w[0].op_str.strip_prefix("r8d, ").filter(|n| n.starts_with("0x")).and_then(parse_int);
            sizes.extend(size.filter(|n| (0x100..0x1000).contains(n)).map(|n| n as u64));   // not a 50001-byte buffer
        }
    }
    if sizes.len() != 1 { miss!("rest_opts_size: callers of rest_request copy RequestOpts of sizes {sizes:x?}"); }
    Ok(sizes.pop_first().unwrap())
}

/// `_win_widget_fields`: the sizes and slots of Switch, Button and Select. What is not found is left
/// out without a word: the runtime has its own values for the builds where that happens.
fn widgets(s: &Scan) -> R<Fields> {
    let mut out: Vec<(&str, u64)> = Vec::new();
    if let Ok(w) = switch(s) { out.extend([("ui_switch_size", w.size), ("ui_switch_inner", w.inner), ("ui_switch_slot", w.slot)]); }
    if let Ok(b) = button(s) {
        out.extend([("ui_button_size", b.size), ("ui_button_slot", b.slot)]);
        if let Some(y) = b.style { out.extend([("ui_button_icon", y.icon), ("ui_button_scale", y.scale), ("ui_button_variant", y.variant)]); }
    }
    if let Ok(l) = select(s) { out.extend([("ui_select_size", l.size), ("ui_select_slot", l.slot), ("ui_select_option_size", l.option_size)]); }
    Ok(out.into_iter().map(|(n, v)| (n.to_string(), v as i64)).collect())
}

/// `_win_element_id`: Interactivity's element_id, which mana's Scroll tests for None right after it
/// gets the div's interactivity: `call; cmp byte ptr [rax + X], 0xff`.
fn element_id(s: &Scan) -> R<u64> {
    let (mut offs, mut accessors) = (BTreeSet::new(), BTreeSet::new());
    for (f, e) in s.funcs_referencing("mana-scroll")? {
        let ins = s.disasm(f, e.min(f + 0x200))?;
        let mut prev: Option<&Ins> = None;
        for x in &ins {
            if let Some(m) = rmatch(r"byte ptr \[rax \+ (0x[0-9a-f]+)\], 0xff$", &x.op_str).filter(|_| x.mnemonic == "cmp") {
                let Some(call) = prev.and_then(|p| calls_in(std::slice::from_ref(p)).next()) else {
                    miss!("ui_element_id: {f:#x} tests [rax + {}] but not right after a call", &m[1])
                };
                offs.insert(parse_int(&m[1]).unwrap() as u64);
                accessors.insert(call);
                break;
            }
            if x.mnemonic != "nop" { prev = Some(x); }
        }
    }
    if accessors.len() != 1 { miss!("ui_element_id: mana-scroll functions call accessors {accessors:x?}"); }
    let off = one(offs, "ui_element_id (mana-scroll)")?;
    if !(0x100..0x1000).contains(&off) { miss!("ui_element_id: {off:#x} out of range"); }
    Ok(off)
}

/// `_win_redraw`: gpui's own "force update window" message and where the window keeps the token it
/// must come with: {"ui_redraw_msg", "ui_redraw_token"}.
fn redraw(s: &Scan) -> R<Fields> {
    let r = redraw_message(s);
    let part = |i: usize| r.as_ref().map(|x| [x.0, x.1][i]).map_err(Clone::clone);
    let mut out = named(s, "ui_redraw_msg", part(0))?;
    out.extend(named(s, "ui_redraw_token", part(1))?);
    Ok(out)
}

/// The first message of the switch the window procedure takes WM_USER messages through, and how many.
const WM_USER_1: u64 = 0x401;
const MESSAGES: u64 = 0x14;

/// `_win_redraw_find`.
fn redraw_message(s: &Scan) -> R<(u64, u64)> {
    // `lea eax, [r - 0x401]; cmp eax, 0x13` at or after `from`
    let dispatch = |ins: &[Ins], from: usize| (from..ins.len().saturating_sub(1)).find(|&k| {
        ins[k].mnemonic == "lea" && rmatch(r"eax, \[r[a-z0-9]+ - 0x401\]$", &ins[k].op_str).is_some() && has(&ins[k + 1..ins.len().min(k + 3)], "cmp", |o| o == "eax, 0x13")
    });
    // message -> its case, through the jump table loaded within 16 instructions of k
    let cases = |ins: &[Ins], k: usize| -> Option<BTreeMap<u64, u64>> {
        let j = (k..(ins.len() - 1).min(k + 16)).find(|&j| ins[j].mnemonic == "lea" && ins[j + 1].mnemonic == "movsxd" && ins[j + 1].op_str.contains("rax*4") && rip_target(&ins[j]).is_some())?;
        let table = rip_target(&ins[j])?;
        (0..MESSAGES).map(|i| Some((WM_USER_1 + i, super::jumps_through(s, table, i)?))).collect()
    };
    // `cmp r, [rcx + T]`
    let token_at = |x: &Ins| rmatch(r"r[a-z0-9]+, qword ptr \[rcx \+ (0x[0-9a-f]+)\]$", &x.op_str).filter(|_| x.mnemonic == "cmp").map(|m| parse_int(&m[1]).unwrap() as u64);

    let ins = s.lx_body(wndproc(s)?, None)?;
    let Some(k) = dispatch(&ins, 0) else { miss!("redraw: no WM_USER dispatch in the window procedure") };
    // the messages that need the token, as a bit mask
    let Some((mask, k)) = (k..(ins.len() - 1).min(k + 8)).find_map(|j| {
        let m = rmatch(r"(e[a-z]+), (0x[0-9a-f]+)$", &ins[j].op_str).filter(|_| ins[j].mnemonic == "mov")?;
        (ins[j + 1].mnemonic == "bt" && ins[j + 1].op_str == format!("{}, eax", &m[1])).then(|| (parse_int(&m[2]).unwrap() as u64, j + 1))
    }) else { miss!("redraw: no validated-message mask") };
    let (mut base, mut found) = (0, None);
    for j in k + 1..ins.len().min(k + 12) {
        let x = &ins[j];
        if let Some(t) = token_at(x) {   // compared right here
            found = cases(&ins, j).map(|c| (t, c, ins.clone()));
            break;
        }
        // the window handed to a callee: `add rcx, imm` or `lea rcx, [rcx + imm]`
        let moved = match x.mnemonic.as_str() { "add" => rmatch(r"rcx, (0x[0-9a-f]+)$", &x.op_str), "lea" => rmatch(r"rcx, \[rcx \+ (0x[0-9a-f]+)\]$", &x.op_str), _ => None };
        if let Some(m) = moved { base = parse_int(&m[1]).unwrap() as u64; }
        if let Some(callee) = calls_in(std::slice::from_ref(x)).next() {   // compared there
            let h = s.lx_body(callee, None)?;
            for (i, y) in h.iter().take(16).enumerate() {
                let Some(t) = token_at(y).filter(|_| y.op_str.starts_with("r9, ")) else { continue };
                if let Some(hk) = dispatch(&h, i) { found = cases(&h, hk).map(|c| (base + t, c, h.clone())); break; }
            }
            break;
        }
    }
    let Some((token, cases, owner)) = found else { miss!("redraw: no window token check before the message cases") };
    // The draw function: the one these cases' function calls both forced (`mov r8b, 1`) and unforced
    // (`xor r8d, r8d`), r8 set within the 4 instructions before the call.
    let (mut plain, mut forced) = (BTreeSet::new(), BTreeSet::new());
    for (i, x) in owner.iter().enumerate() {
        let Some(t) = calls_in(std::slice::from_ref(x)).next() else { continue };
        for y in owner[i.saturating_sub(4)..i].iter().rev() {
            if y.mnemonic == "call" || y.mnemonic.starts_with('j') || y.mnemonic.starts_with("ret") { break; }
            if rmatch(r"r8[bdw]?, ", &y.op_str).is_none() { continue; }
            match (y.mnemonic.as_str(), y.op_str.as_str()) { ("xor", "r8d, r8d") => { plain.insert(t); } ("mov", "r8b, 1") => { forced.insert(t); } _ => {} }
            break;
        }
    }
    let draw = one(&plain & &forced, "redraw: draw function (called forced and unforced)")?;
    let mut draws = BTreeSet::new();
    for (&msg, &at) in cases.iter().filter(|c| mask >> (c.0 - WM_USER_1) & 1 == 1) {
        let mut sets = false;
        for y in s.disasm(at, at + 0x20)?.iter().take(5) {
            if y.mnemonic.starts_with('j') || y.mnemonic.starts_with("ret") { break; }
            if y.mnemonic == "mov" && y.op_str == "r8b, 1" { sets = true; }
            else if y.mnemonic == "call" { if sets && calls_in(std::slice::from_ref(y)).next() == Some(draw) { draws.insert(msg); } break; }
        }
    }
    let msg = one(draws, "ui_redraw_msg (force-draw case)")?;
    if !(0x1000..0x10000).contains(&token) { miss!("redraw: token offset {token:#x} out of range"); }
    Ok((msg, token))
}

/// `_listener_fields` and `_listener_mouse_move`, as the map has them.
fn listeners(s: &Scan) -> R<Fields> {
    let r = listener_offsets(s);
    let part = |f: &dyn Fn(&Listeners) -> R<u64>| r.as_ref().map_err(Clone::clone).and_then(f);
    let mut out = named(s, "listeners_mouse_down", part(&|l| Ok(l.down)))?;
    out.extend(named(s, "app_propagate", part(&|l| Ok(l.propagate)))?);
    out.extend(named(s, "listeners_mouse_move", part(&|l| l.moved.clone()))?);
    Ok(out)
}

struct Listeners { down: u64, propagate: u64, moved: R<u64> }

/// The top count in `n`, if it is at least `least` and four times the next one.
fn clear_winner(n: &BTreeMap<u64, usize>, least: usize) -> Option<u64> {
    match ranked(n.iter().map(|(&v, &n)| (v, n)))[..] {
        [(n, v)] if n >= least => Some(v),
        [(n, v), (next, _), ..] if n >= least && next * 4 <= n => Some(v),
        _ => None,
    }
}

/// gpui Interactivity's mouse-down (and mouse-move) listener Vecs and App's propagate_event byte.
fn listener_offsets(s: &Scan) -> R<Listeners> {
    let hovered = clicks::hitbox_is_hovered(s)?;
    // stop propagation: `mov byte [app + P], 0` in the listeners that ask whether they are hovered
    let mut stop: BTreeMap<u64, usize> = BTreeMap::new();
    let mut funcs = BTreeSet::new();
    for c in s.call_sites(hovered) { funcs.insert(s.func_of(c)?); }
    for &(b, e) in funcs.iter().filter(|r| r.1 - r.0 <= 0x400) {
        for x in s.disasm(b, e)? {
            let Some(m) = rmatch(r"byte ptr \[(r\w+) \+ (0x[0-9a-f]+)\], 0$", &x.op_str).filter(|_| x.mnemonic == "mov") else { continue };
            let at = parse_int(&m[2]).unwrap() as u64;
            if (0x400..0x1000).contains(&at) { *stop.entry(at).or_default() += 1; }
        }
    }
    if stop.is_empty() { miss!("listener fields: no stop_propagation store"); }
    let Some(propagate) = clear_winner(&stop, 20) else { miss!("listener fields: propagate {stop:x?}") };
    // The inline Vec pushes, `mov r, [rX + V + 0x10]; cmp r, [rX + V]`, and the closure each pushes
    // (the vtable `lea` after it): one that reads the event's button goes to mouse-down or mouse-up,
    // one that reads its position and asks whether it is hovered to mouse-move.
    let (mut buttons, mut moves): (BTreeMap<u64, usize>, BTreeMap<u64, BTreeSet<u64>>) = Default::default();
    for (at, _) in s.match_code(r"[\x48\x4c]\x8b[\x80-\xbf]....[\x48\x4c]\x3b[\x80-\xbf]....") {
        let code = s.img.read(at, 14);
        let word = |i: usize| u32::from_le_bytes(code[i..i + 4].try_into().unwrap()) as u64;
        let vec = word(10);
        if word(3) != vec + 0x10 || !(0x100..=0x400).contains(&vec) { continue; }
        let ins = s.disasm(at, at + 0x60)?;
        let Some(vtable) = ins.iter().filter(|x| x.mnemonic == "lea" && x.op_str.contains("rip +")).find_map(rip_target) else { continue };
        let Some(q) = s.words(vtable, 6).filter(|q| matches!(q[2], 1 | 2 | 4 | 8 | 16)) else { continue };
        let Some((b, e)) = q[3].checked_sub(s.img.base()).and_then(|f| s.lx_fn(f)) else { continue };
        let ins = s.disasm(b, e.min(b + 0x300))?;
        let head = &ins[..ins.len().min(40)];
        if head.iter().any(|y| y.op_str.contains("byte ptr [rdx + 0x10]")) { *buttons.entry(vec).or_default() += 1; }
        else if ["dword ptr [rdx]", "dword ptr [rdx + 4]"].iter().all(|p| has(head, "movss", |o| o.ends_with(p))) && calls_in(&s.disasm(b, e)?).any(|t| t == hovered) {
            moves.entry(vec).or_default().insert(b);
        }
    }
    let offs: Vec<u64> = buttons.iter().filter(|x| *x.1 >= 5).map(|x| *x.0).collect();
    let [down, up] = offs[..] else { miss!("listener fields: button Vecs {buttons:x?}") };
    if up - down != 0x18 { miss!("listener fields: button Vecs {buttons:x?}"); }
    // Mouse-move, as on macOS: a hovered-listener is pushed to two Vecs 0x18 apart, move the lower
    // one, which gpui keeps at mouse-up + 0x30 (down, up, pressure, move).
    let pairs: Vec<u64> = moves.iter().filter(|(v, f)| moves.get(&(*v + 0x18)).is_some_and(|g| !g.is_disjoint(f))).map(|x| *x.0).collect();
    let moved = if pairs == [down + 0x48] { Ok(down + 0x48) } else { Err(Miss::Error(format!("listener fields: mouse-move Vec {pairs:x?}, down {down:#x}"))) };
    Ok(Listeners { down, propagate, moved })
}

/// `_window_modifiers`: Window's modifier block, from gpui's Shift checks, `bt dword ptr [r + M], 0x10`.
fn window_modifiers(s: &Scan) -> R<u64> {
    let mut n: BTreeMap<u64, usize> = BTreeMap::new();
    for (at, _) in s.match_code(r"\x0f\xba[\xa0-\xa7]....\x10") {
        let v = u32::from_le_bytes(s.img.read(at + 3, 4)[..4].try_into().unwrap()) as u64;
        if (0x2000..0x10000).contains(&v) { *n.entry(v).or_default() += 1; }
    }
    if n.is_empty() { miss!("window modifiers: no Shift test"); }
    clear_winner(&n, 5).ok_or_else(|| Miss::Error(format!("window modifiers: {n:x?}")))
}

/// `_window_content_masks`: where Window keeps its content mask stack's pointer (its length is 8 after it).
fn content_masks(s: &Scan) -> R<u64> { one(mask_stacks(&s.lx_body(lists::display_name(s)?.painter, None)?), "content mask stack") }

/// Where `ins` pushes onto a stack of 16-byte entries far into an object: `mov I, [W + len]; cmp I, [W + cap]`,
/// then the pointer between those two loaded and the index scaled by 16.
fn mask_stacks(ins: &[Ins]) -> BTreeSet<u64> {
    let mut found = BTreeSet::new();
    for (k, w) in ins.windows(2).enumerate().filter(|(_, w)| w[0].mnemonic == "mov" && w[1].mnemonic == "cmp") {
        let Some(a) = rmatch(r"(\w+), qword ptr \[(\w+) \+ (0x[0-9a-f]+)\]$", &w[0].op_str) else { continue };
        let Some(len) = parse_int(&a[3]).map(|v| v as u64).filter(|v| *v >= 0x1000) else { continue };
        if w[1].op_str != format!("{}, qword ptr [{} + {:#x}]", &a[1], &a[2], len - 0x10) { continue; }
        let after = &ins[k + 2..ins.len().min(k + 14)];
        if has(after, "mov", |o| o.ends_with(&format!(" + {:#x}]", len - 8))) && has(after, "shl", |o| o.ends_with(", 4")) { found.insert(len - 8); }
    }
    found
}

/// `_text_run_size`: sizeof(ShapedRun), from paint_line's `mov r, [L + 8]; mov n, [L + 0x10]; shl n, K`.
fn text_run_size(s: &Scan) -> R<u64> {
    for w in s.lx_body(paint_line(s)?, None)?.windows(3) {
        if w[0].mnemonic != "mov" || w[1].mnemonic != "mov" || w[2].mnemonic != "shl" { continue; }
        let load = |x: &Ins, off: &str| rmatch(&format!(r"(r\w+), qword ptr \[(r\w+) \+ {off}\]$"), &x.op_str).map(|m| (m[1].to_string(), m[2].to_string()));
        let (Some(_ptr), Some(len)) = (load(&w[0], "8"), load(&w[1], "0x10")) else { continue };
        if _ptr.1 != len.1 { continue; }
        let Some(shift) = w[2].op_str.strip_prefix(&format!("{}, ", len.0)).and_then(super::int0).filter(|&k| k < 32) else { continue };
        if (0x20..=0x80).contains(&(1u64 << shift)) { return Ok(1 << shift); }
    }
    miss!("text_run_size: paint_line's runs loop not found")
}

/// `_text_paint_app`: 1 if TextLayout::paint still takes the App (r9, kept before its first call).
fn text_paint_app(s: &Scan) -> R<u64> {
    let ins = s.lx_body(text_paint(s)?, None)?;
    Ok(ins.iter().take(48).take_while(|x| x.mnemonic != "call").any(|x| x.mnemonic == "mov" && x.op_str.ends_with(", r9")) as u64)
}

#[cfg(test)]
mod tests {
    use crate::dis::Ins;

    #[test]
    fn the_mask_stack_is_where_the_painter_pushes() {
        let stacks = |text: &str| super::mask_stacks(&text.split("; ").map(|l| {
            let (m, o) = l.split_once(' ').unwrap();
            Ins { address: 0, size: 1, mnemonic: m.into(), op_str: o.into() }
        }).collect::<Vec<_>>()).into_iter().collect::<Vec<_>>();
        const PUSH: &str = "mov rdi, qword ptr [rsi + 0x2e70]; cmp rdi, qword ptr [rsi + 0x2e60]; jne 0x1000; mov rax, qword ptr [rsi + 0x2e68]; shl rdi, 4";
        assert_eq!(stacks(PUSH), [0x2e68]);
        assert!(stacks(&PUSH.replace("shl rdi, 4", "shl rdi, 5")).is_empty());
        assert!(stacks(&PUSH.replace("0x2e60", "0x2e58")).is_empty());
        assert!(stacks(&PUSH.replace("0x2e", "0x")).is_empty());   // too close to the front to be the window's
    }

    #[test]
    fn instructions_normalize_as_fields_py_does() {
        let n = super::normalized;
        for (m, o, want) in [
            ("mov", "rax, qword ptr [rcx + 0x70]", "mov r, qword ptr m"), ("lea", "rdx, [rip - 0x1234]", "lea r, m"),
            ("mov", "byte ptr [rax + 0x18], 8", "mov byte ptr m, i"), ("cmp", "sil, 0xff", "cmp r, i"), ("mov", "r14b, dl", "mov r, r"),
            ("movups", "xmmword ptr [rsp + 0x20], xmm10", "movups xmmword ptr m, r"), ("call", "0x1401000", "call i"), ("ret", "", "ret "),
            ("mov", "rax, qword ptr gs:[0x58]", "mov r, qword ptr gs:m"), ("imul", "eax, ecx, 0x5c", "imul r, r, i"),
        ] {
            assert_eq!(n(m, o), want);
        }
    }
}
