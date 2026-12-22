//! Ports the GIF finders (phxpatch.py): GifPicker and its successor GifTab for BetterGifPicker, and the
//! chat pane's handler for a picked GIF for GifPaste. The runtime hooks or writes to what these find,
//! so each also checks everything it relies on, and refuses a build that differs: no anchor rule may
//! stand in then.
use super::{callee, caller_funcs, calls_in, first, has, is, naming};
use crate::dis::Ins;
use crate::finders::util::{parse_int, rip_target, rmatch, rsearch, Miss, Scan, R};
use crate::{miss, refuse};
use std::collections::BTreeSet;
use std::sync::Arc;

pub fn symbol(s: &Scan, name: &str) -> R<u64> {
    match name {
        "gif_picker_new" => Ok(picker(s)?.new),
        "gif_picker_view_store" => Ok(picker(s)?.view_store),
        "gif_picker_chat_pick" => chat_pick(s),
        "gif_tab_new" => Ok(tab(s)?.0.new),
        "gif_tab_view_store" => Ok(tab(s)?.0.view_store),
        "gif_tab_load_favorites" => Ok(tab(s)?.1),
        _ => Err(Miss::Error(format!("the gif group has no {name}"))),
    }
}

/// The picker's constructor, and the instruction that sets its view to the favourites, which the
/// runtime reads the view's offset from.
struct Picker { new: u64, view_store: u64 }

fn num(t: &str) -> u64 { parse_int(t).unwrap_or(0) as u64 }

/// `_task_callers`: the calls that start a task whose future is named by the closure type `name`: one
/// function refers to that name, its one caller spawns the task, and the spawner's callers are the
/// methods. As (site, function).
fn task_callers(s: &Scan, name: &str, what: &str) -> R<Vec<(u64, u64)>> {
    let named = naming(s, name)?;
    if named.len() != 1 { miss!("{what}: {} functions name the task", named.len()); }
    let spawners = caller_funcs(s, *named.first().unwrap())?;
    if spawners.len() != 1 { miss!("{what}: {} spawners of the task", spawners.len()); }
    s.call_sites(*spawners.first().unwrap()).into_iter().map(|c| Ok((c, s.func_of(c)?.0))).collect()
}

/// The one function that starts the task.
fn task_starter(s: &Scan, name: &str, what: &str, task: &str) -> R<u64> {
    let f: BTreeSet<u64> = task_callers(s, name, &format!("{what} {task}"))?.into_iter().map(|x| x.1).collect();
    if f.len() != 1 { miss!("{what}: {} callers of the {task} spawner", f.len()); }
    Ok(f.into_iter().next().unwrap())
}

/// `_rbp_frame`: (start, end, entry) of a function with an rbp frame: [rbp + entry] is its return
/// address, so stack argument n (from 5) is at [rbp + entry + 8 * n].
fn rbp_frame(s: &Scan, f: u64, what: &str) -> R<(u64, u64, i64)> {
    let (b, e) = s.func_of(f)?;
    let head = s.disasm(b, e.min(b + 0x60))?;
    let pushes = head.iter().take_while(|x| x.mnemonic == "push").count() as i64;
    let after = |x: &Ins, p: &str| x.op_str.strip_prefix(p).filter(|t| t.starts_with("0x")).and_then(|t| parse_int(t.trim_end_matches(']')));
    let mut frame = None;
    for (k, x) in head.iter().enumerate() {
        if x.mnemonic == "sub" {
            if let Some(n) = after(x, "rsp, ") { frame = Some(n); }
            // mov eax, N; call __chkstk; sub rsp, rax
            else if x.op_str == "rsp, rax" && k >= 2 { if let Some(n) = after(&head[k - 2], "eax, ") { frame = Some(n); } }
        } else if x.mnemonic == "lea" {
            if let Some(k) = after(x, "rbp, [rsp + ") {
                let Some(frame) = frame else { break };
                return Ok((b, e, frame + 8 * pushes - k));
            }
        }
    }
    refuse!("{what}: no rbp frame")
}

