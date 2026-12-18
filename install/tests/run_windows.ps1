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
    'win-gui'          = @('-Yes', '-TestHome', (Join-Path $Fixtures 'home-windows-gui'))   # installed by CinderInstaller.exe
    # the code a real run takes: downloads through the web path (CINDER_TEST_WEB), shortcuts
    # written for real inside a copy of home-windows (CINDER_TEST_LNK)
    'win-web'          = @('-Yes', '-TestHome', (Join-Path $Fixtures 'home-windows-empty'))
    'win-lnk'          = @('-Yes', '-TestHome', (Join-Path $Out 'home-windows-lnk'))
    # a stock Windows PowerShell 5.1 (no BrotliStream, pwsh, brotli or node): the release's
    # Cinder.exe (the fixtures' stub) unpacks Discord's package, on install and on -CheckUpdate
    'win-no-decoder'   = @('-Yes', '-TestHome', (Join-Path $Fixtures 'home-windows-empty'))
    'win-cu-no-decoder' = @('-CheckUpdate', '-Yes', '-TestHome', (Join-Path $Fixtures 'home-windows-installed'))
}
$runEnv = @{ 'win-web' = @{ CINDER_TEST_WEB = '1' }; 'win-lnk' = @{ CINDER_TEST_LNK = '1' }
    'win-no-decoder' = @{ CINDER_TEST_NO_DECODER = '1' }; 'win-cu-no-decoder' = @{ CINDER_TEST_NO_DECODER = '1' } }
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
    $screen = Join-Path $Out "$name.$(Split-Path -Leaf $Shell).screen.txt"
    Remove-Item -LiteralPath $screen -ErrorAction SilentlyContinue
    $env:CINDER_TEST_SCREEN = $screen
    $env:CINDER_TEST_LOG = Join-Path $Out "$name.$(Split-Path -Leaf $Shell).log"
    Remove-Item -LiteralPath $env:CINDER_TEST_LOG -ErrorAction SilentlyContinue
    $extra = if ($runEnv.Contains($name)) { $runEnv[$name] } else { @{} }
    foreach ($k in $extra.Keys) { Set-Item "env:$k" $extra[$k] }
    $argv = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', "`"$script`"", '-DryRun') + ($runs[$name] | ForEach-Object { if ($_ -match ' ') { "`"$_`"" } else { $_ } })
    $p = Start-Process $Shell -ArgumentList $argv -PassThru -WindowStyle Minimized
    foreach ($k in $extra.Keys) { Remove-Item "env:$k" }
    $null = $p.Handle
    if (-not $p.WaitForExit(180000)) { $p.Kill(); "{0,-18} TIMED OUT" -f $name; $fail++; continue }
    "{0,-18} exit {1}  {2}" -f $name, $p.ExitCode, $screen
    if ($p.ExitCode -ne 0) { $fail++ }
}
# Installed without this script; a base from the environment is not saved.
$checks = [ordered]@{ 'win-gui' = '0.8.0 (not installed by this script)'; 'win-replace' = 'CINDER_BASE_URL, for this run only (not saved)' }
foreach ($name in $checks.Keys) {
    $screen = Join-Path $Out "$name.$(Split-Path -Leaf $Shell).screen.txt"
    if ((Test-Path -LiteralPath $screen) -and (Get-Content -LiteralPath $screen -Raw).Contains($checks[$name])) { "{0,-18} has '{1}'" -f $name, $checks[$name] }
    else { "{0,-18} LACKS '{1}'" -f $name, $checks[$name]; $fail++ }
}
# The scan's list ends in how many functions were found and which are missing.
foreach ($name in 'win-replace', 'win-update') {
    $screen = Join-Path $Out "$name.$(Split-Path -Leaf $Shell).screen.txt"
    $total = [int]((Get-Content -LiteralPath (Join-Path $Fixtures 'scan-detail.txt') -TotalCount 1) -split "`t")[1]   # the fixtures' scan
    foreach ($want in "found $($total - 2) of $total Discord functions", 'optional missing: spotify_auto_pause_poll, rtc_status_label') {
        if ((Test-Path -LiteralPath $screen) -and (Get-Content -LiteralPath $screen -Raw).Contains($want)) { "{0,-18} has '{1}'" -f $name, $want }
        else { "{0,-18} LACKS '{1}'" -f $name, $want; $fail++ }
    }
}
# The web path ran (a GET for Discord's API and its package), and the download checked out.
$log = Join-Path $Out "win-web.$(Split-Path -Leaf $Shell).log"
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
    $log = Join-Path $Out "$name.$(Split-Path -Leaf $Shell).log"
    foreach ($want in $logWant[$name]) {
        if ((Test-Path -LiteralPath $log) -and (Get-Content -LiteralPath $log -Raw).Contains($want)) { "{0,-18} log has '{1}'" -f $name, $want }
        else { "{0,-18} log LACKS '{1}'" -f $name, $want; $fail++ }
    }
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
