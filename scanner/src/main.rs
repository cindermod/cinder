use cinder_scan::{dis::Dis, image::{self, Elf}};
use sha2::{Digest, Sha256};
use std::fmt::Write;
use std::time::Instant;

// The release binary is static musl, whose allocator takes one lock: there the finder threads
// spend their time waiting on each other's allocations, and 4 threads add CPU rather than speed.
// mimalloc keeps a heap per thread (musl, 4 threads: 1.34 s and 3.7 s of CPU with it). Only
// there: other builds keep the system allocator (Cargo.toml has the same cfg).
#[cfg(all(target_os = "linux", target_env = "musl"))]
#[global_allocator]
static ALLOC: mimalloc::MiMalloc = mimalloc::MiMalloc;

/// `mi_option_purge_delay` in mimalloc.h (15 in both 2.x and the 3.x built here; the Rust
/// bindings do not name it).
#[cfg(all(target_os = "linux", target_env = "musl"))]
const MI_OPTION_PURGE_DELAY: libmimalloc_sys::mi_option_t = 15;

/// Freed memory goes back to the system at once rather than after a delay: peak RSS 700 instead
/// of 905 MiB at 4 threads, and no slower (the scan frees large index buffers as it builds them).
/// Set only if the option there has its default (10 ms in 2.x, 1000 in 3.x), so another mimalloc
/// cannot get a different option changed.
#[cfg(all(target_os = "linux", target_env = "musl"))]
fn purge_at_once() {
    unsafe {
        if matches!(libmimalloc_sys::mi_option_get(MI_OPTION_PURGE_DELAY), 10 | 1000) {
            libmimalloc_sys::mi_option_set(MI_OPTION_PURGE_DELAY, 0);
        }
    }
}

/// (peak resident, private now) memory of this process in MiB. Windows counts the peak working set,
/// mapped pages of the scanned file included, and the memory committed.
#[cfg(windows)]
fn memory_mib() -> (u64, u64) {
    #[repr(C)]
    #[derive(Default)]
    struct Counters { cb: u32, faults: u32, peak: usize, now: usize, pools: [usize; 4], committed: usize, peak_committed: usize }
    #[link(name = "kernel32")]
    extern "system" {
        fn GetCurrentProcess() -> *mut std::ffi::c_void;
        fn K32GetProcessMemoryInfo(process: *mut std::ffi::c_void, counters: *mut Counters, cb: u32) -> i32;
    }
    let size = std::mem::size_of::<Counters>() as u32;
    let mut c = Counters { cb: size, ..Default::default() };
    // SAFETY: PROCESS_MEMORY_COUNTERS, with its size; the pseudo handle needs no closing.
    if unsafe { K32GetProcessMemoryInfo(GetCurrentProcess(), &mut c, size) } == 0 { return (0, 0); }
    (c.peak as u64 >> 20, c.committed as u64 >> 20)
}

#[cfg(not(windows))]
fn memory_mib() -> (u64, u64) { (status_kib("VmHWM") / 1024, status_kib("RssAnon") / 1024) }

fn status_kib(key: &str) -> u64 {
    std::fs::read_to_string("/proc/self/status").unwrap_or_default().lines()
        .find(|l| l.starts_with(key)).and_then(|l| l.split_whitespace().nth(1)).and_then(|v| v.parse().ok()).unwrap_or(0)
}

fn hex(h: impl AsRef<[u8]>) -> String { h.as_ref().iter().map(|b| format!("{b:02x}")).collect() }

