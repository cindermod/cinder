//! What a chat pane shows under the channel's header: messages, the message box and what stands in their place (loading
//! placeholders, an age gate). For platform/linux/chat_page.cpp, which puts a plugin's page there. cinder-scan only
//! (patcher/cinder_symbols.py LINUX_RUST_ONLY). The same code on 2.0.101989, 2.0.102170 and 2.0.102204.
//!
//!   - chat_body: `(out: rdi, ChatPaneView: rsi, window: rdx, cx: rcx)`, the one function that names both "chat-pane", its
//!     element, and "chat-heading". ChatPaneView's render calls it, in one place, and hands on the 0x20 bytes of the
//!     element it wrote to `out`. It starts with the pane's Option<ChannelId>, at +0 and +8, which `read_channel`
//!     (ui/ui_inject.cpp) reads too.
//!   - composer_type_target: `(out: rdi, Workspace: rsi, window: rdx, cx: rcx)`, which message box gets what is typed or
//!     pasted while nothing has the focus: an Option of its Entity<RichTextState> (0x20 bytes, its id first) and two flags,
//!     the second of them 2 for None. The one function that several others, each of which changes a RichTextState, ask and
//!     then compare that byte with 2, and that writes the 2 itself.
//!   - composer_handle_drop: what all of them give that handle back with.
//!   - forum_page: a forum's or a media channel's own page has no chat pane. `(out: rdi, the forum's view: rsi, window: rdx,
//!     cx: rcx)`, the one function that names both "forum-page", its element, and "forum-jump-section". What it writes to `out`
//!     isn't an AnyElement but the element itself, a Stateful<Div> of 0x88 bytes: its one caller has it made into one.
//!   - field forum_channel: where that view has its channel's id, which the function begins with.
//!   - field chat_composer: where ChatPaneView has its message box's handle. From the one small function that changes the
//!     RichTextState at an offset in the pane its caller has just compared the TypeId of (chat_pane_type_id).
use super::clicks;
use super::util::{one, parse_int, rip_target, rmatch, Fields, Scan, R};
use crate::dis::Ins;
use crate::miss;
use std::collections::{BTreeMap, BTreeSet};
use std::sync::Arc;

const NAMES: [&str; 2] = ["chat-pane", "chat-heading"];

const FORUM: [&str; 2] = ["forum-page", "forum-jump-section"];
/// sizeof(Div), of a Stateful<Div> as well (ui/native_page.cpp kDiv).
const DIV: &str = "edx, 0x88";

const RICH_TEXT: &str = "mana_gpui::components::rich_text::state::RichTextState";
/// Option<(Entity<RichTextState>, flag, flag)>: its second flag, 2 for None. The runtime knows it too.
const TARGET_NONE: i64 = 0x21;

pub fn symbol(s: &Scan, name: &str) -> R<u64> {
    Ok(match name {
        "chat_body" => *s.memo("chat", || search(s))?,
        "composer_type_target" => typed(s)?.0,
        "composer_handle_drop" => typed(s)?.1,
        "forum_page" => forum(s)?.0,
        _ => miss!("chat has no {name}"),
    })
}

pub fn fields(s: &Scan) -> R<Fields> { Ok(vec![("chat_composer".into(), composer(s)?)]) }

pub fn forum_fields(s: &Scan) -> R<Fields> { Ok(vec![("forum_channel".into(), forum(s)?.1)]) }

/// forum_page and forum_channel.
fn forum(s: &Scan) -> R<Arc<(u64, i64)>> {
    s.memo("forum", || {
        let mut hits = s.string_funcs(FORUM[0]);
        let other = s.string_funcs(FORUM[1]);
        hits.retain(|f| other.contains(f));
        let page = one(hits, "a forum's page")?;
        let site = one(s.lx_callers(page), "a forum's page: its calls")?;
        let Some((render, _)) = s.lx_fn(site) else { miss!("a forum's page: {site:#x} is in no function") };
        let Some(channel) = forum_channel(&s.lx_body(page, None)?) else { miss!("a forum's page: {page:#x} doesn't begin with its channel") };
        let ins = s.lx_body(render, None)?;
        let Some(made) = ins.iter().position(|x| x.address == site).and_then(|at| makes_any(&ins, at)) else { miss!("a forum's page: {render:#x} doesn't make an element of it") };
        let mut to = s.lx_body(made, None)?;
        if let [x] = &to[..] {   // (a jump to it)
            let Some(next) = (x.mnemonic == "jmp").then(|| parse_int(&x.op_str)).flatten() else { miss!("a forum's page: {made:#x} makes no element") };
            to = s.lx_body(next as u64, Some(0x80))?;
        }
        if !takes_div(&to) { miss!("a forum's page: {made:#x} doesn't take a div"); }
        Ok((page, channel))
    })
}

