//! `cinder-scan check`: one report on a Phoenix build, every symbol found or missing (grouped as
//! patcher/cinder_symbols.py groups them, required or optional as it declares them) and every
//! field, optionally against an earlier symbol map. patcher/check.py prints the same report, in
//! the same text and JSON, for the Windows and macOS builds (from the Python finders): the two
//! must stay in step (docs/discord-updates.md, "Checking a build", has the format).
//!
//! The exit code: 0 when every required symbol is found, 1 when one is missing, 2 when the build
//! could not be checked (see `EXIT_*`).
use crate::decls;
use serde_json::{json, Map, Value};
use std::fmt::Write;

/// Every required symbol found.
pub const EXIT_OK: i32 = 0;
/// A required symbol missing.
pub const EXIT_MISSING: i32 = 1;
/// Not checked: a usage error, a binary that cannot be read, a bad baseline.
pub const EXIT_ERROR: i32 = 2;

/// The JSON report's `schema`. Raise it when a key changes meaning or goes away (new keys do not).
pub const SCHEMA: &str = "cinder-check/1";

/// The title of the group for symbols a registry looks for that cinder_symbols does not declare.
/// Each counts as required (fail closed, as phxpatch.OPTIONAL_SYMBOLS does).
pub const UNDECLARED: &str = "Not declared in cinder_symbols";

#[derive(Clone, Debug, PartialEq)]
pub struct Row {
    pub name: String,
    pub required: bool,
    /// (rva, head) when found.
    pub found: Option<(u64, String)>,
    /// Why it is missing (None when found).
    pub why: Option<String>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Group { pub title: String, pub heading: String, pub rows: Vec<Row> }

#[derive(Clone, Debug, PartialEq)]
pub struct Report {
    pub binary: String,
    /// "elf", "pe" or "macho".
    pub format: String,
    /// "linux", "windows" or "mac".
    pub platform: String,
    pub version: String,
    pub sha256: String,
    pub groups: Vec<Group>,
    pub fields: Vec<(String, i64)>,
    /// (name, why): a field (or "fields", a group of them) not found.
    pub field_errors: Vec<(String, String)>,
    /// (name, why): what the finders noted besides a symbol's own miss.
    pub notes: Vec<(String, String)>,
    pub baseline: Option<Diff>,
}

/// The report against an earlier map: symbols compared by rva, fields by value.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Diff {
    pub path: String,
    pub version: String,
    pub unchanged: usize,
    /// (name, baseline rva, rva)
    pub moved: Vec<(String, u64, u64)>,
    pub appeared: Vec<(String, u64)>,
    /// (name, baseline rva, required)
    pub vanished: Vec<(String, u64, bool)>,
    pub fields_unchanged: usize,
    /// (name, baseline value, value)
    pub fields_changed: Vec<(String, i64, i64)>,
    pub fields_appeared: Vec<(String, i64)>,
    pub fields_vanished: Vec<(String, i64)>,
}

/// What a scan gave, for `Report::new`.
pub struct Scanned<'a> {
    /// Every symbol looked for, in the registry's order.
    pub looked: &'a [&'a str],
    /// (name, rva, head) of each found.
    pub symbols: &'a [(String, u64, String)],
    /// (name, why): the finders' errors and notes (`finders::Found::errors`).
    pub errors: &'a [(String, String)],
    /// (name, why): symbols this build does not have (`finders::Found::absent`).
    pub absent: &'a [(String, String)],
    pub fields: &'a [(String, i64)],
}

impl Report {
    /// The report on a file `Elf::open` read; `system` is that image's ("linux", or "osx-x64" for an
    /// Intel Mac build). Groups and required come from `decls` (cinder_symbols' Linux ones: the same
    /// finders run on both), in its order; a symbol looked for and not declared goes last, as required.
    pub fn scanned(binary: &str, system: &str, sha256: &str, s: &Scanned) -> Report {
        let decl: Vec<(&str, usize, bool)> = decls::LINUX.to_vec();
        let groups: Vec<(&str, &str)> = decls::GROUPS.to_vec();
        let (format, platform) = if system == "linux" { ("elf", "linux") } else { ("macho", "mac") };
        Report::new(binary, format, platform, &version(system, sha256), sha256, &groups, &decl, s)
    }

