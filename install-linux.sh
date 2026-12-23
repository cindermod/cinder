#!/bin/sh
# Cinder for Linux: checks what the build needs, builds the runtime and installs it for this user.
# Run it again (or `cinder --update`) to update. Options go to `patcher/linux.py --install`:
#   ./install-linux.sh                         install (self-contained, in ~/.local/share/cinder)
#   ./install-linux.sh --phoenix ~/Applications/discord-phoenix
#   ./install-linux.sh --dev                   load the checkout's build directly (for development)
# Uninstall: cinder --uninstall (keeps settings) or cinder --purge.
set -eu
cd "$(dirname "$0")"

say() { printf 'cinder: %s\n' "$*" >&2; }

# Package names per package manager for: compiler, node, npm, python, cargo (the scanner), git: the
# names of patcher/linux.py PKGS (patcher/tests/test_pkg_hints.py compares them; this script runs before
# any Python). No cargo on apt: Debian and Ubuntu LTS ship a Rust older than the scanner needs (rustup).
pkgs_for() {
    if command -v apt-get >/dev/null 2>&1; then echo "sudo apt install g++ nodejs npm python3 git"
    elif command -v pacman >/dev/null 2>&1; then echo "sudo pacman -S --needed gcc nodejs npm python rust git"
    elif command -v dnf >/dev/null 2>&1; then echo "sudo dnf install gcc-c++ nodejs npm python3 cargo git"
    elif command -v zypper >/dev/null 2>&1; then echo "sudo zypper install gcc-c++ nodejs npm python3 cargo git"
    else echo ""; fi
}

[ "$(uname -m)" = x86_64 ] || { say "Cinder needs Discord for Linux on x86-64. This computer uses $(uname -m)."; exit 1; }

missing=""
command -v g++ >/dev/null 2>&1 || command -v c++ >/dev/null 2>&1 || missing="$missing g++"
command -v gcc >/dev/null 2>&1 || missing="$missing gcc"
command -v node >/dev/null 2>&1 || missing="$missing node"
command -v npm >/dev/null 2>&1 || missing="$missing npm"
command -v python3 >/dev/null 2>&1 || missing="$missing python3"
command -v git >/dev/null 2>&1 || missing="$missing git"
command -v cargo >/dev/null 2>&1 || missing="$missing cargo"
if command -v python3 >/dev/null 2>&1; then
    python3 -c 'import sys; sys.exit(sys.version_info < (3, 9))' || missing="$missing python3>=3.9"
fi
if [ -n "$missing" ]; then
    say "To build Cinder, install$missing."
    hint=$(pkgs_for)
    [ -n "$hint" ] && say "Run $hint" || say "Use your distribution's package manager to install them."
    case "$missing $hint" in
        *cargo*"apt install"*) say "Also install Rust 1.85 or newer from https://rustup.rs if apt provides an older version." ;;
    esac
    exit 1
fi
if command -v node >/dev/null 2>&1; then
    major=$(node -p 'process.versions.node.split(".")[0]')
    [ "$major" -ge 18 ] || { say "Building Cinder plugins requires Node.js 18 or newer. You have Node.js $major."; exit 1; }
fi
# The scanner (scanner/Cargo.toml rust-version). Older distributions ship an older Rust: rustup has a current one.
rust=$(rustc --version 2>/dev/null | awk '{ split($2, v, "."); print v[1] "." v[2], (v[1] > 1 || (v[1] == 1 && v[2] >= 85)) }')
case $rust in
    *" 1") ;;
    *) say "Cinder's scanner needs Rust 1.85 or newer. Update Rust ${rust% *} at https://rustup.rs"; exit 1 ;;
esac

# Without Discord there is nothing to install into: said now, not after the minutes the build takes.
python3 patcher/linux.py --find-phoenix "$@" >/dev/null

# Third-party sources (MinHook, QuickJS, JSON) are git submodules.
if [ ! -f runtime/third_party/quickjs/quickjs.c ]; then
    if [ -e .git ]; then
        say "Downloading the libraries Cinder needs to build (Git submodules)"
        git submodule update --init --recursive
    else
        say "The libraries in runtime/third_party are missing. Clone the Cinder repository with --recursive and try again."
        exit 1
    fi
fi

say "Building Cinder, which lets you use plugins in Discord"
JOBS=${JOBS:-$(nproc 2>/dev/null || echo 2)} sh runtime/build.sh

say "Building the scanner that checks your version of Discord"
cargo build --release --locked --manifest-path scanner/Cargo.toml

# The installed copy goes without the debug information (over ten times smaller); runtime/out keeps it, and --dev
# loads that one. A sanitizer build needs it for its reports.
keep=${CINDER_SANITIZE:-}
for arg in "$@"; do if [ "$arg" = --dev ]; then keep=1; fi; done
if [ -z "$keep" ] && sh runtime/tools/strip_lib.sh runtime/out/libcinder.so runtime/out/stripped/libcinder.so; then
    set -- --runtime runtime/out/stripped/libcinder.so "$@"
fi

say "Installing Cinder for your Linux user account"
python3 patcher/linux.py --install "$@"
