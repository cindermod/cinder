# Dry runs of install.ps1 in their own console windows (so the live step list draws as it does for
# a person), each screen saved to a text file. Needs the fixtures from make_fixtures.py.
#   pwsh -File install/tests/run_windows.ps1 -Fixtures <OUT of make_fixtures.py> [-Shell powershell.exe]
param([Parameter(Mandatory)][string]$Fixtures, [string]$Shell = 'pwsh', [string]$Out = $Fixtures)
$script = Join-Path $PSScriptRoot '..\install.ps1' | Resolve-Path
$env:CINDER_BASE_URL = Join-Path $Fixtures 'release'
$env:CINDER_FIXTURES = Join-Path $Fixtures 'fixtures'
$env:CINDER_TEST_SCAN = Join-Path $Fixtures 'scan-detail.txt'   # the scan's records, replayed in First-Build
$runs = [ordered]@{
    'win-replace'      = @('-Yes', '-TestHome', (Join-Path $Fixtures 'home-windows'))
    'win-alongside'    = @('-Yes', '-Mode', 'Alongside', '-TestHome', (Join-Path $Fixtures 'home-windows'))
    'win-no-phoenix'   = @('-Yes', '-TestHome', (Join-Path $Fixtures 'home-windows-empty'))
    'win-update'       = @('-Update', '-TestHome', (Join-Path $Fixtures 'home-windows-installed'))
    'win-repair-mode'  = @('-Repair', '-Mode', 'Alongside', '-TestHome', (Join-Path $Fixtures 'home-windows-installed'))
    'win-check-update' = @('-CheckUpdate', '-Yes', '-TestHome', (Join-Path $Fixtures 'home-windows-installed'))
    'win-uninstall'    = @('-Uninstall', '-Yes', '-TestHome', (Join-Path $Fixtures 'home-windows-installed'))
    'win-gui'          = @('-Yes', '-Detailed', '-TestHome', (Join-Path $Fixtures 'home-windows-gui'))   # installed by CinderInstaller.exe
    # the detail on screen (facts, plan, the scan's ids) with the live step list kept
    'win-detailed'     = @('-Yes', '-Detailed', '-TestHome', (Join-Path $Fixtures 'home-windows-empty'))
    # a required function missing: one plain line that says so
    'win-required'     = @('-Yes', '-TestHome', (Join-Path $Fixtures 'home-windows'))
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
}
$shellName = Split-Path -Leaf $Shell
$runEnv = @{ 'win-web' = @{ CINDER_TEST_WEB = '1' }; 'win-lnk' = @{ CINDER_TEST_LNK = '1' }
    'win-no-decoder' = @{ CINDER_TEST_NO_DECODER = '1' }; 'win-cu-no-decoder' = @{ CINDER_TEST_NO_DECODER = '1' }
    'win-required' = @{ CINDER_TEST_SCAN = (Join-Path $Fixtures 'scan-detail-required.txt') }
    'win-live' = @{ CINDER_TEST_SLOW = '1'; CINDER_TEST_SCREEN_MID = (Join-Path $Out "win-live.$shellName.mid.txt") } }
