//! Ports `_linux_themes` (phxpatch.py): themes (LINUX_THEME_NAMES). Anchor: ManaTheme's setters,
//! the large functions with a panic Location in mana-gpui's theme.rs; see the Python docstring.
//!
//! list_rows_outdate has no Python finder (patcher/cinder_symbols.py LINUX_RUST_ONLY). Discord's lists
//! (leyline) keep each row they built, and what a kept row looks like depends on a counter of the UI
//! thread: a row built at another count is built again when it is drawn next. "app-wide redraw" adds one
//! to it and refreshes the windows; list_rows_outdate is the function that only adds one.
use super::util::{one, parse_int, rip_target, rmatch, Fields, Miss, Scan, DESKTOP, R};
use crate::dis::Ins;
use crate::miss;
use std::collections::BTreeSet;
use std::sync::Arc;

pub struct Themes {
    pub theme_current: u64,
    pub theme_resolve: u64,
    pub theme_rebuild_derived: u64,
    pub app_refresh_windows: u64,
    pub theme_builtin: u64,
    pub theme_tokens_json: u64,
    def_size: i64,
    setters: Vec<u64>,
    redraw: u64,
}

/// `{"theme_def_id": _lx_theme_def_id(img)}`: where a ThemeDef has its built-in id (dark, light, ..).
/// It is behind the colour table, so it moves with every colour Discord adds (0xc24, then 0xc54 with
/// 12 more). Every setter reads it from the theme it starts from when there is none yet, as on Windows.
pub fn fields(s: &Scan) -> R<Fields> {
    let t = find(s)?;
    let mut setters = Vec::new();
    for &f in &t.setters { setters.push(s.lx_body(f, None)?); }
    let builtin = |x: &Ins| s.lx_direct(std::slice::from_ref(x)) == [t.theme_builtin];
    Ok(vec![("theme_def_id".into(), def_id(&setters, builtin, t.def_size)?)])
}

/// `_lx_def_id`: `call theme_builtin; mov r, rax; add r, 0x60; movzx e, byte ptr [rax + ID]` in every
/// setter (2.0.102218: `lea r, [rax + 0x60]` in most): 0x60 is the colour table, ID the last thing in
/// the theme's `size` bytes. All have to agree.
fn def_id(setters: &[Vec<Ins>], is_builtin: impl Fn(&Ins) -> bool, size: i64) -> R<i64> {
    let mut at = BTreeSet::new();
    for ins in setters {
        let mut here = BTreeSet::new();
        for (k, x) in ins.iter().enumerate() {
            if x.mnemonic != "call" || !is_builtin(x) { continue; }
            let after = &ins[k + 1..ins.len().min(k + 6)];
            if !after.iter().any(|y| (y.mnemonic == "add" && rmatch(r"^r\w+, 0x60$", &y.op_str).is_some())
                || (y.mnemonic == "lea" && rmatch(r"^r\w+, \[rax \+ 0x60\]$", &y.op_str).is_some())) { continue; }
            here.extend(after.iter().filter(|y| y.mnemonic == "movzx")
                .filter_map(|y| rmatch(r"^e\w+, byte ptr \[rax \+ (0x[0-9a-f]+)\]$", &y.op_str).and_then(|m| parse_int(&m[1]))));
        }
        at.insert(one(here.into_iter().filter(|&o| size - 0x10 <= o && o < size), "theme_def_id: a setter's default theme")?);
    }
    one(at, "theme_def_id: the setters")
}

/// The size of a ThemeDef in theme_builtin: `imul r, r, SIZE` without the +0x60 of the function that
/// gives the colour table. 0xc28, and 0xc58 with 12 more colours.
fn def_size(ins: &[Ins]) -> Option<i64> {
    if ins.iter().any(|x| x.op_str.ends_with(", 0x60")) { return None; }
    ins.iter().find(|x| x.mnemonic == "imul")
        .and_then(|x| rmatch(r"^r\w+, r\w+, (0x[0-9a-f]+)$", &x.op_str).and_then(|m| parse_int(&m[1])))
        .filter(|n| (0x800..0x4000).contains(n))
}

pub fn symbol(s: &Scan, name: &str) -> R<u64> {
    if name == "list_rows_outdate" { return rows_outdate(s); }
    let t = find(s)?;
    Ok(match name {
        "theme_current" => t.theme_current,
        "theme_resolve" => t.theme_resolve,
        "theme_rebuild_derived" => t.theme_rebuild_derived,
        "app_refresh_windows" => t.app_refresh_windows,
        "theme_builtin" => t.theme_builtin,
        "theme_tokens_json" => t.theme_tokens_json,
        _ => return Err(Miss::Error(format!("_linux_themes has no {name}"))),
    })
}

