"""What the Windows installer says when Discord's new app is not there: the words, and the one address its button opens."""
import os
import re
import shutil
import subprocess

import pytest

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PAGE = "https://cinder.inimi.dev/install"
CXX = "" if os.name == "nt" else shutil.which("g++") or shutil.which("clang++") or ""


def read(path):
    with open(os.path.join(REPO, path), encoding="utf-8") as f:
        return f.read()


WINDOW, WORDS = read("installer/installer.cpp"), read("installer/no_app.h")


def test_only_this_address():
    assert re.findall(r"\w+://[^\"\s]+", WORDS) == [PAGE]
    assert f'inline constexpr wchar_t kPage[] = L"{PAGE}";' in WORDS
    body = re.search(r"^void open_page\(\) \{\n(.*?)^\}", WINDOW, re.M | re.S)
    assert body and re.findall(r"ShellExecuteW\(([^)]*)\)", body[1]) == ['S.wnd, L"open", no_app::kPage, nullptr, nullptr, SW_SHOWNORMAL']
    assert re.findall(r"\bopen_page\(\)", WINDOW) == ["open_page()"] * 2
    assert "case kPage: open_page(); break;" in WINDOW


def test_the_window_uses_these_words():
    assert "desktop app was not found" not in WINDOW
    assert re.search(r"if \(install && S\.phoenix\.empty\(\)\) \{\n\s+S\.status = no_app::text\(kChannelSuffix\[S\.channel\]\);", WINDOW)
    assert "S.status == no_app::text(kChannelSuffix[S.channel])" in WINDOW
    assert "draw_button(g, dc, kPage, no_app::kOpen," in WINDOW


def test_the_page_has_that_answer():
    """The window names an answer on the page, and that answer leads to the way that also gets the app."""
    answer = re.search(r'choose \\"([^"\\]+)\\"', WORDS)
    assert answer
    have = read("website/components/HaveApp.tsx").replace("’", "'")
    label = re.search(r"<label htmlFor=\{no\}>\s*([^<]+?)\s*<small>([^<]*)</small>", have)
    assert label and label[1] == answer[1]
    assert "downloads the app" in label[2]
    assert '<HaveApp name="windows-method"' in read("website/app/install/page.tsx")


@pytest.mark.skipif(not CXX, reason="no g++ or clang++ here")
def test_what_it_says(tmp_path):
    main = tmp_path / "say.cpp"
    main.write_text('#include "no_app.h"\n#include <cstdio>\nint main() {\n'
                    '    for (auto c : {L"", L" PTB", L" Canary"}) {\n'
                    '        for (wchar_t w : no_app::text(c)) std::putchar((char)w);\n'
                    "        std::putchar('\\n');\n    }\n}\n", encoding="utf-8")
    subprocess.run([CXX, "-std=c++20", "-Wall", "-Wextra", "-Werror", "-I", os.path.join(REPO, "installer"), str(main), "-o", str(tmp_path / "say")],
                   check=True, timeout=120)
    said = subprocess.run([str(tmp_path / "say")], check=True, timeout=30, capture_output=True, text=True).stdout.splitlines()
    assert said == [f"Discord{c}'s new desktop app was not found. If you have it, open it once and restart this installer. "
                    "If not, open cinder.inimi.dev/install and choose \"No, or I'm not sure\" to get it together with Cinder."
                    for c in ("", " PTB", " Canary")]