# win-lnk's home: home-windows with its Discord shortcuts pointing at the copy's Discord
$lnkHome = Join-Path $Out 'home-windows-lnk'
Remove-Item -LiteralPath $lnkHome -Recurse -Force -ErrorAction SilentlyContinue
Copy-Item -LiteralPath (Join-Path $Fixtures 'home-windows') $lnkHome -Recurse
$stockExe = Join-Path $lnkHome 'AppData\Local\Discord\Discord.exe'
$progs = Join-Path $lnkHome 'AppData\Roaming\Microsoft\Windows\Start Menu\Programs'
$wsh = New-Object -ComObject WScript.Shell
foreach ($l in (Join-Path $progs 'Discord.lnk'), (Join-Path $progs 'Discord Inc\Discord.lnk'), (Join-Path $lnkHome 'Desktop\Discord.lnk')) {
    $s = $wsh.CreateShortcut($l); $s.TargetPath = $stockExe; $s.Save()
}
New-Item -ItemType Directory -Force -Path (Join-Path $Fixtures 'home-windows-empty\AppData\Local'), (Join-Path $Fixtures 'home-windows-empty\AppData\Roaming') | Out-Null
$fail = 0
foreach ($name in $runs.Keys) {
    $screen = Join-Path $Out "$name.$shellName.screen.txt"
    Remove-Item -LiteralPath $screen -ErrorAction SilentlyContinue
    $env:CINDER_TEST_SCREEN = $screen
    $env:CINDER_TEST_LOG = Join-Path $Out "$name.$shellName.log"
    Remove-Item -LiteralPath $env:CINDER_TEST_LOG -ErrorAction SilentlyContinue
    $extra = if ($runEnv.Contains($name)) { $runEnv[$name] } else { @{} }
    $before = @{}
    foreach ($k in $extra.Keys) { $before[$k] = [Environment]::GetEnvironmentVariable($k); Set-Item "env:$k" $extra[$k] }
    $argv = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', "`"$script`"", '-DryRun') + ($runs[$name] | ForEach-Object { if ($_ -match ' ') { "`"$_`"" } else { $_ } })
    $p = Start-Process $Shell -ArgumentList $argv -PassThru -WindowStyle Minimized
    # back to how it was (CINDER_TEST_SCAN is set for every run)
    foreach ($k in $extra.Keys) { if ($null -eq $before[$k]) { Remove-Item "env:$k" } else { Set-Item "env:$k" $before[$k] } }
    $null = $p.Handle
    # win-live replays the scan slowly on purpose (about 7 minutes on a busy Windows PowerShell 5.1)
    $limit = if ($name -eq 'win-live') { 600000 } else { 180000 }
    if (-not $p.WaitForExit($limit)) { $p.Kill(); "{0,-18} TIMED OUT" -f $name; $fail++; continue }
    "{0,-18} exit {1}  {2}" -f $name, $p.ExitCode, $screen
    if ($p.ExitCode -ne 0) { $fail++ }
}
# Has NAME TEXT... / Lacks NAME TEXT...: the screen a person saw (FILE: another file of the run).
function Screen-Text([string]$Name, [string]$File = 'screen') {
    $f = Join-Path $Out "$Name.$shellName.$File.txt"
    if (Test-Path -LiteralPath $f) { return Get-Content -LiteralPath $f -Raw }
    return ''
}
function Has([string]$Name, [string[]]$Want, [string]$File = 'screen') {
    $t = Screen-Text $Name $File
    foreach ($w in $Want) {
        if ($t.Contains($w)) { "{0,-18} has '{1}'" -f $Name, $w } else { "{0,-18} LACKS '{1}'" -f $Name, $w; $script:fail++ }
    }
}
function Lacks([string]$Name, [string[]]$Want) {
    $t = Screen-Text $Name
    foreach ($w in $Want) {
        if (-not $t) { "{0,-18} has no screen" -f $Name; $script:fail++; return }
        if ($t.Contains($w)) { "{0,-18} HAS '{1}'" -f $Name, $w; $script:fail++ } else { "{0,-18} lacks '{1}'" -f $Name, $w }
    }
}
$total = [int]((Get-Content -LiteralPath (Join-Path $Fixtures 'scan-detail.txt') -TotalCount 1) -split "`t")[1]   # the fixtures' scan
$works = "Cinder works with this version of Discord (found $($total - 2) of $total functions)"
# Plain by default: the access gate said first, a short "Cinder will" list and one question, plain
# step titles, one line for the scan, a short end box. The rest is -Detailed (and in the log).
$noAccess = 'If yours isn''t one of them yet, Discord shows "No Access" after you log in.'
Has 'win-replace' @('Good to know', $noAccess, 'uninstalling Cinder gives it', 'its shortcuts back.', 'Cinder will', 'open whenever you open Discord',
    'Make Discord open with Cinder', 'Get Cinder ready for your Discord (about 2 minutes)', $works, 'verified)',
    'Open Discord from the Start Menu or the taskbar, as always.', '-Update', 'Settings > Apps')
Has 'win-no-phoenix' @($noAccess, 'your regular Discord keeps working either way', "download Discord's new desktop app from Discord (", "ask you to log in to Discord once",
    "Download Discord's new app from Discord", "Set up Discord's new app", "Log in once in Discord's new app",
    'be in your Start Menu as "Cinder"', 'Open "Cinder" from the Start Menu.')
# no Discord shortcut to take over: Replace does not say Discord opens Cinder
Lacks 'win-no-phoenix' @('open whenever you open Discord', 'as always', 'gives it', 'Make Discord open with Cinder')
Has 'win-alongside' @('your regular Discord keeps working either way', 'be its own app in your Start Menu', 'Add Cinder to the Start Menu',
    'Open "Cinder" from the Start Menu.')
foreach ($name in 'win-replace', 'win-no-phoenix', 'win-alongside') {
    Lacks $name @('SHA-256', 'Phoenix', 'gate', 'Gate', 'DiscordPhoenixPatcher', 'optional missing', 'at 0x', 'This system', 'Plan')
}
Has 'win-update' @($works); Lacks 'win-update' @('Good to know', 'Cinder will', 'optional missing')
Has 'win-required' @("! Some of Cinder's features are off on this version of Discord (found", 'details: ')
Lacks 'win-required' @('optional missing', 'Cinder works with')
# -Detailed: the facts (also of an install made without this script, and a base from the
# environment that is not saved), the plan, the scan's ids, the long box; the live list stays.
Has 'win-detailed' @('This system', 'CINDER_BASE_URL, for this run only (not saved)', 'Which Phoenix build?',
    "found $($total - 2) of $total Discord functions", 'optional missing: spotify_auto_pause_poll, rtc_status_label', 'SHA-256 ok', 'Mode:       Replace')
