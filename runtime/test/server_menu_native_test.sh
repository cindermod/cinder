#!/bin/sh
# Whether the menus of a server and of an emoji take plugin items, ui/nav_menus.cpp (test/server_menu_native_test.cpp), without
# Phoenix. Run from runtime/: sh test/server_menu_native_test.sh   (Linux)
set -e
cd "$(dirname "$0")/.."
out=${TMPDIR:-/tmp}/cinder-server-menu-test.$$
. test/sanitize.inc
${CXX:-c++} -std=c++20 -O1 -g -Wall $SAN_FLAGS -I. -Iplatform/linux/include -Ithird_party/json -Ithird_party/minhook/include \
  test/server_menu_native_test.cpp ui/nav_menus.cpp platform/linux/win32.cpp -pthread -o "$out"
rc=0
for how in all hook size menu_guild_build menu_guild_finish menu_guild_click menu_guild_item_new menu_guild_items_grow \
  menu_emoji_records_build menu_emoji_records_click menu_emoji_records_click_2; do "$out" $how || rc=1; done
rm -f "$out"
exit $rc