/// `_reads_stack_arg`: the first instruction reading stack argument n or a later one.
fn reads_stack_arg(ins: &[Ins], entry: i64, n: i64) -> Option<u64> {
    ins.iter().find(|y| rsearch(r"\[rbp \+ (0x[0-9a-f]+)\]", &y.op_str).is_some_and(|m| parse_int(&m[1]).unwrap() >= entry + 8 * n)).map(|y| y.address)
}

/// The instructions of the function around `site`, up to and with it; None if they do not decode to it.
fn up_to(s: &Scan, site: u64) -> R<Option<Vec<Ins>>> {
    let mut ins = s.disasm(s.func_of(site)?.0, site + 5)?;
    ins.retain(|x| x.address <= site);
    Ok(Some(ins).filter(|i| i.last().is_some_and(|x| x.address == site)))
}

// ---------------------------------------------------------------- GifPicker

const PICKER: &str = "discord_desktop_expressions::chat::gif_picker::GifPicker::";

/// `_gif_picker`: load_favorites and new are the starters of their tasks. The category tiles' click
/// handler opens the Favorites tile with `mov byte ptr [self + V], 4; ..; mov al, 1; mov byte ptr
/// [self + V + 1], al; ..; mov r8b, 1; call load_favorites`: V is the view.
fn picker(s: &Scan) -> R<Arc<Picker>> {
    s.memo("_gif_picker", || {
        let starter = |task: &str| task_starter(s, &format!("{PICKER}{task}::{{{{closure}}}}"), "gif picker", task);
        let (load, new) = (starter("load_favorites")?, starter("fetch_front_page")?);
        let sites = s.call_sites(load);
        let mut loads = false;
        for &c in &sites { loads |= s.func_of(c)?.0 == new; }
        if !loads { refuse!("gif_picker_new does not load the favourites"); }
        let (b, e, entry) = rbp_frame(s, new, "gif_picker_new")?;
        if let Some(at) = reads_stack_arg(&s.disasm(b, e)?, entry, 6) { refuse!("gif_picker_new reads a 6th argument at {at:#x}"); }
        let store = |x: &Ins| rmatch(r"byte ptr \[(r[a-z0-9]+) \+ (0x[0-9a-f]+)\], 4$", &x.op_str).filter(|_| x.mnemonic == "mov").map(|m| (m[1].to_string(), num(&m[2])));
        let mut found = Vec::new();
        for &c in &sites {
            let Some(ins) = up_to(s, c)? else { continue };
            let last = ins.len() - 1;
            if !ins[last.saturating_sub(5)..last].iter().any(|x| x.op_str == "r8b, 1") { continue; }
            let Some((k, (reg, view))) = ins.iter().enumerate().rev().find_map(|(k, x)| store(x).map(|m| (k, m))) else { refuse!("gif picker: the favourites load at {c:#x} sets no view") };
            // the picker it stores to is the self it hands load_favorites
            let rcx = ins[..last].iter().rev().find(|x| matches!(first(x), "rcx" | "ecx" | "cx" | "cl"));
            if !rcx.is_some_and(|x| is(x, "mov", &format!("rcx, {reg}"))) { refuse!("gif picker: the favourites load at {c:#x} is not on the picker it sets ({reg})"); }
            let next: Vec<usize> = (k + 1..ins.len()).filter(|&i| ins[i].op_str == format!("byte ptr [{reg} + {:#x}], al", view + 1)).collect();
            if next.len() != 1 || ins[next[0] - 1].op_str != "al, 1" { refuse!("gif picker: the favourites view at {:#x} is not followed by 1", ins[k].address); }
            found.push((ins[k].address, view));
        }
        let [(view_store, view)] = found[..] else { refuse!("gif picker: {} favourites tile handlers", found.len()) };
        if !(0x100..=0x2000).contains(&view) { refuse!("gif picker: view offset {view:#x}"); }
        returns_struct(s, new, view + 2)?;
        Ok(Picker { new, view_store })
    })
}

