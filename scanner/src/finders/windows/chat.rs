//! Ports the chat finders single plugins need (phxpatch.py): ImageLink, NoServerEmojis,
//! NoTypingAnimation, BetterUploadButton and StickerPaste.
use super::{by_pattern, callee, callers, first, has, is, kept, last_run, small};
use crate::dis::Ins;
use crate::finders::util::{one, parse_int, rmatch, rsearch, Miss, Scan, DESKTOP, R};
use crate::patterns::refers_to;
use crate::{miss, refuse};
use std::collections::BTreeSet;
use std::sync::Arc;

pub fn symbol(s: &Scan, name: &str) -> R<u64> {
    match name {
        "msg_image_link_hide" => Ok(image_link(s)?.check),
        "msg_image_link_reply" => image_link_reply(s),
        "emoji_search" => emoji_search(s),
        "emoji_rows_drop" => emoji_rows_drop(s),
        "typing_dots_anim" => Ok(typing_dots(s)?.0),
        "typing_dots_anim_ret" => Ok(typing_dots(s)?.1),
        "composer_plus_clicked" => plus_clicked(s),
        "composer_sticker_draft" => sticker_draft(s),
        _ => Err(Miss::Error(format!("the chat group has no {name}"))),
    }
}

// ---------------------------------------------------------------- a text that is only an image's link

/// "gifv" and "image" as the code compares an embed's type with them (the latter's last letter apart).
const GIFV: &str = ", 0x76666967";
fn compares_image(ins: &[Ins]) -> bool { has(ins, "mov", |o| o.ends_with(", 0x67616d69")) && has(ins, "xor", |o| o == "eax, 0x65") }

struct ImageLink { check: u64, inline: u64, mask: String }

/// `_image_link_hide`: hide(content, len, embeds, len) -> bool: whether a message's text is only the link
/// that made its one image or gif embed. The one small function comparing both types with a bit test and
/// a single call, isEmbedInline, that has a caller storing None as the text.
fn image_link(s: &Scan) -> R<Arc<ImageLink>> {
    s.memo("_image_link_hide", || {
        let mut hits = Vec::new();
        for f in s.find_code(b"gifv").into_iter().filter_map(|c| s.lx_fn(c)).filter(|r| r.1 - r.0 <= 0x100).collect::<BTreeSet<_>>() {
            let ins = s.disasm(f.0, f.1)?;
            let Some(k) = ins.iter().take(6).position(|x| is(x, "cmp", "r9, 1")) else { continue };
            if ins.get(k + 1).is_none_or(|x| x.mnemonic != "jne") || !has(&ins, "cmp", |o| o.ends_with(GIFV)) || !compares_image(&ins) { continue; }
            let calls: Vec<&Ins> = ins.iter().filter(|x| x.mnemonic == "call").collect();
            let ([call], Some((bt, mask))) = (&calls[..], bit_test(&ins)) else { continue };
            // the answer: `cmp <text len>, 1` right before the `sete al`
            if !(bt + 1..ins.len()).any(|k| is(&ins[k], "sete", "al") && ins[k - 1].mnemonic == "cmp" && ins[k - 1].op_str.ends_with(", 1")) { continue; }
            let Some(inline) = callee(call) else { continue };
            if !is_embed_inline(s, inline)? { continue; }
            let mut stores = false;
            for c in s.call_sites(f.0) { stores |= stores_none(&s.disasm(c, c + 0x20)?); }
            if stores { hits.push((f.0, inline, mask)); }
        }
        if hits.len() != 1 { miss!("image link hide check: expected 1, found {}", hits.len()); }
        let (check, inline, mask) = hits.pop().unwrap();
        Ok(ImageLink { check, inline, mask })
    })
}

/// The function's one `bt`, if `mov <its first register>, 0x<mask>` comes right before: (where, mask).
fn bit_test(ins: &[Ins]) -> Option<(usize, String)> {
    let mut at = (0..ins.len()).filter(|&k| ins[k].mnemonic == "bt");
    let (k, None) = (at.next()?, at.next()) else { return None };
    let before = ins.get(k.checked_sub(1)?).filter(|x| x.mnemonic == "mov")?;
    let mask = before.op_str.strip_prefix(first(&ins[k]))?.strip_prefix(", ").filter(|m| m.starts_with("0x"))?;
    Some((k, mask.to_string()))
}

