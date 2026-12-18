# Dry runs of install.ps1 in their own console windows (so the live step list draws as it does for
# a person), each screen saved to a text file. Needs the fixtures from make_fixtures.py.
#   pwsh -File install/tests/run_windows.ps1 -Fixtures <OUT of make_fixtures.py> [-Shell powershell.exe]
param([Parameter(Mandatory)][string]$Fixtures, [string]$Shell = 'pwsh', [string]$Out = $Fixtures)
$script = Join-Path $PSScriptRoot '..\install.ps1' | Resolve-Path
$env:CINDER_BASE_URL = Join-Path $Fixtures 'release'
$env:CINDER_FIXTURES = Join-Path $Fixtures 'fixtures'
$runs = [ordered]@{
    'win-replace'      = @('-Yes', '-TestHome', (Join-Path $Fixtures 'home-windows'))
    'win-alongside'    = @('-Yes', '-Mode', 'Alongside', '-TestHome', (Join-Path $Fixtures 'home-windows'))
    'win-no-phoenix'   = @('-Yes', '-TestHome', (Join-Path $Fixtures 'home-windows-empty'))
    'win-update'       = @('-Update', '-TestHome', (Join-Path $Fixtures 'home-windows-installed'))
    'win-repair-mode'  = @('-Repair', '-Mode', 'Alongside', '-TestHome', (Join-Path $Fixtures 'home-windows-installed'))
    'win-check-update' = @('-CheckUpdate', '-Yes', '-TestHome', (Join-Path $Fixtures 'home-windows-installed'))
    'win-uninstall'    = @('-Uninstall', '-Yes', '-TestHome', (Join-Path $Fixtures 'home-windows-installed'))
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
exit $fail
