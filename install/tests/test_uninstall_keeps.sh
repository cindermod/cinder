#!/bin/sh
# --uninstall when something of the user's or of Discord's cannot be put back: the record, the backups
# and the script stay, the message says what is left to do, and a second try finishes. For real, in
# made-up homes, a few seconds. run_sh.sh runs it; alone:  sh install/tests/test_uninstall_keeps.sh
set -u
script=$(cd "$(dirname "$0")/.." && pwd)/install.sh
tmp=$(mktemp -d) && tmp=$(cd "$tmp" && pwd -P) || exit 2
trap 'chmod -R u+w "$tmp"; rm -rf "$tmp"' EXIT
. "$(dirname "$0")/own_home.sh"
own_home "$tmp/own" || exit 2   # nothing below finds a Cinder that is installed here
fail=0
ok() { if [ "$1" = 0 ]; then printf 'ok    %s\n' "$2"; else printf 'FAIL  %s\n' "$2"; fail=$((fail + 1)); fi; }
says() { tr -s ' \n' ' ' <"$tmp/out" | grep -qF -- "$1"; ok $? "$case: says \"$1\""; }

if [ "$(uname -s)" = Linux ]; then
   # a Replace install whose own `discord` was the user's; linux.py is a stand-in that does nothing
   home_with() {
      h=$tmp/$1; d=$h/.local/share/cinder; cmd=$h/.local/bin/discord; bak=$d/backup/bin/discord
      mkdir -p "$h/.local/bin" "$d/app/patcher" "$d/backup/bin"
      printf 'version=0.8.1+old\nmode=replace\n' >"$d/install.conf"
      cp "$script" "$d/install.sh"
      : >"$d/app/patcher/linux.py"
      printf '#!/bin/sh\n# cinder-install\n' >"$cmd"
      printf "#!/bin/sh\n# the user's own\n" >"$bak"
      printf 'restore\t%s\t%s\nremove\t%s\tcinder-install\n' "$bak" "$cmd" "$cmd" >"$d/installer-undo"
   }
   uninstall() { env -u CINDER_DATA_DIR -u XDG_DATA_HOME HOME="$h" CINDER_TEST_HOME="$h" sh "$1" --uninstall --yes >"$tmp/out" 2>&1; }
   kept() { [ -s "$d/installer-undo" ] && [ -f "$d/install.sh" ] && [ -f "$d/install.conf" ]; ok $? "$case: the record and the script stay"; }
   finished() { rm -rf "$d/app"; uninstall "$d/install.sh"; [ ! -e "$d" ] && [ "$(sed -n 2p "$cmd" 2>/dev/null)" = "$1" ]; ok $? "$case: the second try finishes, nothing is left"; }

   if [ "$(id -u)" != 0 ]; then
      case="read-only folder"; home_with ro; chmod a-w "$h/.local/bin"
      uninstall "$script"; kept; [ -f "$bak" ]; ok $? "$case: the backup stays"
      says "could not remove $cmd: check that its folder is writable"; says "Then run this again: sh ~/'.local/share/cinder/install.sh' --uninstall"
      chmod u+w "$h/.local/bin"; finished "# the user's own"
   fi
   case="a file in the way"; home_with way; printf '#!/bin/sh\n# newer\n' >"$cmd"
   uninstall "$script"; kept; [ -f "$bak" ] && [ "$(sed -n 2p "$cmd")" = "# newer" ]; ok $? "$case: both files stay"
   says "something else is at $cmd now: move it away to get your own back, or delete $bak to keep it"
   rm "$bak"; finished "# newer"

   case="a missing backup"; home_with gone; rm "$bak"
   uninstall "$script"; kept
   says "$cmd was yours before Cinder, but its backup is gone ($bak): put it back yourself"
   printf '#!/bin/sh\n# put back\n' >"$cmd"; finished "# put back"

   # the record itself is missing, or cut off: what is really there counts
   for how in missing cut empty; do
      case="the record is $how"; home_with "rec-$how"
      printf '[Desktop Entry]\nX-Cinder=true\n' >"$tmp/entry"; mkdir -p "$h/.local/share/applications"
      cp "$tmp/entry" "$h/.local/share/applications/dev.inimi.Cinder.desktop"
      case $how in
         missing) rm "$d/installer-undo" ;;
         cut) printf 'remove\t%s\tcinder-install\nrestore\t%s\t%s' "$cmd" "$bak" "$h/.local/bi" >"$d/installer-undo" ;;
         empty) : >"$d/installer-undo" ;;
      esac
      uninstall "$script"
      [ "$(sed -n 2p "$cmd")" = "# the user's own" ] && [ ! -e "$bak" ] && [ ! -e "$h/.local/bi" ] && [ ! -e "$h/.local/share/applications/dev.inimi.Cinder.desktop" ] && [ ! -e "$d/installer-undo" ]
      ok $? "$case: everything is back"
   done
   case="foreign lines in the record"; home_with foreign
   printf 'x cinder-install e\n' >"$h/doc"; printf 'mine\n' >"$h/x"
   printf 'X-Cinder=true\n' >"$h/other.desktop"; printf 'mine\n' >"$d/backup/notes"
   printf 'remove\t%s\te\nrestore\t%s\t%s\nrestore\t%s\t%s\nnonsense\n' "$h/doc" "$h/x" "$h/moved" "$d/backup/../../../x" "$h/y" >"$d/installer-undo"
   # the installer's marks and folder, but not what it writes with them
   printf 'remove\t%s\tcinder-install\nremove\t%s\tX-Cinder=true\nrestore\t%s\t%s\n' "$h/doc" "$h/other.desktop" "$d/backup/notes" "$h/discord" >>"$d/installer-undo"
   cp "$d/installer-undo" "$tmp/lines"
   uninstall "$script"; [ -f "$h/doc" ] && [ -f "$h/x" ] && [ -f "$h/other.desktop" ] && [ -f "$d/backup/notes" ] && [ ! -e "$h/discord" ] && [ ! -e "$h/moved" ] && [ ! -e "$h/y" ] && cmp -s "$tmp/lines" "$d/installer-undo" && [ -f "$d/install.sh" ]
   ok $? "$case: nothing is touched, the lines stay as they were"; says "is not one the installer writes"
   [ "$(sed -n 2p "$cmd")" = "# the user's own" ]; ok $? "$case: the user's own discord is back all the same"

   case="the whole record of the install is gone"; home_with conf; rm -rf "$d/install.conf" "$d/installer-undo" "$d/app"
   uninstall "$script"; [ "$(sed -n 2p "$cmd")" = "# the user's own" ]; ok $? "$case: still something to do, and done"
   case="never installed"; h=$tmp/never; d=$h/.local/share/cinder; mkdir -p "$h/.local/bin"; printf '#!/bin/sh\n# mine\n' >"$h/.local/bin/discord"
   uninstall "$script"; says "Nothing to do"; [ -f "$h/.local/bin/discord" ]; ok $? "$case: nothing is touched"

   # a second repair in Replace mode: what is in backup/ is never written over. linux_mode alone, sourced
   sed '$d' "$script" >"$tmp/lib0.sh"
   mkdir -p "$tmp/w"
   # Force the second installer to finish during the copy or just before publication.
   for race in copy publish; do
      mkdir "$tmp/$race"
      sh -c '
         . "$1"; dry_run= root=$2
         printf one >"$root/one"; printf two >"$root/two"; printf old >"$root/discord.part"
         if [ "$3" = copy ]; then
            cp() {
               command cp "$@" && (unset -f cp; keep_once "$root/two" "$root/discord")
            }
         else
            ln() {
               if [ "$3" = "$root/discord" ]; then command cp "$root/two" "$3"; fi
               command ln "$@"
            }
         fi
         keep_once "$root/one" "$root/discord" &&
            cmp -s "$root/one" "$root/discord.kept-1" && cmp -s "$root/two" "$root/discord" &&
            [ "$(cat "$root/discord.part")" = old ] &&
            [ -z "$(find "$root" -name "discord.????????.part" -print)" ]' sh "$tmp/lib0.sh" "$tmp/$race" "$race"
      ok $? "two installers ($race): both backups survive and an older copy is untouched"
   done
   repair() {
      sh -c '. "$1"; os=linux mode=replace dry_run= verbose= log=$3/log work=$3 home=$2 bindir=$2/.local/bin data_home=$2/.local/share state_dir=$2/.local/share/cinder; linux_mode' \
         sh "$tmp/lib0.sh" "$h" "$tmp/w" >"$tmp/out" 2>&1
   }
   for how in intact missing cut; do
      case="repair again, record $how"; home_with "again-$how"
      printf '#!/bin/sh\n# newer\n' >"$cmd"   # the user put another one there
      [ "$how" = missing ] && rm "$d/installer-undo"
      [ "$how" = cut ] && printf 'restore\t%s\t%s/.loc' "$bak" "$h" >"$d/installer-undo"
      repair; [ $? = 0 ] && [ "$(sed -n 2p "$bak")" = "# the user's own" ] && [ "$(sed -n 2p "$bak.kept-1")" = "# newer" ] && [ "$(sed -n 2p "$cmd")" = "# cinder-install: \`discord\` starts Discord with Cinder (install.sh --mode replace)" ]
      ok $? "$case: the original stays, the newer one is beside it"
      uninstall "$script"; [ "$(sed -n 2p "$cmd")" = "# the user's own" ] && [ "$(sed -n 2p "$bak.kept-1")" = "# newer" ]; ok $? "$case: the original goes back, the newer one stays"
   done
   if [ "$(id -u)" != 0 ]; then
      case="repair, backup not writable"; home_with nospace; rm "$bak" "$d/installer-undo"; printf '#!/bin/sh\n# mine\n' >"$cmd"; chmod a-w "$d/backup/bin"
      repair; [ $? != 0 ] && [ "$(sed -n 2p "$cmd")" = "# mine" ] && [ ! -e "$d/installer-undo" ]; ok $? "$case: nothing is changed"; says "could not save your own"
      chmod u+w "$d/backup/bin"
   fi

   # Every step that changes something in the home fails once: alone, with all later ones, or the script is
   # killed there. The user's own file is always there whole, "done" is only said when it is, and the next
   # uninstall finishes.
   mkdir -p "$tmp/shim"
   for c in rm mv cp chmod mkdir find; do
      real=$(command -v "$c")
      cat >"$tmp/shim/$c" <<SHIM
