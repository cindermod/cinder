//! Ports `_lx_scroll_handle_new`, `_lx_hitbox_is_hovered` and the field finders `_lx_element_id`,
//! `_lx_viewport`, `_lx_scroll_handle`, `_lx_rail_items`, `_lx_listener_fields`,
//! `_lx_request_frame_force` (phxpatch.py).
use super::util::{find_bytes, one, parse_int, rip_target, rmatch, Fields, Miss, Scan, R};
use crate::dis::Ins;
use crate::miss;
use std::collections::{BTreeMap, BTreeSet, HashMap};

pub fn symbol(s: &Scan, name: &str) -> R<u64> {
    match name {
        "scroll_handle_new" => scroll_handle_new(s),
        "click_hitbox_is_hovered" => hitbox_is_hovered(s),
        _ => Err(Miss::Error(format!("misc has no {name}"))),
    }
}

/// Python's `hex(n)` for any int (negative as "-0x..").
fn py_hex(n: i64) -> String {
    if n < 0 { format!("-{:#x}", n.unsigned_abs()) } else { format!("{n:#x}") }
}

/// A capstone hex number as Python's `int(x, 16)`.
fn int16(x: &str) -> i64 { parse_int(x).unwrap() }

/// `collections.Counter` keeping first-insertion order, for `most_common` (ties in insertion order).
struct Counter { order: Vec<i64>, n: HashMap<i64, usize> }

impl Counter {
    fn new() -> Counter { Counter { order: Vec::new(), n: HashMap::new() } }
    fn add(&mut self, k: i64) {
        let e = self.n.entry(k).or_insert(0);
        if *e == 0 { self.order.push(k); }
        *e += 1;
    }
    fn most_common(&self, k: usize) -> Vec<(i64, usize)> {
        let mut v: Vec<(i64, usize)> = self.order.iter().map(|&o| (o, self.n[&o])).collect();
        v.sort_by(|a, b| b.1.cmp(&a.1)); // stable, like Python's sorted(..., reverse=True) on counts
        v.truncate(k);
        v
    }
}

/// `_lx_hitbox_is_hovered`: Hitbox::is_hovered, the most called function that first compares the
/// hitbox id with the Window's captured hitbox (see is_hovered_shape). Its neighbour
/// should_handle_scroll looks the id up in the same hit test, but has no captured hitbox and also
/// says yes under elements that block the mouse for everything but the scroll wheel.
fn hitbox_is_hovered(s: &Scan) -> R<u64> {
    let r = s.memo("_lx_hitbox_is_hovered", || {
        let mut cands: Vec<(usize, u64)> = Vec::new();
        for &f in s.lx_scan(r"\x83\xbe....\x01", Some(0x200), Some(0x10)).keys() {
            if is_hovered_shape(&s.lx_body(f, None)?) { cands.push((s.lx_ncallers(f), f)); }
        }
        cands.sort_by(|a, b| b.cmp(a));
        if cands.is_empty() || cands[0].0 < 20 || (cands.len() > 1 && cands[1].0 * 2 > cands[0].0) {
            let top: Vec<String> = cands.iter().take(3).map(|(n, f)| format!("({n}, '{f:#x}')")).collect();
            miss!("click_hitbox_is_hovered: [{}]", top.join(", "));
        }
        Ok(cands[0].1)
    })?;
    Ok(*r)
}

/// Window::captured_hitbox is an Option<HitboxId> {tag: u32, id: u64}: `mov ID, [rdi]; cmp dword
/// [rsi + C], 1; ...; cmp [rsi + C + 8], ID`, then the hit test's SmallVec of 8 ids (`cmp LEN, 9`).
fn is_hovered_shape(ins: &[Ins]) -> bool {
    let head = &ins[..ins.len().min(12)];
    let Some(id) = head.iter().filter(|x| x.mnemonic == "mov")
        .find_map(|x| rmatch(r"^(r\w+), qword ptr \[rdi\]$", &x.op_str).map(|m| m[1].to_string())) else { return false };
    let Some(tag) = head.iter().filter(|x| x.mnemonic == "cmp")
        .find_map(|x| rmatch(r"^dword ptr \[rsi \+ (0x[0-9a-f]+)\], 1$", &x.op_str).map(|m| int16(&m[1]))) else { return false };
    let captured = format!("qword ptr [rsi + {}], {id}", py_hex(tag + 8));
    head.iter().any(|x| x.mnemonic == "cmp" && x.op_str == captured)
        && ins.iter().any(|x| x.mnemonic == "cmp" && rmatch(r"^r\w+, 9$", &x.op_str).is_some())
}

