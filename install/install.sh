#!/bin/sh
# Cinder installer for Linux and macOS (plugins for Discord's native desktop app, "Phoenix").
#
#   curl -fsSL https://cinder.inimi.dev/dl/linux/install.sh | sh
#   curl -fsSL https://cinder.inimi.dev/dl/linux/install.sh | sh -s -- --update
#   curl -fsSL https://cinder.inimi.dev/dl/linux/install.sh | sh -s -- --uninstall
#
# On macOS the address is https://cinder.inimi.dev/dl/install.sh. It is the same script: each system's
# releases come from its own address, whichever of the two the script came from.
#
# Options (sh install.sh --help lists them all):
#   --update            install the newest Cinder release (and the tested Phoenix, if this script
#                       downloaded Phoenix) without questions, except whether to close an open Discord
#   --repair            reinstall the current release; with --mode, switch modes
#   --uninstall         remove Cinder and put back everything it changed (--purge: also settings,
#                       --keep-phoenix: keep a Phoenix this script downloaded; also when an
#                       install moves to another Phoenix)
#   --check-update      is the Discord build installed (or about to be) supported by a Cinder release?
#                       If not, ask: pause Cinder, skip the Discord update, or uninstall
#   --mode replace|alongside   opening "Discord" opens Cinder (replace), or Cinder is a separate app
#                       next to stock Discord (alongside). Without it Linux keeps the last install's
#                       mode, else takes alongside when a regular Discord app is installed and replace
#                       when not. macOS asks (replace is the default)
#   --links on|off      Linux: do discord:// links open in Discord with Cinder? Replace takes them; next to
#                       another Discord they stay with it unless you say on (the installer asks, default no)
#   --phoenix PATH      use this Phoenix install
#   --channel stable|ptb|canary   offer Discord's latest Phoenix build of this channel
#   --dir DIR           where a downloaded Phoenix goes (Linux; default ~/.local/opt/cinder-phoenix;
#                       macOS always uses ~/Applications, where Cinder.app looks)
#   --yes               no questions, take the defaults
#   --verbose           show every command
#   --dry-run           show what would happen, change nothing (it still downloads Cinder and, if needed,
#                       Discord's app, to check them: into a temp folder, and says so first)
#   --window            Linux: the install in windows (zenity) instead of a terminal: the question,
#                       a progress window and the result. The cinder-setup package's menu entry runs it
#
# Everything comes from one place, CINDER_BASE_URL (manifest.txt, the release files, this script),
# over HTTPS only, and every file is checked against the SHA-256 the manifest lists. Phoenix comes
# from Discord's own servers (only https://*.dl2.discordapp.net/distro/phoenix/ and
# https://dl.discordapp.net/distro/phoenix/), checked the same way.
#
# The whole script is one function called on the last line, so a download cut short never runs.

release_key='ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIGR3fBcGomojMv7a2b5QLU2OqN/Wy/uyVFGzxLqHKjYN'
CINDER_DEFAULT_BASE=https://cinder.inimi.dev/dl/linux
[ "$(uname -s)" != Darwin ] || CINDER_DEFAULT_BASE=https://cinder.inimi.dev/dl
CINDER_BASE_URL=${CINDER_BASE_URL:-$CINDER_DEFAULT_BASE}
# For testing only: CINDER_ALLOW_LOCAL=1 lets a real install take CINDER_BASE_URL as a local folder
# (or file:///folder) with a release in it, e.g. from install/make_manifest.py. Every file is still
# checked against that folder's manifest. Such a base is never saved in install.conf.
# 1: offer to download Phoenix from Discord's servers when none is installed (or with --channel).
DOWNLOAD_PHOENIX_ALLOWED=1
DISCORD_API=https://discord.com/api/updates/distributions/phoenix/manifests/latest
CHECK_NET_SECS=10   # what a launcher's --check-update may spend on the network before Discord starts

main() {
   set -u
   set +f   # (bash takes noglob from an exported SHELLOPTS: every folder would look empty)
   umask 022
   run_args="$*"

   # ------------------------------------------------------------------ options
   action=install mode='' phoenix_arg='' channel='' dir_arg='' yes='' verbose='' dry_run='' purge='' keep_phoenix='' gui='' win='' links=''
   while [ $# -gt 0 ]; do
      case $1 in
         --mode | --links | --phoenix | --channel | --dir)
            case ${2:-} in '' | -*) option_needs "$1"; return 2 ;; esac ;;
         --mode= | --links= | --phoenix= | --channel= | --dir=) option_needs "${1%=}"; return 2 ;;
      esac
      case $1 in
         --update) action=update ;;
         --repair) action=repair ;;
         --uninstall) action=uninstall ;;
         --check-update) action=check ;;
         --mode) mode=$2; shift ;;
         --mode=*) mode=${1#--mode=} ;;
         --links) links=$2; shift ;;
         --links=*) links=${1#--links=} ;;
         --phoenix) phoenix_arg=$2; shift ;;
         --phoenix=*) phoenix_arg=${1#--phoenix=} ;;
         --channel) channel=$2; shift ;;
         --channel=*) channel=${1#--channel=} ;;
         --dir) dir_arg=$2; shift ;;
         --dir=*) dir_arg=${1#--dir=} ;;
         --yes | -y) yes=1 ;;
         --verbose | -v) verbose=1 ;;
         --dry-run) dry_run=1 ;;
         --purge) purge=1 ;;
         --keep-phoenix) keep_phoenix=1 ;;
         --gui) gui=1 yes=1 ;;
         --window) win=1 gui=1 yes=1 ;;
         --no-color) NO_COLOR=1 ;;
         -h | --help) usage; return 0 ;;
         *) printf 'Unknown option %s (see --help)\n' "$1" >&2; return 2 ;;
      esac
      shift
   done
   case $mode in '' | replace | alongside) ;; *) die "--mode is replace or alongside, not '$mode'" ;; esac
   case $links in '' | on | off) ;; *) die "--links is on or off, not '$links'" ;; esac
   case $channel in '' | stable | ptb | canary) ;; *) die "--channel is stable, ptb or canary, not '$channel'" ;; esac

   # (what this_installer says again: the answers that were given on the command line)
   given="${mode:+ --mode $mode}${links:+ --links $links}"
   [ -z "$yes" ] || [ -n "$gui" ] || given="$given --yes"

   refuse_sudo
   ui_setup
   work=$(mktemp -d "${TMPDIR:-/tmp}/cinder-install.XXXXXX") || die "could not make a temp folder"
   trap 'cleanup' EXIT
   trap 'cleanup 130; exit 130' INT TERM
   trap 'cleanup 129; exit 129' HUP   # (the terminal was closed)
   log=$work/install.log
   : >"$log"

   detect_system
   [ -z "$links" ] || [ "$os" = linux ] || die "--links is for Linux"
   case $action in
      install | repair | update) do_install ;;
      uninstall) do_uninstall || exit 1; package_note ;;
      check) do_check_update ;;
   esac
}

option_needs() {
   case $1 in
      --mode) on_what="replace or alongside" ;;
      --links) on_what="on or off" ;;
      --channel) on_what="stable, ptb or canary" ;;
      *) on_what="a folder" ;;
   esac
   printf '%s needs %s (see --help)\n' "$1" "$on_what" >&2
}

usage() {
   cat <<EOF
Cinder installer (Linux and macOS) for Discord plugins

  sh install.sh [options]      install Cinder

What else it can do:
  --update             install the newest Cinder, and a newer Discord if Cinder
                       downloaded yours. No questions, except whether to close
                       an open Discord
  --repair             install Cinder again; with --mode it switches modes
  --check-update       check if Cinder supports your version of Discord, and
                       ask what to do if not
  --uninstall          remove Cinder and put back what it changed. Your settings
                       stay
    --purge            remove your settings, themes and own plugins too
    --keep-phoenix     keep the Discord app that Cinder downloaded

How to install:
  --mode replace       Discord's menu entry and the \`discord\` command open
                       Discord with Cinder. On macOS this applies to the Dock,
                       links and login item
  --mode alongside     open Cinder separately and keep your usual Discord
                       shortcuts
                       Without --mode: macOS asks; Linux takes alongside when a
                       regular Discord app is installed and replace otherwise; a
                       reinstall keeps what you had
  --links on|off       Linux: open discord:// links in Discord with Cinder.
                       Without it: yes with replace; alongside asks, default no
  --phoenix PATH       use the Discord in this folder. Without it Linux asks
                       before it uses one that it found
  --channel stable|ptb|canary
                       offer Discord's newest app of this channel
  --dir DIR            Linux: the folder for a downloaded Discord app (default
                       ~/.local/opt/cinder-phoenix)

How it runs:
  --yes, -y            no questions, take the defaults
  --verbose, -v        show every command
  --dry-run            show what would happen and change nothing (it still
                       downloads what it needs, to check it)
  --window             use the Linux graphical installer (zenity) without a
                       terminal
  --gui                ask in windows instead of the terminal, and take the
                       defaults for the rest
  --no-color           no colors
  --help, -h           show this

For testing, set before the command:
  CINDER_BASE_URL      where releases come from (now: $CINDER_BASE_URL)
  CINDER_ALLOW_LOCAL=1 CINDER_BASE_URL may be a local release folder
EOF
}

# ===================================================================== terminal UI

ui_setup() {
   tty_out='' tty_in='' color='' unicode='' folds=''
   [ -t 1 ] && [ "${TERM:-dumb}" != dumb ] && tty_out=1
   # Recording the screen in tests (install/tests/record.py): draw as on a terminal.
   [ -n "${CINDER_TEST_TTY:-}" ] && [ -n "$dry_run" ] && tty_out=1 unicode=1
   if [ -z "$yes" ] && (exec 3<>/dev/tty) 2>/dev/null; then tty_in=1; fi
   # Tests (install/tests/run_sh.sh): take the defaults, also when a developer runs them in a terminal.
   [ -n "${CINDER_TEST_NO_TTY:-}" ] && [ -n "$dry_run" ] && tty_in=
   [ -n "$tty_out" ] && [ -z "${NO_COLOR:-}" ] && color=1
   case "${LC_ALL:-${LC_CTYPE:-${LANG:-}}}" in *UTF-8* | *utf8* | *UTF8* | *utf-8*) unicode=1 ;; esac
   if [ "$(uname -s 2>/dev/null)" = Darwin ]; then unicode=1; else folds=$tty_out; fi
   if [ -n "$color" ]; then
      esc=$(printf '\033')
      c_reset="${esc}[0m" c_bold="${esc}[1m" c_dim="${esc}[2m" c_ember="${esc}[38;5;208m" c_flame="${esc}[38;5;214m"
      c_ok="${esc}[38;5;71m" c_bad="${esc}[38;5;167m" c_warn="${esc}[38;5;179m" c_sel="${esc}[1;38;5;208m"
   else
      c_reset='' c_bold='' c_dim='' c_ember='' c_flame='' c_ok='' c_bad='' c_warn='' c_sel=''
   fi
   if [ -n "$unicode" ]; then
      g_ok='✓' g_bad='✗' g_wait='○' g_skip='–' g_arrow='❯' g_dot='•' g_full='━' g_empty='─'
      g_spin='⠋ ⠙ ⠹ ⠸ ⠼ ⠴ ⠦ ⠧ ⠇ ⠏'
      b_tl='╭' b_tr='╮' b_bl='╰' b_br='╯' b_h='─' b_v='│'
   else
      g_ok='+' g_bad='x' g_wait='.' g_skip='-' g_arrow='>' g_dot='*' g_full='#' g_empty='-'
      # shellcheck disable=SC1003  # the last frame is a backslash
      g_spin='| / - \'
      b_tl='+' b_tr='+' b_bl='+' b_br='+' b_h='-' b_v='|'
   fi
   steps=0 plan_drawn='' plan_extra=0 scan_on='' prog_watch=''
}

cleanup() {
   cleanup_rc=${1:-$?}
   [ -n "${tty_saved:-}" ] && stty "$tty_saved" </dev/tty 2>/dev/null
   [ -n "${tty_out:-}" ] && printf '\033[?25h'
   # --window: a window still up (an error or a signal ended the run)
   [ -n "${win_pid:-}" ] && kill "$win_pid" 2>/dev/null
   [ -n "${win_wait_pid:-}" ] && kill "$win_wait_pid" 2>/dev/null
   [ -n "${cu_say:-}" ] && kill "$cu_say" 2>/dev/null
   # A step still running (Ctrl-C, or a kill): it runs in the background, where a script's jobs
   # ignore SIGINT, so it would go on installing (and its download, unpack or linux.py with it).
   if [ -n "${step_pid:-}" ]; then
      kill_tree "$step_pid"
      wait "$step_pid" 2>/dev/null
      step_pid=
   fi
   if [ "$cleanup_rc" = 130 ]; then   # (Ctrl+C. After an error die has said it)
      cl_note=$(unfinished_note)
      [ -n "$cl_note" ] || cl_note=$(part_note)
      [ -z "$cl_note" ] || printf '\n\n%s\n' "$(folded "$cl_note")" >&2
   fi
   [ -z "${gp_part:-}" ] || [ -s "$gp_part" ] || rm -f "$gp_part"
   unfinished= gp_part=
   # A Phoenix download or unpack the run stopped in the middle of (get_phoenix)
   [ -n "${pick_version:-}" ] && phoenix_leftovers
   remove_brotli_venv
   reopen_discord   # (closed for a run that then stopped)
   if [ -n "${work:-}" ] && [ -d "$work" ]; then
      keep_run_log "$cleanup_rc"
      rm -rf "$work"
   fi
   work=
}

# kill_tree PID: PID and every process under it (stopped first, so it starts no new one meanwhile).
# Without pgrep only PID itself.
kill_tree() {
   kill -STOP "$1" 2>/dev/null || return 0
   for kt_c in $(pgrep -P "$1" 2>/dev/null); do kill_tree "$kt_c"; done
   kill "$1" 2>/dev/null
   kill -CONT "$1" 2>/dev/null
   return 0
}

# The log on stdin without what nobody should share when they ask for help: what follows the site in an address, the
# user's name in a path, and ids. The same as clean_log in patcher/buildinfo.py, for lines of this script. LC_ALL=C: a
# byte that isn't UTF-8 must not stop it.
# Linux: the user's own home folder first, as it is: anywhere, and with a space in its name, which the rules for all others can't know.
clean_log() {
   set --
   if [ "${os:-}" != macos ]; then
      for cl_home in "$(cd "${HOME:-/}" 2>/dev/null && pwd -P)" "${HOME:-}"; do
         while case $cl_home in *?/) ;; *) false ;; esac; do cl_home=${cl_home%/}; done
         case $cl_home in / | [!/]* | '' | *'
'*) continue ;; esac
         cl_near=''
         case $cl_home in */home/*) case ${cl_home##*/home/} in */*) ;; *) cl_near=${cl_home%/*}/ ;; esac ;; esac
         cl_near=$(printf '%s\n' "$cl_near" | LC_ALL=C sed 's/[&\!]/\\&/g')
         cl_home=$(printf '%s\n' "$cl_home" | LC_ALL=C sed 's/[][\.*^$+?(){}|!]/\\&/g')
         # (twice: the character after one can be the first of the next)
         set -- "$@" -e "s!$cl_home([^0-9A-Za-z_]|\$)!$cl_near~\\1!g" -e "s!$cl_home([^0-9A-Za-z_]|\$)!$cl_near~\\1!g"
      done
   fi
   LC_ALL=C sed -E "$@" -e 's!([A-Za-z0-9+.-][A-Za-z0-9]:(\\*/){2})([^[:space:]/?#"<>`\\]*@)?([A-Za-z0-9_.-]*(:[0-9]+)?)[^[:space:]"<>`]*!\1\4!g' \
      -e 's!([A-Za-z0-9+.-][A-Za-z0-9]%(25)*3[Aa](%(25)*2[Ff]){2})[^[:space:]"<>`]*!\1!g' \
      -e 's!((:|[/\\][A-Za-z])[/\\]+[Uu][Ss][Ee][Rr][Ss][/\\]+|\\[/\\]*[Uu][Ss][Ee][Rr][Ss][/\\]+|/[/\\]*[Uu][Ss][Ee][Rr][Ss]\\[/\\]*)[^\\/:"<>|]+!\1~!g' \
      -e 's!(/+Users/+|/+home/+)[^\\/:"<>|[:space:]]+!\1~!g' -e 's!(^|[^0-9.]|[^0-9][.])([1-9][0-9]{15,})!\1:id!g'
}

# Colour codes are for a terminal only.
no_colours() { LC_ALL=C sed "s/$(printf '\033')\[[0-9;]*m//g"; }

# People can put anything where a log is expected: a link to another file, a second name of one (a hard link), a folder.
# A shell can't look at a file and write to the same one, so it never writes to a log at all: it makes a new file beside
# it and gives that the log's name. Renaming replaces the name and never follows it, so nothing behind it is touched even
# if somebody swaps it in between. plain_log keeps what isn't a plain file with one name just where it is.
# (open_log in patcher/buildinfo.py. This runs before there is a Python.)
plain_log() {
   if [ ! -e "$1" ] && [ ! -L "$1" ]; then return 0; fi
   [ -w "$1" ] && [ -n "$(find "$1" -prune -type f -links 1 2>/dev/null)" ]   # (renaming could replace a read-only one)
}
# put_log FILE: stdin becomes this log.
put_log() {
   put_tmp=$(mktemp "$(dirname "$1")/.log.XXXXXX" 2>/dev/null) || return 1
   if cat >"$put_tmp" 2>/dev/null && plain_log "$1" && mv -f "$put_tmp" "$1" 2>/dev/null; then return 0; fi
   rm -f "$put_tmp"
   return 1
}

# The first line of every log says what isn't in it. One that Cinder wrote before that line was there is started
# again, and one that begins like nothing Cinder ever wrote is somebody else's: it stays as it is (restart_old_logs in patcher/buildinfo.py). Only in a folder of the user's own; it may be a link to one.
# Never in the folders inside it (ptb, canary): this script writes no log there, and a link could lead anywhere.
log_note="Cinder's log (3). "
# log_start FILE: "now" (begins with that line), "older" (as Cinder's logs did before), "empty" or "foreign".
# As log_start in patcher/buildinfo.py, with the cases in runtime/test/log_starts.json.
log_start() {
   [ -s "$1" ] || { echo empty; return 0; }
   head -c 4096 "$1" 2>/dev/null | tr -d '\000\r' | LC_ALL=C awk -v name="${1##*/}" -v note="$log_note" '
      BEGIN { d = "[0-9]"; dd = d d; day = dd dd "-" dd "-" dd; time = dd ":" dd ":" dd
              launcher = "^" day " " time "," dd d " "
              shape = name ~ /^(cindercore|vpcore|cinder)[.]/ ? "^" time "[.]" dd d " " : name ~ /^install[.]/ ? "^===== " day "T" time "  install[.]" : launcher }
      NR == 1 { sub(/^\357\273\277/, "") }
      /^[ \t]*$/ { next }
      !seen { seen = 1
         if (index($0, "Cinder\047s log") == 1) { said = index($0, note) == 1 ? "now" : "older"; exit }
         if ($0 ~ shape) { said = "older"; exit }
         if (name !~ /^launcher[.]/) { said = "foreign"; exit } }
      $0 ~ launcher || /^(cinder: |Cinder: |Cinder |Discord .* Cinder)/ { said = "older"; exit }
      END { print said ? said : seen ? "foreign" : "older" }'
}
restart_old_logs() {
   [ -O "$1" ] || return 0
   for old_log in cindercore vpcore cinder launcher redirect install; do
      for old_log in "$1/$old_log.log" "$1/$old_log.log.1"; do
         [ -s "$old_log" ] && plain_log "$old_log" || continue
         [ "$(log_start "$old_log")" != older ] || first_line | put_log "$old_log"
      done
   done 2>/dev/null
   return 0
}
first_line() { printf '%sNo names, texts, links or ids\n' "$log_note"; }

# Every run's log goes on the end of install.log in the state folder, under a header line
# (install.log.1 holds the older runs once it passes 1 MB). A finished uninstall took install.log
# away with the rest and adds nothing. A dry run keeps only its own log, in the temp folder.
keep_run_log() {
   [ -n "${log:-}" ] && [ -s "$log" ] || return 0
   if [ -n "${dry_run:-}" ]; then
      { first_line; no_colours <"$log" | clean_log; } | put_log "${CINDER_TEST_LOG:-${TMPDIR:-/tmp}/cinder-install-dry-run.log}"
      return 0
   fi
   [ -n "${state_dir:-}" ] || return 0
   [ "$1" = 0 ] && [ "${action:-}" = uninstall ] && return 0
   keeps_log || return 0
   (umask 077 && mkdir -p "$state_dir") 2>/dev/null || return 0
   restart_old_logs "$state_dir"
   kept=$state_dir/install.log
   if ! [ -O "$state_dir" ] || ! plain_log "$kept" || [ "$(log_start "$kept")" = foreign ]; then
      printf '%s\n' "$(folded "  This run is not logged: $(whole "$kept") is not a log of Cinder. Move away what is there.")" >&2
      return 0
   fi
   if [ -f "$kept" ] && [ "$(wc -c <"$kept")" -gt 1048576 ] && plain_log "$kept.1" && [ "$(log_start "$kept.1")" != foreign ]; then
      chmod 600 "$kept" 2>/dev/null   # (put_log makes the new one private)
      mv -f "$kept" "$kept.1"
   fi
   if [ "$1" = 0 ]; then kept_how=ok; else kept_how=failed; fi
   {
      if [ -s "$kept" ]; then cat "$kept"; else first_line; fi
      { printf '\n===== %s  install.sh %s  (%s)\n' "$(date '+%Y-%m-%dT%H:%M:%S')" "${run_args:-}" "$kept_how"; cat "$log"; } | no_colours | clean_log
   } 2>/dev/null | put_log "$kept"
   return 0
}

# Cinder is one user's: as root this would leave files in their home that they cannot change. In root's own home only an
# uninstall goes on, for what an earlier sudo put there (linux.py says the same).
refuse_sudo() {
   [ "$(uname -s)" = Linux ] && [ "$(id -u)" = 0 ] && [ -z "${CINDER_TEST_HOME:-}" ] || return 0
   rs_by=root
   [ "$action" = uninstall ] || rs_by=${SUDO_USER:-${DOAS_USER:-${PKEXEC_UID:-root}}}
   rs_owner=$(stat -Lc '%u' -- "${HOME:-/}" 2>/dev/null)
   [ "$rs_by" = root ] && [ "${rs_owner:-0}" = 0 ] || die "run this as yourself, without sudo. Nothing was changed."
}

# private_dir DIR: the user's own, a link to it included, and open to nobody else (Linux).
private_dir() {
   pd_me=$(id -u)
   case "$(stat -c '%u' -- "$1" 2>/dev/null) $(stat -Lc '%u:%a' -- "$1" 2>/dev/null)" in "$pd_me $pd_me":*00) return 0 ;; esac
   return 1
}

# May install.log go into the state folder? Not where others can read it or keep files of their own.
# (The default folder is Cinder's own; linux.py makes it private.)
keeps_log() {
   [ -n "${state_dir:-}" ] || return 1
   [ "${os:-}" = linux ] || return 0
   if [ -L "$state_dir" ] || [ -n "${CINDER_DATA_DIR:-}" ]; then [ ! -e "$state_dir" ] || private_dir "$state_dir"; fi
}

say() { printf '%s\n' "$(folded "$*")"; }
warn() { printf '%s%s %s%s\n' "$c_warn" "!" "$(folded "$*" 2)" "$c_reset" >&2; }
die() {
   if [ -n "${plan_drawn:-}" ]; then
      if [ "${plan_extra:-0}" -gt 0 ]; then printf '\n'; else printf '\r\033[K'; fi
   fi
   printf '%s%s %s%s\n' "${c_bad:-}" "${g_bad:-x}" "$(folded "$*" 2)" "${c_reset:-}" >&2
   die_log=
   if [ -n "${log:-}" ] && [ -s "$log" ] && [ -z "${disk_full:-}" ]; then   # (with a full disk it may not get there)
      if [ -n "${dry_run:-}" ]; then die_log=${CINDER_TEST_LOG:-${TMPDIR:-/tmp}/cinder-install-dry-run.log}
      elif keeps_log; then die_log=$state_dir/install.log; fi
      [ -z "$die_log" ] || printf '  log: %s\n' "$die_log" >&2
   fi
   die_note=$(unfinished_note)
   [ -n "$die_note" ] || die_note=$(part_note)
   unfinished=
   [ -z "$die_note" ] || printf '  %s\n' "$(folded "$die_note" 2)" >&2
   if [ -n "${win:-}" ]; then
      win_close
      [ "$*" = cancelled ] || win_dialog --error "Cinder could not be installed.

$*${die_note:+

$die_note}${die_log:+

Details: $die_log}"
   fi
   exit 1
}
# (a full disk is said once, by die, and not by each line that has no room: vlog, fact, dsection)
vlog() { printf '%s\n' "$*" >>"$log" 2>/dev/null; [ -n "$verbose" ] && printf '%s  %s%s\n' "$c_dim" "$*" "$c_reset"; return 0; }

# folded TEXT [AT [LESS]] (Linux, on a terminal: $folds): TEXT with a line break where a word would reach over the terminal's edge or
# past column 78 (LESS: that many columns earlier). The lines that follow begin under the first one, or under the text after its
# dot. Its first line is printed at column AT. A long word, an address say, gets a line of its own and stays in one piece, and so
# does what whole noted: people copy it. An option stays with the word before it (cinder --status).
# (not fold: some count bytes. awk in LC_ALL=C counts bytes too, so here the first one of each character counts.)
folded() {
   if [ -z "${folds:-}" ] || [ -n "${win_sub:-}" ] || [ "${os:-}" = macos ] || ! command -v awk >/dev/null 2>&1; then printf '%s' "$1"; return 0; fi
   printf '%s\n' "$1" | WHOLE="${work:-/nowhere}/whole" LC_ALL=C awk -v w="$(cols)" -v at="${2:-0}" -v less="${3:-0}" -v dot="$g_dot" '
      function wide(t) { gsub(/[\200-\277]/, "", t); return length(t) }
      BEGIN { w = (w > 80 ? 80 : w) - 2 - less
              while ((getline l <ENVIRON["WHOLE"]) > 0) keep[++n] = l }
      NR > 1 { at = 0 }
      wide($0) + at <= w { print; next }
      { t = $0
        for (k = 1; k <= n; k++) {   # (the spaces in it are not places to break: \001)
           l = keep[k]; glued = l; gsub(/ /, "\001", glued)
           for (from = 1; (i = index(substr($0, from), l)) > 0; from += i + length(l) - 1)
              t = substr(t, 1, from + i - 2) glued substr(t, from + i - 1 + length(l))
        }
        match(t, /^ */); pad = substr(t, 1, RLENGTH); t = substr(t, RLENGTH + 1)
        gsub(/ -/, "\001-", t)
        m = split(t, word, / /); line = pad word[1]; used = at + wide(line)
        for (i = 0; i < at; i++) pad = pad " "
        pad = pad (word[1] == "-" || word[1] == "*" || word[1] == dot ? "  " : "")
        for (i = 2; i <= m; i++) {
           if (used + 1 + wide(word[i]) <= w) { line = line " " word[i]; used += 1 + wide(word[i]) }
           else { gsub(/\001/, " ", line); print line; line = pad word[i]; used = wide(line) }
        }
        gsub(/\001/, " ", line); print line }'
}
# whole TEXT: prints it, and folded leaves it in one piece: a command, or a path with a space in it.
whole() {
   if [ -n "${folds:-}" ] && [ -d "${work:-}" ]; then
      case $1 in *' '*) printf '%s\n' "$1" >>"$work/whole" 2>/dev/null ;; esac
   fi
   printf '%s' "$1"
}
# asked QUESTION CHOICES: the line of a question, with what can be answered at its end.
asked() {
   as_line=$(folded "$1 $(whole "$2")")
   printf '\n%s%s%s%s%s%s' "$c_bold" "${as_line%"$2"}" "$c_reset" "$c_dim" "$2" "$c_reset"
}

# The width of the terminal (80 when unknown).
cols() {
   [ -n "${cols_cache:-}" ] && { printf '%s' "$cols_cache"; return; }
   # /dev/tty, else the terminal on stderr: a sandbox (bwrap --new-session, setsid) has no
   # controlling terminal, and an 80 guessed wider than the terminal breaks the in-place redraws
   c=$({ { stty size </dev/tty; } 2>/dev/null || { [ -t 2 ] && stty size <&2 2>/dev/null; }; } | cut -d' ' -f2)
   # 0: a terminal with no size set (script(1), some ssh and CI ptys); below 20 the lines cut to
   # the width (scan_fit) would have no room left.
   case $c in '' | 0 | *[!0-9]*) c=80 ;; esac
   [ "$c" -gt 100 ] && c=100
   [ "$c" -lt 20 ] && c=20
   printf '%s' "$c"
}

banner() {
   [ -n "$tty_out" ] || { say "Cinder installer for Discord plugins"; return; }
   printf '\n'
   if [ -n "$color" ] && [ -n "$unicode" ]; then
      logo "$1"
   else
      printf '   %s     (  .%s\n' "$c_flame" "$c_reset"
      printf '   %s   . )\\%s\n' "$c_flame" "$c_reset"
      printf '   %s  (\\/  )%s     %sCinder%s\n' "$c_ember" "$c_reset" "$c_bold$c_ember" "$c_reset"
      printf '   %s / /\\ \\ \\%s   %splugins for Discord'"'"'s new desktop app%s\n' "$c_ember" "$c_reset" "$c_dim" "$c_reset"
      printf '   %s \\ \\_/ /%s    %s%s%s\n' "$c_ember" "$c_reset" "$c_dim" "$1" "$c_reset"
      printf '   %s  `---`%s\n' "$c_bad" "$c_reset"
   fi
   printf '\n'
}

# Cinder's ember (install/linux-pkg/dev.inimi.Cinder.svg), with the text beside it: two rows of the grid in one line, the upper one
# as the color of a half block and the lower one as the color behind it. install.ps1 has the same grid.
logo() {
   lg_sub=$1 lg_n=0
   set -- ........f... .....e...... .....ee..... .....eee.... .....eeee..e ..d..eeedd.. .ddd.eedddd. .ddd.dddddd. \
      ccddddfdddcc cccdddffdccc ccccfdfffccc bccffffffccb bccggggggccb .bcgghhggcb. .abcghhgcba. ..aabccbaa..
   while [ $# -ge 2 ]; do
      lg_up=$1 lg_low=$2 lg_line='   '
      shift 2
      while [ -n "$lg_up" ]; do
         logo_color "${lg_up%"${lg_up#?}"}"; lg_a=$lg_c
         logo_color "${lg_low%"${lg_low#?}"}"; lg_b=$lg_c
         case "$lg_a,$lg_b" in
            ,) lg_line="$lg_line " ;;
            *,) lg_line="$lg_line${esc}[38;5;${lg_a}m▀$c_reset" ;;
            ,*) lg_line="$lg_line${esc}[38;5;${lg_b}m▄$c_reset" ;;
            *) lg_line="$lg_line${esc}[38;5;${lg_a};48;5;${lg_b}m▀$c_reset" ;;
         esac
         lg_up=${lg_up#?} lg_low=${lg_low#?}
      done
      case $lg_n in
         3) lg_line="$lg_line   $c_bold${c_ember}Cinder$c_reset" ;;
         4) lg_line="$lg_line   plugins for Discord's new desktop app" ;;
         5) lg_line="$lg_line   $c_dim$lg_sub$c_reset" ;;
      esac
      printf '%s\n' "$lg_line"
      lg_n=$((lg_n + 1))
   done
}
logo_color() {
   case $1 in
      a) lg_c=124 ;; b) lg_c=160 ;; c) lg_c=202 ;; d) lg_c=208 ;; e) lg_c=214 ;; f) lg_c=220 ;; g) lg_c=228 ;; h) lg_c=230 ;;
      *) lg_c= ;;
   esac
}

# cinder_cmd: what starts Cinder in this user's terminal (Linux): `cinder`, or its full path when the folder
# is not on PATH (often so until the next login) or another program of that name comes first.
cinder_cmd() {
   [ "$os" = linux ] || { printf cinder; return 0; }
   case ":$PATH:" in
      *":$bindir:"*)
         cc_is=$(command -v cinder 2>/dev/null)
         case $cc_is in '' | "$bindir/cinder") printf cinder; return 0 ;; esac ;;
   esac
   printf '%s/cinder' "$(tilde "$bindir")"
}

# A path for a command line a person can paste: ~/'rest' (the ~ outside the quotes expands).
# shellcheck disable=SC2088  # printed for a person to paste, not expanded here
tilde_cmd() { case $1 in "$home"/*) printf '~/%s' "$(sh_quote "${1#"$home"/}")" ;; *) sh_quote "$1" ;; esac; }

# visible TEXT: control characters in it as \x1b, so that a path can be read where it is printed (linux.py shown).
# (awk only writes the bytes' numbers, for printf: not every awk can write a byte.)
visible() {
   case $1 in *[![:print:]]*) ;; *) printf '%s' "$1"; return 0 ;; esac
   printf '%b' "$(printf '%s' "$1" | od -An -v -tu1 | awk '{ for (i = 1; i <= NF; i++) b[n++] = $i }
      END { for (i = 0; i < n; i++) {
         two = b[i] == 194 && b[i + 1] >= 128 && b[i + 1] < 160   # U+0080 to U+009F
         i += two
         if (two || b[i] < 32 || b[i] == 127) printf "\\\\x%02x", b[i]; else printf "\\0%03o", b[i] } }')"
}

# A path with the home folder shown as ~ (summaries stay narrow).
tilde() { case $1 in "$home"/*) whole "~$(visible "${1#"$home"}")" ;; *) whole "$(visible "$1")" ;; esac; }

section() { printf '\n%s%s%s\n' "$c_bold" "$*" "$c_reset"; }
# Facts are detail: shown with --verbose, always written to install.log.
fact() {
   printf '  %-16s %s\n' "$1" "$2" >>"$log" 2>/dev/null
   [ -n "$verbose" ] && printf '  %s%-16s%s %s\n' "$c_dim" "$1" "$c_reset" "$2"
   return 0
}
# A section of facts: its heading only shows when they do.
dsection() { printf '\n%s\n' "$*" >>"$log" 2>/dev/null; [ -n "$verbose" ] && section "$*"; return 0; }

# A box around lines (one argument per line) for the summary.
box() {
   if [ -n "${folds:-}" ] && [ "${os:-}" != macos ]; then   # (one line for each argument again, now none too long)
      bx=$(for l in "$@"; do printf '%s\n' "$(folded "$l" 0 4)"; done)
      set --
      while IFS= read -r l; do set -- "$@" "$l"; done <<EOF
$bx
EOF
   fi
   w=0
   for l in "$@"; do n=$(printf '%s' "$l" | wc -m | tr -d ' '); [ "$n" -gt "$w" ] && w=$n; done
   w=$((w + 2))
   line=$(printf "%${w}s" '' | sed "s/ /$b_h/g")
   printf '%s%s%s%s%s\n' "$c_ember" "$b_tl" "$line" "$b_tr" "$c_reset"
   for l in "$@"; do
      n=$(printf '%s' "$l" | wc -m | tr -d ' ')
      pad=$(printf "%$((w - 2 - n))s" '')
      printf '%s%s%s %s%s %s%s%s\n' "$c_ember" "$b_v" "$c_reset" "$l" "$pad" "$c_ember" "$b_v" "$c_reset"
   done
   printf '%s%s%s%s%s\n' "$c_ember" "$b_bl" "$line" "$b_br" "$c_reset"
}

# ---- menus: arrows (or j/k, or the option's number) and Enter, read from the terminal.
# menu VAR DEFAULT "title" "option 1" "option 2" ...: VAR gets the chosen number (1-based).
menu() {
   m_var=$1 m_pick=$2 m_title=$3
   shift 3
   m_n=$#
   if [ -z "$tty_in" ]; then
      eval "$m_var=\$m_pick"
      i=1
      for o in "$@"; do [ $i = "$m_pick" ] && say "$m_title: $o (default)"; i=$((i + 1)); done
      return 0
   fi
   asked "$m_title" "(arrows, Enter)"
   printf '\n'
   tty_saved=$(stty -g </dev/tty)
   stty -icanon -echo min 1 time 0 </dev/tty
   printf '\033[?25l'
   while :; do
      i=1
      for o in "$@"; do
         if [ $i = "$m_pick" ]; then printf '  %s%s %s%s\033[K\n' "$c_sel" "$g_arrow" "$o" "$c_reset"
         else printf '    %s\033[K\n' "$o"; fi
         i=$((i + 1))
      done
      k=$(dd bs=1 count=1 </dev/tty 2>/dev/null)
      if [ "$k" = "$(printf '\033')" ]; then
         stty min 0 time 1 </dev/tty
         k=$(dd bs=1 count=2 </dev/tty 2>/dev/null)
         stty min 1 time 0 </dev/tty
         [ -z "$k" ] && k=q
      fi
      case $k in
         '') break ;;
         '[A' | OA | k) [ "$m_pick" -gt 1 ] && m_pick=$((m_pick - 1)) ;;
         '[B' | OB | j) [ "$m_pick" -lt "$m_n" ] && m_pick=$((m_pick + 1)) ;;
         [1-9]) [ "$k" -le "$m_n" ] && m_pick=$k ;;
         q | Q) stty "$tty_saved" </dev/tty; tty_saved=; printf '\033[?25h'; die "cancelled" ;;
      esac
      printf '\033[%dA' "$m_n"
   done
   stty "$tty_saved" </dev/tty
   tty_saved=
   printf '\033[?25h'
   eval "$m_var=\$m_pick"
}

# confirm_no "question": 0 only for a yes typed at a terminal; no is the default.
confirm_no() {
   [ -n "$tty_in" ] || return 1
   asked "$1" "[y/N]"; printf ' '
   read -r answer </dev/tty || answer=
   case $answer in y | Y | yes | Yes) return 0 ;; *) return 1 ;; esac
}

# confirm "question": 0 for yes (the default).
confirm() {
   [ -n "$tty_in" ] || return 0
   asked "$1" "[Y/n]"; printf ' '
   read -r answer </dev/tty || answer=
   case $answer in '' | y | Y | yes | Yes) return 0 ;; *) return 1 ;; esac
}

# ---- the step list: drawn once, then each line changes in place (pending, spinner, done).
step() { steps=$((steps + 1)); eval "st_title_$steps=\$1 st_state_$steps=wait st_time_$steps="; }

step_line() {
   sl_t='' sl_s='' sl_tm=''
   eval "sl_t=\$st_title_$1 sl_s=\$st_state_$1 sl_tm=\$st_time_$1"
   case $sl_s in
      wait) printf '  %s%s %s%s' "$c_dim" "$g_wait" "$sl_t" "$c_reset" ;;
      run) printf '  %s%s%s %s%s%s' "$c_ember" "${2:-$g_arrow}" "$c_reset" "$c_bold" "$sl_t" "$c_reset" ;;
      ok) printf '  %s%s%s %s %s%s%s' "$c_ok" "$g_ok" "$c_reset" "$sl_t" "$c_dim" "$sl_tm" "$c_reset" ;;
      skip) printf '  %s%s %s %s%s' "$c_dim" "$g_skip" "$sl_t" "$sl_tm" "$c_reset" ;;
      fail) printf '  %s%s %s%s %s%s%s' "$c_bad" "$g_bad" "$sl_t" "$c_reset" "$c_dim" "$sl_tm" "$c_reset" ;;
   esac
}

draw_plan() {
   plan_title=$1
   cols_cache=''
   cols_cache=$(cols)
   section "$1"
   if [ -n "$tty_out" ] && [ -z "$verbose" ]; then
      i=1
      while [ $i -le $steps ]; do step_line $i; printf '\033[K\n'; i=$((i + 1)); done
      printf '\033[K'   # the status line under the list
      plan_drawn=1 plan_extra=0
      printf '\033[?25l'
   fi
}

# Redraws step $1 in place (spinner frame $2), when the list is drawn.
redraw() {
   if [ -n "$plan_drawn" ]; then
      up=$((steps + 1 - $1 + plan_extra))
      printf '\033[%dA\r' "$up"
      step_line "$1" "${2:-}"
      printf '\033[K\033[%dB\r' "$up"
   else
      rd_s=''
      eval "rd_s=\$st_state_$1"
      [ "$rd_s" = run ] && return 0
      step_line "$1"
      printf '\n'
   fi
}

# The line under the step list. The cursor stays on the last line drawn: the status line, or the
# last of the plan_extra lines under it (the scan's list).
status_line() {
   [ -n "$plan_drawn" ] || return 0
   [ "$plan_extra" -gt 0 ] && printf '\033[%dA' "$plan_extra"
   printf '\r    %s%s%s\033[K' "$c_dim" "$1" "$c_reset"
   [ "$plan_extra" -gt 0 ] && printf '\033[%dB\r' "$plan_extra"
   return 0
}

# plan_row K TEXT: line K (from 1) of the lines under the status line.
plan_row() {
   pr_up=$((plan_extra - $1))
   [ "$pr_up" -gt 0 ] && printf '\033[%dA' "$pr_up"
   printf '\r%s\033[K' "$2"
   [ "$pr_up" -gt 0 ] && printf '\033[%dB' "$pr_up"
   printf '\r'
}

# plan_rows N: makes the lines under the status line N (new ones blank, dropped ones cleared).
plan_rows() {
   while [ "$plan_extra" -lt "$1" ]; do printf '\n\033[K'; plan_extra=$((plan_extra + 1)); done
   if [ "$plan_extra" -gt "$1" ]; then
      pr_d=$((plan_extra - $1 - 1))
      [ "$pr_d" -gt 0 ] && printf '\033[%dA' "$pr_d"
      printf '\r\033[J\033[A\r'
      plan_extra=$1
   fi
   return 0
}

# Seconds since the epoch with tenths where `date` can (GNU), else whole seconds.
now10() {
   n10=$(date +%s%N 2>/dev/null)
   case $n10 in *N | '') n10=$(($(date +%s) * 10)) ;; *) n10=$((n10 / 100000000)) ;; esac
   printf '%s' "$n10"
}
elapsed() {
   e=$(($(now10) - $1))
   if [ "${os:-}" = linux ] && [ "$e" -ge 600 ]; then printf '%d min %d s' $((e / 600)) $((e / 10 % 60))
   else printf '%d.%ds' $((e / 10)) $((e % 10)); fi
}

# run_step N FUNCTION [ARGS]: runs a step with a spinner. Output goes to the log (and to the
# terminal with --verbose). Returns the function's status; on failure the run stops.
run_step() {
   rs_n=$1 rs_log=$(wc -l <"$log")
   shift
   eval "st_state_$rs_n=run"
   win_step "$rs_n"
   start=$(now10)
   if [ -n "$plan_drawn" ] || [ -n "$prog_watch" ] || [ -n "${win_on:-}" ] || { [ -n "$scan_on" ] && [ -n "$verbose" ]; }; then
      # --verbose with the scan's list: the list is what the terminal shows, the output goes to the log
      [ -z "$plan_drawn" ] && [ -n "$verbose" ] && eval "printf '%s%s %s%s\n' \"\$c_ember\" \"\$g_arrow\" \"\$st_title_$rs_n\" \"\$c_reset\""
      (win_sub=1; "$@") 7>&- >>"$log" 2>&1 &
      pid=$! step_pid=$!
      frames=$g_spin
      while kill -0 "$pid" 2>/dev/null; do
         for f in $frames; do
            kill -0 "$pid" 2>/dev/null || break
            [ -n "$plan_drawn" ] && redraw "$rs_n" "$f"
            [ -n "$scan_on" ] && scan_poll
            [ -n "$prog_watch" ] && prog_poll
            sleep 0.1 2>/dev/null || sleep 1
         done
      done
      wait "$pid"
      rc=$? step_pid=
   else
      if [ -n "$verbose" ]; then
         eval "printf '%s%s %s%s\n' \"\$c_ember\" \"\$g_arrow\" \"\$st_title_$rs_n\" \"\$c_reset\""
         { (win_sub=1; "$@") 7>&-; echo $? >"$work/rc"; } 2>&1 | tee -a "$log"
         rc=$(cat "$work/rc" 2>/dev/null || echo 1)
         rm -f "$work/rc"
      else
         (win_sub=1; "$@") 7>&- >>"$log" 2>&1
         rc=$?
      fi
   fi
   eval "st_time_$rs_n=\$(elapsed \$start)"
   if [ "$rc" = 0 ]; then eval "st_state_$rs_n=ok"; else eval "st_state_$rs_n=fail"; fi
   prog_watch=''
   redraw "$rs_n"
   [ -n "$scan_on" ] && scan_end
   if [ "$rc" != 0 ]; then
      status_line ''
      end_plan
      printf '\n'
      if disk_full=$(full_disk "$rs_log" "$state_dir"); then die "$(eval "printf %s \"\$st_title_$rs_n\"") failed: $disk_full"; fi
      tail -n 15 "$log" | sed 's/^/    /' >&2
      [ ! -s "$work/step.why" ] || die "$(cat "$work/step.why")"
      die "$(eval "printf %s \"\$st_title_$rs_n\"") failed"
   fi
   return 0
}

# A step that failed (its message is already in the log).
fail_step() { return 1; }

# room DIR: how many KB are free there (or where it would be made); 1 when that can't be found out.
room() {
   ro_d=$1
   while [ ! -d "$ro_d" ]; do ro_d=$(dirname "$ro_d"); done
   df -Pk "$ro_d" 2>/dev/null | awk 'NR == 2 { print $4 }' | grep -x '[0-9][0-9]*'
}

# full_disk [LINES [DIR]]: the sentence for a step that failed on a full disk; 1 when that wasn't it. LINES: how long the log
# was before the step. DIR: a folder it wrote to, beside the temporary one. Programs say it in the user's language, as Python can.
full_disk() {
   [ "$os" = linux ] || return 1
   fd_do="Free some space, then run this again."
   for fd_d in "$(dirname "$work")" ${2:+"$2"}; do
      fd_kb=$(room "$fd_d") && [ "$fd_kb" -lt 1024 ] && { printf 'the disk with %s is full. %s' "$(tilde "$fd_d")" "$fd_do"; return 0; }
   done
   [ -n "${1:-}" ] || return 1
   fd_own=$(python3 -I -c 'import locale, os; locale.setlocale(locale.LC_ALL, ""); print(os.strerror(28))' 2>/dev/null)
   tail -n "+$(($1 + 1))" "$log" | grep -qF "No space left on device
[Errno 28]
(os error 28)${fd_own:+
$fd_own}" && printf 'the disk is full. %s' "$fd_do"
}

skip_step() { eval "st_state_$1=skip st_time_$1=\"\${2:+(\$2)}\""; redraw "$1"; }

end_plan() {
   win_close
   if [ -n "$plan_drawn" ]; then
      if [ "$plan_extra" -gt 0 ]; then status_line ''; printf '\n\033[?25h'; else printf '\r\033[K\033[?25h'; fi
   fi
   plan_drawn='' plan_extra=0
   kept_note
}

# ---- macOS: the first build waits for the user's OK (Files & Folders) when macOS asks for it.
# Cinder.app says so in progress.txt (cinder_mac.py WAIT_TEXT, WAIT_SECONDS); this shows it with
# the time left, so a run over ssh does not sit there silently.
MAC_WAIT_TEXT="Waiting for your OK in System Settings"
MAC_WAIT_SECONDS=600

prog_begin() {
   prog_watch=1 prog_wait=''
   if [ -n "$dry_run" ]; then prog_file=$work/progress.txt
   else prog_file=$state_dir/progress.txt; rm -f "$prog_file"; fi
}

prog_poll() {
   pp_t=$(cut -f2- "$prog_file" 2>/dev/null | head -n 1)
   if [ "$pp_t" != "$MAC_WAIT_TEXT" ]; then
      if [ -n "$prog_wait" ]; then
         prog_wait=''
         if [ -n "$plan_drawn" ]; then status_line ''; else say "    macOS permission given"; fi
      fi
      return 0
   fi
   if [ -z "$prog_wait" ]; then
      prog_wait=$(now10)
      [ -z "$plan_drawn" ] && warn "waiting for macOS permission: click Allow on the Mac (Files & Folders), up to $((MAC_WAIT_SECONDS / 60)) minutes"
   fi
   pp_left=$((MAC_WAIT_SECONDS - ($(now10) - prog_wait) / 10))
   [ "$pp_left" -lt 0 ] && pp_left=0
   status_line "${c_warn}waiting for macOS permission: click Allow on the Mac (Files & Folders), $(printf '%d:%02d' $((pp_left / 60)) $((pp_left % 60))) left${c_reset}"
}

# ---- the scan's live list: which of Discord's functions the patcher looks for and finds. The
# patcher (patcher/progress_text.py, ScanReport) writes one tab-separated record per line to
# progress-detail.txt: scan, look, found, missing, done ("-" for an empty field).
SCAN_ROWS=8

# scan_begin: the next step runs a scan (Linux: linux.py --install; macOS: the installer's build).
scan_begin() {
   scan_on=1 scan_seen=0 scan_total='' scan_groups='' scan_reused='' scan_look='' scan_done=''
   scan_found=0 scan_opt='' scan_req='' scan_list=0 scan_last=''
   sb_i=1
   while [ $sb_i -le $SCAN_ROWS ]; do eval "scan_l$sb_i=''"; sb_i=$((sb_i + 1)); done
   if [ -n "$dry_run" ]; then scan_file=$work/progress-detail.txt
   else scan_file=$state_dir/progress-detail.txt; fi
   rm -f "$scan_file"
}

# Dry run: the records of a scan (CINDER_TEST_SCAN, from install/tests/make_fixtures.py) appear
# as the patcher would write them.
scan_replay() {
   [ -n "$dry_run" ] && [ -n "${CINDER_TEST_SCAN:-}" ] && [ -f "$CINDER_TEST_SCAN" ] || return 0
   if [ -z "${CINDER_TEST_SLOW:-}" ]; then cat "$CINDER_TEST_SCAN" >>"$scan_file"; return 0; fi
   while IFS= read -r sr_l; do
      printf '%s\n' "$sr_l" >>"$scan_file"
      sleep 0.03 2>/dev/null || :
   done <"$CINDER_TEST_SCAN"
}

# A line cut to the terminal (records are plain ASCII, so cut -c is safe).
scan_fit() { printf '%s' "$1" | cut -c "1-$(($(cols) - ${2:-8}))"; }

scan_headline() {
   if [ "$scan_reused" = 1 ]; then printf 'Reusing %s Discord functions found before' "$scan_total"; return; fi
   printf '%s\t%s\t%s\n' "$scan_total" "$scan_groups" "$(($(cols) - 6))" | awk -F'\t' '{
      out = "Looking for " $1 " Discord functions"; n = split($2, g, ", "); w = $3; cut = 0
      for (i = 1; i <= n; i++) {
         try = out (i == 1 ? ": " : ", ") g[i]
         if (length(try (i < n ? ", ..." : "")) > w) { cut = 1; break }
         out = try
      }
      if (cut && i > 1) out = out ", ..."
      print out }'
}

# Reads the records written since the last call; draws the list (or, with --verbose, prints them).
scan_poll() {
   [ -n "$scan_on" ] && [ -f "$scan_file" ] || return 0
   sp_n=$(wc -l <"$scan_file" 2>/dev/null | tr -d ' ')
   case $sp_n in '' | *[!0-9]*) return 0 ;; esac
   [ "$sp_n" -gt "$scan_seen" ] || return 0
   sed -n "$((scan_seen + 1)),${sp_n}p" "$scan_file" >"$work/scan.new"
   scan_seen=$sp_n
   while IFS='	' read -r sp_k sp_1 sp_2 sp_3 sp_4; do
      scan_record "$sp_k" "$sp_1" "$sp_2" "$sp_3" "$sp_4"
   done <"$work/scan.new"
   scan_draw
}

# scan_record KIND FIELDS...: one record.
scan_record() {
   case $1 in
      scan)
         scan_total=$2 scan_groups=$3 scan_reused=$4 scan_list=1
         [ -n "$verbose" ] && [ -z "$plan_drawn" ] && printf '    %s\n' "$(scan_headline)"
         ;;
      look)
         scan_look="Locating $5 ($2 of $3)"
         [ -n "${win_on:-}" ] && win_say "$scan_look" ;;
      found)
         scan_found=$((scan_found + 1))
         scan_push "$c_ok" "$g_ok" "$4 ($2) at $3" '' ;;
      missing)
         if [ "$3" = required ]; then scan_push "$c_bad" "$g_bad" "$4 ($2) not found (required)" "$c_bad"
         else scan_push "$c_warn" "$g_bad" "$4 ($2) not found (optional)" "$c_warn"; fi ;;
      done)
         scan_done=1 scan_found=$2 scan_total=$3 scan_opt=$4 scan_req=$5
         [ "$scan_opt" = - ] && scan_opt=''
         [ "$scan_req" = - ] && scan_req='' ;;
   esac
   return 0
}

# scan_push COLOR GLYPH TEXT TEXT_COLOR: the newest line of the list.
scan_push() {
   # the same line twice in a row shows once
   [ "$3" = "${scan_last:-}" ] && return 0
   scan_last=$3
   if [ -n "$verbose" ] && [ -z "$plan_drawn" ]; then
      printf '    %s%s%s %s%s%s\n' "$1" "$2" "$c_reset" "$4" "$3" "$c_reset"
      return 0
   fi
   [ -n "$plan_drawn" ] || return 0
   sp_i=1
   while [ $sp_i -lt $SCAN_ROWS ]; do eval "scan_l$sp_i=\$scan_l$((sp_i + 1))"; sp_i=$((sp_i + 1)); done
   # shellcheck disable=SC2034  # read through eval
   sp_line="$1$2$c_reset $4$(scan_fit "$3")$c_reset"
   eval "scan_l$SCAN_ROWS=\$sp_line"
}

scan_draw() {
   [ -n "$plan_drawn" ] && [ -n "$scan_list" ] || return 0
   plan_rows $((SCAN_ROWS + 1))
   plan_row 1 "    $c_bold$(scan_headline)$c_reset"
   sd_i=1
   while [ $sd_i -le $SCAN_ROWS ]; do
      eval "sd_l=\$scan_l$sd_i"
      plan_row $((sd_i + 1)) "${sd_l:+      $sd_l}"
      sd_i=$((sd_i + 1))
   done
   [ -n "$scan_look" ] && status_line "$scan_look"
   return 0
}

# After the step: the list gives way to how many were found and which are missing.
scan_end() {
   scan_poll
   scan_on=''
   if [ -z "$scan_done" ]; then
      [ -n "$plan_drawn" ] && plan_rows 0
      return 0
   fi
   if [ -n "$verbose" ]; then
      if [ -n "$scan_req" ]; then se_1="$c_bad$g_bad found $scan_found of $scan_total Discord functions$c_reset"
      else se_1="$c_ok$g_ok$c_reset found $scan_found of $scan_total Discord functions"; fi
      se_rest=$(
         [ -n "$scan_opt" ] && scan_wrap 'optional missing' "$scan_opt" "      $c_warn" "$c_reset"
         [ -n "$scan_req" ] && scan_wrap 'required missing' "$scan_req" "      $c_bad" "$c_reset"
      )
   elif [ -n "$scan_req" ]; then
      se_1="$c_warn! Some of Cinder's features are off on this version of Discord$c_reset" se_n="(found $scan_found of $scan_total functions)"
      if [ "$os" = linux ]; then se_rest="      ${c_dim}details: $(cinder_cmd) --status $se_n$c_reset"   # (in one line they are wider than 80)
      else se_1="$se_1 $c_dim$se_n$c_reset" se_rest="      ${c_dim}details: $(cinder_cmd) --status$c_reset"; fi
   else
      se_1="$c_ok$g_ok$c_reset Cinder works with this version of Discord" se_rest=
      # (on Linux not the count: a function that this Discord never had looks like a broken one. --verbose and install.log have it)
      [ "$os" = linux ] || se_1="$se_1 $c_dim(found $scan_found of $scan_total functions)$c_reset"
   fi
   win_result=$se_1
   vlog "scan: found $scan_found of $scan_total${scan_opt:+; optional missing: $scan_opt}${scan_req:+; required missing: $scan_req}"
   if [ -n "$plan_drawn" ]; then
      se_n=1
      [ -n "$se_rest" ] && se_n=$((1 + $(printf '%s\n' "$se_rest" | wc -l)))
      plan_rows "$se_n"
      plan_row 1 "    $se_1"
      se_i=1
      while IFS= read -r se_l; do
         [ -n "$se_l" ] || continue
         se_i=$((se_i + 1))
         plan_row "$se_i" "$se_l"
      done <<EOF
$se_rest
EOF
      status_line ''
   else
      printf '    %s\n' "$se_1"
      [ -n "$se_rest" ] && printf '%s\n' "$se_rest"
   fi
   return 0
}

# scan_wrap LABEL CSV PREFIX SUFFIX: "LABEL: a, b, c" in lines that fit the terminal, at most 4;
# past that the last one says how many more there are (all of them are in install.log).
scan_wrap() {
   printf '%s\n' "$2" | awk -v label="$1" -v w="$(($(cols) - 8))" -v pre="$3" -v suf="$4" -v max=4 '
      { n = split($0, a, ","); k = 0; for (i = 1; i <= n; i++) if (a[i] != "") b[++k] = a[i]
        if (w < 30) w = 30
        cur = label ":"; c = 0; m = 0
        for (i = 1; i <= k; i++) {
           p = b[i] (i < k ? "," : "")
           if (c > 0 && length(cur) + 1 + length(p) > w) { line[++m] = cur; cnt[m] = c; cur = " " p; c = 1 }
           else { cur = cur " " p; c++ }
        }
        line[++m] = cur; cnt[m] = c
        if (m <= max) { for (i = 1; i <= m; i++) print pre line[i] suf; exit }
        shown = 0
        for (i = 1; i < max; i++) { print pre line[i] suf; shown += cnt[i] }
        print pre "  ... and " (k - shown) " more (all in install.log)" suf }'
}

human() {
   awk -v b="$1" 'BEGIN { split("B KB MB GB", u, " "); i = 1; while (b >= 1000 && i < 4) { b /= 1000; i++ }
      fmt = (i == 1 ? "%d %s" : "%.1f %s"); printf fmt, b, u[i] }'
}

# progress_bar DONE TOTAL SPEED: one line for the status line.
progress_bar() {
   w=$(($(cols) - 44))
   [ "$w" -lt 10 ] && w=10
   if [ "${2:-0}" -gt 0 ]; then
      fill=$(($1 * w / $2))
      [ "$fill" -gt "$w" ] && fill=$w
      pct=$(($1 * 100 / $2))
   else
      fill=0 pct=0
   fi
   bar=$(printf "%${fill}s" '' | sed "s/ /$g_full/g")$(printf "%$((w - fill))s" '' | sed "s/ /$g_empty/g")
   printf '%s%s%s %3d%%  %s / %s  %s/s' "$c_ember" "$bar" "$c_reset$c_dim" "$pct" "$(human "$1")" "$(human "$2")" "$(human "$3")"
}

# ===================================================================== system

# Cinder's data folder, which everything is written to and deleted from: a full path, and neither the
# root, the home folder nor one above it (linux.py's unsafe_base says the same).
check_state_dir() {
   while :; do case $state_dir in ?*/ | ?*/.) state_dir=${state_dir%?} ;; *) break ;; esac; done
   sd_real=$(cd "$state_dir" 2>/dev/null && pwd -P) || sd_real=$state_dir
   sd_home=$(cd "$home" 2>/dev/null && pwd -P) || sd_home=$home
   sd_bad=
   case $state_dir in /*) ;; *) sd_bad=1 ;; esac
   case $sd_real in / | //) sd_bad=1 ;; esac
   case "${sd_home%/}/" in "$sd_real"/*) sd_bad=1 ;; esac
   sd_was=$state_dir
   if [ -n "$sd_bad" ]; then
      state_dir=   # (no install.log there either)
      die "Cinder's data folder (CINDER_DATA_DIR) has to be the full path of a folder of its own, not '$sd_was'"
   fi
   # (linux.py's not_utf8, which comes too late)
   if [ "$action" != uninstall ] && printf '%s' "$home$state_dir" | LC_ALL=C grep -q '[^ -~]' && command -v python3 >/dev/null 2>&1 &&
      ! python3 -I -c 'import os, sys; [os.fsencode(p).decode("utf-8") for p in sys.argv[1:]]' "$home" "$state_dir" 2>/dev/null; then
      state_dir=
      die "Cinder needs the paths of its data folder (CINDER_DATA_DIR) and of your home folder in UTF-8, and one of them is not: '$home', '$sd_was'. Nothing was changed."
   fi
   if [ -L "$state_dir" ] && [ ! -e "$state_dir" ]; then   # (linux.py's link_gone_advice)
      state_dir=
      die "Cinder's data folder $sd_was is a link to a folder that is not there. Nothing was changed. Is its disk connected? Otherwise remove the link and install Cinder again."
   fi
   [ -e "$state_dir" ] || return 0
   if [ ! -d "$state_dir" ]; then state_dir=; die "Cinder's data folder $sd_was is not a folder. Nothing was changed."; fi
   # (as linux.py's private_root, which comes too late: by then this script has written there. The
   # default folder may have another mode, and be a link to an empty folder or to Cinder's: linux.py makes that private.)
   sd_me=$(id -u)
   sd_who=$(stat -c '%u' -- "$state_dir" 2>/dev/null) sd_owner=$(stat -Lc '%u' -- "$state_dir" 2>/dev/null)
   if [ "$sd_owner" = 0 ] && [ "$sd_me" != 0 ] && [ ! -L "$state_dir" ] && { [ "$state_dir" = "$data_home/cinder" ] || cinders_proof "$state_dir"; }; then   # (linux.py's roots_advice. sudo makes no link, and one can lead to a whole disk)
      state_dir=
      die "$sd_was belongs to root. Nothing was changed. If Cinder was installed with sudo, make the folder yours again, then try again: $(whole "sudo chown -R -- $sd_me:$(id -g) $(sh_quote "$sd_real")"). Otherwise choose another folder (CINDER_DATA_DIR)."
   fi
   if [ "$sd_who" != "$sd_me" ] || [ "$sd_owner" != "$sd_me" ] ||
      { ! private_dir "$state_dir" && { [ "$state_dir" != "$data_home/cinder" ] || { [ -L "$state_dir" ] &&
         ! only_the_installers "$state_dir" && ! cinders_proof "$state_dir"; }; }; }; then
      state_dir=
      die "Others can open Cinder's data folder (CINDER_DATA_DIR), or it is not yours: $sd_was. Nothing was changed. If only Cinder uses it, allow only yourself in it (mode 700). Otherwise choose another folder."
   fi
   if ! readable "$state_dir"; then
      state_dir=
      die "$sd_was cannot be read. Nothing was changed. Allow yourself to read it, or choose another folder (CINDER_DATA_DIR)."
   fi
   # (as linux.py's refuse_foreign, the default folder too: another program can be called cinder)
   if ! only_the_installers "$state_dir" && ! cinders_folder "$state_dir"; then
      state_dir=
      need python3 || die "$sd_was holds files, and Cinder needs python3 to see whether they are its own. Nothing was changed. Install it with: $(pkg_hint python), then try again."
      die "$sd_was holds other files, and nothing in it shows that it is Cinder's. Nothing was changed. Set CINDER_DATA_DIR to a new or empty folder to use that one. $(mark_advice "$sd_was")"
   fi
}

# mark_advice DIR: linux.py's says the same.
mark_advice() {
   printf '%s' "If it is Cinder's, such as settings that an older Cinder left there, run this and try again. It only makes an empty file, but after that Cinder treats settings.json, themes and userplugins there as its own, and --purge deletes them: $(whole "touch -- $(sh_quote "$1/.cinder-folder")")"
}

# only_the_installers DIR: nothing is in it but what this script may have put there before linux.py ran
# (linux.py's INSTALLER_FILES).
only_the_installers() {
   readable "$1" || return 1
   for oi in "$1"/* "$1"/.[!.]* "$1"/..?*; do
      [ -e "$oi" ] || [ -L "$oi" ] || continue   # (a pattern that matched nothing)
      case ${oi##*/} in install.log | install.log.1 | install.conf | progress.txt | progress-detail.txt | paused | .brotli-venv) ;; *) return 1 ;; esac
   done
}

# readable DIR: can its files be listed and opened? Asks the shell itself: a tool that is missing is no answer.
readable() { [ -r "$1" ] && [ -x "$1" ]; }

# cinders_folder DIR: may Cinder use and delete its files there? With a proof, or when there is nothing to lose in it.
# The same as linux.py's is_cinders.
cinders_folder() {
   [ -d "$1" ] || return 0
   ! cinders_proof "$1" || return 0
   cf=$(find "$1/" ! -type d 2>&1 | head -n 1 2>/dev/null || echo x)   # (what cannot be read, or listed without find or head, counts as something)
   [ -z "$cf" ]
}

# cinders_proof DIR: does something prove that this data folder is Cinder's? The same as linux.py's proof.
cinders_proof() {
   for cf in .cinder-folder installer-undo; do
      if [ -f "$1/$cf" ] && [ ! -L "$1/$cf" ]; then return 0; fi
   done
   for cf in app app.new app.old app.prev app.failed; do
      for cf_n in patcher/linux.py patcher/keep.py patcher/buildinfo.py patcher/linux_crash.py patcher/linux_desktop.py patcher/linux_official.py patcher/linux_start.py cinder-modules.txt; do [ ! -f "$1/$cf/$cf_n" ] || return 0; done
      # (libcinder.so is also the name of a C++ library)
      if [ -f "$1/$cf/libcinder.so" ] && { [ -f "$1/$cf/VERSION" ] || [ -d "$1/$cf/patcher" ]; }; then return 0; fi
   done
   for cf in check-failed patch-source.txt vp-symbols.json; do [ ! -f "$1/runtime/$cf" ] || return 0; done
   if [ ! -L "$1/updates" ]; then
      for cf in "$1"/updates/* "$1"/updates/.[no]*; do   # (a downloaded release)
         if [ ! -L "$cf" ] && [ -f "$cf/bundle/patcher/linux.py" ] && is_stage "${cf##*/}"; then return 0; fi
      done
   fi
   [ ! -d "$1/venv.cinder-removing" ] || return 0
   if [ ! -L "$1/install.conf" ] && grep -q '^discord_build=' "$1/install.conf" 2>/dev/null; then return 0; fi
   cf=$(launcher_value "${bindir:-$home/.local/bin}/cinder" data)
   if [ -n "$cf" ] && same_folder "$cf" "$1"; then return 0; fi
   cf=
   [ "$1" != "${data_home:-${XDG_DATA_HOME:-$home/.local/share}}/cinder" ] || cf=default
   cinders_content "$1" "$cf"
}

# is_stage NAME: is it called like a folder of the self-update's in updates/? The same expression as linux.py's STAGE.
is_stage() {
   case $1 in *"
"*) return 1 ;; esac   # (grep looks at each line)
   printf '%s\n' "$1" | LC_ALL=C grep -Eqx '(\.(new|old)-)?[0-9]+\.[0-9]+\.[0-9]+([+-][0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?(\.(new|old))?'
}

# cinders_content DIR default|'': linux.py's cinders_record, older_cinders and CUT_SHORT. What only the content of a
# file shows; linux.py needs python3 as well, and without it the other proofs count.
cinders_content() {
   command -v python3 >/dev/null 2>&1 || return 1
   python3 -I - "$1" "$2" 2>/dev/null <<'PY'
import json, os, re, sys
root, default = sys.argv[1:3]
def content(name, most=1 << 20):
    path = os.path.join(root, name)
    try:
        if not os.path.isfile(path) or os.path.islink(path):
            return ""
        with open(path, encoding="utf-8", errors="replace") as f:
            return f.read(most)
    except OSError:
        return ""
def parsed(name):
    try:
        c = json.loads(content(name))
    except (ValueError, RecursionError):
        return {}
    return c if isinstance(c, dict) else {}
def same(folder):
    return isinstance(folder, str) and os.path.realpath(folder) == os.path.realpath(root)
def record():
    c, ours = parsed("linux.json"), "/app/patcher/linux.py"
    if not all(isinstance(c.get(k), str) and c[k] for k in ("phoenix", "python", "cli", "runtime")):
        return False
    if c.get("dev") is True:
        return same(c.get("folder", root)) and c["cli"].endswith("/patcher/linux.py") and os.path.basename(c["runtime"]) == "libcinder.so"
    return c["cli"].endswith(ours) and same(c["cli"][:-len(ours)])
def older():
    logs = [content(n) for n in ("vpcore.log", "cindercore.log")]
    if "\n# Cinder installer for Linux" in content("install.sh", 400) or \
            any(x.startswith("Cinder's log (") or "vpcore loaded: pid=" in x for x in logs):
        return True
    u = parsed("update.json")
    if type(u.get("schema")) is int and isinstance(u.get("state"), str) and {"mode", "current", "checked_at"} <= set(u):
        return True
    p = parsed("settings.json").get("plugins")
    own = p.get("Cinder") if isinstance(p, dict) else None
    return isinstance(own, dict) and (own.get("welcomeSeen") is True or isinstance(own.get("loadingQuotes"), dict))
def cut_short():
    return any(re.fullmatch(r"linux\.json\.[a-z0-9_]{8}\.tmp", n) for n in os.listdir(root))
sys.exit(not (record() or default and older() or cut_short()))
PY
}

same_folder() { [ "$1" = "$2" ] || { [ -d "$1" ] && [ -d "$2" ] && [ "$(cd "$1" && pwd -P)" = "$(cd "$2" && pwd -P)" ]; }; }

# cinders_launcher FILE: is it the `cinder` that linux.py wrote (its is_our_launcher)?
# By how it starts: a script of the user's that installs Cinder has `linux.py --install` in it too.
cinders_launcher() {
   [ -f "$1" ] && [ ! -L "$1" ] &&
      LC_ALL=C sed -n '1{/^#!\/bin\/sh$/!q;};2{/^# Discord (Phoenix) with Cinder .*linux\.py --install/p;q;}' "$1" 2>/dev/null | grep -q .
}

# launcher_value FILE NAME: data (the data folder) or cli (its linux.py) of this `cinder` command, as linux.py's shlex.quote
# wrote it. Nothing: it isn't Cinder's, or doesn't say.
launcher_value() {
   cinders_launcher "$1" || return 0
   lf=$(sed -n "s/^$2=//p" "$1" | head -n 1)
   case $lf in "'"*) lf=$(printf '%s' "$lf" | sed "s/^'//; s/'\$//; s/'\"'\"'/'/g") ;; esac
   printf '%s' "$lf"
}

# record_field DIR NAME: a text from linux.json in the data folder DIR
record_field() {
   [ -f "$1/linux.json" ] && python3 -I -c 'import json, sys
v = json.load(open(sys.argv[1])).get(sys.argv[2])
print(v if isinstance(v, str) else "", end="")' "$1/linux.json" "$2" 2>/dev/null
}

# disk_away DIR: could it be on a disk that isn't connected? (as linux.py's)
disk_away() {
   [ ! -d "$1" ] || return 1
   [ -L "$1" ] || [ ! -d "$(dirname "$1")" ] || [ -z "$(ls -A "$(dirname "$1")/" 2>&1)" ]
}

# entries_left: is one of Cinder's menu entries there?
entries_left() { grep -qsF 'X-Cinder=true' "$entries/"*.desktop "$data_home/applications/"*.desktop; }

# launcher_of FILE DIR [RECORDED]: is it the `cinder` of the Cinder in DIR? The same as linux.py's is_launcher_of.
launcher_of() {
   cinders_launcher "$1" || return 1
   lo_dir=$(launcher_value "$1" data)
   if [ -n "$lo_dir" ] && same_folder "$lo_dir" "$2"; then return 0; fi
   [ -n "${3:-}" ] || return 1
   [ -z "$lo_dir" ] || { ! disk_away "$lo_dir" && [ ! -f "$lo_dir/linux.json" ] && [ ! -f "$lo_dir/app/patcher/linux.py" ]; }
}

# own_command DIR: where the `cinder` of the Cinder in DIR is: as linux.json says, else its usual place or a folder of
# PATH (linux.py's lost_launcher).
own_command() {
   oc=$(record_field "$1" launcher)
   [ -n "$oc" ] || [ -z "$(record_field "$1" cli)" ] || oc=$bindir/cinder
   if [ -n "$oc" ]; then printf '%s' "$oc"; return; fi
   oc_rest=$bindir:$PATH:
   while [ -n "$oc_rest" ]; do
      oc=${oc_rest%%:*} oc_rest=${oc_rest#*:}
      case $oc in /*) if launcher_of "$oc/cinder" "$1"; then printf '%s' "$oc/cinder"; return; fi ;; esac
   done
   printf '%s' "$bindir/cinder"
}

# other_install DIR: prints why an uninstall of the Cinder in DIR must not start: a menu entry it would remove belongs to a
# Cinder in another folder (as linux.py's other_install, which comes after this script's own changes).
other_install() {
   on_dir=$1
   for on_apps in "$entries" "$data_home/applications"; do
      on_why=$(other_entry "$on_dir")
      [ -z "$on_why" ] || { printf '%s\n' "$on_why"; return; }
   done
}
other_entry() {
   if [ -n "$(record_field "$1" cli)" ]; then
      on_id=$(record_field "$1" desktop_id) on_menu=$(record_field "$1" menu_entry)
      on_id=${on_id:-com.discord.libdiscord}
      # (menu_entry: the name of Discord's own entry, such as discord.desktop, when Cinder's has that one)
      case $on_menu in '' | *[!A-Za-z0-9_.-]* | .desktop) on_menu=$on_id.desktop ;; *.desktop) ;; *) on_menu=$on_id.desktop ;; esac
      # (links: cinder --links; without that, as with the menu entry)
      on_links=
      for on_e in true false; do if grep -q "\"links\": *$on_e" "$1/linux.json" 2>/dev/null; then on_links=$on_e; fi; done
      set --
      case $on_id in
         none | */*) [ "$on_links" != true ] || set -- "$on_apps/dev.inimi.Cinder.url-handler.desktop" ;;
         *) set -- "$on_apps/$on_menu"; [ "$on_links" = false ] || set -- "$@" "$on_apps/$on_id.url-handler.desktop" ;;
      esac
   else set -- "$on_apps/"*.desktop; fi
   # (where one of the user's own was saved, that one comes back in its place)
   if [ ! -L "$on_dir/backup" ] && [ ! -L "$on_dir/backup/applications" ]; then
      for on_e in "$on_dir/backup/applications/"*.desktop; do set -- "$@" "$on_apps/${on_e##*/}"; done
   fi
   for on_e in "$@"; do
      [ -f "$on_e" ] && [ ! -L "$on_e" ] && grep -qsF -e 'X-Cinder=true' -e 'Comment=Discord with Cinder' "$on_e" || continue
      on_l=$(sed -n 's|^Exec="\{0,1\}\([^"]*/cinder\)"\{0,1\} .*|\1|p' "$on_e" | head -n 1)
      [ -z "$on_l" ] || ! other_owner "$on_dir" "$on_e" "$on_l" || return 0
   done
   return 0
}

# other_owner DIR WHAT LAUNCHER: 0, with the reason printed, when LAUNCHER is for a Cinder in another folder than DIR.
other_owner() {
   oo_dir=$(launcher_value "$3" data)
   [ -n "$oo_dir" ] && ! same_folder "$oo_dir" "$1" || return 1
   if [ -f "$(launcher_value "$3" cli)" ]; then
      oo_run="python3 $(sh_quote "$1/app/patcher/linux.py")"
      [ ! -f "$1/install.sh" ] || oo_run="sh $(sh_quote "$1/install.sh")"
      printf '%s\n' "$2 belongs to the Cinder in $oo_dir, not to the one in $1. Nothing was changed. Uninstall that one first, then this one:" \
         "$(whole "$(sh_quote "$3") --uninstall")" "$(whole "CINDER_DATA_DIR=$(sh_quote "$1") $oo_run --uninstall")"
   elif disk_away "$oo_dir"; then
      printf '%s\n' "$2 belongs to the Cinder in $oo_dir, and that folder is not there. Is its disk connected? Nothing was changed. Connect it and uninstall that one first. If it is gone for good, delete $3 yourself, then try again."
   else return 1; fi
}

# mounted_in DIR (a real path): is another disk or folder mounted there, or anywhere below it? Yes too when
# that cannot be found out.
mounted_in() {
   if [ -r /proc/self/mountinfo ]; then
      # (the kernel writes a space, a tab and a backslash in a path as \040, \011 and \134)
      mi_dir=$(printf '%s' "$1" | LC_ALL=C sed 's/\\/\\134/g; s/ /\\040/g; s/	/\\011/g')
      LC_ALL=C MI_DIR=$mi_dir awk 'BEGIN { d = ENVIRON["MI_DIR"] } $5 == d || index($5, d "/") == 1 { f = 1 } END { exit !f }' /proc/self/mountinfo
   else
      mi_all=$(mount 2>/dev/null | sed -n 's/^.* on \(\/.*\) (.*$/\1/p')
      [ -n "$mi_all" ] || return 0
      printf '%s\n' "$mi_all" | LC_ALL=C MI_DIR=$1 awk 'BEGIN { d = ENVIRON["MI_DIR"] } $0 == d || index($0, d "/") == 1 { f = 1 } END { exit !f }'
   fi
   [ $? != 1 ]
}

# deletable DIR: may this folder go with everything in it, as far as its place is concerned? Never a
# link, the root, the home folder, one with another disk mounted in it, or a folder above one of these.
# Nor one with a line break in its path.
# Whether it is Cinder's is for the caller to know.
deletable() {
   [ -d "$1" ] && [ ! -L "$1" ] || return 1
   dl_real=$(cd "$1" 2>/dev/null && pwd -P) || return 1
   dl_home=${home:-${HOME:?}}
   dl_home=$(cd "$dl_home" 2>/dev/null && pwd -P) || dl_home=${home:-$HOME}
   case $dl_real in / | // | '') return 1 ;; esac
   case $1$dl_real in *"
"*) return 1 ;; esac   # (the list of mounts writes a line break in another way)
   case "${dl_home%/}/" in "$dl_real"/*) return 1 ;; esac
   ! mounted_in "$dl_real"
}

# remove_tree DIR: deletes a folder of Cinder's, and says so when it is not gone afterwards. Dry run: only says it.
remove_tree() {
   [ -z "$dry_run" ] || { act rm -rf "$1"; return 0; }
   there "$1" || return 0
   deletable "$1" || { echo "left $1 alone: it is a link, your home folder, or another disk is (or may be) mounted in it"; return 1; }
   rm -rf "$1"
   ! there "$1" || { echo "could not delete all of $1"; return 1; }
}

# cinders_phoenix DIR: a Phoenix this script put there (its marker file), and not a link to one.
cinders_phoenix() { [ -d "$1" ] && [ ! -L "$1" ] && [ -f "$1/.cinder-phoenix" ] && [ ! -L "$1/.cinder-phoenix" ]; }

# holds_discord DIR: is DIR, or something in it, the Discord app this script downloaded or the one Cinder starts? Or one
# that an earlier uninstall kept: its marker, or the one from kept_phoenix, is all that still tells.
holds_discord() {
   hd_dir=$(cd "$1" 2>/dev/null && pwd -P) || return 1
   [ -z "$(find "$hd_dir" -type f \( -name .cinder-phoenix -o -name .cinder-keep \) 2>/dev/null | head -n 1)" ] || return 0
   for hd in "${prev_owned:-}" "${prev_phoenix:-}"; do
      [ -n "$hd" ] && there "$hd" || continue
      [ -d "$hd" ] || hd=$(dirname "$(readlink -f "$hd" 2>/dev/null || printf '%s' "$hd")")
      case $(cd "$hd" 2>/dev/null && pwd -P) in "$hd_dir" | "$hd_dir"/*) return 0 ;; esac
   done
   return 1
}

# phoenix_list DIR OUT: what is in this Phoenix folder, a sorted line each: a file with its checksum, a link with its
# target, a folder. Without Cinder's own two files. 1: not all of it could be read.
phoenix_list() {
   (cd "$1" && LC_ALL=C && export LC_ALL &&
      find . -type f ! -path ./.cinder-phoenix ! -path ./.cinder-phoenix-files -exec cksum '{}' + &&
      find . -type l -exec sh -c 'for l; do t=$(readlink "$l") && printf "link %s\t%s\n" "$l" "$t" || exit 1; done' sh '{}' + &&
      find . -type d ! -name . -exec printf 'dir %s\n' '{}' + &&
      find . ! -type f ! -type l ! -type d -exec printf 'other %s\n' '{}' +) >"$2.raw" && LC_ALL=C sort "$2.raw" >"$2"
}

# save_phoenix_list DIR LIST: keeps the list in the folder: what in there is Cinder's to delete.
save_phoenix_list() {
   cp "$2" "$1/.cinder-phoenix-files.new" && mv -f "$1/.cinder-phoenix-files.new" "$1/.cinder-phoenix-files" && return 0
   rm -f "$1/.cinder-phoenix-files.new"
   return 1
}

# untouched_phoenix DIR: a download from before there was a list: is nothing in it newer than its marker, which was
# written right after the unpacking? A file or folder that was added, changed or moved in is (its ctime), and so is the
# folder that something was added to or taken from. No when that cannot be found out, or when the clock was wrong.
untouched_phoenix() {
   : >"$work/phx.clock" || return 1
   [ -z "$(find "$1/.cinder-phoenix" -newer "$work/phx.clock" 2>&1 || echo x)" ] &&
      [ -z "$(cd "$1" 2>&1 && find . ! -name . ! -path ./.cinder-phoenix -cnewer ./.cinder-phoenix 2>&1 || echo x)" ]
}

# take_phoenix DIR: deletes what this script's download put into this folder (cinders_phoenix), and the folder when nothing
# else is in it. 2: something else is, and stays ($work/phx.why says what). 1: it could not be done, or be found out.
take_phoenix() {
   deletable "$1" || { echo "left $1 alone: it is a link, your home folder, or another disk is (or may be) mounted in it"; return 1; }
   tp_was=$work/phx.was tp_now=$work/phx.now tp_old=
   phoenix_list "$1" "$tp_now" || { echo "left $1 alone: could not read everything in it"; return 1; }
   if [ -f "$1/.cinder-phoenix-files" ] && [ ! -L "$1/.cinder-phoenix-files" ]; then
      LC_ALL=C sort "$1/.cinder-phoenix-files" >"$tp_was" || return 1
   elif untouched_phoenix "$1"; then
      # (written down before the first file goes: a second try has to know them)
      cp "$tp_now" "$tp_was" && save_phoenix_list "$1" "$tp_was" || return 1
   else
      : >"$tp_was" || return 1
      tp_old=1
   fi
   LC_ALL=C comm -13 "$tp_was" "$tp_now" >"$work/phx.theirs" && LC_ALL=C comm -12 "$tp_was" "$tp_now" >"$work/phx.ours" || return 1
   if [ -z "$tp_old" ] && [ ! -s "$work/phx.theirs" ]; then
      # (the marker and the list last: without them a second try would not touch the folder)
      find "$1" -mindepth 1 -maxdepth 1 ! -name .cinder-phoenix ! -name .cinder-phoenix-files -exec rm -rf '{}' + && rm -rf "$1" && ! there "$1" && return 0
      echo "could not delete all of $1"
      return 1
   fi
   if [ -n "$tp_old" ]; then
      echo "something in it was added or changed after the download, and there is no list of what was in that download, so the whole Discord app stays" >"$work/phx.why"
      return 2
   fi
   while IFS= read -r tp; do
      case $tp in
         "dir "* | "other "*) continue ;;
         "link "*) tp=${tp#link } tp=${tp%%"	"*} ;;
         *) tp=${tp#* } tp=${tp#* } ;;
      esac
      case $tp in ./*) rm -f "$1/$tp" || { echo "could not delete $1/$tp"; return 1; } ;; esac
   done <"$work/phx.ours"
   LC_ALL=C sort -r "$work/phx.ours" | while IFS= read -r tp; do
      case $tp in "dir ./"*) rmdir "$1/${tp#dir }" 2>/dev/null ;; esac
   done
   echo "Cinder did not put this there: $(ls -A "$1" | grep -vxF -e .cinder-phoenix -e .cinder-phoenix-files | head -n 5 | tr '\n' ',' | sed 's/,$//; s/,/, /g')" >"$work/phx.why"
   return 2
}

# kept_phoenix DIR: the folder that take_phoenix left something in is the user's from now on. Said after the steps (kept_note).
# In Cinder's data folder it gets a .cinder-keep, as install.ps1 gives one: a later --purge deletes themes and userplugins whole.
kept_phoenix() {
   if [ -d "${state_dir:-}" ]; then
      kp_dir=$(cd "$1" && pwd -P) && kp_data=$(cd "$state_dir" && pwd -P) || return 1
      case $kp_dir in "$kp_data"/*)
         echo "Discord's app was in this folder. Cinder left what else is in it, and never deletes it." >"$1/.cinder-keep" || return 1 ;;
      esac
   fi
   rm -f "$1/.cinder-phoenix" "$1/.cinder-phoenix-files" || return 1
   echo "kept $1: $(cat "$work/phx.why")"
   printf 'kept %s: %s. Look through it, then move or delete it yourself.\n' "$(tilde "$1")" "$(cat "$work/phx.why")" >>"$work/phx.kept"
}

kept_note() {
   [ -n "${work:-}" ] && [ -s "$work/phx.kept" ] || return 0
   kn_msg=$(cat "$work/phx.kept")
   rm -f "$work/phx.kept"
   warn "$kn_msg"
   win_result="${win_result:+$win_result
}! $kn_msg"
}

# clear_old DIR: a Phoenix folder moved aside (phoenix_aside, or one that crashed: patcher/linux_discord.py failed) goes if it is
# Cinder's, or empty. What the user put into it is kept in a folder called like the app with .kept at the end. 1: something is
# still there, also while a program runs from it.
clear_old() {
   there "$1" || return 0
   [ -z "$(programs_in "$1")" ] || return 1
   if cinders_phoenix "$1"; then
      co_rc=0; take_phoenix "$1" || co_rc=$?
      if [ "$co_rc" = 2 ]; then
         co_n=$(basename "$1") co_n=${co_n#.} co_i=1
         case $co_n in *.cinder-old) co_n=${co_n%.cinder-old} ;; *.cinder-next.bad) co_n=${co_n%.cinder-next.bad} ;; *) co_n=${co_n%.cinder-failed*} ;; esac
         co_to=$(dirname "$1")/$co_n.kept co_n=$co_to
         while there "$co_to"; do co_i=$((co_i + 1)); co_to=$co_n-$co_i; done
         mv "$1" "$co_to" && kept_phoenix "$co_to"
      fi
   else rmdir "$1" 2>/dev/null; fi
   ! there "$1"
}

detect_system() {
   os=${CINDER_TEST_OS:-}
   if [ -z "$os" ]; then
      case $(uname -s) in
         Linux) os=linux ;;
         Darwin) os=macos ;;
         MINGW* | MSYS* | CYGWIN*) die "on Windows, use install.ps1 (see the README)" ;;
         *) die "Cinder has no build for $(uname -s)" ;;
      esac
   fi
   [ -n "${CINDER_TEST_OS:-}" ] && [ -z "$dry_run" ] && die "CINDER_TEST_OS is for --dry-run only"
   home=${CINDER_TEST_HOME:-$HOME}
   if [ "$os" = linux ]; then
      data_home=${XDG_DATA_HOME:-$home/.local/share} not_used=
      # (not a full path, or the own folder of a Snap or Flatpak app whose terminal this is: linux.py's unusable_data_home)
      case $data_home in "$home"/snap/* | "$home"/.var/app/*) not_used=$data_home ;; /*) ;; *) not_used=$data_home ;; esac
      [ -z "${CINDER_TEST_HOME:-}$not_used" ] || data_home=$home/.local/share
      bindir=$home/.local/bin
      state_dir=${CINDER_DATA_DIR:-$data_home/cinder}
      [ -n "${CINDER_TEST_HOME:-}" ] && state_dir=$data_home/cinder
      # An install that was started with CINDER_DATA_DIR, or in a terminal with another XDG_DATA_HOME: its `cinder` command
      # says where it is (linux.py's data_dir looks there too).
      if [ -z "${CINDER_DATA_DIR:-}${CINDER_TEST_HOME:-}" ] && [ ! -f "$state_dir/linux.json" ]; then
         ds_dir=$(launcher_value "$bindir/cinder" data)
         case $ds_dir in /*) [ ! -f "$ds_dir/linux.json" ] || state_dir=$ds_dir ;; esac
      fi
      [ -n "${CINDER_TEST_HOME:-}" ] || check_state_dir
      # Where the menu entries of the installed Cinder are: linux.json says it, else perhaps beside the data folder.
      entries=$(record_field "$state_dir" applications)
      case $entries in /*) ;; *) entries=$(dirname "$state_dir")/applications ;; esac
      owned_default=$home/.local/opt/cinder-phoenix
   else
      state_dir="$home/Library/Application Support/Cinder"
      owned_default=$home/Applications
      data_home=$home/.local/share entries=$home/.local/share/applications
      bindir=$home/.local/bin
      discord_root="$home/Library/Application Support/discord"
   fi
   conf=$state_dir/install.conf
   uname_arch=${CINDER_TEST_ARCH:-$(uname -m)}
   case $uname_arch in x86_64 | amd64) uname_arch=x86_64 ;; aarch64 | arm64) uname_arch=arm64 ;; esac
   arch=$uname_arch arch_how="uname -m"
   if [ "$os" = macos ] && [ -z "${CINDER_TEST_ARCH:-}" ] && [ "$(sysctl -n hw.optional.arm64 2>/dev/null)" = 1 ]; then
      arch=arm64 arch_how="sysctl hw.optional.arm64"   # also under Rosetta, where uname says x86_64
   fi
   # The installers' os-arch names: Linux uses aarch64, macOS arm64.
   [ "$os" = linux ] && [ "$arch" = arm64 ] && arch=aarch64
   osarch=$os-$arch
   if [ "$os" = linux ]; then      # what every desktop has, but a small system may not: all of it in one message
      if [ "$action" != uninstall ] && [ -z "$dry_run" ] && is_linux_here; then   # (Alpine, with few of them: that Discord can't run there comes first)
         libc_kind
         [ "$libc_is" != musl ] || discord_can_run
      fi
      dt_miss='' dt_need='awk find'
      if [ "$action" != uninstall ]; then   # (which downloads and unpacks nothing)
         need curl || need wget || dt_miss=' curl'
         dt_need="$dt_need gzip"
      fi
      for dt_t in $dt_need; do need "$dt_t" || dt_miss="$dt_miss $dt_t"; done
      if [ -n "$dt_miss" ]; then
         # shellcheck disable=SC2086  # feature names, one word each
         dt_h=$(pkg_hint $dt_miss)
         case $dt_h in sudo*) dt_h="Install it with: $dt_h" ;; *) dt_h="Please $dt_h" ;; esac
         die "Cinder needs: ${dt_miss# }. $dt_h
  then run this installer again."
      fi
   fi
   if ! need curl; then
      # (an uninstall downloads nothing)
      [ "$action" = uninstall ] || need wget || die "needs curl or wget"
      [ "$action" = uninstall ] || wget_fits ||
         die "this wget can't be limited to https with TLS 1.2 or newer. Install curl or GNU Wget 1.16.1 or newer, then run this again"
   fi
   if command -v sha256sum >/dev/null 2>&1; then sha_cmd=sha256sum
   elif command -v shasum >/dev/null 2>&1; then sha_cmd="shasum -a 256"
   else die "needs sha256sum or shasum"; fi
   prev_mode='' installed_version='' prev_phoenix='' prev_owned='' prev_part='' prev_channel='' paused_build='' skipped_build='' seen_build=''
   conf_get mode prev_mode
   conf_get version installed_version
   conf_get phoenix prev_phoenix
   conf_get phoenix_owned prev_owned
   conf_get part_of prev_part
   conf_get channel prev_channel
   read_paused
   conf_get skipped skipped_build
   conf_get discord_build seen_build
   # Installed some other way (the GUI installer, install-linux.sh): its version, and say so.
   other_install=''
   # A checkout installed over this script's install (linux.py --install from it names it in
   # linux.json's "source"; an install from this script drops that): install.conf is not what is
   # installed, so it is neither "up to date" nor this script's to check.
   from_checkout=''
   if [ "$os" = linux ] && grep -q '"source":' "$state_dir/linux.json" 2>/dev/null; then installed_version='' from_checkout=1; fi
   if [ -z "$installed_version" ]; then
      if [ "$os" = macos ] && [ -f "$home/Applications/Cinder.app/Contents/Info.plist" ]; then
         installed_version=$(plist_version "$home/Applications/Cinder.app")
      elif [ "$os" = linux ] && [ -f "$state_dir/linux.json" ]; then
         installed_version=$(sed -n 's/^ *"version": *"\([^"]*\)".*/\1/p' "$state_dir/linux.json" | head -n 1)
      fi
      [ -n "$installed_version" ] && other_install=1
   fi
}

need() { command -v "$1" >/dev/null 2>&1; }

# ---- the pause: one place, the data folder's `paused` file (line 1 the Discord build, line 2 on
# Linux `stat -Lc '%s %Y %i'` of the binary it was paused for). The launchers read it at every start
# (linux.py's shell launcher, cinder_mac.py). Scripts before it was the only place also wrote a
# `paused=` line to install.conf; that line is not read (without the file the launcher never paused)
# and conf_set drops it.
read_paused() { paused_build=$(sed -n 1p "$state_dir/paused" 2>/dev/null); }

# pause_for BUILD: Cinder stays off for this Discord build until a release supports it.
pause_for() {
   pf_b=
   [ "$os" = linux ] && [ -n "$phx" ] && pf_b=$(stat -Lc '%s %Y %i' "$phx" 2>/dev/null)
   if [ -n "$dry_run" ]; then vlog "would write $state_dir/paused: $1"
   else (umask 077 && mkdir -p "$state_dir") && printf '%s\n%s\n' "$1" "$pf_b" >"$state_dir/paused"; fi
   conf_set discord_build "$1"
   paused_build=$1
}

unpause() {
   if [ -e "$state_dir/paused" ]; then act rm -f "$state_dir/paused"; fi
   paused_build=
}

conf_get() {
   v=$(sed -n "s/^$1=//p" "$conf" 2>/dev/null | tail -n 1)
   eval "$2=\$v"
}

# conf_set KEY VALUE ... : rewrites install.conf with these keys changed (dry run: only says so).
conf_set() {
   if [ -n "$dry_run" ]; then vlog "would set in $conf: $(visible "$*")"; return 0; fi
   (umask 077 && mkdir -p "$state_dir")
   # (without the `paused=` line older scripts kept: the pause is the paused file, see read_paused)
   cs_keys=paused cs_new=
   while [ $# -ge 2 ]; do
      # (one line for each: a path with a line break in it is only in linux.json)
      case $2 in *"
"*) cs_value= ;; *) cs_value=$2 ;; esac
      cs_keys="$cs_keys|$1"
      [ "$1=$cs_value" = part_of= ] || cs_new="$cs_new$1=$cs_value
"   # (parts_done)
      shift 2
   done
   cs_old=   # (one that can't be read is not an empty one: it stays)
   if [ -f "$conf" ]; then cs_old=$(LC_ALL=C grep -Ev "^($cs_keys)=" "$conf") || [ $? = 1 ] || return 1; fi
   printf '%s%s' "${cs_old:+$cs_old
}" "$cs_new" | put_whole "$conf"
}

# put_whole FILE: stdin becomes this file, or it stays as it is: also when another process (the launcher, the
# self-update) writes it too, or the disk is full. As whole() in patcher/keep.py.
put_whole() {
   pw_new=$(mktemp "$(dirname "$1")/.$(basename "$1").XXXXXX" 2>/dev/null) || return 1
   if cat >"$pw_new" 2>/dev/null && [ ! -d "$1" ] && mv -f "$pw_new" "$1"; then return 0; fi
   rm -f "$pw_new"
   return 1
}

sha256() { $sha_cmd "$1" | cut -d' ' -f1; }

# act CMD ARGS...: runs a command that changes the system; with --dry-run only logs it.
act() {
   if [ -n "$dry_run" ]; then vlog "would run: $(visible "$*")"; return 0; fi
   vlog "+ $(visible "$*")"
   "$@"
}

# ---- architecture of a binary: ELF e_machine, or what `file` says about a Mach-O.
binary_arch() {
   magic=$(od -An -tx1 -N4 "$1" 2>/dev/null | tr -d ' \n')
   case $magic in
      7f454c46)
         m=$(od -An -tx1 -j18 -N2 "$1" | tr -d ' \n')
         case $m in 3e00) echo x86_64 ;; b700) echo aarch64 ;; *) echo "unknown-elf-$m" ;; esac ;;
      cffaedfe | cafebabe | cefaedfe)
         f=$(file -b "$1" 2>/dev/null)
         case $f in *arm64*x86_64* | *x86_64*arm64*) echo universal ;; *arm64*) echo arm64 ;; *x86_64*) echo x86_64 ;; *) echo unknown ;; esac ;;
      *) echo unknown ;;
   esac
}

# ===================================================================== downloads

# Local release files stand in for https: with --dry-run, or (testing) CINDER_ALLOW_LOCAL=1.
local_ok() { [ -n "$dry_run" ] || [ "${CINDER_ALLOW_LOCAL:-}" = 1 ]; }

# check_base: CINDER_BASE_URL must be https (a local folder or file:// only as local_ok allows).
check_base() {
   case $CINDER_BASE_URL in
      https://*) return 0 ;;
   esac
   if local_ok && [ -d "${CINDER_BASE_URL#file://}" ]; then
      [ -z "$dry_run" ] && warn "CINDER_ALLOW_LOCAL=1: installing from the local folder ${CINDER_BASE_URL#file://} (for testing)"
      return 0
   fi
   die "CINDER_BASE_URL must be https:// (a local folder only with --dry-run or, for testing, CINDER_ALLOW_LOCAL=1), not $CINDER_BASE_URL"
}

# The base install.conf keeps: not one from the environment (a test server, a local folder).
saved_base() { [ "$CINDER_BASE_URL" = "$CINDER_DEFAULT_BASE" ] && printf '%s' "$CINDER_BASE_URL"; return 0; }

# fetch_small URL DEST MAX: fetch for a file of at most MAX bytes (a multiple of 512). More of it is never written.
fetch_small() {
   net_max=$3
   fetch "$1" "$2" 2>"$work/net.txt"   # (the limit is for every file it writes, and the log may be longer)
   fs_rc=$?
   net_max=
   cat "$work/net.txt" >&2
   rm -f "$work/net.txt"
   [ "$fs_rc" = 0 ] || return "$fs_rc"
   [ "$(wc -c <"$2")" -le "$3" ] || { vlog "more than $3 bytes"; return 1; }
}

# limited COMMAND...: it can't write files over net_max bytes, if that is set.
LIMIT='ulimit -f "$1" 2>/dev/null; shift; exec "$@"'
limited() {
   if [ -n "${net_max:-}" ]; then sh -c "$LIMIT" sh $((net_max / 512)) "$@"; else "$@"; fi
}

# fetch URL DEST: one file, https only. With --dry-run, local paths and fixture folders stand in.
fetch() {
   f_url=$1 f_dest=$2
   case $f_url in
      https://*) ;;
      *)
         if local_ok && [ -f "${f_url#file://}" ]; then cp "${f_url#file://}" "$f_dest"; return; fi
         vlog "refusing $f_url (not https)"
         return 1 ;;
   esac
   if [ -n "$dry_run" ] && [ -n "${CINDER_FIXTURES:-}" ]; then
      f_src=$(fixture_path "$f_url")
      if [ -n "${CINDER_TEST_SLOW:-}" ]; then
         # a network-speed copy, so a recording shows the progress bar (64 KB every 50 ms)
         f_i=0 f_n=$((($(wc -c <"$f_src") + 65535) / 65536))
         : >"$f_dest"
         while [ $f_i -lt $f_n ]; do
            dd if="$f_src" bs=65536 skip=$f_i count=1 2>/dev/null >>"$f_dest"
            f_i=$((f_i + 1))
            sleep 0.05
         done
         return 0
      fi
      cp "$f_src" "$f_dest"
      return
   fi
   vlog "GET $f_url"
   if [ -n "${net_by:-}" ]; then   # a launcher waits (do_check_update): retries and all, done by then
      f_left=$((net_by - $(date +%s)))
      [ "$f_left" -gt 0 ] || { vlog "no time left for it"; return 1; }
      if need curl; then
         by_deadline curl -fsSL --proto '=https' --proto-redir '=https' --tlsv1.2 --max-time "$f_left" --retry 2 --retry-max-time "$f_left" -o "$f_dest" "$f_url"
      else wget_https "$f_url" "$f_dest"; fi
      return
   fi
   if need curl && [ -n "${net_on:-}" ]; then
      curl -fsSL --proto '=https' --proto-redir '=https' --tlsv1.2 --connect-timeout 30 --speed-limit 1 --speed-time "$FETCH_STALL" \
         -w '%{http_code}' -C - -o "$f_dest" "$f_url" >"$work/http.txt"
      f_rc=$? net_code=$(cat "$work/http.txt")
      return "$f_rc"
   fi
   if need curl; then limited curl -fsSL --proto '=https' --proto-redir '=https' --tlsv1.2 --retry 2 -o "$f_dest" "$f_url"
   else wget_https "$f_url" "$f_dest"; fi
}

# fetch_on URL DEST SIZE SHA256: fetch for Discord's package, which is too big to begin again each time a connection breaks.
# It goes on with what is in DEST (net_on), up to FETCH_TRIES times in a row without getting further, and waits longer each
# time. When all of it is there already, nothing is downloaded. One that hangs for FETCH_STALL seconds is a broken one. A file
# made of parts is checked here: when it is wrong (it changed on the server meanwhile, say), and when the server can't go on in
# the middle, it comes as a whole. $work/again is what download shows meanwhile. 1: more tries don't help. 2: no more tries.
FETCH_TRIES=5 FETCH_WAIT=3 FETCH_STALL=60
fetch_on() {
   net_on=1 fo_try=1 fo_wait=$FETCH_WAIT fo_whole='' fo_most=$(size_of "$2")
   while :; do
      fo_had=$(size_of "$2") net_code=''
      if [ -z "$fo_whole" ] && [ "$fo_had" != 0 ] && { [ "${3:-0}" = 0 ] || [ "$fo_had" = "$3" ]; } && [ "$(sha256 "$2")" = "$4" ]; then touch "$2"; return 0; fi
      if [ -n "$fo_whole" ] || { [ "${3:-0}" != 0 ] && [ "$fo_had" -ge "$3" ]; }; then rm -f "$2"; fo_had=0; fi
      fetch "$1" "$2"
      fo_rc=$? fo_has=$(size_of "$2")
      [ "$fo_has" = 0 ] || touch "$2"   # (wget gives it the server's date, and phoenix_leftovers goes by it)
      if [ "$fo_rc" = 0 ] || { [ "$fo_has" != 0 ] && [ "$fo_has" = "${3:-}" ]; }; then
         if [ "$fo_had" = 0 ] || [ "$(sha256 "$2")" = "$4" ]; then return 0; fi
         vlog "the parts of it are not one file: all of it again"
         fo_whole=1
         continue
      fi
      vlog "stopped at $fo_has bytes (code $fo_rc${net_code:+, HTTP $net_code})"
      case $fo_rc:$net_code in
         33:* | *:416)   # (the server has no parts, or no such part)
            [ "$fo_had" != 0 ] || return 1
            fo_whole=1
            continue ;;
         *:408 | *:425 | *:429) ;;
         3:* | 23:* | 60:* | *:4??) return "$fo_rc" ;;   # (it can't be written, or isn't there; an unknown certificate)
      esac
      if [ -z "$fo_whole" ] && [ "$fo_has" -ge $((fo_most + 1000000)) ]; then fo_try=1 fo_wait=$FETCH_WAIT; fi
      [ "$fo_has" -le "$fo_most" ] || fo_most=$fo_has
      [ "$fo_try" -lt "$FETCH_TRIES" ] || return 2
      fo_try=$((fo_try + 1))
      if [ "$fo_has" = 0 ]; then fo_said="The download didn't start."; else fo_said="The download stopped at $(human "$fo_has")."; fi
      printf '%s Trying again in %s seconds (%s of %s).' "$fo_said" "$fo_wait" "$fo_try" "$FETCH_TRIES" >"$work/again"
      sleep "$fo_wait"
      rm -f "$work/again"
      fo_wait=$((fo_wait * 2))
   done
}

size_of() { if [ -f "$1" ]; then wc -c <"$1" | tr -d ' '; else echo 0; fi; }

# wget_https URL DEST: only follows https redirects, as curl does with --proto-redir. wget takes one step
# at a time (--max-redirect=0) and says with -S where the next one is: its --https-only doesn't count for redirects.
# In wget2 (Fedora's wget) it does, and -S says nothing about a redirect without a text, so wget2 follows them itself.
# People share the log, so only the status and the site a redirect leads to go into it.
wget_https() {
   wh_url=$1 wh_n=0 wh_steps="-S --max-redirect=0"
   case $(wget --version 2>/dev/null) in   # (--no-quiet: it says the server's code only then)
      *"GNU Wget2"*) wh_steps="--max-redirect=10 --no-metalink${net_on:+ --no-quiet}" ;;
   esac
   wh_tls=$(wget_tls)
   if [ -n "${net_on:-}" ]; then wh_steps="$wh_steps -c --tries=1 --timeout=$FETCH_STALL"   # (fetch_on)
   else : >"$2" || return 1; fi   # (nothing old may look like the answer)
   while [ "$wh_n" -lt 10 ]; do
      wh_n=$((wh_n + 1))
      if [ -n "${net_by:-}" ]; then
         wh_left=$((net_by - $(date +%s)))
         [ "$wh_left" -gt 0 ] || { vlog "no time left for it"; return 1; }
         by_deadline wget -q --https-only --secure-protocol="$wh_tls" $wh_steps --timeout="$wh_left" --tries=1 -O "$2" "$wh_url" 2>"$work/wget.txt"
      else limited wget -q --https-only --secure-protocol="$wh_tls" $wh_steps -O "$2" "$wh_url" >"$work/wget.txt" 2>&1; fi
      wh_rc=$?
      LC_ALL=C sed -n 's!^ *\(HTTP/[0-9.]\{1,3\} [0-9]\{3\}\).*!\1!p' "$work/wget.txt" >>"$log"
      net_code=$(LC_ALL=C sed -n -e 's!^ *HTTP/[0-9.]\{1,3\} \([0-9]\{3\}\).*!\1!p' \
         -e 's!^[^][0-9/:]* \([1-5][0-9][0-9]\) .*\[https:.*!\1!p' "$work/wget.txt" | tail -n 1)   # (the second: wget2)
      wh_to=$(tr -d '\r' <"$work/wget.txt" | LC_ALL=C sed -n 's/^ *[Ll][Oo][Cc][Aa][Tt][Ii][Oo][Nn]: *\([^ ]*\).*/\1/p' | tail -n 1)
      rm -f "$work/wget.txt"
      if [ "$wh_rc" = 0 ]; then
         [ -s "$2" ] && return 0
         vlog "nothing came: an empty file, too many redirects or one that isn't https"   # (no error for wget2)
         return 1
      fi
      case $wh_to in
         '') vlog "wget ended with $wh_rc"; return "$wh_rc" ;;
         https://*) wh_url=$wh_to ;;
         //*) wh_url=https:$wh_to ;;
         /*) wh_host=${wh_url#https://} wh_url=https://${wh_host%%/*}$wh_to ;;
         *) wh_to=$(web_site "$wh_to"); vlog "redirected to ${wh_to:-another address} (not https)"; return 1 ;;
      esac
      vlog "redirected to $(web_site "$wh_url")"
   done
   vlog "too many redirects"
   return 1
}

# web_site URL: only its scheme, name and port. Nothing for an address without a site.
web_site() { printf '%s\n' "$1" | LC_ALL=C sed -n 's!^\([A-Za-z]*://\)\([^/?#]*@\)\{0,1\}\([A-Za-z0-9.-]*\(:[0-9]*\)\{0,1\}\).*!\1\3!p'; }

# wget_tls: the value of --secure-protocol for TLS 1.2 or newer. That is TLSv1_2 in wget (built with OpenSSL before
# 1.1.0 it uses exactly 1.2) and in wget2. The first wget2 (Debian 12's 1.99.1) doesn't know that name, gives it to
# GnuTLS as it is and then can't connect at all, so it gets what newer ones make of it.
wget_tls() {
   case $(wget --version 2>/dev/null) in
      *"GNU Wget2 1.99."[01]*) echo NORMAL:-VERS-SSL3.0:-VERS-TLS1.0:-VERS-TLS1.1 ;;
      *) echo TLSv1_2 ;;
   esac
}

# wget_fits: does this wget know the options of wget_https? An old or small one doesn't, and says so before --version.
wget_fits() { wget --https-only --secure-protocol=TLSv1_2 --max-redirect=0 --version >/dev/null 2>&1; }

# by_deadline COMMAND...: ended at $net_by whatever it does. curl's own limit is per try, and wget's only
# counts silence. (Not timeout(1): macOS and small systems have none.)
by_deadline() {
   if [ -n "${net_max:-}" ]; then sh -c "$LIMIT" sh $((net_max / 512)) "$@" &
   else "$@" & fi
   step_pid=$!   # cleanup ends it too
   while kill -0 "$step_pid" 2>/dev/null; do
      if [ "$(date +%s)" -ge "$net_by" ]; then
         vlog "no answer in time"
         kill -9 "$step_pid" 2>/dev/null
         break
      fi
      sleep 0.1 2>/dev/null || sleep 1
   done
   wait "$step_pid" 2>/dev/null
   bd_rc=$? step_pid=
   return "$bd_rc"
}

# A URL's stand-in under CINDER_FIXTURES (dry run): the URL minus https://; Discord's API by its query.
fixture_path() {
   case $1 in
      "$DISCORD_API"*)
         q=${1#*\?}
         printf '%s/api/%s.json' "$CINDER_FIXTURES" "$(printf '%s' "$q" | sed 's/[^A-Za-z0-9]/-/g')" ;;
      *) printf '%s/%s' "$CINDER_FIXTURES" "${1#https://}" ;;
   esac
}

# net_why CODE: the end of the message about something that could not be downloaded, by how curl or wget ended.
NET_HINT="Check your internet connection, then run this again."
net_why() {
   nw_code=${1:-}
   if [ -n "${net_by:-}" ]; then printf ' (within %s s; Discord starts without this check)' "$CHECK_NET_SECS"
   elif disk_full=$(full_disk); then printf ': %s' "$disk_full"
   elif [ "$nw_code" = 22 ] || [ "$nw_code" = 8 ]; then printf '. The server did not send it. Run this again later.'
   elif [ "$nw_code" = 23 ] || [ "$nw_code" = 3 ]; then printf ': it could not be written to the disk. Is there room for it?'
   else printf '. %s' "$NET_HINT"; fi
}

# download STEP URL DEST SIZE SHA256 [on]: with a progress bar in the status line, then size and hash
# checks. Never leaves a file that failed them. on: with fetch_on, from what is in DEST; what there is of it when that gives
# up stays there for the next run.
download() {
   d_n=$1 d_url=$2 d_dest=$3 d_size=$4 d_sha=$5
   eval "st_state_$d_n=run"
   start=$(now10)
   redraw "$d_n"
   win_step "$d_n"
   d_on=${6:-} d_wrong='' d_said='' d_log=$(wc -l <"$log")
   rm -f "$work/again"
   [ -n "$d_on" ] || rm -f "$d_dest"
   last=$(size_of "$d_dest")
   (win_sub=1; if [ -n "$d_on" ]; then fetch_on "$d_url" "$d_dest" "$d_size" "$d_sha"; else fetch "$d_url" "$d_dest"; fi) 7>&- >>"$log" 2>&1 &
   pid=$! step_pid=$!
   lastt=$start speed=0 d_tick=0
   frames=$g_spin
   while kill -0 "$pid" 2>/dev/null; do
      for f in $frames; do
         kill -0 "$pid" 2>/dev/null || break
         got=$(size_of "$d_dest")
         t=$(now10)
         [ "$got" -ge "$last" ] || last=$got   # (it began again)
         if [ $((t - lastt)) -ge 5 ]; then speed=$(((got - last) * 10 / (t - lastt))); last=$got lastt=$t; fi
         d_again=''
         [ ! -f "$work/again" ] || d_again=$(cat "$work/again" 2>/dev/null)
         if [ -n "$d_again" ] && [ "$d_again" != "$d_said" ]; then
            d_said=$d_again
            [ -n "$plan_drawn" ] || say "    $d_again"
            [ -z "${win_on:-}" ] || win_say "$d_again"
         fi
         if [ -n "$plan_drawn" ]; then
            redraw "$d_n" "$f"
            if [ -n "$d_again" ]; then status_line "$(scan_fit "$d_again" 4)"
            else status_line "$(progress_bar "$got" "${d_size:-0}" "$speed")"; fi
         elif [ -n "${win_on:-}" ] && [ -z "$d_again" ] && [ $((d_tick % 10)) = 0 ] && [ "${d_size:-0}" != 0 ]; then
            win_say "$(human "$got") of $(human "$d_size")"
         fi
         d_tick=$((d_tick + 1))
         sleep 0.1 2>/dev/null || sleep 1
      done
   done
   wait "$pid"
   rc=$? step_pid=
   status_line ''
   d_why=": the file is not the one this release names. Run this again later."
   if [ "$rc" = 0 ]; then
      got=$(wc -c <"$d_dest" | tr -d ' ')
      if [ -n "$d_size" ] && [ "$d_size" != 0 ] && [ "$got" != "$d_size" ]; then
         vlog "size: got $got bytes, the manifest says $d_size"
         rc=1 d_wrong=1
      elif [ "$(sha256 "$d_dest")" != "$d_sha" ]; then
         vlog "sha256: got $(sha256 "$d_dest"), the manifest says $d_sha"
         rc=1 d_wrong=1
      else
         vlog "verified $d_dest: $got bytes, sha256 $d_sha"
      fi
   else
      vlog "download of $d_url failed"
      d_why=$(net_why "$rc")
   fi
   eval "st_time_$d_n=\"\$(elapsed \$start)\""
   if [ "$rc" = 0 ]; then
      d_ok=verified
      [ -n "$verbose" ] && d_ok="SHA-256 ok"
      eval "st_title_$d_n=\"\$st_title_$d_n (\$(human \$got), \$d_ok)\" st_state_$d_n=ok"
      redraw "$d_n"
      return 0
   fi
   if disk_full=$(full_disk "$d_log" "$(dirname "$d_dest")"); then d_why=": $disk_full"
   elif [ -n "$d_on" ] && [ "$rc" = 2 ]; then
      d_why=": it stopped $FETCH_TRIES times in a row. $NET_HINT"
   fi
   if [ -z "$d_on" ] || [ -n "$d_wrong" ] || [ ! -s "$d_dest" ]; then rm -f "$d_dest"; fi
   eval "st_state_$d_n=fail"
   redraw "$d_n"
   end_plan
   printf '\n'
   [ -n "$disk_full" ] || tail -n "+$((d_log + 1))" "$log" | grep -E '^(curl: \(|size: |sha256: |refusing )' | tail -n 1 | sed 's/^/    /' >&2
   die "$(eval "printf %s \"\$st_title_$d_n\"") failed$d_why"
}

# ---- the release manifest (manifest.txt: tab-separated records, see make_manifest.py)
# can_ssh_verify: whether ssh-keygen is there and can check signatures (OpenSSH before 8.1 has no -Y).
can_ssh_verify() {
   [ -x /usr/bin/ssh-keygen ] || return 1
   case $(/usr/bin/ssh-keygen -Y x 2>&1 </dev/null) in *"option -- Y"* | *"option -- 'Y'"*) return 1 ;; esac
}

# ssh_verify_py KEY PURPOSE FILE SIGNATURE: the same with python3, for a Linux without ssh-keygen. Ed25519 as in
# RFC 8032 and OpenSSH's PROTOCOL.sshsig, checking only (as patcher/ed25519.py and launcher/updater.py, which
# aren't here yet). It says "the signature is good": ending with 0 alone is no yes. launcher/tests/test_installer_signature.py has the official test vectors.
ssh_verify_py() {
   python3 -I - "$@" <<'PY'
import base64, hashlib, sys
p = 2 ** 255 - 19
q = 2 ** 252 + 27742317777372353535851937790883648493
d = -121665 * pow(121666, p - 2, p) % p
def add(P, Q):
    a, b = (P[1] - P[0]) * (Q[1] - Q[0]) % p, (P[1] + P[0]) * (Q[1] + Q[0]) % p
    c, e = 2 * P[3] * Q[3] * d % p, 2 * P[2] * Q[2] % p
    E, F, G, H = b - a, e - c, e + c, b + a
    return E * F % p, G * H % p, F * G % p, E * H % p
def mul(s, P):
    Q = (0, 1, 1, 0)
    while s:
        if s & 1: Q = add(Q, P)
        P, s = add(P, P), s >> 1
    return Q
def point(raw):
    y = int.from_bytes(raw, "little")
    odd, y = y >> 255, y & (1 << 255) - 1
    x2 = (y * y - 1) * pow(d * y * y + 1, p - 2, p) % p
    x = pow(x2, (p + 3) // 8, p)
    if (x * x - x2) % p: x = x * pow(2, (p - 1) // 4, p) % p
    if y >= p or (x * x - x2) % p or (odd and not x): raise ValueError("not a point")
    if x & 1 != odd: x = p - x
    return x, y, 1, x * y % p
def ed25519(public, data, sig):
    if len(public) != 32 or len(sig) != 64: raise ValueError("wrong length")
    A, R, s = point(public), point(sig[:32]), int.from_bytes(sig[32:], "little")
    if s >= q: raise ValueError("not reduced")
    k = int.from_bytes(hashlib.sha512(sig[:32] + public + data).digest(), "little") % q
    L, M = mul(s, point(b"\x58" + b"\x66" * 31)), add(R, mul(k, A))
    if (L[0] * M[2] - M[0] * L[2]) % p or (L[1] * M[2] - M[1] * L[2]) % p: raise ValueError("not made for this release")
def fields(blob, count):
    out = []
    for _ in range(count):
        n = int.from_bytes(blob[:4], "big")
        if len(blob) < 4 + n: raise ValueError("cut short")
        out, blob = out + [blob[4:4 + n]], blob[4 + n:]
    if blob: raise ValueError("something after the end")
    return out
def check(pinned, purpose, data, armored):
    lines = armored.decode("ascii").strip().splitlines()
    if len(lines) < 3 or lines[0] != "-----BEGIN SSH SIGNATURE-----" or lines[-1] != "-----END SSH SIGNATURE-----": raise ValueError("not an SSH signature")
    blob = base64.b64decode("".join(lines[1:-1]), validate=True)
    if blob[:10] != b"SSHSIG\0\0\0\1": raise ValueError("not a version 1 SSH signature")
    key, space, reserved, hashed, sig = fields(blob[10:], 5)
    if key != base64.b64decode(pinned.split()[1], validate=True): raise ValueError("made with another key")
    if space != purpose.encode() or reserved or hashed not in (b"sha512", b"sha256"): raise ValueError("made for something else")
    (kind, public), (sig_kind, raw) = fields(key, 2), fields(sig, 2)
    if kind != b"ssh-ed25519" or sig_kind != kind: raise ValueError("not an Ed25519 signature")
    parts = space, reserved, hashed, hashlib.new(hashed.decode(), data).digest()
    ed25519(public, b"SSHSIG" + b"".join(len(x).to_bytes(4, "big") + x for x in parts), raw)
try:
    check(sys.argv[1], sys.argv[2], *(open(name, "rb").read() for name in sys.argv[3:]))
except Exception as e:
    sys.exit(f"release signature: {e}")
print("the signature is good")
PY
}

# refuse WHY: stops because of what the release says. When the check before a start of Discord asked, `cinder --status`
# shows that reason, and not the one about the connection (do_check_update).
refuse() {
   if [ -z "${dry_run:-}" ] && [ -n "${cu_note:-}" ] && [ -f "$cu_note" ]; then
      printf '%s: could not use the Cinder release that is online: %s\n' "$(date '+%Y-%m-%d %H:%M')" "$1" >"$cu_note"
   fi
   die "$1"
}

verify_manifest() {
   [ -n "$release_key" ] || die "This script has no release key, so it can't check a release"
   if can_ssh_verify; then vm_by=ssh
   elif [ "$os" = linux ] && need python3; then vm_by=python
   else die "Setup stopped because there is no ssh-keygen that can check a release (OpenSSH 8.1 or newer). On Ubuntu and Debian it is in the package openssh-client, elsewhere in openssh."
   fi
   fetch_small "${CINDER_BASE_URL%/}/manifest.txt.sig" "$man.sig" 16384 2>>"$log" ||
      die "could not download the release signature$(net_why $?)"
   if [ "$vm_by" = python ]; then
      vlog "no ssh-keygen that can check signatures: python3 checks the release signature"
      vm_said=$(ssh_verify_py "$release_key" cinder-release-text "$man" "$man.sig" 2>>"$log") && [ "$vm_said" = "the signature is good" ] ||
         refuse "Release signature verification failed"
      return 0
   fi
   printf 'cinder %s\n' "$release_key" >"$work/allowed" || die "Could not prepare release verification"
   /usr/bin/ssh-keygen -Y verify -f "$work/allowed" -I cinder -n cinder-release-text \
      -s "$man.sig" <"$man" >>"$log" 2>&1 || refuse "Release signature verification failed"
}

load_manifest() {
   check_base
   man=$work/manifest.txt
   fetch_small "${CINDER_BASE_URL%/}/manifest.txt" "$man" 4194304 2>>"$log" ||
      die "could not download the Cinder manifest from ${CINDER_BASE_URL%/}/manifest.txt$(net_why $?)"
   case "$CINDER_BASE_URL" in https://*) verify_manifest ;; esac
   grep -q "^cinder	1$" "$man" || refuse "${CINDER_BASE_URL%/}/manifest.txt is not a Cinder manifest (schema 1)"
   # One key signs the releases of every system, and Linux has its own address: it takes only a release that says it is
   # for Linux. (On a Mac /dl is the right address, and a release without files for it is "Not available yet".)
   if [ "$os" = linux ] && ! grep -q "^system	linux$" "$man"; then
      refuse "The release at ${CINDER_BASE_URL%/} is for another system. That is a mistake on the server. Nothing was changed; try again later"
   fi
   release=$(awk -F'\t' '$1 == "version" { print $2 }' "$man")
   release_build=$(awk -F'\t' '$1 == "build" { print $2 }' "$man")
   case $release in
      *[!0-9.]* | .* | *. | *..* | *.*.*.*) release= ;;
      *.*.*) ;;
      *) release= ;;
   esac
   [ -n "$release" ] || refuse "Setup stopped because the release has no valid version number."
   vlog "manifest: Cinder $release ($release_build)"
}

# asset ROLE: sets a_name a_size a_sha a_url for this os-arch's file with that role (1 if none).
asset() {
   rec=$(awk -F'\t' -v o="$os" -v a="$arch" -v r="$1" '$1 == "file" && (($2 == o && $3 == a) || ($2 == "any" && o == "any")) && $4 == r' "$man" | head -n 1)
   [ -n "$rec" ] || return 1
   a_name=$(printf '%s' "$rec" | cut -f5)
   a_size=$(printf '%s' "$rec" | cut -f6)
   a_sha=$(printf '%s' "$rec" | cut -f7)
   a_url=${CINDER_BASE_URL%/}/$(printf '%s' "$rec" | cut -f8)
}

script_asset() {
   rec=$(awk -F'\t' '$1 == "file" && $2 == "any" && $5 == "install.sh"' "$man" | head -n 1)
   [ -n "$rec" ] || return 1
   a_name=install.sh a_size=$(printf '%s' "$rec" | cut -f6) a_sha=$(printf '%s' "$rec" | cut -f7)
   a_url=${CINDER_BASE_URL%/}/$(printf '%s' "$rec" | cut -f8)
}

# compat BUILD: sets cp_status (ok, partial, bad, unlisted) and cp_cinder for this os-arch. BUILD: the version, or for
# a Discord this script didn't download the id its binary carries (linux_phoenix_build).
compat() {
   rec=$(awk -F'\t' -v k="$osarch" -v v="$1" '$1 == "compat" && $2 == k && ($3 == v || (v != "" && v != "-" && $7 == v))' "$man" | head -n 1)
   if [ -n "$rec" ]; then
      cp_status=$(printf '%s' "$rec" | cut -f4) cp_cinder=$(printf '%s' "$rec" | cut -f5)
   else
      cp_status=unlisted cp_cinder=''
   fi
   cp_unlisted=$(awk -F'\t' -v k="$osarch" '$1 == "unlisted" && $2 == k { print $3 }' "$man")
   cp_unlisted=${cp_unlisted:-pause}
}

# 0 when version $1 >= $2 (dotted numbers).
version_ge() {
   awk -v a="$1" -v b="$2" 'BEGIN { n = split(a, x, "."); m = split(b, y, ".")
      for (i = 1; i <= (n > m ? n : m); i++) { if (x[i] + 0 > y[i] + 0) exit 0; if (x[i] + 0 < y[i] + 0) exit 1 }
      exit 0 }'
}

# 0 when this release is older than the installed Cinder. A signature never runs out, so an old release that is
# offered again still has a good one: only this comparison keeps it from going over a newer Cinder. Not for a
# checkout's install or an unknown version.
older_release() {
   [ -z "${from_checkout:-}" ] || return 1
   or_mine=${installed_version:-}
   or_mine=${or_mine%%[+-]*}
   case $or_mine in '' | *[!0-9.]*) return 1 ;; esac
   ! version_ge "$release" "$or_mine"
}

# 0 when this release supports Discord build $1 (or tries unlisted builds on this os-arch).
supported() {
   compat "$1"
   case $cp_status in
      ok | partial) version_ge "$release" "$cp_cinder" ;;
      bad) return 1 ;;
      *) [ "$cp_unlisted" = try ] ;;
   esac
}

# ===================================================================== Phoenix

# Discord's package servers only, so a manifest can never point a download anywhere else. Discord's feed names either
# of the two for the same package. install.ps1, make_manifest.py and tools/discord_manifests.py have the same rule
# (tools/test_package_address.py compares them).
discord_url_ok() {
   (  # a shell of its own for LC_ALL: elsewhere a-z can take in letters like é
      LC_ALL=C
      case $1 in https://*) ;; *) exit 1 ;; esac
      h=${1#https://}
      h=${h%%/*}
      case $h in
         dl.discordapp.net) ;;
         *.dl2.discordapp.net) case ${h%.dl2.discordapp.net} in *[!a-z0-9-]* | '') exit 1 ;; esac ;;
         *) exit 1 ;;
      esac
      case ${1#https://"$h"} in *[!A-Za-z0-9._/-]* | *..*) exit 1 ;; /distro/phoenix/?*) exit 0 ;; *) exit 1 ;; esac
   )
}

# passed_over WHAT URL: a Discord build that isn't offered because of its address. Said, not only logged.
passed_over() {
   printf '%s\n' "skipping $1: $2 is not an address of Discord's package servers" >>"$log"
   warn "Left out $1: Cinder doesn't know the address Discord gave for it. Please report this."
}

# url_channel URL: the channel a Discord package belongs to, from its address.
url_channel() {
   case $1 in
      */distro/phoenix/ptb/*) printf ptb ;;
      */distro/phoenix/canary/*) printf canary ;;
      *) printf stable ;;
   esac
}

# own_channel: the channel an update may take Discord builds from: the one asked for with --channel, else
# the one the downloaded app is from. "pinned" is a tested build of stable.
own_channel() {
   case ${channel:-${phx_channel:-${prev_channel:-}}} in
      ptb) printf ptb ;;
      canary) printf canary ;;
      *) printf stable ;;
   esac
}

# A JSON string or number field from a flat object (Discord's manifest is small and regular).
json_field() { sed -n "s/.*\"$1\": *\"\{0,1\}\([^\",}]*\).*/\1/p" | head -n 1; }

# Linux: Discord stops every build of its new app 14 days after it was made (patcher/linux_discord.py reads the same).
DISCORD_LIFE=1209600 DISCORD_SOON=259200

now_secs() { if [ -n "$dry_run" ] && [ -n "${CINDER_TEST_NOW:-}" ]; then printf '%s' "$CINDER_TEST_NOW"; else date +%s; fi; }

# discord_end BINARY: when it stops connecting (seconds since 1970); fails when the file doesn't say. The build leaves
# its release name, when it was packaged (ms), its commit and its date (s) in one string; else the date as text. One in
# Discord's own install (patcher/linux_discord.py OWN_INSTALL) never ends.
discord_end() {
   if readlink -f "$1" 2>/dev/null | grep -Eq '/([Dd][Ii][Ss][Cc][Oo][Rr][Dd]([Pp][Tt][Bb]|[Cc][Aa][Nn][Aa][Rr][Yy])?)/(phoenix|app)-[0-9]+\.[0-9]+\.[0-9]+/'; then return 1; fi
   de=$(LC_ALL=C grep -a -o -E -m 1 'discord-desktop-phoenix@[0-9A-Za-z.+-]{5,80}g[0-9a-f]{7}(\+integrated)?[0-9]{13}[0-9a-f]{40}([0-9]{10})?' "$1" 2>/dev/null | head -n 1)
   [ -n "$de" ] || return 1
   de_s=$(printf '%s' "$de" | sed -n 's/.*g\([0-9a-f]\{7\}\)\(+integrated\)\{0,1\}[0-9]\{13\}\1[0-9a-f]\{33\}\([0-9]\{10\}\)$/\3/p')
   if [ -z "$de_s" ]; then
      de_h=$(printf '%s' "$de" | sed -n 's/.*g\([0-9a-f]\{7\}\)\(+integrated\)\{0,1\}[0-9]\{13\}\1[0-9a-f]\{33\}$/\1/p')
      [ -n "$de_h" ] || return 1
      de_t=$(LC_ALL=C grep -a -o -E -m 1 -e "-dev\.[0-9]{14}\.g$de_h" "$1" 2>/dev/null | head -n 1 |
         sed 's/^-dev\.\(....\)\(..\)\(..\)\(..\)\(..\)\(..\).*/\1-\2-\3 \4:\5:\6/')
      [ -n "$de_t" ] && de_s=$(date -u -d "$de_t" +%s 2>/dev/null) || return 1
   fi
   printf '%s' "$((de_s + DISCORD_LIFE))"
}

# discord_ends_soon: Linux: the Discord there is ($phx) has ended or does within three days. Without a date in it, the
# day this script downloaded it counts.
discord_ends_soon() {
   if ds=$(discord_end "$phx"); then [ $((ds - $(now_secs))) -le $DISCORD_SOON ]
   else [ -n "$phx_owned" ] && [ -n "$(find "$phx_owned/.cinder-phoenix" -mtime +10 2>/dev/null)" ]; fi
}

# discord_until: a sentence on when the Discord there is stops connecting, or nothing.
discord_until() {
   [ "$os" = linux ] && [ -n "$phx" ] && du=$(discord_end "$phx") || return 0
   du_day=$(LC_ALL=C date -d "@$du" '+%-d %B %Y' 2>/dev/null) || return 0
   if [ "$du" -gt "$(now_secs)" ]; then printf ' This Discord works until %s.' "$du_day"
   else printf ' This Discord ended on %s and no longer connects.' "$du_day"; fi
   if [ -z "$phx_owned" ] && discord_ends_soon; then printf " Cinder didn't install it: get a newer one where you got this one."; fi
}

# discord_ended: Linux: the Discord there is has stopped connecting. No when it doesn't say when it does.
discord_ended() { [ "$os" = linux ] && [ -n "$phx" ] && de_at=$(discord_end "$phx") && [ "$de_at" -le "$(now_secs)" ]; }

# discord_refused: Linux: lines "VERSION WHY", the builds that the installed Cinder doesn't put in place of the Discord there
# ($phx) as long as that one works (patcher/linux_discord.py left_out). Nothing when it can't say.
discord_refused() {
   [ "$os" = linux ] && [ -n "$phx" ] && grep -q '"refused"' "$state_dir/discord.json" 2>/dev/null || return 0
   python3 -I -c 'import sys
sys.dont_write_bytecode = True
root, phoenix, build, now = sys.argv[1:]
sys.path.insert(0, root + "/app/patcher")
import linux, linux_discord as d
if hasattr(d, "left_out"): out = d.left_out(root, linux, phoenix, build, int(now))
else:   # (a Cinder from before that function wrote the same list: the same rules)
    st, end, patcher, out = d.load(root), d.end_of(phoenix, {}), linux.patcher_hash(), {}
    broken = d.refused(st, build, patcher, False) == d.CRASHED
    looks = d.LU.mode_now(d.LU.config(d.U.Paths(root))) != "off"
    for version, r in () if end and end <= int(now) else (st.get("refused") or {}).items():
        why = d.refused(st, version, patcher, False)
        if not why and looks and not broken and isinstance(r, dict) and r.get("why") == d.CRASHED:
            why = d.CRASHED + " with another Cinder. It is tried again in the background, where the old one can come back"
        if why and (not broken or why == d.CRASHED): out[version] = why
for version, why in out.items():
    print(version, " ".join(why.replace("|", " ").split()))' "$state_dir" "$phx" "${phx_version:-}" "$(now_secs)" 2>/dev/null || :
}

# phoenix_offers: lines "label|version|url|sha256|size|tested|channel" in $work/offers, the tested pin first, unless it
# ends within three days: then last, and not at all once it has ended. For
# --update only the latest build of the user's own channel, else every channel's. $po_wrong: the channels Discord
# answered for with a package of another one, which is never taken. tested is "no" for a refused one (discord_refused): it is
# only there for a choice in the menu.
phoenix_offers() {
   offers=$work/offers po_wrong= po_net= po_late=$work/offers-late
   : >"$offers"
   : >"$po_late"
   po_channels=${channel:-stable ptb canary}
   [ "$action" = update ] && po_channels=$(own_channel)
   case $os in linux) plat=linux ;; macos) plat=osx ;; esac
   case $arch in x86_64) cdn_arch=x64 ;; *) cdn_arch=arm64 ;; esac
   awk -F'\t' -v k="$osarch" '$1 == "phoenix" && $2 == k { print ($7 == 1 ? 0 : 1) "\t" $0 }' "$man" | sort -n | cut -f2- |
      while IFS='	' read -r _ _ v size sha url _ built _; do
         discord_url_ok "$url" || { passed_over "Phoenix $v" "$url"; continue; }
         supported "$v" && ok=1 || ok=0
         po_to=$offers
         case ${built:-0} in 0 | *[!0-9]*) ;; *)
            po_left=$((built + DISCORD_LIFE - $(now_secs)))
            if [ "$po_left" -le 0 ]; then vlog "Phoenix $v has ended: not offered"; continue; fi
            [ "$po_left" -gt $DISCORD_SOON ] || po_to=$po_late ;;
         esac
         printf 'Phoenix %s (tested with Cinder: %s)|%s|%s|%s|%s|%s|%s\n' "$v" "$cp_status" "$v" "$url" "$sha" "$size" "$ok" "$(url_channel "$url")" >>"$po_to"
      done
   for ch in $po_channels; do
      j=$work/latest-$ch.json
      fetch "$DISCORD_API?channel=$ch&platform=$plat&arch=$cdn_arch" "$j" 2>>"$log" || {
         case $? in 1 | 8 | 22) ;; *) po_net="$po_net $ch" ;; esac   # (8 and 22: wget and curl had an answer, but not this file)
         continue
      }
      full=$(tr -d '\n' <"$j" | sed -n 's/.*"full": *{\([^}]*\)}.*/\1/p')
      url=$(printf '%s' "$full" | json_field url)
      sha=$(printf '%s' "$full" | json_field package_sha256)
      v=$(printf '%s' "$full" | sed -n 's/.*"host_version": *\[\([^]]*\)\].*/\1/p' | tr -d ' ' | tr , .)
      [ -n "$url" ] || { vlog "skipping $ch: no package in Discord's answer"; continue; }
      discord_url_ok "$url" || { passed_over "Discord's latest $ch version" "$url"; continue; }
      case ${url#https://*/} in distro/phoenix/"$ch"/*) ;; *) vlog "skipping $ch: $url is not a package of this channel"; po_wrong="$po_wrong $ch"; continue ;; esac
      grep -q "|$v|https://[^/|]*/${url#https://*/}|" "$offers" && continue   # the same package, whichever server it is on
      if supported "$v"; then t="supported by Cinder $release" ok=1; else t="not tested with Cinder yet" ok=0; fi
      printf 'Latest %s: Phoenix %s (%s)|%s|%s|%s||%s|%s\n' "$ch" "$v" "$t" "$v" "$url" "$sha" "$ok" "$ch" >>"$offers"
   done
   while IFS= read -r line; do
      cut -d'|' -f2 "$offers" | grep -qx "$(printf '%s' "$line" | cut -d'|' -f2)" || printf '%s\n' "$line" >>"$offers"
   done <"$po_late"
   discord_refused >"$work/refused"
   while read -r v _; do
      awk -F'|' -v OFS='|' -v v="$v" '$2 == v { sub(/ \([^()]*\)$/, "", $1); $1 = $1 " (didn\047t work with this Cinder)"; $6 = "no" } 1' \
         "$offers" >"$offers.new" && mv "$offers.new" "$offers"
   done <"$work/refused"
}

# stable_offer: the first line in $offers of a stable build that isn't refused, else $keep: never another channel unasked.
stable_offer() { awk -F'|' -v keep="$keep" '$7 == "stable" && $6 != "no" { print NR; f = 1; exit } END { if (!f) print keep }' "$offers"; }

# Phoenix installs: sets phx (binary or app), phx_version, phx_owned (folder this script made), phx_how.
# phx_adopted: install.conf didn't name phx_owned before this run.
find_phoenix() {
   phx='' phx_version='' phx_owned='' phx_how='' phx_channel='' phx_foreign='' phx_copy='' phx_named='' phx_adopted=''
   if [ "$os" = linux ]; then
      # A --phoenix that names no Phoenix is a mistake to say, not a reason to take another one or
      # download one (linux.py stops the same way).
      if [ -n "$phoenix_arg" ] && ! linux_official "$phoenix_arg" >/dev/null && ! linux_phoenix_binary "$phoenix_arg" >/dev/null; then
         die "no Phoenix executable in $(visible "$phoenix_arg") (--phoenix): pass the Phoenix folder (the one with discord-packaging.json) or its binary"
      fi
      # The order linux.py choose_phoenix takes too: --phoenix, $CINDER_PHOENIX, the last install
      # (linux.json, then install.conf), Discord's own package (after a --dir with a Phoenix in it), the
      # folder this script downloads Phoenix to, a search. What is not one of these is "search": ask_found.
      for cand in "$phoenix_arg" "${CINDER_PHOENIX:-}" "$(renamed_program "$(json_last_phoenix)")" "$(renamed_program "$prev_phoenix")" \
               "$dir_arg" "$(linux_official)"; do
         [ -n "$cand" ] || continue
         b=$(linux_official "$cand") || b=$(linux_phoenix_binary "$cand") || continue
         # (--dir is where a download goes: an app in a folder above it is one that the search found)
         if [ "$cand" = "$dir_arg" ] && [ "$cand" != "$phoenix_arg" ]; then
            case $(readlink -f "$b") in "$(readlink -f "$cand")"/*) ;; *) continue ;; esac
         fi
         phx=$b
         case $cand in "$phoenix_arg" | "${CINDER_PHOENIX:-}" | "$dir_arg") phx_named=1 ;; esac
         [ "$cand" = "$phoenix_arg" ] && phx_how="--phoenix" || phx_how="found"
         break
      done
      # (the copy this script downloaded is the one that install.conf names)
      [ -n "$phx" ] || for cand in "$(phoenix_home)" "$owned_default"; do
         b=$(linux_phoenix_binary "$cand") || continue
         if [ "$cand" = "$prev_owned" ] && [ -f "$cand/.cinder-phoenix" ]; then phx=$b phx_how="found"; break; fi
         phx=$(real_plain "$b") && phx_how="search" && break
      done
      if [ -z "$phx" ]; then
         phx=$(linux_phoenix_search) && phx_how="search"
      fi
      # Discord is downloading it, or that was cut off: no second copy beside it, unless one is asked for.
      if [ -z "$phx" ] && case ${action:-check} in check | uninstall) false ;; esac; then package_waits; fi
      if [ -n "$phx" ]; then
         root=$(linux_phoenix_root "$phx")
         # (a link to Discord's own folder that the search found is still one to ask about)
         if [ "$phx_how" != search ] && linux_official "$phx" >/dev/null; then
            phx_version=${root##*/phoenix-} phx_how="from Discord's own package"
            # (without that record, an SQLite file, Discord doesn't update it)
            [ "$(head -c 15 "${root%/phoenix-*}/installer.db" 2>/dev/null)" != "SQLite format 3" ] || phx_how="$phx_how, which keeps it up to date"
         else
            phx_version=$(linux_phoenix_build "$phx") phx_foreign=1
            # (a copy the user made of the app has the marker too: only the one that install.conf or --dir names is this
            # script's own, and the one in the usual folder once somebody has chosen it)
            if [ -f "$root/.cinder-phoenix" ]; then
               phx_copy=$root
               if same_folder "$root" "$prev_owned" || same_folder "$root" "$dir_arg"; then own_phoenix
               elif [ -n "$phx_named" ]; then adopt_phoenix; fi
            fi
         fi
      fi
   else
      # Discord's per-user Phoenix: only stat'ed (macOS guards that folder; Cinder.app reads it).
      if [ -f "$discord_root/install-state/phoenix.toml" ]; then
         phx="$discord_root" phx_how="Discord's own install"
         phx_version=$(sed -n 's/^ *next *= *"\(.*\)".*/\1/p' "$discord_root/install-state/phoenix.toml" 2>/dev/null)
         [ -n "$phx_version" ] || phx_version="(protected by macOS)"
      else
         for app in "$phoenix_arg" "$home/Applications/Discord.app" /Applications/Discord.app; do
            [ -n "$app" ] && [ -f "$app/Contents/Info.plist" ] || continue
            v=$(plist_version "$app")
            case $v in 0.* | '') continue ;; esac
            phx=$app phx_version=$v phx_how=standalone
            if [ -f "$(dirname "$app")/.cinder-phoenix" ] && [ "$(sed -n 3p "$(dirname "$app")/.cinder-phoenix")" = "$(basename "$app")" ]; then
               phx_owned=$app
               phx_channel=$(sed -n 2p "$(dirname "$app")/.cinder-phoenix")
            fi
            break
         done
      fi
   fi
}

# download_place: before Discord is downloaded to the usual folder. An app in there that install.conf doesn't name stays, also when
# Cinder uses another Discord now (--channel) or nothing in there can be started.
download_place() {
   [ "$os" = linux ] && [ -z "$dir_arg$phx_owned$prev_owned" ] && [ -n "$(ls -A "$owned_default" 2>/dev/null)" ] || return 0
   die "Cinder downloads its copy of Discord's app to $(tilde "$owned_default"), and has no record of what is in there now. Nothing was changed.
  To let Cinder replace a Discord that it downloaded there: $(whole "$(this_installer)${channel:+ --channel $channel} --dir $(tilde_cmd "$owned_default")")
  To download it to another folder: $(whole "$(this_installer)${channel:+ --channel $channel} --dir $(tilde_cmd "$(free_folder "$owned_default")")")"
}

# own_phoenix: the app in $phx_copy is the one this script downloaded.
own_phoenix() {
   phx_owned=$phx_copy phx_copy='' phx_foreign=''
   phx_version=$(sed -n 1p "$phx_owned/.cinder-phoenix")
   phx_channel=$(sed -n 2p "$phx_owned/.cinder-phoenix")
}

# adopt_phoenix: somebody chose the app that was found: when it is the one this script downloaded before install.conf said so,
# it is looked after again.
adopt_phoenix() { [ -z "$phx_copy" ] || ! same_folder "$phx_copy" "$owned_default" || { own_phoenix; phx_adopted=1; }; }

# renamed_program PATH: the program recorded at the last install, or its folder when Discord calls the program something
# else there by now (linux.py last_phoenix).
renamed_program() {
   rp=$1
   if [ -n "$rp" ] && [ ! -e "$rp" ]; then
      rp=${rp%/*}
      case $rp in */usr/bin) rp=${rp%/usr/bin} ;; */bin) rp=${rp%/bin} ;; esac
      [ -f "$rp/discord-packaging.json" ] || rp=$1
   fi
   printf '%s' "$rp"
}

package_waits() {
   [ -z "${channel:-}$dir_arg" ] || return 0
   linux_official >/dev/null
   [ $? != 2 ] || die "Discord has not finished downloading its new app. Start Discord once, wait until it opens, then run this again. (With --channel stable Cinder downloads a copy of its own instead.)"
}

# ask_found: a Discord that only the search found is used after a yes: to this question, or with --phoenix or
# CINDER_PHOENIX. After a no, and where nobody can be asked, Cinder downloads a copy of its own; an update or a repair that
# can't ask changes nothing. After a yes $phx_how is still "search": the plan names the folder, and the install records it.
ask_found() {
   [ "$phx_how" = search ] || return 0
   af_dir=$(linux_phoenix_root "$phx") af_use=2 af_note="If not, Cinder downloads a copy of its own from Discord."
   af_other="Download a copy" af_no="No, download a copy from Discord for Cinder"
   # (where a download would go too: that would take the place of the one that is there)
   if same_folder "$af_dir" "$(phoenix_home)"; then
      af_other=Cancel af_no="No, change nothing"
      af_note="If not, nothing is changed: Cinder downloads its copy of Discord to the same folder."
   fi
   af_text="Cinder found Discord's new app in $(tilde "$af_dir")"
   if [ -n "$channel" ]; then :   # (that asks for a download)
   elif [ -n "$win" ]; then
      win_dialog --question "$af_text. Use it?

$af_note" --ok-label="Use it" --cancel-label="$af_other" && af_use=1
      [ "$af_use$af_other" != 2Cancel ] || die "cancelled"
   elif [ -n "$tty_in" ]; then
      menu af_use 1 "$af_text. Use it?" "Yes" "$af_no"
   elif [ "$action" != install ]; then
      die "$af_text and can't ask here whether to use it. Nothing was changed. To use it, run $(use_found "$af_dir")"
   else say "  $af_text and doesn't use it without asking. To use it, run $(use_found "$af_dir")"
   fi
   [ "$af_use" != 1 ] || { adopt_phoenix; return 0; }
   if same_folder "$af_dir" "$(phoenix_home)"; then
      # (phx_copy: it has the mark of one that Cinder downloaded, and --phoenix makes it Cinder's own again)
      die "Cinder downloads its copy of Discord's app to $(tilde "$af_dir"), and a Discord is there already${phx_copy:+, perhaps from an earlier Cinder}. Nothing was changed.
  To use it${phx_copy:+ and have Cinder keep it up to date again}: $(whole "$(this_installer) --phoenix $(tilde_cmd "$af_dir")")
  To download one to another folder: $(whole "$(this_installer)${channel:+ --channel $channel} --dir $(tilde_cmd "$(free_folder "$af_dir")")")"
   fi
   phx='' phx_version='' phx_how='' phx_foreign='' phx_copy=''
   package_waits
}

# use_found DIR: what takes the Discord in DIR and remembers it (a `cinder` of an older release can't).
use_found() {
   if grep -qsF -e '--phoenix|' "$bindir/cinder"; then whole "$(cinder_cmd) --phoenix $(tilde_cmd "$1")"
   else whole "$(this_installer) --phoenix $(tilde_cmd "$1")"; fi
}

# this_installer: the command that runs this script again as it was run, for the options that follow.
this_installer() {
   installer_command
   case $action in update | repair) printf ' --%s' "$action" ;; esac
   printf '%s' "${given:-}"
}

# installer_command: the same without what it was run with.
installer_command() {
   ti_base=''
   [ "$CINDER_BASE_URL" = "$CINDER_DEFAULT_BASE" ] || ti_base="CINDER_BASE_URL=$(sh_quote "$CINDER_BASE_URL") "
   if [ "${os:-}" = linux ] && [ -n "${state_dir:-}" ] && [ "$state_dir" != "${data_home:-}/cinder" ]; then ti_base="${ti_base}CINDER_DATA_DIR=$(sh_quote "$state_dir") "; fi
   case $CINDER_BASE_URL in
      https://*)
         ti_get=curl ti_how=-fsSL
         need curl || ti_get=wget ti_how=-qO-
         printf '%s %s ' "$ti_get" "$ti_how"
         case $CINDER_BASE_URL in *[!a-zA-Z0-9:/._-]*) sh_quote "$CINDER_BASE_URL/install.sh" ;; *) printf '%s/install.sh' "$CINDER_BASE_URL" ;; esac
         printf ' | %ssh -s --' "$ti_base" ;;
      *) printf '%ssh install.sh' "$ti_base" ;;
   esac
}

# free_folder DIR: a name beside DIR that nothing has yet.
free_folder() {
   ff=2
   while [ -e "$1-$ff" ] || [ -L "$1-$ff" ]; do ff=$((ff + 1)); done
   printf '%s-%s' "$1" "$ff"
}

plist_version() {
   if need plutil && [ -z "$dry_run" ]; then plutil -extract CFBundleShortVersionString raw "$1/Contents/Info.plist" 2>/dev/null
   else tr -d '\n\t' <"$1/Contents/Info.plist" | sed -n 's/.*<key>CFBundleShortVersionString<\/key> *<string>\([^<]*\)<.*/\1/p'; fi
}

# linux_phoenix_build BINARY: the build of a Phoenix this script did not install, for the summary
# and the update check (discord_build). discord-packaging.json's "version" is that file's format
# (always 2), not Discord's. Builds carry their release id (discord-desktop-phoenix@2.0.<date>.<n>;
# older ones say 0.1.0 there), else a short hash of the binary stands in.
linux_phoenix_build() {
   v=$(LC_ALL=C grep -a -o -E -m 1 'discord-desktop-phoenix@[0-9]+\.[0-9]+\.[0-9]{8,}[0-9.]*' "$1" 2>/dev/null | head -n 1)
   if [ -n "$v" ]; then printf '%s' "${v#*@}"; return 0; fi
   h=$(sha256 "$1" 2>/dev/null) && [ -n "$h" ] && printf 'sha256-%.12s' "$h"
}

# The Phoenix linux.py installed for last (linux.json "phoenix"; its checkout installs too). A path
# JSON had to escape (a quote, a backslash, not ASCII) needs python3; without it install.conf's comes next.
json_last_phoenix() {
   jl=$(sed -n 's/^ *"phoenix": *"\([^"\\]*\)",\{0,1\} *$/\1/p' "$state_dir/linux.json" 2>/dev/null | head -n 1)
   [ -n "$jl" ] || [ ! -f "$state_dir/linux.json" ] || jl=$(python3 -I -c 'import json, os, sys
sys.stdout.buffer.write(os.fsencode(json.load(open(sys.argv[1]))["phoenix"]))' "$state_dir/linux.json" 2>/dev/null)
   printf '%s' "$jl"
}

# linux_official [PATH]: the Phoenix that Discord's own package runs next, as patcher/linux_official.py finds it (the
# layout is described there). PATH: Discord's folder in the config folder or anything in one of its builds, also one that is
# deleted by now. Without it, the first channel's whose launcher is set to Phoenix. 1 when there is none, 2 when one is set to
# Phoenix and has no complete build.
linux_official() (
   LC_ALL=C cfg=${XDG_CONFIG_HOME:-$home/.config} n='[0-9][0-9]*' none=1
   export LC_ALL
   [ -z "${CINDER_TEST_HOME:-}" ] || cfg=$home/.config
   build() {   # FOLDER VERSION: complete, so an ELF that is as long as its header says (the section table is the last thing in it)
      b_f=$1/phoenix-$2/bin/discord-phoenix
      [ -f "$1/phoenix-$2/discord-packaging.json" ] && [ -f "$b_f" ] && b_size=$(stat -Lc %s "$b_f" 2>/dev/null || wc -c <"$b_f") || return 1
      case $(readlink -f "$b_f") in "$(readlink -f "$1/phoenix-$2")"/*) ;; *) return 1 ;; esac   # (as linux_phoenix_binary)
      set -- $(od -An -v -tu1 -N64 "$b_f")
      [ $# = 64 ] && [ "$1 $2 $3 $4" = "127 69 76 70" ] && shift 40 &&
         [ $(($1 + ($2 << 8) + ($3 << 16) + ($4 << 24) + ($5 << 32) + ($6 << 40) + (${19} + (${20} << 8)) * (${21} + (${22} << 8)))) -le "$b_size" ] &&
         printf '%s' "$b_f"
   }
   current() {   # FOLDER: the build phoenix.toml names, else the newest that is complete
      c_v=$(sed -n "/^[[:blank:]]*next[[:blank:]]*=[[:blank:]]*\"\\($n\\.$n\\.$n\\)\".*/{s//\\1/p;q;}" "$1/install-state/phoenix.toml" 2>/dev/null)
      [ -n "$c_v" ] && build "$1" "$c_v" && return 0
      for c_v in $(ls "$1" 2>/dev/null | sed -n "s/^phoenix-\\($n\\.$n\\.$n\\)\$/\\1/p" | sort -t . -k1,1nr -k2,2nr -k3,3nr); do
         build "$1" "$c_v" && return 0
      done
      return 1
   }
   want=${1:-} up='' v=''
   if [ -n "$want" ]; then
      want=$(readlink -m "$want" 2>/dev/null || printf '%s' "$want") up=$want
      case $want in */phoenix-[0-9]*)
         up=${want%/phoenix-[0-9]*} v=${want#"${want%/phoenix-[0-9]*}/phoenix-"} v=${v%%/*}
         [ -z "$(printf '%s\n' "$v" | sed "s/^$n\\.$n\\.$n\$//")" ] || return 1 ;;
      esac
   fi
   for dir in discord discordptb discordcanary; do
      dir=$(cd "$cfg/$dir" 2>/dev/null && pwd -P) || continue
      if [ -n "$want" ]; then
         [ "$up" != "$dir" ] || { current "$dir"; return; }
      elif [ -f "$dir/launcher_settings.toml" ] && tr -d '\r' <"$dir/launcher_settings.toml" | sed '/^[[:blank:]]*\[/,$d' |
         grep -Eq '^[[:blank:]]*distribution[[:blank:]]*=[[:blank:]]*"phoenix"[[:blank:]]*(#.*)?$'; then
         current "$dir" && return 0
         none=2
      fi
   done
   return $none
)

# real_plain PATH: where it really is, so that what is named is what is used. Fails when that has a control character in it.
real_plain() { rp_p=$(readlink -f "$1") && [ -n "$rp_p" ] && [ "$(visible "$rp_p")" = "$rp_p" ] && printf '%s' "$rp_p"; }

# linux_phoenix_search: the Phoenix installs in the usual places (two levels deep), the newest
# binary (mtime in whole seconds; ties: the real path, bytewise), as linux.py find_phoenix orders them.
linux_phoenix_search() {
   for base in "$home/Applications" "$home/.local/share" "$home/.local/opt" "$home/opt" "$home/Downloads" /opt "$home"; do
      for pkg in "$base"/*/discord-packaging.json "$base"/*/*/discord-packaging.json; do
         [ -f "$pkg" ] || continue
         ls_d=$(dirname "$pkg")
         ls_b=$(linux_official "$ls_d") || ls_b=$(linux_phoenix_binary "$ls_d") || continue   # (the build that --phoenix takes there)
         ls_b=$(real_plain "$ls_b") && ls_m=$(stat -Lc %Y "$ls_b" 2>/dev/null || stat -Lf %m "$ls_b" 2>/dev/null) || continue
         printf '%s\t%s\n' "$ls_m" "$ls_b"
      done
   done | LC_ALL=C sort -t "$(printf '\t')" -k1,1nr -k2,2 | head -n 1 | cut -f2 | grep .
}

linux_phoenix_root() {
   p=$1
   [ -f "$p" ] && p=$(dirname "$p")
   i=0
   while [ $i -lt 4 ]; do
      [ -f "$p/discord-packaging.json" ] || [ -f "$p/.cinder-phoenix" ] && { printf '%s' "$p"; return 0; }
      p=$(dirname "$p")
      i=$((i + 1))
   done
   printf '%s' "$1"
}

linux_phoenix_binary() {
   [ -e "$1" ] || return 1
   if [ -f "$1" ] && [ "$(od -An -tx1 -N4 "$1" | tr -d ' \n')" = 7f454c46 ]; then printf '%s' "$1"; return 0; fi
   r=$(linux_phoenix_root "$1")
   # the binary discord-packaging.json names first, then the known layouts (as linux.py phoenix_binary)
   rx=
   # (tested first: a redirect's own error goes to the screen, not to a 2>/dev/null after it)
   [ -f "$r/discord-packaging.json" ] && rx=$(json_field runtime_executable <"$r/discord-packaging.json")
   # (a program that is somewhere else, also through a link, is not this app's)
   rr=$(readlink -f "$r")
   for n in ${rx:+"$rx"} bin/discord-phoenix bin/DiscordDevelopment usr/bin/discord-phoenix DiscordDevelopment; do
      case $(readlink -f "$r/$n") in "$rr"/*) ;; *) continue ;; esac
      if [ -f "$r/$n" ] && [ "$(od -An -tx1 -N4 "$r/$n" | tr -d ' \n')" = 7f454c46 ]; then printf '%s' "$r/$n"; return 0; fi
   done
   return 1
}

# Linux: the folder for a Phoenix this script installs: --dir, else the one it installed before.
phoenix_home() { printf '%s' "${dir_arg:-${phx_owned:-${prev_owned:-$owned_default}}}"; }

# Linux: where a Phoenix is unpacked before it is swapped in: hidden (no search for Phoenix installs
# looks at dot folders), next to TARGET, so on its filesystem.
phoenix_stage() { printf '%s/.%s.cinder-new' "$(dirname "$1")" "$(basename "$1")"; }

# Linux: the name the old app has during the swap: hidden, and only this script's (TARGET.old may be the user's own copy).
phoenix_aside() { printf '%s/.%s.cinder-old' "$(dirname "$1")" "$(basename "$1")"; }

# Linux: where older installers downloaded Discord's package for TARGET to. One that was killed left it there.
phoenix_package() { printf '%s/.%s.cinder-download' "$(dirname "$1")" "$(basename "$1")"; }

# Linux: where Discord's package with this SHA-256 is downloaded to: a hidden file next to TARGET, so on the filesystem that must
# hold the app anyway, not the temp folder (often RAM, tmpfs, and small). However a run ends, the next one goes on with what is
# there. (Of another package it is no use, so the name says which one.) Without a SHA-256: any of them, as a pattern's start.
phoenix_part() { printf '%s/.%s.cinder-part-%.12s' "$(dirname "$1")" "$(basename "$1")" "${2:-}"; }
# remove_parts TARGET [PART]: all of them, but not PART.
remove_parts() {
   for rp_f in "$(phoenix_part "$1")"*; do
      if [ "$rp_f" != "${2:-}" ] && { [ -f "$rp_f" ] || [ -L "$rp_f" ]; }; then act rm -f "$rp_f"; fi
   done
   return 0
}
# parts_size TARGET: the bytes that all of them take.
parts_size() {
   ps_n=0
   for ps_f in "$(phoenix_part "$1")"*; do [ -L "$ps_f" ] || ps_n=$((ps_n + $(size_of "$ps_f"))); done
   echo "$ps_n"
}
# opened FILE (Linux): does a program have it open?
opened() {
   for iu_f in /proc/[0-9]*/fd/*; do if [ "$iu_f" -ef "$1" ] 2>/dev/null; then return 0; fi; done
   return 1
}
# part_note: after a run that stopped ($gp_part: get_phoenix): what the next one does with what was downloaded.
part_note() {
   [ -n "${gp_part:-}" ] && [ -z "${win_sub:-}" ] && [ -s "$gp_part" ] || return 0
   pn_has=$(size_of "$gp_part") pn_dir=
   if [ -n "$dir_arg" ] && ! same_folder "$dir_arg" "${phx_owned:-${prev_owned:-$owned_default}}"; then pn_dir=" with the same --dir"; fi
   if [ "$pn_has" = "${pick_size:-}" ]; then echo "The next run$pn_dir doesn't download Discord's app again: it waits in $(tilde "$gp_part")."
   else echo "The next run$pn_dir goes on from $(human "$pn_has"): that part waits in $(tilde "$gp_part")."; fi
}

# way_back DIR (Linux): the app moved aside for DIR is the way back from a new Discord that patcher/linux_discord.py or this script
# (swap_note) put in, and that one is still tried, or its swap isn't finished. Also yes when its state is there and can't be read: a
# folder too many is better than no way back. The next look writes the state anew.
way_back() {
   cinders_phoenix "$1" && [ -n "${prev_owned:-}" ] && same_folder "$1" "$prev_owned" && there "${state_dir:-}/discord.json" || return 1
   wb_rc=0
   python3 -I -c 'import json, sys
with open(sys.argv[1], encoding="utf-8-sig") as f:
    state = json.load(f)
sys.exit(3 if isinstance(state, dict) and state.get("state") not in ("trial", "swapping") else 0)' "$state_dir/discord.json" 2>/dev/null || wb_rc=$?
   [ "$wb_rc" != 3 ]
}

# spare_phoenix DIR (Linux): can the app in DIR go back in, should the picked one crash? Not one that has ended, or a folder
# without its program.
spare_phoenix() {
   sp_bin=$(linux_phoenix_binary "$1") || return 1
   ! sp_end=$(discord_end "$sp_bin") || [ "$sp_end" -gt "$(now_secs)" ]
}

# swap_note DIR NEW (Linux): discord.json says that the app in NEW is about to go in, and the one in DIR is what goes back in when
# it crashes. That is how patcher/linux_discord.py notes its own swaps (READY, SWAPPING), so its start() finishes this one too when it
# is cut short, and then has the new one on trial. 1: it could not be written.
swap_note() {
   [ -d "$state_dir" ] || return 1
   sn_new=$(discord_end "$(linux_phoenix_binary "$2")") || sn_new=0
   sn_old=$(discord_end "$(linux_phoenix_binary "$1")") || sn_old=0
   python3 -I -c 'import fcntl, json, os, sys, tempfile, time
folder, version, before, end, old_end = sys.argv[1:]
path = os.path.join(folder, "discord.json")
with open(os.path.join(folder, "discord.lock"), "a") as lock:
    for _ in range(25):   # (a download in the background can hold it for minutes. It writes nothing once the app is another one)
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            break
        except OSError:
            time.sleep(0.2)
    try:
        with open(path, encoding="utf-8-sig") as f:
            state = json.load(f)
    except (OSError, ValueError):
        state = {}
    state = state if isinstance(state, dict) else {}
    if state.get("state") == "swapping" and isinstance(state.get("ready"), dict):   # (Discord was not started since the last install)
        state["trial"] = {**state["ready"], "crashes": 0}
    state.update(schema=1, state="swapping", ready={"version": version, "from": before, "end": int(end), "old_end": int(old_end)})
    fd, new = tempfile.mkstemp(prefix="discord.json.", suffix=".tmp", dir=folder)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump(state, f, indent=1)
            f.flush()
            os.fsync(f.fileno())
        os.replace(new, path)
    except BaseException:
        os.remove(new)
        raise' "$state_dir" "$pick_version" "$(sed -n 1p "$1/.cinder-phoenix")" "$sn_new" "$sn_old"
}

# Linux, a real run: an unpack folder a stopped run left next to the Phoenix folder, and the package of an older installer. A part
# of a package (phoenix_part) stays for the next run, but not for ever: no build of Discord's works longer than 14 days.
# Stopped between the swap's two renames, the old app is aside (phoenix_aside) and the new one still in
# the unpack folder: the old one goes back first, so there is always a Phoenix. Only one of Cinder's
# (its .cinder-phoenix marker) is moved in. Stopped after them, the old one is only left over, unless it is the
# way_back (an uninstall deletes that one later: remove_phoenix_spares). Runs before find_phoenix, which looks at the folder itself.
phoenix_leftovers() {
   [ "${os:-}" = linux ] && [ -z "${dry_run:-}" ] || return 0
   pl_t=$(phoenix_home)
   pl_old=$(phoenix_aside "$pl_t")
   if there "$pl_t"; then way_back "$pl_t" || clear_old "$pl_old" || :
   elif cinders_phoenix "$pl_old"; then mv "$pl_old" "$pl_t"
   elif cinders_phoenix "$pl_t.old" && [ -f "$(phoenix_stage "$pl_t")/.cinder-phoenix" ]; then
      mv "$pl_t.old" "$pl_t"   # (an older installer's name. It wrote that file right before its first rename: an unpack that was only stopped has none)
   fi
   remove_tree "$(phoenix_stage "$pl_t")"
   rm -f "$(phoenix_package "$pl_t")"
   for pl_p in "$pl_t" "$owned_default" ${prev_part:+"$prev_part"}; do
      [ "${action:-}" != uninstall ] || remove_parts "$pl_p"
      for pl_f in "$(phoenix_part "$pl_p")"*; do
         [ -z "$(find "$pl_f" -prune -type f -mtime +13 2>/dev/null)" ] || rm -f "$pl_f"
      done
   done
   # (brotli_venv's folder: every run makes one with another name, so nothing else would ever delete it. A Python venv, or
   # one that was cut short before there was a file in it)
   for pl_v in "$(dirname "$pl_t")"/.cinder-brotli.??????; do
      if [ -d "$pl_v" ] && [ ! -L "$pl_v" ] && { [ -f "$pl_v/pyvenv.cfg" ] || [ -z "$(find "$pl_v" ! -type d 2>&1 | head -n 1)" ]; }; then
         remove_tree "$pl_v"
      fi
   done
}

# own_phoenix_record DIR: install.conf names the app that this run puts there, which is what makes it Cinder's own. A copy
# that is named already and still there keeps its record until save_record. With .cinder-folder (first: this run can be killed
# at any point) an uninstall knows that the file is Cinder's. Nothing takes such an install.conf for an installed Cinder: it
# has no version.
own_phoenix_record() {
   if [ -n "$prev_owned" ] && [ -f "$prev_owned/.cinder-phoenix" ]; then return 0; fi
   folder_proof && conf_set phoenix_owned "$1"
}
folder_proof() {
   (umask 077 && mkdir -p "$state_dir") && { cinders_proof "$state_dir" || (: >"$state_dir/.cinder-folder") 2>/dev/null; }
}

# part_record DIR: install.conf names the --dir that a package is downloaded next to, as an uninstall or a later install without
# that option would not find a part of it. (The usual folder and the app's own are looked at anyway.) It names one: what waits
# next to another --dir goes.
part_record() {
   if [ -n "$prev_part" ] && ! same_folder "$1" "$prev_part"; then remove_parts "$prev_part"; fi
   if same_folder "$1" "$owned_default" || same_folder "$1" "${prev_owned:-$owned_default}"; then return 0; fi
   folder_proof && conf_set part_of "$1" && prev_part=$1
}
# parts_done: nobody needs a package any more, nor that record.
parts_done() {
   remove_parts "$(phoenix_home)"
   remove_parts "$owned_default"
   conf_get part_of prev_part
   [ -z "$prev_part" ] || { remove_parts "$prev_part"; conf_set part_of ""; prev_part=; }
}

# unfinished_note: what to do after an install that stopped ($unfinished: do_install) once Discord was there, and there was no
# Cinder before (no version= in install.conf, which save_record writes last. linux.json is there earlier).
unfinished_note() {
   [ -n "${unfinished:-}" ] && [ -z "${win_sub:-}" ] || return 0
   conf_get version un_version
   [ -z "$un_version" ] || return 0
   conf_get phoenix_owned un_owned
   cinders_phoenix "$un_owned" || return 0
   echo "Discord's app is downloaded already. Run the installer again to finish, or remove what is there with: $(whole "$(installer_command) --uninstall")"
}

# How much bigger the app is than Discord's package (2.0.101989: 336 MB unpacks to 1.0 GB).
PHOENIX_UNPACKED=3

# phoenix_need: how many KB have to be free for the picked Phoenix, without what is there of its package (another one's goes first:
# get_phoenix). 1 when its size is unknown.
phoenix_need() {
   case ${pick_size:-} in '' | 0 | *[!0-9]*) return 1 ;; esac
   pd_kb=$((pick_size / 1024 * (1 + PHOENIX_UNPACKED) - $(parts_size "$(phoenix_home)") / 1024))
   [ "$pd_kb" -gt 0 ] || pd_kb=0
   echo "$pd_kb"
}

# room_said NEED FREE (in KB): both, or, when they would read the same, what is missing.
room_said() {
   ro_need=$(human $(($1 * 1024))) ro_free=$(human $(($2 * 1024)))
   if [ "$ro_need" != "$ro_free" ]; then printf 'it needs about %s, %s is free' "$ro_need" "$ro_free"
   else printf 'it needs about %s, and %s of that is missing' "$ro_need" "$(human $((($1 - $2) * 1024)))"; fi
}

# phoenix_room: the filesystem the picked Phoenix goes to has room for the package and the app
# unpacked from it, both there until the package is deleted. Linux; a dry run only warns, and leaves the package out when its
# temporary folder has no room for it (dry_skip). Not checked when the size or the free space is unknown.
phoenix_room() {
   [ "$os" = linux ] || return 0
   phoenix_need >/dev/null || { vlog "Phoenix package size unknown: free space not checked"; return 0; }
   if [ -n "$dry_run" ] && pr_free=$(room "$work"); then
      pr_need=$((pick_size / 1024 * (1 + PHOENIX_UNPACKED)))
      if [ "$pr_free" -lt "$pr_need" ] && needs_brotli_venv; then pr_need=$((pick_size / 1024)); fi   # (it stays packed)
      if [ "$pr_free" -lt "$pr_need" ]; then
         dry_skip=1
         warn "this dry run leaves out Discord's app: it needs about $(human $((pr_need * 1024))) in $(tilde "$(dirname "$work")"), $(human $((pr_free * 1024))) is free"
      fi
   fi
   pr_d=$(dirname "$(phoenix_home)")
   pr_free=$(room "$pr_d") || { vlog "free space in $pr_d unknown: not checked"; return 0; }
   pr_need=$(phoenix_need)
   vlog "free space in $pr_d: $pr_free KB; Discord's app needs about $pr_need KB"
   [ "$pr_free" -ge "$pr_need" ] && return 0
   pr_msg="not enough free space for Discord's app in $(tilde "$(phoenix_home)"): $(room_said "$pr_need" "$pr_free"). Free some space, or pick another folder with --dir"
   if [ -n "$dry_run" ]; then warn "$pr_msg (a real run would stop here)"; return 0; fi
   die "$pr_msg"
}

# get_phoenix DOWNLOAD_STEP SETUP_STEP: downloads the picked Phoenix and installs it. Linux downloads
# it next to its folder (phoenix_part). The package goes once the app is in, or when it is the wrong one; after anything else that
# stops the run it stays for the next one. Dry run and macOS: the temp folder.
get_phoenix() {
   if [ -n "${dry_skip:-}" ]; then
      skip_step "$1" "no room for it"
      quit_discord "${s_quit:-}"
      skip_step "$2"
      return 0
   fi
   gp_pkg=$work/phoenix.distro gp_on='' gp_part=''
   [ "$os" != linux ] || gp_on=on
   if [ "$os" = linux ] && [ -z "$dry_run" ]; then
      gp_pkg=$(phoenix_part "$(phoenix_home)" "$pick_sha")
      # (two runs that write to one file only spoil it. A download can also outlive a run that was killed)
      if [ -f "$gp_pkg" ] && opened "$gp_pkg"; then
         die "Another program has $(tilde "$gp_pkg") open. That is probably another run of this installer, which downloads Discord's app. Wait until it is done, then run this again."
      fi
      gp_part=$gp_pkg
      mkdir -p "$(dirname "$gp_pkg")" || die "could not create $(dirname "$gp_pkg")"
      remove_parts "$(phoenix_home)" "$gp_part"
      if [ -f "$gp_part" ] && [ ! -L "$gp_part" ]; then vlog "going on with $gp_part: $(size_of "$gp_part") bytes"; else rm -f "$gp_part"; fi
      part_record "$(phoenix_home)" || vlog "could not write down that Discord's package goes next to $(phoenix_home)"
   fi
   download "$1" "$pick_url" "$gp_pkg" "$pick_size" "$pick_sha" "$gp_on"
   quit_discord "${s_quit:-}"
   run_step "$2" install_phoenix "$gp_pkg"
   [ -z "$gp_part" ] || parts_done
   gp_part=
}

# A brotli decoder: the brotli command, node, else (Linux, where python3 is required anyway)
# Python's brotli module: python3's own, or pip installed into a venv (brotli_python).
# Tests: CINDER_TEST_NO_DECODER=1 in a dry run hides the brotli command and node.
has_decoder() {
   [ -n "$dry_run" ] && [ "${CINDER_TEST_NO_DECODER:-}" = 1 ] && return 1
   need "$1"
}

unbrotli_cmd() {
   if has_decoder brotli; then echo "brotli -dc"
   elif has_decoder node; then echo node
   elif [ "$os" = linux ] && need python3; then echo python3
   else return 1; fi
}

# py_has_brotli: python3 can import brotli. Like PY_UNBROTLI not from the folder this was started in (-c looks there first), but
# without -I, which would miss a module of `pip install --user`. Tests: CINDER_TEST_PY_BROTLI=0|1 in a dry run says so.
py_has_brotli() {
   if [ -n "$dry_run" ] && [ -n "${CINDER_TEST_PY_BROTLI:-}" ]; then [ "$CINDER_TEST_PY_BROTLI" = 1 ]; return; fi
   python3 -c 'import sys; sys.path[:] = [p for p in sys.path if p]; import brotli' 2>/dev/null
}

# needs_brotli_venv: this run downloads Discord and nothing but a venv can decode it (no brotli
# command, no node, no brotli module in python3).
needs_brotli_venv() {
   [ -n "$want_phoenix" ] && ! has_decoder brotli && ! has_decoder node && ! py_has_brotli
}

# brotli_venv: where brotli_python's venv goes. Not the temp folder: on a /tmp mounted noexec the
# brotli module (a C extension) cannot load from it. A new folder with a random name for every run,
# beside the folder Discord's app goes into, where programs have to run anyway. Its name is noted in
# the run's own temp folder (the steps are other processes): unpack_phoenix deletes it once Discord's
# package is unpacked, cleanup when the run stops, and neither deletes anything that is not noted
# there. A dry run makes none (brotli_python); asked all the same, it names one in the temp folder.
brotli_venv() {
   [ -z "$dry_run" ] || { printf '%s' "$work/brotli-venv"; return 0; }
   remove_brotli_venv
   bv_in=$(dirname "$(phoenix_home)")
   mkdir -p "$bv_in" && bv_in=$(cd "$bv_in" && pwd) && bv_new=$(mktemp -d "$bv_in/.cinder-brotli.XXXXXX") || return 1
   printf '%s\n' "$bv_new" >"$work/brotli-venv.made" || { rmdir "$bv_new"; return 1; }
   printf '%s' "$bv_new"
}

remove_brotli_venv() {
   # What an older installer left in the data folder (a folder of that name that is no venv, or a link, is not from there).
   if [ -z "${dry_run:-}" ] && [ -n "${state_dir:-}" ] && [ ! -L "$state_dir" ] && [ ! -L "$state_dir/.brotli-venv" ] &&
      [ -f "$state_dir/.brotli-venv/pyvenv.cfg" ]; then rm -rf "$state_dir/.brotli-venv"; fi
   [ -n "${work:-}" ] && [ -f "$work/brotli-venv.made" ] || return 0
   rv_made=$(cat "$work/brotli-venv.made")
   case $rv_made in /*/.cinder-brotli.??????) ;; *) return 0 ;; esac
   [ -L "$rv_made" ] || rm -rf "$rv_made"
   rm -f "$work/brotli-venv.made"
}

# The one version it takes from PyPI, as pip's requirements file: brotli's own wheels for x86-64 and Python 3.9 to 3.15, in
# this order. linux_discord.py has the same.
BROTLI='brotli==1.2.1 \
    --hash=sha256:ddc832886517c5009863209a4a292c4353967cd304ba55822d533e0d59eb6a60 \
    --hash=sha256:f760d9a9c441bfc87eee720ddb0946d3e19995b20983ae14038e033f1664efcb \
    --hash=sha256:6b3c3d5794212a54434b4856f808f7bdf7ad48eacadaadb5b2346fc9a639365a \
    --hash=sha256:4b9dd0173ca5e01d1eb307d3c184fe8c09bdc168ede560889b1018d216d38c61 \
    --hash=sha256:264fd5b200f6f6170cb551a4b9fcaabf8aa846ddaefe72db4d5f49f9d3743df9 \
    --hash=sha256:a998857af4fcd19920bdf5f30f0f1a23f38472a703d33e49168cd4fd32438377 \
    --hash=sha256:f00ff4b56caf151365c77988eb85a4a71eb26fe63047d4084d5614e06d65e3cf'

# brotli_python: prints a Python that can import brotli: python3, else a venv (brotli_venv) with
# brotli pip-installed into it (needs internet).
brotli_python() {
   py_has_brotli && { printf '%s' python3; return 0; }
   # (whatever an earlier look at python3 said: a dry run neither makes, uses nor deletes a venv)
   [ -z "$dry_run" ] || { echo "a dry run sets up no Python venv for brotli" >&2; return 1; }
   bp_venv=$(brotli_venv) || { echo "could not make a folder for a Python venv" >&2; return 1; }
   bp_py=$bp_venv/bin/python
   echo "setting up a Python venv in $bp_venv for brotli" >&2
   python3 -I -m venv "$bp_venv" >&2 || { echo "could not create a Python venv in $bp_venv" >&2; return 1; }
   printf '%s\n' "$BROTLI" >"$bp_venv/brotli.txt" &&
      "$bp_py" -I -m pip install --quiet --disable-pip-version-check --no-cache-dir --only-binary :all: --require-hashes --no-deps -r "$bp_venv/brotli.txt" >&2 ||
      { echo "could not get Python's brotli module from PyPI" >&2; return 1; }
   printf '%s' "$bp_py"
}

# stdin to stdout through Python's brotli module; fails on a truncated stream.
PY_UNBROTLI='import sys; sys.path[:] = [p for p in sys.path if p]; import brotli
d = brotli.Decompressor()
while True:
    b = sys.stdin.buffer.read(1 << 20)
    if not b:
        break
    sys.stdout.buffer.write(d.process(b))
sys.exit(0 if d.is_finished() else "the brotli stream ends early")'

# unpack_phoenix PACKAGE DEST: Discord's .distro is a brotli-compressed tar; its app is under files/.
# A pipeline's status is only its last command's, so each side leaves a marker when it succeeded:
# the decoder (not cut short) and tar (wrote every file: a full disk fails it, not the decoder).
unpack_phoenix() {
   mkdir -p "$2"
   ok=$work/unbrotli.ok tar_ok=$work/untar.ok
   rm -f "$ok" "$tar_ok"
   if has_decoder brotli; then
      { brotli -dc <"$1" && : >"$ok"; } | untar_files "$2"
   elif has_decoder node; then
      { node -e "process.stdin.pipe(require('zlib').createBrotliDecompress()).pipe(process.stdout)" <"$1" && : >"$ok"; } |
         untar_files "$2"
   elif [ "$os" = linux ]; then
      up_py=$(brotli_python) || { echo "Discord's package could not be unpacked: no brotli, node or Python brotli module. $(pkg_hint brotli)"; fail_step; return 1; }
      vlog "unpack $1 with Python's brotli module ($up_py)"
      { "$up_py" -c "$PY_UNBROTLI" <"$1" && : >"$ok"; } | untar_files "$2"
      [ "$up_py" = python3 ] || remove_brotli_venv
   else
      echo "unpacking Discord's package needs brotli or node (brew install brotli)"
   fi
   [ -f "$ok" ] && [ -f "$tar_ok" ] || { echo "Discord's package could not be unpacked"; fail_step; return 1; }
}

# untar_files DEST: the package's files/ from stdin into DEST; $tar_ok when tar succeeded. The rest
# of the stream is read either way, so the decoder never stops on a closed pipe.
untar_files() {
   tar -x -C "$1" --strip-components=1 files && : >"$tar_ok"
   cat >/dev/null
}

# ===================================================================== a Discord that is open
# It loads files from its folder as long as it runs, so that folder is never replaced or deleted then (patcher/linux_discord.py
# in_use has the same rule for Cinder's own renewal). As on Windows, where somebody can answer: Cinder asks, closes Discord and
# opens it again at the end. Else it stops before anything is changed.

QUIT_SECS=15   # how long Discord may take to close (it takes about one second)
quit_first="Discord is open. Quit Discord completely (also in the tray), then run this again. Nothing was changed."

# programs_in DIR...: the ids of this user's programs that run from one of these folders, one on a line. Also those whose
# file is deleted by now.
programs_in() {
   pi_n=$#
   while [ "$pi_n" -gt 0 ]; do   # (/proc has the real paths)
      if pi_d=$(cd "$1" 2>/dev/null && pwd -P); then set -- "$@" "$pi_d"; fi
      shift; pi_n=$((pi_n - 1))
   done
   [ $# -gt 0 ] || return 0
   for pi_p in /proc/[0-9]*; do
      [ -O "$pi_p" ] && pi_exe=$(readlink "$pi_p/exe" 2>/dev/null) || continue
      for pi_d in "$@"; do case $pi_exe in "$pi_d"/*) echo "${pi_p#/proc/}"; break ;; esac; done
   done
   return 0
}

# discord_in_way: does a program run from a folder that this run replaces or deletes? $open_pids: which ones. Without the marker
# neither happens (install_phoenix, remove_owned_phoenix): what runs there is something else, and is left alone.
discord_in_way() {
   open_pids=
   [ "$os" = linux ] || return 1
   set --
   for dw in ${want_phoenix:+"$(phoenix_home)"} ${remove_owned:+"$remove_owned"}; do
      for dw_in in "$dw" "$(phoenix_aside "$dw")"; do [ ! -f "$dw_in/.cinder-phoenix" ] || set -- "$@" "$dw_in"; done
   done
   [ $# -gt 0 ] || return 1
   open_pids=$(programs_in "$@")
   [ -n "$open_pids" ]
}

# cinders_discord_open: does the Discord that Cinder starts run now? Only its own program counts: --phoenix can name one that
# lies among others. In the folder of Discord's own package also another build: after an update the old one runs on (linux.py
# discord_running). $open_pids as above.
cinders_discord_open() {
   open_pids=
   [ "$os" = linux ] && [ -n "$phx" ] && co_exe=$(readlink -f "$phx") && [ -n "$co_exe" ] || return 1
   co_dir=$(dirname "$co_exe")
   ! linux_official "$phx" >/dev/null || co_dir=${co_exe%/phoenix-*}
   for co_p in $(programs_in "$co_dir"); do
      co_is=$(readlink "/proc/$co_p/exe" 2>/dev/null)
      case ${co_is%" (deleted)"} in "$co_exe" | "$co_dir"/phoenix-*/bin/discord-phoenix) open_pids="$open_pids $co_p" ;; esac
   done
   [ -n "$open_pids" ]
}

# discord_open: what this run has to have closed. An uninstall also closes the Discord with Cinder in it when its folder
# stays: Cinder would go on writing its link handler.
discord_open() {
   discord_in_way || { [ "$action" = uninstall ] && [ -n "$tty_in" ] && [ "$phx_how" != search ] && cinders_discord_open; }
}

# ask_quit: may Discord be closed? Asked before anything is downloaded or changed. $quit_ok: yes.
ask_quit() {
   quit_ok=
   discord_open || return 0
   if [ -n "$dry_run" ]; then say "  Discord is open. A real run would ask whether to close it."; quit_ok=1; return 0; fi
   aq_text="Discord is open. Close it, and open it again when this is done?"
   if ! can_open || { [ "$action" = uninstall ] && [ -n "$remove_owned" ]; }; then aq_text="Discord is open. Close it to go on?"; fi
   aq_rc=2
   if [ -n "$tty_in$gui" ]; then quit_question "$aq_text If you are in a call, it ends." "Close Discord"; aq_rc=$?; fi
   case $aq_rc in
      0) quit_ok=1 ;;
      1) die "cancelled" ;;
      *) [ -z "$gui" ] || gui_note "Discord is open, so it was not updated. Quit Discord completely (also in the tray), then open it again."
         die "$quit_first" ;;
   esac
}

# quit_question TEXT YES: under the step list when that is on the screen, which is drawn again after a yes.
quit_question() {
   qq_drawn=${plan_drawn:-}
   if [ -n "$qq_drawn" ]; then status_line ''; printf '\033[?25h'; plan_drawn=; fi
   ask_update "$1" "$2" Cancel
   qq_rc=$?
   [ -z "$qq_drawn" ] || [ $qq_rc != 0 ] || draw_plan "$plan_title"
   return $qq_rc
}

# quit_discord [STEP]: closes Discord, right before its folder is replaced or deleted. Asks when it was opened only now.
quit_discord() {
   if ! discord_open; then   # (closed by hand meanwhile)
      [ -z "${1:-}" ] || skip_step "$1"
      return 0
   fi
   [ -n "$quit_ok" ] || ask_quit
   discord_closed=1
   if [ -n "${1:-}" ]; then run_step "$1" close_discord; else close_discord >>"$log" 2>&1; fi
   [ -z "$dry_run" ] || return 0
   if discord_open; then
      if quit_question "Discord is still open. End it by force? Anything it has not saved yet is lost." "End Discord"; then
         discord_open && for qd_p in $open_pids; do act kill -KILL "$qd_p"; done
         wait_closed 5
      fi
      if discord_open; then discord_closed=; die "$quit_first"; fi
   fi
   return 0
}

# close_discord: SIGTERM to Discord's main program, which it takes like its own Quit: Discord and Cinder save, and its
# helper programs go with it. Never more than that here.
close_discord() {
   discord_open || return 0
   cd_all=" $(printf '%s' "$open_pids" | tr '\n' ' ') "
   cd_main=''   # (all found first: a helper program has another parent once the main program is gone)
   for cd_p in $open_pids; do
      cd_up=$(sed -n 's/^PPid:[[:space:]]*//p' "/proc/$cd_p/status" 2>/dev/null)
      case $cd_all in *" ${cd_up:-none} "*) ;; *) cd_main="$cd_main $cd_p" ;; esac
   done
   for cd_p in $cd_main; do act kill -TERM "$cd_p"; done
   [ -n "$dry_run" ] || wait_closed "$QUIT_SECS"
   return 0
}

# wait_closed SECS: until the programs in $open_pids have ended. (One that has ended and only waits for its parent has no exe.)
wait_closed() {
   wc_end=$(($(date +%s) + $1))
   for wc_p in $open_pids; do
      while [ -e "/proc/$wc_p/exe" ] && [ "$(date +%s)" -lt "$wc_end" ]; do sleep 0.2 2>/dev/null || sleep 1; done
   done
}

# reopen_discord: once, the Discord that this run closed. With Cinder when that is installed.
reopen_discord() {
   [ -n "${discord_closed:-}" ] || return 0
   discord_closed=
   [ -z "${CINDERLAUNCH_CHECKED:-}" ] || return 0   # (the launcher that runs this opens it)
   ! cinders_discord_open || return 0
   rd=$bindir/cinder
   launcher_of "$rd" "$state_dir" || rd=$(linux_phoenix_binary "$phx") || return 0   # (the user can have a `cinder` of their own)
   open_detached "$rd"
}

# can_open: is there a desktop to open Discord on?
can_open() { [ -n "${DISPLAY:-}${WAYLAND_DISPLAY:-}" ]; }

# open_detached PROGRAM: on its own, so that it outlives this script and its terminal.
open_detached() {
   if [ -n "$dry_run" ]; then vlog "would open $1"; return 0; fi
   # (fd 9: cinder-setup's lock, which Discord must not keep. The inner sh: when this script is all that a terminal window
   # runs, the window's end would else also end what isn't in a session of its own yet.)
   # shellcheck disable=SC2016
   if can_open; then (cd / && setsid sh -c '"$1" &' sh "$1" </dev/null >/dev/null 2>&1 7>&- 8>&- 9>&-) || :; fi
   return 0
}

# install_phoenix PACKAGE: unpacked beside its target, then swapped in. Only replaces what this
# script installed before (the .cinder-phoenix marker); dry run: unpacks into the temp folder only.
# Linux unpacks into a hidden folder next to the target (phoenix_stage), not the temp folder: that is
# often RAM (tmpfs) and another filesystem, where the swap would be a slow copy that a kill leaves
# half done. A rename on one filesystem is all or nothing.
install_phoenix() {
   un=$work/phoenix-unpacked
   if [ "$os" = linux ]; then
      target=$(phoenix_home)
      if [ -e "$target" ] && [ ! -f "$target/.cinder-phoenix" ] && [ -n "$(ls -A "$target" 2>/dev/null)" ]; then
         echo "$target has files Cinder did not put there; not touching it (use --dir)"
         fail_step
         return 1
      fi
      # The old app is moved to this name below.
      old=$(phoenix_aside "$target")
      if there "$old" && ! cinders_phoenix "$old" && ! { [ -d "$old" ] && [ -z "$(ls -A "$old")" ]; }; then
         echo "$old is in the way, and Cinder did not put it there; not touching it (move it away, or use --dir)"
         fail_step
         return 1
      fi
      if [ -z "$dry_run" ]; then
         un=$(phoenix_stage "$target")
         mkdir -p "$(dirname "$target")" && remove_tree "$un" || { fail_step; return 1; }   # (a stopped run's leftover)
      fi
      if [ -n "$dry_run" ] && needs_brotli_venv; then
         echo "Discord's package stays packed: a dry run fetches no brotli module"
      else
         unpack_phoenix "$1" "$un" || { [ -n "$dry_run" ] || remove_tree "$un"; return 1; }
         linux_phoenix_binary "$un" >/dev/null || { echo "no Phoenix binary in the package"; { [ -n "$dry_run" ] || remove_tree "$un"; }; fail_step; return 1; }
         # (without the list, on a full disk, a later uninstall goes by the times of the files: untouched_phoenix)
         [ -n "$dry_run" ] || { phoenix_list "$un" "$work/phx.new" && save_phoenix_list "$un" "$work/phx.new"; } || echo "could not write down what is in $un"
         printf '%s\n%s\n' "$pick_version" "${pick_channel:-pinned}" >"$un/.cinder-phoenix"
      fi
      if [ -n "$dry_run" ]; then
         act mkdir -p "$(dirname "$target")"
         act rm -rf "$old"
         [ -e "$target" ] && act mv "$target" "$old"
         act mv "$un" "$target"
         act rm -rf "$old"
         return 0
      fi
      # (quit_discord closed it before this step: opened again since)
      if [ -n "$(programs_in "$target" "$old")" ]; then
         echo "$quit_first" | tee "$work/step.why"
         remove_tree "$un"; fail_step; return 1
      fi
      # Which app stays until the new one has run ($ip_back): the one that worked before a Discord that is still tried (also when that
      # same build is put in again by hand: this run can be cut short), else the one there, when it is another build.
      # $ip_to: where the one there goes.
      ip_back='' ip_to=$old
      if way_back "$target" && cinders_phoenix "$old" && spare_phoenix "$old"; then
         ip_back=$old ip_n=1
         ip_to=$(dirname "$target")/.$(basename "$target").cinder-failed ip_first=$ip_to
         while there "$ip_to"; do ip_n=$((ip_n + 1)); ip_to=$ip_first-$ip_n; done
      elif cinders_phoenix "$target" && same_folder "$target" "$prev_owned" && [ "$(sed -n 1p "$target/.cinder-phoenix")" != "$pick_version" ] &&
         spare_phoenix "$target" && ! discord_crashes; then ip_back=$target; fi
      # (one that could not be deleted would take the folder inside it at the rename below)
      if [ "$ip_to" = "$old" ] && ! clear_old "$old"; then
         echo "could not delete $old, which is in the way of the swap"
         remove_tree "$un"; fail_step; return 1
      fi
      [ -z "$ip_back" ] || swap_note "$ip_back" "$un" || { ip_back=; echo "could not write down that the new Discord is tried first"; }
      # (before the renames, and not only in save_record: this run can stop at any point, and from then on Discord is there)
      own_phoenix_record "$target" || echo "could not write down that Cinder downloaded $target"
      # Each rename checked: a first one that fails (the folder is a mount point: busy) would make
      # the second move the new app into the old folder, and the old app would stay in use.
      if [ -e "$target" ] && ! mv "$target" "$ip_to"; then
         echo "could not move $target aside to put the new app in its place"
         conf_set phoenix_owned "$prev_owned"
         remove_tree "$un"; fail_step; return 1
      fi
      if [ -e "$target" ] || ! mv "$un" "$target"; then
         echo "could not move the new app to $target"
         conf_set phoenix_owned "$prev_owned"
         [ -e "$ip_to" ] && [ ! -e "$target" ] && mv "$ip_to" "$target"
         remove_tree "$un"; fail_step; return 1
      fi
      [ -L "$old" ] && rm -f "$old"   # (the target was a link: only the link goes)
      for ip in "$ip_to" "$old"; do
         [ "$ip" = "$old" ] && [ -n "$ip_back" ] || clear_old "$ip" || echo "the old app is still in $ip: it could not be deleted"
      done
   else
      unpack_phoenix "$1" "$un" || return 1
      [ -d "$un/Discord.app" ] || { echo "no Discord.app in the package"; fail_step; return 1; }
      target=$owned_default/Discord.app
      if [ -e "$target" ] && [ "$phx_owned" != "$target" ]; then
         echo "$target is already there and Cinder did not put it there; not replacing it"
         fail_step
         return 1
      fi
      act mkdir -p "$owned_default"
      # (a name only this script uses: Discord.app.old may be the user's own copy)
      old=$owned_default/.Discord.app.cinder-old
      if ! there "$target" && [ -d "$old" ]; then act mv "$old" "$target"; fi   # stopped between the two renames
      remove_tree "$old" || { fail_step; return 1; }
      if [ -e "$target" ]; then act mv "$target" "$old" || { echo "could not move $target aside"; fail_step; return 1; }; fi
      if ! act mv "$un/Discord.app" "$target"; then
         echo "could not move the new app to $target"
         if [ -d "$old" ] && ! there "$target"; then mv "$old" "$target"; fi
         fail_step; return 1
      fi
      remove_tree "$old"
      if [ -n "$dry_run" ]; then vlog "would write $owned_default/.cinder-phoenix"
      else printf '%s\n%s\nDiscord.app\n' "$pick_version" "${pick_channel:-pinned}" >"$owned_default/.cinder-phoenix"; fi
   fi
}

# ===================================================================== install

show_facts() {
   dsection "This system"
   fact "System" "$os ($osarch; arch from $arch_how)"
   if [ -n "$phx" ]; then
      ba=
      [ "$os" = linux ] && ba=$(binary_arch "$phx")
      [ -f "$phx/Contents/MacOS/Discord" ] && ba=$(binary_arch "$phx/Contents/MacOS/Discord")
      [ "$ba" = unknown ] && ba=''
      fact "Discord Phoenix" "${phx_version:-?}${phx_foreign:+ (build id; not installed by this script)}${phx_channel:+ ($phx_channel)}${ba:+, $ba}"
      fact "  where" "$(tilde "$phx") ($phx_how${phx_owned:+, installed by Cinder})"
      [ -z "$phx_copy" ] || say "  Cinder uses Discord's app in $(tilde "$phx_copy"), but has no record of downloading it, so it doesn't update or remove it. To let Cinder do that: $(whole "$(this_installer) --dir $(visible "$(tilde_cmd "$phx_copy")")")"
   else
      fact "Discord Phoenix" "${c_warn}not found${c_reset}"
   fi
   fact "Cinder" "${installed_version:-not installed}${other_install:+ (not installed by this script)}${prev_mode:+ ($prev_mode)}"
   [ -n "$paused_build" ] && fact "  paused for" "Discord $paused_build (no Cinder release supports it yet)"
   if [ -n "${release:-}" ]; then
      fact "Release" "$release_build from ${CINDER_BASE_URL%/}"
      [ "$CINDER_BASE_URL" != "$CINDER_DEFAULT_BASE" ] && fact "  source" "CINDER_BASE_URL, for this run only (not saved)"
      if [ -n "$phx_version" ]; then
         if supported "$phx_version"; then fact "  supports" "Phoenix $phx_version ($cp_status)"
         else fact "  supports" "${c_warn}not Phoenix $phx_version yet${c_reset} (the launcher falls back to stock Discord)"; fi
      fi
   fi
   fact "Cinder data" "$(tilde "$state_dir")"
   [ "$os" != linux ] || [ "$action" = uninstall ] || [ "$(id -u)" != 0 ] || say "  You are root here: only root will have this Cinder. For another user, run this as that user."
   # (nothing to say about a Cinder that is there since before this rule: it stays there)
   case $state_dir in "${not_used:-}"/*) ;; *) say "  XDG_DATA_HOME is $(tilde "$not_used") here. Cinder doesn't use that: it is the folder of one app, or not a full path. It uses ~/.local/share." ;; esac
   [ -n "$dry_run" ] && fact "Dry run" "${c_warn}nothing on this system changes${c_reset}"
   return 0
}

# A Phoenix binary's architecture decides which Cinder build fits it (Rosetta or an x86-64 Phoenix
# on an arm64 Mac would otherwise get the wrong one).
arch_from_phoenix() {
   b=
   [ "$os" = linux ] && [ -n "$phx" ] && b=$phx
   [ "$os" = macos ] && [ -n "$phx" ] && [ -f "$phx/Contents/MacOS/Discord" ] && b=$phx/Contents/MacOS/Discord
   [ -n "$b" ] || return 0
   ba=$(binary_arch "$b")
   case $ba in
      x86_64 | aarch64 | arm64)
         [ "$os" = linux ] && [ "$ba" = arm64 ] && ba=aarch64
         if [ "$ba" != "$arch" ]; then vlog "Phoenix is $ba, the system $arch: following Phoenix"; fi
         arch=$ba arch_how="the Phoenix binary"
         osarch=$os-$arch ;;
   esac
}

do_install() {
   banner "installer · $os"
   if [ -n "$win" ] && ! win_ok; then
      gui_note "Cinder's installer needs zenity to show its windows ($(pkg_hint dialog))."
      win=''
      die "--window needs zenity and a desktop session (Linux)"
   fi
   if [ "$action" = install ]; then discord_can_run; fi   # (before anything is downloaded or asked)
   # The release's signature is checked with ssh-keygen or Python. With neither, the packages Cinder needs come first: Python is one.
   # (all of them in one question: with no Discord chosen or used before, it will be downloaded)
   if [ "$os" = linux ] && ! need python3 && ! can_ssh_verify; then
      case $CINDER_BASE_URL in https://*)
         want_phoenix=1
         [ -z "$prev_phoenix$phoenix_arg" ] || want_phoenix=
         pf_first="They come first: with them it can check that what it downloads is really Cinder's."
         linux_preflight
         pf_first= ;;
      esac
   fi
   [ -n "$win" ] && win_wait "Checking for the newest Cinder..."
   load_manifest
   if older_release; then
      if [ "$action" = update ]; then
         section "Up to date"
         say "  Cinder $installed_version is installed. The download server offers an older one ($release), so nothing changes."
         return 0
      fi
      die "Cinder $installed_version is installed, and the download server offers an older one ($release). Nothing was changed. To go back to the older one, uninstall Cinder first (your settings stay), then install it."
   fi
   phoenix_leftovers
   find_phoenix
   ask_found
   arch_from_phoenix
   show_facts

   if awk -F'\t' -v k="$osarch" '$1 == "missing" && $2 == k { f = 1 } END { exit !f }' "$man"; then
      section "Not available yet"
      say "  Cinder $release has no build for $osarch yet."
      if [ "$os" = linux ] && [ "$arch" = x86_64 ]; then source_fallback; fi
      [ -n "$win" ] && win_dialog --error "Cinder $release has no build for $osarch yet."
      exit 1
   fi

   # (an install made some other way is taken over: no install.conf or saved install.sh yet)
   # (a Discord that was chosen in this run and is not the recorded one has to be recorded, and so has a copy that is
   # Cinder's from this run on)
   same_cinder='' new_phoenix=''
   if [ "$phx_how" = search ] || [ -n "$phx_adopted" ] ||
      { [ "$os" = linux ] && [ -n "$dir_arg" ] && [ -n "$phx_owned" ] && ! same_folder "$phx_owned" "$prev_owned"; } || { [ -n "$phx_named" ] &&
      [ "$(readlink -f "$phx")" != "$(readlink -f "$(json_last_phoenix)")" ]; }; then new_phoenix=1; fi
   [ "$action" = update ] && [ -z "$new_phoenix" ] && [ -n "$installed_version" ] && [ -z "$other_install" ] &&
      [ "$installed_version" = "$release_build" ] && same_cinder=1
   # (with --channel the user asks for a Discord build too: looked for first)
   # (with no Discord app there, there is something to do: choose_phoenix)
   if [ -n "$same_cinder" ] && [ -n "$phx" ] && [ -z "$channel" ] && { [ -z "$phx_owned" ] || ! maybe_newer; }; then
      if discord_ended; then section "This Discord no longer connects"; else section "Up to date"; fi
      ut_what=
      [ -z "$phx_owned" ] || { compat "$phx_version"; case $cp_status in ok | partial) ut_what=" and Discord $phx_version is a tested build" ;; *) ut_what=" with Discord $phx_version" ;; esac; }
      say "  Cinder $release_build is installed$ut_what.$(discord_until)"
      return 0
   fi

   # ---- questions first, then the work runs without stopping
   want_phoenix='' dry_skip='' cp_stays=''
   # (one that was chosen just now is used as it is, unless it is about to end: the next update looks for a newer one)
   if [ -z "$phx" ] || [ -n "$channel" ] || { [ -n "$phx_owned" ] && { [ -z "$phx_adopted" ] || renews; } && maybe_newer; }; then
      choose_phoenix
   fi
   [ -z "$want_phoenix" ] || download_place
   if [ -n "$same_cinder" ] && [ -z "$want_phoenix" ]; then
      if discord_ended; then section "No newer Discord found"; else section "Up to date"; fi
      if [ -n "$cp_stays" ]; then say "  Cinder $release_build is installed. $cp_stays$(discord_until)"
      else say "  Cinder $release_build is installed, and no newer Discord build for it was found.$(discord_until)"; fi
      return 0
   fi
   [ -z "$cp_stays" ] || say "  $cp_stays$(discord_until)"
   if [ -z "$mode" ]; then
      if [ -n "$prev_mode" ] && { [ "$action" != install ] || [ -n "$yes" ] || [ "$os" = linux ]; }; then mode=$prev_mode
      elif [ "$os" = linux ]; then auto_mode
      else
         menu m "$([ "$prev_mode" = alongside ] && echo 2 || echo 1)" "Open Cinder when you open Discord?" \
            "Yes (recommended)" \
            "No, make Cinder its own app and leave Discord as it is"
         [ "$m" = 1 ] && mode=replace || mode=alongside
      fi
   fi
   gate_note
   ask_notes
   if [ -z "$win" ] && [ -n "$tty_in" ] && ask_links; then
      if confirm_no "$LINKS_ASK"; then links=on; else links=off; fi
   fi

   need_note=
   if [ -n "$want_phoenix" ] && [ "$action" != install ]; then discord_can_run; fi
   discord_folders
   [ -n "$want_phoenix" ] && phoenix_room

   # A Phoenix this script downloaded earlier that this install stops using (--phoenix or --dir
   # elsewhere): offer to remove it, as --uninstall does, rather than leave it with no record.
   remove_owned='' kept_owned=''
   if [ "$os" = linux ] && [ -n "$prev_owned" ] && [ -f "$prev_owned/.cinder-phoenix" ] && [ -z "$keep_phoenix" ]; then
      final_owned=$phx_owned
      [ -n "$want_phoenix" ] && final_owned=$(phoenix_home)
      if ! same_folder "$final_owned" "$prev_owned"; then
         ro=1
         # (left for one that `cinder --phoenix` took: an update that can't ask deletes nothing for that, and
         # install.conf goes on naming it, for a way back and for the uninstall)
         [ "$action" = install ] || [ -n "$tty_in$phoenix_arg" ] || ro=2 kept_owned=$prev_owned
         menu ro "$ro" "Cinder downloaded Discord's app to $(tilde "$prev_owned") and no longer uses it" \
            "Remove it (your Discord login and data stay)" "Keep it"
         [ "$ro" = 1 ] && remove_owned=$prev_owned
      fi
   fi

   # ---- the plan
   steps=0 s_quit=''
   if [ -n "$want_phoenix" ]; then
      step "Download Discord's new app from Discord"; s_pdl=$steps
      if discord_open; then step "Close Discord"; s_quit=$steps; fi
      step "Set up Discord's new app"; s_pin=$steps
   elif discord_open; then step "Close Discord"; s_quit=$steps; fi   # (the copy that is no longer used)
   asset "$(main_role)" || die "the manifest lists no $(main_role) for $osarch"
   step "Download Cinder $release"; s_dl=$steps
   step "Download Cinder's updater"; s_self=$steps
   if [ "$os" = linux ]; then
      step "Unpack Cinder"; s_unpack=$steps
      step "Get Cinder ready for your Discord (a few seconds)"; s_inst=$steps
      step "$([ "$mode" = replace ] && echo "Make Discord open with Cinder" || echo "Add Cinder to your app menu")"; s_mode=$steps
   else
      step "Unpack Cinder"; s_unpack=$steps
      step "Install Cinder and get it ready for your Discord"; s_inst=$steps
   fi
   if [ -n "$remove_owned" ]; then
      step "Remove the copy of Discord's app Cinder no longer uses"; s_px=$steps
   fi
   step "Finish"; s_rec=$steps

   if [ -n "$verbose" ] && [ -z "$yes" ] && [ "$action" = install ]; then
      section "Plan"
      i=1
      while [ $i -le $steps ]; do eval "say \"  $g_dot \$st_title_$i\""; i=$((i + 1)); done
      say "  $g_dot Mode: $mode"
   fi
   [ "$action" = install ] && plain_plan
   # (what the system lacks comes after the plan: whoever is asked for a password knows by then what it is for)
   if [ "$os" = linux ]; then linux_preflight; fi
   if [ -n "$want_phoenix" ] || [ "$action" = install ]; then discord_needs; fi
   if [ -n "$dry_run" ]; then
      dl_n=${a_size:-0}
      script_asset && dl_n=$((dl_n + ${a_size:-0}))
      dry_downloads "$dl_n"
   fi
   if [ -z "$yes" ] && [ "$action" = install ]; then confirm "Install Cinder?" || die "cancelled"; fi
   if [ -n "$win" ] && [ "$action" = install ]; then
      win_dialog --question "Install Cinder $release to use plugins in Discord?

Cinder will:$win_plan${need_note:+

$need_note}

Good to know: $win_gate${CINDER_SETUP_VERSION:+

Cinder Setup $CINDER_SETUP_VERSION installs Cinder $release, the newest release.}" --ok-label=Install --cancel-label=Cancel || die "cancelled"
      ask_notes_window
      if ask_links; then
         # (closing the window is a no)
         if win_dialog --question "$LINKS_ASK

If you choose No, they keep opening as they do now." --default-cancel --ok-label=Yes --cancel-label=No; then links=on; else links=off; fi
      fi
   fi
   ask_quit
   if [ -n "$win" ] && [ "$action" = install ]; then win_open; fi
   [ -z "$links" ] || vlog "discord:// links open in Discord with Cinder: $links"

   draw_plan "Installing"
   [ "$os" != linux ] || [ -n "$dry_run$from_checkout" ] || unfinished=1
   if [ -n "$want_phoenix" ]; then
      get_phoenix "$s_pdl" "$s_pin"
      if [ "$os" = linux ]; then
         ph=$(phoenix_home)
         phx=$(linux_phoenix_binary "$ph" 2>/dev/null || echo "$ph/bin/discord-phoenix") phx_owned=$ph
      else phx=$owned_default/Discord.app phx_owned=$phx; fi
      phx_version=$pick_version phx_channel=${pick_channel:-pinned}
   else quit_discord "$s_quit"; fi
   asset "$(main_role)"
   download "$s_dl" "$a_url" "$work/$a_name" "$a_size" "$a_sha"
   main_file=$work/$a_name
   script_asset || die "the manifest lists no install.sh"
   download "$s_self" "$a_url" "$work/install.sh.new" "$a_size" "$a_sha"
   if [ "$os" = linux ]; then
      run_step "$s_unpack" linux_unpack
      scan_begin
      run_step "$s_inst" linux_install
      run_step "$s_mode" linux_mode
   else
      run_step "$s_unpack" mac_unpack
      scan_begin
      prog_begin
      run_step "$s_inst" mac_install
   fi
   if [ -n "$remove_owned" ]; then
      # (opened again since: it stays, and install.conf goes on naming it, as after a "Keep it")
      if [ -z "$dry_run" ] && discord_in_way; then kept_owned=$remove_owned; skip_step "$s_px" "Discord is open"
      else run_step "$s_px" remove_owned_phoenix "$remove_owned"; fi
   fi
   run_step "$s_rec" save_record
   end_plan
   [ "$os" = linux ] && patch_source
   undo_note
   summary_install
}

main_role() { [ "$os" = linux ] && echo bundle || echo installer; }

# (the tested build of the user's own channel only: a PTB or Canary app doesn't move to stable's)
pinned_newer() {
   p=$(awk -F'\t' -v k="$osarch" '$1 == "phoenix" && $2 == k && $7 == 1 { print $3 }' "$man")
   pn_url=$(awk -F'\t' -v k="$osarch" '$1 == "phoenix" && $2 == k && $7 == 1 { print $6 }' "$man")
   [ "$(url_channel "$pn_url")" = "$(own_channel)" ] || return 1
   [ -n "$p" ] && [ -n "$phx_version" ] && [ "$p" != "$phx_version" ] && version_ge "$p" "$phx_version"
}

# maybe_newer: is a look for another Discord build worth it? The release names tested builds of stable only, so
# --update asks Discord about a PTB or Canary app's own channel (choose_phoenix takes one this release supports).
# On Linux --update and an install over Cinder's own app look on every channel once that app is about to end or crashes.
maybe_newer() {
   pinned_newer && return 0
   renews && return 0
   [ "$action" = update ] && [ "$(own_channel)" != stable ]
}
renews() { [ "$os" = linux ] && [ "$action" != repair ] && [ -n "$phx_owned" ] && { discord_ends_soon || discord_crashes; }; }

# discord_crashes: Cinder's own Discord closed right after its starts, and no older one could go back in (linux_discord.py ran),
# or it is a refused one that was put in by hand.
discord_crashes() {
   [ -n "$phx_version" ] && [ -r "$state_dir/discord.json" ] || return 1
   [ "$(json_field crashed <"$state_dir/discord.json")" = "$phx_version" ] || discord_refused | grep -qxF "$phx_version it closed right after its start"
}

# newest_offer VERSION [no]: the line in $offers of the newest build of $cp_own that this release supports ("no": that is
# refused) and that is newer than VERSION, else $keep.
newest_offer() {
   awk -F'|' -v own="$cp_own" -v cur="$1" -v ok="${2:-1}" -v keep="$keep" '
      function ge(a, b,   x, y, n, m, i) { n = split(a, x, "."); m = split(b, y, ".")
         for (i = 1; i <= (n > m ? n : m); i++) { if (x[i] + 0 != y[i] + 0) return x[i] + 0 > y[i] + 0 }
         return 1 }
      $6 == ok && $7 == own && ge($2, cur) && $2 != cur && (best == "" || ge($2, best)) { best = $2; line = NR }
      END { print (line ? line : keep) }' "$offers"
}

# cp_stays: why a newer Discord isn't taken and the one there stays, when it is a refused one.
choose_phoenix() {
   dsection "Discord Phoenix"
   if [ "$DOWNLOAD_PHOENIX_ALLOWED" != 1 ]; then
      [ -n "$phx" ] && return 0
      die "no Phoenix install found. Install Discord's new desktop app first (or pass --phoenix PATH)."
   fi
   [ -z "$phx" ] && vlog "No Phoenix install found. Cinder can download it from Discord's own servers."
   [ -n "$phx_owned" ] && vlog "Phoenix $phx_version was installed by Cinder; looking for a newer build."
   phoenix_offers
   # cp_switch: another channel than the app's was asked for (or there is no app of Cinder's yet)
   cp_own=$(own_channel) cp_gone='' cp_switch=''
   if [ -n "$channel" ] && { [ -z "$phx_owned" ] || [ "$(channel=''; own_channel)" != "$cp_own" ]; }; then cp_switch=1; fi
   case $cp_own in ptb) cp_name=PTB ;; canary) cp_name=Canary ;; *) cp_name=stable ;; esac
   # (for stable the release's own tested build is still right)
   case " $po_wrong " in *" $cp_own "*) grep -q "|$cp_own\$" "$offers" ||
      die "Discord's answer for its $cp_name channel names a package of another channel. Nothing was changed. Try again later" ;; esac
   [ -s "$offers" ] || { [ -n "$phx" ] && [ -z "$cp_switch" ] && return 0
      [ -z "$po_net" ] || die "could not ask Discord for its new app. $NET_HINT"
      die "no Phoenix build for $osarch found (Discord's servers or the manifest)"; }
   set --
   while IFS='|' read -r label _; do set -- "$@" "Download $label"; done <"$offers"
   if [ -n "$phx" ]; then set -- "$@" "Keep Phoenix $phx_version"; else set -- "$@" "Cancel (install Phoenix yourself, then run this again)"; fi
   keep=$#
   # The PTB or Canary app Cinder downloaded is gone: only that channel again, never another one unasked.
   [ -z "$phx" ] && [ -z "$channel" ] && [ "$cp_own" != stable ] && { [ -z "$verbose" ] || [ -z "$tty_in" ]; } && cp_gone=1
   # --channel ptb or canary with nobody to ask (--yes, no terminal): that channel's build, or none
   cp_named=''
   [ -n "$channel" ] && [ "$cp_own" != stable ] && [ -z "$tty_in" ] && cp_named=1
   # (an install over an app that is about to end is an update of it, unless there is a menu to choose from)
   if [ "$action" = update ] || [ -n "$cp_gone$cp_named" ] || { [ -z "$channel$verbose" ] && renews; }; then
      # The newest build of the user's own channel that this release supports, and never older than what
      # is installed from that channel.
      cp_cur=${phx_version:-0}
      [ -z "$cp_switch" ] || cp_cur=0
      pick=$(newest_offer "$cp_cur")
   elif [ -n "$channel" ] || [ -n "$verbose" ]; then
      cp_line=$(stable_offer)   # with --channel ptb or canary, that channel's build
      if [ -n "$channel" ] && [ "$cp_own" != stable ]; then
         cp_line=$(awk -F'|' -v own="$cp_own" -v keep="$keep" '$7 == own && $6 != "no" { print NR; f = 1; exit } END { if (!f) print keep }' "$offers")
      fi
      # Never an older build than the installed one by itself: a repair keeps the app that is there, and so does an
      # install over Cinder's own app of that channel. Only a choice in the menu goes back.
      if [ -n "$phx_version" ] && [ "$cp_line" != "$keep" ] &&
         { { [ -n "$phx_owned" ] && [ -z "$cp_switch" ]; } || { [ -z "$phx_owned" ] && [ "$action" = repair ] && [ "$cp_own" = stable ]; }; }; then
         cp_new=$(sed -n "${cp_line}p" "$offers" | cut -d'|' -f2)
         if version_ge "$phx_version" "$cp_new"; then
            cp_line=$keep cp_switch=
            if ! supported "$phx_version"; then
               cp_line=$(newest_offer "$phx_version")
               [ "$cp_line" != "$keep" ] ||
                  say "  Cinder $release does not support Discord $phx_version yet. It stays, because the newest build Cinder supports is older. To go back to one, run this installer in a terminal with --channel $cp_own, without --yes, and choose it."
            fi
         fi
      fi
      menu pick "$cp_line" "Which version of Discord's new desktop app (Phoenix) do you want?" "$@"
   else
      pick=$(stable_offer)   # the build this release was tested with, or Discord's newest once that one is about to end
      # (an install or a repair over an app, with a refused one on offer: what is left can be older than the one there)
      if [ -n "$phx" ] && cut -d'|' -f6 "$offers" | grep -qx no; then pick=$(newest_offer "${phx_version:-0}"); fi
      [ "$pick" != "$keep" ] || [ -n "$phx" ] || [ -z "$po_net" ] || die "could not ask Discord for its new app. $NET_HINT"
      [ "$pick" != "$keep" ] || [ -n "$phx" ] || die "Discord named no stable build of its new app for $osarch, and this release knows none that still works. Nothing was changed. Try again later"
      vlog "Phoenix build: $(sed -n "${pick}p" "$offers" | cut -d'|' -f1)"
   fi
   if [ "$pick" = "$keep" ]; then
      cp_line=$(newest_offer "${phx_version:-0}" no)
      if [ "$cp_line" != "$keep" ]; then
         cp_line=$(sed -n "${cp_line}p" "$offers" | cut -d'|' -f2)
         cp_why="Discord $cp_line is out, but Cinder doesn't take it: $(awk -v v="$cp_line" '$1 == v { sub(/^[^ ]* /, ""); print; exit }' "$work/refused")"
         cp_stays="$cp_why. Discord $phx_version stays."
      elif grep -q "|$cp_own\$" "$offers"; then cp_why="Cinder $release does not support a current $cp_name build yet"
      elif case "$po_net " in *" $cp_own "*) ;; *) false ;; esac; then cp_why="Discord could not be asked for its $cp_name build (check your internet connection)"
      else cp_why="Discord named no $cp_name build for $osarch"; fi
      cp_ways="Nothing was changed. To install $cp_name anyway, run this installer in a terminal with --channel $cp_own, without --yes or --update, and choose its build. To use the stable app instead, run it with --channel stable."
      [ -z "$cp_gone" ] || die "The Discord $cp_name app that Cinder downloaded is gone, and $cp_why. $cp_ways"
      if [ -n "$cp_switch" ] && { [ -z "$tty_in" ] || [ "$action" = update ]; }; then   # (nobody chose to keep it)
         [ "$cp_own" != stable ] || die "$cp_why. Nothing was changed."
         die "$cp_why. $cp_ways"
      fi
      [ -n "$phx" ] && return 0
      die "no Phoenix to install Cinder for"
   fi
   line=$(sed -n "${pick}p" "$offers")
   pick_version=$(printf '%s' "$line" | cut -d'|' -f2)
   pick_url=$(printf '%s' "$line" | cut -d'|' -f3)
   pick_sha=$(printf '%s' "$line" | cut -d'|' -f4)
   pick_size=$(printf '%s' "$line" | cut -d'|' -f5)
   pick_channel=$(printf '%s' "$line" | cut -d'|' -f7)
   case $line in Latest\ *) ;; *) [ "$pick_channel" = stable ] && pick_channel= ;; esac   # (saved as "pinned")
   discord_url_ok "$pick_url" || die "refusing $pick_url (not Discord's package host)"
   [ -n "$pick_size" ] || pick_size=$(head_size "$pick_url")
   # Linux: python3 can do it, and linux_preflight names that with everything else that is missing.
   if [ "$os" = macos ] && ! unbrotli_cmd >/dev/null; then
      die "unpacking Discord's package needs brotli (or node): brew install brotli"
   fi
   if [ "$os" = macos ] && [ -e "$owned_default/Discord.app" ] && [ -z "$phx_owned" ]; then
      die "$owned_default/Discord.app is there and Cinder did not put it there; it stays. Use it with --phoenix, or move it."
   fi
   want_phoenix=1
}

# Size of a Discord package before downloading it (for the progress bar; Discord's API lists none).
head_size() {
   [ -n "$dry_run" ] && [ -n "${CINDER_FIXTURES:-}" ] && { wc -c <"$(fixture_path "$1")" | tr -d ' '; return; }
   need curl || return 0
   curl -fsSIL --proto '=https' --proto-redir '=https' --tlsv1.2 "$1" 2>/dev/null | tr -d '\r' | awk 'tolower($1) == "content-length:" { n = $2 } END { print n + 0 }'
}

# Discord's access gate, said before anything is downloaded: Discord opens its new desktop app
# (Phoenix) to some accounts only. On Linux Cinder lets the others in where it can
# (runtime/core/app_access.h); on a Mac it has nothing for that yet. Said on every install, also for
# a Phoenix the user already has or names with --phoenix (an official build that was never logged
# in to is just as gated); not on --update/--repair.
gate_note() {
   [ "$action" = install ] || return 0
   section "Good to know"
   win_gate=
   gate_line "Cinder runs on Discord's new desktop app (Phoenix). Only some accounts have access."
   gate_line "If your account lacks access, Discord shows \"No Access\" after you log in."
   if [ "$os" = linux ]; then
      gate_line "Cinder lets you in there where it can. To keep that page: cinder --app-access off"
      gate_line "Your regular Discord keeps working either way."
   else
      gate_line "Cinder can't grant access. Your regular Discord keeps working either way."
   fi
   gate_line "Client mods are against Discord's Terms of Service and can put your account at risk."
   return 0
}
# A line of the gate note: on the terminal, and in --window's question as one paragraph.
gate_line() { say "  $1"; win_gate="$win_gate${win_gate:+ }$1"; }

# The question about privacy notes: only at the first install, and only with a person there. A settings.json, or the runtime's
# copy of the last good one, means that Cinder was here before: what is in there counts, and nothing is asked.
# notes_off: 1 for a "no". The same words are in install.ps1, installer.cpp and CinderInstaller.swift
# (tools/test_notes_question.py).
notes_question="Do you want to see privacy notes on plugins?"
notes_text="Each plugin then says if it contacts another service, sends something about you or keeps data on this computer. You can change this later in Cinder's settings."
notes_unasked() {
   [ "$action" = install ] && [ -z "$installed_version$from_checkout" ] &&
      ! there "$state_dir/settings.json" && ! there "$state_dir/settings.json.last-good.json"
}
ask_notes() {
   notes_off=
   [ -n "$tty_in" ] && notes_unasked || return 0
   section "$notes_question"
   if [ -n "${folds:-}" ]; then say "  $notes_text"
   else printf '%s\n' "$notes_text" | fold -s -w 88 | sed 's/^/  /; s/ *$//'; fi
   menu notes_pick 1 "Show privacy notes?" "Yes (recommended)" "No"
   if [ "$notes_pick" = 2 ]; then notes_off=1; fi
}
# --window: "No" is zenity's OK button here. Closing the window, Escape and a zenity that can't show it all end like Cancel or
# an error, so only a click on "No" is a "no".
ask_notes_window() {
   notes_unasked || return 0
   if win_dialog --question "$notes_question

$notes_text" --ok-label=No --cancel-label=Yes --default-cancel; then notes_off=1; fi
}
# Only a "no" is written: without a setting Cinder shows them. Never over a file that is there by now (set -C), and when it
# can't be written they show.
save_notes() {
   [ -n "$notes_off" ] || return 0
   if [ -n "$dry_run" ]; then vlog "would write $state_dir/settings.json (privacy notes on plugins: off)"; return 0; fi
   if ! there "$state_dir/settings.json" && (umask 077 && mkdir -p "$state_dir" && set -C &&
         { printf '{"plugins":{"Cinder":{"privacyNotes":false}}}\n' ||
            { rm -f "$state_dir/settings.json"; false; }   # (a full disk: made here just now, and cut)
         } >"$state_dir/settings.json") 2>/dev/null; then :
   else vlog "the answer about privacy notes was not saved, so they show"; fi
   return 0
}

# Linux, no --mode and no earlier install: open Discord with Cinder unless the user has a regular
# Discord app. Then Cinder becomes its own app, so their Discord keeps opening as before (it may be
# the only one that lets them in; see gate_note).
auto_mode() {
   if [ -n "$phx" ] && [ -z "$phx_owned" ]; then mode=replace   # they already run Discord's new app
   elif stock_discord; then mode=alongside
   else mode=replace; fi
   vlog "mode: $mode (chosen: ${stock_how:-no regular Discord found})"
}

# stock_discord: is a regular Discord app installed (deb/rpm/tarball, Flatpak, Snap)? Sets stock_how.
stock_discord() {
   stock_how=
   for d in /usr/share/applications /usr/local/share/applications "$data_home/applications" \
            /var/lib/flatpak/exports/share/applications "$data_home/flatpak/exports/share/applications" \
            /var/lib/snapd/desktop/applications; do
      for f in "$d"/discord.desktop "$d"/discord-ptb.desktop "$d"/discord-canary.desktop \
               "$d"/com.discordapp.Discord*.desktop "$d"/discord_discord.desktop; do
         [ -f "$f" ] || continue
         grep -q 'cinder' "$f" 2>/dev/null && continue
         stock_how=$f
         return 0
      done
   done
   return 1
}

# ask_links: with Cinder next to another Discord (alongside), who gets discord:// links? They stay where they are
# unless the user says yes. Only a first install asks, after the question about privacy notes; linux.py keeps the
# answer (linux.json "links"), and `cinder --links on|off` changes it.
ask_links() {
   [ "$os" = linux ] && [ "$mode" = alongside ] && [ "$action" = install ] && [ -z "$links$installed_version$from_checkout" ]
}
LINKS_ASK="Open discord:// links, such as invites from your browser, in Discord with Cinder?"

# asks_login: does the user have to log in to the app Cinder downloads or downloaded? Linux: not when it was opened before
# (its own folder is there from its first start on). An earlier run may have downloaded it.
asks_login() {
   [ "$action" = install ] || return 1
   [ "$os" = linux ] || { [ -n "$want_phoenix" ]; return; }
   [ -n "$want_phoenix$phx_owned" ] && [ ! -d "$data_home/discord-phoenix" ]
}

# What will happen, in a few plain lines, before the one question.
plain_plan() {
   section "Cinder will"
   win_plan=
   [ -z "$want_phoenix" ] && [ "$phx_how" = search ] && plan_line "use the Discord in $(tilde "$(linux_phoenix_root "$phx")")"
   [ -n "$want_phoenix" ] && plan_line "download Discord's new desktop app${pick_version:+ ($pick_version)} from Discord ($(human "${pick_size:-0}"))"
   if [ "$os" = linux ] && [ -n "$want_phoenix" ]; then
      if pn_kb=$(phoenix_need); then plan_line "need about $(human $((pn_kb * 1024))) of free disk space for it"; fi   # (what phoenix_room looks for)
   fi
   if [ "$mode" = replace ]; then plan_line "open whenever you open Discord"
   else plan_line "be its own app in your menu; your regular Discord stays as it is"; fi
   [ "$os" = linux ] && [ "$mode" = alongside ] && [ "$links" = on ] && plan_line "open discord:// links"
   asks_login && plan_line "ask you to log in once in Discord's new app"
   [ -n "$remove_owned" ] && plan_line "remove the copy of Discord's app it downloaded before ($(tilde "$remove_owned"))"
   pn_app=${want_phoenix:+ and of this app}
   [ -n "$pn_app" ] || pn_app=${phx_owned:+" and of the Discord app it downloaded"}
   [ "$os" = linux ] && [ "$(updates_mode)" = auto ] &&
      plan_line "look for new versions of itself$pn_app, and put them in when Discord starts"
   return 0
}
# dry_downloads [BYTES]: what a dry run downloads (BYTES of Cinder's own files, and Discord's app when
# this run needs it), said before it starts.
dry_downloads() {
   [ -n "$dry_run" ] || return 0
   dd_what=${1:+"Cinder ($(human "$1"))"}
   if [ -n "$want_phoenix" ] && [ -z "${dry_skip:-}" ]; then
      dd_size="size unknown"
      case ${pick_size:-} in '' | 0 | *[!0-9]*) ;; *) dd_size=$(human "$pick_size") ;; esac
      dd_what="${dd_what:+$dd_what and }Discord's app ($dd_size)"
   fi
   say ""
   if [ -n "${folds:-}" ]; then say "  Dry run: this downloads $dd_what into a temporary folder, checks it and deletes it again. Nothing else on this system changes."
   else
      say "  Dry run: this downloads $dd_what into a temporary folder,"
      say "  checks it and deletes it again. Nothing else on this system changes."
   fi
}
plan_line() { say "  $g_dot $1"; win_plan="$win_plan
  $g_dot $1"; }

# ---- package hints: the same names as patcher/linux.py PKGS and INSTALL_CMD (this script is
# standalone, so it carries its own copy; patcher/tests/test_pkg_hints.py checks they agree).
pkg_mgr() {
   if need apt-get; then echo apt
   elif need pacman; then echo pacman
   elif need dnf; then echo dnf
   elif need zypper; then echo zypper; fi
}

# pkg_names PM FEATURE...: the packages for these features.
pkg_names() {
   pn_pm=$1 pn_out=
   shift
   for pn_f in "$@"; do
      case $pn_pm:$pn_f in
         apt:python | dnf:python | zypper:python) pn_p=python3 ;;
         pacman:python) pn_p=python ;;
         *:tar) pn_p=tar ;;
         *:dialog) pn_p=zenity ;;
         *:brotli) pn_p=brotli ;;
         *:curl) pn_p=curl ;; *:awk) pn_p=gawk ;; *:find) pn_p=findutils ;; *:gzip) pn_p=gzip ;;   # (only this script: detect_system)
         # what Discord's app uses (discord_libs)
         *:vulkan-driver) pn_p=$(vulkan_pkgs "$pn_pm") ;;
         apt:xkb) pn_p=libxkbcommon0 ;; pacman:xkb | dnf:xkb) pn_p=libxkbcommon ;; zypper:xkb) pn_p=libxkbcommon0 ;;
         apt:xkb-x11 | zypper:xkb-x11) pn_p=libxkbcommon-x11-0 ;; *:xkb-x11) pn_p=libxkbcommon-x11 ;;
         pacman:stdcxx | pacman:gcc_s) pn_p=gcc-libs ;;
         dnf:stdcxx) pn_p=libstdc++ ;; *:stdcxx) pn_p=libstdc++6 ;;
         apt:gcc_s) pn_p=libgcc-s1 ;; dnf:gcc_s) pn_p=libgcc ;; zypper:gcc_s) pn_p=libgcc_s1 ;;
         pacman:vulkan) pn_p=vulkan-icd-loader ;; dnf:vulkan) pn_p=vulkan-loader ;; *:vulkan) pn_p=libvulkan1 ;;
         pacman:wayland) pn_p=wayland ;; dnf:wayland) pn_p=libwayland-client ;; *:wayland) pn_p=libwayland-client0 ;;
         pacman:fontconfig | dnf:fontconfig) pn_p=fontconfig ;; *:fontconfig) pn_p=libfontconfig1 ;;
         pacman:pulse) pn_p=libpulse ;; dnf:pulse) pn_p=pulseaudio-libs ;; *:pulse) pn_p=libpulse0 ;;
         apt:nss) pn_p=libnss3 ;; zypper:nss) pn_p=mozilla-nss ;; *:nss) pn_p=nss ;;
         apt:nspr) pn_p=libnspr4 ;; zypper:nspr) pn_p=mozilla-nspr ;; *:nspr) pn_p=nspr ;;
         apt:atk-bridge) pn_p=libatk-bridge2.0-0 ;; pacman:atk-bridge) pn_p=at-spi2-core ;;
         dnf:atk-bridge) pn_p=at-spi2-atk ;; zypper:atk-bridge) pn_p=libatk-bridge-2_0-0 ;;
         pacman:cups) pn_p=libcups ;; dnf:cups) pn_p=cups-libs ;; *:cups) pn_p=libcups2 ;;
         pacman:gbm) pn_p=mesa ;; dnf:gbm) pn_p=mesa-libgbm ;; *:gbm) pn_p=libgbm1 ;;
         apt:cairo | zypper:cairo) pn_p=libcairo2 ;; *:cairo) pn_p=cairo ;;
         apt:pango) pn_p=libpango-1.0-0 ;; zypper:pango) pn_p=libpango-1_0-0 ;; *:pango) pn_p=pango ;;
         apt:xcomposite) pn_p=libxcomposite1 ;; pacman:xcomposite) pn_p=libxcomposite ;;
         dnf:xcomposite) pn_p=libXcomposite ;; zypper:xcomposite) pn_p=libXcomposite1 ;;
         apt:xdamage) pn_p=libxdamage1 ;; pacman:xdamage) pn_p=libxdamage ;;
         dnf:xdamage) pn_p=libXdamage ;; zypper:xdamage) pn_p=libXdamage1 ;;
         apt:xfixes) pn_p=libxfixes3 ;; pacman:xfixes) pn_p=libxfixes ;; dnf:xfixes) pn_p=libXfixes ;; zypper:xfixes) pn_p=libXfixes3 ;;
         apt:xrandr) pn_p=libxrandr2 ;; pacman:xrandr) pn_p=libxrandr ;; dnf:xrandr) pn_p=libXrandr ;; zypper:xrandr) pn_p=libXrandr2 ;;
         pacman:va* | dnf:va*) pn_p=libva ;; *:va) pn_p=libva2 ;; *:va-drm) pn_p=libva-drm2 ;;
         apt:pipewire) pn_p=libpipewire-0.3-0 ;; pacman:pipewire) pn_p=libpipewire ;;
         dnf:pipewire) pn_p=pipewire-libs ;; zypper:pipewire) pn_p=libpipewire-0_3-0 ;;
         apt:egl) pn_p=libegl1 ;; dnf:egl) pn_p=libglvnd-egl ;; *:egl) pn_p=libglvnd ;;
         *) pn_p= ;;
      esac
      case " $pn_out " in *" $pn_p "*) continue ;; esac
      [ -n "$pn_p" ] && pn_out="$pn_out${pn_out:+ }$pn_p"
   done
   printf '%s' "$pn_out"
}

# pkg_cmd PM: the command a person runs; pkg_auto PM: the same without questions (run under sudo).
pkg_cmd() {
   case $1 in apt) echo "sudo apt install" ;; pacman) echo "sudo pacman -S --needed" ;;
      dnf) echo "sudo dnf install" ;; zypper) echo "sudo zypper install" ;; esac
}
pkg_auto() {
   case $1 in apt) echo "apt-get install -y" ;; pacman) echo "pacman -S --needed --noconfirm" ;;
      dnf) echo "dnf install -y" ;; zypper) echo "zypper --non-interactive install" ;; esac
}

# fixed_system: "ostree" (Fedora Silverblue, Kinoite, Bazzite) or "ro" (SteamOS, for example) where the system's own
# files are read-only, so that the package manager can't add anything; else nothing.
fixed_system() {
   if [ -e "${dsys:-}/run/ostree-booted" ]; then echo ostree
   elif mounted_with ro /usr; then echo ro; fi
}
# pkg_line PM PACKAGES: what a person does to get them.
pkg_line() {
   case $(fixed_system) in
      ostree) printf '%s, then restart the computer' "$(whole "rpm-ostree install $2")" ;;
      ro) printf "%s (this system's own files are read-only: its documentation says how to add packages)" "$2" ;;
      *) whole "$(pkg_cmd "$1") $2" ;;
   esac
}

# pkg_hint FEATURE...: how to install them on this distribution, for a message.
pkg_hint() {
   ph_pm=$(pkg_mgr)
   ph_p=
   [ -n "$ph_pm" ] && ph_p=$(pkg_names "$ph_pm" "$@")
   if [ -n "$ph_p" ]; then pkg_line "$ph_pm" "$ph_p"
   else printf "install %s with your distribution's package manager" "$(pkg_names apt "$@")"; fi
}

# can_sudo: may the installer offer to run a command as root? run_sudo CMD: does it (apt with a fresh list when it
# fails with the old one). Its output goes into the log, so a question of a package, such as tzdata's for the time
# zone, would wait unseen: DEBIAN_FRONTEND.
can_sudo() { [ -z "$(fixed_system)" ] && [ -z "$gui" ] && [ -t 1 ] && need sudo && (exec 3<>/dev/tty) 2>/dev/null; }
run_sudo() {
   # (said from in there: that is after the password)
   sudo sh -c "echo '  Installing them now. This can take a few minutes.'
      { export DEBIAN_FRONTEND=noninteractive; $1 || { command -v apt-get >/dev/null && apt-get update && $1; }; } >&2" </dev/tty 2>>"$log"
}

# Linux needs Python 3.9+ (linux.py; the scanner is cinder-scan), tar, and brotli when a
# Discord download has no other decoder (needs_brotli_venv) and python3 can't make a venv for one, as on
# Debian and Ubuntu. With a terminal the installer offers to install what is missing through the
# distribution's package manager (sudo asks for the password); without one, or when declined, it stops
# and prints the command.
linux_preflight() {
   if [ -n "$dry_run" ] && needs_brotli_venv; then
      say "  would fetch the brotli module from PyPI into a temporary folder, to unpack Discord's package"
   fi
   pf_missing
   [ -z "$miss" ] && return 0
   preflight_cmds
   if [ -n "$dry_run" ]; then
      [ -z "$(fixed_system)" ] || pf_cmd=
      warn "missing:$miss (install with: $h)${pf_cmd:+; a real run would offer to install it}"
      return 0
   fi
   # With a terminal: show the command and ask (--yes accepts); sudo asks for the password there.
   # Never from the launchers (--gui, output in launcher.log): a password prompt there would wait
   # where nobody sees it.
   if [ -n "$pf_cmd" ] && can_sudo; then
      section "Required Linux packages"
      say "  Cinder needs$miss. The installer can run this command for you."
      say "    $(whole "sudo $pf_cmd")"
      [ -z "${pf_first:-}" ] || say "  $pf_first"
      if confirm "Install the required packages now? (sudo may ask for your Linux password)"; then
         if run_sudo "$pf_cmd"; then
            pf_missing
            [ -z "$miss" ] && { say "  $c_ok$g_ok$c_reset installed"; return 0; }
         fi
         die "could not install:$miss. Try: $h"
      fi
   fi
   die "Cinder needs:$miss. Install it with: $h
  then run this installer again."
}

# preflight_cmds: h (what a person runs) and pf_cmd (what sudo runs; empty without a known package
# manager) for what pf_missing found missing.
preflight_cmds() {
   pf_f=python
   case $miss in *brotli*) pf_f="$pf_f brotli" ;; esac
   case $miss in *tar*) pf_f="$pf_f tar" ;; esac
   pf_pm=$(pkg_mgr)
   if [ -n "$pf_pm" ]; then
      # shellcheck disable=SC2086  # feature names, one word each
      pf_p=$(pkg_names "$pf_pm" $pf_f)
      h=$(pkg_line "$pf_pm" "$pf_p") pf_cmd="$(pkg_auto "$pf_pm") $pf_p"
   else
      h="your distribution's package manager" pf_cmd=
   fi
}

pf_missing() {
   miss=
   need python3 || miss=" python3"
   if need python3; then
      python3 -I -c 'import sys; sys.exit(sys.version_info < (3, 9))' 2>/dev/null || miss="$miss python3>=3.9"
   fi
   if needs_brotli_venv && ! { need python3 && python3 -I -c 'import venv, ensurepip' 2>/dev/null; }; then
      miss="$miss brotli"
   fi
   need tar || miss="$miss tar"
}

# ---- what Discord's own app needs, looked at before its 336 MB are downloaded. The same list, for
# `cinder --doctor`, is patcher/linux_needs.py (patcher/tests/test_linux_needs.py compares them).
# What Discord cannot run without stops a real install; a missing library or driver is a warning with
# the packages that have it. What cannot be found out here is said ("not checked") and stops nothing.
PHOENIX_GLIBC=2.35
PHOENIX_LOADER=/lib64/ld-linux-x86-64.so.2
# library|package (pkg_names)|what Discord uses it for (rows with the same words stand together)
discord_libs() {
   cat <<'EOF_LIBS'
libxkbcommon.so.0|xkb|to start
libxkbcommon-x11.so.0|xkb-x11|to start
libstdc++.so.6|stdcxx|to start
libgcc_s.so.1|gcc_s|to start
libvulkan.so.1|vulkan|to draw its window
a Vulkan driver|vulkan-driver|to draw its window
libwayland-client.so.0|wayland|to open its window on Wayland
libfontconfig.so.1|fontconfig|to find your fonts
libpulse.so.0|pulse|for voice and sound
libnss3.so|nss|for Activities, apps and adding a card
libnspr4.so|nspr|for Activities, apps and adding a card
libatk-bridge-2.0.so.0|atk-bridge|for Activities, apps and adding a card
libcups.so.2|cups|for Activities, apps and adding a card
libgbm.so.1|gbm|for Activities, apps and adding a card
libcairo.so.2|cairo|for Activities, apps and adding a card
libpango-1.0.so.0|pango|for Activities, apps and adding a card
libXcomposite.so.1|xcomposite|for Activities, apps and adding a card
libXdamage.so.1|xdamage|for Activities, apps and adding a card
libXfixes.so.3|xfixes|for Activities, apps and adding a card
libXrandr.so.2|xrandr|for Activities, apps and adding a card
libva.so.2|va|for hardware video
libva-drm.so.2|va-drm|for hardware video
libpipewire-0.3.so.0|pipewire|for screen sharing on Wayland
libEGL.so.1|egl|for screen sharing on Wayland
EOF_LIBS
}

# is_linux_here: 0 when these checks look at a Linux (a dry run for Linux can run elsewhere). Tests:
# CINDER_TEST_SYSTEM=DIR in a dry run is where /etc, /lib64, /usr, /sys and /proc are looked for.
is_linux_here() {
   dsys=
   [ -n "$dry_run" ] && dsys=${CINDER_TEST_SYSTEM:-}
   [ "$os" = linux ] && { [ -n "$dsys" ] || [ "$(uname -s)" = Linux ]; }
}

# libc_kind: libc_is becomes "glibc 2.39" or "musl", or empty when it can't be told.
libc_kind() {
   libc_is=$(getconf GNU_LIBC_VERSION 2>/dev/null) || libc_is=
   case $libc_is in "glibc "[0-9]*) return 0 ;; esac
   libc_is=
   lk=$(ldd --version 2>&1 | head -n 1)
   case $lk in
      musl*) libc_is=musl ;;
      *GNU* | *GLIBC*) lk=${lk##* }; case $lk in [0-9]*.[0-9]*) libc_is="glibc $lk" ;; esac ;;
      *) if [ ! -e "$dsys$PHOENIX_LOADER" ]; then
            for lk in "$dsys"/lib/ld-musl-*.so.1; do [ -e "$lk" ] && libc_is=musl; done
         fi ;;
   esac
   return 0
}

is_nixos() {
   [ -e "$dsys/etc/NIXOS" ] || grep -Eq '^ID="?nixos"?$' "$dsys/etc/os-release" 2>/dev/null
}

# cant_run TEXT: Discord's app can never run here. A real run ends, a dry run says so and goes on (cannot: without
# the checks after it, which a real run doesn't get to).
cant_run() {
   cannot=1
   if [ -n "$dry_run" ]; then warn "$1 (a real run would stop here)"; return 0; fi
   die "$1 Nothing was changed."
}

# discord_can_run: the processor, the C library and the program loader that Discord's app is built for.
discord_can_run() {
   cannot=
   is_linux_here || return 0
   # (arm64: the release's manifest says whether there is a Cinder for it)
   case $uname_arch in
      x86_64) ;;
      arm64) return 0 ;;
      *) cant_run "Discord's new desktop app for Linux only runs on 64-bit Intel and AMD computers (x86-64). This one is $uname_arch."; return 0 ;;
   esac
   if [ "$(getconf LONG_BIT 2>/dev/null)" = 32 ]; then
      cant_run "Discord's new desktop app needs a 64-bit Linux (x86-64). This one is a 32-bit system on a 64-bit processor."; return 0
   fi
   cr_loader=
   if [ -e "$dsys$PHOENIX_LOADER" ]; then cr_loader=$(readlink -f "$dsys$PHOENIX_LOADER" 2>/dev/null || echo "$PHOENIX_LOADER"); fi
   # NixOS has no loader for programs that weren't built for it, or one that only prints a message (stub-ld).
   if is_nixos; then
      case ${cr_loader:-none} in
         none | *stub-ld*)
            cant_run "NixOS can't start Discord's new desktop app as it is: that is an ordinary Linux program, and NixOS only starts programs built for it. Set programs.nix-ld.enable = true in your NixOS configuration and add the libraries Discord uses to programs.nix-ld.libraries, or run this installer and Discord in an FHS environment. Cinder isn't tested on NixOS."
            return 0 ;;
      esac
   fi
   libc_kind
   case $libc_is in
      musl)
         cant_run "Discord's new desktop app needs glibc, the usual C library of Linux. This system uses musl instead (as Alpine Linux does), so Discord's app and Cinder can't run on it."
         return 0 ;;
      "glibc "*)
         if ! version_ge "${libc_is#glibc }" "$PHOENIX_GLIBC"; then
            cant_run "Discord's new desktop app needs glibc $PHOENIX_GLIBC or newer. This system has $libc_is, so it is too old: Ubuntu 22.04, Debian 12, Fedora 36 and later ones are new enough."
            return 0
         fi ;;
      *) say "  Not checked: this system's C library (Discord's app needs glibc $PHOENIX_GLIBC or newer)." ;;
   esac
   fact "C library" "${libc_is:-unknown}"
   [ -n "$cr_loader" ] ||
      cant_run "This system has no $PHOENIX_LOADER, which starts ordinary 64-bit Linux programs, so Discord's new desktop app can't run on it."
   return 0
}

# mounted_with OPTION DIR: 0 when DIR (or the nearest folder above it that is there) is on a filesystem mounted
# with OPTION (noexec: it runs no programs), 1 when without it, 2 when that can't be told.
mounted_with() {
   ne_d=$2
   while [ ! -d "$ne_d" ]; do
      ne_up=$(dirname "$ne_d")
      [ "$ne_up" != "$ne_d" ] || return 2
      ne_d=$ne_up
   done
   ne_d=$(cd "$ne_d" 2>/dev/null && pwd -P) || return 2
   [ -r "${dsys:-}/proc/self/mounts" ] || return 2
   # The longest mount point above it; of several at one place the last one is on top.
   NE_D=$ne_d NE_O=$1 awk '
      BEGIN { d = ENVIRON["NE_D"] "/"; o = "," ENVIRON["NE_O"] ","; best = 0 }
      { p = $2; gsub(/\\040/, " ", p); gsub(/\\011/, "\t", p); gsub(/\\012/, "\n", p); gsub(/\\134/, "\\", p)
        if (p != "/") p = p "/"
        if (index(d, p) == 1 && length(p) >= best) { best = length(p); has = index("," $4 ",", o) } }
      END { exit(best == 0 ? 2 : has ? 0 : 1) }' "${dsys:-}/proc/self/mounts" 2>/dev/null
}

# discord_folders: programs have to run where Discord's app and Cinder's own files go.
discord_folders() {
   is_linux_here || return 0
   if [ -n "$want_phoenix" ]; then
      mounted_with noexec "$(dirname "$(phoenix_home)")"
      case $? in
         0) cant_run "Discord's new desktop app can't start from $(tilde "$(phoenix_home)"): that is on a filesystem mounted noexec, which runs no programs. Pick another folder with --dir." ;;
         2) say "  Not checked: whether programs can run in $(tilde "$(phoenix_home)")." ;;
      esac
   fi
   mounted_with noexec "$state_dir"
   case $? in
      0) cant_run "Cinder can't run from $(tilde "$state_dir"): that is on a filesystem mounted noexec, which runs no programs. Set CINDER_DATA_DIR to a folder on another one." ;;
      2) say "  Not checked: whether programs can run in $(tilde "$state_dir")." ;;
   esac
   return 0
}

# lib_there NAME: 0 when the 64-bit library NAME is on this system, 1 when not, 2 when that can't be told
# (no list from ldconfig, and not in a usual folder). Uses lib_cache (discord_needs).
lib_there() {
   printf '%s\n' "$lib_cache" | awk -v n="$1" '$1 == n && /x86-64/ { f = 1 } END { exit !f }' && return 0
   lt_ifs=$IFS; IFS=:
   for lt_d in ${LD_LIBRARY_PATH:-} "$dsys/lib64" "$dsys/usr/lib64" "$dsys/lib/x86_64-linux-gnu" "$dsys/usr/lib/x86_64-linux-gnu" \
               "$dsys/usr/lib" "$dsys/lib" "$dsys/usr/local/lib64" "$dsys/usr/local/lib"; do
      if [ -n "$lt_d" ] && [ -f "$lt_d/$1" ] && [ "$(binary_arch "$lt_d/$1")" = x86_64 ]; then IFS=$lt_ifs; return 0; fi
   done
   IFS=$lt_ifs
   case $lib_cache in *x86-64*) return 1 ;; esac
   return 2
}

# vulkan_driver: 0 when a Vulkan driver is installed: its description where the Vulkan loader looks for one.
# (a 32-bit one, for games, does not count)
vulkan_driver() {
   vd_ifs=$IFS; IFS=:
   for vd_f in ${VK_DRIVER_FILES:-} ${VK_ICD_FILENAMES:-} ${VK_ADD_DRIVER_FILES:-}; do
      if [ -f "$vd_f" ]; then IFS=$vd_ifs; return 0; fi
   done
   for vd_d in "$data_home" "${XDG_CONFIG_HOME:-$home/.config}" ${XDG_DATA_DIRS:-} "$dsys/etc" "$dsys/etc/xdg" "$dsys/usr/local/share" \
               "$dsys/usr/share" "$dsys/run/opengl-driver/share"; do
      for vd_f in "$vd_d"/vulkan/icd.d/*.json; do
         case $vd_f in *.i[3-6]86.json) continue ;; esac
         if [ -f "$vd_f" ]; then IFS=$vd_ifs; return 0; fi
      done
   done
   IFS=$vd_ifs
   return 1
}

# vulkan_pkgs PM: the Vulkan drivers for the graphics cards in this computer.
vulkan_pkgs() {
   case $1 in apt | dnf) echo mesa-vulkan-drivers; return 0 ;; esac
   vp_out=
   for vp_v in $(cat "${dsys:-}"/sys/class/drm/card*/device/vendor 2>/dev/null | sort -u); do
      case $1:$vp_v in
         pacman:0x8086) vp_out="$vp_out vulkan-intel" ;;
         pacman:0x1002) vp_out="$vp_out vulkan-radeon" ;;
         pacman:0x10de) if [ -e "${dsys:-}/proc/driver/nvidia/version" ]; then vp_out="$vp_out nvidia-utils"; else vp_out="$vp_out vulkan-nouveau"; fi ;;
         zypper:0x8086) vp_out="$vp_out libvulkan_intel" ;;
         zypper:0x1002) vp_out="$vp_out libvulkan_radeon" ;;
         # (only Tumbleweed has this one; zypper installs nothing at all when it doesn't know one of the names)
         zypper:0x10de) grep -Eq '^ID="?(opensuse-leap|sle)' "${dsys:-}/etc/os-release" 2>/dev/null || vp_out="$vp_out libvulkan_nouveau" ;;
      esac
   done
   # (another card, or none that can be seen: the driver that draws with the processor)
   [ -n "$vp_out" ] || case $1 in pacman) vp_out=vulkan-swrast ;; zypper) vp_out=libvulkan_lvp ;; esac
   echo $vp_out
}

# find_needs: dn_feats (the packages' names for pkg_names), dn_text (a line for each thing Discord can't do)
# and dn_unknown (what could not be looked for).
find_needs() {
   dn_feats='' dn_text='' dn_unknown='' dn_last=''
   lib_cache=$(PATH="$PATH:/usr/sbin:/sbin"; ldconfig -p 2>/dev/null)
   while IFS='|' read -r dn_lib dn_feat dn_why; do
      case $dn_feat in
         vulkan-driver) vulkan_driver ;;
         wayland) [ -z "${WAYLAND_DISPLAY:-}" ] || lib_there "$dn_lib" ;;
         *) lib_there "$dn_lib" ;;
      esac
      case $? in
         1)
            dn_feats="$dn_feats $dn_feat"
            if [ "$dn_why" = "$dn_last" ]; then dn_text="$dn_text, $dn_lib"
            else
               dn_text="$dn_text
    $dn_why: $dn_lib"
               dn_last=$dn_why
            fi ;;
         2) dn_unknown="$dn_unknown${dn_unknown:+, }$dn_lib" ;;
      esac
   done <<EOF_NEEDS
$(discord_libs)
EOF_NEEDS
}

# discord_needs: the libraries and the Vulkan driver Discord's app uses. Missing ones are said once, with the
# command for them; in a terminal the installer offers to run it. need_note is the same for --window.
discord_needs() {
   need_note=
   is_linux_here && [ "$arch" = x86_64 ] && [ -z "${cannot:-}" ] || return 0
   find_needs
   [ -z "$dn_unknown" ] || say "  Not checked, as this system can't list its libraries: $dn_unknown (Discord's app uses them)."
   [ -n "$dn_feats" ] || return 0
   dn_pm=$(pkg_mgr)
   # shellcheck disable=SC2086  # feature names, one word each
   dn_how=$(pkg_hint $dn_feats)
   dn_msg="Discord's new desktop app needs something this system doesn't have:$dn_text"
   # (not with --yes: these aren't Cinder's own needs, and sudo would ask for a password where nobody waits for it)
   if [ -z "$dry_run" ] && [ -z "$yes" ] && [ -n "$dn_pm" ] && can_sudo; then
      warn "$dn_msg"
      say "  The installer can run this command for you:"
      say "    $dn_how"
      if confirm "Install that now? (sudo may ask for your Linux password)"; then
         # shellcheck disable=SC2086
         if run_sudo "$(pkg_auto "$dn_pm") $(pkg_names "$dn_pm" $dn_feats)"; then
            find_needs
            [ -n "$dn_feats" ] || { say "  $c_ok$g_ok$c_reset installed"; return 0; }
         fi
         warn "that did not install everything. Cinder is installed all the same. Until you run the command yourself, Discord may not start or lack those things: $dn_how"
      else say "  Going on without. Discord may not start, or lack those things, until you run that command."; fi
      return 0
   fi
   need_note="$dn_msg
  Get it with: $dn_how"
   warn "$need_note"
}

source_fallback() {
   here=$(cd "$(dirname "$0")" 2>/dev/null && pwd)
   if [ -f "$here/../install-linux.sh" ]; then
      say "  This is a Cinder checkout: build from source with"
      say "    $(whole "sh $here/../install-linux.sh${phoenix_arg:+ --phoenix $(visible "$phoenix_arg")}")"
   else
      say "  To build it from source: $(whole "git clone --recursive --branch main https://github.com/cindermod/cinder")"
      say "  then run ./install-linux.sh in it (needs g++, node 18+, Python 3.9+, git)."
   fi
}

linux_unpack() {
   mkdir -p "$work/bundle"
   tar -xzf "$main_file" -C "$work/bundle" || return 1
   # cinder-scan by its ELF header, not `[ -x ]`: on a /tmp mounted noexec nothing there can run,
   # whatever its mode. linux.py copies it into <data>/app, makes it executable and runs it there.
   [ -f "$work/bundle/libcinder.so" ] && [ -f "$work/bundle/patcher/linux.py" ] && [ -f "$work/bundle/cinder-scan" ] &&
      [ "$(od -An -tx1 -N4 "$work/bundle/cinder-scan" | tr -d ' \n')" = 7f454c46 ] ||
      { echo "bundle is incomplete"; return 1; }
   vlog "bundle: $(cat "$work/bundle/VERSION" 2>/dev/null)"
}

linux_install() {
   [ -n "$phx" ] || { echo "no Phoenix"; return 1; }
   set -- --install --runtime "$work/bundle/libcinder.so" --phoenix "$phx"
   # The mode's desktop id every time: linux.json keeps its own, and a switch that failed after
   # linux.py saved it (install.conf still names the old mode) would otherwise never be put right.
   if [ "$mode" = alongside ]; then set -- "$@" --desktop-id none; else set -- "$@" --desktop-id com.discord.libdiscord; fi
   [ -z "$links" ] || set -- "$@" --links "$links"
   act env CINDER_DATA_DIR="$state_dir" python3 "$work/bundle/patcher/linux.py" "$@" || {
      [ -f "$state_dir/linux.json" ] && save_notes   # (installed, only the scan failed: the next run doesn't ask again)
      fail_step
      return 1
   }
   save_notes   # (not before: linux.py looks at what is in a data folder it doesn't know)
   scan_replay
}

# How linux.py got this Discord build's symbols (docs/patch-maps.md): a signed patch map
# ($CINDER_MAP_URL, the bundle's maps folder, or cinder.inimi.dev/maps) when one matches the binary, else the local scan
# (experimental). linux.py writes the line to runtime/patch-source.txt.
patch_source() {
   if [ -n "$dry_run" ]; then
      vlog "would use ${CINDER_MAP_URL:-a signed patch map from the maps folder of the bundle or cinder.inimi.dev/maps} if it is signed and matches this Discord build, else the local scan (experimental)"
      return 0
   fi
   [ -f "$state_dir/runtime/patch-source.txt" ] && say "  $(cat "$state_dir/runtime/patch-source.txt")"
   return 0
}

# Replace: a `discord` command that starts Cinder (an existing one is kept and put back on
# uninstall). Alongside: a "Cinder" menu entry with the icon linux.py puts there; StartupWMClass is the id of
# Discord's window, by which a dock shows it under this entry. Both are listed in installer-undo, which
# `cinder --uninstall` and --uninstall here work through.

# own_backup: is backup/bin, where the user's own `discord` waits, really in Cinder's folder? This script makes
# folders: what is behind a link is somebody else's, and nothing is written, moved or deleted there (as linux.py).
own_backup() { [ ! -L "$state_dir/backup" ] && [ ! -L "$state_dir/backup/bin" ]; }

# keep_once SRC DEST: saves a file before something takes its place, as patcher/keep.py: a backup is written
# once, read back, and never written over. As DEST, or DEST.kept-1, -2, ... beside it. Fails when it cannot be
# saved; the caller then changes nothing.
keep_same() {   # A B: the same file content, or links with the same text
   if [ -L "$1" ] || [ -L "$2" ]; then [ -L "$1" ] && [ -L "$2" ] && [ "$(readlink "$1")" = "$(readlink "$2")" ]
   else [ -f "$1" ] && [ -f "$2" ] && ks=$(${sha_cmd:-sha256sum} <"$1") && [ -n "$ks" ] && [ "$ks" = "$(${sha_cmd:-sha256sum} <"$2")" ]; fi   # (small systems have no cmp)
}
keep_once() {
   if [ -n "$dry_run" ]; then vlog "would save $1 as $2 (never over another backup)"; return 0; fi
   mkdir -p "$(dirname "$2")" || return 1
   ko_n=0 ko_part=
   while [ "$ko_n" -lt 1000 ]; do
      ko=$2; [ "$ko_n" = 0 ] || ko=$2.kept-$ko_n
      ko_n=$((ko_n + 1))
      if there "$ko"; then
         keep_same "$1" "$ko" || continue
         [ -z "$ko_part" ] || rm -f "$ko_part"
         return 0
      fi
      # Keep the mode and the link itself. Each installer writes its own copy, then
      # publishes it only if the name is still free.
      if [ -z "$ko_part" ]; then
         ko_id=$(od -An -N4 -tx1 /dev/urandom | tr -d ' \n') && [ "${#ko_id}" = 8 ] || return 1
         case $ko_id in *[!0-9a-f]*) return 1 ;; esac
         ko_part=$2.$ko_id.part
         there "$ko_part" && return 1
         (umask 077; cp -pP "$1" "$ko_part") && keep_same "$1" "$ko_part" || { rm -f "$ko_part"; return 1; }
      fi
      if ln -T "$ko_part" "$ko" 2>/dev/null; then rm -f "$ko_part"; return 0; fi
      if ! there "$ko"; then
         # Filesystem without hard links. A skipped move can also return success.
         mv -nT "$ko_part" "$ko" && ! there "$ko_part" && return 0
         there "$ko" || break
      fi
      if keep_same "$1" "$ko"; then rm -f "$ko_part"; return 0; fi
   done
   [ -z "$ko_part" ] || rm -f "$ko_part"
   return 1
}

linux_mode() {
   # Switching modes or reinstalling: put back what the last install's extras replaced. Only now,
   # after linux.py succeeded: a failed install keeps the old mode's extras and its undo list.
   undo_extras || { fail_step; return 1; }
   launcher=$bindir/cinder
   apps=$data_home/applications
   undo=$state_dir/installer-undo
   if [ "$mode" = replace ]; then
      cmd=$bindir/discord
      if there "$cmd"; then
         if ours "$cmd" cinder-install; then :
         else
            # (it stays where it is until Cinder's is written over it)
            if ! own_backup; then
               echo "$state_dir/backup or the bin in it is a link, so your own $cmd was not saved there and nothing was changed: put the folder itself in its place"; fail_step; return 1; fi
            keep_once "$cmd" "$state_dir/backup/bin/discord" && add_undo "restore	$state_dir/backup/bin/discord	$cmd" || {
               echo "could not save your own $cmd, so nothing was changed: check that $state_dir is writable"; fail_step; return 1; }
         fi
      fi
      # (noted first: what the list does not name could stay behind)
      add_undo "remove	$cmd	cinder-install" && write_file "$cmd" 755 "#!/bin/sh
# cinder-install: \`discord\` starts Discord with Cinder (install.sh --mode replace)
exec $(sh_quote "$launcher") \"\$@\"" || {
         echo "could not write $cmd: check that its folder and $state_dir are writable"; fail_step; return 1; }
   else
      entry=$apps/dev.inimi.Cinder.desktop
      add_undo "remove	$entry	X-Cinder=true" && write_file "$entry" 644 "[Desktop Entry]
Type=Application
Name=Cinder
Comment=Discord with Cinder
Exec=\"$launcher\" %U
TryExec=$launcher
Icon=dev.inimi.Cinder
Categories=Network;InstantMessaging;
StartupWMClass=com.discord.libdiscord
Terminal=false
X-Cinder=true
Actions=cinder-safe;cinder-retry;

[Desktop Action cinder-safe]
Name=Start with Cinder's plugins off
Exec=\"$launcher\" --safe

[Desktop Action cinder-retry]
Name=Try again with Cinder
Exec=\"$launcher\" --retry" || { echo "could not write $entry: check that its folder and $state_dir are writable"; fail_step; return 1; }
      need update-desktop-database && act update-desktop-database "$apps"
   fi
   return 0
}

# sh_quote TEXT: TEXT as one shell word, in single quotes (a quote inside as '\'').
sh_quote() { printf "'%s'" "$(printf '%s' "$1" | sed "s/'/'\\\\''/g")"; }

write_file() {
   if [ -n "$dry_run" ]; then vlog "would write $1 (mode $2)"; return 0; fi
   mkdir -p "$(dirname "$1")"
   # (mv would put the new file into a folder of that name, also through a link)
   if [ -d "$1" ] && [ ! -L "$1" ]; then return 1; fi
   # (beside it, under a name nobody has yet)
   wf=$(mktemp "$(dirname "$1")/.$(basename "$1").XXXXXX") || return 1
   printf '%s\n' "$3" >"$wf" && chmod "$2" "$wf" && { [ ! -d "$1" ] || rm -f "$1"; } && mv "$wf" "$1" && return 0
   rm -f "$wf"
   return 1
}

add_undo() {
   if [ -n "$dry_run" ]; then vlog "would note in installer-undo: $1"; return 0; fi
   (umask 077 && mkdir -p "$state_dir")
   grep -qxF "$1" "$state_dir/installer-undo" 2>/dev/null && return 0
   # (a last line that was cut off gets its end, so this one is a line of its own)
   if [ -s "$state_dir/installer-undo" ] && [ -n "$(tail -c 1 "$state_dir/installer-undo")" ]; then echo >>"$state_dir/installer-undo"; fi
   printf '%s\n' "$1" >>"$state_dir/installer-undo"
   grep -qxF "$1" "$state_dir/installer-undo"
}

# ours PATH MARKER: PATH is the installer's: a file that contains MARKER. A link is not (the installer writes
# files, never links).
ours() {
   [ -f "$1" ] && [ ! -L "$1" ] && grep -qF -- "$2" "$1" 2>/dev/null
}

# for_another PATH: this `discord` or menu entry starts the `cinder` of a Cinder in another folder that is still there
# (linux.py's installers_for_another).
for_another() {
   fa=$(sed -n -e "s/^exec '\(.*\)' \"\\\$@\"\$/\1/p" -e 's/^Exec="\([^"]*\)".*/\1/p' "$1" 2>/dev/null | head -n 1 | sed "s/'\\\\''/'/g")
   [ -n "$fa" ] || return 1
   fa_dir=$(launcher_value "$fa" data)
   [ -n "$fa_dir" ] && ! same_folder "$fa_dir" "$state_dir" && [ -f "$(launcher_value "$fa" cli)" ]
}

# there PATH: something is at PATH, a link too (dangling or not).
there() { [ -e "$1" ] || [ -L "$1" ]; }

# undo_why TEXT: why a line stays, for the log and for undo_note.
undo_why() { echo "$*"; printf '%s\n' "$*" >>"$work/undo.why"; }

# Same rules as linux.py's undo_installer_extras, last line first: remove what is still ours (see
# ours), restore a backup. A line that fails stays in the list (its backup with it: linux.py
# --uninstall keeps backup/ then); the rest go. In an uninstall (undo_all) that includes a restore
# whose backup is gone or whose place is taken; an install goes on with what is there.
# undo_line_ok WHAT A B: the installer writes only these: remove of its `discord` or its menu entry, each with
# its mark, and restore of the user's own `discord`. A damaged or foreign line touches nothing.
undo_line_ok() {
   case $2 in /*) ;; *) return 1 ;; esac
   case $1 in
      remove) case "${2##*/} $3" in "discord cinder-install" | "dev.inimi.Cinder.desktop X-Cinder=true") return 0 ;; *) return 1 ;; esac ;;
      restore)
         case $3 in /*/discord | /discord) ;; *) return 1 ;; esac
         [ "$2" = "$state_dir/backup/bin/discord" ] ;;
      *) return 1 ;;
   esac
}

undo_extras() {
   undo=$state_dir/installer-undo
   # (a list that did not get written whole, with a full disk, is not an empty one)
   { undo_lines && echo end; } >"$work/undo.all" && [ "$(tail -n 1 "$work/undo.all")" = end ] && sed '$d' "$work/undo.all" >"$work/undo.lines" &&
      [ "$(wc -l <"$work/undo.all")" -eq $(($(wc -l <"$work/undo.lines") + 1)) ] || {
      echo "could not read $undo or write to $work, so nothing was put back: is the disk full?"; return 1; }
   if [ ! -s "$work/undo.lines" ]; then
      drop_undo
      return 0
   fi
   left=$work/undo.left
   : >"$left"
   # A remove that fails fails the restores of its path too (linux_mode writes the restore of the
   # user's own file before the remove of Cinder's): Cinder's file is still there, and the user's
   # would otherwise only be left in backup/ with no line pointing at it.
   ue_t=$(printf '\t')
   not_removed=$work/undo.not-removed
   : >"$not_removed"
   sed -n '1!G;h;$p' "$work/undo.lines" | while IFS= read -r line; do
      what=${line%%"$ue_t"*} a=${line#*"$ue_t"} b=
      case $a in *"$ue_t"*) b=${a#*"$ue_t"} a=${a%%"$ue_t"*} ;; esac
      ue_rc=0
      if ! undo_line_ok "$what" "$a" "$b"; then
         ue_rc=1; undo_why "a line in $undo is not one the installer writes, so nothing was done for it: look at it, then delete it"
         what=skip
      elif [ "$what" = restore ] && there "$a" && ! own_backup; then
         ue_rc=1; undo_why "$state_dir/backup or the bin in it is a link, and Cinder only uses a folder of its own there: put the folder itself in its place"
         what=skip
      elif [ "$what" = restore ] && there "$a" && [ ! -L "$a" ] && [ ! -f "$a" ]; then
         ue_rc=1; undo_why "$a is not a file, so it is not what Cinder saved: look at it, and move it away"
         what=skip
      fi
      case $what in
         remove) if ours "$a" "$b" && ! for_another "$a"; then act rm -f "$a" || { ue_rc=1; printf '%s\n' "$a" >>"$not_removed"; undo_why "could not remove $a: check that its folder is writable"; }; fi ;;
         restore)
            if grep -qxF -- "$b" "$not_removed"; then ue_rc=1
            elif there "$a" && keep_same "$a" "$b"; then   # (it was saved, but nothing took its place)
               act rm -f "$a" || { ue_rc=1; undo_why "could not remove $a: check that its folder is writable"; }
            elif there "$a" && ! there "$b"; then
               { act mkdir -p "$(dirname "$b")" && act mv "$a" "$b"; } || { ue_rc=1; undo_why "could not put $b back from $a: check that its folder is writable"; }
            elif [ -n "${undo_all:-}" ] && there "$a" && [ ! -L "$b" ] && for_another "$b"; then
               ue_rc=1; undo_why "another Cinder uses $b now, so that stays, and your own is kept as $a. Uninstall that Cinder first, or move yours back later yourself"
            elif [ -n "${undo_all:-}" ] && there "$a"; then
               ue_rc=1; undo_why "something else is at $b now: move it away to get your own back, or delete $a to keep it"
            elif [ -n "${undo_all:-}" ] && ! there "$b"; then
               ue_rc=1; undo_why "$b was yours before Cinder, but its backup is gone ($a): put it back yourself"
            fi ;;
      esac
      # (word for word: a line that is not understood stays as it is)
      [ "$ue_rc" = 0 ] || printf '%s\n' "$line" >>"$left" || ue_lost=1
      [ -z "${ue_lost:-}" ]   # (what the loop ends with)
   done || {
      echo "could not note what is left to put back, so all of $undo stays: is the disk full?"; return 1; }
   if [ -s "$left" ]; then
      echo "could not put back everything the installer changed; what is left stays in $undo"
      # (for the summary: this runs in a step, whose output only goes to the log)
      printf '%s\n' "$undo" >"$work/undo.failed"
      if [ -z "$dry_run" ]; then sed -n '1!G;h;$p' "$left" >"$undo.new" && mv "$undo.new" "$undo" || rm -f "$undo.new"; fi   # (else the whole list stays)
   else
      drop_undo
   fi
   return 0
}

# The list goes once everything in it is undone. Still there: that is not "done" either.
drop_undo() {
   if there "$undo" && ! act rm -f "$undo"; then
      undo_why "everything in $undo is undone, but the list could not be removed: check that its folder is writable"
      printf '%s\n' "$undo" >"$work/undo.failed"
   fi
}

# installer-undo's whole lines (a last one without its line end was cut off). It can be missing too, so
# an uninstall adds those that belong there by what linux_mode makes: its `discord`, the user's own in
# backup/ (which goes back after Cinder's is removed: first in the list) and the "Cinder" menu entry.
# The same as linux.py's undo_lines.
undo_lines() {
   undo=$state_dir/installer-undo
   ul=$work/undo.whole ul_t=$(printf '\t')
   : >"$ul" || return 1
   if [ -f "$undo" ]; then
      if [ -n "$(tail -c 1 "$undo")" ]; then sed '$d' "$undo"; else cat "$undo"; fi | grep -v '^[[:space:]]*$' >"$ul" || [ $? = 1 ] || return 1   # (1: no such line)
   fi
   ul_cmd=$bindir/discord ul_bak=$state_dir/backup/bin/discord ul_entry=$data_home/applications/dev.inimi.Cinder.desktop
   if [ -n "${undo_all:-}" ] && there "$ul_bak" && ! grep -qF "restore$ul_t$ul_bak$ul_t" "$ul"; then
      printf 'restore\t%s\t%s\n' "$ul_bak" "$ul_cmd"
   fi
   cat "$ul"
   [ -n "${undo_all:-}" ] || return 0
   undo_line_for "$ul_cmd" cinder-install
   undo_line_for "$ul_entry" X-Cinder=true
   [ "$entries" = "$data_home/applications" ] || undo_line_for "$entries/dev.inimi.Cinder.desktop" X-Cinder=true
   return 0
}
undo_line_for() {
   if [ ! -L "$1" ] && ours "$1" "$2" && ! grep -qF "remove$ul_t$1$ul_t" "$ul"; then printf 'remove\t%s\t%s\n' "$1" "$2"; fi
}

# After the steps: an undo line that failed (undo_extras) is said where the user sees it.
undo_note() {
   [ -f "$work/undo.failed" ] || return 0
   un_msg="could not put back everything the installer changed: what is left is listed in $(tilde "$(cat "$work/undo.failed")"), the originals are in $(tilde "$state_dir/backup")"
   [ -s "$work/undo.why" ] && un_msg="$un_msg
$(sed 's/^/  - /' "$work/undo.why")"
   [ -n "${undo_all:-}" ] && [ -f "$state_dir/install.sh" ] && un_msg="$un_msg
  Then run this again: $(whole "sh $(tilde_cmd "$state_dir/install.sh") --uninstall")"
   warn "$un_msg"
   win_result="${win_result:+$win_result
}! $un_msg"
}

mac_unpack() {
   mkdir -p "$work/mac"
   if need ditto && [ -z "$dry_run" ]; then ditto -x -k "$main_file" "$work/mac" || return 1
   else unzip -q -o "$main_file" -d "$work/mac" || return 1; fi
   [ -d "$work/mac/Cinder Installer.app" ] || { echo "no Cinder Installer.app in the zip"; return 1; }
}

mac_install() {
   inst="$work/mac/Cinder Installer.app/Contents/MacOS/CinderInstaller"
   set -- --install --yes
   if [ "$mode" = replace ]; then set -- "$@" --takeover; else set -- "$@" --no-takeover --dock; fi
   save_notes   # before the installer, which makes Cinder ready to start
   act "$inst" "$@" || { fail_step; return 1; }
   if [ -n "$dry_run" ] && [ -n "${CINDER_TEST_WAIT:-}" ]; then
      # dry run: macOS asking for the OK for CINDER_TEST_WAIT seconds
      printf '0\t%s' "$MAC_WAIT_TEXT" >"$prog_file"
      sleep "$CINDER_TEST_WAIT"
      printf '45\t%s' "Looking for Discord's functions" >"$prog_file"
      sleep 1
   fi
   scan_replay
}

save_record() {
   if [ -n "$dry_run" ]; then vlog "would save $work/install.sh.new as $state_dir/install.sh"
   else
      (umask 077 && mkdir -p "$state_dir")
      put_whole "$state_dir/install.sh" <"$work/install.sh.new" || { echo "could not write $state_dir/install.sh: is the disk full, or a folder there?"; fail_step; return 1; }
   fi
   b=$(discord_build_now)
   conf_set version "$release_build" mode "$mode" phoenix "$phx" phoenix_owned "${phx_owned:-${kept_owned:-}}" \
      channel "${phx_channel:-}" base_url "$(saved_base)" discord_build "$b" installed "$(date +%Y-%m-%dT%H:%M:%S)" \
      skipped "" || { echo "could not write $conf: is the disk full, or a folder there?"; fail_step; return 1; }
   unpause
   [ "$os" != linux ] || parts_done
}

summary_install() {
   section "Done"
   if [ "$os" = linux ]; then
      if [ "$mode" = replace ]; then open_line="Open Discord from your app menu."
      else open_line="Open Cinder from your app menu."; fi
      # (without this, Discord would say at its next start that it was open already: linux.py say_without_cinder)
      su_open=
      if [ -n "${discord_closed:-}" ]; then
         if can_open; then open_line="Discord opens again now, with Cinder." su_open=1; fi
      elif cinders_discord_open; then
         su_open=1
         if [ -z "$installed_version" ]; then open_line="Quit Discord first, also in the tray. $open_line"
         elif [ "$mode" = replace ]; then open_line="Quit Discord and open it again to use the new version."
         else open_line="Quit Discord and open Cinder again to use the new version."; fi
      fi
      reopen_discord
   elif [ "$mode" = replace ]; then open_line="Open Discord, as always."
   else open_line="Open Cinder from Applications or the Dock."; fi
   asks_login && login_line="Log in once in Discord's new app to start using Cinder." || login_line=
   [ "$os" = linux ] && [ "$action" = install ] && plugins_line="Some plugins don't work on Linux yet. Cinder's Plugins page shows which." || plugins_line=   # (cinder --status only knows after a first start)
   if [ -n "$verbose" ]; then
      if [ "$os" = linux ]; then
         start="$(cinder_cmd) (or Discord in your app menu)"
         [ "$mode" = alongside ] && start="$(cinder_cmd) (or Cinder in your app menu)"
         where="$(tilde "$state_dir") (launcher: $(tilde "$bindir/cinder"))"
      else
         start="Discord (or Cinder in ~/Applications)"
         [ "$mode" = alongside ] && start="Cinder in ~/Applications or the Dock"
         where="$(tilde "$home/Applications/Cinder.app"), data in $(tilde "$state_dir")"
      fi
      box "Cinder $release_build installed${dry_run:+ (dry run: nothing changed)}" \
         "Mode:      $mode" \
         "Phoenix:   ${phx_version:-?}${phx_foreign:+ (build id)} at $(tilde "$phx")" \
         "Where:     $where" \
         "Start:     $start" \
         ${su_open:+"Now:       $open_line"} \
         ${plugins_line:+"Plugins:   some don't work on Linux yet. Cinder's Plugins page shows which"} \
         "Update:    $(whole "sh $(tilde_cmd "$state_dir/install.sh") --update")" \
         "Uninstall: $(whole "sh $(tilde_cmd "$state_dir/install.sh") --uninstall")"
      [ -n "$win" ] && win_done
      return 0
   fi
   updates_line= remove_line=
   if [ "$os" != linux ]; then later="Later: sh $(tilde_cmd "$state_dir/install.sh") --update (or --uninstall)."
   else
      remove_line="To remove Cinder: $(cinder_cmd) --uninstall"
      if [ "$(updates_mode)" = auto ]; then
         updates_line="Cinder updates itself."
         later="To be asked first: $(cinder_cmd) --updates notify"
      else later="To update Cinder: $(cinder_cmd) --update"; fi
   fi
   box "Cinder $release is ready${dry_run:+ (dry run: nothing changed)}" \
      "$open_line" \
      ${login_line:+"$login_line"} \
      ${plugins_line:+"$plugins_line"} \
      ${updates_line:+"$updates_line"} \
      "$later" ${remove_line:+"$remove_line"}
   [ -n "$win" ] && win_done
   return 0
}

# --window: the result, with a button that opens Discord (or Cinder) right away.
win_done() {
   [ "$mode" = replace ] && wd_open="Open Discord" || wd_open="Open Cinder"
   wd_type=--question wd_cancel=Close
   [ -z "${su_open:-}" ] || wd_type=--info wd_open=Close wd_cancel=''   # (Discord is open, or opens now)
   win_dialog "$wd_type" "Cinder $release is ready${dry_run:+ (dry run: nothing changed)}
${win_result:+
$win_result
}
$open_line${login_line:+
$login_line}${plugins_line:+

$plugins_line}

To remove Cinder later, run $(cinder_cmd) --uninstall in a terminal.${CINDER_SETUP_VERSION:+
(Cinder Setup $CINDER_SETUP_VERSION)}" --ok-label="$wd_open" ${wd_cancel:+"--cancel-label=$wd_cancel"} || return 0
   [ -n "${su_open:-}" ] || open_detached "$bindir/cinder"
}

# The Discord build that is installed now (best effort, for the update check).
discord_build_now() {
   if [ "$os" = linux ]; then
      if [ -n "$phx_owned" ] && [ -f "$phx_owned/.cinder-phoenix" ]; then sed -n 1p "$phx_owned/.cinder-phoenix"; return; fi
      printf '%s' "$phx_version"
   else
      v=$(sed -n 's/^ *next *= *"\(.*\)".*/\1/p' "$discord_root/install-state/phoenix.toml" 2>/dev/null)
      printf '%s' "${v:-$phx_version}"
   fi
}

# ===================================================================== uninstall

do_uninstall() {
   undo_all=1 remove_owned='' want_phoenix='' s_quit=''
   banner "uninstall · $os"
   unproven='' own_cinder=$bindir/cinder
   if [ "$os" = linux ]; then
      # (before anything changes; linux.py's other_install and uninstall say the same)
      du_dir=$state_dir
      du_dry=${dry_run:+"Dry run: the real uninstall would stop here. "}
      du_other=$(other_install "$du_dir")
      if [ -n "$du_other" ]; then state_dir=; die "$du_dry$du_other"; fi   # (no install.log there either)
      cinders_folder "$du_dir" || unproven=1
      if [ -n "$unproven" ] && { [ -n "$installed_version" ] || cinders_launcher "$bindir/cinder" || [ -n "$(undo_lines)" ]; }; then
         state_dir=
         die "${du_dry}Nothing in $(tilde "$du_dir") shows that it is Cinder's. Nothing was changed. $(mark_advice "$du_dir")"
      fi
      own_cinder=$(own_command "$du_dir")   # (--bindir)
   fi
   # The record of the app this script downloaded can be gone, as after an uninstall that left it. In the usual folder its mark is
   # enough, unless there is a Cinder with another data folder: it can be that one's.
   if [ "$os" = linux ] && [ -z "$prev_owned" ] && [ "$du_dir" = "$data_home/cinder" ] && cinders_phoenix "$owned_default" &&
      { ! cinders_launcher "$bindir/cinder" || launcher_of "$bindir/cinder" "$du_dir"; }; then prev_owned=$owned_default; fi
   du_parts=0
   if [ "$os" = linux ] && [ -z "$dry_run" ]; then du_parts=$(parts_size "$(phoenix_home)"); fi
   phoenix_leftovers
   find_phoenix
   show_facts
   # (install.conf can be missing too: anything still there of Cinder's is something to do)
   [ -n "$installed_version" ] || { [ "$os" = linux ] && launcher_of "$own_cinder" "$du_dir" 1; } || { [ "$os" = macos ] && [ -f "$bindir/cinder" ]; } || [ -d "$home/Applications/Cinder.app" ] ||
      { [ "$os" = macos ] && mac_takeover_left; } || { [ "$os" = linux ] && [ -n "$(undo_lines)" ]; } ||
      { [ "$os" = linux ] && [ -z "$unproven" ] && { [ -n "$prev_part" ] || there "$state_dir/backup/bin/cinder" || cinders_phoenix "$prev_owned" || { [ -n "$purge" ] && has_data; }; }; } ||
      { nothing_to_do; return 0; }
   # (linux.py refuses this too; here before the first step has changed anything)
   [ "$os" = linux ] && [ -n "$purge" ] && [ -L "$state_dir" ] &&
      die "$(tilde "$state_dir") is a link, and --purge does not delete through a link. Nothing was removed. Uninstall without --purge, then look into the folder it leads to: it can hold other files too. Remove only what you know is Cinder's, and the link."
   remove_owned=
   if [ -n "$prev_owned" ] && [ -z "$keep_phoenix" ]; then
      # Asked, Remove is the default. Without a terminal to ask on (--yes, `cinder --uninstall` from a
      # menu or a script, which with --force may run while Discord does) the app stays: deleting it is
      # not undone, and --uninstall without --keep-phoenix in a terminal removes it.
      ro=2
      [ -n "$tty_in" ] && ro=1
      ro_what="Phoenix at $(tilde "$prev_owned") was installed by Cinder"
      [ "$os" != linux ] || ro_what="Cinder downloaded Discord's new app ($(tilde "$prev_owned"))"
      menu ro "$ro" "$ro_what" "Remove it too (your Discord login and data stay)" "Keep it"
      [ "$ro" = 1 ] && remove_owned=$prev_owned
   fi
   steps=0
   ask_quit
   [ -z "$quit_ok" ] || { step "Close Discord"; s_quit=$steps; }
   du_back="give Discord back its entry points"
   [ "$os" != linux ] || du_back="put back what it changed"
   step "Remove Cinder${purge:+ and its settings} and $du_back"; s_rm=$steps
   ro_what="Remove Phoenix installed by Cinder"
   [ "$os" != linux ] || ro_what="Remove Discord's new app"
   [ -n "$remove_owned" ] && { step "$ro_what"; s_px=$steps; }
   step "Remove the installer's files"; s_files=$steps
   draw_plan "Uninstalling"
   [ -z "$s_quit" ] || quit_discord "$s_quit"
   if [ "$os" = linux ]; then run_step "$s_rm" linux_uninstall; else run_step "$s_rm" mac_uninstall; fi
   if [ -n "$remove_owned" ]; then
      if [ -z "$dry_run" ] && discord_in_way; then   # (opened again since)
         end_plan
         die "Cinder is removed, but Discord was opened again, so its files are still there. Quit Discord completely (also in the tray), then run this again: $(whole "sh $(tilde_cmd "$state_dir/install.sh") --uninstall")"
      fi
      run_step "$s_px" remove_owned_phoenix "$remove_owned"
      discord_closed=   # (there is nothing left to open)
   elif [ "$os" = linux ] && [ -n "$prev_owned" ]; then remove_phoenix_spares "$prev_owned" || :; fi
   run_step "$s_files" remove_installer_files
   end_plan
   undo_note
   if [ -f "$work/undo.failed" ]; then
      section "Not finished"
      box "Cinder is removed, but not everything it changed is put back yet (above)."
      return 1
   fi
   section "Done"
   du_what=Cinder du_rest=
   if [ "$os" = linux ] && [ -z "$dry_run" ] && cinders_launcher "$bindir/cinder"; then du_rest=$(launcher_value "$bindir/cinder" data); fi
   [ -z "$du_rest" ] || du_what="The Cinder in $(tilde "$state_dir")"
   box "$du_what is uninstalled${dry_run:+ (dry run: nothing changed)}" \
      "Discord's own files were never changed." \
      "$(data_note)"
   if [ -n "$du_rest" ]; then   # (the command of another one stays: linux.py's is_launcher_of)
      if [ -f "$(launcher_value "$bindir/cinder" cli)" ]; then
         say "  There is another Cinder in $(tilde "$du_rest"). To uninstall that one too: $(whole "$(tilde_cmd "$bindir/cinder") --uninstall")"
      else
         say "  The command $(tilde "$bindir/cinder") is still there. It is for the Cinder in $(tilde "$du_rest"), and that folder isn't there now. If it is on a disk that isn't connected, that Cinder works again with the disk. Otherwise delete the command yourself."
      fi
   fi
   if [ "$os" = linux ] && [ -z "$remove_owned" ] && cinders_phoenix "$prev_owned"; then
      say "  The Discord that Cinder downloaded is still in $(tilde "$prev_owned"). Delete that folder yourself when you don't use it any more."
   fi
   # files Cinder did not put into its own folders (linux.py remove_folder leaves them)
   if [ "$os" = linux ] && [ -z "$dry_run" ] && [ ! -e "$state_dir/app/patcher/linux.py" ]; then
      du_own=$(cd "$state_dir" 2>/dev/null && find app app.new app.old app.prev app.failed app.kept app.kept-* updates runtime ! -type d 2>/dev/null | head -n 10)
      [ -z "$du_own" ] || say "  Still in $(tilde "$state_dir"), Cinder did not put it there: $(printf '%s' "$du_own" | tr '\n' ',' | sed 's/,/, /g')"
      if there "$state_dir/backup/bin/cinder"; then
         say "  Your own cinder command is still in $(tilde "$state_dir/backup/bin/cinder"): something else is at $(tilde "$own_cinder") now. Move that away, then put yours back."
      fi
   fi
}

nothing_to_do() {
   section "Nothing to do"
   say "  Cinder is not installed (no $conf)."
   [ "$du_parts" = 0 ] || say "  What was downloaded of Discord's app is deleted."
   [ "$os" = linux ] || return 0
   if [ -n "$unproven" ]; then
      [ -z "$purge" ] || say "  $(tilde "$state_dir") is still there, and nothing in it shows that it is Cinder's, so it was left alone. $(mark_advice "$state_dir")"
   elif has_data; then
      say "  Your settings are still in $(tilde "$state_dir"). To delete them too: $(whole "$(installer_command) --uninstall --purge")"
   fi
}

# package_note: the menu entry that an uninstall can't remove (linux-pkg/make_deb.py).
package_note() {
   is_linux_here   # ($dsys: where a dry run looks for the system's files)
   if [ "$os" = linux ] && [ -e "$dsys/usr/bin/cinder-setup" ]; then
      say "  \"Cinder\" in your app menu belongs to the package cinder-setup. To remove that too: $(whole "sudo apt remove cinder-setup")"
   fi
}

# is_data NAME (Linux): a file of the user's settings and Cinder's logs, as linux.py's DATA_NAMES has them. An uninstall keeps them,
# --purge deletes them.
is_data() {
   d6='[0-9A-Za-z][0-9A-Za-z][0-9A-Za-z][0-9A-Za-z][0-9A-Za-z][0-9A-Za-z]' d10='[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]'
   case $1 in
      settings.json | settings.json.tmp | settings.json.damaged-${d10}[0-9][0-9][0-9]-[0-9] | settings.json.damaged-${d10}[0-9][0-9][0-9]-[1-9][0-9] | \
      settings.json.last-good.json | settings.json.last-good.json.tmp | datastore.json | datastore.json.tmp | datastore.json.bad-$d10 | \
      msglog.jsonl | msglog.jsonl.old | notification-log.json | notification-log.json.tmp | health.json | health.json.tmp | \
      login-picture.bin | login-picture.bin.tmp | errors.json | user-plugins.json | user-plugins.json.tmp | user-plugins-running.json | \
      import-vencord.json | import-vencord.imported.json | import-vencord.read.json | \
      cindercore.log | cindercore.log.1 | vpcore.log | vpcore.log.1 | launcher.log.1 | install.log | install.log.1 | \
      core.lock | cinder.lock | vp-symbols.json | dev-page | progress-detail.txt) return 0 ;;
      settings.json.tmp.$d6 | datastore.json.tmp.$d6 | notification-log.json.tmp.$d6 | health.json.tmp.$d6 | user-plugins.json.tmp.$d6 | login-picture.bin.tmp.$d6) return 0 ;;
      cinder-settings-before-import-$d10*)
         id=${1#cinder-settings-before-import-??????????}
         case $id in -[1-9].json*) id=${id#-?} ;; -[1-9][0-9].json*) id=${id#-??} ;; esac
         case $id in .json | .json.tmp | .json.tmp.$d6) return 0 ;; esac ;;
   esac
   return 1
}
# (and the folders of it, as DATA_FOLDERS there)
data_folders="userplugins themes plugin-types plugin-builds plugin-data userplugins-removed"
# has_data: is something of it still in the data folder? Not the logs alone, but --purge deletes those too. (Not install.log:
# a run of this script can have made it anew.)
has_data() {
   for hd_f in settings.json settings.json.last-good.json datastore.json msglog.jsonl notification-log.json user-plugins.json $data_folders; do
      if there "$state_dir/$hd_f"; then return 0; fi
   done
   [ -n "$purge" ] || return 1
   for hd_f in "$state_dir"/*; do
      case ${hd_f##*/} in install.log*) continue ;; esac
      if is_data "${hd_f##*/}" && { [ -f "$hd_f" ] || [ -L "$hd_f" ]; }; then return 0; fi
   done
   return 1
}
# purge_data: deletes it, when linux.py isn't there any more to do that. What isn't Cinder's stays, and so does a Discord in there.
purge_data() {
   for pd_f in "$state_dir"/*; do
      if is_data "${pd_f##*/}" && { [ -f "$pd_f" ] || [ -L "$pd_f" ]; }; then act rm -f "$pd_f" || return 1; fi
   done
   for pd_f in $data_folders; do
      pd_f=$state_dir/$pd_f
      if [ -L "$pd_f" ]; then act rm -f "$pd_f" || return 1
      elif [ -d "$pd_f" ]; then
         if holds_discord "$pd_f"; then echo "left $pd_f: Discord's app is in there"
         else remove_tree "$pd_f" || return 1; fi
      fi
   done
}

# data_note: what happened to the user's data, looked at and not assumed: without linux.py or Cinder.app
# there is nobody left who deletes it.
data_note() {
   if [ -z "$purge" ]; then
      # (Discord was never started with Cinder: nothing was in the folder but Cinder itself)
      if [ "$os" = linux ] && ! there "$state_dir"; then echo "There were no settings to keep."
      else echo "Settings and plugins stay in $(tilde "$state_dir")"; fi
      return
   fi
   if [ -n "$dry_run" ]; then echo "A real run would also delete settings, plugins, themes and logs."; return; fi
   for dn in settings.json datastore.json userplugins userplugins-removed plugin-data themes; do
      if there "$state_dir/$dn"; then echo "Settings and plugins are still in $(tilde "$state_dir"): delete that folder yourself."; return; fi
   done
   echo "Settings, plugins, themes and logs were deleted."
}

# CINDER_INSTALLER=1: linux.py's --uninstall would otherwise hand off to the saved install.sh (as
# `cinder --uninstall` does), back to this.
linux_uninstall() {
   undo_extras || { fail_step; return 1; }
   lu_data=
   if [ -n "$purge" ] && [ -z "$unproven" ] && [ ! -f "$state_dir/app/patcher/linux.py" ]; then lu_data=1; fi   # (else linux.py deletes them)
   if [ -f "$state_dir/app/patcher/linux.py" ]; then
      set -- --uninstall --force
      [ -n "$purge" ] && set -- "$@" --purge
      act env CINDER_INSTALLER=1 CINDER_DATA_DIR="$state_dir" python3 "$state_dir/app/patcher/linux.py" "$@" || { fail_step; return 1; }
   elif cinders_launcher "$own_cinder" && { grep -qxF "cli=$state_dir/app/patcher/linux.py" "$own_cinder" ||
      grep -qxF "cli=$(sh_quote "$state_dir/app/patcher/linux.py")" "$own_cinder"; }; then
      # It starts the linux.py that is gone. An uninstall that was stopped just before its end leaves that, and
      # this is the end. With a menu entry of Cinder's still there it is something else: only linux.py puts those back.
      if entries_left; then
         echo "Cinder's program is gone, and its menu entries are still there. Install Cinder again (sh $(tilde_cmd "$state_dir/install.sh") --repair), then uninstall it. Nothing was deleted."
         fail_step; return 1
      fi
      [ -n "$dry_run" ] || there "$state_dir/.cinder-folder" || : >"$state_dir/.cinder-folder"   # (linux.json goes)
      act rm -f "$own_cinder" || { fail_step; return 1; }
      if there "$state_dir/backup/bin/cinder" && ! there "$own_cinder"; then act mv "$state_dir/backup/bin/cinder" "$own_cinder" || { fail_step; return 1; }; fi
      act rm -f "$state_dir/linux.json" || { fail_step; return 1; }
   elif [ -x "$own_cinder" ] && lu=$(launcher_value "$own_cinder" data) && [ -n "$lu" ] && same_folder "$lu" "$state_dir"; then
      # (one of the user's with that name is not started, nor one that is for another folder)
      act env CINDER_INSTALLER=1 "$own_cinder" "$([ -n "$purge" ] && echo --purge || echo --uninstall)" || { fail_step; return 1; }
   fi
   if [ -n "$lu_data" ]; then
      # (the mark first: when this is cut short, the folder has to be known the next time)
      [ -n "$dry_run" ] || [ ! -d "$state_dir" ] || there "$state_dir/.cinder-folder" || : >"$state_dir/.cinder-folder"
      purge_data || { fail_step; return 1; }
   fi
   # What an earlier try could not delete completely, with linux.py gone already: the files it deletes last
   # (linux.py APP_LAST), and a venv under a name only Cinder uses.
   if [ -z "$dry_run" ] && [ ! -L "$state_dir/app" ] && [ ! -L "$state_dir/app/patcher" ] && [ ! -e "$state_dir/app/patcher/linux.py" ]; then
      for lu in patcher/keep.py patcher/buildinfo.py patcher/linux_crash.py patcher/linux_desktop.py patcher/linux_official.py patcher/linux_start.py libcinder.so cinder-modules.txt; do
         if [ -f "$state_dir/app/$lu" ]; then act rm -f "$state_dir/app/$lu" || { fail_step; return 1; }; fi
      done
      rmdir "$state_dir/app/patcher/__pycache__" "$state_dir/app/patcher" "$state_dir/app" 2>/dev/null
   fi
   # The user's own `cinder`, when an earlier uninstall was stopped between Cinder's going and this one's coming back
   if [ -z "$dry_run" ] && [ ! -e "$state_dir/app/patcher/linux.py" ]; then
      if there "$state_dir/backup/bin/cinder" && ! there "$own_cinder"; then
         { mkdir -p "$(dirname "$own_cinder")" && act mv "$state_dir/backup/bin/cinder" "$own_cinder"; } || { fail_step; return 1; }
      fi
      # ... and the record, which that uninstall would have deleted next. (With a command or an entry of Cinder's it is needed.)
      if [ -f "$state_dir/linux.json" ] && ! launcher_of "$own_cinder" "$state_dir" 1 && ! entries_left; then
         there "$state_dir/.cinder-folder" || : >"$state_dir/.cinder-folder"
         act rm -f "$state_dir/linux.json" || { fail_step; return 1; }
      fi
   fi
   lu=$state_dir/venv.cinder-removing
   if [ -d "$lu" ] && [ ! -L "$lu" ]; then
      if holds_discord "$lu"; then echo "left $lu: Discord's app is in there"
      else remove_tree "$lu" || { fail_step; return 1; }; fi
   fi
   return 0
}

# Something of Discord's is still Cinder's: by its record, or, as that can be broken (cut off) or
# missing, by a login item that opens Cinder. A record that is not whole counts as something left.
mac_takeover_left() {
   tl=$state_dir/takeover.json tl_a=$home/Library/LaunchAgents
   there "$tl_a/dev.inimi.cinder.redirect.plist" && return 0
   # (a plist can be binary: its text is still in it, here and there with NUL bytes between)
   for tl_i in "$tl_a"/com.discord.launcher*.plist; do
      [ -f "$tl_i" ] && LC_ALL=C tr -d '\000' <"$tl_i" | LC_ALL=C grep -aqF 'Applications/Cinder.app' && return 0
   done
   if ! there "$tl"; then
      for tl_i in "$state_dir"/takeover/*; do
         case $tl_i in *.kept-*|*.part) continue ;; esac   # (added beside an original: nothing to give back)
         there "$tl_i" && return 0
      done
      return 1
   fi
   grep -qE '"(url_prev|dock|login_items)":|"enabled": *true' "$tl" 2>/dev/null && return 0
   case $(tr -d ' \n\r\t' <"$tl" 2>/dev/null) in '{'*'}') return 1 ;; *) return 0 ;; esac
}

mac_uninstall() {
   ui="$home/Applications/Cinder.app/Contents/MacOS/CinderUI"
   set -- --uninstall --yes
   [ -n "$purge" ] && set -- "$@" --purge
   # (a failure ends the uninstall here: the app, its record and this script stay)
   if [ -x "$ui" ] || [ -n "$dry_run" ]; then act "$ui" "$@" || { fail_step; return 1; }
   elif mac_takeover_left; then
      echo "Discord's links, Dock tile or login item still belong to Cinder, and Cinder.app, which gives them back, is gone."
      echo "Install Cinder again (sh $(tilde_cmd "$state_dir/install.sh") --repair), then uninstall it. Nothing was deleted."
      fail_step; return 1
   else echo "Cinder.app is gone; nothing for its uninstaller to do"; fi
}

# What patcher/linux_discord.py keeps beside the app: a new one that waits, the last one, and one that crashed.
remove_phoenix_spares() {
   cinders_phoenix "$1" || return 0
   ro_near=$(dirname "$1")/.$(basename "$1").cinder-next ro_failed=$(dirname "$1")/.$(basename "$1").cinder-failed
   if [ -n "$dry_run" ]; then act rm -rf "$(phoenix_aside "$1")" "$ro_near"; return 0; fi
   ro_rest=; clear_old "$(phoenix_aside "$1")" || ro_rest=1
   for ro_s in "$ro_near.bad" "$ro_failed" "$ro_failed"-*; do   # (.bad: the name that the first Cinder for Linux gave them)
      case ${ro_s#"$ro_failed"} in -*[!0-9]*) continue ;; esac   # (another app's)
      # (without a marker nothing says what in it is Cinder's: only an empty one goes. Whatever stays doesn't hold up the uninstall)
      clear_old "$ro_s" ||
         printf 'left %s, from a Discord that crashed: it could not be cleared. Look through it, then move or delete it yourself.\n' "$(tilde "$ro_s")" >>"$work/phx.kept"
   done
   for ro_s in "$ro_near" "$ro_near".*; do
      [ "$ro_s" != "$ro_near.bad" ] || continue
      if [ -d "$ro_s" ] && [ ! -L "$ro_s" ]; then remove_tree "$ro_s" || ro_rest=1; else rm -f "$ro_s"; fi
   done
   [ -z "$ro_rest" ]
}

phoenix_deletable() {
   ! there "$1" || deletable "$1" && return 0
   echo "left $1 alone: it is a link, or another disk is (or may be) mounted in it. Look at it, then uninstall again, or keep the app with --keep-phoenix."
   fail_step
   return 1
}

remove_owned_phoenix() {
   if [ "$os" = linux ]; then
      cinders_phoenix "$1" || { echo "$1 has no Cinder marker, or is a link; left alone"; return 0; }
      phoenix_deletable "$1" || return 1
      remove_phoenix_spares "$1" || return 1
      remove_tree "$(phoenix_stage "$1")" && act rm -f "$(phoenix_package "$1")" && remove_parts "$1" || return 1
      if [ -n "$dry_run" ]; then act rm -rf "$1"; return 0; fi
      vlog "+ delete what the download put into $1"
      ro_rc=0; take_phoenix "$1" || ro_rc=$?
      case $ro_rc in 0) ;; 2) kept_phoenix "$1"; return ;; *) return 1 ;; esac
      # (the app can be in a folder that the uninstall left only because of it)
      ro_dir=$(dirname "$1")
      while case $ro_dir in
         "$state_dir/venv" | "$state_dir/venv.cinder-removing" | "$state_dir/venv/"* | "$state_dir/venv.cinder-removing/"*) ;;
         "$state_dir/themes" | "$state_dir/userplugins" | "$state_dir/themes/"* | "$state_dir/userplugins/"*) [ -n "${purge:-}" ] ;;
         *) false ;;
      esac && rmdir "$ro_dir" 2>/dev/null; do ro_dir=$(dirname "$ro_dir"); done
      return 0
   else
      m=$(dirname "$1")/.cinder-phoenix
      [ -f "$m" ] && [ "$(sed -n 3p "$m")" = "$(basename "$1")" ] || { echo "$1 has no Cinder marker; left alone"; return 0; }
      phoenix_deletable "$1" || return 1
      act rm -rf "$1" && act rm -f "$m"
   fi
}

remove_installer_files() {
   [ -z "${unproven:-}" ] || { echo "nothing in $state_dir shows that it is Cinder's, so nothing in it was deleted"; return 0; }
   # (installer-undo is gone unless a line of it could not be undone: then it stays, see undo_extras,
   # with this script and install.conf, which the next try needs)
   if [ "$os" = linux ] && [ -z "$dry_run" ] && [ -d "$state_dir" ] && ! there "$state_dir/.cinder-folder"; then
      (: >"$state_dir/.cinder-folder") 2>/dev/null   # (before install.conf goes, which can be the last proof)
   fi
   # (the ones with .new and .tmp: written beside a file and renamed over it, left when that was cut short)
   # (this script last: a second try starts from it)
   for f in paused install.log progress-detail.txt install.conf.new install.conf.tmp install.sh.tmp installer-undo.new install.conf install.sh; do
      case $f in install.sh|install.conf) [ -f "$work/undo.failed" ] && continue ;; esac
      # (a folder of that name is not the installer's)
      if [ -f "$state_dir/$f" ] || [ -L "$state_dir/$f" ]; then act rm -f "$state_dir/$f" || { fail_step; return 1; }; fi
   done
   # (put_whole, cut short)
   for f in "$state_dir"/.install.conf.?????? "$state_dir"/.install.sh.??????; do
      case ${f##*.} in *[!0-9A-Za-z]*) continue ;; esac
      if [ -f "$f" ] && [ ! -L "$f" ]; then act rm -f "$f" || { fail_step; return 1; }; fi
   done
   # (keep_once, cut short: never a backup)
   if own_backup; then
      for f in "$state_dir"/backup/bin/discord.part "$state_dir"/backup/bin/discord.????????.part; do
         if [ "$f" != "$state_dir/backup/bin/discord.part" ]; then
            part_id=${f%.part}
            case ${part_id##*.} in *[!0-9a-f]*) continue ;; esac
         fi
         if [ -f "$f" ] || [ -L "$f" ]; then act rm -f "$f" || { fail_step; return 1; }; fi
      done
   fi
   if [ -z "$dry_run" ] && [ ! -d "$state_dir/app" ] && own_backup; then rmdir "$state_dir/backup/bin" "$state_dir/backup" 2>/dev/null; fi
   # a second try, after the first one removed the app: only empty folders are left
   # (as at the end of linux.py's uninstall: with a file still there, the folder has to be known the next time)
   if [ "$os" = linux ] && [ -z "$dry_run" ] && [ -d "$state_dir" ] &&
      [ -z "$(cd "$state_dir" 2>&1 && find . ! -type d ! -path ./.cinder-folder 2>&1 || echo x)" ]; then rm -f "$state_dir/.cinder-folder"; fi
   if [ -z "$dry_run" ] && [ ! -d "$state_dir/app" ]; then rmdir "$state_dir" 2>/dev/null; fi
   return 0
}

# ===================================================================== Discord update check

# updates_mode (Linux): what counts for updates, as patcher/linux_update.py mode_now has it: auto when nothing was chosen, and
# notify for a value nobody knows or a launcher.json that can't be read.
updates_mode() {
   [ -e "$state_dir/launcher.json" ] || [ -L "$state_dir/launcher.json" ] || { echo auto; return 0; }
   python3 -I -c 'import json, sys
with open(sys.argv[1], encoding="utf-8-sig") as f:
    mode = {**json.load(f)}.get("updates", "auto")
print(mode if mode in ("auto", "off") else "notify")' "$state_dir/launcher.json" 2>/dev/null || echo notify
}

# Is the Discord build that is installed (or that Discord offers) supported by a Cinder release?
#   supported:      update Cinder to that release if needed (and an owned Phoenix), then repatch
#   not supported:  ask (default first): pause Cinder until a release supports it / skip this
#                   Discord update / update Discord and uninstall Cinder
# The state is in install.conf (skipped, last seen build) and the paused file (see read_paused);
# running it again is safe.
do_check_update() {
   [ -f "$conf" ] && [ -n "$installed_version" ] || { say "Cinder is not installed by this script (no $conf); nothing to check."; return 0; }
   [ -z "$other_install" ] || { say "Cinder $installed_version is not installed by this script; nothing to check."; return 0; }
   [ -n "$gui" ] || banner "update check · $os"
   # A launcher waits for this check before it starts Discord, so the network gets a deadline (the
   # questions don't). Without an answer the launcher goes on; `cinder --status` shows the note.
   cu_note=$state_dir/runtime/check-failed
   if [ -n "${CINDERLAUNCH_CHECKED:-}" ]; then
      net_by=$(($(date +%s) + CHECK_NET_SECS))
      [ -d "$state_dir/runtime" ] && [ -z "$dry_run" ] &&
         printf '%s: could not ask whether a Cinder release supports this Discord (no connection, or no answer within %s s)\n' "$(date '+%Y-%m-%d %H:%M')" "$CHECK_NET_SECS" >"$cu_note"
      # An answer usually takes no second. When it does, say that something is going on.
      (sleep 2; gui_note "Getting Discord ready. It opens in a moment.") &
      cu_say=$!
   fi
   load_manifest
   [ -n "$dry_run" ] || rm -f "$cu_note"
   if older_release; then   # what it says about Discord is older than this Cinder too: no reason to pause or ask
      [ -z "${cu_say:-}" ] || { kill "$cu_say" 2>/dev/null; cu_say=; }
      say "Cinder $installed_version is installed. The download server offers an older one ($release), so nothing changes."
      return 0
   fi
   phoenix_leftovers
   find_phoenix
   arch_from_phoenix
   current=$(discord_build_now)
   offered=
   # (from the Linux launcher only what is installed counts: patcher/linux_discord.py looks for new builds)
   if [ -n "$phx_owned" ] && ! { [ -n "${CINDERLAUNCH_CHECKED:-}" ] && [ "$os" = linux ] && [ -f "$state_dir/app/patcher/linux_discord.py" ]; }; then
      # Cinder's own Phoenix changes when this script installs a build: ask Discord what is new.
      channel=
      channel=$(own_channel)
      phoenix_offers
      offered=$(awk -F'|' '/^Latest/ && $6 != "no" { print $2; exit }' "$offers")
   fi
   net_by=
   [ -z "${cu_say:-}" ] || { kill "$cu_say" 2>/dev/null; cu_say=; }
   if [ "$phx_how" = search ]; then   # (the launcher says it too, in a notification)
      say "Discord is not where it was. Found one in $(tilde "$(linux_phoenix_root "$phx")"). To use it, run $(use_found "$(linux_phoenix_root "$phx")")"
      return 0
   fi
   target=${offered:-$current}
   [ -n "$target" ] || { say "Could not tell which Discord build is installed."; return 1; }
   if [ "$target" = "$skipped_build" ]; then say "Discord $target: skipped earlier; nothing to do."; return 0; fi
   [ -n "$gui" ] || { section "Discord update check"; fact "Installed" "${current:-?}${seen_build:+ (last check: $seen_build)}"; [ -n "$offered" ] && fact "Discord offers" "$offered"; fact "Cinder" "$installed_version (release $release_build)"; }
   if supported "$target"; then
      say "Discord $target is supported by Cinder $release ($cp_status)."
      need_cinder=
      [ "$installed_version" != "$release_build" ] && need_cinder=1
      if [ -n "$need_cinder" ] && [ -n "$gui" ] && [ "$os" = linux ] && [ -f "$state_dir/app/patcher/linux_update.py" ] &&
         { [ -z "$offered" ] || [ "$offered" = "$current" ]; }; then
         # From the launcher: a release install updates itself (patcher/linux_update.py: modes, a
         # rollback, a release given up after failed installs). Never install here; ask it.
         # Asked only when this Discord build needs the newer release (as install.ps1 -Gui does);
         # otherwise the updater's mode decides.
         # A Discord build the installed Cinder does not support pauses it until that release is in
         # (linux_update.py lifts the pause), as install.ps1 -Gui does.
         mine=${installed_version%%[+-]*}
         if [ -n "$cp_cinder" ] && ! version_ge "$mine" "$cp_cinder"; then
            pause_for "$target"
            if [ "$os" = linux ]; then su_mode=$(updates_mode)
            elif grep -Eq '"updates": *"off"' "$state_dir/launcher.json" 2>/dev/null; then su_mode=off
            elif grep -Eq '"updates": *"auto"' "$state_dir/launcher.json" 2>/dev/null; then su_mode=auto
            else su_mode=notify; fi
            if [ "$su_mode" = off ]; then
               say "Discord $target needs Cinder $release, but Cinder updates are off (launcher.json \"updates\"), so Cinder stays paused."
            else
               # The request names the release and its exact build: the updater installs only that
               # one (another build of it, or a newer release, waits to be asked for again). They
               # come from the manifest and go into JSON: version characters only.
               rq_build=${release_build:-$release}
               case "$release/$rq_build" in
                  /* | */ | *[!0-9A-Za-z.+/-]* | */*/*) say "The manifest's version is not a version; Cinder stays paused." ;;
                  *) # In "notify" the updater is asked only after the user's yes (as check_run_update asks),
                     # also with a signed release.
                     su_rc=0
                     [ "$su_mode" = auto ] ||
                        { ask_update "Update Cinder to $release for Discord $target?"; su_rc=$?; }
                     if [ "$su_rc" = 0 ]; then
                        rq="{\"action\": \"install\", \"at\": \"$(date -u +%Y-%m-%dT%H:%M:%SZ)\", \"version\": \"$release\", \"build\": \"$rq_build\"}"
                        vlog "asking the updater: $rq"
                        write_file "$state_dir/update-request.json" 644 "$rq"
                        say "Discord $target needs Cinder $release: paused until the launcher's updater installs it."
                        # (no promise about a release that the updater gave up here)
                        [ "$su_mode" = auto ] && ! grep -Eq "\"error\": \"Cinder $release (could not be installed|was taken back)" "$state_dir/update.json" 2>/dev/null &&
                           gui_note "Your version of Discord needs a newer Cinder. Cinder downloads it now and puts it in the next time you start Discord. Until then Discord opens without Cinder."
                     else
                        say "Not updated; Cinder stays paused for Discord $target. To update: $(cinder_cmd) --update-now"
                        [ "$su_rc" = 2 ] && gui_note "A Cinder update for this Discord build is available but was not installed. Run $(cinder_cmd) --update-now to install it."
                     fi ;;
               esac
            fi
         else
            say "Cinder $release is out; the launcher's updater installs it (launcher.json \"updates\")."
            unpause   # (this Cinder supports $target too)
            conf_set discord_build "$target"
            repatch
         fi
      elif [ -n "$need_cinder" ] || { [ -n "$offered" ] && [ "$offered" != "$current" ]; }; then
         # A pause is lifted by save_record, once the release that supports $target is in: a failed
         # update must not leave the installed Cinder running unpaused on a build it does not support.
         check_run_update
      else
         unpause
         conf_set discord_build "$target"
         repatch
      fi
      return 0
   fi
   if [ "$target" = "$paused_build" ]; then
      say "Discord $target: still waiting for a Cinder release that supports it (Cinder is paused)."
      return 0
   fi
   ask_unsupported "$target"
}

ask_unsupported() {
   t=$1
   au_build=$1
   q="Discord $t is not supported by Cinder yet (newest release: $release)."
   if [ -n "$gui" ]; then choice=$(gui_choice "$q") || choice=1
   else
      say "$q"
      menu choice 1 "What now?" \
         "Update Discord, pause Cinder until it supports $t (recommended)" \
         "$(if [ -n "$phx_owned" ]; then echo "Skip this Discord update for now (keep Discord ${current:-as it is} with Cinder)"
            else echo "Skip: leave Cinder on (Discord can still update itself)"; fi)" \
         "Update Discord and uninstall Cinder"
   fi
   s_quit=
   case $choice in 1 | 3)
      # (before the pause is written or anything is downloaded)
      if [ -n "$offered" ] && [ "$offered" != "$current" ]; then want_phoenix=1; ask_quit; fi ;;
   esac
   case $choice in
      1)
         # Stock Discord runs this build; the launcher keeps its place in Discord's entry points, so
         # Cinder comes back by itself once a release supports the build (the next check repatches).
         pause_for "$au_build"
         if [ -n "$offered" ] && [ "$offered" != "$current" ]; then install_offered "$au_build"; fi
         say "Cinder is paused: Discord $au_build starts without it until a Cinder release supports it."
         [ -n "$gui" ] && gui_note "Cinder is paused for Discord $au_build. Discord starts without Cinder until a Cinder release supports it; this is checked again on each new Discord build."
         ;;
      2)
         conf_set skipped "$au_build"
         if [ -z "$phx_owned" ]; then
            say "Skipped. Discord updates itself, though: if $au_build is already installed, the launcher tries it with Cinder and falls back to stock Discord."
         else
            say "Skipped: Phoenix stays at ${current:-its version}, Cinder stays on."
         fi
         ;;
      3)
         if [ -n "$offered" ] && [ "$offered" != "$current" ]; then install_offered "$au_build"; fi
         keep_phoenix=1 yes=1 tty_in=''
         do_uninstall
         ;;
   esac
   return 0
}

install_offered() {
   line=$(grep "^Latest" "$offers" | head -n 1)
   pick_version=$(printf '%s' "$line" | cut -d'|' -f2)
   pick_url=$(printf '%s' "$line" | cut -d'|' -f3)
   pick_sha=$(printf '%s' "$line" | cut -d'|' -f4)
   pick_size=$(head_size "$pick_url")
   pick_channel=$channel
   steps=0
   step "Download Phoenix $pick_version from Discord"
   [ -z "$quit_ok" ] || { step "Close Discord"; s_quit=$steps; }
   step "Unpack and install Phoenix"
   # A Discord download, as do_install's: the same preflight first (brotli when nothing here
   # can decode the package), so it stops before downloading, not while unpacking.
   want_phoenix=1
   if [ "$os" = linux ]; then linux_preflight; fi
   phoenix_room
   dry_downloads
   draw_plan "Updating Phoenix"
   get_phoenix 1 "$steps"
   end_plan
   if [ "$os" = linux ] && [ -f "$state_dir/paused" ] && [ -z "$dry_run" ]; then
      # the pause names the binary; it is a new one now
      printf '%s\n%s\n' "$(sed -n 1p "$state_dir/paused")" "$(stat -Lc '%s %Y %i' "$(linux_phoenix_binary "$phx_owned")" 2>/dev/null)" >"$state_dir/paused"
   fi
}

# --check-update still asks before installing a signed release.
check_run_update() {
   if [ "$os" = linux ]; then cru_how="$(cinder_cmd) --update"; else cru_how="sh $(tilde_cmd "$state_dir/install.sh") --update"; fi
   # the version comes from the manifest and goes into a window: version characters only
   case $release in '' | *[!0-9A-Za-z.+-]*) say "The manifest's version is not a version; not updated."; return 0 ;; esac
   ask_update "Update Cinder to $release${offered:+ (Phoenix $offered)} for Discord $target?"
   cru_rc=$?
   if [ "$cru_rc" != 0 ]; then
      # Only the new release supports $target: keep Cinder off it (paused) until it is installed.
      if [ -n "${cp_cinder:-}" ] && ! version_ge "$installed_version" "$cp_cinder" && [ "$target" != "$paused_build" ]; then
         pause_for "$target"
      fi
      say "Not updated. To update: $cru_how"
      # no window to ask with: say so (no manifest values in this text, gui_note puts it in a script)
      [ "$cru_rc" = 2 ] && [ -n "$gui" ] && gui_note "A Cinder update for this Discord build is available but was not installed. Run the Cinder installer with --update to install it."
      return 0
   fi
   say "Updating Cinder${offered:+ and Phoenix} and preparing Discord $target..."
   action=update yes=1
   do_install
}

repatch() {
   # From a launcher (CINDERLAUNCH_CHECKED): it goes on to scan or build by itself.
   [ -n "${CINDERLAUNCH_CHECKED:-}" ] && return 0
   if [ "$os" != linux ]; then act open -W -n "$home/Applications/Cinder.app" --args --build-only; return; fi
   if [ -n "$verbose$dry_run" ]; then act "$bindir/cinder" --rescan </dev/null; return; fi
   # (it says each of Discord's functions that it finds: for install.log, as in an install)
   say "Getting Cinder ready for it..."
   act "$bindir/cinder" --rescan </dev/null >>"$log" 2>&1
   case $? in
      0 | 3)   # (3: linux.py's EXIT_RELOCATED)
         if tail -n 1 "$state_dir/progress-detail.txt" 2>/dev/null | grep -q "^done.*[^-]$"; then
            say "Some of Cinder's features are off on this version of Discord. Details: $(cinder_cmd) --status"
         else say "Cinder works with this version of Discord."; fi ;;
      *) tail -n 5 "$log" | sed 's/^/    /' >&2
         warn "Cinder could not get ready for this version of Discord. Discord may start without it. Details: $(cinder_cmd) --status" ;;
   esac
}

# ask_update "question" [YES NO]: 0 only for an explicit yes, 1 for a no, 2 when there is no way to ask. In a
# terminal [y/N]; with --yes (no --gui) the user said yes already; from a launcher (--gui) a window
# with Update / Not now, or these two (the second the default where the tool lets us choose). A dry run says what it would ask and takes yes (it changes nothing). The
# text may hold manifest values: it goes to osascript as an argument, never into the script.
ask_update() {
   if [ -n "$dry_run" ]; then say "would ask: $1 (dry run: taking yes)"; return 0; fi
   if [ -n "$tty_in" ]; then
      asked "$1" "[y/N]"; printf ' '
      read -r answer </dev/tty || answer=
      case $answer in y | Y | yes | Yes) return 0 ;; *) return 1 ;; esac
   fi
   [ -n "$gui" ] || { [ -n "$yes" ] && return 0; return 2; }
   if [ "$os" = macos ] && need osascript; then
      au_r=$(osascript -e 'on run argv' \
         -e 'button returned of (display dialog (item 1 of argv) with title "Cinder" buttons {"Not now", "Update"} default button "Not now")' \
         -e 'end run' "$1" 2>/dev/null) || return 1
      [ "$au_r" = Update ] || return 1
   elif need zenity && [ -n "${DISPLAY:-}${WAYLAND_DISPLAY:-}" ]; then
      win_zenity --question --title=Cinder --width=420 --text="$(printf '%s' "$1" | win_esc)" --ok-label="${2:-Update}" --cancel-label="${3:-Not now}" --default-cancel </dev/null >/dev/null 2>&1 || return 1
   elif need kdialog && [ -n "${DISPLAY:-}${WAYLAND_DISPLAY:-}" ]; then
      kdialog --title Cinder --yes-label "${2:-Update}" --no-label "${3:-Not now}" --yesno "$1" </dev/null >/dev/null 2>&1 || return 1
   else
      return 2
   fi
}

# A three-button question without a terminal (the launchers run --check-update --gui).
gui_choice() {
   a="Pause Cinder" b="Skip update" c="Uninstall Cinder"
   if [ "$os" = macos ] && need osascript && [ -z "$dry_run" ]; then
      r=$(osascript -e "button returned of (display dialog \"$1

Pause: Discord updates and runs without Cinder until Cinder supports it.
Skip: Cinder stays on. Discord can still update itself.
Uninstall: remove Cinder.\" with title \"Cinder\" buttons {\"$c\", \"$b\", \"$a\"} default button \"$a\")" 2>/dev/null) || return 1
   elif need zenity && [ -n "${DISPLAY:-}${WAYLAND_DISPLAY:-}" ] && [ -z "$dry_run" ]; then
      r=$(zenity --list --radiolist --title=Cinder --text="$1" --column= --column=Choice TRUE "$a" FALSE "$b" FALSE "$c" 2>/dev/null) || return 1
   elif need kdialog && [ -n "${DISPLAY:-}${WAYLAND_DISPLAY:-}" ] && [ -z "$dry_run" ]; then
      r=$(kdialog --title Cinder --radiolist "$1" "$a" "$a" on "$b" "$b" off "$c" "$c" off 2>/dev/null) || return 1
   else
      return 1
   fi
   case $r in "$b") echo 2 ;; "$c") echo 3 ;; *) echo 1 ;; esac
}

gui_note() {
   if [ "$os" = macos ] && need osascript && [ -z "$dry_run" ]; then
      osascript -e "display notification \"$1\" with title \"Cinder\"" >/dev/null 2>&1
   elif need notify-send && [ -z "$dry_run" ]; then
      notify-send -a Cinder -i dev.inimi.Cinder "Cinder" "$(printf '%s' "$1" | win_esc)" >/dev/null 2>&1   # (many desktops read markup in it)
   fi
   return 0
}


# ===================================================================== --window (zenity)
# The install without a terminal: the cinder-setup package's menu entry runs `install.sh --window`.
# One question, a progress window that shows the step and the scan's "Locating ... (n of N)", and the
# result. Errors come up as a window too (die). Step functions run in subshells (win_sub=1), which
# never open windows; only this shell does.

# zenity refuses an argument that is not ASCII under a C/POSIX locale ("This option is not
# available"), so outside a UTF-8 locale it runs under C.UTF-8 (still English).
win_zenity() {
   if [ -n "$unicode" ]; then zenity "$@"; else LC_ALL=C.UTF-8 zenity "$@"; fi
}

# zenity's dialog texts are Pango markup, and so is a notification's on many desktops; colour codes (a terminal run) are dropped too.
win_esc() { sed "s/$(printf '\033')\[[0-9;]*m//g; s/&/\&amp;/g; s/</\&lt;/g; s/>/\&gt;/g"; }
# A progress window's "# " lines are plain text that zenity runs through g_strcompress: a backslash
# is doubled, and "\n" (backslash, n) is how a line breaks.
win_plain() { sed "s/$(printf '\033')\[[0-9;]*m//g; s/\\\\/\\\\\\\\/g" | awk 'NR > 1 { printf "\\n" } { printf "%s", $0 }'; }

win_ok() { need zenity && [ -n "${DISPLAY:-}${WAYLAND_DISPLAY:-}" ]; }

# win_dialog --question|--error|--info TEXT [zenity options]
win_dialog() {
   [ -z "${win_sub:-}" ] && win_ok || return 1
   win_wait_close
   wd_kind=$1 wd_text=$(printf '%s' "$2" | win_esc)
   shift 2
   win_zenity "$wd_kind" --title=Cinder --width=520 --text="$wd_text" "$@" </dev/null >/dev/null 2>&1
}

# win_bg FIFO ZENITY_ARGS...: zenity in the background reading FIFO; $! is zenity itself (exec), so
# a kill reaches it.
win_bg() {
   wb_fifo=$1
   shift
   if [ -n "$unicode" ]; then (exec zenity "$@" <"$wb_fifo" >/dev/null 2>&1) &
   else (LC_ALL=C.UTF-8; export LC_ALL; exec zenity "$@" <"$wb_fifo" >/dev/null 2>&1) &
   fi
}

# win_wait TEXT: a small pulsing window while nothing else shows (the release list is fetched,
# Discord looked for), so a click on the menu entry visibly did something. Closed by the next window.
win_wait() {
   win_wait_pid=''
   [ -z "${win_sub:-}" ] && win_ok || return 0
   mkfifo "$work/win-wait.fifo" 2>/dev/null || { vlog "no waiting window: mkfifo failed in $work"; return 0; }
   win_bg "$work/win-wait.fifo" --progress --pulsate --title=Cinder --width=420 \
      --text="$(printf '%s' "$1" | win_esc)" --no-cancel
   win_wait_pid=$!
   exec 8<>"$work/win-wait.fifo"
}

win_wait_close() {
   [ -n "${win_wait_pid:-}" ] || return 0
   exec 8>&-
   kill "$win_wait_pid" 2>/dev/null
   wait "$win_wait_pid" 2>/dev/null
   win_wait_pid=''
}

win_open() {
   win_on='' win_pid='' win_cur=0 win_detail=''
   win_wait_close
   win_ok || return 0
   if ! mkfifo "$work/win.fifo" 2>/dev/null; then
      vlog "no progress window: mkfifo failed in $work"
      win_dialog --info "Installing Cinder may take a few minutes. A window will appear when setup finishes." --timeout=5 || :
      return 0
   fi
   win_bg "$work/win.fifo" --progress --title=Cinder --width=520 --text="Installing Cinder" --percentage=0 \
      --auto-close --no-cancel
   win_pid=$!
   # Read-write, so the open never waits for zenity and a write never raises SIGPIPE (which would
   # end this script without its cleanup) if zenity is gone: this shell holds a reader too.
   exec 7<>"$work/win.fifo"
   win_on=1
}

# The progress window shows the whole step list: done, the current one (with its detail line, such
# as the download's "(X of Y)" or the scan's "Locating ... (n of N)"), and the ones still to come.
win_draw() {
   [ -n "${win_on:-}" ] && [ -z "${win_sub:-}" ] || return 0
   # The window was closed or zenity died: the install goes on without it (the result still shows).
   if ! kill -0 "$win_pid" 2>/dev/null; then exec 7>&-; win_on='' win_pid=''; return 0; fi
   wd_list='' wd_i=1
   while [ $wd_i -le $steps ]; do
      eval "wd_t=\$st_title_$wd_i wd_s=\$st_state_$wd_i"
      if [ $wd_i -eq "$win_cur" ]; then wd_m='▸'
      else case $wd_s in ok) wd_m='✓' ;; skip) wd_m='–' ;; fail) wd_m='✗' ;; *) wd_m='·' ;; esac; fi
      wd_list="$wd_list$wd_m $wd_t
"
      [ $wd_i -eq "$win_cur" ] && [ -n "$win_detail" ] && wd_list="$wd_list      $win_detail
"
      wd_i=$((wd_i + 1))
   done
   printf '%s\n# %s\n' "$((($win_cur > 0 ? $win_cur - 1 : 0) * 100 / (steps > 0 ? steps : 1)))" \
      "$(printf '%s' "$wd_list" | win_plain)" >&7 2>/dev/null || :
}

# win_say TEXT: the current step's detail line.
win_say() { win_detail=$1; win_draw; }

# win_step N: step N started.
win_step() {
   [ -n "${win_on:-}" ] || return 0
   win_cur=$1 win_detail=''
   win_draw
}

win_close() {
   win_wait_close
   [ -n "${win_on:-}" ] && [ -z "${win_sub:-}" ] || return 0
   printf '100\n' >&7 2>/dev/null || :
   exec 7>&-
   win_on=''
   # (zenity --auto-close ends at 100; a stuck one is not waited for)
   wc_i=0
   while kill -0 "$win_pid" 2>/dev/null && [ $wc_i -lt 30 ]; do sleep 0.1 2>/dev/null || sleep 1; wc_i=$((wc_i + 1)); done
   kill "$win_pid" 2>/dev/null || :
   win_pid=''
}

main "$@"