#!/bin/sh
case " \$* " in *"\$STEP_HOME/"*)
   n=\$((\$(cat "\$STEP_COUNT") + 1)); echo "\$n" >"\$STEP_COUNT"; echo "\$n $c \$*" >>"\$STEP_COUNT.names"
   if [ "\$n" = "\$STEP_FAIL" ] || { [ "\$STEP_FAIL" -gt 0 ] && [ "\$n" -gt "\$STEP_FAIL" ] && [ "\$STEP_MODE" = rest ]; }; then
      [ "\$STEP_MODE" != killed ] || kill -9 "\$PPID"
      exit 1
   fi ;;
esac
exec $real "\$@"
SHIM
      chmod 755 "$tmp/shim/$c"
   done
   own() { [ "$(cat "$1" 2>/dev/null)" = "#!/bin/sh
# the user's own" ] && [ "$(stat -c %a "$1")" = 700 ]; }
   with_steps() {   # FAIL MODE COMMAND...
      STEP_FAIL=$1 STEP_MODE=$2 STEP_HOME=$h STEP_COUNT=$tmp/count; export STEP_FAIL STEP_MODE STEP_HOME STEP_COUNT
      shift 2; echo 0 >"$tmp/count"; : >"$tmp/count.names"
      sp=$PATH; PATH=$tmp/shim:$PATH; "$@"; ws_rc=$?; PATH=$sp
      return "$ws_rc"
   }
   for what in repair uninstall; do
      for mode in once rest killed; do
         n=0 bad='' tried=0
         while :; do
            n=$((n + 1)); home_with "s-$what-$mode-$n"; chmod 700 "$bak"
            if [ "$what" = repair ]; then with_steps "$n" "$mode" repair; else with_steps "$n" "$mode" uninstall "$script"; fi
            rc=$?
            [ "$(cat "$tmp/count")" -ge "$n" ] || break
            tried=$n
            own "$cmd" || own "$bak" || bad="$bad $n:lost"
            if [ "$rc" = 0 ] && [ "$what" = uninstall ]; then own "$cmd" && [ ! -e "$bak" ] && [ ! -e "$d/installer-undo" ] && [ ! -e "$d/install.sh" ] || bad="$bad
         $(sed -n "${n}p" "$tmp/count.names" | sed "s|$h|~|g"): says done; left: $(cd "$h" && find . -type f | tr '\n' ' ')"; fi
            if [ "$rc" = 0 ] && [ "$what" = repair ]; then own "$bak" && grep -q cinder-install "$cmd" && grep -qF "$bak" "$d/installer-undo" || bad="$bad $n:not-in"; fi
            uninstall "$script"; own "$cmd" && [ ! -e "$bak" ] && [ ! -e "$d/installer-undo" ] || bad="$bad $n:afterwards"
            [ "$n" -lt 60 ] || break
         done
         [ -z "$bad" ] && [ "$tried" -gt 3 ]; ok $? "$what, each of its $tried steps fails ($mode)${bad:+:$bad}"
      done
   done

   case="linux.py could not remove everything"; home_with stuck; echo 'import sys; sys.exit(1)' >"$d/app/patcher/linux.py"
   uninstall "$script"; [ $? != 0 ] && [ -f "$d/install.sh" ] && [ -f "$d/install.conf" ]; ok $? "$case: the script stays for a second try"
   : >"$d/app/patcher/linux.py"; uninstall "$d/install.sh"; [ $? = 0 ] && [ ! -e "$d/install.sh" ]; ok $? "$case: the second try finishes"

   case="the rest of an app, and a file of the user's in it"; home_with rest; rm "$d/app/patcher/linux.py"
   for n in keep linux_crash linux_desktop linux_official linux_start; do : >"$d/app/patcher/$n.py"; done; : >"$d/app/libcinder.so"; printf 'mine\n' >"$d/app/notes.txt"
   uninstall "$script"; [ $? = 0 ] && [ "$(cd "$d" && find . ! -type d ! -name install.log | LC_ALL=C sort | tr '\n' ' ')" = "./.cinder-folder ./app/notes.txt " ] && [ "$(cat "$d/app/notes.txt")" = mine ]; ok $? "$case: only that file stays, in its place, and the folder is still known"
   says "Cinder did not put it there: app/notes.txt"
   uninstall "$script"; [ $? = 0 ] && [ "$(cat "$d/app/notes.txt")" = mine ]; ok $? "$case: uninstalled again, it isn't refused"; says "Nothing to do"

   case="an empty folder of the user's"; home_with emptydir; rm -rf "$d/app"; mkdir "$d/mine"
   uninstall "$script"; [ $? = 0 ] && [ -d "$d/mine" ] && [ -z "$(find "$d" ! -type d ! -name install.log)" ]; ok $? "$case: it stays, and no file"

   # linux.py is gone already: `cinder` is only started when it is the one Cinder wrote, for this folder. Each
   # made-up program writes down how it was called.
   program() { printf '#!/bin/sh\n%s\necho "$*" >>"%s"\n' "$1" "$h/calls" >"$h/.local/bin/cinder"; chmod 755 "$h/.local/bin/cinder"; cp "$h/.local/bin/cinder" "$tmp/program"; }
   for how in --uninstall --purge; do
      for whose in user linked other-folder no-folder ours quoted; do
         case="$whose \`cinder\`, $how"; home_with "prog-$whose$how"
         [ "$whose" != quoted ] || { mv "$h" "$tmp/it's $how"; h="$tmp/it's $how" d=$h/.local/share/cinder cmd=$h/.local/bin/discord bak=$d/backup/bin/discord; rm "$d/installer-undo"; }
         rm "$d/app/patcher/linux.py"; mkdir -p "$tmp/another"
         mark='# Discord (Phoenix) with Cinder 1.0.0. Written by `linux.py --install`; `cinder --help`.' calls=''
         case $whose in
            user) program "# a render tool" ;;
            linked) program "$mark