/// `_image_link_is_inline`: isEmbedInline(embed) compares the type with "gifv" and "rich".
fn is_embed_inline(s: &Scan, f: u64) -> R<bool> {
    if s.lx_fn(f).is_none_or(|r| r.0 != f) { return Ok(false); }
    let ins = s.lx_body(f, None)?;
    Ok([GIFV, ", 0x68636972"].iter().all(|t| has(&ins, "cmp", |o| o.ends_with(t))))
}

/// `_image_link_none_store`: `call hide; test al, al; je; mov qword ptr [r], -2`.
fn stores_none(ins: &[Ins]) -> bool {
    ins.len() >= 4 && is(&ins[1], "test", "al, al") && ins[2].mnemonic == "je" && ins[3].mnemonic == "mov" && rmatch(r"qword ptr \[\w+\], 0xfffffffffffffffe$", &ins[3].op_str).is_some()
}

/// `sym_msg_image_link_reply`: the reply quote's copy of that check, check(message) -> bool: of the
/// other callers of isEmbedInline, the one of the same shape with the same mask.
fn image_link_reply(s: &Scan) -> R<u64> {
    let hide = image_link(s)?;
    let mut hits = Vec::new();
    for f in callers(s, hide.inline).into_iter().filter(|&f| f != hide.check) {
        let Some((b, e)) = small(s, f, 0x400).filter(|r| r.1 - r.0 > 0x100) else { continue };
        let ins = s.disasm(b, e)?;
        let all = |t: &dyn Fn(&Ins) -> bool| ins.iter().enumerate().filter(|(_, x)| t(x)).map(|(k, _)| k).collect::<Vec<_>>();
        let [gifv] = all(&|x| x.mnemonic == "cmp" && x.op_str.ends_with(GIFV))[..] else { continue };
        let [call] = all(&|x| callee(x) == Some(hide.inline))[..] else { continue };
        if call < gifv || !compares_image(&ins) { continue; }
        // one embed: `cmp <reg>, 1; jne` ahead of the type compares
        if !(0..gifv).any(|k| ins[k].mnemonic == "cmp" && rmatch(r"r\w+, 1$", &ins[k].op_str).is_some() && ins[k + 1].mnemonic == "jne") { continue; }
        let Some((bt, mask)) = bit_test(&ins) else { continue };
        if bt < call || mask != hide.mask { continue; }
        let Some(k) = (bt + 1..ins.len().min(bt + 5)).find(|&k| ins[k].mnemonic == "sete") else { continue };
        if ins[k - 1].mnemonic != "cmp" || !ins[k - 1].op_str.ends_with(", 1") { continue; }
        let Some(answer) = as_32_bits(&ins[k].op_str) else { continue };
        if ins.last().unwrap().mnemonic == "ret" && has(&ins[k..], "mov", |o| o == format!("eax, {answer}")) { hits.push(f); }
    }
    one(hits, "reply quote image link check")
}

/// The 32-bit name of a register's low byte.
fn as_32_bits(r8: &str) -> Option<String> {
    const NAMES: &[(&str, &str)] = &[("al", "eax"), ("bl", "ebx"), ("cl", "ecx"), ("dl", "edx"), ("sil", "esi"), ("dil", "edi"), ("bpl", "ebp")];
    NAMES.iter().find(|n| n.0 == r8).map(|n| n.1.to_string()).or_else(|| rmatch(r"(r\d+)b$", r8).map(|m| format!("{}d", &m[1])))
}

// ---------------------------------------------------------------- the emoji autocomplete