/// `dump-index <binary> <needles...>`: digests of every index, to diff against
/// patcher/tests/dump_index.py's output for the same binary.
fn dump_index(path: &str, needles: &[String]) -> Result<(), Box<dyn std::error::Error>> {
    let t = Instant::now();
    let img = image::open(path, cinder_scan::finders::scan_threads(None)?)?;
    let t_open = t.elapsed().as_secs_f64();
    let mut out = serde_json::Map::new();
    let (b, e) = img.funcs()?;
    let mut h = Sha256::new();
    for (s, x) in b.iter().zip(e) { h.update(format!("{s},{x}\n")); }
    out.insert("funcs".into(), serde_json::json!([b.len(), hex(h.finalize())]));
    let (rt, rs) = img.rip_index();
    let mut h = Sha256::new();
    for (t, s) in rt.iter().zip(rs) { h.update(format!("{t},{s}\n")); }
    out.insert("rip".into(), serde_json::json!([rt.len(), hex(h.finalize())]));
    let g = img.got_calls();
    let mut h = Sha256::new();
    for i in 0..g.sites.len() { h.update(format!("{},{},{}\n", g.sites[i], g.targets[i], g.ops[i])); }
    out.insert("got".into(), serde_json::json!([g.sites.len(), hex(h.finalize())]));
    let mut strings = serde_json::Map::new();
    for n in needles { strings.insert(n.clone(), serde_json::json!(img.strings(n))); }
    out.insert("strings".into(), strings.into());
    // Every 500th function, disassembled whole.
    let dis = Dis::new();
    let (mut h, mut n, mut text) = (Sha256::new(), 0usize, String::new());
    for i in (0..b.len()).step_by(500) {
        for x in dis.disasm(&*img, b[i] as u64, e[i] as u64)? {
            text.clear();
            writeln!(text, "{:x} {} {} {}", x.address, x.size, x.mnemonic, x.op_str).unwrap();
            h.update(&text);
            n += 1;
        }
    }
    out.insert("disasm".into(), serde_json::json!([n, hex(h.finalize())]));
    out.insert("seconds".into(), serde_json::json!({"open": t_open, "total": t.elapsed().as_secs_f64()}));
    out.insert("rss_mib".into(), serde_json::json!({
        "peak": memory_mib().0, "anon": status_kib("RssAnon") / 1024, "file": status_kib("RssFile") / 1024}));
    println!("{}", serde_json::to_string_pretty(&out)?);
    Ok(())
}

fn sha256_file(path: &str) -> std::io::Result<String> {
    use std::io::Read;
    let (mut f, mut h, mut buf) = (std::fs::File::open(path)?, Sha256::new(), vec![0u8; 1 << 20]);
    loop { let n = f.read(&mut buf)?; if n == 0 { break; } h.update(&buf[..n]); }
    Ok(hex(h.finalize()))
}

