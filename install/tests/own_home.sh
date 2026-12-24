# Sourced by the shell tests that run the installer, the launcher or an uninstall, before anything else:
#   . "$here/own_home.sh"; own_home DIR || exit 2     ...     own_home_end || fail=$((fail + 1))
# The person who runs them can have Cinder installed. own_home gives this shell, and every program it starts, a
# home in DIR, no other XDG folder and no desktop to show a message on, and takes the person's own folders off
# PATH: the ones in the home folder, and any with a Cinder in it. own_home_end says whether that Cinder is still
# the same. A decoy is always there too, first in the PATH this starts from, so a way to it shows on every PC.
# tools/testguard.py does this for the Python tests.

# What the tests start that a person can have in the home folder only: linked in DIR. testguard.py has the same list.
own_tools="node npm npx python3 python brotli unzip zstd curl wget openssl git ssh-keygen cc gcc c++ g++ clang clang++ cargo rustc flock pwsh powershell"

own_is_cinder() { [ -f "$1" ] && grep -qF 'linux.py --install' "$1" 2>/dev/null; }

own_home() {
   # (Git Bash: only dry runs there, and Cinder has no `cinder` command on Windows)
   case $(uname -s) in MINGW* | MSYS* | CYGWIN*) return 0 ;; esac
   mkdir -p "$1/home" "$1/runtime" "$1/bin" "$1/decoy" && chmod 700 "$1/runtime" || return 1
   own_dir=$(cd "$1" && pwd -P) || return 1
   # The home folder by HOME, and by the system's list of users: a caller can have set HOME already.
   own_a=$(cd "${HOME:-/}" 2>/dev/null && pwd -P) own_b=$(id -un 2>/dev/null)
   case $own_b in '' | *[!A-Za-z0-9._-]*) own_b= ;; *) own_b=$(eval "cd ~$own_b" 2>/dev/null && eval "cd ~$own_b" && pwd -P) ;; esac
   # packages installed for this user only are found through the home folder: keep that place
   own_base=${PYTHONUSERBASE:-$(python3 -m site --user-base 2>/dev/null)}
   : >"$own_dir/theirs"
   printf '#!/bin/sh\n# Written by `linux.py --install`. A decoy: own_home.sh.\necho "$*" >>"$0.started"\n' >"$own_dir/decoy/cinder"
   chmod 755 "$own_dir/decoy/cinder"
   PATH=$own_dir/decoy:$PATH
   own_path='' own_n=0 own_rest=$PATH:
   for own_f in "$own_a/.local/bin/cinder" "$own_b/.local/bin/cinder"; do own_is_cinder "$own_f" && cksum "$own_f" >>"$own_dir/theirs"; done
   while [ -n "$own_rest" ]; do
      own_f=${own_rest%%:*} own_rest=${own_rest#*:}
      case $own_f in /*) [ -d "$own_f" ] || continue ;; *) continue ;; esac
      own_real=$(cd "$own_f" 2>/dev/null && pwd -P) || continue
      own_at_home='' own_cinder=''
      for own_h in "$own_a" "$own_b"; do
         case $own_h in '' | /) continue ;; esac
         case $own_real/ in "$own_h"/*) own_at_home=1 ;; esac
      done
      own_is_cinder "$own_f/cinder" && { own_cinder=1; cksum "$own_f/cinder" >>"$own_dir/theirs"; }
      if [ -z "$own_cinder" ] && { [ -z "$own_at_home" ] || [ -f "$own_real/../pyvenv.cfg" ]; }; then
         own_path=$own_path:$own_f; continue
      fi
      own_n=$((own_n + 1)); mkdir -p "$own_dir/bin/$own_n" || return 1
      if [ -n "$own_at_home" ]; then
         for own_t in $own_tools; do
            [ -f "$own_f/$own_t" ] && [ -x "$own_f/$own_t" ] && ln -s "$own_f/$own_t" "$own_dir/bin/$own_n/$own_t"
         done
      else
         for own_t in "$own_f"/*; do
            [ "${own_t##*/}" != cinder ] && [ -f "$own_t" ] && [ -x "$own_t" ] && ln -s "$own_t" "$own_dir/bin/$own_n/${own_t##*/}"
         done
      fi
      own_path=$own_path:$own_dir/bin/$own_n
   done
   for own_t in $(env | sed -n 's/^\(XDG_[A-Za-z0-9_]*\)=.*/\1/p'); do unset "$own_t"; done
   unset CINDER_DATA_DIR CINDER_PHOENIX CINDER_SCAN CINDER_INSTALLER DBUS_SESSION_BUS_ADDRESS DISPLAY WAYLAND_DISPLAY
   PATH=${own_path#:}
   if own_is_cinder "$(command -v cinder)"; then echo "own_home.sh: $(command -v cinder) can still be reached" >&2; return 1; fi
   HOME=$own_dir/home XDG_RUNTIME_DIR=$own_dir/runtime
   export PATH HOME XDG_RUNTIME_DIR
   [ -z "$own_base" ] || export PYTHONUSERBASE="$own_base"
   return 0
}

own_home_end() {
   [ -n "${own_dir:-}" ] || return 0
   own_bad=0
   if [ -e "$own_dir/decoy/cinder.started" ]; then printf 'FAIL  a test started a `cinder` it found: %s\n' "$own_dir/decoy/cinder"; own_bad=1; fi
   while read -r own_sum own_size own_f; do
      [ "$(cksum "$own_f" 2>/dev/null)" = "$own_sum $own_size $own_f" ] && continue
      printf 'FAIL  the Cinder installed here was changed or removed during the tests: %s\n' "$own_f"; own_bad=1
   done <"$own_dir/theirs"
   return "$own_bad"
}
