//! `_ui_site` (phxpatch.py): plugin element sites (runtime/ui/ui_inject.cpp), each the one
//! function with both a panic Location in its source file(s) and one of its own strings.
//! The runtime takes the first argument of each for the place the element goes to (`out`), so a function that
//! doesn't give that argument back is an error here (`returns_out`).
use super::layout::family;
use super::util::{one, parse_int, rip_target, rmatch, Miss, Scan, R};
use crate::dis::Ins;
use crate::miss;
use std::collections::BTreeSet;

/// `_UI_SITES`: name -> ([(crate, path)], string). The Linux scan leaves ui_site_account_panel out.
pub const UI_SITES: &[(&str, &[(&str, &str)], &str)] = &[
    ("ui_site_rail_item", &[("discord-desktop-guild-rail", "rail.rs"), ("discord-desktop-guild-rail", "rail/items.rs"),
                            ("discord-desktop-guild-rail", "rail/pending.rs")], "rail-home"),
    ("ui_site_account_panel", &[("discord-desktop", "ui/user_panel.rs")], "panelthread"),
    ("ui_site_typing", &[("discord-desktop-chat", "chat/typing.rs")], "TypingUsers"),
    ("ui_site_chatbar_gift", &[("discord-desktop-premium", "composer_gift_button.rs")], "gift-button.wrap"),
    ("ui_site_chatbar_gif", &[("discord-desktop-expressions", "chat/composer_buttons.rs")], "gif-button-pulse-"),
    ("ui_site_chatbar_emoji", &[("discord-desktop-expressions", "chat/composer_buttons.rs")], "default-emojis-popover"),
    ("ui_site_chatbar_sticker", &[("discord-desktop-expressions", "chat/composer_buttons.rs")], "Open sticker picker"),
    ("ui_site_chatbar_apps", &[("discord-desktop-apps", "chat/composer_apps_button.rs")], "apps-button"),
    ("ui_site_chatbar_send", &[("discord-desktop-chat", "chat/composer_buttons.rs")], "SEND_MESSAGE"),
    ("ui_site_settings_footer", &[("discord-desktop", "nav/settings/user/footer.rs")], "settings-footer-version"),
];

pub fn symbol(s: &Scan, name: &str) -> R<u64> {
    let r = s.memo(&format!("_ui_site/{name}"), || {
        let Some(&(_, locs, text)) = UI_SITES.iter().find(|u| u.0 == name) else {
            return Err(Miss::Error(format!("no UI site {name}")));
        };
        let with = |locs: &[(&str, &str)]| locs.iter()
            .fold(s.string_funcs(text), |hits, (krate, path)| &hits & &s.crate_location_funcs(krate, path));
        let mut hits = with(locs);
        // 2.0.102218 keeps the code of the last one, rail/pending.rs, in a function of its own.
        if hits.is_empty() && name == RAIL { hits = with(&locs[..2]); }
        // 2.0.102305 has only the locations of rail/items.rs left in it.
        if hits.is_empty() && name == RAIL { hits = with(&locs[1..2]); }
        // 2.0.102305 has the typing row in the crate of the composer's view.
        if hits.is_empty() && name == TYPING { hits = with(&[("discord-desktop-chat-composer-view", "typing_indicator.rs")]); }
        if hits.is_empty() && name == FOOTER { return node_footer(s, text); }
        // 2.0.102251 has no panic Location left in the send button's builder.
        let site = if hits.is_empty() && name == SEND { send_by_kind(s)? } else {
            if hits.len() != 1 { miss!("{name}: {} functions with its locations and '{text}'", hits.len()); }
            hits.into_iter().next().unwrap()
        };
        if returns_out(&s.lx_body(site, None)?) { return Ok(site); }
        if name == TYPING { return typing_element(s, site); }
        miss!("{name}: {site:#x} does not return its first argument, so it writes no element there")
    })?;
    Ok(*r)
}

const RAIL: &str = "ui_site_rail_item";
const SEND: &str = "ui_site_chatbar_send";
const TYPING: &str = "ui_site_typing";