/// `scan <binary> [--only a,b,...] [--out map.json] [--errors errors.json] [--progress] [--sha256 HEX]`: the
/// symbol map as patcher/linux.py writes vp-symbols.json ({"version", "symbols", "fields"},
/// indent 2), plus "fallbacks" when a symbol was not found by its own finder: {name: {"by": "anchor",
/// "why": what its finder said}}. "version" is linux-<the sha256's first 12 digits>, osx-x64-<...> for an Intel Mac
/// build and win-x64-<...> for a Windows one. --progress (needs --out) prints one JSON line per event on stdout:
/// {"names": [...]} first, then {"look": [i, n, name]} as each symbol's finder starts and
/// {"hit": [name, rva]} as one finds its symbol, for linux.py's progress_text.ScanReport. Finders
/// run grouped, not in `names` order: i counts the looks (0, 1, ... n-1, for "i+1 of n"), and
/// hits come as finders end, after their look.
/// --threads N: how many threads the scan uses, all told, 1 to 256 (default $CINDER_SCAN_THREADS,
/// held to the same range, else the usable CPUs, at most 16; finders::threads). The finder chains
/// and the sweeps and par_maps inside them share that budget rather than each starting N. The
/// output is the same for any N; 1 uses least memory. --profile: index, finder and regex times
/// on stderr.
fn scan(args: &[String]) -> Result<(), Box<dyn std::error::Error>> {
    let path = &args[0];
    let (mut only, mut out, mut errs, mut progress, mut given_sha) = (None, None, None, false, None::<String>);
    let (mut profile, mut threads_flag) = (false, None::<String>);
    let mut i = 1;
    while i < args.len() {
        if args[i] == "--progress" { progress = true; i += 1; continue; }
        if args[i] == "--profile" { profile = true; i += 1; continue; }
        let v = args.get(i + 1).cloned().ok_or("missing value")?;
        match args[i].as_str() {
            "--only" => only = Some(v.split(',').map(str::to_string).collect::<Vec<_>>()),
            "--out" => out = Some(v),
            "--errors" => errs = Some(v),
            // the binary's sha256 when the caller already has it (linux.py keeps it cached)
            "--sha256" => given_sha = Some(v.to_ascii_lowercase()),
            // how many threads the scan uses (1 to 256; default: the CPUs this process may use, at most 16)
            "--threads" => threads_flag = Some(v),
            a => return Err(format!("unknown option {a}").into()),
        }
        i += 2;
    }
    if progress && out.is_none() { return Err("--progress needs --out".into()); }
    let threads = cinder_scan::finders::scan_threads(threads_flag.as_deref())?;
    let t = Instant::now();
    // The file's own hash (the mapping has the relocations applied), as linux.py names the build:
    // given, or read on a thread of its own while the finders run.
    let given_sha = given_sha.filter(|h| h.len() == 64 && h.bytes().all(|c| c.is_ascii_hexdigit()));
    let hasher = (given_sha.is_none() && threads > 1).then(|| { let p = path.clone(); std::thread::spawn(move || sha256_file(&p)) });
    let img = image::open(path, threads)?;
    let t_open = t.elapsed().as_secs_f64();
    let emit = |v: serde_json::Value| { if progress { println!("{v}"); } };
    let names: Vec<&str> = cinder_scan::finders::registry(&*img).symbols.iter().map(|s| s.0)
        .filter(|n| only.as_ref().is_none_or(|o| o.iter().any(|x| x == n))).collect();
    emit(serde_json::json!({"names": names}));
    let found = cinder_scan::finders::scan(&*img, only.as_deref(), profile, &mut |p| match p {
        cinder_scan::finders::Progress::Look(i, n, name) => emit(serde_json::json!({"look": [i, n, name]})),
        cinder_scan::finders::Progress::Hit(name, rva) => emit(serde_json::json!({"hit": [name, rva]})),
    });
    let t_scan = t.elapsed().as_secs_f64();
    let sha = match (given_sha, hasher) {
        (Some(h), _) => h,
        (None, Some(t)) => t.join().map_err(|_| "hashing the binary failed")??,
        (None, None) => sha256_file(path)?,
    };
    let mut map = cinder_scan::check::map(img.system(), &found.symbols, &found.fields, &sha);
    if !found.fallbacks.is_empty() {
        let by: serde_json::Map<_, _> = found.fallbacks.iter().map(|(n, f)| (n.clone(), serde_json::json!({"by": f.by, "why": f.why}))).collect();
        map["fallbacks"] = by.into();
    }
    let text = serde_json::to_string_pretty(&map)?;
    match out { Some(p) => std::fs::write(p, text)?, None => println!("{text}") }
    let errors: Vec<_> = found.errors.iter().map(|(n, m)| serde_json::json!([n, m])).collect();
    if let Some(p) = errs { std::fs::write(p, serde_json::to_string_pretty(&errors)?)?; }
    if profile {
        // Each line: start and length in seconds from the start of the scan (indexes: before it).
        let mut all: Vec<(String, f64, f64)> = found.times.clone();
        let sum: f64 = all.iter().map(|x| x.2).sum();
        all.sort_by(|a, b| b.2.total_cmp(&a.2));
        eprintln!("cinder-scan profile: open {t_open:.3} s, scan {t_scan:.3} s wall, {sum:.3} s in finders and indexes");
        for (n, at, d) in all.iter().take(40) {
            let at = if *at < 0.0 { "   before".to_string() } else { format!("at {at:6.3}") };
            eprintln!("  {d:7.3} s  {at}  {:5.1}%  {n}", 100.0 * d / sum);
        }
        let st = cinder_scan::finders::util::SCAN_STATS.lock().unwrap_or_else(|e| e.into_inner()).clone();
        let (re, tot): (f64, f64) = st.iter().fold((0.0, 0.0), |a, x| (a.0 + x.1, a.1 + x.2));
        eprintln!("  lx_scan: {} scans of .text, {re:.3} s in the regex, {tot:.3} s in all", st.len());
        for (p, r, t, n) in &st { eprintln!("    {r:6.3} s regex {t:6.3} s all {n:7} hits  {}", &p[..p.len().min(60)]); }
    }
    let (peak, private) = memory_mib();
    eprintln!("cinder-scan: {} symbols, {} fields, {} errors; scan {t_scan:.2} s, total {:.2} s, peak RSS {peak} MiB, {private} MiB private at exit",
        found.symbols.len(), found.fields.len(), found.errors.len(), t.elapsed().as_secs_f64());
    Ok(())
}

