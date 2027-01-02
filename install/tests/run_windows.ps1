# Dry runs of install.ps1 in their own console windows (so the live step list draws as it does for
# a person), each screen saved to a text file. Needs the fixtures from make_fixtures.py.
#   pwsh -File install/tests/run_windows.ps1 -Fixtures <OUT of make_fixtures.py> [-Shell powershell.exe] [-Out DIR] [-Quiet]
# The screens, logs and homes go into a new folder run-<random> in the fixtures or in -Out (a new or
# empty folder). Nothing is deleted: any folder may be named here by mistake.
# -Only: just these runs, and no look at what they show.
# -Quiet (GitHub, whose logs are public): one line per run, and of the checks only the wrong ones.
# A run with a wrong check also shows all it said: its screen and its log, cleaned as install.ps1 does it.
param([Parameter(Mandatory)][string]$Fixtures, [string]$Shell = 'pwsh', [string]$Out, [switch]$Quiet, [string[]]$Only)
foreach ($f in 'scan-detail.txt', 'release', 'fixtures', 'home-windows') {
    if (-not (Test-Path -LiteralPath (Join-Path $Fixtures $f))) { "$Fixtures is not a folder make_fixtures.py filled (it has no $f)"; exit 2 }
}
if (-not $Out) { $Out = $Fixtures }
elseif (Test-Path -LiteralPath $Out) {
    if (-not (Test-Path -LiteralPath $Out -PathType Container)) { "$Out is not a folder. Name a new or an empty one."; exit 2 }
    if (Get-ChildItem -LiteralPath $Out -Force | Select-Object -First 1) { "$Out is not empty. Name a new or an empty folder."; exit 2 }
}
$Out = Join-Path $Out ('run-' + [Guid]::NewGuid().ToString('N').Substring(0, 8))
New-Item -ItemType Directory -Path $Out -ErrorAction Stop | Out-Null   # (no -Force: it must not be there yet)
if (-not $Quiet) { "screens and logs in $Out" }
$right = 0
function Write-Right([string]$Text) { $script:right++; if (-not $Quiet) { $Text } }
$script = Join-Path $PSScriptRoot '..\install.ps1' | Resolve-Path
$env:CINDER_BASE_URL = Join-Path $Fixtures 'release'
$env:CINDER_FIXTURES = Join-Path $Fixtures 'fixtures'
$env:CINDER_TEST_ARCH = 'AMD64'   # the made-up release and Discords are x64: on an ARM64 PC install.ps1 would only say that there is no release for it
$env:CINDER_TEST_SCAN = Join-Path $Fixtures 'scan-detail.txt'   # the scan's records, replayed in First-Build
# (-Channel asks which build, with -Update and -Repair too: nobody answers here, so those runs have -Yes)
$runs = [ordered]@{
    'win-replace'      = @('-Yes', '-TestHome', (Join-Path $Fixtures 'home-windows'))
    'win-alongside'    = @('-Yes', '-Mode', 'Alongside', '-TestHome', (Join-Path $Fixtures 'home-windows'))
    'win-no-phoenix'   = @('-Yes', '-TestHome', (Join-Path $Fixtures 'home-windows-empty'))
    'win-empty-answer' = @('-Yes', '-TestHome', (Join-Path $Fixtures 'home-windows-empty'))   # Discord names no PTB or canary build
    'win-desktop'      = @('-Yes', '-Desktop', '-TestHome', (Join-Path $Fixtures 'home-windows'))
    'win-update'       = @('-Update', '-TestHome', (Join-Path $Fixtures 'home-windows-installed'))
    'win-shortcuts'    = @('-OnlyShortcuts', '-Mode', 'Replace', '-TestHome', (Join-Path $Fixtures 'home-windows-installed'))   # (CinderInstaller.exe runs this)
    'win-repair-mode'  = @('-Repair', '-Mode', 'Alongside', '-TestHome', (Join-Path $Fixtures 'home-windows-installed'))
    'win-check-update' = @('-CheckUpdate', '-Yes', '-TestHome', (Join-Path $Fixtures 'home-windows-installed'))
    'win-uninstall'    = @('-Uninstall', '-Yes', '-TestHome', (Join-Path $Fixtures 'home-windows-installed'))
    'win-gui'          = @('-Yes', '-Detailed', '-TestHome', (Join-Path $Fixtures 'home-windows-gui'))   # installed by CinderInstaller.exe
    # the detail on screen (facts, plan, the scan's ids) with the live step list kept
    'win-detailed'     = @('-Yes', '-Detailed', '-TestHome', (Join-Path $Fixtures 'home-windows-empty'))
    # a required function missing: one plain line that says so
    'win-required'     = @('-Yes', '-TestHome', (Join-Path $Fixtures 'home-windows'))
    # what a scan found before is used again: no scan, so the step still says how long it takes
    'win-reused'       = @('-Yes', '-TestHome', (Join-Path $Fixtures 'home-windows'))
    # the scan replayed slowly, the screen saved mid-scan: the live list and the "Locating" line
    'win-live'         = @('-Yes', '-TestHome', (Join-Path $Fixtures 'home-windows'))
    # the code a real run takes: downloads through the web path (CINDER_TEST_WEB), shortcuts
    # written for real inside a copy of home-windows (CINDER_TEST_LNK)
    'win-web'          = @('-Yes', '-TestHome', (Join-Path $Fixtures 'home-windows-empty'))
    'win-lnk'          = @('-Yes', '-TestHome', (Join-Path $Out 'home-windows-lnk'))
    # a stock Windows PowerShell 5.1 (no BrotliStream, pwsh, brotli or node): the release's
    # Cinder.exe (the fixtures' stub) unpacks Discord's package, on install and on -CheckUpdate
    'win-no-decoder'   = @('-Yes', '-TestHome', (Join-Path $Fixtures 'home-windows-empty'))
    'win-cu-no-decoder' = @('-CheckUpdate', '-Yes', '-TestHome', (Join-Path $Fixtures 'home-windows-installed'))
    # a pwsh that is on the PATH and doesn't start: something else unpacks Discord's package
    'win-bad-pwsh'     = @('-Yes', '-TestHome', (Join-Path $Fixtures 'home-windows-empty'))
    # Discord's own Phoenix at a build with compat gate: true (no "can't change that" there)
    'win-gate'         = @('-Yes', '-TestHome', (Join-Path $Out 'home-windows-gate'))
    # the "No Access" choice: named here, remembered from the last install (a repair asks nothing), and
    # made in CinderInstaller.exe's window (launcher.json alone)
    'win-gate-leave'   = @('-Yes', '-Gate', 'Leave', '-TestHome', (Join-Path $Out 'home-windows-gate'))
    'win-gate-no'      = @('-Yes', '-TestHome', (Join-Path $Out 'home-windows-gate-no'))   # compat gate: false
    'win-gate-kept'    = @('-Repair', '-TestHome', (Join-Path $Out 'home-windows-left'))
    'win-gate-window'  = @('-Yes', '-TestHome', (Join-Path $Out 'home-windows-window'))
    # Cinder's Phoenix older than the pinned one: -Repair keeps it, -Update downloads the pinned one
    'win-repair-keep'  = @('-Repair', '-TestHome', (Join-Path $Out 'home-windows-old'))
    'win-update-old'   = @('-Update', '-TestHome', (Join-Path $Out 'home-windows-old'))
    # a canary app, and a separate PTB Cinder, older than stable's pinned build: -Update doesn't move them
    # to it; -CheckUpdate takes the newer build of their own channel once a release supports it
    'win-update-canary' = @('-Update', '-TestHome', (Join-Path $Out 'home-windows-canary'))
    'win-update-ptb'   = @('-Update', '-Channel', 'ptb', '-TestHome', (Join-Path $Out 'home-windows-ptb'))
    'win-check-canary' = @('-CheckUpdate', '-Yes', '-TestHome', (Join-Path $Out 'home-windows-canary-new'))
    'win-check-ptb'    = @('-CheckUpdate', '-Yes', '-Channel', 'ptb', '-TestHome', (Join-Path $Out 'home-windows-ptb-new'))
    # the canary app is gone: that channel again when a release supports its build, else a message; never stable
    'win-update-gone'  = @('-Update', '-TestHome', (Join-Path $Out 'home-windows-gone'))
    'win-repair-gone'  = @('-Repair', '-TestHome', (Join-Path $Out 'home-windows-gone'))
    'win-gone-silent'  = @('-Update', '-TestHome', (Join-Path $Out 'home-windows-gone'))   # Discord names no canary build
    'win-gone-again'   = @('-Update', '-TestHome', (Join-Path $Out 'home-windows-gone'))
    'win-gone-stable'  = @('-Update', '-Yes', '-Channel', 'stable', '-TestHome', (Join-Path $Out 'home-windows-gone'))
    # the same with Discord's own app there: not that one unasked, unless the user changed to it
    'win-update-gone-own' = @('-Update', '-TestHome', (Join-Path $Out 'home-windows-gone-own'))
    'win-repair-gone-own' = @('-Repair', '-TestHome', (Join-Path $Out 'home-windows-gone-own'))
    'win-repair-moved' = @('-Repair', '-TestHome', (Join-Path $Out 'home-windows-moved'))
    # Discord answers with another channel's package: never taken. An installed build newer than Discord's latest stays.
    'win-wrong-ptb'    = @('-Yes', '-Channel', 'ptb', '-TestHome', (Join-Path $Fixtures 'home-windows-empty'))
    'win-wrong-gone'   = @('-Repair', '-TestHome', (Join-Path $Out 'home-windows-gone'))
    'win-repair-newer' = @('-Repair', '-Yes', '-Channel', 'stable', '-TestHome', (Join-Path $Out 'home-windows-newer'))
    'win-newer'        = @('-Yes', '-Channel', 'stable', '-TestHome', (Join-Path $Out 'home-windows-newer'))
    # -Channel: that channel's build, also with -Yes; -Repair with no Phoenix says it downloads one
    'win-channel'      = @('-Yes', '-Channel', 'ptb', '-TestHome', (Join-Path $Fixtures 'home-windows-empty'))
    'win-repair-empty' = @('-Repair', '-TestHome', (Join-Path $Fixtures 'home-windows-empty'))
    # -Purge with the Discord Cinder downloaded kept: recorded with a backslash at the end, and in a folder of its own
    'win-purge'        = @('-Uninstall', '-Purge', '-Yes', '-TestHome', (Join-Path $Out 'home-windows-purge'))
    'win-purge-in'     = @('-Uninstall', '-Purge', '-Yes', '-TestHome', (Join-Path $Out 'home-windows-purge-in'))
    # -Dir in Cinder's own folder: refused, and with nobody to ask the normal place is used; elsewhere it is taken
    'win-dir-own'      = @('-Yes', '-Dir', (Join-Path $Fixtures 'home-windows-empty\AppData\Local\Cinder\app\discord'), '-TestHome', (Join-Path $Fixtures 'home-windows-empty'))
    'win-dir-else'     = @('-Yes', '-Dir', (Join-Path $Out 'my discord'), '-TestHome', (Join-Path $Fixtures 'home-windows-empty'))
    # a patch map named in CINDER_MAP_URL: the log says it is used if it verifies, else the scan
    'win-map'          = @('-Yes', '-TestHome', (Join-Path $Fixtures 'home-windows'))
    # killed between Put-App's two renames: app\ is missing, the old Cinder is app.old; it goes back
    # (for real, inside a copy: CINDER_TEST_LNK) before the installed version is read
    'win-swap-cut'     = @('-Update', '-TestHome', (Join-Path $Out 'home-windows-swapcut'))
}
$wantExit = @{ 'win-update-gone' = 1; 'win-repair-gone' = 1; 'win-update-gone-own' = 1; 'win-repair-gone-own' = 1; 'win-wrong-ptb' = 1; 'win-wrong-gone' = 1; 'win-gone-silent' = 1 }   # the others: 0
if (-not $PSBoundParameters.ContainsKey('Shell')) {
    # a pwsh from the Store can be on the PATH and still be refused (access denied) or hang; install.ps1 has to work in 5.1 anyway
    $starts = $false
    try {
        $p = Start-Process $Shell -ArgumentList '-NoProfile', '-NonInteractive', '-Command', '"exit 7"' -NoNewWindow -PassThru -ErrorAction Stop
        $null = $p.Handle
        if ($p.WaitForExit(60000)) { $starts = $p.ExitCode -eq 7 } else { $p.Kill() }
    } catch { }
    if (-not $starts) { "$Shell doesn't start here: these runs use Windows PowerShell"; $Shell = 'powershell.exe' }
}
$shellName = Split-Path -Leaf $Shell
$shellExe = (Get-Command $Shell -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source   # (win-bad-pwsh puts another pwsh before it)
$badPwsh = Join-Path $Out 'bad-pwsh'
New-Item -ItemType Directory -Path $badPwsh | Out-Null
Set-Content -LiteralPath (Join-Path $badPwsh 'pwsh.exe') -Value 'not a program'
$runEnv = @{ 'win-web' = @{ CINDER_TEST_WEB = '1' }; 'win-lnk' = @{ CINDER_TEST_LNK = '1' }
    'win-no-decoder' = @{ CINDER_TEST_NO_DECODER = '1' }; 'win-cu-no-decoder' = @{ CINDER_TEST_NO_DECODER = '1' }
    'win-required' = @{ CINDER_TEST_SCAN = (Join-Path $Fixtures 'scan-detail-required.txt') }
    'win-reused' = @{ CINDER_TEST_SCAN = (Join-Path $Fixtures 'scan-detail-reused.txt') }
    'win-map' = @{ CINDER_MAP_URL = (Join-Path $Fixtures 'fixtures\patch-map.json') }
    'win-swap-cut' = @{ CINDER_TEST_LNK = '1' }
    'win-check-canary' = @{ CINDER_BASE_URL = (Join-Path $Out 'release-latest') }
    'win-gone-again' = @{ CINDER_BASE_URL = (Join-Path $Out 'release-latest') }
    'win-wrong-ptb' = @{ CINDER_FIXTURES = (Join-Path $Out 'fixtures-wrong') }
    'win-wrong-gone' = @{ CINDER_FIXTURES = (Join-Path $Out 'fixtures-wrong') }
    'win-gone-silent' = @{ CINDER_FIXTURES = (Join-Path $Out 'fixtures-silent') }
    'win-check-ptb' = @{ CINDER_BASE_URL = (Join-Path $Out 'release-latest') }
    'win-empty-answer' = @{ CINDER_FIXTURES = (Join-Path $Out 'fixtures-empty') }
    'win-bad-pwsh' = @{ PATH = "$badPwsh;$env:PATH" }
    'win-live' = @{ CINDER_TEST_SLOW = '1'; CINDER_TEST_SCREEN_MID = (Join-Path $Out "win-live.$shellName.mid.txt") } }
# win-lnk's home: home-windows with its Discord shortcuts pointing at the copy's Discord
$lnkHome = Join-Path $Out 'home-windows-lnk'
Copy-Item -LiteralPath (Join-Path $Fixtures 'home-windows') $lnkHome -Recurse
$stockExe = Join-Path $lnkHome 'AppData\Local\Discord\Discord.exe'
$progs = Join-Path $lnkHome 'AppData\Roaming\Microsoft\Windows\Start Menu\Programs'
$wsh = New-Object -ComObject WScript.Shell
foreach ($l in (Join-Path $progs 'Discord.lnk'), (Join-Path $progs 'Discord Inc\Discord.lnk'), (Join-Path $lnkHome 'Desktop\Discord.lnk')) {
    $s = $wsh.CreateShortcut($l); $s.TargetPath = $stockExe; $s.Save()
}
New-Item -ItemType Directory -Force -Path (Join-Path $Fixtures 'home-windows-empty\AppData\Local'), (Join-Path $Fixtures 'home-windows-empty\AppData\Roaming') | Out-Null
# win-empty-answer's answers: a stable install doesn't need the other channels'
$empty = Join-Path $Out 'fixtures-empty'
Copy-Item -LiteralPath (Join-Path $Fixtures 'fixtures') $empty -Recurse
$emptied = 0
foreach ($f in Get-ChildItem -LiteralPath (Join-Path $empty 'api') -Filter '*.json') {
    if ([IO.File]::ReadAllText($f.FullName) -match '/distro/phoenix/(ptb|canary)/') { [IO.File]::WriteAllText($f.FullName, '{}'); $emptied++ }
}
if (-not $emptied) { "the fixtures have no answer for ptb or canary, so win-empty-answer shows nothing"; exit 2 }
# win-gate's home: home-windows with Discord's Phoenix at 2.0.101321, its shortcut pointing at the copy
$gateHome = Join-Path $Out 'home-windows-gate'
Copy-Item -LiteralPath (Join-Path $Fixtures 'home-windows') $gateHome -Recurse
$dd = Join-Path $gateHome 'AppData\Local\Discord'
Rename-Item -LiteralPath (Join-Path $dd 'phoenix-2.0.101652') 'phoenix-2.0.101321'
Set-Content -LiteralPath (Join-Path $dd 'install-state\phoenix.toml') -Value 'next = "2.0.101321"'
$s = $wsh.CreateShortcut((Join-Path $gateHome 'Desktop\Discord.lnk')); $s.TargetPath = Join-Path $dd 'Discord.exe'; $s.Save()
# win-gate-no's home: the same with 2.0.101680 (make_fixtures.py's SUPPORTED, gate: false)
$noHome = Join-Path $Out 'home-windows-gate-no'
Copy-Item -LiteralPath (Join-Path $Fixtures 'home-windows') $noHome -Recurse
$dd = Join-Path $noHome 'AppData\Local\Discord'
Rename-Item -LiteralPath (Join-Path $dd 'phoenix-2.0.101652') 'phoenix-2.0.101680'
Set-Content -LiteralPath (Join-Path $dd 'install-state\phoenix.toml') -Value 'next = "2.0.101680"'
# win-gate-window's home: the same as win-gate's, with the choice CinderInstaller.exe saved
$winHome = Join-Path $Out 'home-windows-window'
Copy-Item -LiteralPath $gateHome $winHome -Recurse
New-Item -ItemType Directory -Force -Path (Join-Path $winHome 'AppData\Local\Cinder') | Out-Null
Set-Content -LiteralPath (Join-Path $winHome 'AppData\Local\Cinder\launcher.json') -Value '{"app_access": false}'
# win-gate-kept's home: home-windows-installed, installed with -Gate Leave
$leftHome = Join-Path $Out 'home-windows-left'
Copy-Item -LiteralPath (Join-Path $Fixtures 'home-windows-installed') $leftHome -Recurse
$f = Join-Path $leftHome 'AppData\Local\Cinder\install.json'
[IO.File]::WriteAllText($f, [IO.File]::ReadAllText($f).Replace('"gate": "Open"', '"gate": "Leave"'))
# win-repair-keep's and win-update-old's home: home-windows-installed with Cinder's Phoenix at
# 2.0.101321 (older than the pinned 2.0.101652), its records pointing at the copy
$oldHome = Join-Path $Out 'home-windows-old'
Copy-Item -LiteralPath (Join-Path $Fixtures 'home-windows-installed') $oldHome -Recurse
$op = Join-Path $oldHome 'AppData\Local\Cinder\phoenix'
Rename-Item -LiteralPath (Join-Path $op 'phoenix-2.0.101652') 'phoenix-2.0.101321'
# (the fixtures' path as given and as Windows spells it: make_fixtures.py wrote one of them)
$froms = @((Join-Path $Fixtures 'home-windows-installed'), (Resolve-Path -LiteralPath (Join-Path $Fixtures 'home-windows-installed')).Path) |
    ForEach-Object { $_.Replace('/', '\').Replace('\', '\\') } | Select-Object -Unique
$to = (Resolve-Path -LiteralPath $oldHome).Path.Replace('\', '\\')
foreach ($j in 'install.json', 'launcher.json') {
    $f = Join-Path $oldHome "AppData\Local\Cinder\$j"
    if (-not (Test-Path -LiteralPath $f)) { continue }
    $t = [IO.File]::ReadAllText($f)
    foreach ($from in $froms) { $t = $t.Replace($from, $to) }
    [IO.File]::WriteAllText($f, $t.Replace('2.0.101652', '2.0.101321'))
}
# The homes with a canary app or a PTB Cinder: home-windows-old again, its app from that channel. In all but
# the first this release is installed already, so only Discord can be new. In the two -new ones the app is newer than
# stable's pinned build, so only their own channel has a newer one.
foreach ($h in @(@('canary', 'canary', ''), @('canary-new', 'canary', ''), @('gone', 'canary', ''), @('ptb', 'ptb', '\ptb'), @('ptb-new', 'ptb', '\ptb'))) {
    $v = if ($h[0] -like '*-new') { '2.0.101680' } else { '2.0.101321' }
    $to = Join-Path $Out "home-windows-$($h[0])"
    New-Item -ItemType Directory -Force -Path (Join-Path $to 'AppData\Local\Cinder'), (Join-Path $to 'AppData\Roaming') | Out-Null
    $cinder = Join-Path $to "AppData\Local\Cinder$($h[2])"
    New-Item -ItemType Directory -Force -Path $cinder | Out-Null
    Copy-Item -Path (Join-Path $oldHome 'AppData\Local\Cinder\*') $cinder -Recurse
    if ($v -ne '2.0.101321') { Rename-Item -LiteralPath (Join-Path $cinder 'phoenix\phoenix-2.0.101321') "phoenix-$v" }
    Set-Content -LiteralPath (Join-Path $cinder 'phoenix\.cinder-phoenix') -Value $v, $h[1]
    if ($h[0] -ne 'canary') { Set-Content -LiteralPath (Join-Path $cinder 'app\version.txt') -Value '0.9.0+fake' }
    foreach ($j in 'install.json', 'launcher.json') {
        $f = Join-Path $cinder $j
        $t = [IO.File]::ReadAllText($f).Replace((Join-Path $oldHome 'AppData\Local\Cinder').Replace('\', '\\'), $cinder.Replace('\', '\\'))
        [IO.File]::WriteAllText($f, $t.Replace('"channel": "stable"', "`"channel`": `"$($h[1])`"").Replace('2.0.101321', $v))
    }
}
Move-Item -LiteralPath (Join-Path $Out 'home-windows-gone\AppData\Local\Cinder\phoenix') (Join-Path $Out 'gone-phoenix')
# home-windows-gone again with Discord's own app (-gone-own), and as it is after the user changed to that app (-moved)
$goneHome = Join-Path $Out 'home-windows-gone'
foreach ($h in 'gone-own', 'moved') {
    $to = Join-Path $Out "home-windows-$h"
    Copy-Item -LiteralPath $goneHome $to -Recurse
    Copy-Item -LiteralPath (Join-Path $Fixtures 'home-windows\AppData\Local\Discord') (Join-Path $to 'AppData\Local\Discord') -Recurse
    foreach ($j in 'install.json', 'launcher.json') {
        $f = Join-Path $to "AppData\Local\Cinder\$j"
        $t = [IO.File]::ReadAllText($f).Replace("$goneHome\".Replace('\', '\\'), "$to\".Replace('\', '\\'))
        if ($h -eq 'moved' -and $j -eq 'launcher.json') { $c = $t | ConvertFrom-Json; $c.PSObject.Properties.Remove('source'); $t = $c | ConvertTo-Json }
        [IO.File]::WriteAllText($f, $t)
    }
}
# home-windows-old again, with an app newer than anything Discord offers
$newHome = Join-Path $Out 'home-windows-newer'
Copy-Item -LiteralPath $oldHome $newHome -Recurse
$np = Join-Path $newHome 'AppData\Local\Cinder\phoenix'
Rename-Item -LiteralPath (Join-Path $np 'phoenix-2.0.101321') 'phoenix-2.0.101900'
Set-Content -LiteralPath (Join-Path $np '.cinder-phoenix') -Value '2.0.101900', 'stable'
foreach ($j in 'install.json', 'launcher.json') {
    $f = Join-Path $newHome "AppData\Local\Cinder\$j"
    [IO.File]::WriteAllText($f, [IO.File]::ReadAllText($f).Replace($oldHome.Replace('\', '\\'), $newHome.Replace('\', '\\')).Replace('2.0.101321', '2.0.101900'))
}
# Discord's answers, with stable's package for every channel
$wrong = Join-Path $Out 'fixtures-wrong'
Copy-Item -LiteralPath (Join-Path $Fixtures 'fixtures') $wrong -Recurse
foreach ($f in Get-ChildItem -LiteralPath (Join-Path $wrong 'api') -Filter '*.json') {
    [IO.File]::WriteAllText($f.FullName, ([IO.File]::ReadAllText($f.FullName) -replace '(https://)(ptb|canary)(\.dl2\.discordapp\.net/distro/phoenix/)(ptb|canary)/', '${1}stable${3}stable/'))
}
# Discord's answers, without a package for canary
$silent = Join-Path $Out 'fixtures-silent'
Copy-Item -LiteralPath (Join-Path $Fixtures 'fixtures') $silent -Recurse
foreach ($f in Get-ChildItem -LiteralPath (Join-Path $silent 'api') -Filter '*.json') {
    if ([IO.File]::ReadAllText($f.FullName) -match '/distro/phoenix/canary/') { [IO.File]::WriteAllText($f.FullName, '{}') }
}
# the same release, but it supports the build Discord offers (2.0.101700)
$latest = Join-Path $Out 'release-latest'
Copy-Item -LiteralPath (Join-Path $Fixtures 'release') $latest -Recurse
$man = [IO.File]::ReadAllText((Join-Path $latest 'manifest.json')) | ConvertFrom-Json
foreach ($p in $man.discord.PSObject.Properties) {
    $p.Value.builds | Add-Member -NotePropertyName '2.0.101700' -NotePropertyValue ([pscustomobject]@{ status = 'ok'; cinder = '0.8.0'; gate = $false }) -Force
}
[IO.File]::WriteAllText((Join-Path $latest 'manifest.json'), ($man | ConvertTo-Json -Depth 20))
# win-purge's and win-purge-in's homes: home-windows-installed with some data, a folder "settings" (Cinder has only a file
# settings.json, so the folder is somebody else's) and the downloaded Discord
# recorded as Cinder\phoenix\ (with the backslash), or moved to Cinder\mine\phoenix
foreach ($h in 'home-windows-purge', 'home-windows-purge-in') {
    $c = Join-Path $Out "$h\AppData\Local\Cinder"
    Copy-Item -LiteralPath (Join-Path $Fixtures 'home-windows-installed') (Join-Path $Out $h) -Recurse
    New-Item -ItemType Directory -Path (Join-Path $c 'settings'), (Join-Path $c 'userplugins'), (Join-Path $c 'themes') | Out-Null
    Set-Content -LiteralPath (Join-Path $c 'settings.json') -Value '{}'
    $px = "$c\phoenix\"
    if ($h -eq 'home-windows-purge-in') {
        New-Item -ItemType Directory -Path (Join-Path $c 'mine') | Out-Null
        Move-Item -LiteralPath (Join-Path $c 'phoenix') (Join-Path $c 'mine\phoenix')
        $px = "$c\mine\phoenix"
    }
    $j = Get-Content -LiteralPath (Join-Path $c 'install.json') -Raw | ConvertFrom-Json
    $j.phoenix_owned = $px
    [IO.File]::WriteAllText((Join-Path $c 'install.json'), ($j | ConvertTo-Json -Depth 8))
}
# win-swap-cut's home: home-windows-installed with its app\ moved aside as app.old
$cutHome = Join-Path $Out 'home-windows-swapcut'
Copy-Item -LiteralPath (Join-Path $Fixtures 'home-windows-installed') $cutHome -Recurse
# The backup in this copy must belong to this copy's install.json too.
$cutRecord = Join-Path $cutHome 'AppData\Local\Cinder\install.json'
$t = [IO.File]::ReadAllText($cutRecord)
$to = (Resolve-Path -LiteralPath $cutHome).Path.Replace('\', '\\')
foreach ($from in $froms) { $t = $t.Replace($from, $to) }
[IO.File]::WriteAllText($cutRecord, $t)
Rename-Item -LiteralPath (Join-Path $cutHome 'AppData\Local\Cinder\app') 'app.old'
$fail = 0
$unknown = @($Only | Where-Object { $_ -and -not $runs.Contains($_) })
if ($unknown.Count) { "there is no run named $($unknown -join ', ')"; exit 2 }
$workFolders = Join-Path ([IO.Path]::GetTempPath()) 'cinder-install-*'
# A run that doesn't end: what it started, and the last lines of its log, cleaned as install.ps1 does it (Clean-Log)
$clean = [Management.Automation.Language.Parser]::ParseFile($script, [ref]$null, [ref]$null).Find({ $args[0] -is [Management.Automation.Language.FunctionDefinitionAst] -and $args[0].Name -eq 'Clean-Log' }, $true)
. ([scriptblock]::Create($clean.Extent.Text))
# A check that is wrong: what is wrong, and which run it was, so that its output is shown too ('': no run of this script).
$script:wrongRuns = @()
function Write-Wrong([string]$Name, [string]$What) {
    "{0,-18} {1}" -f $Name, $What
    $script:fail++
    if ($Name -and $script:wrongRuns -notcontains $Name) { $script:wrongRuns += $Name }
}
# All that a run said (each run once)
function Write-Output-Of([string]$Name) {
    foreach ($f in @('screen', "$Name.$shellName.screen.txt"), @('log', "$Name.$shellName.log")) {
        $path = Join-Path $Out $f[1]
        "  ---- $Name, its $($f[0])$(if (-not (Test-Path -LiteralPath $path)) { ': none' })"
        Get-Content -LiteralPath $path -Encoding UTF8 -ErrorAction SilentlyContinue | Where-Object { $_.Trim() } | ForEach-Object { "  | $(Clean-Log $_)" }
    }
    "  ---- the end of $Name"
}
function Write-WrongRuns { foreach ($n in $script:wrongRuns) { Write-Output-Of $n }; $script:wrongRuns = @() }
function Write-Hanging($P, [string[]]$Before) {
    Get-CimInstance Win32_Process -Filter "ParentProcessId=$($P.Id)" | ForEach-Object { "  | it started $($_.Name)" }
    foreach ($d in Get-Item -Path $workFolders | Where-Object { $_.FullName -notin $Before }) {
        Get-Content -LiteralPath (Join-Path $d.FullName 'install.log') -Tail 14 -ErrorAction SilentlyContinue | ForEach-Object { "  | $(Clean-Log $_)" }
    }
}
# A run whose process crashed (exit code 0xC0000005 and the like, not an answer of install.ps1).
function Test-Crash([int]$Code) { $Code -lt 0 -and ('{0:X8}' -f $Code) -match '^C' }
# Whether install.ps1 can't have been what crashed: .NET recorded the crash with what was running, no native call of
# install.ps1 is in any record, and the run had not made its folder yet. Anything else counts as install.ps1's.
function Test-ShellCrash([string[]]$Records, [int]$Folders) {
    [bool](-not $Folders -and ($Records -match 'CoreCLR Version|Framework Version') -and -not ($Records -match 'CinderInstall|CinderRemover'))
}
# What Windows wrote down about the crash of that process (it can take a few seconds)
function Get-CrashRecords([int]$Id, [datetime]$Since) {
    for ($i = 0; $i -lt 10; $i++) {
        $all = @(Get-WinEvent -FilterHashtable @{ LogName = 'Application'; ProviderName = 'Application Error', '.NET Runtime'; StartTime = $Since } -ErrorAction SilentlyContinue |
            Where-Object { $_.ProviderName -eq '.NET Runtime' -or $_.Message -match "(?i)\b0x0*$('{0:x}' -f $Id)\b" })   # (.NET's don't name the process)
        if ($all.ProviderName -contains '.NET Runtime') { break }
        Start-Sleep -Seconds 1
    }
    $all | ForEach-Object { $_.Message }
}
$again = @{}
$queue = New-Object Collections.Generic.Queue[string]
foreach ($name in $(if ($Only) { $Only } else { @($runs.Keys) })) { $queue.Enqueue($name) }
while ($queue.Count) {
    $name = $queue.Dequeue()
    $there = @(Get-Item -Path $workFolders | ForEach-Object FullName)
    $screen = Join-Path $Out "$name.$shellName.screen.txt"
    $env:CINDER_TEST_SCREEN = $screen
    $env:CINDER_TEST_LOG = Join-Path $Out "$name.$shellName.log"
    $extra = if ($runEnv.Contains($name)) { $runEnv[$name] } else { @{} }
    $before = @{}
    foreach ($k in $extra.Keys) { $before[$k] = [Environment]::GetEnvironmentVariable($k); Set-Item "env:$k" $extra[$k] }
    $argv = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', "`"$script`"", '-DryRun') + ($runs[$name] | ForEach-Object { if ($_ -match ' ') { "`"$_`"" } else { $_ } })
    # Windows' own PowerShell must not get PowerShell 7's module folders: it can't load those modules (no Get-FileHash). A person's doesn't
    $modules = $env:PSModulePath
    if ($shellName -like 'powershell*') { Remove-Item env:PSModulePath }
    $since = Get-Date
    $p = Start-Process $shellExe -ArgumentList $argv -PassThru -WindowStyle Minimized -ErrorAction Stop
    $env:PSModulePath = $modules
    # back to how it was (CINDER_TEST_SCAN is set for every run)
    foreach ($k in $extra.Keys) { if ($null -eq $before[$k]) { Remove-Item "env:$k" } else { Set-Item "env:$k" $before[$k] } }
    $null = $p.Handle
    # win-live replays the scan slowly on purpose (about 7 minutes on a busy Windows PowerShell 5.1)
    $limit = if ($name -eq 'win-live') { 600000 } else { 180000 }
    if (-not $p.WaitForExit($limit)) { Write-Hanging $p $there; $p.Kill(); "{0,-18} TIMED OUT" -f $name; $fail++; continue }
    "{0,-18} exit {1}{2}" -f $name, $p.ExitCode, $(if (-not $Quiet) { "  $screen" })
    if (Test-Crash $p.ExitCode) {
        $records = @(Get-CrashRecords $p.Id $since)
        $left = @(Get-Item -Path $workFolders | Where-Object { $_.FullName -notin $there })
        "  | the process crashed (0x{0:X8}). Windows' records of it: {1}, folders it had made: {2}" -f $p.ExitCode, $records.Count, $left.Count
        $records -split '\r?\n' | Where-Object { $_.Trim() } | Select-Object -First 40 | ForEach-Object { "  | $(Clean-Log $_)" }
        Write-Hanging $p $there   # the end of its log
        # $shellName itself crashed before install.ps1 did anything: once more, so that the tests say something about install.ps1
        if (-not $again[$name] -and (Test-ShellCrash $records $left.Count)) {
            $again[$name] = $true
            "::warning::$shellName crashed by itself before install.ps1 began ($name). That run is made once more."
            $first = New-Object Collections.Generic.Queue[string]
            $first.Enqueue($name)
            foreach ($n in $queue) { $first.Enqueue($n) }   # (now: a later run may need what this one leaves)
            $queue = $first
            continue
        }
    }
    # (shown now: a later run of the same name writes over it)
    if ($p.ExitCode -ne [int]$wantExit[$name]) { Write-Wrong $name "ended with $($p.ExitCode), not $([int]$wantExit[$name])"; Write-WrongRuns }
}
if ($Only) { exit $fail }
# Has NAME TEXT... / Lacks NAME TEXT...: the screen a person saw (FILE: another file of the run).
# Runs of spaces and line breaks count as one space: the checks hold however a paragraph wraps. The console breaks a long
# line in the middle of a word, so Has also takes the text without any spaces (Lacks doesn't: some texts end with one).
function Screen-Text([string]$Name, [string]$File = 'screen') {
    $f = Join-Path $Out $(if ($File -eq 'log') { "$Name.$shellName.log" } else { "$Name.$shellName.$File.txt" })
    if (Test-Path -LiteralPath $f) { return (Get-Content -LiteralPath $f -Raw) -replace '\s+', ' ' }
    return ''
}
function Has([string]$Name, [string[]]$Want, [string]$File = 'screen') {
    $t = Screen-Text $Name $File
    foreach ($w in $Want) {
        if ($t.Contains($w) -or $t.Replace(' ', '').Contains(($w -replace '\s+'))) { Write-Right ("{0,-18} has '{1}'" -f $Name, $w) } else { Write-Wrong $Name "$File LACKS '$w'" }
    }
}
function Lacks([string]$Name, [string[]]$Want, [string]$File = 'screen') {
    $t = Screen-Text $Name $File
    foreach ($w in $Want) {
        if (-not $t) { Write-Wrong $Name "has no $File"; return }
        if ($t.Contains($w)) { Write-Wrong $Name "$File HAS '$w'" } else { Write-Right ("{0,-18} lacks '{1}'" -f $Name, $w) }
    }
}
$total = [int]((Get-Content -LiteralPath (Join-Path $Fixtures 'scan-detail.txt') -TotalCount 1) -split "`t")[1]   # the fixtures' scan
$works = "Cinder works with this version of Discord (found $($total - 2) of $total functions)"
# Plain by default: the access gate said first, a short "Cinder will" list and one question, plain
# step titles, one line for the scan, a short end box. The rest is -Detailed (and in the log).
$noAccess = 'If yours isn''t one of them yet, Discord shows "No Access" after you log in.'
$cant = "On this version of Discord, Cinder can't change that."
Has 'win-uninstall' @('Settings, plugins and themes stay in %LOCALAPPDATA%\Cinder')
# ('-Up': in a window of 100 columns the box is too wide, and the command goes on in the next line)
Has 'win-replace' @('Good to know', 'can put your account at risk', $noAccess, 'Your regular Discord stays installed, and uninstalling Cinder gives it its shortcuts and links back.',
    'Cinder will', 'open whenever you open Discord or a Discord link',
    'Make Discord open with Cinder', 'Get Cinder ready for your Discord', $works, 'verified)',
    'Open Discord from the Start Menu or the desktop, as always.', 'install.ps1" -Up', 'To remove: Settings > Apps > Installed apps > Cinder',
    '(Windows 10: Settings > Apps > Apps & features > Cinder)')
Lacks 'win-replace' @('can get past', "can't change that")   # not known on this build: it tells you afterwards
# (a scan takes longer than 2 minutes, and its note says so)
Lacks 'win-replace' @('about 2 minutes')
Has 'win-reused' @('Get Cinder ready for your Discord (about 2 minutes)', "(found $total of $total functions)")
Lacks 'win-reused' @("doesn't know this Discord version")
# no regular Discord: the note ends with the "No Access" part, and Replace says only what it changes
Has 'win-no-phoenix' @($noAccess, "download Discord's new desktop app from Discord (", "Discord will ask you to sign in once.",
    "Download Discord's new app from Discord", "Set up Discord's new app", "Sign in once in Discord to finish setup.",
    'be in your Start Menu as "Discord", and open Discord links', 'Add Discord with Cinder to the Start Menu', 'Open Discord from the Start Menu.')
Lacks 'win-no-phoenix' @('regular Discord', 'open whenever you open Discord', 'as always', 'gives it', 'Make Discord open with Cinder')
Has 'win-alongside' @('Your regular Discord keeps working either way.', 'be its own app in your Start Menu', 'Add Cinder to the Start Menu',
    'Open "Cinder" from the Start Menu.')
Lacks 'win-alongside' @('Discord links')
Has 'win-desktop' @('-Desktop has no effect with -Mode Replace', 'Open Discord from the Start Menu or the desktop, as always.')
Has 'win-shortcuts' @('Make Discord open with Cinder')
Has 'win-shortcuts' @('would: set HKCU:\Software\Classes\discord\shell\open\command', '"url_handler":') 'log'
Lacks 'win-shortcuts' @('--build-only', 'Apps & Features entry', 'GET https://') 'log'
# A build with compat gate: false: it says so
Has 'win-gate-no' @($noAccess, $cant)
Lacks 'win-gate-no' @('should Cinder let you in')
# A build with compat gate: true: no "can't change that" (and no promise either); the Phoenix
# that is there is kept, nothing is downloaded
Has 'win-gate' @($noAccess, 'Your regular Discord stays installed')
Lacks 'win-gate' @("can't change that", 'get past', "Download Discord's new app", 'Phoenix', 'gate', 'Gate')
foreach ($name in 'win-gate-leave', 'win-gate-window') {
    Has $name @('Cinder leaves the "No Access" page as it is, as you chose.')
    Lacks $name @("can't change that", 'should Cinder let you in', 'Phoenix', 'gate', 'Gate')
}
Lacks 'win-gate' @('should Cinder let you in', 'as you chose')   # -Yes asks nothing and takes the default
# Nobody to ask: the Discord Cinder downloaded stays
Has 'win-uninstall' @('Keep it (default)')
Lacks 'win-uninstall' @("Remove the copy of Discord's app")
foreach ($t in @('win-purge', 'home-windows-purge', 'phoenix'), @('win-purge-in', 'home-windows-purge-in', 'mine')) {
    $c = Join-Path $Out "$($t[1])\AppData\Local\Cinder"
    $c = $c -replace '(?<=^[A-Z]:\\users\\)[^\\]+', '~'   # (as the log writes it)
    Has $t[0] @('Keep it (default)', 'Settings, plugins, themes and logs would be deleted.')
    Has $t[0] @("would: remove $c\settings.json ", "would: remove $c\userplugins ", "would: remove $c\themes ") 'log'
    Lacks $t[0] @("would: remove $c\settings ", "would: remove $c\$($t[2])") 'log'
}
Has 'win-purge' @("Discord's app stays: %LOCALAPPDATA%\Cinder\phoenix")
# A Phoenix that is there stays on -Repair; -Update moves Cinder's own to the pinned build
Lacks 'win-repair-keep' @("Download Discord's new app", 'Good to know', 'Cinder will')
Has 'win-update-old' @("Download Discord's new app from Discord", "Set up Discord's new app")
Lacks 'win-update' @("Download Discord's new app")
Has 'win-update-canary' @('Get Cinder ready for your Discord'); Lacks 'win-update-canary' @("Download Discord's new app")
Has 'win-update-ptb' @('Up to date'); Lacks 'win-update-ptb' @('Which Phoenix build?', "Download Discord's new app")
foreach ($name in 'win-update-gone', 'win-repair-gone', 'win-update-gone-own', 'win-repair-gone-own') {
    Has $name @('The Discord Canary app that Cinder downloaded is gone', 'Nothing was changed.', '-Channel canary', '-Channel stable')
    Lacks $name @("Download Discord's new app", 'Installing')
}
Has 'win-repair-moved' @('Get Cinder ready for your Discord'); Lacks 'win-repair-moved' @("Download Discord's new app", 'is gone')
Has 'win-wrong-ptb' @("Discord's answer for its ptb channel names a package of another channel. Nothing was changed.")
Has 'win-wrong-gone' @("Discord's answer for its canary channel names a package of another channel. Nothing was changed.")
foreach ($name in 'win-wrong-ptb', 'win-wrong-gone') { Lacks $name @("Download Discord's new app from Discord") }
foreach ($name in 'win-repair-newer', 'win-newer') {
    Has $name @('does not support Discord 2.0.101900 yet. It stays'); Lacks $name @("Download Discord's new app from Discord")
}
Has 'win-gone-silent' @('Discord gave no Canary build. Try again later.', '-Channel stable', 'Nothing was changed.')
Lacks 'win-gone-silent' @('does not support a current Canary build', "Download Discord's new app from Discord")
# (these runs can't answer, so they never see the menu -Detailed brings: the line itself is read)
if (-not [IO.File]::ReadAllText($script).Contains('if ($gone -and ($Update -or -not ($script:Detailed -and $script:Interactive)))')) {
    Write-Wrong '' '-Update -Detailed with a PTB or canary app that is gone could take a stable build'
}
foreach ($name in 'win-gone-again', 'win-gone-stable') { Has $name @("Download Discord's new app from Discord") }
foreach ($name in 'win-check-canary', 'win-check-ptb') { Has $name @("Download Discord's new app from Discord"); Lacks $name @('Up to date') }
Has 'win-empty-answer' @("download Discord's new desktop app from Discord (")
Lacks 'win-empty-answer' @("cannot be found on this object")
Has 'win-no-phoenix' @('Dry run: this downloads Cinder (', ") and Discord's app (", 'into a temporary folder,')
Has 'win-dir-own' @("in Cinder's own folder, where Cinder replaces and deletes files.", 'It goes to %LOCALAPPDATA%\Cinder\phoenix instead.')
Has 'win-dir-own' @('\AppData\Local\Cinder\phoenix and move the unpacked Phoenix to') 'log'
Lacks 'win-dir-else' @("Cinder's own folder", "can't tell")
Has 'win-dir-else' @('\my discord and move the unpacked Phoenix to') 'log'
Has 'win-bad-pwsh' @("Set up Discord's new app", 'Open Discord from the Start Menu.')
Has 'win-repair-empty' @("Cinder will download Discord's new desktop app from Discord (", "Download Discord's new app from Discord")
Has 'win-channel' @("Download Discord's new app from Discord")
foreach ($name in 'win-replace', 'win-no-phoenix', 'win-alongside') {
    Lacks $name @('SHA-256', 'Phoenix', 'gate', 'Gate', 'DiscordPhoenixPatcher', 'optional missing', 'at 0x', 'This system', 'Plan')
}
Has 'win-update' @($works); Lacks 'win-update' @('Good to know', 'Cinder will', 'optional missing')
# its recorded Discord shortcut is gone, and an update doesn't make it again: the step and the box both say "Cinder" in the Start Menu
Has 'win-update' @('Add Cinder to the Start Menu', 'Open "Cinder" from the Start Menu.')
Lacks 'win-update' @('Make Discord open with Cinder', 'as always')

Has 'win-required' @("! Some of Cinder's features are off on this version of Discord (found", 'details: ')
Lacks 'win-required' @('optional missing', 'Cinder works with')
# -Detailed: the facts (also of an install made without this script, and a base from the
# environment that is not saved), the plan, the scan's ids, the long box; the live list stays.
Has 'win-detailed' @('This system', 'CINDER_BASE_URL, for this run only (not saved)', 'Which Phoenix build?',
    "found $($total - 2) of $total Discord functions", 'optional missing: spotify_auto_pause_poll, rtc_status_label', 'SHA-256 ok', 'Mode: Replace',
    'Start: Discord (the Start Menu, discord:// links)', 'Uninstall: Settings > Apps > Installed apps > Cinder')
Lacks 'win-detailed' @('Gate', 'access gate')
Has 'win-gui' @('0.8.0 (not installed by this script)')
# The live scan: the headline, the line naming the function being looked for, found ones under it.
Has 'win-live' @("Cinder doesn't know this Discord version yet", "Looking for $total Discord functions", 'Locating ', ') at 0x', 'Get Cinder ready for your Discord') 'mid'
Has 'win-live' @($works)
# The web path ran (a GET for Discord's API and its package), and the download checked out. The log names only the server.
$log = Join-Path $Out "win-web.$shellName.log"
foreach ($want in 'GET https://discord.com', 'GET https://stable.dl2.discordapp.net', 'verified ') {
    if ((Test-Path -LiteralPath $log) -and (Get-Content -LiteralPath $log -Raw).Contains($want)) { Write-Right ("{0,-18} log has '{1}'" -f 'win-web', $want) }
    else { Write-Wrong 'win-web' "log LACKS '$want'" }
}
Lacks 'win-web' @('/api/updates/', '/distro/') 'log'
# discord:// goes back to the handler from before Cinder wherever it points into Cinder's folder:
# also after Cinder's own build (a Discord.exe) registered itself there. Replace keeps it in
# launcher.json, for each start of Cinder to put back.
$stock = '"C:\stock\Discord.exe" --url -- "%1"'
$logWant = [ordered]@{
    'win-gate'        = @('gate: Open; gate patch for 2.0.101321: True')
    'win-gate-leave'  = @('gate: Leave; gate patch for 2.0.101321: True')
    'win-gate-window' = @('gate: Leave; gate patch for 2.0.101321: True')
    'win-gate-kept'   = @('gate: Leave; ')
    'win-uninstall'   = @("restore discord:// to $stock", 'remove the discord:// icon')
    'win-repair-mode' = @("restore discord:// to $stock", 'remove the discord:// icon')
    'win-update'      = @("restore discord:// to $stock", 'set HKCU:\Software\Classes\discord\shell\open\command to', '"url_handler":')
    'win-replace'     = @('"url_handler":', '"protocol_before":')
    'win-map'         = @("would build with the patch map at $(Join-Path $Fixtures 'fixtures\patch-map.json') if it is signed and matches this Discord build, else with the local scan (experimental)")
    'win-no-decoder'  = @('with cinder', 'Cinder.exe --expand-brotli: ', 'would: create ')
    'win-cu-no-decoder' = @('with cinder', 'Cinder.exe --expand-brotli: ', 'verified ', 'cinder-windows-x86_64.zip')
    # -Update moves Cinder's own Phoenix to the pinned build, not to a newer supported one (2.0.101680)
    'win-update-old'  = @('Phoenix build: Phoenix 2.0.101652 ')
    'win-gone-again'  = @('Phoenix build: Latest canary: Phoenix 2.0.101700 ')
    'win-gone-stable' = @('Phoenix build: Latest stable: Phoenix 2.0.101700 ')
    'win-check-canary' = @('Phoenix build: Latest canary: Phoenix 2.0.101700 ')
    'win-check-ptb'   = @('Phoenix build: Latest ptb: Phoenix 2.0.101700 ')
    'win-channel'     = @('Phoenix build: Latest ptb: Phoenix 2.0.101700 ')
    'win-no-phoenix'  = @('Phoenix build: Phoenix 2.0.101652 ')
    'win-swap-cut'    = @('a swap was cut short', '+ move ', 'Cinder           0.8.1+old')
}
foreach ($name in 'win-update-old', 'win-no-phoenix') {
    $log = Join-Path $Out "$name.$shellName.log"
    if ((Test-Path -LiteralPath $log) -and (Get-Content -LiteralPath $log -Raw).Contains('Phoenix build: Phoenix 2.0.101680')) { Write-Wrong $name 'log HAS 2.0.101680' }
    else { Write-Right ("{0,-18} log lacks 'Phoenix build: Phoenix 2.0.101680'" -f $name) }
}

if ($shellName -like 'powershell*') { $logWant['win-bad-pwsh'] = @('pwsh does not start, so it is not used: ', 'phoenix.distro with ') }   # (PowerShell 7 unpacks by itself)
foreach ($name in $logWant.Keys) {
    $log = Join-Path $Out "$name.$shellName.log"
    foreach ($want in $logWant[$name]) {
        if ((Test-Path -LiteralPath $log) -and (Get-Content -LiteralPath $log -Raw).Contains($want)) { Write-Right ("{0,-18} log has '{1}'" -f $name, $want) }
        else { Write-Wrong $name "log LACKS '$want'" }
    }
}
# install.json holds a takeover before it is made: a run that stops halfway can still be put back.
foreach ($name in 'win-replace', 'win-update') {
    $f = Join-Path $Out "$name.$shellName.log"
    $t = if (Test-Path -LiteralPath $f) { Get-Content -LiteralPath $f -Raw } else { '' }
    $set = $t.IndexOf('would: set HKCU:\Software\Classes\discord\shell\open\command')
    $rec = if ($set -gt 0) { $t.LastIndexOf('install.json:', $set) } else { -1 }
    if ($rec -ge 0 -and $t.Substring($rec, $set - $rec).Contains('"protocol"')) { Write-Right ("{0,-18} log records discord:// before setting it" -f $name) }
    else { Write-Wrong $name 'log LACKS install.json with discord:// before setting it' }
}
# Cinder gets ready before anything that opens it is changed (what a failure there does: test_entry_points_last.ps1).
foreach ($name in 'win-replace', 'win-update') {
    $f = Join-Path $Out "$name.$shellName.log"
    $t = if (Test-Path -LiteralPath $f) { Get-Content -LiteralPath $f -Raw } else { '' }
    $at = @('Cinder.exe" --build-only', 'would: shortcut ', 'would: set HKCU:', 'would: Apps & Features entry' | ForEach-Object { $t.IndexOf($_) })
    if ($at -notcontains -1 -and "$at" -eq "$($at | Sort-Object)") { Write-Right ("{0,-18} log has the first build before the shortcuts and entries" -f $name) }
    else { Write-Wrong $name "log has another order: $at" }
}
# The same for each Discord shortcut taken over: install.json names it before it is rewritten.
foreach ($name in 'win-replace', 'win-gate') {
    $f = Join-Path $Out "$name.$shellName.log"
    $t = if (Test-Path -LiteralPath $f) { Get-Content -LiteralPath $f -Raw } else { '' }
    $n = 0
    foreach ($m in [regex]::Matches($t, 'would: shortcut (.+?\\Discord\.lnk) -> ')) {
        $n++
        $at = $m.Index; $lnk = $m.Groups[1].Value
        $rec = $t.LastIndexOf('install.json:', $at)
        if ($rec -ge 0 -and $t.Substring($rec, $at - $rec).Contains($lnk.Replace('\', '\\'))) { Write-Right ("{0,-18} log records {1} before rewriting it" -f $name, (Split-Path -Leaf (Split-Path $lnk))) }
        else { Write-Wrong $name "log LACKS install.json with $lnk before rewriting it" }
    }
    if ($n -eq 0) { Write-Wrong $name 'log has no Discord shortcut taken over' }
}

# The shortcuts a real run writes: the Discord shortcuts taken over (Cinder.exe, keeping Discord's icon), and none of Cinder's own.
$exe = Join-Path $lnkHome 'AppData\Local\Cinder\app\Cinder.exe'
$want = [ordered]@{
    'Cinder.lnk'                    = @('(missing)', '', '')
    'Discord.lnk'                   = @($exe, '', "$stockExe,0")
    'Discord Inc\Discord.lnk'       = @($exe, '', "$stockExe,0")
}
foreach ($n in $want.Keys) {
    $l = Join-Path $progs $n
    $got = if (Test-Path -LiteralPath $l) { $s = $wsh.CreateShortcut($l); @($s.TargetPath, $s.Arguments, $s.IconLocation) } else { @('(missing)', '', '') }
    if (($got -join '|') -eq ($want[$n] -join '|')) { Write-Right ("{0,-18} {1}: ok" -f 'win-lnk', $n) }
    else { Write-Wrong 'win-lnk' "${n}: got '$($got -join '|')', want '$($want[$n] -join '|')'" }
}
if (Test-Path -LiteralPath (Join-Path $progs 'Cinder (access gate only).lnk')) { Write-Wrong 'win-lnk' 'makes a shortcut for the access gate only' }
Write-WrongRuns
if ($Quiet) { "{0}: {1} runs, {2} checks right, {3} wrong" -f $shellName, $runs.Count, $right, $fail }
exit $fail