/// The builder of the chat bar's send button by its kind: the composer keeps one builder per kind of button
/// (0 gift .. 4 apps, 5 send), and each crate gives it its own with `register(cx, builder, kind, vtable)`.
/// The apps button's says which function that is; the builder registered as kind 5 is the send button's.
pub fn send_by_kind(s: &Scan) -> R<u64> {
    let apps = symbol(s, "ui_site_chatbar_apps")?;
    let mut register = BTreeSet::new();
    for at in s.qword_hits(apps).into_iter().chain([apps]).flat_map(|p| s.refs(p)) {
        let Some(f) = s.lx_fn(at) else { continue };
        register.extend(registered(s, &s.lx_body(f.0, None)?).into_iter().filter(|r| r.1 == apps && r.2 == 4).map(|r| r.0));
    }
    let register = one(register, &format!("{SEND}: what takes the apps button's builder as kind 4"))?;
    let mut builders = BTreeSet::new();
    for f in s.lx_callers(register).into_iter().filter_map(|c| s.lx_fn(c)).collect::<BTreeSet<_>>() {
        builders.extend(registered(s, &s.lx_body(f.0, None)?).into_iter().filter(|r| r.0 == register && r.2 == 5).map(|r| r.1));
    }
    let send = one(builders, &format!("{SEND}: builders registered as kind 5"))?;
    if !s.string_funcs("SEND_MESSAGE").contains(&send) { miss!("{SEND}: {send:#x}, registered as kind 5, has no 'SEND_MESSAGE'"); }
    Ok(send)
}

/// The calls `f(_, builder, kind, ..)` of a function with a number for the kind: (f, builder, kind). The
/// builder's address comes from a `lea rsi` or from the .got.
fn registered(s: &Scan, ins: &[Ins]) -> Vec<(u64, u64, i64)> {
    kinds(ins).into_iter().filter_map(|(call, at, kind)| {
        let f = *s.lx_direct(&ins[call..=call]).first()?;
        let to = rip_target(&ins[at])?;
        Some((f, if ins[at].mnemonic == "lea" { to } else { s.qword(to) }, kind))
    }).collect()
}

/// The calls before which rsi gets something rip-relative and edx a number: (the call's place in `ins`, that of
/// rsi's, the number). Both are set after the call before.
fn kinds(ins: &[Ins]) -> Vec<(usize, usize, i64)> {
    let mut out = Vec::new();
    let (mut rsi, mut edx) = (None, None);
    for (k, x) in ins.iter().enumerate() {
        if x.mnemonic == "call" {
            if let (Some(at), Some(n)) = (rsi, edx) { out.push((k, at, n)); }
        }
        if x.mnemonic == "call" || x.mnemonic.starts_with('j') { (rsi, edx) = (None, None); continue; }
        let (dst, src) = x.op_str.split_once(", ").unwrap_or((&x.op_str, ""));
        match family(dst).filter(|_| !matches!(x.mnemonic.as_str(), "cmp" | "test" | "push")) {
            Some((r, _)) if r == "rsi" => rsi = (dst == "rsi" && matches!(x.mnemonic.as_str(), "lea" | "mov") && src.contains("[rip ")).then_some(k),
            Some((r, _)) if r == "rdx" => edx = match x.mnemonic.as_str() {
                "xor" if dst == src => Some(0),
                "mov" if family(src).is_none() => parse_int(src),
                _ => None,
            },
            _ => {}
        }
    }
    out
}

/// 2.0.102251 draws the typing row with code for all systems: the function with its strings gives a node (in
/// rax, no `out`), through a few functions with one caller each. The one of them that names the component
/// is what the view calls as before, (out, ..): it makes the node the element it writes to `out`.
fn typing_element(s: &Scan, draws: u64) -> R<u64> {
    // The second is its name in 2.0.102305.
    let named = &s.string_funcs("discord_desktop_chat::chat::typing::TypingIndicator")
        | &s.string_funcs("discord_desktop_chat_composer_view::typing_indicator::TypingIndicator");
    let mut inner = draws;
    for _ in 0..8 {
        let calls: Vec<u64> = s.lx_callers(inner);
        let callers: BTreeSet<u64> = calls.iter().copied().chain(s.rel32_sites(0xE9, inner)).filter_map(|c| s.lx_fn(c)).map(|f| f.0).collect();
        let f = one(callers, &format!("{TYPING}: callers of {inner:#x}, which draws the row"))?;
        if !named.contains(&f) { inner = f; continue; }
        let ins = s.lx_body(f, None)?;
        let at = ins.iter().position(|x| calls.first() == Some(&x.address)).filter(|_| calls.len() == 1);
        if !at.is_some_and(|at| node_to_out(&ins, at)) { miss!("{TYPING}: {f:#x} does not write the node's element to its first argument"); }
        return Ok(f);
    }
    miss!("{TYPING}: nothing that calls {draws:#x} names the component")
}

