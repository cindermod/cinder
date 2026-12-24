"""Which addresses a Discord package may come from: install.ps1, install.sh, install/make_manifest.py,
tools/discord_manifests.py and tools/fetch_phoenix.py have to agree. The two scripts' own functions are cut out and
run with addresses as text; nothing is asked or downloaded.  python -m pytest tools/test_package_address.py"""
import hashlib
import json
import os
import re
import shlex
import shutil
import subprocess
import sys

import pytest

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path[:0] = [os.path.join(REPO, "install"), os.path.join(REPO, "tools")]
import discord_manifests as dm  # noqa: E402
import fetch_phoenix  # noqa: E402
import make_manifest  # noqa: E402
from test_discord_manifests import Web  # noqa: E402

PKG = "/distro/phoenix/stable/win/x64/2.0.101989/full.distro"
GOOD = ["https://stable.dl2.discordapp.net" + PKG, "https://ptb.dl2.discordapp.net/distro/phoenix/ptb/linux/x64/2.0.1/full.distro",
        "https://dl.discordapp.net" + PKG, "https://dl.discordapp.net/distro/phoenix/stable/win/x64/2.0.101989/from/2.0.101652"]
BAD = ["", "http://dl.discordapp.net" + PKG, "http://stable.dl2.discordapp.net" + PKG, "file:///distro/phoenix/x",
       "https://dl.discordapp.net.example.com" + PKG, "https://stable.dl2.discordapp.net.example.com" + PKG,
       "https://example.com/https://dl.discordapp.net" + PKG, "https://xdl.discordapp.net" + PKG, "https://x.dl.discordapp.net" + PKG,
       "https://dl2.discordapp.net" + PKG, "https://.dl2.discordapp.net" + PKG, "https://a.b.dl2.discordapp.net" + PKG,
       "https://media.discordapp.net" + PKG, "https://discordapp.net" + PKG, "https://dl-discordapp.net" + PKG,
       "https://dl.discordapp.net/attachments/1/2/full.distro", "https://dl.discordapp.net/distro/phoenixx/x",
       "https://dl.discordapp.net/x/distro/phoenix/x", "https://dl.discordapp.net/distro/phoenix/", "https://dl.discordapp.net",
       "https://dl.discordapp.net/distro/phoenix/../../attachments/x", "https://dl.discordapp.net/distro/phoenix/%2e%2e/x",
       "https://user:pass@dl.discordapp.net" + PKG, "https://dl.discordapp.net@example.com" + PKG,   # private-check: ok, a made-up address on example.com
       "https://example.com\\@dl.discordapp.net" + PKG, "https://dl.discordapp.net:443" + PKG, "https://dl.discordapp.net:8443" + PKG,
       "https://stable.dl2.discordapp.net:443" + PKG, "https://dl.discordapp.net" + PKG + "?x=1", "https://dl.discordapp.net" + PKG + "#x",
       "https://dl.discordapp.net" + PKG + "|x", "https://dl.discordapp.net" + PKG + " x", "https://dl.discordapp.net" + PKG + "\n",
       "https://st\u00e4ble.dl2.discordapp.net" + PKG, "https://dl.discordapp.net" + PKG + "\u00e9"]
WANT = [True] * len(GOOD) + [False] * len(BAD)


def starts(shell):
    try:                                                        # (pwsh from the Store is there and may not start)
        return subprocess.run([shell, "-NoProfile", "-Command", "exit 0"], capture_output=True, timeout=120).returncode == 0
    except OSError:
        return False


SHELLS = [s for s in ("powershell", "pwsh") if shutil.which(s) and starts(s)]


def wrong(got):
    """The addresses a rule got wrong."""
    assert len(got) == len(WANT), got
    return [u for u, is_, want in zip(GOOD + BAD, got, WANT) if is_ != want]


def source(name):
    with open(os.path.join(REPO, "install", name), encoding="utf-8", newline="") as f:
        return f.read().replace("\r\n", "\n")


def ps_function(name):
    return re.search(rf"^function {name}\b.*?^}}$", source("install.ps1"), re.S | re.M)[0]