/// Where the view that a function gets second has the id it asks about before anything else: the function keeps its four
/// arguments, takes no more, and reads the id there again and again.
fn forum_channel(ins: &[Ins]) -> Option<i64> {
    let (Some(_), Some(view), Some(_), Some(_)) = (keeps(ins, "rdi"), keeps(ins, "rsi"), keeps(ins, "rdx"), keeps(ins, "rcx")) else { return None };
    let head = &ins[..ins.iter().position(|x| x.mnemonic == "call")?];
    for r in ["r8", "r9"] {
        let used = head.iter().find(|x| x.op_str.contains(r));
        if used.is_some_and(|x| x.mnemonic != "mov" || !x.op_str.starts_with(&format!("{r}, "))) { return None; }
    }
    let of = |o: &str| place(o.strip_prefix("qword ptr [")?.strip_suffix(']')?).filter(|p| p.0 == view).map(|p| p.1);
    let id = ins.iter().filter_map(mov).find_map(|(to, from)| if to == "rdx" { of(from) } else { None })?;
    let again = ins.iter().filter(|x| matches!(&x.mnemonic[..], "mov" | "lea") && x.op_str.ends_with(&format!("[{view} + {id:#x}]"))).count();
    (id >= 0x100 && id & 7 == 0 && again >= 6).then_some(id)
}

/// What the call at `at`, to a function that writes to a place on the stack, has its result handed to: (another place, this one).
fn makes_any(ins: &[Ins], at: usize) -> Option<u64> {
    let before = &ins[at.saturating_sub(5)..at];
    let out = before.iter().find(|x| x.mnemonic == "lea").and_then(|x| x.op_str.strip_prefix("rdi, "))?;
    if !out.starts_with("[rsp") || !["rsi, r", "rdx, r"].iter().all(|a| before.iter().any(|x| x.mnemonic == "mov" && x.op_str.starts_with(a)))
        || !before.iter().any(|x| x.mnemonic == "lea" && x.op_str.starts_with("rcx, [rsp")) { return None; }
    let [a, b, call] = ins.get(at + 1..at + 4)? else { return None };
    let given = |x: &Ins, r: &str| x.mnemonic == "lea" && x.op_str.starts_with(&format!("{r}, [rsp"));
    (given(a, "rdi") && given(b, "rsi") && b.op_str[5..] == *out && call.mnemonic == "call").then(|| parse_int(&call.op_str)).flatten().map(|v| v as u64)
}

/// Whether the first thing the function moves is a div, out of its second argument.
fn takes_div(ins: &[Ins]) -> bool {
    let Some(from) = keeps(ins, "rsi") else { return false };
    let Some(at) = ins.iter().position(|x| x.mnemonic == "call") else { return false };
    let set = |text: &str| ins[at.saturating_sub(4)..at].iter().any(|x| x.mnemonic == "mov" && x.op_str == text);
    set(DIV) && set(&format!("rsi, {from}"))
}

fn search(s: &Scan) -> R<u64> {
    let mut hits = s.string_funcs(NAMES[0]);
    let heading = s.string_funcs(NAMES[1]);
    hits.retain(|f| heading.contains(f));
    let body = one(hits, "the chat pane's element")?;
    let site = one(s.lx_callers(body), "the chat pane's element: its calls")?;
    let Some((render, _)) = s.lx_fn(site) else { miss!("the chat pane's element: {site:#x} is in no function") };
    let ins = s.lx_body(body, Some(0x200))?;
    if !takes_pane(&ins) { miss!("the chat pane's element: {body:#x} doesn't read a pane's channel"); }
    let ins = s.lx_body(render, None)?;
    if !ins.iter().position(|x| x.address == site).is_some_and(|at| hands_on(&ins, at)) {
        miss!("the chat pane's element: {render:#x} doesn't hand it on");
    }
    Ok(body)
}

/// `mov A, B`: (A, B).
fn mov(x: &Ins) -> Option<(&str, &str)> { (x.mnemonic == "mov").then(|| x.op_str.split_once(", ")).flatten() }