    /// `decl`: (name, group index in `groups`, required), in declaration order.
    pub fn new(binary: &str, format: &str, platform: &str, version: &str, sha256: &str,
               groups: &[(&str, &str)], decl: &[(&str, usize, bool)], s: &Scanned) -> Report {
        let found = |n: &str| s.symbols.iter().find(|x| x.0 == n).map(|x| (x.1, x.2.clone()));
        let missing_why = |n: &str| {
            s.errors.iter().chain(s.absent).find(|e| e.0 == n).map(|e| e.1.clone())
                .unwrap_or_else(|| "not found".into())
        };
        let row = |n: &str, required: bool| {
            let f = found(n);
            let why = if f.is_some() { None } else { Some(missing_why(n)) };
            Row { name: n.to_string(), required, found: f, why }
        };
        let mut out: Vec<Group> = groups.iter().map(|(t, h)| Group { title: t.to_string(), heading: h.to_string(), rows: Vec::new() }).collect();
        for (n, g, req) in decl {
            if s.looked.contains(n) { out[*g].rows.push(row(n, *req)); }
        }
        let undeclared: Vec<Row> = s.looked.iter().filter(|n| !decl.iter().any(|d| d.0 == **n)).map(|n| row(n, true)).collect();
        if !undeclared.is_empty() {
            out.push(Group { title: UNDECLARED.into(), heading: UNDECLARED.into(), rows: undeclared });
        }
        out.retain(|g| !g.rows.is_empty());
        // An error is the symbol's own reason when that symbol is missing; "fields" ones are field
        // errors; the rest (a note on a symbol found, or on no symbol) are notes.
        let is_missing = |n: &str| out.iter().flat_map(|g| &g.rows).any(|r| r.name == n && r.found.is_none());
        let (mut field_errors, mut notes) = (Vec::new(), Vec::new());
        let mut used = Vec::new();
        for (n, m) in s.errors {
            if is_missing(n) && !used.contains(&n) { used.push(n); continue; }
            if n == "fields" { field_errors.push((n.clone(), m.clone())); } else { notes.push((n.clone(), m.clone())); }
        }
        Report {
            binary: binary.into(), format: format.into(), platform: platform.into(), version: version.into(),
            sha256: sha256.into(), groups: out, fields: s.fields.to_vec(), field_errors, notes, baseline: None,
        }
    }

    pub fn rows(&self) -> impl Iterator<Item = &Row> { self.groups.iter().flat_map(|g| &g.rows) }

    /// (required, required found, optional, optional found)
    pub fn counts(&self) -> (usize, usize, usize, usize) {
        let mut c = (0, 0, 0, 0);
        for r in self.rows() {
            if r.required { c.0 += 1; c.1 += r.found.is_some() as usize; } else { c.2 += 1; c.3 += r.found.is_some() as usize; }
        }
        c
    }

    pub fn ok(&self) -> bool { let c = self.counts(); c.0 == c.1 }

    pub fn exit_code(&self) -> i32 { if self.ok() { EXIT_OK } else { EXIT_MISSING } }

    /// `N of M required found, K optional missing`: the report's last line.
    pub fn summary(&self) -> String {
        let (req, req_found, opt, opt_found) = self.counts();
        format!("{req_found} of {req} required found, {} optional missing", opt - opt_found)
    }

    /// Compares with an earlier symbol map (vp-symbols.json: {"version", "symbols": {name:
    /// {"rva", "head"}}, "fields": {name: value}}).
    pub fn diff(&mut self, path: &str, map: &Value) -> Result<(), String> {
        let syms = map.get("symbols").and_then(Value::as_object).ok_or_else(|| format!("{path}: no \"symbols\" object: not a symbol map"))?;
        let mut old = Vec::new();
        for (n, v) in syms {
            let rva = v.get("rva").and_then(Value::as_u64).ok_or_else(|| format!("{path}: symbol {n} has no rva"))?;
            old.push((n.clone(), rva));
        }
        let mut old_fields = Vec::new();
        if let Some(f) = map.get("fields").and_then(Value::as_object) {
            for (n, v) in f {
                old_fields.push((n.clone(), v.as_i64().ok_or_else(|| format!("{path}: field {n} is not a whole number"))?));
            }
        }
        let mut d = Diff { path: path.into(), version: map.get("version").and_then(Value::as_str).unwrap_or("").into(), ..Diff::default() };
        let now: Vec<(&str, u64, bool)> = self.rows().filter_map(|r| r.found.as_ref().map(|f| (r.name.as_str(), f.0, r.required))).collect();
        for (n, rva, _) in &now {
            match old.iter().find(|o| o.0 == *n) {
                Some(o) if o.1 == *rva => d.unchanged += 1,
                Some(o) => d.moved.push((n.to_string(), o.1, *rva)),
                None => d.appeared.push((n.to_string(), *rva)),
            }
        }
        for (n, rva) in &old {
            if !now.iter().any(|x| x.0 == n) {
                let required = self.rows().find(|r| &r.name == n).is_some_and(|r| r.required);
                d.vanished.push((n.clone(), *rva, required));
            }
        }
        for (n, v) in &self.fields {
            match old_fields.iter().find(|o| &o.0 == n) {
                Some(o) if o.1 == *v => d.fields_unchanged += 1,
                Some(o) => d.fields_changed.push((n.clone(), o.1, *v)),
                None => d.fields_appeared.push((n.clone(), *v)),
            }
        }
        for (n, v) in &old_fields {
            if !self.fields.iter().any(|f| &f.0 == n) { d.fields_vanished.push((n.clone(), *v)); }
        }
        self.baseline = Some(d);
        Ok(())
    }