pub fn find(s: &Scan) -> R<Arc<Themes>> {
    s.memo("_linux_themes", || search(s))
}

/// `_lx_locations(img, path)`: the panic Locations in <desktop>/<path> (any line), Linux paths. Unlike
/// `_location_funcs_any` it checks no length and tries no renamed folders.
pub(super) fn lx_locations(s: &Scan, path: &str) -> BTreeSet<u64> {
    s.strings(&format!("{DESKTOP}{path}")).into_iter().flat_map(|at| s.qword_hits(at)).collect()
}

/// `_lx_location_funcs(img, path)`: functions with a panic Location in <desktop>/<path> (any line).
fn lx_location_funcs(s: &Scan, path: &str) -> BTreeSet<u64> {
    lx_locations(s, path).into_iter().flat_map(|at| s.refs(at)).filter_map(|site| s.lx_fn(site)).map(|fe| fe.0).collect()
}

/// `_theme_tokens_json`: the built-in theme file (Mana JSON in .rodata), from the `{` before its
/// "generated" marker.
fn theme_tokens_json(s: &Scan) -> R<u64> {
    let hits = s.strings("\"generated\": \"mana-gpui/tools/gen_tokens.py");
    if hits.len() != 1 { miss!("theme file marker found {} times", hits.len()); }
    let h = hits[0];
    let back = s.img.read(h - 256, 256);
    let Some(start) = back.iter().rposition(|&b| b == b'{') else { miss!("theme file start not found") };
    Ok(h - 256 + start as u64)
}

/// The call two before the redraw in a setter's direct calls (`order[order.index(redraw) - 2]`),
/// which must be one every setter makes.
fn rebuild_before(order: &[u64], redraw: u64, common: &BTreeSet<u64>) -> R<u64> {
    // `order.index(redraw)` raises ValueError (not a PatchError) when absent; it cannot be, since
    // redraw is in common.
    let Some(i) = order.iter().position(|&t| t == redraw) else { miss!("theme redraw not called by a setter") };
    // `order[i - 2]`: Python wraps a negative index around.
    // (IndexError, not a PatchError, past the front; it stops the scan there too.)
    if i < 2 && order.len() < 2 { miss!("theme_rebuild_derived: index out of range"); }
    let rebuild = order[(i as i64 - 2).rem_euclid(order.len() as i64) as usize];
    if !common.contains(&rebuild) { miss!("theme_rebuild_derived: not a call of every setter"); }
    Ok(rebuild)
}

/// theme_rebuild_derived from the setters' calls. Python reads it off setters[0], the first of a
/// set (hash order, which this port cannot repeat). Every setter makes the same calls around the
/// redraw, so every setter must give the same rebuild; one that gives another is an ambiguity,
/// reported rather than settled by which setter comes first.
fn agreed_rebuild(setters: &[u64], orders: &[Vec<u64>], redraw: u64, common: &BTreeSet<u64>) -> R<u64> {
    let mut first: Option<(u64, u64)> = None;   // (setter, its rebuild)
    for (&f, order) in setters.iter().zip(orders) {
        let r = rebuild_before(order, redraw, common)?;
        match first {
            None => first = Some((f, r)),
            Some((f0, r0)) if r0 != r => {
                miss!("theme_rebuild_derived: setter {f0:#x} calls {r0:#x} two calls before the redraw, setter {f:#x} calls {r:#x}");
            }
            Some(_) => {}
        }
    }
    match first { Some((_, r)) => Ok(r), None => miss!("theme_rebuild_derived: no setters") }
}

/// More than this many bytes make a function of theme.rs a setter: 0x995 to 0xc08 up to 2.0.102218, 0x7fe to 0xa43 in 2.0.102220.
const SETTER_SIZE: u64 = 0x600;

/// Whether a setter takes the default built-in theme when this getter gives nothing: `call get; test rax, rax; je L`, and at L
/// `xor edi, edi; call theme_builtin`. The getter of every other global looks the same (it is one generic function): since
/// 2.0.102220 a setter first asks for the themes of single windows, and goes on to ManaTheme's getter when there is none.
fn or_builtin(ins: &[Ins], is_get: impl Fn(&Ins) -> bool, is_builtin: impl Fn(&Ins) -> bool) -> bool {
    let Some(k) = ins.iter().position(|x| x.mnemonic == "call" && is_get(x)) else { return false };
    let after = &ins[k + 1..ins.len().min(k + 6)];
    if !after.iter().any(|x| x.mnemonic == "test" && x.op_str == "rax, rax") { return false; }
    let Some(to) = after.iter().find(|x| x.mnemonic == "je").and_then(|x| parse_int(&x.op_str)) else { return false };
    let Some(at) = ins.iter().position(|x| x.address == to as u64) else { return false };
    let none = &ins[at..ins.len().min(at + 6)];
    match none.iter().position(|x| x.mnemonic == "call") {
        Some(c) => is_builtin(&none[c]) && none[..c].iter().any(|x| x.mnemonic == "xor" && x.op_str == "edi, edi"),
        None => false,
    }
}

