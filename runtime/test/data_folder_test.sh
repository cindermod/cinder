#!/bin/sh
# Builds test/data_folder_test.cpp with platform/linux/os.cpp and runs it with a fake xdg-open (Linux
# only). The buttons themselves (ui/native_page.cpp, ui/themes.cpp) can't be built alone: that they
# still ask data_folder() is read off their source.
set -e
cd "$(dirname "$0")/.."
. test/sanitize.inc
dir=$(mktemp -d "${TMPDIR:-/tmp}/cinder-data-folder-test.XXXXXX")
trap 'rm -rf "$dir"' EXIT
# shellcheck disable=SC2086
${CXX:-g++} -O1 -std=c++20 -w $SAN_FLAGS -I. -Iplatform/linux/include test/data_folder_test.cpp \
    platform/linux/os.cpp platform/linux/links.cpp platform/linux/win32.cpp -ldl -pthread -o "$dir/test"
printf '#!/bin/sh\nif [ -d "$1" ]; then k=folder; else k=missing; fi\necho "$k $1" > "%s/opened.tmp"\nmv "%s/opened.tmp" "%s/opened"\n' \
    "$dir" "$dir" "$dir" > "$dir/xdg-open"
chmod +x "$dir/xdg-open"
PATH="$dir:$PATH" "$dir/test" "$dir"
grep -q 'data_folder(dir, L"userplugins")' ui/native_page.cpp || { echo "FAIL Open Plugins Folder doesn't use data_folder"; exit 1; }
grep -q 'data_folder(base, L"themes")' ui/themes.cpp || { echo "FAIL themes_dir doesn't use data_folder"; exit 1; }