/// `_returns_struct`: GifPicker::new keeps rcx in a frame slot, and before each `ret` copies the built
/// struct (at least `size` bytes) to that pointer, which it returns.
fn returns_struct(s: &Scan, f: u64, size: u64) -> R<()> {
    let ins = s.lx_body(f, None)?;
    let mut slot = None;
    for x in ins.iter().take(60) {
        if let Some(m) = rmatch(r"qword ptr \[rbp \+ (0x[0-9a-f]+)\], rcx$", &x.op_str).filter(|_| x.mnemonic == "mov") { slot = Some(m[1].to_string()); break; }
        if matches!(first(x), "rcx" | "ecx") { break; }
    }
    let Some(slot) = slot else { refuse!("gif_picker_new does not keep its first argument") };
    let rets: Vec<usize> = (0..ins.len()).filter(|&k| ins[k].mnemonic == "ret").collect();
    if rets.is_empty() { refuse!("gif_picker_new does not return"); }
    for k in rets {
        let (win, at) = (&ins[k.saturating_sub(30)..k], ins[k].address);
        // mov R, [rbp + slot]; ..; mov rax, R
        let j = win.iter().rposition(|x| matches!(first(x), "rax" | "eax"));
        let reg = j.filter(|&j| win[j].mnemonic == "mov").and_then(|j| win[j].op_str.split(", ").nth(1));
        let load = j.zip(reg).and_then(|(j, reg)| win[..j].iter().rposition(|x| first(x) == reg));
        let (Some(j), Some(reg), Some(load)) = (j, reg, load) else { refuse!("gif_picker_new does not return its first argument at {at:#x}") };
        if win[load].op_str != format!("{reg}, qword ptr [rbp + {slot}]") { refuse!("gif_picker_new does not return its first argument at {at:#x}"); }
        let body = &win[load.saturating_sub(4)..j];
        let sizes: Vec<u64> = body.iter().filter(|x| x.mnemonic == "mov").filter_map(|x| rmatch(r"(r8d|ecx), (0x[0-9a-f]+)$", &x.op_str).map(|m| num(&m[2]))).collect();
        let to = |r: &str| body.iter().any(|x| x.op_str == format!("{r}, {reg}"));
        let copies = (to("rcx") && has(body, "call", |_| true)) || (to("rdi") && has(body, "rep movsb", |_| true));
        let [n] = sizes[..] else { refuse!("gif_picker_new does not copy the picker out at {at:#x}") };
        if !copies { refuse!("gif_picker_new does not copy the picker out at {at:#x}"); }
        if n < size { refuse!("gif_picker_new copies {n:#x} bytes, less than the view at {:#x}", size - 2); }
    }
    Ok(())
}

// ---------------------------------------------------------------- GifTab

const TAB: &str = "discord_desktop_expression_picker_view::gif::GifTab::";

