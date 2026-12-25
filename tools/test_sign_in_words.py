"""That Discord will ask people to sign in: both Windows installers say it before the first install, in the same words and only when
it is true. install.ps1's functions are taken out of the script and run in a new temporary folder; nothing is installed.
"""
import itertools
import os
import re
import shutil
import subprocess

import pytest

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def read(path):
    with open(os.path.join(REPO, path), encoding="utf-8") as f:
        return f.read()


PS1, STATE, WINDOW = read("install/install.ps1"), read("installer/sign_in.h"), read("installer/installer.cpp")
ONCE = "Discord will ask you to sign in once. Cinder uses its own copy of Discord, and that copy can't see your login."
REGULAR = " Your regular Discord stays signed in."
SHELLS = [p for p in (shutil.which("pwsh"), shutil.which("powershell")) if p] if os.name == "nt" else []


def part(pattern, text=PS1):
    m = re.search(pattern, text, re.M | re.S)
    assert m, pattern
    return m[0]


def test_the_same_words_and_folders():
    assert f'kOnce[] = L"{ONCE}";' in STATE and f'kRegular[] = L"{REGULAR}";' in STATE
    assert f'$SignInOnce = "{ONCE}"' in PS1 and f"$SignInRegular = '{REGULAR}'" in PS1
    window = re.findall(r'L"(\w+)"', part(r"kCopyData\[kChannels\] = \{[^}]*\}", WINDOW))
    assert window == re.findall(r"= '(\w+)'", part(r"^function Copy-Used \{\n    \$name = @\{[^}]*\}"))
    assert len(window) == 3


def test_the_same_rule():
    """The window's is so short that it is read here."""
    assert "if (installed || used) return L\"\";\n    return regular ? std::wstring(kOnce) + kRegular : std::wstring(kOnce);" in STATE
    assert "if ($Installed -or $Used) { return '' }" in part(r"^function SignIn-Note\b.*?^\}$")


@pytest.mark.skipif(os.name != "nt", reason="Windows only")
@pytest.mark.parametrize("shell", SHELLS)
def test_ps1(tmp_path, shell):
    code = ["$ErrorActionPreference = 'Stop'; Set-StrictMode -Version 2", *(part(rf"^\${n} = [^\n]*$") for n in ("SignInOnce", "SignInRegular")),
            "function Raw-Path($p) { $p }", *(part(rf"^function {n}\b.*?^\}}$") for n in ("SignIn-Note", "Is-There", "Copy-Used"))]
    want = []
    for installed, used, regular in itertools.product((False, True), repeat=3):
        code.append(f"[Console]::Out.WriteLine('[' + (SignIn-Note ${installed} ${used} ${regular}) + ']')")
        want.append("[" + ("" if installed or used else ONCE + (REGULAR if regular else "")) + "]")
    for side, name in (("stable", "DiscordPhoenix"), ("ptb", "DiscordPhoenixPTB"), ("canary", "DiscordPhoenixCanary")):
        for there in ("", "Local", "Roaming"):
            home = tmp_path / f"{side}{there}"
            for d in ("Local", "Roaming"):
                (home / d).mkdir(parents=True)
            if there:
                (home / there / name).mkdir()
            code.append(f"$script:Side = '{side}'; $script:LocalAppData = '{home}\\Local'; $script:RoamingAppData = '{home}\\Roaming'; [Console]::Out.WriteLine((Copy-Used))")
            want.append(str(bool(there)))
    path = tmp_path / "run.ps1"
    path.write_text("\n".join(code), encoding="utf-8")
    try:
        r = subprocess.run([shell, "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", str(path)], cwd=tmp_path, capture_output=True, text=True,
                           encoding="utf-8", errors="replace", timeout=120, stdin=subprocess.DEVNULL, creationflags=0x08000000)
    except PermissionError:   # the Store's pwsh can't be started from everywhere
        pytest.skip("Windows doesn't start " + os.path.basename(shell) + " from here")
    assert r.returncode == 0 and not r.stderr, r.stderr
    assert r.stdout.splitlines() == want
