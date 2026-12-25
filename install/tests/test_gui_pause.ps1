# Unit test of install.ps1's Older-Release (nothing goes to a lower version) and Needs-NewCinder (which -CheckUpdate -Gui uses to keep Cinder paused for
# a Discord build only a newer release supports). Loads the functions from the script's syntax
# tree, so nothing of the installer runs.
#   pwsh -NoProfile -File install/tests/test_gui_pause.ps1
$script = Join-Path $PSScriptRoot '..\install.ps1'
$err = $null
$ast = [System.Management.Automation.Language.Parser]::ParseFile((Resolve-Path $script), [ref]$null, [ref]$err)
. (Join-Path $PSScriptRoot 'copied.ps1'); . ([scriptblock]::Create((Not-Copied $ast)))
foreach ($name in 'Version-Ge', 'Needs-NewCinder', 'Older-Release') {
    $f = $ast.Find({ param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq $name }, $true)
    if (-not $f) { "FAIL: install.ps1 has no function $name"; exit 1 }
    . ([scriptblock]::Create($f.Extent.Text))
}
$fail = 0
$cases = @(
    @('0.14.0+abc1234', '0.15.0', $true),    # only the new release supports it: stay paused, ask the updater
    @('0.15.0+def5678', '0.15.0', $false),   # this one already does: unpause
    @('0.16.0', '0.15.0', $false),
    @('0.9.0', '0.10.0', $true),             # compared as versions, not text
    @('', '0.15.0', $false),                 # unknown install: never paused for good
    @('0.14.0', '', $false)
)
foreach ($c in $cases) {
    $got = Needs-NewCinder $c[0] $c[1]
    if ($got -ne $c[2]) { "FAIL: Needs-NewCinder '$($c[0])' '$($c[1])' = $got, want $($c[2])"; $fail++ }
    else { "PASS: Needs-NewCinder '$($c[0])' '$($c[1])' = $got" }
}
foreach ($c in @(
    @('0.15.0+abc1234', '0.14.9', $true), @('0.15.0+abc-dirty', '0.15.0', $false), @('0.15.0', '0.15.1', $false),
    @('0.10.0', '0.9.0', $true),             # compared as versions, not text
    @($null, '0.15.0', $false), @('dev', '0.15.0', $false))) {   # unknown: an install by hand goes on
    $script:InstalledVersion = $c[0]; $script:Release = $c[1]
    $got = Older-Release
    if ($got -ne $c[2]) { "FAIL: Older-Release '$($c[0])' '$($c[1])' = $got, want $($c[2])"; $fail++ }
    else { "PASS: Older-Release '$($c[0])' '$($c[1])' = $got" }
}
# After an install that didn't end there are two, app and app.old: the newer one counts, and the message names it.
foreach ($c in @(
    @(@('2.0.0+b', '1.0.0+a'), '1.0.0', '1.5.0', $true, '2.0.0+b'), @(@('1.0.0+a', '2.0.0+b'), '1.0.0', '1.5.0', $true, '2.0.0+b'),
    @(@('2.0.0+b', '1.0.0+a'), '1.0.0', '2.0.0', $false, '1.0.0'), @(@(), '2.0.0', '1.5.0', $true, '2.0.0'), @(@('dev'), $null, '1.5.0', $false, $null))) {
    $script:Versions = $c[0]; $script:InstalledVersion = $c[1]; $script:Release = $c[2]
    $got = "$(Older-Release) $($script:InstalledVersion)"
    if ($got -ne "$($c[3]) $($c[4])") { "FAIL: Older-Release with '$($c[0])' and '$($c[1])', release $($c[2]) = $got, want $($c[3]) $($c[4])"; $fail++ }
    else { "PASS: Older-Release with '$($c[0])' and '$($c[1])', release $($c[2]) = $got" }
}
$script:Versions = @()
# The -Gui branch uses it to keep "paused" and to ask the updater to check (never to install: the updater asks the user
# first). That part of Do-CheckUpdate itself runs here, and what it would save is only noted.
$do = $ast.Find({ param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq 'Do-CheckUpdate' }, $true)
$asks = $do.Find({ param($n) $n -is [System.Management.Automation.Language.AssignmentStatementAst] -and $n.Left.Extent.Text -eq '$wait' }, $true)
$does = $do.Find({ param($n) $n -is [System.Management.Automation.Language.IfStatementAst] -and $n.Clauses[0].Item1.Extent.Text -eq '$wait' }, $true)
if (-not $asks -or -not $does) { 'FAIL: Do-CheckUpdate no longer has $wait = ... and if ($wait) { ... }'; exit 1 }
$part = [scriptblock]::Create("$($asks.Extent.Text)`n$($does.Extent.Text)")
function Save-Json([string]$Path, $Value) { $script:Saved += "$(Split-Path -Leaf $Path) $($Value.action)" }
function Allow([string]$Build, [string]$By) { $script:Saved += "allowed $Build" }
$script:CinderHome = 'X'; $current = '2.0.7'; $target = '2.0.8'; $by = 'list'; $c = @{ cinder = '1.0.0' }
foreach ($t in @(   # the installed Cinder, -Gui, whether the new Discord is there already, launcher.json, then: paused, and what is saved
    @('the new Discord runs', '0.9.0', $true, $true, @{}, '2.0.8, update-request.json check'),
    @('it is not there yet', '0.9.0', $true, $false, @{}, '2.0.8, update-request.json check'),
    @('not there yet, and the one that runs is paused', '0.9.0', $true, $false, @{ paused = '2.0.7' }, '2.0.7, update-request.json check'),
    @('an older one is pinned', '0.9.0', $true, $true, @{ pin = 'phoenix-2.0.7' }, ', update-request.json check'),
    @('this Cinder supports it', '1.0.0', $true, $true, @{ paused = '2.0.8' }, ', allowed 2.0.8'),
    @('without -Gui', '0.9.0', $false, $true, @{ paused = '2.0.8' }, ', allowed 2.0.8'))) {
    $script:InstalledVersion = $t[1]; $Gui = $t[2]; $here = $t[3]; $cfg = $t[4]; $script:Saved = ''
    . $part
    $got = "$($cfg['paused']), $($script:Saved)"
    if ($got -ne $t[5]) { "FAIL: the pause and the request, $($t[0]): $got, want $($t[5])"; $fail++ } else { "PASS: the pause and the request, $($t[0]): $got" }
}
$text = Get-Content -LiteralPath $script -Raw
# and, with updates off, shows why in a window (the watcher runs it hidden)
foreach ($want in "if (Needs-NewCinder `$script:InstalledVersion `$c.cinder) { Say `$t; Gui-Note `$t }") {
    if ($text.Contains($want)) { "PASS: install.ps1 has $want" } else { "FAIL: install.ps1 lacks $want"; $fail++ }
}
if ($text.Contains("@{ action = 'install'")) { "FAIL: install.ps1 still asks the updater to install unasked"; $fail++ }
else { "PASS: install.ps1 never asks the updater to install by itself" }
exit $fail