/// `_lx_scroll_handle_new`: gpui's ScrollHandle::new().
fn scroll_handle_new(s: &Scan) -> R<u64> {
    let mut hits = BTreeSet::new();
    for &f in s.lx_scan(r"\xc7[\x40-\x47]\x20\xff\xff\xff\xff\xc6[\x40-\x47]\x28\x02", Some(0x200), None).keys() {
        let ins = s.lx_body(f, None)?;
        let regs: BTreeSet<String> = ins.iter().filter(|x| x.mnemonic == "mov")
            .filter_map(|x| rmatch(r"^byte ptr \[(r\w+) \+ 0x38\], 2$", &x.op_str).map(|m| m[1].to_string()))
            .collect();
        for r in &regs {
            if ins.iter().any(|x| x.mnemonic == "mov" && rmatch(&format!(r"^qword ptr \[{r} \+ 0x40\], r\w+$"), &x.op_str).is_some())
                && ins.iter().any(|x| x.mnemonic == "mov" && rmatch(&format!(r"^qword ptr \[{r} \+ 0x48\], r\w+$"), &x.op_str).is_some())
                && ins.iter().any(|x| x.mnemonic == "movups" && x.op_str.starts_with(&format!("xmmword ptr [{r} + 0x50]")))
            {
                hits.insert(f);
            }
        }
    }
    one(hits, "scroll_handle_new")
}

/// `_lx_element_id`: Interactivity's element_id, from mana's Scroll ("mana-scroll").
pub fn element_id(s: &Scan) -> R<Fields> {
    let mut offs = BTreeSet::new();
    for (f, _) in s.funcs_referencing("mana-scroll")? {
        for x in s.lx_body(f, Some(0x200))? {
            if x.mnemonic != "cmp" { continue; }
            if let Some(m) = rmatch(r"^byte ptr \[rax \+ (0x[0-9a-f]+)\], 0xff$", &x.op_str) {
                offs.insert(int16(&m[1]));
                break;
            }
        }
    }
    Ok(vec![("ui_element_id".into(), one(offs, "ui_element_id (mana-scroll)")?)])
}

/// `_lx_viewport`: Window's viewport_size, the f32 pair offset the most functions read.
pub fn viewport(s: &Scan) -> R<Fields> {
    let d = s.img.text_bytes();
    let t0 = s.img.text.0;
    let begs = &s.img.funcs()?.0;
    // (offset, function start) for every `movss xmm, [reg + off]`; deduplicated it is Python's `per`.
    let mut per: Vec<(u32, u32)> = Vec::new();
    // The captures are the match's last 5 bytes (modrm, disp32): sliced from the matches, which
    // is the same as the captures and much faster.
    for (st, e) in find_bytes(s.img.pool(), r"\xf3[\x40-\x4f]?\x0f\x10[\x80-\xbf]....", d) {
        if d[e - 5] & 7 == 4 { continue; }
        let off = u32::from_le_bytes(d[e - 4..e].try_into().unwrap());
        if !(0x800..0x40000).contains(&off) { continue; }
        let a = t0 + st as u64;
        let i = begs.partition_point(|&b| b as u64 <= a);
        // numpy's begs[-1] when a lies before the first function
        let fb = if i == 0 { *begs.last().unwrap() } else { begs[i - 1] };
        per.push((off, fb));
    }
    per.sort_unstable();
    per.dedup();
    let group = |o: u32| -> &[(u32, u32)] {
        let lo = per.partition_point(|p| p.0 < o);
        let hi = per.partition_point(|p| p.0 <= o);
        &per[lo..hi]
    };
    let mut score: Vec<(usize, u32)> = Vec::new();
    let mut i = 0;
    while i < per.len() {
        let o = per[i].0;
        let a = group(o);
        i += a.len();
        if o % 4 != 0 { continue; }
        let b = group(o + 4);
        let (mut x, mut y, mut n) = (0, 0, 0);
        while x < a.len() && y < b.len() {
            match a[x].1.cmp(&b[y].1) {
                std::cmp::Ordering::Less => x += 1,
                std::cmp::Ordering::Greater => y += 1,
                std::cmp::Ordering::Equal => { n += 1; x += 1; y += 1; }
            }
        }
        score.push((n, o));
    }
    score.sort_by(|a, b| b.cmp(a));
    if score.len() < 2 || score[0].0 < 40 || score[0].0 * 2 < score[1].0 * 3 {
        let top: Vec<String> = score.iter().take(3).map(|(n, o)| format!("('{o:#x}', {n})")).collect();
        miss!("ui_window_viewport: [{}]", top.join(", "));
    }
    Ok(vec![("ui_window_viewport".into(), score[0].1 as i64)])
}