fn search(s: &Scan) -> R<Themes> {
    let locs = lx_location_funcs(s, "mana-gpui/src/theme.rs");
    let mut setters = Vec::new();
    for &f in &locs {
        if s.func_of(f)?.1 - f > SETTER_SIZE { setters.push(f); }
    }
    if setters.len() < 4 { miss!("theme setters: {} found", setters.len()); }
    // each setter's direct calls, in order
    let mut orders = Vec::new();
    let mut bodies = Vec::new();
    let mut common: Option<BTreeSet<u64>> = None;
    for &f in &setters {
        let body = s.lx_body(f, None)?;
        let order = s.lx_direct(&body);
        bodies.push(body);
        let c: BTreeSet<u64> = order.iter().copied().collect();
        common = Some(match common { None => c, Some(p) => &p & &c });
        orders.push(order);
    }
    let common: BTreeSet<u64> = common.unwrap().into_iter().filter(|&t| s.lx_fn(t).is_some()).collect();
    let redraw_refs: BTreeSet<u64> = s.funcs_referencing("mana-gpui: app-wide redraw")?.into_iter().map(|f| f.0).collect();
    let redraw = one(&redraw_refs & &common, "theme redraw")?;
    let pal = lx_location_funcs(s, "mana-gpui/src/palette.rs");
    let mut resolve = Vec::new();
    for &t in &common {
        if s.lx_direct(&s.lx_body(t, None)?).iter().any(|c| pal.contains(c)) { resolve.push(t); }
    }
    let resolve = one(resolve, "theme_resolve")?;
    let rebuild = agreed_rebuild(&setters, &orders, redraw, &common)?;
    let callees: BTreeSet<u64> = s.lx_direct(&s.lx_body(redraw, None)?).into_iter().collect();
    let refresh = one(callees.into_iter().filter(|&t| s.lx_ncallers(t) == 1), "app_refresh_windows")?;
    let mut glob = Vec::new();
    for &t in &common {
        let Some(fe) = s.lx_fn(t) else { continue };
        if fe.1 - fe.0 > 0x300 { continue; }
        let ins = s.disasm(fe.0, fe.1)?;
        let ops: Vec<&str> = ins.iter().take(12).map(|x| x.op_str.as_str()).collect();
        if ops.iter().any(|o| o.starts_with("xmm0, xmmword ptr [rip"))
            && ops.iter().any(|o| rmatch(r"^qword ptr \[rdi \+ 0x[0-9a-f]{3}\], 0$", o).is_some())
        {
            glob.push(t);
        }
    }
    let mut builtin = Vec::new();
    for &t in &common {
        let Some(fe) = s.lx_fn(t) else { continue };
        if fe.1 - fe.0 > 0x40 { continue; }
        if let Some(size) = def_size(&s.disasm(fe.0, fe.1)?) { builtin.push((t, size)); }
    }
    let (theme_builtin, def_size) = one(builtin, "theme_builtin")?;
    if glob.len() > 1 {
        glob.retain(|&t| bodies.iter().all(|b| or_builtin(b, |x| s.lx_direct(std::slice::from_ref(x)) == [t], |x| s.lx_direct(std::slice::from_ref(x)) == [theme_builtin])));
    }
    let current = one(glob, "theme_current (ManaTheme global)")?;
    Ok(Themes {
        theme_current: current,
        theme_resolve: resolve,
        theme_rebuild_derived: rebuild,
        app_refresh_windows: refresh,
        theme_builtin,
        theme_tokens_json: theme_tokens_json(s)?,
        def_size,
        setters,
        redraw,
    })
}

/// (the thread-local's descriptor, the function that reads it, its place below fs:0) of every place
/// that adds one to a u32 of the thread: `lea rdi, [rip + key]; call get; mov e, eax; inc e;
/// mov rax, fs:[0]; (mov r, rax;) mov [rax - n], e`.
fn counts(ins: &[Ins]) -> Vec<(u64, u64, i64)> {
    (0..ins.len()).filter_map(|i| count_at(&ins[i..])).collect()
}

