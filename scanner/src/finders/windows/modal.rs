//! Ports the workspace hook finders (`_workspace_hooks`, `_hook`, `_modal_opts_vtable_lea`) and
//! `_chat_pane_type_id`, `_client_mods_false`, `_theme_tokens_json` and `sym_loading_tip_text`
//! (phxpatch.py), which each look for one piece of data or code.
use super::has;
use crate::finders::net::callers;
use crate::finders::util::{one, parse_int, rip_target, rmatch, Miss, Scan, R};
use crate::{miss, patterns};
use std::collections::{BTreeMap, BTreeSet};
use std::sync::Arc;

pub fn symbol(s: &Scan, name: &str) -> R<u64> {
    match name {
        "modal_open" => hook(s, "modal_open_fn"),
        "modal_close" => hook(s, "modal_close_fn"),
        "context_menu_open" => hook(s, "context_menu_open_fn"),
        "modal_opts_vtable_lea" => opts_vtable_lea(s),
        _ => Err(Miss::Error(format!("the modal group has no {name}"))),
    }
}

pub fn data_symbol(s: &Scan, name: &str) -> R<u64> {
    match name {
        "chat_pane_type_id" => chat_pane_type_id(s),
        "client_mods_false" => client_mods_false(s),
        "theme_tokens_json" => theme_tokens_json(s),
        "loading_tip_text" => loading_tip_text(s),
        _ => Err(Miss::Error(format!("the data group has no {name}"))),
    }
}

/// `_workspace_hooks`: the functions Phoenix's workspace hook table is filled with. One function
/// writes it (`lea r11, [fn]; mov [rcx + slot], r11`, over and over): the one that takes the modal
/// opener's address.
fn hooks(s: &Scan) -> R<Arc<BTreeSet<u64>>> {
    s.memo("_workspace_hooks", || {
        let opener = patterns::copies(s, "modal_open_fn")?;
        if opener.len() != 1 { miss!("modal opener pattern fits {} functions", opener.len()); }
        let mut writers = BTreeSet::new();
        for site in s.refs(opener[0]) { writers.insert(s.func_of(site)?); }
        if writers.len() != 1 { miss!("modal opener's address is taken in {} functions", writers.len()); }
        let (b, e) = writers.into_iter().next().unwrap();
        let out: BTreeSet<u64> = s.disasm(b, e)?.windows(2).filter(|w| {
            w[0].mnemonic == "lea" && w[0].op_str.starts_with("r11, [rip") && w[1].mnemonic == "mov"
                && w[1].op_str.starts_with("qword ptr [rcx + ") && w[1].op_str.ends_with("], r11")
        }).filter_map(|w| rip_target(&w[0])).collect();
        if out.len() < 8 { miss!("hook table writer stores {} hooks", out.len()); }
        Ok(out)
    })
}

/// `_hook`: a workspace hook by its own pattern, confirmed by being stored in the hook table.
fn hook(s: &Scan, pattern: &str) -> R<u64> {
    let hits = patterns::copies(s, pattern)?;
    let hooks = hooks(s)?;
    let stored: Vec<u64> = hits.iter().copied().filter(|h| hooks.contains(h)).collect();
    let [f] = stored[..] else { miss!("{pattern}: {} of its {} matches are hooks", stored.len(), hits.len()) };
    Ok(f)
}

/// `_modal_opts_vtable_lea`: the `lea rcx, [vtable]; mov [rsp + 0x20], rcx` that passes a modal's
/// options to the opener.
fn opts_vtable_lea(s: &Scan) -> R<u64> {
    // Without the pattern: the function that names the modal's type and passes has_opts = 1.
    let (funcs, by_type) = match patterns::copies(s, "modal_opts_user") {
        Ok(f) => (f.iter().copied().collect::<BTreeSet<u64>>(), false),
        Err(_) => (s.string_funcs("leyline::modal::ModalView"), true),
    };
    let mut targets = BTreeSet::new();
    for f in funcs {
        let (_, e) = s.func_of(f)?;
        let ins = s.disasm(f, e)?;
        for (i, w) in ins.windows(2).enumerate() {
            if !(w[0].mnemonic == "lea" && w[0].op_str.starts_with("rcx, [rip") && w[1].mnemonic == "mov" && w[1].op_str == "qword ptr [rsp + 0x20], rcx") { continue; }
            let next = &ins[(i + 2).min(ins.len())..(i + 6).min(ins.len())];
            let one = has(next, "mov", |o| o == "r9d, 1") || (has(next, "push", |o| o == "1") && has(next, "pop", |o| o == "r9"));
            if by_type && !one { continue; }
            targets.extend(rip_target(&w[0]).map(|t| (t, w[0].address)));
        }
    }
    if targets.iter().map(|t| t.0).collect::<BTreeSet<_>>().len() != 1 { miss!("modal options vtable: {} candidates", targets.len()); }
    Ok(targets.first().unwrap().1)
}