data=$d"; mv "$h/.local/bin/cinder" "$h/tool"; ln -s "$h/tool" "$h/.local/bin/cinder" ;;
            other-folder) program "$mark
data=$tmp/another" ;;
            no-folder) program "$mark" ;;
            ours) program "$mark
data=$d"; calls=$how ;;
            quoted) program "$mark
data=$(printf '%s' "$d" | sed "s/'/'\"'\"'/g; s/^/'/; s/\$/'/")"; calls=$how ;;
         esac
         if [ "$how" = --purge ]; then
            env -u CINDER_DATA_DIR -u XDG_DATA_HOME HOME="$h" CINDER_TEST_HOME="$h" sh "$script" --uninstall --purge --yes >"$tmp/out" 2>&1
         else uninstall "$script"; fi
         rc=$?
         [ "$rc" = 0 ] && [ "$(cat "$h/calls" 2>/dev/null)" = "$calls" ] && cmp -s "$h/.local/bin/cinder" "$tmp/program"
         ok $? "$case: $([ -n "$calls" ] && echo "called once with $calls" || echo "not called, and still there")"
         [ ! -e "$d/install.sh" ] && [ "$(sed -n 2p "$cmd")" = "# the user's own" ]; ok $? "$case: the rest is done"
      done
   done

   # backup, or bin in it, is a link to somebody else's folder: what is in there stays, whatever its name. It can also be
   # the user's own from before Cinder, so the record stays, and a second try finishes with the folder itself there.
   for sub in backup backup/bin; do
      for record in listed lost; do
         case="$sub is a link, record $record"; home_with "link-$(basename $sub)-$record"
         away=$h/elsewhere; mv "$d/$sub" "$away"; ln -s "$away" "$d/$sub"
         printf 'mine\n' >"$bak.part"; mkdir "$d/$sub/empty"
         printf part >"$bak.0123abcd.part"; printf mine >"$bak.0123xyzq.part"
         [ "$record" = listed ] || rm "$d/installer-undo"
         (cd "$away" && find . | sort) >"$tmp/before"
         uninstall "$script"; kept; says "is a link, and Cinder only uses a folder of its own there"
         (cd "$away" && find . | sort) | cmp -s - "$tmp/before" && [ -L "$d/$sub" ] && [ "$(sed -n 2p "$bak")" = "# the user's own" ]; ok $? "$case: nothing in it is touched"
         rm "$d/$sub"; cp -R "$away" "$d/$sub"; rm -rf "$d/app"
         uninstall "$d/install.sh"; [ "$(sed -n 2p "$cmd")" = "# the user's own" ] && [ ! -e "$bak.part" ] && [ ! -e "$bak.0123abcd.part" ] && [ "$(cat "$bak.0123xyzq.part")" = mine ] && [ ! -e "$d/installer-undo" ]; ok $? "$case: the second try finishes"
         (cd "$away" && find . | sort) | cmp -s - "$tmp/before"; ok $? "$case: and that folder is as it was"
      done
      # nothing there to give back: Cinder's names in it are still not Cinder's
      case="$sub is a link, nothing saved"; home_with "link-none-$(basename $sub)"; rm "$bak" "$d/installer-undo"; printf '#!/bin/sh\n# mine\n' >"$cmd"
      away=$h/elsewhere; mv "$d/$sub" "$away"; ln -s "$away" "$d/$sub"; printf 'mine\n' >"$bak.part"; rm -rf "$d/app"
      uninstall "$script"; [ $? = 0 ] && [ "$(cat "$bak.part")" = mine ] && [ "$(sed -n 2p "$cmd")" = "# mine" ] && [ ! -e "$d/install.sh" ]; ok $? "$case: done, and nothing in it is touched"
      if [ "$sub" = backup ]; then
         case="$sub is a link, empty folders in it"; home_with link-empty; rm "$bak" "$d/installer-undo" "$cmd"; mv "$d/backup" "$h/elsewhere"; ln -s "$h/elsewhere" "$d/backup"; rm -rf "$d/app"
         uninstall "$script"; [ $? = 0 ] && [ -d "$h/elsewhere/bin" ] && [ ! -e "$d/install.sh" ]; ok $? "$case: they stay"
      fi
      # the other way round: an install that would save the user's own there changes nothing
      case="$sub is a link, repair"; home_with "link-repair-$(basename $sub)"; rm "$bak" "$d/installer-undo"; printf '#!/bin/sh\n# mine\n' >"$cmd"
      away=$h/elsewhere; mv "$d/$sub" "$away"; ln -s "$away" "$d/$sub"; printf 'mine\n' >"$bak.part"
      repair; [ $? != 0 ] && [ "$(sed -n 2p "$cmd")" = "# mine" ] && [ ! -e "$bak" ] && [ "$(cat "$bak.part")" = mine ] && [ ! -e "$d/installer-undo" ]; ok $? "$case: nothing is changed"
      says "so your own $cmd was not saved there"
   done
   case="a folder in place of the backup"; home_with isdir; rm "$bak"; mkdir "$bak"; echo mine >"$bak/child"
   uninstall "$script"; kept; [ "$(cat "$bak/child")" = mine ] && [ ! -e "$cmd" ]; ok $? "$case: it is not moved"; says "is not a file, so it is not what Cinder saved"
   # Discord's app and the brotli module's venv: only what this script made, never through a link
   case="names that are only like Cinder's"; home_with alike; mkdir -p "$h/opt/real" "$d/.brotli-venv"
   echo mine >"$d/.brotli-venv/notes"; echo app >"$h/opt/real/x"; : >"$h/opt/real/.cinder-phoenix"; ln -s real "$h/opt/link"; ln -s real "$h/opt/target.old"
   sh -c '. "$1"; os=linux dry_run= verbose= log=$3/log work=$3 state_dir=$2/.local/share/cinder dir_arg=$2/opt/target phx_owned= prev_owned= owned_default=$dir_arg
      remove_owned_phoenix "$2/opt/link"; phoenix_leftovers; remove_brotli_venv' sh "$tmp/lib0.sh" "$h" "$tmp/w" >"$tmp/out" 2>&1
   [ -L "$h/opt/link" ] && [ -L "$h/opt/target.old" ] && [ ! -e "$h/opt/target" ] && [ -f "$h/opt/real/x" ] && [ -f "$d/.brotli-venv/notes" ]; ok $? "$case: they stay"
   : >"$d/.brotli-venv/pyvenv.cfg"
   sh -c '. "$1"; os=linux dry_run= verbose= log=$3/log work=$3 state_dir=$2/.local/share/cinder; remove_brotli_venv; remove_owned_phoenix "$2/opt/real"' sh "$tmp/lib0.sh" "$h" "$tmp/w" >"$tmp/out" 2>&1
   [ ! -e "$d/.brotli-venv" ] && [ ! -e "$h/opt/real" ]; ok $? "$case: Cinder's own go"

   case="Discord's app stays"; home_with spares; app=$h/opt/app; mkdir -p "$app" "$app.old" "$h/opt/.app.cinder-old" "$h/opt/.app.cinder-next" "$h/opt/.app2.cinder-next" "$h/opt/other.old"
   : >"$app/.cinder-phoenix"; : >"$h/opt/.app.cinder-old/.cinder-phoenix"; : >"$app.old/.cinder-phoenix"; : >"$h/opt/.app.cinder-next.0123.distro"; echo "phoenix_owned=$app" >>"$d/install.conf"
   uninstall "$script"
   [ -f "$app/.cinder-phoenix" ] && [ -z "$(find "$h/opt" -name '.app.cinder-old' -o -name '.app.cinder-next*')" ]; ok $? "$case: the download that waited and the last one go"
   [ -d "$h/opt/.app2.cinder-next" ] && [ -d "$h/opt/other.old" ] && [ -f "$app.old/.cinder-phoenix" ]; ok $? "$case: another app's stay, and a copy of the app"

   # one that crashed, whose folder could not be moved then (patcher/linux_discord.py clear_failed)
   for how in "" --purge --keep-phoenix; do
      case="uninstall $how with what is left of a Discord that crashed"; home_with failed; app=$h/opt/app; mkdir -p "$app" "$h/opt/.app.cinder-failed" "$h/opt/.app.cinder-failed-2/mine"
      for f in "$app" "$h/opt/.app.cinder-failed" "$h/opt/.app.cinder-failed-2"; do : >"$f/.cinder-phoenix"; : >"$f/.cinder-phoenix-files"; done
      mkdir "$h/opt/.app.cinder-failed-old" "$h/opt/.app.cinder-failed-3"; : >"$h/opt/.app.cinder-failed-old/.cinder-phoenix"   # (another app's; not Cinder's)
      echo mine >"$h/opt/.app.cinder-failed-2/mine/notes"; echo "phoenix_owned=$app" >>"$d/install.conf"
      # shellcheck disable=SC2086
      env -u CINDER_DATA_DIR -u XDG_DATA_HOME HOME="$h" CINDER_TEST_HOME="$h" sh "$script" --uninstall --yes $how >"$tmp/out" 2>&1
      [ $? = 0 ] && [ "$(cd "$h/opt" && printf '%s ' .app* *)" = ".app.cinder-failed-old app app.kept " ] && [ "$(cat "$h/opt/app.kept/mine/notes")" = mine ]; ok $? "$case: it goes, but for the user's files"
      says "app.kept"
      rm -rf "$h"
   done

   # the same folder under the name that the first Cinder for Linux gave it
   for how in "" --purge --keep-phoenix; do for what in "with a list" "without a marker" "that can't be read"; do
      [ "$what" != "that can't be read" ] || [ "$(id -u)" != 0 ] || continue
      case="uninstall $how, an older Cinder's folder $what"; home_with legacy; app=$h/opt/app bad=$h/opt/.app.cinder-next.bad; mkdir -p "$app" "$bad/mine" "$h/opt/.app.cinder-next"
      for f in "$app" "$bad"; do : >"$f/.cinder-phoenix"; : >"$f/.cinder-phoenix-files"; done
      echo mine >"$bad/mine/notes"; echo "phoenix_owned=$app" >>"$d/install.conf"
      case $what in *marker) rm "$bad/.cinder-phoenix" ;; *read) chmod 0 "$bad/mine/notes" ;; esac
      # shellcheck disable=SC2086
      env -u CINDER_DATA_DIR -u XDG_DATA_HOME HOME="$h" CINDER_TEST_HOME="$h" sh "$script" --uninstall --yes $how >"$tmp/out" 2>&1
      rc=$?; chmod -R u+rw "$h/opt"
      case $what in *list) at=$h/opt/app.kept ;; *) at=$bad ;; esac
      [ "$(cat "$at/mine/notes")" = mine ] && [ ! -e "$h/opt/.app.cinder-next" ] && { [ "$at" = "$bad" ] || [ ! -e "$bad" ]; }; ok $? "$case: the user's file stays, the download goes"
      [ "$rc" = 0 ]; ok $? "$case: done"; says "$(basename "$at")"
      rm -rf "$h"
   done; done

   # A new Discord that is still tried: its way back goes with an uninstall and a purge all the same
   for how in "" --purge --keep-phoenix; do for state in '{"state": "trial", "trial": {"version": "2.0.2"}}' '{"state": "tri'; do
      case="uninstall $how during a trial (${#state})"; home_with trial; app=$h/opt/app; mkdir -p "$app" "$h/opt/.app.cinder-old"
      : >"$app/.cinder-phoenix"; : >"$h/opt/.app.cinder-old/.cinder-phoenix"; echo "phoenix_owned=$app" >>"$d/install.conf"; printf %s "$state" >"$d/discord.json"
      # shellcheck disable=SC2086
      env -u CINDER_DATA_DIR -u XDG_DATA_HOME HOME="$h" CINDER_TEST_HOME="$h" sh "$script" --uninstall --yes $how >"$tmp/out" 2>&1
      [ $? = 0 ] && [ "$(ls -A "$h/opt")" = app ]; ok $? "$case: the old Discord goes"
      rm -rf "$h"
   done; done

   case="folders with the names of files"; home_with names; mkdir "$d/install.log" "$d/paused"; echo mine >"$d/install.log/child"; echo mine >"$d/paused/child"
   rm -rf "$d/app"; uninstall "$script"; [ $? = 0 ] && [ "$(cat "$d/install.log/child" "$d/paused/child")" = "mine
mine" ] && [ ! -e "$d/install.sh" ]; ok $? "$case: they stay, and the uninstall finishes"

   case="a program of the user's called cinder, linux.py gone"; home_with own; rm -rf "$d/app"
   printf '#!/bin/sh\necho "$@" >"%s"\n' "$h/ran" >"$h/.local/bin/cinder"; chmod 755 "$h/.local/bin/cinder"; cp "$h/.local/bin/cinder" "$tmp/a-program"
   uninstall "$script"; [ $? = 0 ] && [ ! -e "$h/ran" ] && cmp -s "$tmp/a-program" "$h/.local/bin/cinder" && [ ! -e "$d/install.sh" ]; ok $? "$case: it is not started, and the uninstall finishes"

   launcher() { printf "#!/bin/sh\n# Discord (Phoenix) with Cinder 1.0.0. Written by \`linux.py --install\`\ncli=%s\nexit 3\n" "$d/app/patcher/linux.py" >"$h/.local/bin/cinder"; chmod 755 "$h/.local/bin/cinder"; }
   case="stopped just before its end"; home_with end; rm -rf "$d/app"; launcher; echo '{}' >"$d/linux.json"; echo '{}' >"$d/settings.json"
   mv "$tmp/a-program" "$d/backup/bin/cinder"
   uninstall "$script"; [ $? = 0 ] && grep -q ran "$h/.local/bin/cinder" && [ ! -e "$d/linux.json" ] && [ -f "$d/settings.json" ] && [ -f "$d/.cinder-folder" ]; ok $? "$case: finished, the user's own cinder is back"
   # the user's own command is a folder, a link to one, or a link to nothing: mv would go into the folder
   odd() {   # KIND PATH: makes it. odd_is KIND PATH: it is still that, and nothing was put into the folder
      mkdir -p "$h/target" "$(dirname "$2")"; echo mine >"$h/target/notes"
      case $1 in folder) mkdir "$2"; echo mine >"$2/notes" ;; link) ln -s "$h/target" "$2" ;; dangling) ln -s "$h/nowhere" "$2" ;; esac
   }
   odd_is() {
      [ "$(ls -A "$h/target")" = notes ] || return 1
      case $1 in folder) [ ! -L "$2" ] && [ "$(ls -A "$2")" = notes ] ;; link) [ "$(readlink "$2")" = "$h/target" ] ;; dangling) [ "$(readlink "$2")" = "$h/nowhere" ] ;; esac
   }
   for kind in folder link dangling; do
      case="the user's cinder is a $kind, linux.py gone"; home_with "odd-$kind"; rm -rf "$d/app"; odd "$kind" "$h/.local/bin/cinder"
      uninstall "$script"; [ $? = 0 ] && odd_is "$kind" "$h/.local/bin/cinder" && [ ! -e "$d/install.sh" ]; ok $? "$case: it stays, and the uninstall finishes"
      case="stopped just before its end, the user's cinder was a $kind"; home_with "odd-end-$kind"; rm -rf "$d/app"; launcher; echo '{}' >"$d/linux.json"
      odd "$kind" "$d/backup/bin/cinder"
      uninstall "$script"; [ $? = 0 ] && odd_is "$kind" "$h/.local/bin/cinder" && [ ! -e "$d/linux.json" ]; ok $? "$case: it is back"
      case="the user's discord is a $kind"; home_with "odd-cmd-$kind"; rm "$bak" "$cmd" "$d/installer-undo"; odd "$kind" "$cmd"
      repair; rc=$?
      if [ "$kind" = folder ]; then [ "$rc" != 0 ] && odd_is folder "$cmd"; ok $? "$case: Replace stops, and it stays"
      else
         [ "$rc" = 0 ] && [ ! -L "$cmd" ] && grep -q cinder-install "$cmd" && [ "$(ls -A "$h/target")" = notes ]; ok $? "$case: Cinder's takes its place, not a place in the folder"
         uninstall "$script"; [ $? = 0 ] && odd_is "$kind" "$cmd"; ok $? "$case: it is back afterwards"
      fi
   done
   # stopped between Cinder's `cinder` going and the user's own coming back: no launcher and no linux.py any more
   case="stopped before the user's cinder was back"; home_with end2; rm -rf "$d/app"; printf 'mine\n' >"$d/backup/bin/cinder"
   uninstall "$script"; [ $? = 0 ] && [ "$(cat "$h/.local/bin/cinder")" = mine ] && [ ! -e "$d" ]; ok $? "$case: it is back, and nothing is left"
   for where in .local/bin my/bin; do
      case="the same with linux.json still there, the command in $where"; home_with "end-json-$(basename "$(dirname "$where")")"; rm -rf "$d/app"
      printf 'mine\n' >"$d/backup/bin/cinder"; printf '{"launcher": "%s", "desktop_id": "none"}' "$h/$where/cinder" >"$d/linux.json"; : >"$d/.cinder-folder"
      uninstall "$script"; [ $? = 0 ] && [ "$(cat "$h/$where/cinder")" = mine ] && [ ! -e "$d" ]; ok $? "$case: it is back, and nothing is left"
   done
   case="the user's cinder was saved, and there is another one now"; home_with end3; rm -rf "$d/app"; printf 'mine\n' >"$d/backup/bin/cinder"; printf 'newer\n' >"$h/.local/bin/cinder"
   uninstall "$script"; [ "$(cat "$h/.local/bin/cinder" "$d/backup/bin/cinder" | tr '\n' ' ')" = "newer mine " ]; ok $? "$case: both stay"; says "Your own cinder command is still in"
   case="a file of the user's in app.kept"; home_with kept; rm -rf "$d/app"; mkdir "$d/app.kept"; echo mine >"$d/app.kept/notes"
   uninstall "$script"; [ "$(cat "$d/app.kept/notes")" = mine ]; ok $? "$case: it stays"; says "app.kept/notes"
   case="the app deleted by hand"; home_with hand; rm -rf "$d/app"; launcher; echo '{}' >"$d/linux.json"
   mkdir -p "$h/.local/share/applications"; echo 'X-Cinder=true' >"$h/.local/share/applications/com.discord.libdiscord.desktop"
   uninstall "$script"; [ $? != 0 ] && [ -f "$h/.local/bin/cinder" ] && [ -f "$d/linux.json" ] && [ -f "$d/install.sh" ]; ok $? "$case: it says what to do, and nothing goes"

   case="nothing wrong"; home_with fine; uninstall "$script"
   [ "$(sed -n 2p "$cmd")" = "# the user's own" ] && [ ! -e "$d/installer-undo" ] && [ ! -e "$d/install.sh" ]; ok $? "$case: back, and the script is gone"