    /// The text report (stdout).
    pub fn human(&self) -> String {
        let mut o = String::new();
        let w = &mut o;
        let _ = writeln!(w, "check: {}", self.binary);
        let _ = writeln!(w, "{} {}, {}, sha256 {}", self.platform, self.format, self.version, self.sha256);
        for g in &self.groups {
            let n = g.rows.iter().filter(|r| r.found.is_some()).count();
            let _ = writeln!(w, "\n{} ({n} of {} found)", g.title, g.rows.len());
            for r in &g.rows {
                let req = if r.required { "required" } else { "optional" };
                match (&r.found, &r.why) {
                    (Some((rva, _)), _) => { let _ = writeln!(w, "  found    {rva:#010x}  {req}  {}", r.name); }
                    (None, why) => {
                        let st = if r.required { "MISSING" } else { "missing" };
                        let _ = writeln!(w, "  {st:<8} {:<10}  {req}  {}: {}", "-", r.name, why.as_deref().unwrap_or("not found"));
                    }
                }
            }
        }
        let _ = writeln!(w, "\nFields ({})", self.fields.len());
        for (n, v) in &self.fields { let _ = writeln!(w, "  {n} = {}", hex(*v)); }
        if !self.field_errors.is_empty() {
            let _ = writeln!(w, "\nField errors ({})", self.field_errors.len());
            for (n, m) in &self.field_errors { let _ = writeln!(w, "  {n}: {m}"); }
        }
        if !self.notes.is_empty() {
            let _ = writeln!(w, "\nNotes ({})", self.notes.len());
            for (n, m) in &self.notes { let _ = writeln!(w, "  {n}: {m}"); }
        }
        if let Some(d) = &self.baseline {
            let _ = writeln!(w, "\nAgainst {} ({}): {} moved, {} appeared, {} vanished, {} unchanged; fields: {} changed, {} appeared, {} vanished, {} unchanged",
                d.path, if d.version.is_empty() { "no version" } else { &d.version }, d.moved.len(), d.appeared.len(), d.vanished.len(), d.unchanged,
                d.fields_changed.len(), d.fields_appeared.len(), d.fields_vanished.len(), d.fields_unchanged);
            for (n, rva) in &d.appeared { let _ = writeln!(w, "  appeared  {n}  {rva:#010x}"); }
            for (n, rva, req) in &d.vanished {
                let _ = writeln!(w, "  vanished  {n}  {rva:#010x}{}", if *req { "  (required)" } else { "" });
            }
            for (n, a, b) in &d.moved { let _ = writeln!(w, "  moved     {n}  {a:#010x} -> {b:#010x}"); }
            for (n, a, b) in &d.fields_changed { let _ = writeln!(w, "  field     {n}  {} -> {}", hex(*a), hex(*b)); }
            for (n, v) in &d.fields_appeared { let _ = writeln!(w, "  field +   {n}  {}", hex(*v)); }
            for (n, v) in &d.fields_vanished { let _ = writeln!(w, "  field -   {n}  {}", hex(*v)); }
        }
        let _ = writeln!(w, "\n{}", self.summary());
        o
    }

