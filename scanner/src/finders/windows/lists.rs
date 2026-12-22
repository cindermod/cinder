//! Ports the finders for lists and rows (phxpatch.py): the DM list, the member list, the voice users'
//! names, a profile's roles, the unread badges, a forum's defaults and the message header.
use super::field_state::stack_args;
use super::{by_pattern, callee, callees, caller_funcs, calls_in, has, naming, small};
use crate::dis::Ins;
use crate::finders::util::{hex, one, rip_target, rmatch, rsearch, Miss, Scan, DESKTOP, R};
use crate::miss;
use crate::patterns::{self, refers_to};
use std::collections::{BTreeMap, BTreeSet};
use std::sync::Arc;

pub fn symbol(s: &Scan, name: &str) -> R<u64> {
    match name {
        "header_time_build" => header_time_build(s),
        "header_author_name" => header_author_name(s),
        "dm_row_render" => dm_row_render(s),
        "dm_list_keys" => one_of(&dm_list(s)?.0, "DM list key maker"),
        "dm_list_heights" => one_of(&dm_list(s)?.1, "DM list height builder"),
        "member_row_a" => Ok(member_rows(s)?[0]),
        "member_row_b" => Ok(member_rows(s)?[1]),
        "member_row_c" => Ok(member_rows(s)?[2]),
        "voice_name_leaf" => voice_name_leaf(s),
        "profile_roles_section" => profile_roles_section(s),
        "pending_friends_row" => Ok(pending(s)?.row),
        "pending_home_total" => Ok(pending(s)?.home),
        "message_requests_count" => Ok(pending(s)?.requests),
        "forum_default_layout" => forum_defaults(s).map(|x| x.0),
        "forum_default_sort" => forum_defaults(s).map(|x| x.1),
        "display_name_paint" => Ok(display_name(s)?.painter),
        "display_name_glyphs" => Ok(display_name(s)?.glyphs),
        "paint_glyph" => Ok(display_name(s)?.colour),
        "paint_glyph_plain" => Ok(display_name(s)?.plain),
        _ => Err(Miss::Error(format!("the lists group has no {name}"))),
    }
}

fn one_of(hits: &BTreeSet<u64>, what: &str) -> R<u64> {
    if hits.len() != 1 { miss!("expected 1 {what}, found {}", hits.len()); }
    Ok(*hits.first().unwrap())
}

fn hexes<'a>(v: impl IntoIterator<Item = &'a u64>) -> String { v.into_iter().map(|&x| hex(x)).collect::<Vec<_>>().join(", ") }

// ---------------------------------------------------------------- a message's header

/// `_time_text_funcs`: the two message header builders that style the time ("message-time-text").
fn time_text_funcs(s: &Scan) -> R<[u64; 2]> {
    let f: Vec<u64> = naming(s, "message-time-text")?.into_iter().collect();
    let [a, b] = f[..] else { miss!("expected 2 functions using message-time-text, found {}", f.len()) };
    Ok([a, b])
}

/// `sym_header_time_build`: of those two, the one with more arguments: it takes the visible time.
fn header_time_build(s: &Scan) -> R<u64> {
    let mut n = Vec::new();
    for f in time_text_funcs(s)? { n.push((stack_args(s, f)?.unwrap_or(0), f)); }
    n.sort();
    if n[0].0 == n[1].0 { miss!("message-time-text builders take as many arguments: {n:x?}"); }
    Ok(n[1].1)
}

/// `sym_header_author_name`: of the functions both builders call and nothing else calls, the one
/// without string or source references that takes the most arguments.
fn header_author_name(s: &Scan) -> R<u64> {
    let [a, b] = time_text_funcs(s)?;
    let mut scored = Vec::new();
    for t in &callees(s, a)? & &callees(s, b)? {
        if s.lx_fn(t).is_none_or(|r| r.0 != t) || !refers_to(s, t)?.is_empty() { continue; }
        if caller_funcs(s, t)? != BTreeSet::from([a, b]) { continue; }
        scored.push((stack_args(s, t)?.unwrap_or(0), t));
    }
    scored.sort_by(|a, b| b.cmp(a));
    if scored.is_empty() || scored[0].0 < 8 || (scored.len() > 1 && scored[1].0 >= scored[0].0) { miss!("no single author name producer among {scored:x?}"); }
    Ok(scored[0].1)
}

// ---------------------------------------------------------------- the DM list

/// `sym_dm_row_render`: the function with the DM row's wave button and its Close DM menu item.
fn dm_row_render(s: &Scan) -> R<u64> { one_of(&(&naming(s, "dm-wave-sending")? & &naming(s, "CLOSE_DM")?), "DM row render") }

