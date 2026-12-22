//! Ports the notice bar's finders (phxpatch.py; runtime/ui/notices.cpp): what clears the shown notice,
//! its renderer's calls, and its Dismiss button.
use super::{caller_funcs, calls_in, naming};
use super::field_state::stack_args;
use crate::finders::util::{Miss, Scan, DESKTOP, R};
use crate::miss;
use crate::patterns;
use std::collections::BTreeSet;
use std::sync::Arc;

pub fn symbol(s: &Scan, name: &str) -> R<u64> {
    match name {
        "shown_notice_clear" => clear(s),
        "shown_notice_render_ret" => Ok(render(s)?.1 + 5),   // where the call returns to
        "message_notice_new" => message_new(s),
        "shown_notice_dismiss_click" => dismiss_click(s),
        _ => Err(Miss::Error(format!("the notices group has no {name}"))),
    }
}

/// `sym_shown_notice_clear`: the one function called both from the workspace's shown_notice.rs and from
/// platform/rpc_modals.rs, with at most 8 callers.
fn clear(s: &Scan) -> R<u64> {
    let called = |file: &str| -> R<BTreeSet<u64>> {
        let mut out = BTreeSet::new();
        for f in s.location_funcs_any(&format!("{DESKTOP}{file}")) { out.extend(calls_in(&s.lx_body(f, None)?)); }
        Ok(out)
    };
    let both = &called("discord-desktop-workspace/src\\shown_notice.rs")? & &called("discord-desktop/src\\platform\\rpc_modals.rs")?;
    let hits: Vec<u64> = both.into_iter().filter(|&t| s.call_sites(t).len() <= 8).collect();
    let [f] = hits[..] else { miss!("expected 1 shown_notice_clear, found {}", hits.len()) };
    Ok(f)
}

/// `_notice_render`: (the notice bar's renderer, its shown_notice_get call): the caller of
/// shown_notice_get that uses the "shown-notice" element id.
fn render(s: &Scan) -> R<Arc<(u64, u64)>> {
    s.memo("_notice_render", || {
        let users = naming(s, "shown-notice")?;
        let mut sites = Vec::new();
        for c in s.call_sites(patterns::symbol(s, "shown_notice_get")?) {
            let f = s.func_of(c)?.0;
            if users.contains(&f) { sites.push((f, c)); }
        }
        let [site] = sites[..] else { miss!("expected 1 notice renderer call of shown_notice_get, found {}", sites.len()) };
        Ok(site)
    })
}

/// `sym_message_notice_new`: the renderer's 6-argument callee that only it calls.
fn message_new(s: &Scan) -> R<u64> {
    let r = render(s)?.0;
    let mut hits = Vec::new();
    for t in calls_in(&s.lx_body(r, None)?).collect::<BTreeSet<_>>() {
        if s.lx_fn(t).is_none_or(|f| f.0 != t) { continue; }
        if stack_args(s, t)? == Some(6) && caller_funcs(s, t)? == BTreeSet::from([r]) { hits.push(t); }
    }
    let [f] = hits[..] else { miss!("expected 1 message_notice_new, found {}", hits.len()) };
    Ok(f)
}

/// `sym_shown_notice_dismiss_click`: the Dismiss button's click closure: `mov r8, r9; mov rax, [rcx];
/// mov rdx, [rcx + 8]; mov rcx, rax; jmp f` where f calls shown_notice_get.
fn dismiss_click(s: &Scan) -> R<u64> {
    let get = patterns::symbol(s, "shown_notice_get")?;
    let mut hits = Vec::new();
    for at in s.find_code(b"\x4d\x89\xc8\x48\x8b\x01\x48\x8b\x51\x08\x48\x89\xc1\xe9") {
        let Some(rel) = s.img.bytes(at + 14, 4) else { continue };
        let to = (at + 18).wrapping_add_signed(i32::from_le_bytes(rel.try_into().unwrap()) as i64);
        if s.lx_fn(to).is_some() && calls_in(&s.lx_body(to, None)?).any(|t| t == get) { hits.push(at); }
    }
    let [f] = hits[..] else { miss!("expected 1 notice dismiss closure, found {}", hits.len()) };
    Ok(f)
}
