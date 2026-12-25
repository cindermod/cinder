#!/bin/bash
# The Linux test machine: a bubblewrap sandbox with a network namespace of its own that has nothing but
# loopback, a made-up user, an empty home and none of this machine's files but /usr and /etc.
#   enter.sh --phoenix DIR --tree DIR --run DIR [--cache DIR] -- COMMAND...
# DIR of --tree: a checkout. --run: a new folder; everything the run writes ends up there (home/, out/). linux.mjs puts
# libcinder.so and cinder-scan in its built/.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
phoenix='' tree='' run='' cache=''
while [ $# -gt 0 ]; do
    case $1 in
        --phoenix) phoenix=$2; shift 2 ;; --tree) tree=$2; shift 2 ;; --run) run=$2; shift 2 ;; --cache) cache=$2; shift 2 ;;
        --) shift; break ;;
        *) echo "unknown option $1" >&2; exit 2 ;;
    esac
done
[ -x "$phoenix/bin/discord-phoenix" ] && [ -d "$tree/runtime" ] && [ -n "$run" ] && [ $# -gt 0 ] || { sed -n 2,7p "$0" >&2; exit 2; }
replay=$(cd "$here/../.." && pwd)
mkdir -p "$run/home" "$run/out" "${cache:=$run/cache}"
built=()
[ -d "$run/built" ] && built=(--ro-bind "$run/built/libcinder.so" /opt/cinder/runtime/out/libcinder.so --ro-bind "$run/built/cinder-scan" /opt/cinder-scan --setenv CINDER_SCAN /opt/cinder-scan)
mkdir -m 700 -p "$run/xdg"
printf 'root:x:0:0::/root:/bin/sh\ntester:x:%s:%s::/home/tester:/bin/bash\n' "$(id -u)" "$(id -g)" > "$run/passwd"
printf 'root:x:0:\ntester:x:%s:\n' "$(id -g)" > "$run/group"
printf '127.0.0.1 localhost cinder-replay\n' > "$run/hosts"
# Files of /etc that say which machine this is
printf 'cinder-replay\n' > "$run/hostname"
printf '%032d\n' 1 > "$run/machine-id"
own=()
for f in hostname machine-id; do [ -e "/etc/$f" ] && own+=(--ro-bind "$run/$f" "/etc/$f"); done
# The system's list of CAs, which libcurl in the client reads (it knows no variable for it): run.mjs writes the run's own CA into it
: > "$run/ca.pem"
for f in $(readlink -f /etc/ssl/certs/ca-certificates.crt /etc/pki/tls/certs/ca-bundle.crt /etc/ssl/cert.pem /etc/ssl/ca-bundle.pem | sort -u); do
    case $f in /etc/*) [ -f "$f" ] && own+=(--bind "$run/ca.pem" "$f") ;; esac
done
# The lock (seal.mjs) looks for this file, for the machine's name and for a network.
printf '{ "purpose": "cinder replay, disposable", "machine": "cinder-replay" }\n' > "$run/disposable.json"
fonts=()
[ -d /var/cache/fontconfig ] && fonts=(--ro-bind /var/cache/fontconfig /var/cache/fontconfig)
exec bwrap --unshare-all --die-with-parent --new-session --hostname cinder-replay \
    --ro-bind /usr /usr --symlink usr/bin /bin --symlink usr/sbin /sbin --symlink usr/lib /lib --symlink usr/lib64 /lib64 \
    --ro-bind /etc /etc --ro-bind "$run/passwd" /etc/passwd --ro-bind "$run/group" /etc/group --ro-bind "$run/hosts" /etc/hosts "${own[@]}" \
    --proc /proc --dev /dev --tmpfs /dev/shm --tmpfs /tmp --tmpfs /var --tmpfs /run "${fonts[@]}" \
    --ro-bind "$run/disposable.json" /run/cinder-replay.json --bind "$run/xdg" /run/xdg --bind "$run/ca.pem" /run/ca.pem \
    --bind "$run/home" /home/tester --bind "$run/out" /out --bind "$cache" /cache \
    --ro-bind "$phoenix" /opt/phoenix --ro-bind "$tree" /opt/cinder --ro-bind "$replay" /opt/replay \
    --clearenv --setenv HOME /home/tester --setenv USER tester --setenv LOGNAME tester --setenv SHELL /bin/sh \
    --setenv PATH /home/tester/.local/bin:/usr/bin:/bin --setenv LANG C.UTF-8 --setenv TZ UTC --setenv XDG_RUNTIME_DIR /run/xdg \
    --setenv XDG_SESSION_TYPE x11 --setenv GSETTINGS_BACKEND memory --setenv VK_ICD_FILENAMES /usr/share/vulkan/icd.d/lvp_icd.json --setenv VK_DRIVER_FILES /usr/share/vulkan/icd.d/lvp_icd.json \
    "${built[@]}" \
    --chdir /home/tester -- "$@"