/// `_lx_scroll_handle`: Interactivity's tracked_scroll_handle, from gpui's div prepaint.
pub fn scroll_handle(s: &Scan) -> R<Fields> {
    let mut offs = BTreeSet::new();
    // `[r + 0x6a]`; r12, which canary 2.0.102113 uses, takes one byte more (0x24)
    for &f in s.lx_scan(r"\xc6(?:[\x40-\x43\x45-\x47]|\x44\x24)\x6a\x00", None, Some(0x100)).keys() {
        let mut loads: HashMap<String, i64> = HashMap::new();
        let (mut bounds, mut clear): (Option<String>, Option<String>) = (None, None);
        for x in s.lx_body(f, Some(0x100))? {
            if let Some(m) = rmatch(r"^(r\w+), qword ptr \[rdi \+ (0x[0-9a-f]+)\]$", &x.op_str) {
                let v = int16(&m[2]);
                if x.mnemonic == "mov" && (0x200..0x1000).contains(&v) { loads.insert(m[1].to_string(), v); }
            }
            if let Some(m) = rmatch(r"^xmmword ptr \[(r\w+) \+ 0x50\], xmm\d+$", &x.op_str) {
                if x.mnemonic == "movups" { bounds = Some(m[1].to_string()); }
            }
            if let Some(m) = rmatch(r"^byte ptr \[(r\w+) \+ 0x6a\], 0$", &x.op_str) {
                if x.mnemonic == "mov" { clear = Some(m[1].to_string()); }
            }
        }
        if let Some(b) = &bounds {
            if Some(b) == clear.as_ref() {
                if let Some(&v) = loads.get(b) { offs.insert(v); }
            }
        }
    }
    Ok(vec![("ui_scroll_handle".into(), one(offs, "ui_scroll_handle (div prepaint)")?)])
}

/// `_lx_rail_items`: RailView's items slice, from the rail item builder's bounds check.
pub fn rail_items(s: &Scan) -> R<Fields> {
    let f = super::sites::symbol(s, "ui_site_rail_item")?;
    let ins = s.lx_body(f, Some(0x80))?;
    for (k, x) in ins.iter().enumerate() {
        if x.mnemonic != "cmp" { continue; }
        let Some(m) = rmatch(r"^rdx, qword ptr \[rsi \+ (0x[0-9a-f]+)\]$", &x.op_str) else { continue };
        let n = int16(&m[1]);
        let near = &ins[(k + 1).min(ins.len())..(k + 8).min(ins.len())];
        let want = format!("qword ptr [rsi + {}]", py_hex(n - 8));
        if near.iter().any(|y| y.mnemonic == "mov" && y.op_str.ends_with(&want))
            && near.iter().any(|y| y.mnemonic == "shl" && y.op_str.ends_with(", 4"))
        {
            return Ok(vec![("rail_items".into(), n - 8)]);
        }
    }
    miss!("rail_items: the rail item builder's bounds check not found")
}