fn count_at(ins: &[Ins]) -> Option<(u64, u64, i64)> {
    let mut at = ins.iter();
    let mut next = |mnemonic: &str| at.next().filter(|x| x.mnemonic == mnemonic);
    let key = next("lea").filter(|x| x.op_str.starts_with("rdi, [rip "))?;
    let get = next("call").filter(|x| x.op_str.starts_with("0x"))?;
    let e = rmatch(r"(e\w\w|r\d+d), eax$", &next("mov")?.op_str)?[1].to_string();
    next("inc").filter(|x| x.op_str == e)?;
    next("mov").filter(|x| x.op_str == "rax, qword ptr fs:[0]")?;
    let mut put = next("mov")?;
    if rmatch(r"r\w+, rax$", &put.op_str).is_some() { put = next("mov")?; }
    let m = rmatch(r"dword ptr \[rax - (0x[0-9a-f]+)\], (\w+)$", &put.op_str).filter(|m| m[2] == e)?;
    Some((rip_target(key)?, parse_int(&get.op_str)? as u64, parse_int(&m[1])?))
}

/// The function that is only `push rbx; (add one to the counter of the app-wide redraw); pop rbx; ret`.
fn rows_outdate(s: &Scan) -> R<u64> {
    let counter = one(counts(&s.lx_body(find(s)?.redraw, None)?), "the counter of the app-wide redraw")?;
    let shape = r"\x53\x48\x8d\x3d....(?:\x67?\xe8....|\xff\x15....)\x89\xc3\xff\xc3\x66*\x64\x48\x8b\x04\x25\x00{4}\x89\x98....\x5b\xc3";
    let mut hits = Vec::new();
    for (b, at) in s.lx_scan(shape, Some(0x40), None) {
        if at == [b] && only_counts(&s.lx_body(b, None)?, counter) { hits.push(b); }
    }
    one(hits, "list_rows_outdate")
}

fn only_counts(ins: &[Ins], counter: (u64, u64, i64)) -> bool {
    ins.len() == 9 && ins[0].mnemonic == "push" && counts(ins) == [counter] && ins[7].mnemonic == "pop" && ins[8].mnemonic == "ret"
}

#[cfg(test)]
mod tests {
    use super::*;

    fn code(lines: &str) -> Vec<Ins> {
        lines.lines().map(|l| {
            let (mnemonic, op_str) = l.trim().split_once(' ').unwrap_or((l.trim(), ""));
            Ins { address: 0, size: 4, mnemonic: mnemonic.into(), op_str: op_str.into() }
        }).collect()
    }

    // Real code of 2.0.101989 with made-up addresses.
    #[test]
    fn the_counter_of_the_app_wide_redraw() {
        let redraw = "mov rbx, rsi\nje 0x90\nlea rdi, [rip + 0x1000]\ncall 0x900\nmov ebp, eax\ninc ebp\nmov rax, qword ptr fs:[0]\nmov r15, rax\nmov dword ptr [rax - 0x6b4], ebp\ncall 0x800\nmov rdi, rbx";
        let small = "push rbx\nlea rdi, [rip + 0x1000]\ncall 0x900\nmov ebx, eax\ninc ebx\nmov rax, qword ptr fs:[0]\nmov dword ptr [rax - 0x6b4], ebx\npop rbx\nret";
        let counter = (0x1004, 0x900, 0x6b4);
        assert_eq!(counts(&code(redraw)), [counter]);
        assert!(only_counts(&code(small), counter));
        assert!(!only_counts(&code(&small.replace("0x6b4", "0x6b8")), counter));    // another counter
        assert!(!only_counts(&code(&small.replace("0x1000", "0x1008")), counter));  // another thread-local
        assert!(!only_counts(&code(&small.replace("inc", "dec")), counter));
        assert!(!only_counts(&code(&small.replace("inc ebx", "inc ecx")), counter));
        assert!(!only_counts(&code(&small.replace("pop rbx", "call 0x800\npop rbx")), counter));    // it does more
        assert!(counts(&code(&redraw.replace("r15, rax", "eax, ebp"))).is_empty());
        assert!(one(counts(&code(&format!("{redraw}\n{redraw}"))), "x").is_ok());    // twice the same counter
        assert!(one(counts(&code(&format!("{redraw}\n{}", redraw.replace("0x6b4", "0x6b8")))), "x").is_err());
    }

