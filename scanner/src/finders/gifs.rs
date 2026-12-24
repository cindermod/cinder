//! The GIF picker's tab on Linux (BetterGifPicker): no Python finder, cinder-scan only
//! (patcher/cinder_symbols.py LINUX_RUST_ONLY).
//!
//! A task's future is named by its closure type ("...GifTab::load_favorites::{{closure}}"): one function
//! refers to that name, the task's spawner calls it, and the spawner's caller is the method.
//!
//!   - gif_tab_load_favorites: GifTab::load_favorites(&mut self, &Option<(String, bool)>, cx).
//!   - gif_tab_new: the function that starts GifTab::load_front_page. It returns the tab through its first
//!     argument, begins with the view byte at 0xff, and loads the favourites with no query and its own
//!     fourth argument.
//!   - gif_tab_view_store: the Favorites tile's `mov byte ptr [tab + V], al` (al = 1), before it loads the
//!     favourites of the same tab. V must be the byte that gif_tab_new sets to 0xff.
//!
//! gif_picker_chat_pick (GifPaste) is in composer.rs.
use super::util::{one, parse_int, rmatch, Miss, Scan, R};
use crate::dis::Ins;
use crate::miss;
use std::collections::BTreeSet;
use std::sync::Arc;

const TAB: &str = "discord_desktop_expression_picker_view::gif::GifTab::";

pub fn symbol(s: &Scan, name: &str) -> R<u64> {
    Ok(match name {
        "gif_tab_new" => tab(s)?.new,
        "gif_tab_view_store" => tab(s)?.store,
        "gif_tab_load_favorites" => tab(s)?.load,
        _ => return Err(Miss::Error(format!("gifs has no {name}"))),
    })
}

/// The method that starts the task `method` names, and nothing else does.
fn starts(s: &Scan, method: &str) -> R<u64> {
    let callers = |f: u64| s.lx_callers(f).into_iter().filter_map(|c| s.lx_fn(c)).map(|c| c.0).collect::<BTreeSet<u64>>();
    let namer = one(s.string_funcs(&format!("{method}::{{{{closure}}}}")), &format!("{method}: its task's name"))?;
    let spawner = one(callers(namer), &format!("{method}: its task's spawner"))?;
    one(callers(spawner), method)
}

struct Tab { new: u64, store: u64, load: u64 }

fn tab(s: &Scan) -> R<Arc<Tab>> {
    s.memo("_lx_gif_tab", || {
        let load = starts(s, &format!("{TAB}load_favorites"))?;
        let new = starts(s, &format!("{TAB}load_front_page"))?;
        let views = first_view(&s.lx_body(new, None)?, load)?;
        let mut stores = BTreeSet::new();
        for f in s.lx_callers(load).into_iter().filter_map(|c| s.lx_fn(c)).map(|c| c.0).collect::<BTreeSet<u64>>() {
            stores.extend(tile_stores(&s.lx_body(f, None)?, load));
        }
        let (store, view) = one(stores, "gif_tab_view_store (the Favorites tile)")?;
        if !views.contains(&view) { miss!("gif_tab_view_store: writes +{view:#x}, but a new tab's 0xff is at {views:x?}"); }
        Ok(Tab { new, store, load })
    })
}

/// The offsets a new tab's byte 0xff is written at, if it loads the favourites as BetterGifPicker does:
/// `mov [q], -1; lea rsi, q; mov rdx, cx; call load`, with cx its fourth argument.
fn first_view(ins: &[Ins], load: u64) -> R<BTreeSet<i64>> {
    let head = &ins[..ins.iter().position(|x| x.mnemonic == "call").unwrap_or(0)];
    let cx = one(head.iter().filter(|x| x.mnemonic == "mov").filter_map(|x| x.op_str.strip_suffix(", rcx")).filter(|r| !r.contains('[')),
                 "gif_tab_new: its fourth argument")?;
    let Some(k) = ins.iter().position(|x| x.mnemonic == "call" && parse_int(&x.op_str) == Some(load as i64)) else { miss!("gif_tab_new: does not load the favourites") };
    let before = &ins[k.saturating_sub(6)..k];
    if !before.iter().any(|x| x.op_str == format!("rdx, {cx}")) || !before.iter().any(|x| x.op_str.ends_with("], 0xffffffffffffffff")) {
        miss!("gif_tab_new: does not load the favourites with no query and its fourth argument");
    }
    // Written alone, or as the high byte of a pair.
    let mut out = BTreeSet::new();
    for x in ins.iter().filter(|x| x.mnemonic == "mov") {
        let Some(m) = rmatch(r"(byte|word) ptr \[r\w+ \+ (0x[0-9a-f]+)\], (0x[0-9a-f]+)$", &x.op_str) else { continue };
        let (at, v) = (parse_int(&m[2]).unwrap(), parse_int(&m[3]).unwrap());
        if &m[1] == "byte" && v == 0xff { out.insert(at); }
        if &m[1] == "word" && v >> 8 == 0xff { out.insert(at + 1); }
    }
    Ok(out)
}

/// `mov al, 1; mov byte ptr [tab + V], al` before a load of the favourites of the same `tab`: (its address, V).
fn tile_stores(ins: &[Ins], load: u64) -> Vec<(u64, i64)> {
    let mut out = Vec::new();
    for (k, w) in ins.windows(2).enumerate() {
        if w[0].mnemonic != "mov" || w[0].op_str != "al, 1" || w[1].mnemonic != "mov" { continue; }
        let Some(m) = rmatch(r"byte ptr \[(r\w+) \+ (0x[0-9a-f]+)\], al$", &w[1].op_str) else { continue };
        let after = &ins[k + 2..ins.len().min(k + 18)];
        let Some(c) = after.iter().position(|x| x.mnemonic == "call") else { continue };
        if parse_int(&after[c].op_str) == Some(load as i64) && after[..c].iter().any(|x| x.mnemonic == "mov" && x.op_str == format!("rdi, {}", &m[1])) {
            out.push((w[1].address, parse_int(&m[2]).unwrap()));
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::super::message::tests::code;
    use super::*;

    #[test]
    fn a_new_tabs_view_and_the_tiles_store() {
        let new = ["mov r12, rcx", "call 0x99", "mov word ptr [rbx + 0x47f], 0xff02", "lea rsi, [rsp + 0x350]", "mov qword ptr [rsi], 0xffffffffffffffff",
                   "lea rdi, [rsp + 0x6d8]", "mov rdx, r12", "call 0x1000"];
        assert_eq!(first_view(&code(&new), 0x1000).unwrap(), BTreeSet::from([0x480]));
        let other_cx: Vec<&str> = new.iter().map(|l| if *l == "mov rdx, r12" { "mov rdx, r13" } else { l }).collect();
        assert!(first_view(&code(&other_cx), 0x1000).is_err());

        let tile = ["mov al, 1", "mov byte ptr [r15 + 0x480], al", "lea rsi, [rsp + 0x310]", "mov rdi, r15", "call 0x1000"];
        assert_eq!(tile_stores(&code(&tile), 0x1000), vec![(1, 0x480)]);
        let other_tab: Vec<&str> = tile.iter().map(|l| if *l == "mov rdi, r15" { "mov rdi, r14" } else { l }).collect();
        assert!(tile_stores(&code(&other_tab), 0x1000).is_empty());
    }
}