/// `_rip_f32`: the float at a `[rip + X]` operand.
fn rip_f32(s: &Scan, x: &Ins) -> Option<f32> {
    if !x.op_str.contains("[rip + ") { return None; }
    s.img.bytes(rip_target(x)?, 4).map(|b| f32::from_le_bytes(b.try_into().unwrap()))
}

/// `_dm_list_parts`: (keys, heights) among what dms.rs' functions call. keys(vec, begin, end) maps each
/// channel id to a key: a loop that hashes {&str, 2, id} and stores rax at [vec + i*8].
/// heights(acc, iter), one call deeper, writes 0x18-byte entries with max(h, 0) * 4.0 rounded.
fn dm_list(s: &Scan) -> R<Arc<(BTreeSet<u64>, BTreeSet<u64>)>> {
    s.memo("_dm_list", || {
        let is_keys = |f: u64| -> R<bool> {
            let Some((b, e)) = small(s, f, 0x140) else { return Ok(false) };
            let ins = s.disasm(b, e)?;
            Ok(has(&ins, "mov", |o| rmatch(r"qword ptr \[rsp \+ 0x[0-9a-f]+\], 2$", o).is_some()) && has(&ins, "mov", |o| rsearch(r"\[r\w+ \+ r\w+\*8\], rax$", o).is_some())
                && ins.iter().filter(|x| x.mnemonic == "call").count() == 2)
        };
        let is_heights = |f: u64| -> R<bool> {
            let Some((b, e)) = small(s, f, 0x300) else { return Ok(false) };
            let ins = s.disasm(b, e)?;
            Ok(ins.iter().any(|x| x.mnemonic == "movss" && rip_f32(s, x) == Some(4.0)) && has(&ins, "cvttss2si", |_| true) && has(&ins, "maxss", |_| true) && has(&ins, "add", |o| o.ends_with(", 0x18")))
        };
        let mut called = BTreeSet::new();
        for p in s.location_funcs_any(&format!("{DESKTOP}discord-desktop-private-channels/src\\ui\\sidebar\\dms.rs")) { called.extend(callees(s, p)?); }
        let (mut keys, mut heights, mut deeper) = (BTreeSet::new(), BTreeSet::new(), BTreeSet::new());
        for c in called {
            if is_keys(c)? { keys.insert(c); }
            if let Some((b, e)) = s.lx_fn(c).filter(|r| r.1 - r.0 <= 0x200) { deeper.extend(calls_in(&s.disasm(b, e)?)); }
        }
        for c in deeper { if is_heights(c)? { heights.insert(c); } }
        Ok((keys, heights))
    })
}

// ---------------------------------------------------------------- the member list, voice users

/// `_member_rows`: [a, b, c], the "member-row" functions that call the two "member-row" helpers every
/// builder calls. a and b take 5 arguments (a has one caller, b two), c takes 6.
fn member_rows(s: &Scan) -> R<Arc<[u64; 3]>> {
    s.memo("_member_rows", || {
        let rows = naming(s, "member-row")?;
        let mut callers = BTreeMap::new();
        for &f in &rows { callers.insert(f, caller_funcs(s, f)?); }
        let helpers: Vec<&BTreeSet<u64>> = callers.values().filter(|c| c.len() == 3 && c.is_subset(&rows)).collect();
        let builders = helpers.iter().skip(1).fold(helpers.first().map(|h| (*h).clone()).unwrap_or_default(), |a, h| &a & *h);
        if helpers.len() < 2 || builders.len() != 3 { miss!("member rows: {} helpers, {} builders", helpers.len(), builders.len()); }
        let mut kinds: [Vec<u64>; 3] = Default::default();
        for f in builders {
            match (stack_args(s, f)?, callers[&f].len()) { (Some(5), 1) => kinds[0].push(f), (Some(5), 2) => kinds[1].push(f), (Some(6), _) => kinds[2].push(f), _ => {} }
        }
        let [[a], [b], [c]] = [&kinds[0][..], &kinds[1][..], &kinds[2][..]] else { miss!("member rows: builders do not split into a, b and c") };
        Ok([*a, *b, *c])
    })
}

/// `sym_voice_name_leaf`: the function only the voice user's row calls that styles the name with
/// Div::text_color twice (the theme's colour or the speaking one).
fn voice_name_leaf(s: &Scan) -> R<u64> {
    let row = patterns::symbol(s, "voice_user_row")?;
    let colour = patterns::copies(s, "role_text_color")?;
    let mut hits = Vec::new();
    for t in callees(s, row)? {
        let Some((b, e)) = s.lx_fn(t).filter(|r| r.0 == t) else { continue };
        if caller_funcs(s, t)? == BTreeSet::from([row]) && calls_in(&s.disasm(b, e)?).filter(|c| colour.contains(c)).count() == 2 { hits.push(t); }
    }
    let [f] = hits[..] else { miss!("expected 1 voice name leaf, found {}", hits.len()) };
    Ok(f)
}