/// Whether the function keeps its four arguments (and looks at no more of them) before its first call, and reads the
/// channel at the start of the second.
fn takes_pane(ins: &[Ins]) -> bool {
    let head = &ins[..ins.iter().position(|x| x.mnemonic == "call").unwrap_or(ins.len())];
    let kept = |arg: &str| head.iter().filter_map(mov).find(|m| m.1 == arg).map(|m| m.0.to_string());
    let (Some(_), Some(pane), Some(_), Some(_)) = (kept("rdi"), kept("rsi"), kept("rdx"), kept("rcx")) else { return false };
    let more = head.iter().any(|x| rmatch(r".*\br[89]d?\b", &x.op_str).is_some() || x.op_str.contains("[rbp"));
    let reads = |from: String| ins.iter().filter_map(mov).any(|m| m.1 == from);
    !more && reads(format!("qword ptr [{pane}]")) && reads(format!("qword ptr [{pane} + 8]"))
}

/// Whether the call at `at` gets a place on the stack, the render's own `self`, its window and its cx, and the render gives
/// the 0x20 bytes there to its own `out`.
fn hands_on(ins: &[Ins], at: usize) -> bool {
    let before = &ins[at.saturating_sub(4)..at];
    let Some(place) = before.iter().find(|x| x.mnemonic == "lea").and_then(|x| x.op_str.strip_prefix("rdi, ")) else { return false };
    let (Some(from), true) = (rmatch(r"^\[rsp \+ (0x[0-9a-f]+)\]$", place), before.len() == 4) else { return false };
    let Some(low) = super::util::parse_int(&from[1]) else { return false };
    let arg = |to: &str| before.iter().filter_map(mov).find(|m| m.0 == to).map(|m| m.1.to_string());
    let head = &ins[..ins.iter().position(|x| x.mnemonic == "call").unwrap_or(at)];
    let own = |r: &str, arg: &str| head.iter().filter_map(mov).any(|m| m == (r, arg));
    let (Some(pane), Some(_), Some(_)) = (arg("rsi"), arg("rdx"), arg("rcx")) else { return false };
    let Some(out) = head.iter().filter_map(mov).find(|m| m.1 == "rdi").map(|m| m.0.to_string()) else { return false };
    let after = &ins[at + 1..ins.len().min(at + 12)];
    let Some(to) = after.iter().filter_map(mov).find(|m| m.1 == out).map(|m| m.0.to_string()) else { return false };
    let moves = |a: String| after.iter().any(|x| x.mnemonic.starts_with("mov") && x.op_str.starts_with("xmm") && x.op_str.ends_with(&a));
    let gives = |a: String| after.iter().any(|x| x.mnemonic.starts_with("mov") && x.op_str.starts_with(&a));
    own(&pane, "rsi") && moves(format!("xmmword ptr {place}")) && moves(format!("xmmword ptr [rsp + {:#x}]", low + 0x10))
        && gives(format!("xmmword ptr [{to}], xmm")) && gives(format!("xmmword ptr [{to} + 0x10], xmm"))
}

/// The register or place an argument is kept in: `mov X, arg` before the first call.
fn keeps(ins: &[Ins], arg: &str) -> Option<String> {
    let head = &ins[..ins.iter().position(|x| x.mnemonic == "call").unwrap_or(ins.len())];
    head.iter().filter_map(mov).find(|m| m.1 == arg).map(|m| m.0.to_string())
}

/// `R` or `R + 0x..`, as in a memory operand: (R, offset).
fn place(text: &str) -> Option<(String, i64)> {
    let m = rmatch(r"^(r\w+)(?: \+ (0x[0-9a-f]+|\d+))?$", text)?;
    Some((m[1].to_string(), m.get(2).map_or(Some(0), |d| parse_int(d.as_str()))?))
}

/// Whether the call at `at` writes an Option that the code then looks for None in: 2 at TARGET_NONE.
fn asks(ins: &[Ins], at: usize) -> bool {
    let Some(set) = ins[at.saturating_sub(6)..at].iter().rev().take_while(|x| x.mnemonic != "call").find(|x| x.op_str.starts_with("rdi, ")) else { return false };
    let to = match set.mnemonic.as_str() {
        "mov" => place(&set.op_str[5..]),
        "lea" => set.op_str[5..].strip_prefix('[').and_then(|o| place(o.strip_suffix(']')?)),
        _ => None,
    };
    let none = ins[at + 1..ins.len().min(at + 3)].iter().filter(|x| x.mnemonic == "cmp")
        .find_map(|x| place(x.op_str.strip_prefix("byte ptr [")?.strip_suffix("], 2")?));
    matches!((to, none), (Some((a, x)), Some((b, y))) if a == b && y - x == TARGET_NONE)
}