    /// The machine report (stdout with --json); the schema is in docs/discord-updates.md.
    pub fn json(&self) -> Value {
        let (req, req_found, opt, opt_found) = self.counts();
        let groups: Vec<Value> = self.groups.iter().map(|g| json!({
            "title": g.title,
            "heading": g.heading,
            "symbols": g.rows.iter().map(|r| json!({
                "name": r.name,
                "required": r.required,
                "found": r.found.is_some(),
                "rva": r.found.as_ref().map(|f| f.0),
                "head": r.found.as_ref().map(|f| f.1.clone()),
                "why": r.why,
            })).collect::<Vec<_>>(),
        })).collect();
        let mut fields = Map::new();
        for (n, v) in &self.fields { fields.insert(n.clone(), json!(v)); }
        let pairs = |v: &[(String, String)]| v.iter().map(|(n, m)| json!({"name": n, "why": m})).collect::<Vec<_>>();
        let baseline = self.baseline.as_ref().map(|d| json!({
            "path": d.path,
            "version": d.version,
            "symbols": {
                "unchanged": d.unchanged,
                "moved": d.moved.iter().map(|(n, a, b)| json!({"name": n, "from": a, "to": b})).collect::<Vec<_>>(),
                "appeared": d.appeared.iter().map(|(n, a)| json!({"name": n, "rva": a})).collect::<Vec<_>>(),
                "vanished": d.vanished.iter().map(|(n, a, r)| json!({"name": n, "rva": a, "required": r})).collect::<Vec<_>>(),
            },
            "fields": {
                "unchanged": d.fields_unchanged,
                "changed": d.fields_changed.iter().map(|(n, a, b)| json!({"name": n, "from": a, "to": b})).collect::<Vec<_>>(),
                "appeared": d.fields_appeared.iter().map(|(n, v)| json!({"name": n, "value": v})).collect::<Vec<_>>(),
                "vanished": d.fields_vanished.iter().map(|(n, v)| json!({"name": n, "value": v})).collect::<Vec<_>>(),
            },
        }));
        json!({
            "schema": SCHEMA,
            "binary": self.binary,
            "format": self.format,
            "platform": self.platform,
            "version": self.version,
            "sha256": self.sha256,
            "ok": self.ok(),
            "summary": {
                "required": req, "required_found": req_found,
                "optional": opt, "optional_found": opt_found, "optional_missing": opt - opt_found,
                "fields": self.fields.len(), "field_errors": self.field_errors.len(),
                "text": self.summary(),
            },
            "groups": groups,
            "fields": fields,
            "field_errors": pairs(&self.field_errors),
            "notes": pairs(&self.notes),
            "baseline": baseline,
        })
    }
}

/// Python's `hex(n)`: "0x1f", "-0x8".
pub fn hex(v: i64) -> String {
    if v < 0 { format!("-{:#x}", v.unsigned_abs()) } else { format!("{v:#x}") }
}

/// What a map or report calls the build: linux-<the sha256's first 12 digits>, osx-x64-<...>.
fn version(system: &str, sha256: &str) -> String { format!("{system}-{}", &sha256[..12.min(sha256.len())]) }

/// The symbol map `scan` writes (vp-symbols.json, patcher/linux.py's layout); `system` is the image's.
pub fn map(system: &str, symbols: &[(String, u64, String)], fields: &[(String, i64)], sha256: &str) -> Value {
    let mut syms = Map::new();
    for (n, rva, head) in symbols { syms.insert(n.clone(), json!({"rva": rva, "head": head})); }
    let mut f = Map::new();
    for (n, v) in fields { f.insert(n.clone(), json!(v)); }
    json!({"version": version(system, sha256), "symbols": syms, "fields": f})
}

#[cfg(test)]
mod tests {
    use super::*;

    const GROUPS: &[(&str, &str)] = &[("Startup", "Startup: needed"), ("Pages", "Pages: settings (x.cpp)")];
    const DECL: &[(&str, usize, bool)] = &[("a", 0, true), ("b", 0, false), ("c", 1, false), ("d", 1, true)];

    fn report(found: &[&str], errors: &[(&str, &str)], absent: &[(&str, &str)], looked: &[&str]) -> Report {
        let symbols: Vec<(String, u64, String)> = found.iter().enumerate()
            .map(|(i, n)| (n.to_string(), 0x1000 * (i as u64 + 1), "55".into())).collect();
        let own = |v: &[(&str, &str)]| v.iter().map(|(a, b)| (a.to_string(), b.to_string())).collect::<Vec<_>>();
        let (errors, absent) = (own(errors), own(absent));
        let fields = vec![("x_off".to_string(), 0x28), ("neg".to_string(), -8)];
        Report::new("bin", "elf", "linux", "linux-0123456789ab", "0123456789abcdef", GROUPS, DECL,
                    &Scanned { looked, symbols: &symbols, errors: &errors, absent: &absent, fields: &fields })
    }