def sh_function(name):
    return re.search(rf"^{name}\(\) {{.*?^}}$", source("install.sh"), re.S | re.M)[0]


def run_ps(shell, script, data):
    env = {**os.environ, "ADDRESSES": json.dumps(data)}
    r = subprocess.run([shell, "-NoProfile", "-NonInteractive", "-Command", "-"], input=script + "\n", env=env,
                       capture_output=True, text=True, timeout=120)
    assert r.returncode == 0 and not r.stderr.strip(), r.stderr
    return re.sub(r"\x1b\[\?1[hl]", "", r.stdout)     # (PowerShell on Linux switches the keypad on and off in between)


def run_sh(script):
    """On stdin: Git's sh on Windows changes some arguments."""
    r = subprocess.run([shutil.which("sh")], input=script.encode(), capture_output=True, timeout=120)
    r.stdout, r.stderr = r.stdout.decode(), r.stderr.decode()
    assert r.returncode == 0, r.stderr
    return r.stdout, r.stderr


def test_python():
    for rule in (lambda u: dm.allowed(u, dm.PACKAGE_URL), fetch_phoenix.allowed, lambda u: bool(make_manifest.DISCORD_URL_RE.fullmatch(u))):
        assert not wrong([rule(u) for u in GOOD + BAD])


@pytest.mark.parametrize("shell", SHELLS)
def test_install_ps1(shell):
    out = run_ps(shell, ps_function("Discord-UrlOk") + "\n\nforeach ($u in (ConvertFrom-Json $env:ADDRESSES)) { [string](Discord-UrlOk $u) }", GOOD + BAD)
    assert not wrong([x == "True" for x in out.split()])


def test_fetch_phoenix_other_server(tmp_path, monkeypatch, capsys):
    for url in GOOD[:3]:
        assert dm.allowed(fetch_phoenix.other_server(url), dm.PACKAGE_URL) and fetch_phoenix.other_server(url) != url
        assert fetch_phoenix.other_server(fetch_phoenix.other_server(url)) == url
    asked = []

    def one(url, *_):
        asked.append(url)
        if "dl2" in url:
            raise OSError("blocked")
    monkeypatch.setattr(fetch_phoenix, "download", one)
    fetch_phoenix.fetch(GOOD[0], "x", 1, "")
    assert asked == [GOOD[0], "https://dl.discordapp.net" + PKG] and "trying https://dl.discordapp.net/" in capsys.readouterr().err


@pytest.mark.skipif(not shutil.which("sh"), reason="no sh")
def test_install_sh():
    out, _ = run_sh(sh_function("discord_url_ok") + '\nset -- '
                    + " ".join(shlex.quote(u) for u in GOOD + BAD) + '\nfor u; do discord_url_ok "$u" && echo yes || echo no; done\n')
    assert not wrong([x == "yes" for x in out.split()])


def test_fetch_phoenix_redirects(tmp_path, monkeypatch):
    """It follows a redirect only to Discord's package servers, and stops after the size."""
    asked, to, real = [], [], dm.allowed

    def serve(h):
        asked.append(h.path)
        h.send_response(302 if h.path == "/" and to else 200)
        if h.path == "/" and to:
            h.send_header("Location", to[0])
        h.end_headers()
        h.wfile.write(b"x" * 5000)
    path = str(tmp_path / "x.distro")
    with Web(serve) as web:
        monkeypatch.setattr(dm, "allowed", lambda url, where: url == web.url or real(url, where))   # only the first request
        for bad in (web.url + "evil", "https://example.com" + PKG, "http://dl.discordapp.net" + PKG):
            to[:] = [bad]
            with pytest.raises(SystemExit, match="redirects to"):
                fetch_phoenix.download(web.url, path, 5000, "0" * 64)
        assert asked == ["/"] * 3 and not os.path.exists(path)
        to.clear()
        with pytest.raises(SystemExit, match="got 11 bytes"):
            fetch_phoenix.download(web.url, path, 10, "0" * 64)
        assert not os.path.exists(path)
        fetch_phoenix.download(web.url, path, 5000, hashlib.sha256(b"x" * 5000).hexdigest())
        assert os.path.getsize(path) == 5000


