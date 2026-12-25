//! A task for Phoenix's UI thread (runtime/platform/linux/ui_task.cpp): no Python finder, cinder-scan
//! only (patcher/cinder_symbols.py LINUX_RUST_ONLY).
//!
//! gpui's LinuxDispatcher keeps the sender of the main loop's queue (an Arc) and next to it that
//! queue's Ping (an eventfd calloop waits for). Both of its window systems, X11 and Wayland, use it.
//!
//!   - ui_task_post: `dispatch_on_main_thread(&self, Runnable, Priority)`: a function that is only this:
//!     push(&self.queue, priority, runnable), and when that worked a jump to Ping::ping(&self.ping). push is
//!     the one that says realtime tasks are never queued; ping writes calloop's 2 to its eventfd.
//!   - fields ui_task_location, ui_task_time, ui_task_run: what the main loop reads of a queued task
//!     (async-task's header) before it runs it, its Location and the Instant (seconds, nanoseconds)
//!     it was queued at, and the entry of the task's vtable that runs it. Two places run tasks (the
//!     queue's and those of timers) and must agree.
//!
//!   - app_update_end, field app_pending_updates: `App::finish_update(&mut self)`, which ends every
//!     App::update. It is only this: when the counter of updates under way is 1, apply their effects;
//!     then take one off it. The function that updates an entity (modal_close updates the Workspace
//!     with it) adds one to the same counter of its App first and calls it last.
//!
//! Every step must give exactly one answer, or the finder misses.
use super::util::{one, parse_int, rmatch, Fields, Miss, Scan, R};
use crate::dis::Ins;
use crate::miss;
use std::sync::Arc;

/// `call` and `jmp` to a function, direct or through the GOT.
const CALL: &str = r"(?:\x67?\xe8....|\xff\x15....)";
const JMP: &str = r"(?:\x67?\xe9....|\xff\x25....)";
/// The whole text: code points at a string's start only.
const NEVER_QUEUED: &str = "internal error: entered unreachable code: Realtime audio priority runs on a dedicated thread and is never queued";

struct Tasks { post: u64, run: i64, location: i64, time: i64 }

pub fn symbol(s: &Scan, name: &str) -> R<u64> {
    match name {
        "ui_task_post" => Ok(find(s)?.post),
        "app_update_end" => Ok(find_update_end(s)?.0),
        _ => Err(Miss::Error(format!("tasks has no {name}"))),
    }
}

pub fn fields(s: &Scan) -> R<Fields> {
    let t = find(s)?;
    Ok(vec![("ui_task_run".into(), t.run), ("ui_task_location".into(), t.location), ("ui_task_time".into(), t.time)])
}

pub fn update_fields(s: &Scan) -> R<Fields> {
    Ok(vec![("app_pending_updates".into(), find_update_end(s)?.1)])
}

/// (App::finish_update, the offset of its counter).
fn find_update_end(s: &Scan) -> R<Arc<(u64, i64)>> {
    s.memo("_lx_update_end", || {
        // push rbx; mov rbx, rdi; mov rax, [rdi + n]; cmp rax, 1; jne +15; mov rdi, rbx; call flush;
        // mov rax, [rbx + n]; dec rax; mov [rbx + n], rax; pop rbx; ret
        let shape = format!(r"\x53\x48\x89\xfb\x48\x8b\x87....\x48\x83\xf8\x01\x75.\x48\x89\xdf{CALL}\x48\x8b\x83....\x48\xff\xc8\x48\x89\x83....\x5b\xc3");
        // what closing a modal updates the Workspace with
        let mut close = s.lx_body(super::modal::symbol(s, "modal_close")?, None)?;
        if let Some(to) = close.last().filter(|x| x.mnemonic == "jmp" && x.op_str.starts_with("0x")).and_then(|x| parse_int(&x.op_str)) {
            close = s.lx_body(to as u64, None)?;
        }
        let mut updates = Vec::new();
        for f in s.lx_direct(&close) {
            if s.lx_fn(f).is_none() { continue; }   // an import (.plt)
            let ins = s.lx_body(f, Some(0x400))?;
            if let Some(n) = counted(&ins) { updates.push((n, s.lx_direct(&ins))); }
        }
        let mut ends = Vec::new();
        for (b, at) in s.lx_scan(&shape, Some(0x40), None) {
            if at != [b] { continue; }
            let Some(n) = end_counter(&s.lx_body(b, None)?) else { continue };
            if updates.iter().any(|(m, calls)| *m == n && calls.contains(&b)) { ends.push((b, n)); }
        }
        one(ends, "app_update_end")
    })
}