/// `_gif_tab`: (the tab, load_favorites). The Favorites tile's message sets the view with `mov al, 1;
/// mov byte ptr [self + V], al` and loads the favourites with an empty query and track = al.
fn tab(s: &Scan) -> R<Arc<(Picker, u64)>> {
    s.memo("_gif_tab", || {
        let starter = |task: &str| -> R<u64> {
            let name = format!("{TAB}{task}::{{{{closure}}}}");
            if s.funcs_referencing(&name)?.is_empty() { miss!("gif tab: this build has no GifTab"); }
            task_starter(s, &name, "gif tab", task)
        };
        let (load, new) = (starter("load_favorites")?, starter("load_front_page")?);
        let sites = s.call_sites(load);
        let mut loads = false;
        for &c in &sites { loads |= s.func_of(c)?.0 == new; }
        if !loads { refuse!("gif_tab_new does not load the favourites"); }
        let mut found = Vec::new();
        for &c in &sites {
            let Some(ins) = up_to(s, c)? else { continue };
            let last = ins.len() - 1;
            let win = &ins[last.saturating_sub(15)..last];
            let store = |x: &Ins| rmatch(r"byte ptr \[(r[a-z0-9]+) \+ (0x[0-9a-f]+)\], al$", &x.op_str).filter(|_| x.mnemonic == "mov").map(|m| (m[1].to_string(), num(&m[2])));
            let Some((k, (reg, view))) = win.iter().enumerate().find_map(|(k, x)| store(x).map(|m| (k, m))) else { continue };
            if k == 0 || !is(&win[k - 1], "mov", "al, 1") { continue; }
            let after = &win[k + 1..];
            if !has(after, "mov", |o| o == "byte ptr [rdx + 0x18], al") { continue; }   // not the tracked (tile) load
            // the query: {0, 1, 0}, an empty String, its zeros written as 0 or from a zeroed register
            let zeroed: BTreeSet<String> = win.iter().filter(|x| x.mnemonic == "xor" && x.op_str.split(", ").collect::<BTreeSet<_>>().len() == 1).map(first)
                .map(|z| match z.strip_prefix('e') { Some(r) => format!("r{r}"), None => z.strip_suffix('d').unwrap_or(z).to_string() }).collect();
            let zero = |slot: &str| after.iter().rev().filter(|x| x.mnemonic == "mov" && x.op_str.split(", ").next() == Some(slot)).find_map(|x| x.op_str.split(", ").nth(1)).is_some_and(|v| v == "0" || zeroed.contains(v));
            if !has(after, "mov", |o| o == "qword ptr [rdx + 8], 1") || !zero("qword ptr [rdx]") || !zero("qword ptr [rdx + 0x10]") {
                refuse!("gif tab: the favourites load at {c:#x} is not given an empty query {{0, 1, 0}}");
            }
            let rcx = after.iter().rev().find(|x| matches!(first(x), "rcx" | "ecx"));
            if !rcx.is_some_and(|x| x.op_str == format!("rcx, {reg}")) { refuse!("gif tab: the favourites load at {c:#x} is not on the tab it sets ({reg})"); }
            found.push((win[k].address, view));
        }
        let [(view_store, view)] = found[..] else { refuse!("gif tab: {} favourites tile loads", found.len()) };
        if !(0x100..=0x2000).contains(&view) { refuse!("gif tab: view offset {view:#x}"); }
        tab_new_checks(s, new, view, load)?;
        Ok((Picker { new, view_store }, load))
    })
}

/// `_gif_tab_new_checks`: GifTab::new starts the view at 0xff, reads no 7th argument, returns the tab
/// through its first argument (kept in a register nothing else writes), and loads the favourites
/// itself with None and its own fourth argument.
fn tab_new_checks(s: &Scan, new: u64, view: u64, load: u64) -> R<()> {
    let ins = s.lx_body(new, None)?;
    if !has(&ins, "mov", |o| rmatch(&format!(r"word ptr \[r[a-z0-9]+ \+ {:#x}\], 0xff[0-9a-f]{{2}}$", view - 1), o).is_some()) { refuse!("gif_tab_new does not start the view at 0xff"); }
    let pushes = ins.iter().take_while(|x| x.mnemonic == "push").count() as i64;
    let head = &ins[..ins.len().min(40)];
    let lea = head.iter().position(|x| x.mnemonic == "lea" && rmatch(r"rbp, \[rsp \+ 0x[0-9a-f]+\]$", &x.op_str).is_some());
    let frame = head[..lea.unwrap_or(head.len())].iter().filter(|x| x.mnemonic == "sub").find_map(|x| rmatch(r"rsp, (0x[0-9a-f]+)$", &x.op_str).and_then(|m| parse_int(&m[1])));
    let (Some(lea), Some(frame)) = (lea, frame) else { refuse!("gif_tab_new: no rbp frame") };
    let entry = frame + 8 * pushes - rsearch(r"\+ (0x[0-9a-f]+)\]", &head[lea].op_str).and_then(|m| parse_int(&m[1])).unwrap_or(0);
    if let Some(at) = reads_stack_arg(&ins, entry, 7) { refuse!("gif_tab_new reads a 7th argument at {at:#x}"); }
    // Not rsi or rdi for the first argument: new copies with rep movs*, which writes them unnamed.
    let kept = |pat: &str| head.iter().filter(|x| x.mnemonic == "mov").find_map(|x| rmatch(pat, &x.op_str).map(|m| (x.address, m[1].to_string())));
    let writes = |x: &Ins, r: &str| first(x) == r && !matches!(x.mnemonic.as_str(), "push" | "pop" | "cmp" | "test");
    let Some((at, reg)) = kept(r"(rbx|r1[2-5]), rcx$") else { refuse!("gif_tab_new does not keep its first argument") };
    if ins.iter().any(|x| x.address != at && writes(x, &reg)) { refuse!("gif_tab_new writes {reg} again"); }
    let mut sizes = Vec::new();
    for k in 1..ins.len() {
        if ins[k].mnemonic != "call" || ins[k - 1].op_str != format!("rcx, {reg}") { continue; }
        sizes.extend(ins[k.saturating_sub(4)..k].iter().rev().filter(|y| y.mnemonic == "mov").find_map(|y| rmatch(r"r8d, (0x[0-9a-f]+)$", &y.op_str).map(|m| num(&m[1]))));
    }
    if sizes.iter().min().is_none_or(|&n| n < view + 1) { refuse!("gif_tab_new does not copy the tab out ({sizes:x?})"); }
    for (k, x) in ins.iter().enumerate().filter(|(_, x)| x.mnemonic == "ret") {
        if !has(&ins[k.saturating_sub(16)..k], "mov", |o| o == format!("rax, {reg}")) { refuse!("gif_tab_new does not return its first argument at {:#x}", x.address); }
    }
    let cx = kept(r"(rbx|rsi|rdi|r1[2-5]), r9$").map(|c| c.1);
    let calls: Vec<usize> = (0..ins.len()).filter(|&k| callee(&ins[k]) == Some(load)).collect();
    let (Some(cx), [k]) = (cx, &calls[..]) else { refuse!("gif_tab_new: cx not kept or {} favourites loads", calls.len()) };
    if ins.iter().any(|x| writes(x, &cx) && x.op_str != format!("{cx}, r9")) { refuse!("gif_tab_new writes {cx} again"); }
    let before = &ins[k.saturating_sub(8)..*k];
    if !has(before, "mov", |o| o == format!("r8, {cx}")) || !has(before, "mov", |o| o == "qword ptr [rdx], 0xffffffffffffffff") { refuse!("gif_tab_new: its favourites load is not (None, cx)"); }
    Ok(())
}