/// `sym_emoji_search`: search(out: &mut Vec<Row>, ..), the one call to which emoji_query hands its own
/// out pointer; emoji_query is its only caller.
fn emoji_search(s: &Scan) -> R<u64> {
    let ins = s.lx_body(by_pattern(s, "emoji_query")?, None)?;
    let Some(out) = kept(&ins, 24, "rcx") else { miss!("emoji_search: emoji_query does not keep rcx (its out Vec)") };
    // the last write to rcx before the call (within 4) is `mov rcx, out`
    let gets_out = |k: usize| ins[k.saturating_sub(4)..k].iter().rev().find(|x| x.mnemonic == "call" || matches!(first(x), "rcx" | "ecx")).is_some_and(|x| is(x, "mov", &format!("rcx, {out}")));
    let calls: BTreeSet<u64> = (0..ins.len()).filter_map(|k| callee(&ins[k]).filter(|_| gets_out(k))).collect();
    let search = one(calls, "emoji_search: emoji_query's call with its out Vec")?;
    if s.call_sites(search).len() != 1 { refuse!("emoji_search: called from more than emoji_query"); }

    // `_emoji_search_shape`. The hook passes 12 arguments on (8 on the stack, up to [rsp + 0x58]) and
    // reads the Vec after the search returns.
    let at = ins.iter().position(|x| callee(x) == Some(search)).unwrap();
    let past = ins[at.saturating_sub(24)..at].iter().filter(|x| matches!(x.mnemonic.as_str(), "mov" | "and")).filter_map(|x| rsearch(r"ptr \[rsp \+ (0x[0-9a-f]+)\], ", &x.op_str).and_then(|m| parse_int(&m[1])));
    if past.max().is_some_and(|a| a > 0x58) { refuse!("emoji_search: more stack arguments than the hook passes through"); }
    let mut returned = true;   // rax, rdx and xmm0 still hold what the search returned
    for x in ins[at + 1..].iter().take_while(|x| x.mnemonic != "ret") {
        let (dst, src) = x.op_str.split_once(", ").unwrap_or((&x.op_str, ""));
        if rmatch(&format!(r"\w+ ptr \[{out}\b"), dst).is_some() { refuse!("emoji_search: emoji_query writes its out Vec after the search"); }
        let result = |o: &str| rsearch(r"\b(rax|eax|al|rdx|edx|dl|xmm0)\b", o).is_some();
        if matches!(x.mnemonic.as_str(), "call" | "jmp") { returned = false; }
        else if returned && (result(src) || (!matches!(x.mnemonic.as_str(), "mov" | "lea") && result(dst))) { refuse!("emoji_search: emoji_query reads the search's return value"); }
    }
    truncates_to_limit(s, search)?;
    Ok(search)
}

/// `_emoji_search_limit`: the search's 10th argument is only the count its matches are truncated to, and
/// 0 skips that: NoServerEmojis passes 0 and truncates after filtering.
fn truncates_to_limit(s: &Scan, search: u64) -> R<()> {
    let ins = s.lx_body(search, None)?;
    let (mut pushes, mut sub, mut rbp) = (0, None, None);
    for x in ins.iter().take(20) {
        if x.mnemonic == "push" { pushes += 1; }
        else if x.mnemonic == "sub" && x.op_str.starts_with("rsp, ") { sub = parse_int(&x.op_str[5..]); }
        else if let Some(m) = rmatch(r"rbp, \[rsp \+ (0x[0-9a-f]+)\]$", &x.op_str).filter(|_| x.mnemonic == "lea") { rbp = parse_int(&m[1]); break; }
    }
    let (Some(sub), Some(rbp)) = (sub, rbp) else { refuse!("emoji_search: no rbp frame to find the row limit in") };
    let slot = format!("[rbp + {:#x}]", 0x50 + 8 * pushes + sub - rbp);
    let uses: Vec<usize> = (0..ins.len()).filter(|&k| ins[k].op_str.contains(&slot)).collect();
    let call = match uses[..] { [k] if ins[k].op_str == format!("rdx, qword ptr {slot}") => ins.get(k + 1).filter(|x| x.mnemonic == "call"), _ => None };
    let Some(call) = call else { refuse!("emoji_search: the row limit is not only the truncate's count") };
    let Some(truncate) = callee(call) else { refuse!("emoji_search: unexpected code around the search") };
    let (b, e) = s.func_of(truncate)?;
    let body = s.disasm(b, e.min(b + 0x80))?;
    let reg = kept(&body, 12, "rdx").unwrap_or("rdx".into());
    // `test reg, reg; je past`, past being after the truncate's drop call
    let skips = body.windows(2).any(|w| {
        let past = parse_int(&w[1].op_str).filter(|_| w[1].mnemonic == "je" && w[1].op_str.starts_with("0x")).map(|t| t as u64);
        is(&w[0], "test", &format!("{reg}, {reg}")) && past.is_some_and(|p| p <= e && body.iter().any(|c| c.mnemonic == "call" && w[1].address < c.address && c.address < p))
    });
    if !skips { refuse!("emoji_search: the truncate does not skip a limit of 0"); }
    Ok(())
}