/// The counter that finish_update reads, reads again and writes, when it is the same three times.
fn end_counter(ins: &[Ins]) -> Option<i64> {
    let at = |op: &str| ins.iter().filter_map(|x| rmatch(op, &x.op_str)).filter_map(|m| parse_int(&m[1])).collect::<Vec<_>>();
    let (first, again, put) = (at(r"rax, qword ptr \[rdi \+ (0x[0-9a-f]+)\]$"), at(r"rax, qword ptr \[rbx \+ (0x[0-9a-f]+)\]$"), at(r"qword ptr \[rbx \+ (0x[0-9a-f]+)\], rax$"));
    let n = *first.first()?;
    (first.len() == 1 && again == [n] && put == [n]).then_some(n)
}

/// The counter of its first argument that a function adds one to, before it calls anything.
fn counted(ins: &[Ins]) -> Option<i64> {
    ins.iter().take_while(|x| x.mnemonic != "call").find(|x| x.mnemonic == "inc")
        .and_then(|x| rmatch(r"qword ptr \[rdi \+ (0x[0-9a-f]+)\]$", &x.op_str)).and_then(|m| parse_int(&m[1]))
}

fn find(s: &Scan) -> R<Arc<Tasks>> {
    s.memo("_lx_tasks", || {
        // push rbx; mov rax, rsi; mov rbx, rdi; mov rdi, [rdi + queue]; add rdi, 0x10 (an Arc's value);
        // mov esi, edx; mov rdx, rax; call push; test rax, rax; je +2; pop rbx; ret;
        // add rbx, ping; mov rdi, rbx; pop rbx; jmp ping
        let shape = format!(r"\x53\x48\x89\xf0\x48\x89\xfb\x48\x8b\x7f.\x48\x83\xc7\x10\x89\xd6\x48\x89\xc2{CALL}\x48\x85\xc0\x74\x02\x5b\xc3\x48\x83\xc3.\x48\x89\xdf\x5b{JMP}");
        let mut posts = Vec::new();
        let pushes = s.string_funcs(NEVER_QUEUED);
        for (b, at) in s.lx_scan(&shape, Some(0x40), None) {
            if at != [b] { continue; }
            let ins = s.lx_body(b, None)?;
            let Some((push, ping)) = post_parts(&ins) else { continue };
            if pushes.contains(&push) && is_ping(&s.lx_body(ping, None)?) { posts.push(b); }
        }
        let post = one(posts, "ui_task_post")?;
        // mov rdx, [task + location]; mov rdi, [task + time]; mov esi, [task + time + 8]; call (timing);
        // mov rdi, task; call Runnable::run; call (timing)
        let runs = format!(r"(?:\x49\x8b\x56.\x49\x8b\x7e.\x41\x8b\x76.{CALL}\x4c\x89\xf7|\x48\x8b\x53.\x48\x8b\x7b.\x8b\x73.{CALL}\x48\x89\xdf){CALL}{CALL}");
        let mut sites = Vec::new();
        for (b, at) in s.lx_scan(&runs, Some(0x400), None) {
            let e = s.func_of(b)?.1;
            for a in at {
                let ins = s.disasm(a, (a + 0x30).min(e))?;
                let Some((run, location, time)) = run_parts(&ins) else { continue };
                if let Some(slot) = run_slot(&s.lx_body(run, None)?) { sites.push((slot, location, time)); }
            }
        }
        if sites.len() != 2 { miss!("ui_task fields: {} places run a task, not 2", sites.len()); }
        let (run, location, time) = one(sites, "ui_task fields")?;
        Ok(Tasks { post, run, location, time })
    })
}