/// Whether the function has four arguments, writes None through the first of them and gives that back.
fn may_give_none(ins: &[Ins]) -> bool {
    let head = &ins[..ins.iter().position(|x| x.mnemonic == "call").unwrap_or(ins.len())];
    let (Some(out), Some(_), Some(_)) = (keeps(ins, "rdi"), keeps(ins, "rdx"), keeps(ins, "rcx")) else { return false };
    !head.iter().any(|x| rmatch(r".*\br[89]d?\b", &x.op_str).is_some())
        && ins.iter().filter_map(mov).any(|m| m == (&format!("byte ptr [{out} + {TARGET_NONE:#x}]"), "2"))
        && ins.iter().filter_map(mov).any(|m| m == ("rax", &out))
}

/// Whether the function only drops a handle: the entity's count, then the weak one 8 further on.
fn drops_handle(ins: &[Ins]) -> bool {
    let Some(own) = keeps(ins, "rdi") else { return false };
    let Some(at) = ins.iter().position(|x| x.mnemonic == "call") else { return false };
    let Some(end) = ins.iter().position(|x| x.mnemonic == "jmp") else { return false };
    let Some(rest) = ins.get(at + 1..end) else { return false };
    rest.iter().any(|x| x.mnemonic == "add" && x.op_str == format!("{own}, 8")) && rest.iter().filter_map(mov).any(|m| m == ("rdi", &own))
        && !rest.iter().any(|x| x.mnemonic == "call")
}

/// composer_type_target and composer_handle_drop.
fn typed(s: &Scan) -> R<Arc<(u64, u64)>> {
    s.memo("chat_typed", || {
        let mut by: BTreeMap<u64, BTreeMap<u64, BTreeSet<u64>>> = BTreeMap::new();   // asked -> who asks -> what they give their places to after that
        for f in s.string_funcs(RICH_TEXT) {
            let ins = s.lx_body(f, None)?;
            for at in (0..ins.len()).filter(|&k| ins[k].mnemonic == "call" && asks(&ins, k)) {
                let [target] = s.lx_direct(&ins[at..=at])[..] else { continue };
                let given = (at + 1..ins.len()).filter(|&k| ins[k].mnemonic == "call" && ins[k - 1].mnemonic == "lea" && ins[k - 1].op_str.starts_with("rdi, [rsp"))
                    .flat_map(|k| s.lx_direct(&ins[k..=k])).collect();
                by.entry(target).or_default().insert(f, given);
            }
        }
        let mut hits = Vec::new();
        for (target, users) in by.iter().filter(|(_, u)| u.len() >= 3) {
            if may_give_none(&s.lx_body(*target, Some(0x400))?) { hits.push((*target, users)); }
        }
        let [(target, users)] = hits[..] else { miss!("the message box that typed text goes to: {} functions choose one, not 1", hits.len()) };
        let mut drops = users.values().cloned().reduce(|a, b| &a & &b).unwrap_or_default();
        drops.retain(|&d| s.lx_body(d, Some(0x80)).is_ok_and(|ins| drops_handle(&ins)));
        Ok((target, one(drops, "how a message box's handle is given back")?))
    })
}

/// Where `ins`, a function that gets the pane first, takes something of the pane's by its address.
fn pane_parts(ins: &[Ins]) -> BTreeSet<i64> {
    let own = keeps(ins, "rdi");
    ins.iter().filter(|x| x.mnemonic == "lea").filter_map(|x| place(x.op_str.split_once(", [")?.1.strip_suffix(']')?))
        .filter(|(r, d)| *d >= 0x100 && (r == "rdi" || Some(r) == own.as_ref())).map(|m| m.1).collect()
}