/// `_lx_listener_fields`: Interactivity's mouse-down listeners Vec and App's propagate_event byte.
/// And, cinder-scan only, `listeners_mouse_move`, as phxpatch's _listener_fields finds it on Windows:
/// the listeners that call Hitbox::is_hovered and read the event's position but no button are pushed
/// to two Vecs 0x18 apart (move and the one after it); gpui keeps the first at mouse-down + 0x48
/// (down, up, pressure, move). Left out, with a note, where that does not hold.
pub fn listener_fields(s: &Scan) -> R<Fields> {
    let h = hitbox_is_hovered(s)?;
    let fs: BTreeSet<u64> = s.lx_callers(h).into_iter().filter_map(|c| s.lx_fn(c).map(|f| f.0)).collect();
    let mut stop = Counter::new();
    for &f in &fs {
        let ins = s.lx_body(f, None)?;
        let mut app: BTreeSet<String> = BTreeSet::from(["r9".to_string()]);
        for x in ins.iter().take(24) {
            if x.mnemonic != "mov" { continue; }
            if let Some(m) = rmatch(r"^(r\w+), r9$", &x.op_str) { app.insert(m[1].to_string()); }
        }
        for x in &ins {
            let Some(m) = rmatch(r"^byte ptr \[(r\w+) \+ (0x[0-9a-f]+)\], 0$", &x.op_str) else { continue };
            if x.mnemonic == "mov" && app.contains(&m[1]) { stop.add(int16(&m[2])); }
        }
    }
    if stop.order.is_empty() { miss!("listener fields: no stop_propagation store"); }
    let mc = stop.most_common(2);
    let (prop, n) = mc[0];
    if n < 3 || (mc.len() > 1 && mc[1].1 * 2 > n) {
        let top: Vec<String> = stop.most_common(3).iter().map(|(o, k)| format!("({o}, {k})")).collect();
        miss!("listener fields: propagate [{}]", top.join(", "));
    }
    let d = s.img.text_bytes();
    let t0 = s.img.text.0;
    let limit = s.img.size_of_image as i64 - 0x30;
    let mut vecs = Counter::new();
    let mut moves: BTreeMap<i64, BTreeSet<u64>> = BTreeMap::new();   // Vec -> its position listeners
    // Fixed length (14 bytes): the captures are bytes 3..7 and the last 4, sliced from the matches.
    for (st, e) in find_bytes(s.img.pool(), r"[\x48\x4c]\x8b[\x80-\xbf]....[\x48\x4c]\x3b[\x80-\xbf]....", d) {
        let a = u32::from_le_bytes(d[st + 3..st + 7].try_into().unwrap()) as u64;
        let b = u32::from_le_bytes(d[e - 4..e].try_into().unwrap()) as u64;
        if a != b + 0x10 || !(0x100..=0x400).contains(&b) { continue; }
        let site = t0 + st as u64;
        for x in s.disasm(site, site + 0x60).unwrap_or_default() {
            if x.mnemonic != "lea" || !x.op_str.contains("rip") { continue; }
            let Some(v) = rip_target(&x) else { continue };
            if !(0..limit).contains(&(v as i64)) { continue; }
            let raw = s.img.read(v, 0x30);
            let q = |i: usize| u64::from_le_bytes(raw[i * 8..i * 8 + 8].try_into().unwrap());
            let fe = if [1, 2, 4, 8, 16].contains(&q(2)) { s.lx_fn(q(3)) } else { None };
            if let Some((fb, fe)) = fe {
                let body = s.disasm(fb, fe.min(fb + 0x300)).unwrap_or_default();
                if body.iter().take(40).any(|y| y.op_str.contains("byte ptr [rsi + 0x10]")) {
                    vecs.add(b as i64);
                } else if fs.contains(&fb) && reads_position(&body) {
                    moves.entry(b as i64).or_default().insert(fb);
                }
                break;
            }
        }
    }
    let mut offs: Vec<i64> = vecs.order.iter().copied().filter(|o| vecs.n[o] >= 5).collect();
    offs.sort();
    if offs.len() != 2 || offs[1] - offs[0] != 0x18 {
        let top: Vec<String> = vecs.most_common(4).iter().map(|(o, k)| format!("('{o:#x}', {k})")).collect();
        miss!("listener fields: button Vecs [{}]", top.join(", "));
    }
    let mut out = vec![("listeners_mouse_down".into(), offs[0]), ("app_propagate".into(), prop)];
    match mouse_move_vec(&moves, offs[0]) {
        Some(v) => out.push(("listeners_mouse_move".into(), v)),
        None => s.note("listeners_mouse_move", &format!("position listeners at {:x?}, mouse-down {:#x}", moves.keys().collect::<Vec<_>>(), offs[0])),
    }
    out.extend(super::tips::fields(s, offs[0], h)?);
    Ok(out)
}