/// `sym_profile_roles_section`: the profile card calls the role count helper and right after it the
/// section, which keys its rows "pb-roles-last-{}-{}".
fn profile_roles_section(s: &Scan) -> R<u64> {
    let count = by_pattern(s, "profile_roles_count")?;
    let sections = naming(s, "pb-roles-last-")?;
    let mut hits = BTreeSet::new();
    for site in s.call_sites(count) {
        for x in s.disasm(site + 5, site + 0x200)? {
            if let Some(t) = callee(&x).filter(|t| sections.contains(t)) { hits.insert(t); break; }
            if matches!(x.mnemonic.as_str(), "ret" | "jmp") && !x.op_str.starts_with("0x") { break; }
        }
    }
    if hits.len() != 1 { miss!("profile_roles_section: expected 1 roles section after the count helper, found [{}]", hexes(&hits)); }
    Ok(hits.pop_first().unwrap())
}

// ---------------------------------------------------------------- badge counts

struct Pending { row: u64, home: u64, requests: u64 }

/// `_pending_sum_parts`: what a function calls, in order, when it adds two qwords off its stack and
/// saturates the sum to u32.
fn sum_parts(ins: &[Ins]) -> Option<Vec<u64>> {
    let adds = has(ins, "add", |o| o.starts_with('r') && o.contains(", qword ptr [rsp + "));
    let saturates = has(ins, "mov", |o| o.ends_with(", 0xffffffff")) && has(ins, "cmovae", |_| true);
    (adds && saturates).then(|| calls_in(ins).collect())
}

/// `_pending_counts`: Phoenix's counts of incoming friend requests and message requests. The first is
/// two store counts added, A + B, and the sum is inlined where it is shown: in row(store) alone, which
/// the DM list's Friends row calls; in home(store) with message_requests(store) added.
fn pending(s: &Scan) -> R<Arc<Pending>> {
    s.memo("_pending_counts", || {
        let parts = |f: u64| -> R<Option<(Vec<Ins>, Vec<u64>)>> {
            let Some((b, e)) = small(s, f, 0x80) else { return Ok(None) };
            let ins = s.disasm(b, e)?;
            Ok(sum_parts(&ins).map(|c| (ins, c)))
        };
        let called_by = |text: &str| -> R<BTreeSet<u64>> {
            let mut out = BTreeSet::new();
            for f in naming(s, text)? { out.extend(callees(s, f)?); }
            Ok(out)
        };
        let mut rows = BTreeSet::new();
        for f in called_by("dm-friends-link")? {
            if let Some((_, c)) = parts(f)? { if let [a, b] = c[..] { if a != b { rows.insert((f, a, b)); } } }
        }
        if rows.len() != 1 { miss!("pending_friends_row: expected 1 two-count sum called by the Friends row, found {rows:x?}"); }
        let (row, a, b) = rows.pop_first().unwrap();
        let by_requests = called_by("dm-message-requests-link")?;
        let mut homes = BTreeSet::new();
        for f in super::callers(s, a) {
            let Some((ins, c)) = parts(f)? else { continue };
            let [x, y, n] = c[..] else { continue };
            if (x, y) != (a, b) || n == a || n == b || !by_requests.contains(&n) { continue; }
            let at = ins.iter().position(|x| callee(x) == Some(n)).unwrap();
            let after = &ins[at + 1..];
            if has(after, "add", |o| o.starts_with("eax, e")) && after.iter().any(|x| x.mnemonic.starts_with("cmov")) { homes.insert((f, n)); }
        }
        if homes.len() != 1 { miss!("pending_home_total: expected 1 sum of the two counts and the message request count, found {homes:x?}"); }
        let (home, requests) = homes.pop_first().unwrap();
        if row == home { miss!("pending_home_total: the same function as pending_friends_row"); }
        Ok(Pending { row, home, requests })
    })
}

// ---------------------------------------------------------------- forums