    // The same cases as in patcher/tests/test_lx_canary_102113.py.
    #[test]
    fn the_size_of_a_theme_and_its_id() {
        assert_eq!(def_size(&code("movzx eax, bl\nimul rcx, rax, 0xc28\nadd rax, rcx")), Some(0xc28));
        assert_eq!(def_size(&code("movzx eax, bl\nimul rcx, rax, 0xc58\nadd rax, rcx")), Some(0xc58));
        assert_eq!(def_size(&code("imul rcx, rax, 0xc58\nadd rax, 0x60")), None);   // the colour table's
        assert_eq!(def_size(&code("imul rcx, rax, 0x18")), None);
        let setter = "xor edi, edi\ncall 0x900\nmov r15, rax\nadd r15, 0x60\nmovzx ecx, byte ptr [rax + 0xc54]\nmovzx edx, byte ptr [rdi + 0xc50]\ncall 0x700";
        let place = |other: &str, size| def_id(&[code(setter), code(other)], |x| x.op_str == "0x900", size);
        assert_eq!(place(&setter.replace("r15", "r12").replace("ecx", "edx"), 0xc58), Ok(0xc54));
        assert!(place(&setter.replace("0xc54", "0xc55"), 0xc58).is_err());            // they don't agree
        assert!(place(&setter.replace("0x900", "0x800"), 0xc58).is_err());            // not from the built-in themes
        assert!(place(&setter.replace("r15, 0x60", "r15, 0x68"), 0xc58).is_err());    // the colours are somewhere else
        assert!(place(&setter.replace("[rax +", "[r8 +"), 0xc58).is_err());           // read from something else
        let lea = |from: &str| setter.replace("mov r15, rax\nadd r15, 0x60", &format!("lea r13, [{from}]"));
        assert_eq!(place(&lea("rax + 0x60"), 0xc58), Ok(0xc54));
        assert!(place(&lea("rax + 0x68"), 0xc58).is_err());
        assert!(place(&lea("rsp + 0x60"), 0xc58).is_err());
        assert!(place(setter, 0xc28).is_err());                                       // not in the theme
    }

    #[test]
    fn the_getter_of_the_theme_and_not_of_the_windows_themes() {
        // a setter of 2.0.102220: 0x100 gives the windows' themes, 0x200 ManaTheme, 0x300 the built-in one
        let text = "mov rdi, r15\ncall 0x100\ntest rax, rax\nje 0x20\ncmp r12, qword ptr [rax + 0x10]\nmov rsi, qword ptr [rax + 8]\nimul rax, r12, 0xd8\nadd rsi, rax\n\
                    mov rdi, r15\ncall 0x200\ntest rax, rax\nmov qword ptr [rsp + 0xd8], rbp\nje 0x40\nmov rsi, rax\ncall 0x400\nadd rsp, 8\n\
                    mov qword ptr [rsp + 0x1b0], 2\nxor edi, edi\ncall 0x300\nmov r13, rax";
        let place = |text: &str| {
            let mut ins = code(text);
            for (i, x) in ins.iter_mut().enumerate() { x.address = i as u64 * 4; }
            ins
        };
        let ask = |ins: &[Ins], get: &str| or_builtin(ins, |x| x.op_str == get, |x| x.op_str == "0x300");
        let ins = place(text);
        assert!(ask(&ins, "0x200"));
        assert!(!ask(&ins, "0x100"));                                          // nothing there: on to the next getter
        assert!(!ask(&ins, "0x500"));                                          // never called
        assert!(!ask(&place(&text.replace("xor edi, edi", "mov edi, 1")), "0x200"));        // not the default one
        assert!(!ask(&place(&text.replace("call 0x300", "call 0x700")), "0x200"));
        assert!(!ask(&place(&text.replace("je 0x40", "je 0x4000")), "0x200"));              // out of the function
    }

    #[test]
    fn every_setter_must_give_the_same_rebuild() {
        let (redraw, common): (u64, BTreeSet<u64>) = (0x50, [0x10, 0x20, 0x30, 0x50].into());
        let same = vec![vec![0x10, 0x20, 0x30, 0x50], vec![0x99, 0x20, 0x30, 0x50, 0x10]];
        assert_eq!(agreed_rebuild(&[0x1000, 0x2000], &same, redraw, &common), Ok(0x20));
        // the second setter has another call two before the redraw: no pick by setter order
        let differ = vec![vec![0x10, 0x20, 0x30, 0x50], vec![0x20, 0x10, 0x30, 0x50]];
        assert_eq!(agreed_rebuild(&[0x1000, 0x2000], &differ, redraw, &common), Err(Miss::Error(
            "theme_rebuild_derived: setter 0x1000 calls 0x20 two calls before the redraw, setter 0x2000 calls 0x10".into())));
    }
}