// ---------------------------------------------------------------- GifPaste

/// `_reg_family`: every name of the general register `reg` is part of.
fn reg_family(reg: &str) -> Option<Vec<String>> {
    const LEGACY: &[&str] = &["rax eax ax al ah", "rbx ebx bx bl bh", "rcx ecx cx cl ch", "rdx edx dx dl dh", "rsi esi si sil", "rdi edi di dil", "rbp ebp bp bpl", "rsp esp sp spl"];
    if let Some(f) = LEGACY.iter().find(|f| f.split(' ').any(|n| n == reg)) { return Some(f.split(' ').map(str::to_string).collect()); }
    let m = rmatch(r"(r(?:[89]|1[0-5]))[bwd]?$", reg)?;
    Some(["", "b", "w", "d"].iter().map(|x| format!("{}{x}", &m[1])).collect())
}

/// `_gif_paste`: the chat pane's handler for a picked GIF: the one caller of the one starter of the
/// chat_send_gif_link task. It tests its 5th stack argument, `insert`: 0 sends the link, otherwise a
/// closure inserts it into the message box. Before the test it may hand `insert` to a callback, once.
fn chat_pick(s: &Scan) -> R<u64> {
    let r = s.memo("_gif_paste", || {
        const TASK: &str = "<discord_desktop_chat::chat::pane::ChatPaneView as discord_desktop_chat::chat::pane_pickers::PanePickers>::chat_send_gif_link::{{closure}}";
        let send = task_starter(s, TASK, "gif paste", "chat_send_gif_link")?;
        let calls = s.call_sites(send);
        let [site] = calls[..] else { miss!("gif paste: {} calls of chat_send_gif_link", calls.len()) };
        let handler = s.func_of(site)?.0;
        let (b, e, entry) = rbp_frame(s, handler, "gif paste handler")?;
        let ins = s.disasm(b, e)?;
        if let Some(at) = reads_stack_arg(&ins, entry, 8) { refuse!("gif paste handler reads an 8th argument at {at:#x}"); }
        let insert = format!(r"(\w+), byte ptr \[rbp \+ {:#x}\]$", entry + 0x28);
        let loads: Vec<(usize, String)> = ins.iter().enumerate().filter(|(_, x)| x.mnemonic == "mov" || x.mnemonic == "movzx").filter_map(|(k, x)| rmatch(&insert, &x.op_str).map(|m| (k, m[1].to_string()))).collect();
        let [(loaded, reg)] = &loads[..] else { refuse!("gif paste handler: {} loads of the insert flag", loads.len()) };
        let tests: Vec<usize> = (loaded + 1..ins.len()).filter(|&k| is(&ins[k], "test", &format!("{reg}, {reg}"))).collect();
        let [test] = tests[..] else { refuse!("gif paste handler: the insert flag is not tested once") };
        if ins.get(test + 1).is_none_or(|x| x.mnemonic != "je") { refuse!("gif paste handler: the insert flag is not tested once"); }
        let Some(family) = reg_family(reg) else { refuse!("gif paste handler: the insert flag is in {reg}") };
        let mut forwards = 0;
        for j in loaded + 1..test {
            if !ins[j].op_str.split(|c: char| !(c.is_ascii_alphanumeric() || c == '_')).any(|w| family.iter().any(|f| f == w)) { continue; }
            // mov r9d, <flag>; call [rip + guard dispatch]
            let hands = ins[j].mnemonic == "mov" && ins[j].op_str.strip_prefix("r9d, ").is_some_and(|r| family.iter().any(|f| f == r))
                && ins[j + 1].mnemonic == "call" && ins[j + 1].op_str.starts_with("qword ptr [rip");
            forwards += 1;
            if !hands || forwards > 1 { refuse!("gif paste handler: the insert flag is used before its test at {:#x}", ins[j].address); }
        }
        let place = |at: u64| ins.iter().position(|x| x.address == at);
        let target = parse_int(&ins[test + 1].op_str).map(|t| t as u64);
        let (Some(to), Some(call)) = (target.and_then(place), place(site)) else { refuse!("gif paste handler: chat_send_gif_link is not on the flag's 0 branch") };
        if to > call { refuse!("gif paste handler: chat_send_gif_link is not on the flag's 0 branch"); }
        if let Some(x) = ins[to..call].iter().find(|x| x.mnemonic == "ret" || (x.mnemonic == "jmp" && x.op_str.starts_with("0x"))) { refuse!("gif paste handler: the send branch leaves at {:#x}", x.address); }
        // the insert branch builds the closure whose call_mut inserts the link
        let mut inserts = 0;
        for x in ins[(test + 2).min(to)..to].iter().filter(|x| x.mnemonic == "lea") {
            let Some(f) = rip_target(x).and_then(|v| closure_fn(s, v)) else { continue };
            inserts += inserts_link(s, f)? as usize;
        }
        if inserts != 1 { refuse!("gif paste handler: {inserts} link inserts on the insert branch"); }
        Ok(handler)
    })?;
    Ok(*r)
}