/// The time and peak memory of a command, on stderr.
fn stats(what: &str, t: Instant) {
    eprintln!("cinder-scan: {what} {:.2} s, peak RSS {} MiB", t.elapsed().as_secs_f64(), memory_mib().0);
}

/// Options and positional arguments: `flags` take no value, every other `--x` takes one.
fn options(args: &[String], flags: &[&str], valued: &[&str]) -> Result<(Vec<String>, Vec<(String, String)>), String> {
    let (mut pos, mut opts, mut i) = (Vec::new(), Vec::new(), 0);
    while i < args.len() {
        let a = &args[i];
        if flags.contains(&a.as_str()) { opts.push((a.clone(), String::new())); i += 1; continue; }
        if valued.contains(&a.as_str()) {
            let v = args.get(i + 1).ok_or_else(|| format!("{a} needs a value"))?;
            opts.push((a.clone(), v.clone()));
            i += 2;
            continue;
        }
        if a.starts_with("--") { return Err(format!("unknown option {a}")); }
        pos.push(a.clone());
        i += 1;
    }
    Ok((pos, opts))
}

fn opt<'o>(opts: &'o [(String, String)], name: &str) -> Option<&'o str> {
    opts.iter().rev().find(|o| o.0 == name).map(|o| o.1.as_str())
}

/// `check <binary> [--json] [--baseline map.json] [--out map.json] [--threads N] [--only a,b]`:
/// every symbol and field the scan looks for, one report (check.rs). Exit 0: every required
/// symbol found; 1: one is missing; 2: not checked (bad arguments, binary or baseline).
fn check(args: &[String]) -> Result<i32, Box<dyn std::error::Error>> {
    use cinder_scan::check::{Report, Scanned};
    let (pos, opts) = options(args, &["--json"], &["--baseline", "--out", "--threads", "--only"])?;
    let [path] = pos.as_slice() else { return Err("check takes one binary".into()) };
    // the baseline first: a bad one fails before the scan, not after it
    let baseline = match opt(&opts, "--baseline") {
        Some(p) => {
            let text = std::fs::read_to_string(p).map_err(|e| format!("{p}: {e}"))?;
            Some((p.to_string(), serde_json::from_str::<serde_json::Value>(&text).map_err(|e| format!("{p}: {e}"))?))
        }
        None => None,
    };
    let only: Option<Vec<String>> = opt(&opts, "--only").map(|v| v.split(',').map(str::to_string).collect());
    if let Some(o) = &only {
        if let Some(n) = o.iter().find(|n| !cinder_scan::finders::SYMBOLS.iter().any(|s| s.0 == n.as_str())) {
            return Err(format!("--only: no symbol {n}").into());
        }
    }
    let threads = cinder_scan::finders::scan_threads(opt(&opts, "--threads"))?;
    let t = Instant::now();
    let hasher = (threads > 1).then(|| { let p = path.clone(); std::thread::spawn(move || sha256_file(&p)) });
    let img = Elf::open(path, threads)?;
    let found = cinder_scan::finders::scan(&img, only.as_deref(), false, &mut |_| {});
    let sha = match hasher { Some(h) => h.join().map_err(|_| "hashing the binary failed")??, None => sha256_file(path)? };
    let looked: Vec<&str> = cinder_scan::finders::SYMBOLS.iter().map(|s| s.0)
        .filter(|n| only.as_ref().is_none_or(|o| o.iter().any(|x| x == n))).collect();
    let mut report = Report::scanned(path, img.system, &sha, &Scanned {
        looked: &looked, symbols: &found.symbols, errors: &found.errors, absent: &found.absent, fields: &found.fields,
    });
    if let Some((p, map)) = &baseline { report.diff(p, map)?; }
    if let Some(p) = opt(&opts, "--out") {
        std::fs::write(p, serde_json::to_string_pretty(&cinder_scan::check::map(img.system, &found.symbols, &found.fields, &sha))?)?;
    }
    if opt(&opts, "--json").is_some() { println!("{}", serde_json::to_string_pretty(&report.json())?); } else { print!("{}", report.human()); }
    stats("check", t);
    Ok(report.exit_code())
}

