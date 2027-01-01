// The Rust side of test/seh_rust_test.cpp: a real panic, and what Rust's std thinks of the thread afterwards.
use std::panic::catch_unwind;

struct Counted<'a>(&'a mut i32);
impl Drop for Counted<'_> {
    fn drop(&mut self) {
        *self.0 += 1;
    }
}

#[no_mangle]
pub extern "C" fn quiet() {
    std::panic::set_hook(Box::new(|_| {}));
}

#[no_mangle]
pub extern "C-unwind" fn panics(dropped: &mut i32, depth: i32) -> i32 {
    let c = Counted(dropped);
    if depth > 0 {
        return panics(c.0, depth - 1) + 1;
    }
    panic!("made up {}", *c.0);
}

#[no_mangle]
pub extern "C" fn is_panicking() -> bool {
    std::thread::panicking()
}

/// Rust catches one of its own (this also links the function under test into the library).
#[no_mangle]
pub extern "C" fn catches() -> bool {
    catch_unwind(|| {
        let mut n = 0;
        panics(&mut n, 2)
    })
    .is_err()
}

/// A mutex locked while a stopped panic still counted would be poisoned.
#[no_mangle]
pub extern "C" fn lock_is_poisoned() -> bool {
    let m = std::sync::Mutex::new(0);
    *m.lock().unwrap() += 1;
    m.is_poisoned()
}