    #[test]
    fn the_build_is_named_by_its_own_system() {
        let s = Scanned { looked: &[], symbols: &[], errors: &[], absent: &[], fields: &[] };
        for (system, format, platform) in [("linux", "elf", "linux"), ("osx-x64", "macho", "mac")] {
            let name = format!("{system}-0123456789ab");
            let r = Report::scanned("bin", system, "0123456789abcdef", &s);
            assert_eq!((r.format.as_str(), r.platform.as_str(), &r.version), (format, platform, &name));
            assert_eq!(map(system, &[], &[], "0123456789abcdef")["version"], json!(name));
        }
    }

    #[test]
    fn all_required_found_exits_0() {
        let r = report(&["a", "d", "c"], &[("b", "no b here")], &[], &["a", "b", "c", "d"]);
        assert_eq!(r.counts(), (2, 2, 2, 1));
        assert!(r.ok());
        assert_eq!(r.exit_code(), EXIT_OK);
        assert_eq!(r.summary(), "2 of 2 required found, 1 optional missing");
        let b = &r.groups[0].rows[1];
        assert_eq!((b.found.clone(), b.why.as_deref()), (None, Some("no b here")));
    }

    #[test]
    fn a_required_miss_exits_1_and_is_named() {
        let r = report(&["a", "b", "c"], &[("d", "d: expected 1, found 0")], &[], &["a", "b", "c", "d"]);
        assert_eq!(r.exit_code(), EXIT_MISSING);
        assert_eq!(r.summary(), "1 of 2 required found, 0 optional missing");
        let text = r.human();
        assert!(text.contains("  MISSING  -           required  d: d: expected 1, found 0\n"), "{text}");
        assert!(text.ends_with("\n1 of 2 required found, 0 optional missing\n"), "{text}");
        assert_eq!(r.json()["ok"], json!(false));
        assert_eq!(r.json()["groups"][1]["symbols"][1], json!({"name": "d", "required": true, "found": false, "rva": null, "head": null, "why": "d: expected 1, found 0"}));
    }