def answer(url):
    return {"full": {"host_version": [2, 0, 101989], "package_sha256": "a" * 64, "package_size": 5, "url": url}}


@pytest.mark.parametrize("shell", SHELLS)
def test_install_ps1_offers(shell):
    """The other server's address is no second offer, and an unknown one gets a line."""
    script = "\n\n".join([
        "$Verbose = $false; $Channel = 'stable'; $DiscordApi = 'x'",
        "$script:Arch = 'x86_64'; $script:OsArch = 'windows-x86_64'; $script:Side = 'stable'; $script:Release = '1.0.0'",
        "function Log([string]$Text) { }", "function Say([string]$Text) { [Console]::Out.WriteLine($Text) }",
        "function Supported([string]$Build) { return $true }", "function Get-Text([string]$Url) { return $script:Answer }",
        ps_function("Discord-UrlOk"), ps_function("Say-PassedOver"), ps_function("Phoenix-Offers"),
        "$in = ConvertFrom-Json $env:ADDRESSES; $script:Man = $in.man",
        "foreach ($a in $in.answers) { $script:Answer = $a; $o = @(Phoenix-Offers); [Console]::Out.WriteLine('offers ' + $o.Count) }"])
    man = {"discord": {"windows-x86_64": {"pin": "2.0.101989", "builds": {
        "2.0.101989": {"status": "partial", "url": GOOD[0], "sha256": "a" * 64, "size": 5}}}}}
    out = run_ps(shell, script, {"man": man, "answers": [json.dumps(answer(u)) for u in (GOOD[0], GOOD[2], BAD[4], "")]})
    lines = out.splitlines()
    assert [x for x in lines if x.startswith("offers")] == ["offers 1"] * 4 and out.count("Left out Discord's latest stable version") == 1, out


@pytest.mark.parametrize("shell", SHELLS)
def test_install_ps1_takes_no_package_of_another_channel(shell):
    """-Channel ptb: PTB's own package is offered. When Discord names a stable one, it is no offer and the install stops."""
    script = "\n\n".join([
        "$Verbose = $false; $Channel = 'ptb'; $DiscordApi = 'x'; $DownloadPhoenixAllowed = 1; $script:Phx = $null",
        "$script:Arch = 'x86_64'; $script:OsArch = 'windows-x86_64'; $script:Side = 'ptb'; $script:Release = '1.0.0'",
        "function Log([string]$Text) { }", "function Say([string]$Text) { }", "function Log-Or-Say([string]$Text) { }",
        "function Detail-Section([string]$Text) { }", "function Fail([string]$Text) { throw $Text }",
        "function Supported([string]$Build) { return $true }", "function Get-Text([string]$Url) { return $script:Answer }",
        "function Menu { throw 'it asks which one' }",
        ps_function("Discord-UrlOk"), ps_function("Say-PassedOver"), ps_function("Phoenix-Offers"), ps_function("Choose-Phoenix"),
        "$in = ConvertFrom-Json $env:ADDRESSES; $script:Man = $in.man",
        "foreach ($a in $in.answers) { $script:Answer = $a; $o = @(Phoenix-Offers); $w = $script:WrongAnswers -join ','; "
        "$e = 'none'; try { Choose-Phoenix } catch { $e = $_.Exception.Message }; [Console]::Out.WriteLine(\"$($o.Count)|$w|$e\") }"])
    own = "https://ptb.dl2.discordapp.net" + PKG.replace("/stable/", "/ptb/")
    out = run_ps(shell, script, {"man": {"discord": {}}, "answers": [json.dumps(answer(u)) for u in (own, GOOD[0], "https://ptb.dl2.discordapp.net" + PKG)]})
    stopped = "0|ptb|Discord's answer for its ptb channel names a package of another channel. Nothing was changed. Try again later."
    assert out.splitlines() == ["1||it asks which one", stopped, stopped], out