/// `sym_emoji_rows_drop`: drop(first, count) of the autocomplete's 0x130-byte rows, which emoji_query's
/// callers truncate its Vec with: `imul rcx, rax, 0x130; add rcx, ptr; ..; call drop`.
fn emoji_rows_drop(s: &Scan) -> R<u64> {
    let mut hits = BTreeSet::new();
    for site in s.call_sites(by_pattern(s, "emoji_query")?) {
        let ins = s.lx_body(site, None)?;
        let Some(at) = ins.iter().position(|x| x.address == site) else { continue };
        // the Vec it passes, `lea rcx, [rbp + X]`, and that Vec's ptr
        let vec = ins[at.saturating_sub(8)..at].iter().rev().find(|x| first(x) == "rcx").filter(|x| x.mnemonic == "lea");
        let Some(vec) = vec.and_then(|x| rmatch(r"rcx, \[rbp \+ (0x[0-9a-f]+)\]$", &x.op_str)).and_then(|m| parse_int(&m[1])) else { continue };
        let ptr = format!("rcx, qword ptr [rbp + {:#x}]", vec + 8);
        for (k, _) in ins.iter().enumerate().filter(|(_, x)| x.mnemonic == "imul" && x.op_str.starts_with("rcx, ") && x.op_str.ends_with(", 0x130")) {
            if !has(&ins[k + 1..ins.len().min(k + 3)], "add", |o| o == ptr) { continue; }
            hits.extend(ins[k + 1..ins.len().min(k + 5)].iter().find(|x| x.mnemonic == "call").and_then(callee));
        }
    }
    let drop = one(hits, "emoji_rows_drop: the truncate of emoji_query's own out Vec")?;
    let Some((b, e)) = small(s, drop, 0x100) else { miss!("emoji_rows_drop: not a small function start") };
    let ins = s.disasm(b, e)?;
    if !has(&ins[..ins.len().min(8)], "test", |o| o == "rdx, rdx") { miss!("emoji_rows_drop: does not start by testing the count in rdx"); }
    let calls: BTreeSet<&str> = ins.iter().filter(|x| x.mnemonic == "call").map(|x| x.op_str.as_str()).collect();
    if !has(&ins, "add", |o| o == "rcx, 0x130") || calls.len() != 1 { miss!("emoji_rows_drop: not one drop call stepping 0x130-byte rows"); }
    Ok(drop)
}

// ---------------------------------------------------------------- the typing indicator's dots

/// `_typing_dots`: (gpui's animation driver, where the dots' render returns to from it). The render is
/// typing_dots_native.rs's function naming "pulse"; it asks anim(id, &spec, ..) for the pulse's state
/// right before `test eax, eax; sete al; and al, byte ptr [props]`.
fn typing_dots(s: &Scan) -> R<Arc<(u64, u64)>> {
    s.memo("_typing_dots", || {
        let render = one((&s.location_funcs_any(&format!("{DESKTOP}leyline/src\\typing_dots_native.rs")) & &s.string_funcs("pulse")).into_iter(), "typing_dots render")?;
        let ins = s.lx_body(render, None)?;
        let Some(props) = kept(&ins, 24, "rdx") else { miss!("typing_dots: the render does not keep rdx (its props)") };
        let mut hits = Vec::new();
        for k in 3..ins.len() {
            if !is(&ins[k], "and", &format!("al, byte ptr [{props}]")) || !is(&ins[k - 1], "sete", "al") || ins[k - 2].op_str != "eax, eax" { continue; }
            let call = (k.saturating_sub(8) + 1..k - 2).rev().find(|&j| ins[j].mnemonic == "call");
            hits.extend(call.and_then(|j| callee(&ins[j]).map(|f| (f, j))));
        }
        let [(anim, call)] = hits[..] else { miss!("typing_dots: expected 1 `anim(); test eax, eax; sete al; and al, [props]`, found {}", hits.len()) };
        check_spec(&ins[call.saturating_sub(24)..call])?;
        check_driver(s, anim)?;
        Ok((anim, ins[call].address + ins[call].size as u64))
    })
}