    #[test]
    fn the_text_report_is_grouped_and_ordered_by_declaration() {
        let r = report(&["c", "a"], &[("fields", "no viewport")], &[("b", "no branch 2")], &["a", "b", "c", "d"]);
        assert_eq!(r.human(), "\
check: bin
linux elf, linux-0123456789ab, sha256 0123456789abcdef

Startup (1 of 2 found)
  found    0x00002000  required  a
  missing  -           optional  b: no branch 2

Pages (1 of 2 found)
  found    0x00001000  optional  c
  MISSING  -           required  d: not found

Fields (2)
  x_off = 0x28
  neg = -0x8

Field errors (1)
  fields: no viewport

1 of 2 required found, 1 optional missing
");
    }

    #[test]
    fn only_what_was_looked_for_is_listed_and_undeclared_is_required() {
        let r = report(&["a"], &[], &[], &["a", "zz"]);
        let names: Vec<_> = r.rows().map(|x| (x.name.as_str(), x.required)).collect();
        assert_eq!(names, [("a", true), ("zz", true)]);
        assert_eq!(r.groups.last().unwrap().title, UNDECLARED);
        assert_eq!(r.exit_code(), EXIT_MISSING);
    }

    #[test]
    fn a_note_on_a_found_symbol_is_a_note() {
        let r = report(&["a", "b", "c", "d"], &[("a", "tie, kept the first"), ("misc", "x")], &[], &["a", "b", "c", "d"]);
        assert_eq!(r.notes, [("a".to_string(), "tie, kept the first".to_string()), ("misc".to_string(), "x".to_string())]);
        assert!(r.rows().all(|x| x.why.is_none()));
    }

    #[test]
    fn the_baseline_diff_names_what_moved_appeared_and_vanished() {
        let mut r = report(&["a", "c", "d"], &[], &[], &["a", "b", "c", "d"]);
        // a: 0x1000 (unchanged), c: 0x2000 (moved), d: 0x3000 (appeared), b vanished
        let base = json!({"version": "linux-old", "symbols": {
            "a": {"rva": 0x1000, "head": "55"}, "c": {"rva": 0x2500, "head": "55"}, "b": {"rva": 0x4000, "head": "55"}},
            "fields": {"x_off": 0x20, "gone": 1, "neg": -8}});
        r.diff("old.json", &base).unwrap();
        let d = r.baseline.clone().unwrap();
        assert_eq!(d.unchanged, 1);
        assert_eq!(d.moved, [("c".to_string(), 0x2500, 0x2000)]);
        assert_eq!(d.appeared, [("d".to_string(), 0x3000)]);
        assert_eq!(d.vanished, [("b".to_string(), 0x4000, false)]);
        assert_eq!((d.fields_unchanged, d.fields_changed.clone()), (1, vec![("x_off".to_string(), 0x20, 0x28)]));
        assert_eq!(d.fields_vanished, [("gone".to_string(), 1)]);
        let text = r.human();
        assert!(text.contains("\nAgainst old.json (linux-old): 1 moved, 1 appeared, 1 vanished, 1 unchanged; fields: 1 changed, 0 appeared, 1 vanished, 1 unchanged\n"), "{text}");
        assert!(text.contains("\n  appeared  d  0x00003000\n  vanished  b  0x00004000\n  moved     c  0x00002500 -> 0x00002000\n  field     x_off  0x20 -> 0x28\n  field -   gone  0x1\n"), "{text}");
        let j = r.json();
        assert_eq!(j["baseline"]["symbols"]["moved"], json!([{"name": "c", "from": 0x2500, "to": 0x2000}]));
        assert_eq!(j["baseline"]["symbols"]["vanished"], json!([{"name": "b", "rva": 0x4000, "required": false}]));
    }

    #[test]
    fn the_same_map_as_baseline_is_all_unchanged() {
        let mut r = report(&["a", "b", "c", "d"], &[], &[], &["a", "b", "c", "d"]);
        let base = map("linux", &r.rows().map(|x| (x.name.clone(), x.found.clone().unwrap().0, "55".to_string())).collect::<Vec<_>>(), &r.fields, "0123456789abcdef");
        r.diff("same.json", &base).unwrap();
        let d = r.baseline.unwrap();
        assert_eq!((d.unchanged, d.fields_unchanged), (4, 2));
        assert!(d.moved.is_empty() && d.appeared.is_empty() && d.vanished.is_empty() && d.fields_changed.is_empty());
    }

    #[test]
    fn a_baseline_that_is_not_a_map_is_an_error() {
        let mut r = report(&["a"], &[], &[], &["a"]);
        assert!(r.diff("x.json", &json!({"symbols": [1, 2]})).unwrap_err().contains("not a symbol map"));
        assert!(r.diff("x.json", &json!({"symbols": {"a": {"head": "55"}}})).unwrap_err().contains("has no rva"));
        assert!(r.diff("x.json", &serde_json::Value::Null).unwrap_err().contains("not a symbol map"));
        assert!(r.diff("x.json", &json!([])).unwrap_err().contains("not a symbol map"));
    }

    #[test]
    fn the_json_report_has_the_documented_keys() {
        let j = report(&["a", "d"], &[], &[], &["a", "b", "c", "d"]).json();
        let keys: Vec<&str> = j.as_object().unwrap().keys().map(String::as_str).collect();
        assert_eq!(keys, ["schema", "binary", "format", "platform", "version", "sha256", "ok", "summary", "groups", "fields", "field_errors", "notes", "baseline"]);
        assert_eq!(j["schema"], SCHEMA);
        assert_eq!(j["summary"], json!({"required": 2, "required_found": 2, "optional": 2, "optional_found": 0, "optional_missing": 2,
            "fields": 2, "field_errors": 0, "text": "2 of 2 required found, 2 optional missing"}));
        assert_eq!(j["fields"], json!({"x_off": 40, "neg": -8}));
    }

    /// decls.rs (generated from cinder_symbols) and the finders name the same symbols, each once.
    #[test]
    fn the_declarations_match_the_finders() {
        let mut d: Vec<&str> = decls::LINUX.iter().map(|x| x.0).collect();
        let mut f: Vec<&str> = crate::finders::SYMBOLS.iter().map(|x| x.0).collect();
        d.sort();
        f.sort();
        assert_eq!(d, f, "regenerate src/decls.rs (python3 scanner/gen_decls.py) or fix finders::SYMBOLS");
        assert!(decls::LINUX.iter().all(|x| x.1 < decls::GROUPS.len()));
    }
}