/// Whether the node the call at `at` gives (rax) is kept on the stack, and one later call gets it in what its
/// last argument points at (r9, r8 in 2.0.102305), with `out` as its first; `out` is returned.
fn node_to_out(ins: &[Ins], at: usize) -> bool {
    let kept = ins[at + 1..].iter().take_while(|x| x.mnemonic != "call")
        .find_map(|x| x.op_str.strip_suffix(", rax").filter(|d| x.mnemonic == "mov" && d.starts_with("qword ptr [rsp + ")));
    let Some(kept) = kept else { return false };
    let mut takes = 0;
    for (k, _) in ins.iter().enumerate().skip(at + 1).filter(|(_, x)| x.mnemonic == "call") {
        if holds_out(ins, k, "rdi") {
            let from = ins[..k].iter().rposition(|y| y.mnemonic == "call").map_or(0, |c| c + 1);
            let args = &ins[from..k];
            takes += args.windows(2).filter(|w| w.iter().all(|y| y.mnemonic == "mov") && w[0].op_str == format!("rax, {kept}")
                && rmatch(r"qword ptr \[r[89](?: \+ \w+)?\], rax$", &w[1].op_str).is_some()).count();
        }
    }
    takes == 1 && returns_out(ins)
}

/// Whether a function returns its first argument: before each `ret`, rax gets what rdi was at the start.
fn returns_out(ins: &[Ins]) -> bool {
    let rets: Vec<usize> = ins.iter().enumerate().filter(|(_, x)| x.mnemonic == "ret").map(|(k, _)| k).collect();
    !rets.is_empty() && rets.into_iter().all(|k| holds_out(ins, k, "rax"))
}

/// Whether `reg` holds the function's first argument at `ins[k]`: goes back from there over the moves between
/// registers and stack that brought it there. Reads the code as it lies, without following jumps.
fn holds_out(ins: &[Ins], k: usize, reg: &str) -> bool {
    let mut place = reg.to_string();
    for x in ins[..k].iter().rev() {
        if x.mnemonic == "call" {
            if matches!(place.as_str(), "rax" | "rcx" | "rdx" | "rsi" | "rdi" | "r8" | "r9" | "r10" | "r11") { return false; }
            continue;
        }
        if matches!(x.mnemonic.as_str(), "cmp" | "test" | "push") { continue; }
        let (dst, src) = x.op_str.split_once(", ").unwrap_or((&x.op_str, ""));
        let hit = dst == place || family(dst).is_some_and(|(r, _)| r == place);
        if !hit { continue; }
        if x.mnemonic != "mov" || dst != place || !(family(src).is_some_and(|f| f.1 == 8) || src.starts_with("qword ptr [rsp")) { return false; }
        place = src.to_string();
    }
    place == "rdi"
}

const FOOTER: &str = "ui_site_settings_footer";

/// Whether the settings footer is made of nodes on this build (`node_footer`).
pub fn footer_is_nodes(s: &Scan) -> R<bool> {
    let &(_, locs, _) = UI_SITES.iter().find(|u| u.0 == FOOTER).unwrap();
    symbol(s, FOOTER)?;
    Ok(s.crate_location_funcs(locs[0].0, locs[0].1).is_empty())
}