@pytest.mark.parametrize("shell", SHELLS)
def test_install_ps1_channel_stable_takes_its_latest(shell):
    """-Channel stable: Discord's latest, whether the release's list has it (as the pinned one or as another) or not. No answer:
    the pinned one when there is no app yet, else the app stays. An update never goes back to an older one."""
    script = "\n\n".join([
        "$Verbose = $false; $Channel = 'stable'; $DiscordApi = 'x'; $DownloadPhoenixAllowed = 1; $script:PhxVersion = $null",
        "$script:Arch = 'x86_64'; $script:OsArch = 'windows-x86_64'; $script:Side = 'stable'; $script:Release = '1.0.0'",
        "function Log([string]$Text) { }", "function Say([string]$Text) { }", "function Log-Or-Say([string]$Text) { }",
        "function Detail-Section([string]$Text) { }", "function Fail([string]$Text) { throw $Text }", "function Check-Dir { }",
        "function Supported([string]$Build) { return $true }", "function Compat([string]$Build) { return @{ status = 'unlisted' } }",
        "function Get-Text([string]$Url) { return $script:Answer }", "function Head-Size([string]$Url) { return 5 }",
        "function Menu([string]$Title, [int]$Default, [string[]]$Options) { return $Default }",
        ps_function("Discord-UrlOk"), ps_function("Say-PassedOver"), ps_function("Phoenix-Offers"), ps_function("Choose-Phoenix"),
        "$in = ConvertFrom-Json $env:ADDRESSES; $script:Man = $in.man",
        "foreach ($a in $in.answers) { foreach ($app in $null, 'C:\\app') { $script:Answer = $a; $script:Phx = $app; $script:PickPhx = $null; "
        "try { Choose-Phoenix; $e = [string]$script:PickPhx.Version } catch { $e = $_.Exception.Message }; [Console]::Out.WriteLine($e) } }",
        "$Update = $true; $script:PhxVersion = '2.0.102170'; $script:Phx = 'C:\\app'",
        "foreach ($a in $in.answers) { $script:Answer = $a; $script:PickPhx = $null; Choose-Phoenix; [Console]::Out.WriteLine('update ' + $script:PickPhx.Version) }"])

    def package(n):
        return GOOD[0].replace("2.0.101989", f"2.0.{n}")

    def latest(n):
        return json.dumps({"full": {"host_version": [2, 0, n], "package_sha256": "a" * 64, "package_size": 5, "url": package(n)}})
    man = {"discord": {"windows-x86_64": {"pin": "2.0.101989", "builds": {
        f"2.0.{n}": {"status": "partial", "url": package(n), "sha256": "a" * 64, "size": 5} for n in (101989, 102170)}}}}
    out = run_ps(shell, script, {"man": man, "answers": [latest(101989), latest(102170), latest(102300), json.dumps(answer(""))]})
    assert out.splitlines() == ["2.0.101989"] * 2 + ["2.0.102170"] * 2 + ["2.0.102300"] * 2 + ["2.0.101989", ""] + [
        "update ", "update 2.0.102170", "update 2.0.102300", "update "], out


@pytest.mark.skipif(not shutil.which("sh"), reason="no sh")
def test_install_sh_offers(tmp_path):
    work = tmp_path.as_posix()
    (tmp_path / "man").write_text("\t".join(["phoenix", "linux-x86_64", "2.0.101989", "5", "a" * 64, GOOD[0], "1"]) + "\n", newline="\n")
    functions = "\n".join(sh_function(n) for n in ("discord_url_ok", "passed_over", "url_channel", "own_channel", "phoenix_offers"))
    json_field = re.search(r"^json_field\(\) .*$", source("install.sh"), re.M)[0]
    script = f"""{functions}
{json_field}
warn() {{ echo "$*" >&2; }}
vlog() {{ :; }}
supported() {{ cp_status=partial; }}
fetch() {{ cat "$work/answer" >"$2"; }}
work={shlex.quote(work)}
man=$work/man log=$work/log os=linux arch=x86_64 osarch=linux-x86_64 channel=stable action=install release=1.0.0 DISCORD_API=x
phoenix_offers
wc -l <"$offers"
"""
    for url, said in ((GOOD[0], 0), (GOOD[2], 0), (BAD[4], 1), ("", 0)):
        (tmp_path / "answer").write_text(json.dumps(answer(url)), newline="\n")
        out, err = run_sh(script)
        assert out.strip() == "1" and err.count("Left out Discord's latest stable version") == said, (url, out, err)