/// gpui Window: `window_view_stack`, the offset of the pointer of the stack of views being drawn (Vec<EntityId>:
/// its length is 8 after it, an id is two u32), as phxpatch's _window_view_stack finds it on Windows. The last one
/// is the view that paints right now. Every place that reads the last one has to name the same Vec, and
/// Window::current_view, which returns it, has to be among them. 0x2e38 on 2.0.102204.
pub fn view_stack(s: &Scan) -> R<Fields> { super::extra(s, "window_view_stack", window_view_stack) }

fn window_view_stack(s: &Scan) -> R<i64> {
    let (mut found, mut getter) = (BTreeSet::new(), false);
    for (st, _) in find_bytes(s.img.pool(), VIEW_STACK, s.img.text_bytes()) {
        let at = s.img.text.0 + st as u64;
        if let Some((v, returns)) = view_stack_at(&s.disasm(at, at + 0x30).unwrap_or_default()) {
            found.insert(v);
            getter |= returns;
        }
    }
    let at = one(found, "stack of views being drawn")?;
    if !getter { miss!("stack of views being drawn: no function returns the last one at {at:#x}"); }
    Ok(at)
}

/// mov L, [W + S + 8]; test L, L; je (short); mov P, [W + S]; mov r32, [P + L*8 - 8]
const VIEW_STACK: &str = r"[\x48-\x4f]\x8b[\x80-\xbf]....[\x48-\x4d]\x85.\x74.[\x48-\x4f]\x8b[\x80-\xbf]....[\x40-\x47]?\x8b";

/// (S, whether it is Window::current_view) for the code above, with the id's other half after it.
fn view_stack_at(ins: &[Ins]) -> Option<(i64, bool)> {
    let ops: Vec<&str> = ins.iter().take(6).map(|x| x.mnemonic.as_ref()).collect();
    if ops != ["mov", "test", "je", "mov", "mov", "mov"] { return None; }
    let a = rmatch(r"^(r\w+), qword ptr \[(r\w+) \+ (0x[0-9a-f]+)\]$", &ins[0].op_str)?;
    let (len, window, at) = (&a[1], &a[2], int16(&a[3]) - 8);
    if ins[1].op_str != format!("{len}, {len}") || !(0x1000..0x10000).contains(&at) || at % 8 != 0 { return None; }
    let ptr = ins[3].op_str.strip_suffix(&format!(", qword ptr [{window} + {at:#x}]"))?;
    let lo = ins[4].op_str.strip_suffix(&format!(", dword ptr [{ptr} + {len}*8 - 8]"))?;
    let hi = ins[5].op_str.strip_suffix(&format!(", dword ptr [{ptr} + {len}*8 - 4]"))?;
    Some((at, window == "rdi" && (lo, hi) == ("eax", "edx") && ins.get(6).is_some_and(|x| x.mnemonic == "ret")))
}

/// Whether a listener reads both halves of the event's position (its first 8 bytes) near its start.
fn reads_position(body: &[Ins]) -> bool {
    let head = &body[..body.len().min(40)];
    ["[rsi]", "[rsi + 4]"].iter().all(|at| {
        head.iter().any(|y| y.mnemonic == "movss" && y.op_str.ends_with(&format!("dword ptr {at}")))
    })
}

/// The mouse-move Vec: the only one that shares a listener with the Vec 0x18 after it, 0x48 after
/// mouse-down.
fn mouse_move_vec(moves: &BTreeMap<i64, BTreeSet<u64>>, down: i64) -> Option<i64> {
    let pairs: Vec<i64> = moves.iter()
        .filter(|(v, fs)| moves.get(&(*v + 0x18)).is_some_and(|next| !fs.is_disjoint(next)))
        .map(|(v, _)| *v).collect();
    (pairs == [down + 0x48]).then_some(down + 0x48)
}