/// `_typing_dots_check_spec`: the spec handed over is 0x50 bytes, which is what the plugin copies: `lea
/// rdx, [R + X]` and five 16-byte stores from there on.
fn check_spec(before: &[Ins]) -> R<()> {
    let spec = before.iter().rev().filter(|x| x.mnemonic == "lea").find_map(|x| rmatch(r"rdx, \[(r[a-z0-9]+) \+ (0x[0-9a-f]+)\]$", &x.op_str));
    let Some(spec) = spec else { miss!("typing_dots: the spec is not `lea rdx, [r + X]` before the driver call") };
    let at = parse_int(&spec[2]).unwrap();
    let stored: BTreeSet<i64> = before.iter().filter(|x| matches!(x.mnemonic.as_str(), "movaps" | "movups" | "movdqa" | "movdqu"))
        .filter_map(|x| rmatch(r"xmmword ptr \[(r[a-z0-9]+) \+ (0x[0-9a-f]+)\], xmm\d+$", &x.op_str)).filter(|m| m[1] == spec[1]).map(|m| parse_int(&m[2]).unwrap() - at).collect();
    if !(0..5).all(|i| stored.contains(&(0x10 * i))) || stored.contains(&0x50) { miss!("typing_dots: the spec is not 0x50 bytes (stores at {stored:x?})"); }
    Ok(())
}

/// `_typing_dots_check_anim`: the driver leaves without scheduling a frame, through one exit (`call
/// drop(id); xor eax, eax`), when the spec's Duration at +0 is zero or its three-state value at +0x10
/// is in the first state (its nanos at +0x18 less 1_000_000_000).
fn check_driver(s: &Scan, anim: u64) -> R<()> {
    let (b, e) = s.func_of(anim)?;
    if b != anim { miss!("typing_dots: the driver call is not to a function start"); }
    let ins = s.disasm(b, e.min(b + 0x140))?;
    let Some(spec) = kept(&ins, 16, "rdx") else { miss!("typing_dots: the driver does not keep rdx (the spec)") };
    let span = |from: usize, n: usize| &ins[from.min(ins.len())..(from + n).min(ins.len())];
    let exit = |at: usize| ins.get(at).filter(|x| x.mnemonic == "je").and_then(|x| parse_int(&x.op_str)).map(|t| t as u64);
    let (mut none, mut zero) = (BTreeSet::new(), BTreeSet::new());
    for (k, x) in ins.iter().enumerate() {
        if x.mnemonic == "sub" && x.op_str.ends_with(", 0x3b9aca00") && has(&ins[k.saturating_sub(3)..k], "mov", |o| o == format!("r15d, dword ptr [{spec} + 0x18]")) {
            let test = span(k + 1, 5).iter().position(|x| is(x, "test", "eax, eax")).filter(|j| j + 1 < 5);
            none.extend(test.and_then(|j| exit(k + 2 + j)));
        }
        if is(x, "mov", &format!("r15d, dword ptr [{spec} + 8]")) && has(span(k + 1, 9), "mov", |o| o == format!("rax, {spec}")) && has(span(k + 1, 9), "mov", |o| o == "rsi, qword ptr [rax]") {
            zero.extend((k + 1..k + 14).filter(|&t| ins.get(t).is_some_and(|x| is(x, "test", "r15d, r15d"))).filter_map(|t| exit(t + 1)));
        }
    }
    if none.len() != 1 || none != zero { miss!("typing_dots: the driver's no-animation exits do not match the spec layout (None: {none:x?}, zero: {zero:x?})"); }
    let out = s.disasm(none.pop_first().unwrap(), e)?;
    if out.len() < 2 || out[0].mnemonic != "call" || !is(&out[1], "xor", "eax, eax") { miss!("typing_dots: the driver's no-animation exit is not `call drop; xor eax, eax`"); }
    Ok(())
}

// ---------------------------------------------------------------- the message box

/// `sym_composer_plus_clicked`: plus_clicked(view, click_count, window, cx), the "+" button's action. Its
/// listener is a thunk without a function table entry that takes the click count from the event (1 for
/// the keyboard) and jumps on: mov rax, rdx; mov rcx, [rcx + 8]; mov edx, 1; cmp byte ptr [rcx + 0x2e],
/// 2; je +4; mov rdx, [rcx + 8]; mov rcx, rax; jmp plus_clicked.
fn plus_clicked(s: &Scan) -> R<u64> {
    let mut hits = BTreeSet::new();
    for (_, end) in s.match_code(r"\x48\x89\xd0\x48\x8b\x49.\xba\x01\x00\x00\x00\x80\x79.\x02\x74.\x48\x8b\x51.\x48\x89\xc1\xe9") {
        let Some(rel) = s.img.bytes(end, 4) else { continue };
        let f = (end + 4).wrapping_add_signed(i32::from_le_bytes(rel.try_into().unwrap()) as i64);
        let Some((b, e)) = small(s, f, 0x200) else { continue };
        let ins = s.disasm(b, e)?;
        // it opens with the view's state check and compares the count with 2
        let count = |o: &str| o.ends_with(", 2") && !["byte", "word", "dword", "qword"].iter().any(|w| o.starts_with(w));
        if has(&ins[..ins.len().min(12)], "cmp", |o| o == "dword ptr [rcx], 1") && has(&ins, "cmp", count) { hits.insert(f); }
    }
    if hits.len() != 1 { miss!("composer_plus_clicked: expected 1 click-count listener target, found {hits:x?}"); }
    Ok(hits.pop_first().unwrap())
}