/// (push, ping) of dispatch_on_main_thread's body, when the Ping comes right after the queue's Arc.
fn post_parts(ins: &[Ins]) -> Option<(u64, u64)> {
    let queue = ins.iter().find_map(|x| rmatch(r"rdi, qword ptr \[rdi \+ (0x[0-9a-f]+|\d)\]$", &x.op_str).and_then(|m| parse_int(&m[1])))?;
    let ping = ins.iter().find_map(|x| if x.mnemonic == "add" { rmatch(r"rbx, (0x[0-9a-f]+|\d)$", &x.op_str).and_then(|m| parse_int(&m[1])) } else { None })?;
    let to = |m: &str| ins.iter().rev().find(|x| x.mnemonic == m).filter(|x| x.op_str.starts_with("0x")).and_then(|x| parse_int(&x.op_str)).map(|v| v as u64);
    (ping == queue + 8).then_some((to("call")?, to("jmp")?))
}

/// calloop's Ping::ping: write(fd, &2u64, 8), a system call of its own.
fn is_ping(ins: &[Ins]) -> bool {
    let Some(k) = ins.iter().position(|x| x.mnemonic == "syscall") else { return false };
    let has = |m: &str, ops: &str| ins[..k].iter().any(|x| x.mnemonic == m && rmatch(ops, &x.op_str).is_some());
    k < 16 && has("mov", r"qword ptr \[r\w+( \+ (0x)?\w+)?\], 2$") && has("mov", "eax, 1$") && has("mov", "edx, 8$")
}

/// (Runnable::run, location, time) from where the main loop runs a task.
fn run_parts(ins: &[Ins]) -> Option<(u64, i64, i64)> {
    let load = |x: &Ins, to: &str| rmatch(&format!(r"{to}, (q|d)word ptr \[(r\w+) \+ (0x[0-9a-f]+|\d)\]$"), &x.op_str)
        .and_then(|m| Some((m[2].to_string(), parse_int(&m[3])?)));
    let (task, location) = load(ins.first()?, "rdx")?;
    let (same, time) = load(ins.get(1)?, "rdi")?;
    let (also, nanos) = load(ins.get(2)?, "esi")?;
    let run = ins.get(5).filter(|x| x.mnemonic == "call" && x.op_str.starts_with("0x"))?;
    (task == same && task == also && nanos == time + 8 && location > 0 && time > 0 && ins.get(4)?.op_str == format!("rdi, {task}"))
        .then_some((parse_int(&run.op_str)? as u64, location, time))
}

