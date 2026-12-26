//! `_ui_site` (phxpatch.py): plugin element sites (runtime/ui/ui_inject.cpp), each the one
//! function with both a panic Location in its source file(s) and one of its own strings.
use super::util::{one, rmatch, Miss, Scan, R};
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
        if hits.is_empty() && name == "ui_site_rail_item" { hits = with(&locs[..2]); }
        if hits.is_empty() && name == FOOTER { return node_footer(s, text); }
        if hits.len() != 1 { miss!("{name}: {} functions with its locations and '{text}'", hits.len()); }
        Ok(hits.into_iter().next().unwrap())
    })?;
    Ok(*r)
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
}