Lacks 'win-detailed' @('Gate', 'access gate')
Has 'win-gui' @('0.8.0 (not installed by this script)')
# The live scan: the headline, the line naming the function being looked for, found ones under it.
Has 'win-live' @("Looking for $total Discord functions", 'Locating ', ') at 0x', 'Get Cinder ready for your Discord') 'mid'
Has 'win-live' @($works)
# The web path ran (a GET for Discord's API and its package), and the download checked out.
$log = Join-Path $Out "win-web.$shellName.log"
foreach ($want in 'GET https://discord.com/api/updates/', 'GET https://stable.dl2.discordapp.net/', 'verified ') {
    if ((Test-Path -LiteralPath $log) -and (Get-Content -LiteralPath $log -Raw).Contains($want)) { "{0,-18} log has '{1}'" -f 'win-web', $want }
    else { "{0,-18} log LACKS '{1}'" -f 'win-web', $want; $fail++ }
}
# discord:// goes back to the handler from before Cinder wherever it points into Cinder's folder:
# also after Cinder's own build (a Discord.exe) registered itself there. Replace keeps it in
# launcher.json for the watcher to put back.
$stock = '"C:\stock\Discord.exe" --url -- "%1"'
$logWant = [ordered]@{
    'win-uninstall'   = @("restore discord:// to $stock", 'remove the discord:// icon')
    'win-repair-mode' = @("restore discord:// to $stock", 'remove the discord:// icon')
    'win-update'      = @("restore discord:// to $stock", 'set HKCU:\Software\Classes\discord\shell\open\command to', '"url_handler":')
    'win-replace'     = @('"url_handler":', '"protocol_before":')
    'win-no-decoder'  = @('with cinder', 'Cinder.exe --expand-brotli: ', 'would: create ')
    'win-cu-no-decoder' = @('with cinder', 'Cinder.exe --expand-brotli: ', 'verified ', 'cinder-windows-x86_64.zip')
}
foreach ($name in $logWant.Keys) {
    $log = Join-Path $Out "$name.$shellName.log"
    foreach ($want in $logWant[$name]) {
        if ((Test-Path -LiteralPath $log) -and (Get-Content -LiteralPath $log -Raw).Contains($want)) { "{0,-18} log has '{1}'" -f $name, $want }
        else { "{0,-18} log LACKS '{1}'" -f $name, $want; $fail++ }
    }
}
# install.json holds a takeover before it is made: a run that stops halfway can still be put back.
foreach ($name in 'win-replace', 'win-update') {
    $f = Join-Path $Out "$name.$shellName.log"
    $t = if (Test-Path -LiteralPath $f) { Get-Content -LiteralPath $f -Raw } else { '' }
    $set = $t.IndexOf('would: set HKCU:\Software\Classes\discord\shell\open\command')
    $rec = if ($set -gt 0) { $t.LastIndexOf('install.json:', $set) } else { -1 }
    if ($rec -ge 0 -and $t.Substring($rec, $set - $rec).Contains('"protocol"')) { "{0,-18} log records discord:// before setting it" -f $name }
    else { "{0,-18} log LACKS install.json with discord:// before setting it" -f $name; $fail++ }
}
# The shortcuts a real run writes: Cinder's own, the gate-only one with its argument, and the
# Discord shortcuts taken over (Cinder.exe, keeping Discord's icon).
$exe = Join-Path $lnkHome 'AppData\Local\Cinder\app\Cinder.exe'
$want = [ordered]@{
    'Cinder.lnk'                    = @($exe, '', "$exe,0")
    'Cinder (access gate only).lnk' = @($exe, '--gate-only', "$exe,0")
    'Discord.lnk'                   = @($exe, '', "$stockExe,0")
    'Discord Inc\Discord.lnk'       = @($exe, '', "$stockExe,0")
}
foreach ($n in $want.Keys) {
    $l = Join-Path $progs $n
    $got = if (Test-Path -LiteralPath $l) { $s = $wsh.CreateShortcut($l); @($s.TargetPath, $s.Arguments, $s.IconLocation) } else { @('(missing)', '', '') }
    if (($got -join '|') -eq ($want[$n] -join '|')) { "{0,-18} {1}: ok" -f 'win-lnk', $n }
    else { "{0,-18} {1}: got '{2}', want '{3}'" -f 'win-lnk', $n, ($got -join '|'), ($want[$n] -join '|'); $fail++ }
}
exit $fail