/// `_closure_fn`: the call_mut in a Rust closure's vtable (drop, size, align, call_once, call_mut).
pub fn closure_fn(s: &Scan, vtable: u64) -> Option<u64> {
    let f = s.words(vtable.checked_add(0x20)?, 1)?[0].checked_sub(s.img.base())?;
    s.lx_fn(f).filter(|r| r.0 == f).map(|r| r.0)
}

/// `_inserts_link`: whether the closure inserts text with one function, called first with " " of
/// length 1 and again after.
fn inserts_link(s: &Scan, f: u64) -> R<bool> {
    let body = s.lx_body(f, None)?;
    for (j, c) in body.iter().enumerate() {
        let Some(t) = callee(c) else { continue };
        let before = &body[j.saturating_sub(6)..j];
        let one = has(before, "mov", |o| o == "r8d, 1") || before.windows(2).any(|w| is(&w[0], "push", "1") && is(&w[1], "pop", "r8"));
        let texts: Vec<Option<u64>> = before.iter().filter(|p| p.mnemonic == "lea" && p.op_str.starts_with("rdx, [rip")).map(rip_target).collect();
        let [Some(text)] = texts[..] else { continue };
        if one && s.img.bytes(text, 1) == Some(b" ") && calls_in(&body[j + 1..]).any(|u| u == t) { return Ok(true); }
    }
    Ok(false)
}