/// `_forum_defaults`: (layout, sort), Phoenix's getters of a forum's defaults, both (store, channel_id).
/// The forum view's state resolver, at most two calls down from the function naming "forum-grid", calls
/// both and a third getter in a row.
fn forum_defaults(s: &Scan) -> R<(u64, u64)> {
    let r = s.memo("_forum_defaults", || {
        let body = |f: u64| -> R<Vec<Ins>> { small(s, f, 0x100).map_or(Ok(Vec::new()), |(b, e)| s.disasm(b, e)) };
        // 2 (gallery) for a media channel or one with the flag 0x400000, else the channel's own
        let is_layout = |f: u64| -> R<bool> {
            let ins = body(f)?;
            Ok(has(&ins, "cmp", |o| o.starts_with("word ptr [") && o.ends_with(", 0x10")) && has(&ins, "test", |o| o.starts_with("dword ptr [") && o.ends_with(", 0x400000")) && has(&ins, "mov", |o| o == "al, 2"))
        };
        // 1 (date posted) with that flag, else the channel's own Option<bool>
        let is_sort = |f: u64| -> R<bool> {
            let ins = body(f)?;
            Ok(has(&ins, "test", |o| o.starts_with("byte ptr [") && o.ends_with(", 0x40")) && has(&ins, "cmp", |o| o.starts_with("byte ptr [") && o.ends_with(", 1")) && has(&ins, "and", |o| o.starts_with("al, byte ptr [")))
        };
        let mut near = BTreeSet::new();
        for f in naming(s, "forum-grid")? {
            for c in callees(s, f)? { near.insert(c); near.extend(callees(s, c)?); }
        }
        let mut hits = BTreeSet::new();
        for f in near {
            let calls: Vec<u64> = calls_in(&body(f)?).collect();
            if calls.len() != 3 { continue; }
            let (mut layout, mut sort) = (BTreeSet::new(), BTreeSet::new());
            for c in calls { if is_layout(c)? { layout.insert(c); } if is_sort(c)? { sort.insert(c); } }
            // one function of both shapes is no answer: it would be hooked twice
            if layout.len() == 1 && sort.len() == 1 && layout != sort { hits.insert((f, *layout.first().unwrap(), *sort.first().unwrap())); }
        }
        if hits.len() != 1 { miss!("forum_default_layout: expected 1 forum view resolver calling both default getters, found {hits:x?}"); }
        let (_, layout, sort) = hits.pop_first().unwrap();
        Ok((layout, sort))
    })?;
    Ok(*r)
}

// ---------------------------------------------------------------- styled names

struct DisplayName { painter: u64, glyphs: u64, plain: u64, colour: u64 }

/// `_display_name_paint`: display_name.rs's canvas paint reads the text at its state + 0x70 and calls one
/// large function, the painter, three times. The painter's glyph loop reads the run's origin and walks
/// its 0x38-byte glyphs; every effect ends in one of gpui's two glyph paints, with or without a colour.
fn display_name(s: &Scan) -> R<Arc<DisplayName>> {
    s.memo("_display_name", || {
        let mut painters = BTreeSet::new();
        for f in s.location_funcs_any(&format!("{DESKTOP}discord-desktop-base/src\\features_ui\\display_name.rs")) {
            let ins = s.lx_body(f, None)?;
            if !ins.iter().take(60).any(|x| x.op_str.ends_with("[rcx + 0x70]")) { continue; }
            let mut counts: BTreeMap<u64, usize> = BTreeMap::new();
            for t in calls_in(&ins) { *counts.entry(t).or_default() += 1; }
            painters.extend(counts.into_iter().filter(|c| c.1 == 3 && s.lx_fn(c.0).is_some_and(|r| r.0 == c.0 && r.1 - r.0 >= 0x1000)).map(|c| (f, c.0)));
        }
        let (_, painter) = one(painters, "display name canvas paint and effect painter")?;
        let (mut loops, mut colour) = (BTreeSet::new(), BTreeSet::new());
        for t in callees(s, painter)? {
            let Some((b, e)) = small(s, t, 0x200) else { continue };
            let ins = s.disasm(b, e)?;
            let reads = |at: &str| ins.iter().any(|x| x.op_str.ends_with(&format!("dword ptr [rcx + {at}]")));
            if ins.iter().any(|x| x.mnemonic.starts_with("imul") && x.op_str.ends_with("qword ptr [rcx + 8], 0x38")) && reads("0x14") && reads("0x18") && reads("0x10") { loops.insert(t); }
            // the painter's single-glyph helper (it reads glyph + 0x2c) calls the one with a colour
            if e - b <= 0x80 && ins.iter().any(|x| x.op_str.ends_with("[r8 + 0x2c]")) {
                colour.extend(ins.windows(2).filter(|w| w[0].op_str == "rcx, rdx").filter_map(|w| callee(&w[1])));
            }
        }
        let glyphs = one(loops, "display name glyph loop")?;
        let plain: BTreeSet<u64> = s.lx_body(glyphs, None)?.windows(2).filter(|w| w[0].mnemonic == "mov" && w[0].op_str == "rcx, rsi").filter_map(|w| callee(&w[1])).collect();
        Ok(DisplayName { painter, glyphs, plain: one(plain, "glyph paint without colour")?, colour: one(colour, "glyph paint with colour")? })
    })
}
