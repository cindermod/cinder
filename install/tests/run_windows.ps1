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
}
New-Item -ItemType Directory -Force -Path (Join-Path $Fixtures 'home-windows-empty\AppData\Local'), (Join-Path $Fixtures 'home-windows-empty\AppData\Roaming') | Out-Null
$fail = 0
foreach ($name in $runs.Keys) {
    $screen = Join-Path $Out "$name.$(Split-Path -Leaf $Shell).screen.txt"
    Remove-Item -LiteralPath $screen -ErrorAction SilentlyContinue
    $env:CINDER_TEST_SCREEN = $screen
    $args = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', "`"$script`"", '-DryRun') + ($runs[$name] | ForEach-Object { if ($_ -match ' ') { "`"$_`"" } else { $_ } })
    $p = Start-Process $Shell -ArgumentList $args -PassThru -WindowStyle Minimized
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
    foreach ($want in 'found 203 of 205 Discord functions', 'optional missing: spotify_auto_pause_poll, rtc_status_label') {
        if ((Test-Path -LiteralPath $screen) -and (Get-Content -LiteralPath $screen -Raw).Contains($want)) { "{0,-18} has '{1}'" -f $name, $want }
        else { "{0,-18} LACKS '{1}'" -f $name, $want; $fail++ }
    }
}
exit $fail