fi

# macOS: Cinder.app's own uninstall does the restoring (CinderInstaller.swift, mac_takeover.py). When it
# fails, or the app is gone with things still to give back, the step fails and nothing after it runs.
sed '$d' "$script" >"$tmp/lib.sh"
mac() {   # HOME: mac_uninstall alone, with the app that is (or is not) there
   sh -c '. "$1"; os=macos home=$2 state_dir="$2/Library/Application Support/Cinder" purge=1 dry_run= verbose= log=$3; mac_uninstall' \
      sh "$tmp/lib.sh" "$1" "$tmp/log" >"$tmp/out" 2>&1
}
h=$tmp/mac; s="$h/Library/Application Support/Cinder"; ui=$h/Applications/Cinder.app/Contents/MacOS/CinderUI
mkdir -p "$s" "$(dirname "$ui")"
printf '#!/bin/sh\necho "Cinder is still installed: ..."\nexit 1\n' >"$ui"; chmod +x "$ui"
case="macOS, the app could not restore"; mac "$h"; [ $? != 0 ]; ok $? "$case: the uninstall stops"; says "Cinder is still installed"
rm "$ui"; printf '{\n  "enabled": false,\n  "url_prev": null\n}' >"$s/takeover.json"
case="macOS, the app is gone"; mac "$h"; [ $? != 0 ] && [ -f "$s/takeover.json" ]; ok $? "$case: the uninstall stops, the record stays"; says "Install Cinder again"
printf '{\n  "enabled": false\n}' >"$s/takeover.json"
case="macOS, nothing left to give back"; mac "$h"; ok $? "$case: it goes on"
for how in '{"enabled": fal' ''; do
   printf '%s' "$how" >"$s/takeover.json"
   case="macOS, the app is gone and the record is cut off ($how)"; mac "$h"; [ $? != 0 ]; ok $? "$case: the uninstall stops"