/// `strings|refs|callers|dis <binary> ...`: the reverse-engineering queries (query.rs).
fn query(cmd: &str, args: &[String]) -> Result<(), Box<dyn std::error::Error>> {
    use cinder_scan::query::{parse_addr, Query};
    let (pos, opts) = options(args, &["--func"], &["--len", "--depth", "--limit", "--threads"])?;
    let Some((path, rest)) = pos.split_first() else { return Err(format!("{cmd} needs a binary").into()) };
    let num = |name: &str, default: u64| -> Result<u64, String> { opt(&opts, name).map_or(Ok(default), parse_addr) };
    let t = Instant::now();
    let img = Elf::open(path, cinder_scan::finders::scan_threads(opt(&opts, "--threads"))?)?;
    let q = Query::new(&img);
    let one_addr = || -> Result<u64, String> {
        match rest { [a] => parse_addr(a), _ => Err(format!("{cmd} takes one address")) }
    };
    let out = match cmd {
        "strings" if !rest.is_empty() => q.strings(rest, num("--limit", 20)? as usize),
        "strings" => return Err("strings needs the text to look for".into()),
        "refs" => q.refs(one_addr()?)?,
        "callers" => q.callers(one_addr()?, num("--depth", 1)?.max(1) as usize, num("--limit", 200)? as usize)?,
        "dis" => {
            if opts.iter().any(|o| o.0 == "--func") && opt(&opts, "--len").is_some() { return Err("dis: --len or --func, not both".into()); }
            q.dis(one_addr()?, num("--len", 0x40)?, opts.iter().any(|o| o.0 == "--func"))?
        }
        _ => unreachable!(),
    };
    print!("{out}");
    stats(cmd, t);
    Ok(())
}

const USAGE: &str = "\
usage: cinder-scan scan <phoenix binary> [--only a,b] [--out map.json] [--errors errors.json] [--progress] [--sha256 HEX] [--threads N] [--profile]
       cinder-scan check <phoenix binary> [--json] [--baseline map.json] [--out map.json] [--threads N] [--only a,b]
       cinder-scan strings <phoenix binary> <text>... [--limit N]
       cinder-scan refs <phoenix binary> <addr>
       cinder-scan callers <phoenix binary> <func addr> [--depth N] [--limit N]
       cinder-scan dis <phoenix binary> <addr> [--len N | --func]
       cinder-scan dump-index <phoenix binary> [strings...]
<phoenix binary>: a Linux build (x86-64 ELF), or an Intel Mac one (x86-64 Mach-O, or a fat file's x86_64 slice).
  scan and dump-index also read a Windows x64 one (Discord.exe: not every symbol yet); patcher/check.py checks those.
scan: write the symbol map (vp-symbols.json).
check: every symbol and field, grouped as patcher/cinder_symbols.py declares them, one report (text,
  or --json); --baseline: what moved, appeared or vanished since an earlier map; --out: also write the
  map. Exit 0: every required symbol found, 1: one is missing, 2: not checked. An Intel Mac build is
  held to what Linux requires (the finders are the same), so it exits 1 today.
strings, refs, callers, dis: where a string is and the code using it; what refers to an address (lea/mov,
  calls, jumps, pointers); who calls a function (--depth levels up); the code at an address (--len bytes,
  default 0x40, or --func: the whole function). Addresses: 0x-prefixed hex, or decimal.
--threads N: 1 to 256 threads (default: $CINDER_SCAN_THREADS, also 1 to 256, else the usable CPUs, at most 16)";

fn main() {
    #[cfg(all(target_os = "linux", target_env = "musl"))]
    purge_at_once();
    let args: Vec<String> = std::env::args().collect();
    let r = match args.get(1).map(String::as_str) {
        Some("dump-index") if args.len() >= 3 => dump_index(&args[2], &args[3..]),
        Some("scan") if args.len() >= 3 => scan(&args[2..]),
        Some("check") if args.len() >= 3 => match check(&args[2..]) {
            Ok(code) => std::process::exit(code),
            Err(e) => { eprintln!("cinder-scan: {e}"); std::process::exit(cinder_scan::check::EXIT_ERROR) }
        },
        Some(c @ ("strings" | "refs" | "callers" | "dis")) if args.len() >= 3 => query(c, &args[2..]),
        _ => {
            eprintln!("{USAGE}");
            std::process::exit(2)
        }
    };
    if let Err(e) = r { eprintln!("cinder-scan: {e}"); std::process::exit(1) }
}