/// `_STICKER_RULE`: rule(source, count, text, len): whether a picked sticker goes in the message box: yes
/// when it has uploads or stickers; else for source 0 when there is text, for 1 when there are two words.
const STICKER_RULE: &str = concat!(r"\x56\x57\x48\x83\xec\x38\x44\x0a\x4c\x24\x70\x40\xb6\x01\x75\x42\x84\xc9\x74\x28\x0f\xb6\xc1",
    r"\x83\xf8\x01\x75\x34\x48\x8d\x7c\x24\x20\x48\x89\xf9\xe8....\x48\x83\x7f\x10\x02\x40\x0f\x93\xc6", r"\x48\x89\xf9\xe8....\xeb\x16\x48\x89\xd1\x4c\x89\xc2\xe8....\x48\x85\xd2\x40\x0f\x95\xc6\xeb\x02",
    r"\x31\xf6\x89\xf0\x48\x83\xc4\x38\x5f\x5e\xc3");

/// `_composer_sticker_draft`: check(core, channel, source, text, len) -> bool, the caller of that rule
/// that takes the source in r8. Its one caller passes its own source (edx) on; the sticker picker gives
/// that 0 and the autocomplete 1, which the runtime relies on.
fn sticker_draft(s: &Scan) -> R<u64> {
    let what = "composer_sticker_draft";
    let rule = one(s.match_code(STICKER_RULE), "composer_sticker_draft: the rule")?.0;
    if s.func_of(rule)? != (rule, rule + 0x5b) { miss!("{what}: {rule:#x} is not a function of its own"); }
    // the function around the call keeps `src` in ebx and gives it to the call as `dst`
    let takes = |site: u64, src: &str, dst: &str| -> R<bool> {
        let ins = s.lx_body(site, None)?;
        let writes: Vec<&Ins> = ins.iter().filter(|x| x.address < site && matches!(first(x), "rbx" | "ebx" | "bx" | "bl" | "bh") && !matches!(x.mnemonic.as_str(), "push" | "cmp" | "test")).collect();
        Ok(writes.len() == 1 && is(writes[0], "mov", &format!("ebx, {src}")) && has(&last_run(s, site)?, "mov", |o| o == format!("{dst}, ebx")))
    };
    let mut sites = Vec::new();
    for c in s.call_sites(rule) { if takes(c, "r8d", "ecx")? { sites.push(c); } }
    let check = s.func_of(one(sites, "composer_sticker_draft: the check taking source in r8")?)?.0;
    let ask = one(s.call_sites(check), "composer_sticker_draft: the check's caller")?;
    if !takes(ask, "edx", "r8d")? { miss!("{what}: the caller at {ask:#x} does not pass its own source on"); }
    let sites = s.call_sites(s.func_of(ask)?.0);
    // what the callers with this reference pass in edx
    let passes = |reference: &str, op: (&str, &str)| -> R<bool> {
        let mut got = Vec::new();
        for &c in &sites {
            if !refers_to(s, s.func_of(c)?.0)?.iter().any(|r| r.contains(reference)) { continue; }
            got.push(last_run(s, c)?.iter().rev().find(|x| matches!(x.op_str.split_once(',').map(|o| o.0), Some("rdx" | "edx" | "dx" | "dl"))).is_some_and(|x| is(x, op.0, op.1)));
        }
        Ok(got == [true])
    };
    if !passes("expression_picker_refresh\\search.rs", ("xor", "edx, edx"))? { miss!("{what}: the sticker picker does not pass 0"); }
    if !passes("S:autocomplete", ("mov", "dl, 1"))? { miss!("{what}: the autocomplete does not pass 1"); }
    Ok(check)
}