/// `_lx_request_frame_force`: the force_render byte of RequestFrameOptions, from the per-frame
/// closure (window_request_frame).
pub fn request_frame_force(s: &Scan) -> R<Fields> {
    let f = super::modal::find(s)?.window_request_frame;
    let ins = s.lx_body(f, Some(0x800))?;
    let cleared: BTreeSet<String> = ins.iter().filter(|x| x.mnemonic == "mov")
        .filter_map(|x| rmatch(r"^byte ptr \[r\w+ \+ (0x[0-9a-f]+)\], 0$", &x.op_str).map(|m| m[1].to_string()))
        .collect();
    let mut hits = BTreeSet::new();
    for (k, a) in ins.iter().enumerate() {
        if a.mnemonic != "movzx" { continue; }
        let Some(ma) = rmatch(r"^e(\w+), byte ptr \[r\w+ \+ (0x[0-9a-f]+)\]$", &a.op_str) else { continue };
        let reg = &ma[1];
        let names = [format!("{}l", &reg[..1]), format!("{reg}b")];
        for b in &ins[(k + 1).min(ins.len())..(k + 4).min(ins.len())] {
            if b.mnemonic != "or" { continue; }
            let Some(mb) = rmatch(r"^byte ptr \[r\w+ \+ (0x[0-9a-f]+)\], (\w+)$", &b.op_str) else { continue };
            if cleared.contains(&mb[1]) && names.iter().any(|n| *n == mb[2]) {
                hits.insert(int16(&ma[2]));
            }
        }
    }
    let off = one(hits, "request_frame_force")?;
    if !(0x10..0x18).contains(&off) {
        miss!("request_frame_force: {} is outside the options' flag bytes", py_hex(off));
    }
    Ok(vec![("request_frame_force".into(), off)])
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ins(text: &str) -> Vec<Ins> {
        text.split("; ").map(|l| {
            let (m, o) = l.split_once(' ').unwrap_or((l, ""));
            Ins { address: 0, size: 1, mnemonic: m.into(), op_str: o.into() }
        }).collect()
    }

    /// 2.0.101989's Hitbox::is_hovered, up to the hit test's length check.
    const IS_HOVERED: &str = "mov rcx, qword ptr [rdi]; cmp dword ptr [rsi + 0x1d20], 1; jne 0x166b3247; mov al, 1; \
        cmp qword ptr [rsi + 0x1d28], rcx; je 0x166b32aa; mov rdx, qword ptr [rsi + 0x4348]; mov rax, qword ptr [rsi + 0x4350]; \
        cmp rdx, 9; jb 0x166b329c; mov rdi, qword ptr [rsi + 0x4308]; mov rdx, qword ptr [rsi + 0x4310]; test rax, rax";
    /// And its neighbour should_handle_scroll, which clicks must not use.
    const SHOULD_HANDLE_SCROLL: &str = "mov rcx, qword ptr [rsi + 0x4348]; cmp rcx, 9; jb 0x166b33f3; mov rcx, qword ptr [rsi + 0x4310]; \
        mov rsi, qword ptr [rsi + 0x4308]; test rcx, rcx; je 0x166b33ff; mov rdx, qword ptr [rdi]; shl rcx, 3; add rcx, -8; \
        xor edi, edi; cmp qword ptr [rsi + rdi], rdx; sete al; je 0x166b33f2; cmp rcx, rdi; lea rdi, [rdi + 8]; jne 0x166b33e0; ret ";

    #[test]
    fn is_hovered_is_told_from_should_handle_scroll() {
        assert!(is_hovered_shape(&ins(IS_HOVERED)));
        assert!(!is_hovered_shape(&ins(SHOULD_HANDLE_SCROLL)));
        for (from, to) in [("[rsi + 0x1d28], rcx", "[rsi + 0x1d30], rcx"),    // not the id beside the tag
                           ("[rsi + 0x1d28], rcx", "[rsi + 0x1d28], rdx"),    // compared with something else
                           ("[rsi + 0x1d20], 1", "[rsi + 0x1d20], 2"),
                           ("cmp rdx, 9", "cmp rdx, 5")] {                    // another SmallVec
            assert!(IS_HOVERED.contains(from));
            assert!(!is_hovered_shape(&ins(&IS_HOVERED.replace(from, to))), "{from} -> {to}");
        }
    }

    /// Linux 2.0.102204's Window::current_view.
    const CURRENT_VIEW: &str = "mov rcx, qword ptr [rdi + 0x2e40]; test rcx, rcx; je 0x166de47c; mov rdx, qword ptr [rdi + 0x2e38]; \
        mov eax, dword ptr [rdx + rcx*8 - 8]; mov edx, dword ptr [rdx + rcx*8 - 4]; ret ";

    #[test]
    fn the_view_stack_is_what_current_view_returns_the_last_of() {
        assert_eq!(view_stack_at(&ins(CURRENT_VIEW)), Some((0x2e38, true)));
        // inlined: read the same way, but not returned
        assert_eq!(view_stack_at(&ins(&CURRENT_VIEW.replace("ret ", "jmp 0x1000"))), Some((0x2e38, false)));
        assert_eq!(view_stack_at(&ins(&CURRENT_VIEW.replace("rdi", "rbx"))), Some((0x2e38, false)));
        for (from, to) in [("[rdi + 0x2e40]", "[rdi + 0x2e48]"),      // the count isn't right behind the pointer
                           ("[rdi + 0x2e38]", "[rsi + 0x2e38]"),      // another struct
                           ("rcx*8 - 4", "rcx*8 - 8"),                // the same half twice
                           ("[rdx + rcx*8 - 8]", "[rdx + rax*8 - 8]"),
                           ("test rcx, rcx", "test rcx, rdx")] {
            assert!(CURRENT_VIEW.contains(from));
            assert_eq!(view_stack_at(&ins(&CURRENT_VIEW.replace(from, to))), None, "{from} -> {to}");
        }
        assert_eq!(view_stack_at(&ins(&CURRENT_VIEW.replace("0x2e40", "0x1a0").replace("0x2e38", "0x198"))), None);   // too small for a window
    }

    fn vecs(v: &[(i64, &[u64])]) -> BTreeMap<i64, BTreeSet<u64>> {
        v.iter().map(|(o, fs)| (*o, fs.iter().copied().collect())).collect()
    }

    #[test]
    fn mouse_move_is_the_vec_that_shares_a_listener_with_the_next() {
        let good = vecs(&[(0x1e0, &[1, 2]), (0x1f8, &[2, 3])]);
        assert_eq!(mouse_move_vec(&good, 0x198), Some(0x1e0));
        assert_eq!(mouse_move_vec(&good, 0x1b0), None);                                      // not 0x48 after mouse-down
        assert_eq!(mouse_move_vec(&vecs(&[(0x1e0, &[1, 2]), (0x1f8, &[3])]), 0x198), None);  // no shared listener
        assert_eq!(mouse_move_vec(&vecs(&[(0x1e0, &[1])]), 0x198), None);                    // one Vec only
        assert_eq!(mouse_move_vec(&vecs(&[(0x1e0, &[1]), (0x1f8, &[1, 2]), (0x210, &[2])]), 0x198), None);   // two pairs
        assert_eq!(mouse_move_vec(&vecs(&[]), 0x198), None);
    }

    #[test]
    fn position_listeners_read_both_halves() {
        let ins = |ops: &[(&str, &str)]| -> Vec<Ins> {
            ops.iter().map(|(m, o)| Ins { address: 0, size: 1, mnemonic: (*m).into(), op_str: (*o).into() }).collect()
        };
        let (x, y) = (("movss", "xmm0, dword ptr [rsi]"), ("movss", "xmm1, dword ptr [rsi + 4]"));
        assert!(reads_position(&ins(&[("push", "rbx"), x, y])));
        assert!(!reads_position(&ins(&[x])));
        assert!(!reads_position(&ins(&[x, ("movss", "xmm1, dword ptr [rdi + 4]")])));
        let mut late = vec![("nop", ""); 40];
        late.extend([x, y]);
        assert!(!reads_position(&ins(&late)));   // further into the function: some other read
    }
}