done
rm "$s/takeover.json"; case="macOS, no record and nothing taken"; mac "$h"; ok $? "$case: it goes on"
mkdir -p "$h/Library/LaunchAgents"; printf '<string>%s/Applications/Cinder.app</string>\n' "$h" >"$h/Library/LaunchAgents/com.discord.launcher.stable.plist"
case="macOS, no record but the login item opens Cinder"; mac "$h"; [ $? != 0 ]; ok $? "$case: the uninstall stops"
# The installer's own files there, also those a run left that was cut short; names close to them are somebody's.
left() { sh -c '. "$1"; os=macos home=$2 state_dir=$2/leftovers work=$3 purge= dry_run= verbose= log=$3/log; remove_installer_files' sh "$tmp/lib.sh" "$h" "$tmp/leftwork" >"$tmp/out" 2>&1; }
s=$h/leftovers; mkdir -p "$s/app" "$s/install.sh.new" "$tmp/leftwork"
for f in install.conf install.conf.new install.conf.tmp .install.conf.aB3xY9 install.sh install.sh.tmp .install.sh.aB3xY9 installer-undo.new; do echo x >"$s/$f"; done
for f in install.conf.bak install.conf.new.bak install.sh.mine install.sh.tmp.mine installer-undo.mine .install.sh.my-own .install.conf.mine; do echo mine >"$s/$f"; done
case="macOS, the installer's own files"; left; ok $? "$case: the step works"
[ "$(LC_ALL=C; cd "$s" && echo .i* *)" = ".install.conf.mine .install.sh.my-own app install.conf.bak install.conf.new.bak install.sh.mine install.sh.new install.sh.tmp.mine installer-undo.mine" ]; ok $? "$case: they are gone, what is somebody's stays"
: >"$tmp/leftwork/undo.failed"; for f in install.conf install.conf.tmp install.sh install.sh.tmp; do echo x >"$s/$f"; done
case="something could not be put back"; left
[ -f "$s/install.conf" ] && [ -f "$s/install.sh" ] && [ ! -e "$s/install.conf.tmp" ] && [ ! -e "$s/install.sh.tmp" ]; ok $? "$case: what a second try needs stays"
own_home_end || fail=$((fail + 1))
echo "$fail failed"
[ "$fail" = 0 ]