/// `_chat_pane_type_id`: ChatPaneView's TypeId, the 16 bytes before its type name. The name is also
/// in panic paths and next to pointers, so what comes before must be neither text nor two pointers.
fn chat_pane_type_id(s: &Scan) -> R<u64> {
    const NAME: &str = "discord_desktop_chat::chat::pane::ChatPaneView";
    let mut ids: BTreeMap<Vec<u8>, u64> = BTreeMap::new();
    for h in s.strings(NAME) {
        let (Some(before), Some(after)) = (h.checked_sub(16).and_then(|a| s.img.bytes(a, 16)), s.img.bytes(h + NAME.len() as u64, 2)) else { continue };
        if after != [0, 0] || before.iter().filter(|c| (32..127).contains(*c)).count() > 10 { continue; }
        let pointer = |b: &[u8]| u64::from_le_bytes(b.try_into().unwrap()).checked_sub(s.img.base()).is_some_and(|r| r < s.img.size_of_image());
        if pointer(&before[..8]) && pointer(&before[8..]) { continue; }
        ids.entry(before.to_vec()).or_insert(h - 16);
    }
    if ids.len() != 1 { miss!("ChatPaneView type id: {} candidates", ids.len()); }
    Ok(ids.into_values().next().unwrap())
}

/// `_client_mods_false`: a check for the release, not used by the runtime: a field that Phoenix's
/// constructor sets to a constant.
fn client_mods_false(s: &Scan) -> R<u64> {
    let mut fields = BTreeSet::new();
    for r in s.strings("has_client_mods").into_iter().flat_map(|t| s.refs(t)) {
        let Some((b, e)) = s.lx_fn(r) else { continue };
        let offs: BTreeSet<i64> = s.disasm(b, e)?.iter().filter(|x| x.mnemonic == "lea" && x.address + 0x20 >= r && x.address < r + 0x40)
            .filter_map(|x| rmatch(r"r9, \[r\w+ \+ (0x[0-9a-f]+)\]$", &x.op_str).and_then(|m| parse_int(&m[1]))).collect();
        fields.extend(offs.iter().copied().filter(|f| offs.contains(&(f - 4))));
    }
    let mut found = BTreeMap::new();
    for &f in &fields {
        let le = |v: i64| (v as u32).to_le_bytes();
        for reg in (0..8u8).filter(|&r| r != 4) {
            let code = [&[0xC6, 0x80 | reg][..], &le(f), &[0, 0xC7, 0x80 | reg], &le(f - 4), &le(4)].concat();
            if let Some(at) = memchr::memmem::find(s.img.text_bytes(), &code) { found.insert(f, s.img.text().0 + at as u64); break; }
        }
    }
    let missing: Vec<String> = fields.iter().filter(|f| !found.contains_key(f)).map(|f| format!("'{f:#x}'")).collect();
    if found.is_empty() || !missing.is_empty() {
        let what = if missing.is_empty() { "none found".to_string() } else { format!("[{}]", missing.join(", ")) };
        miss!("client_mods_false: not the expected constant (fields {what}): look at the build before shipping");
    }
    Ok(*found.last_key_value().unwrap().1)   // SuperProperties' field is the last one
}

/// `_theme_tokens_json`: the start of the embedded theme file.
fn theme_tokens_json(s: &Scan) -> R<u64> {
    let hits = s.strings("\"generated\": \"mana-gpui/tools/gen_tokens.py");
    let [at] = hits[..] else { miss!("theme file marker found {} times", hits.len()) };
    let from = at.saturating_sub(256);
    match s.img.read(from, at - from).iter().rposition(|&c| c == b'{') {
        Some(i) => Ok(from + i as u64),
        None => miss!("theme file start not found"),
    }
}

/// `sym_loading_tip_text`: the connecting screen's tip for a tip number, with what the runtime relies
/// on when it writes a tip itself (runtime/core/loading_quotes.cpp).
fn loading_tip_text(s: &Scan) -> R<u64> {
    let tip = one(s.string_funcs("LOADING_LINE_1"), "loading_tip_text")?;
    let render = one(s.string_funcs("LOADING_DID_YOU_KNOW"), "loading_tip_text: connecting screen")?;
    if callers(s, tip) != BTreeSet::from([render]) { miss!("loading_tip_text: not called only from the connecting screen"); }
    let (b, e) = s.func_of(tip)?;
    let (mut out, mut bound) = (None, None);
    for x in s.disasm(b, b + 0x40)? {
        if x.mnemonic == "mov" && x.op_str.ends_with(", rcx") && out.is_none() { out = x.op_str.split(',').next().map(str::to_string); }
        if x.mnemonic == "cmp" { if let Some(n) = x.op_str.strip_prefix("rdx, ") { bound = super::int0(n); break; } }
    }
    let (Some(out), Some(8..=0xff)) = (out, bound) else { miss!("loading_tip_text: no `mov reg, rcx` / `cmp rdx, imm8` at its start") };
    // `out = {tag 0, SmolStr}`, the 24-byte text copied from a call's result
    let ins = s.disasm(b, e)?;
    let stores = ins.iter().enumerate().filter(|&(k, x)| {
        let clears = ins.get(k + 1).is_some_and(|n| (n.mnemonic == "mov" || n.mnemonic == "and") && n.op_str == format!("qword ptr [{out}], 0"));
        let before = &ins[k.saturating_sub(6)..k];
        x.mnemonic == "movups" && x.op_str == format!("xmmword ptr [{out} + 8], xmm0") && clears
            && has(before, "mov", |o| o == format!("qword ptr [{out} + 0x18], rax")) && has(before, "call", |_| true)
            && before.last().is_some_and(|p| p.mnemonic == "movups" && p.op_str.starts_with("xmm0, xmmword ptr ["))
    }).count();
    if stores < 2 { miss!("loading_tip_text: {stores} `out = {{0, SmolStr}}` stores, expected the shared ones"); }
    Ok(tip)
}