/// 2.0.102218 draws the footer with code for all systems: the one function with its strings gives a node
/// (in rax, no `out`). Its one caller is what Discord's settings call as before, (out, compact, .., cx): it
/// has the menu "More" opens, and makes the node the element it writes to `out`.
fn node_footer(s: &Scan, text: &str) -> R<u64> {
    let draws = one(s.string_funcs(text), &format!("{FOOTER}: functions with '{text}'"))?;
    let calls = s.lx_callers(draws);
    let callers: BTreeSet<u64> = calls.iter().filter_map(|&c| s.lx_fn(c)).map(|f| f.0).collect();
    let site = one(callers, &format!("{FOOTER}: callers of the footer's nodes"))?;
    if !s.string_funcs("settings-footer-more-menu").contains(&site) { miss!("{FOOTER}: {site:#x} has no menu"); }
    let ins = s.lx_body(site, None)?;
    let Some(at) = ins.iter().position(|x| x.address == calls[0]).filter(|_| calls.len() == 1) else {
        miss!("{FOOTER}: {site:#x} calls the footer's nodes {} times", calls.len())
    };
    if !gives_out(&ins, at) { miss!("{FOOTER}: {site:#x} does not write the node's element to its first argument"); }
    Ok(site)
}

/// Whether what the call at `at` gives goes into `out` (rdi) with the next call, and `out` is returned:
/// `mov rdi, R; mov rsi, rax; call`, then `mov rax, R` before the `ret`, R being the first argument,
/// kept in a register or on the stack at the start.
fn gives_out(ins: &[Ins], at: usize) -> bool {
    let movs = |w: &[Ins]| -> Vec<(String, String)> {
        w.iter().filter(|x| x.mnemonic == "mov").filter_map(|x| x.op_str.split_once(", ")).map(|(a, b)| (a.into(), b.into())).collect()
    };
    let Some(call) = ins[at + 1..].iter().position(|x| x.mnemonic == "call").map(|k| at + 1 + k) else { return false };
    let Some(ret) = ins[call..].iter().position(|x| x.mnemonic == "ret").map(|k| call + k) else { return false };
    let head = &ins[..ins.iter().position(|x| x.mnemonic == "call").unwrap_or(at)];
    let kept: Vec<String> = movs(head).into_iter().filter(|m| m.1 == "rdi").map(|m| m.0).collect();
    let before = movs(&ins[at + 1..call]);
    let Some((_, out)) = before.iter().find(|m| m.0 == "rdi") else { return false };
    let is_out = kept.contains(out) || before.iter().any(|(to, from)| to == out && kept.contains(from));
    is_out && rmatch(r"^r\w+$", out).is_some() && before.iter().any(|m| m.0 == "rsi" && m.1 == "rax")
        && movs(&ins[call..ret]).iter().any(|m| m.0 == "rax" && &m.1 == out)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn code(lines: &str) -> Vec<Ins> {
        lines.lines().enumerate().map(|(k, l)| {
            let (mnemonic, op_str) = l.trim().split_once(' ').unwrap_or((l.trim(), ""));
            Ins { address: k as u64, size: 1, mnemonic: mnemonic.into(), op_str: op_str.into() }
        }).collect()
    }

    // 2.0.102218, shortened: 0x900 gives the footer's node, 0x980 makes it an element.
    const SITE: &str = "push rbx\nmov r14, rcx\nmov qword ptr [rsp + 0x88], rdi\ncall 0x800\nmov r9, r14\ncall 0x900\n\
        mov rbx, qword ptr [rsp + 0x88]\nmov rdi, rbx\nmov rsi, rax\ncall 0x980\nlea rdi, [rsp + 0xf8]\ncall 0x990\nmov rax, rbx\npop rbx\nret";

    #[test]
    fn the_footer_s_node_becomes_the_element_in_out() {
        let ok = |lines: &str| gives_out(&code(lines), lines.lines().position(|l| l.trim() == "call 0x900").unwrap());
        assert!(ok(SITE));
        let kept = SITE.replace("mov qword ptr [rsp + 0x88], rdi", "mov rbx, rdi").replace("mov rbx, qword ptr [rsp + 0x88]\n", "");
        assert!(ok(&kept));
        assert!(!ok(&SITE.replace("mov rsi, rax", "mov rsi, r14")));                         // something else than the node
        assert!(!ok(&SITE.replace("mov rax, rbx\n", "")));                                   // out is not returned
        assert!(!ok(&SITE.replace("mov rbx, qword ptr [rsp + 0x88]", "mov rbx, qword ptr [rsp + 0x80]")));   // not out
        assert!(!ok("mov rbx, rdi\ncall 0x900\nret"));
    }

    #[test]
    fn a_site_gives_its_first_argument_back() {
        // Kept in a register, or on the stack too, with the end of the function before some of its code.
        assert!(returns_out(&code("push rbx\nmov rbx, rdi\ncall 0x100\nmov rax, rbx\npop rbx\nret\nmov rdi, rax\ncall 0x200")));
        let stack = "mov r15, rdi\nmov qword ptr [rsp + 0x180], r15\nmov r15, r9\ncall 0x100\nmov r15, qword ptr [rsp + 0x180]\ncmp r15, 1\nmov rax, r15\nadd rsp, 8\nret";
        assert!(returns_out(&code(stack)));
        // 2.0.102251's typing row: the view comes first and a node goes back.
        assert!(!returns_out(&code("mov r15, rsi\nmov rbx, rdi\ncall 0x100\nmov r14, rax\nmov rax, r14\nret")));
        assert!(!returns_out(&code(&stack.replace("mov r15, qword ptr [rsp + 0x180]", "mov r15, qword ptr [rsp + 0x188]"))));
        assert!(!returns_out(&code("mov rbx, rdi\nmov ebx, 1\nmov rax, rbx\nret")));   // written over
        assert!(!returns_out(&code("mov rbx, rdi\nmov rax, rbx\ncall 0x100\nret")));   // what the call gives
        assert!(!returns_out(&code("mov rbx, rdi\nmov rax, rbx\nret\nxor eax, eax\nret")));   // not at every end
        assert!(!returns_out(&code("ud2")));
    }

    // 2.0.102251, shortened: 0x700 gives the typing row's node, 0x800 makes it an element.
    const ROW: &str = "mov r13, rsi\nmov r15, rdi\ncall 0x700\nlea rdi, [rsp + 0x70]\nmov qword ptr [rsp + 0xf0], rax\ncall 0x100\n\
        lea r9, [rsp + 0x30]\nmov rax, qword ptr [rsp + 0xf0]\nmov qword ptr [r9 + 8], rax\nmov rdi, r15\nmov rsi, r12\ncall 0x800\n\
        lea rdi, [rsp + 0x120]\ncall 0x100\nmov rax, r15\nret";

    #[test]
    fn the_typing_row_s_node_becomes_the_element_in_out() {
        let ok = |lines: &str| node_to_out(&code(lines), 2);
        assert!(ok(ROW));
        assert!(ok(&ROW.replace("r9", "r8")));                                                              // 2.0.102305
        assert!(!ok(&ROW.replace("r9", "rcx")));
        assert!(!ok(&ROW.replace("mov rax, qword ptr [rsp + 0xf0]", "mov rax, qword ptr [rsp + 0xf8]")));   // not the node
        assert!(!ok(&ROW.replace("mov rdi, r15", "mov rdi, r13")));                                         // not to out
        assert!(!ok(&ROW.replace("mov rax, r15", "mov rax, r13")));                                         // out is not returned
    }

    #[test]
    fn a_kind_is_the_number_beside_the_builder() {
        // 2.0.102251: the gift button's (kind 0), the send button's (its address from the .got) and another kind.
        let gift = "lea rsi, [rip + 0xcf4bd]\nlea rcx, [rip + 0x20]\nmov rdi, rbx\nxor edx, edx\ncall 0x500";
        assert_eq!(kinds(&code(gift)), [(4, 0, 0)]);
        assert_eq!(kinds(&code("mov rsi, qword ptr [rip + 0x30]\nmov rdi, rbx\nmov edx, 5\ncall 0x500")), [(3, 0, 5)]);
        assert!(kinds(&code("mov rsi, r14\nmov edx, 5\ncall 0x500")).is_empty());
        assert!(kinds(&code("lea rsi, [rip + 0x30]\nmov edx, 5\nmov edx, eax\ncall 0x500")).is_empty());
        assert!(kinds(&code("mov edx, 5\ncall 0x400\nlea rsi, [rip + 0x30]\ncall 0x500")).is_empty());   // the call before's
    }
}