/// Runnable::run(self) is only a jump to the vtable's entry for it; its offset.
fn run_slot(ins: &[Ins]) -> Option<i64> {
    let [a, b] = ins else { return None };
    if a.mnemonic != "mov" || a.op_str != "rax, qword ptr [rdi]" || b.mnemonic != "jmp" { return None; }
    rmatch(r"qword ptr \[rax \+ (0x[0-9a-f]+|\d)\]$", &b.op_str).and_then(|m| parse_int(&m[1]))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn code(lines: &[&str]) -> Vec<Ins> {
        lines.iter().enumerate().map(|(i, l)| {
            let (m, o) = l.split_once(' ').unwrap_or((l, ""));
            Ins { address: i as u64, size: 1, mnemonic: m.into(), op_str: o.into() }
        }).collect()
    }
    fn with(lines: &[&str], at: usize, line: &str) -> Vec<Ins> {
        let mut l = lines.to_vec();
        l[at] = line;
        code(&l)
    }

    const POST: [&str; 16] = ["push rbx", "mov rax, rsi", "mov rbx, rdi", "mov rdi, qword ptr [rdi + 0x30]", "add rdi, 0x10", "mov esi, edx",
                              "mov rdx, rax", "call 0x1000", "test rax, rax", "je 0x10", "pop rbx", "ret", "add rbx, 0x38", "mov rdi, rbx",
                              "pop rbx", "jmp 0x2000"];

    #[test]
    fn the_queue_and_its_ping_stand_side_by_side() {
        assert_eq!(post_parts(&code(&POST)), Some((0x1000, 0x2000)));
        assert_eq!(post_parts(&with(&POST, 12, "add rbx, 0x40")), None);
        assert_eq!(post_parts(&with(&POST, 15, "jmp qword ptr [rax + 0x10]")), None);
    }

    const PING: [&str; 9] = ["mov rax, qword ptr [rdi]", "mov rax, qword ptr [rax + 0x10]", "mov edi, dword ptr [rax + 0x10]",
                             "lea rsi, [rsp + 0x20]", "mov qword ptr [rsi], 2", "mov eax, 1", "mov edx, 8", "syscall", "mov rbx, rax"];

    #[test]
    fn a_ping_writes_two_to_its_eventfd() {
        assert!(is_ping(&code(&PING)));
        assert!(!is_ping(&with(&PING, 4, "mov qword ptr [rsi], 1")));   // calloop's "closed"
        assert!(!is_ping(&with(&PING, 5, "xor eax, eax")));             // a read
        assert!(!is_ping(&code(&PING[..7])));
    }

    const END: [&str; 12] = ["push rbx", "mov rbx, rdi", "mov rax, qword ptr [rdi + 0x5e8]", "cmp rax, 1", "jne 0x20", "mov rdi, rbx", "call 0x1000",
                             "mov rax, qword ptr [rbx + 0x5e8]", "dec rax", "mov qword ptr [rbx + 0x5e8], rax", "pop rbx", "ret"];

    #[test]
    fn an_update_ends_with_one_counter() {
        assert_eq!(end_counter(&code(&END)), Some(0x5e8));
        assert_eq!(end_counter(&with(&END, 7, "mov rax, qword ptr [rbx + 0x5f0]")), None);
        assert_eq!(end_counter(&with(&END, 9, "mov qword ptr [rbx + 0x5f0], rax")), None);
        assert_eq!(end_counter(&code(&END[..9])), None);
    }

    #[test]
    fn an_update_begins_with_the_same_counter() {
        let begin = ["push rbx", "mov rbx, r8", "inc qword ptr [rdi + 0x5e8]", "mov eax, dword ptr [rsi]", "call 0x1000"];
        assert_eq!(counted(&code(&begin)), Some(0x5e8));
        assert_eq!(counted(&with(&begin, 2, "inc qword ptr [rsi + 0x5e8]")), None);                 // another object's
        assert_eq!(counted(&code(&["call 0x1000", "inc qword ptr [rdi + 0x5e8]"])), None);          // rdi isn't the argument any more
    }

    const RUN: [&str; 7] = ["mov rdx, qword ptr [r14 + 0x28]", "mov rdi, qword ptr [r14 + 0x30]", "mov esi, dword ptr [r14 + 0x38]",
                            "call 0x1000", "mov rdi, r14", "call 0x2000", "call 0x3000"];

    #[test]
    fn a_task_is_run_with_its_location_and_time() {
        assert_eq!(run_parts(&code(&RUN)), Some((0x2000, 0x28, 0x30)));
        assert_eq!(run_parts(&with(&RUN, 1, "mov rdi, qword ptr [rbx + 0x30]")), None);     // another object's
        assert_eq!(run_parts(&with(&RUN, 2, "mov esi, dword ptr [r14 + 0x40]")), None);     // no Instant
        assert_eq!(run_parts(&with(&RUN, 4, "mov rdi, r15")), None);
        assert_eq!(run_parts(&code(&RUN[..5])), None);
    }

    #[test]
    fn running_is_one_vtable_entry() {
        assert_eq!(run_slot(&code(&["mov rax, qword ptr [rdi]", "jmp qword ptr [rax + 0x20]"])), Some(0x20));
        assert_eq!(run_slot(&code(&["mov rax, qword ptr [rdi + 8]", "jmp qword ptr [rax + 0x20]"])), None);
        assert_eq!(run_slot(&code(&["mov rax, qword ptr [rdi]", "call qword ptr [rax + 0x20]", "ret"])), None);
    }
}