fn composer(s: &Scan) -> R<i64> {
    let pane = clicks::symbol(s, "chat_pane_type_id")?;
    let mut hits = BTreeSet::new();
    for f in s.string_funcs(RICH_TEXT) {
        if !s.lx_fn(f).is_some_and(|(b, e)| e - b <= 0xa0) { continue; }
        let parts = pane_parts(&s.lx_body(f, None)?);
        let gets_pane = |at: u64| s.lx_body(at, None).is_ok_and(|ins| ins.iter().any(|x| x.mnemonic == "pcmpeqb" && rip_target(x) == Some(pane)));
        if !parts.is_empty() && s.lx_callers(f).into_iter().any(gets_pane) { hits.extend(parts); }
    }
    one(hits, "the chat pane's message box")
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

    // 2.0.102204, shortened.
    const BODY: &str = "push rbx\nsub rsp, 0x1a8\nmov r13, rcx\nmov qword ptr [rsp + 0x18], rdx\nmov r15, rsi\n\
        mov qword ptr [rsp + 0x50], rdi\ncall 0x800\nmov r14, qword ptr [r15]\nmov r12, qword ptr [r15 + 8]\ncall 0x810";
    const RENDER: &str = "push rbx\nmov r12, rcx\nmov r14, rsi\nmov qword ptr [rsp + 0x18], rdi\ncall 0x700\n\
        lea rdi, [rsp + 0x100]\nmov rsi, r14\nmov rdx, r15\nmov rcx, qword ptr [rsp + 0x20]\ncall 0x900\n\
        cmp byte ptr [r14 + 0x275a], 0\nje 0x950\nmovups xmm0, xmmword ptr [rsp + 0x100]\nmovups xmm1, xmmword ptr [rsp + 0x110]\n\
        mov r14, qword ptr [rsp + 0x18]\nmovups xmmword ptr [r14 + 0x10], xmm1\nmovups xmmword ptr [r14], xmm0\nret";

    #[test]
    fn the_chat_reads_the_pane_s_channel() {
        assert!(takes_pane(&code(BODY)));
        assert!(!takes_pane(&code(&BODY.replace("[r15 + 8]", "[r15 + 0x10]"))));                      // the channel is elsewhere
        assert!(!takes_pane(&code(&BODY.replace("mov r15, rsi", "mov r15, r8"))));                    // the pane is another argument
        assert!(!takes_pane(&code(&BODY.replace("mov r13, rcx", "mov r13, rcx\nmov rbx, r8"))));      // it has a fifth one
    }

    #[test]
    fn the_render_hands_the_chat_on() {
        let ok = |lines: &str| hands_on(&code(lines), lines.lines().position(|l| l.trim() == "call 0x900").unwrap());
        assert!(ok(RENDER));
        assert!(!ok(&RENDER.replace("mov rsi, r14", "mov rsi, r12")));                                // not the render's own pane
        assert!(!ok(&RENDER.replace("mov r14, qword ptr [rsp + 0x18]", "mov r14, qword ptr [rsp + 0x28]")));   // not to its `out`
        assert!(!ok(&RENDER.replace("xmm1, xmmword ptr [rsp + 0x110]", "xmm1, xmmword ptr [rsp + 0x118]")));   // not 0x20 bytes in a row
        assert!(!ok(&RENDER.replace("lea rdi, [rsp + 0x100]", "mov rdi, qword ptr [rsp + 0x100]")));   // a place it was given
    }
    const ASKS: &str = "mov rcx, r15\nlea rdi, [rsp + 0x70]\nmov rsi, r14\nmov rdx, r13\ncall 0x900\ncmp byte ptr [rsp + 0x91], 2\nje 0x950";
    const ASKED: &str = "sub rsp, 0x88\nmov r15, rcx\nmov r14, rdx\nmov rbx, rdi\nmov r12, rsp\nmov rdi, r12\ncall 0x700\n\
        mov byte ptr [rbx + 0x21], 2\njmp 0x990\nmov rax, rbx\nret";
    const DROP: &str = "push rbx\nmov rbx, rdi\ncall 0x700\nadd rbx, 8\nmov rdi, rbx\npop rbx\njmp 0x710\nmov r14, rax\ncall 0x720";

    #[test]
    fn who_gets_what_is_typed() {
        let ok = |lines: &str| asks(&code(lines), lines.lines().position(|l| l.trim() == "call 0x900").unwrap());
        assert!(ok(ASKS));
        assert!(ok(&ASKS.replace("lea rdi, [rsp + 0x70]", "mov rdi, r12").replace("[rsp + 0x91]", "[r12 + 0x21]")));
        assert!(!ok(&ASKS.replace("0x91", "0x92")));                                                  // another part of it
        assert!(!ok(&ASKS.replace("[rsp + 0x91]", "[rbx + 0x91]")));                                  // of something else
        assert!(may_give_none(&code(ASKED)));
        assert!(!may_give_none(&code(&ASKED.replace("[rbx + 0x21], 2", "[rbx + 0x21], 1"))));
        assert!(!may_give_none(&code(&ASKED.replace("mov r12, rsp", "mov r12, r8"))));                // a fifth argument
        assert!(!may_give_none(&code(&ASKED.replace("mov rax, rbx", "xor eax, eax"))));
    }

    // 2.0.102204, shortened.
    const FORUM_PAGE: &str = "sub rsp, 0xa88\nmov r14, rcx\nmov rcx, rdx\nmov r13, rsi\nmov qword ptr [rsp + 0x108], rdi\nmov r8, qword ptr [r14]\ncall 0x700\n\
        mov rdx, qword ptr [r13 + 0xab8]\nlea rdi, [rsp + 0x200]\ncall 0x710\nlea rax, [r13 + 0xab8]\nmov bl, byte ptr [r13 + 0xd30]\n\
        lea rax, [r13 + 0xab8]\nlea rsi, [r13 + 0xab8]\nmov r15, qword ptr [r13 + 0xab8]\nmov rcx, qword ptr [r13 + 0xab8]\nret";
    const FORUM_RENDER: &str = "mov qword ptr [r13 - 8], r12\nlea rdi, [rsp + 0x50]\nlea rcx, [rsp + 0x28]\nmov rsi, r14\nmov rdx, r15\ncall 0x900\n\
        lea rdi, [rsp + 8]\nlea rsi, [rsp + 0x50]\ncall 0x910\nlea rdi, [rsp + 0x38]";
    const FORUM_ANY: &str = "mov r15, rsi\nmov r14, rdi\nlea rbx, [rsp + 0xb0]\nmov edx, 0x88\nmov rdi, rbx\nmov rsi, r15\ncall qword ptr [rip + 0x505526b]";

    #[test]
    fn a_forum_s_page_and_its_channel() {
        assert_eq!(forum_channel(&code(FORUM_PAGE)), Some(0xab8));
        assert_eq!(forum_channel(&code(&FORUM_PAGE.replace("mov r8, qword ptr [r14]", "mov rbx, r8"))), None);            // a fifth argument
        assert_eq!(forum_channel(&code(&FORUM_PAGE.replace("mov rdx, qword ptr [r13 + 0xab8]", "mov rdx, qword ptr [r13 + 0xac0]"))), None);   // read once only
        assert_eq!(forum_channel(&code(&FORUM_PAGE.replace("mov r13, rsi", "mov r13, r10"))), None);                      // of something else
        let any = |lines: &str| makes_any(&code(lines), lines.lines().position(|l| l.trim() == "call 0x900").unwrap());
        assert_eq!(any(FORUM_RENDER), Some(0x910));
        assert_eq!(any(&FORUM_RENDER.replace("lea rsi, [rsp + 0x50]", "lea rsi, [rsp + 0x58]")), None);                   // another thing is made into one
        assert_eq!(any(&FORUM_RENDER.replace("lea rdi, [rsp + 0x50]", "mov rdi, rbx")), None);
        assert!(takes_div(&code(FORUM_ANY)));
        assert!(!takes_div(&code(&FORUM_ANY.replace("0x88", "0x90"))));                                                  // of another size
        assert!(!takes_div(&code(&FORUM_ANY.replace("mov rsi, r15", "mov rsi, r14"))));
    }

    #[test]
    fn a_handle_is_given_back() {
        assert!(drops_handle(&code(DROP)));
        assert!(!drops_handle(&code(&DROP.replace("add rbx, 8", "add rbx, 0x10"))));
        assert!(!drops_handle(&code(&DROP.replace("mov rdi, rbx", "mov rdi, rbx\ncall 0x730"))));     // it does more than that
    }

    #[test]
    fn the_pane_s_message_box() {
        let part = "push rbx\nmov r14, rdi\nlea rax, [rdi + 0x1a90]\nlea rcx, [rsp + 0x10]\nlea r8, [rsp + 0x110]\ncall 0x700\nmov esi, dword ptr [r14 + 0x1a90]";
        assert_eq!(pane_parts(&code(part)), BTreeSet::from([0x1a90]));
        assert_eq!(pane_parts(&code(&part.replace("[rdi + 0x1a90]", "[r14 + 0x1a98]"))), BTreeSet::from([0x1a98]));
        assert!(pane_parts(&code(&part.replace("[rdi + 0x1a90]", "[rbx + 0x1a90]"))).is_empty());
    }
}
