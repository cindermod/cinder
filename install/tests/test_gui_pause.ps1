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
# the -Gui branch uses it to keep "paused" and to ask the updater to check (never to install:
# the updater asks the user first)
$text = Get-Content -LiteralPath $script -Raw
# and, with updates off, shows why in a window (the watcher runs it hidden)
foreach ($want in "if (`$Gui -and (Needs-NewCinder `$script:InstalledVersion `$c.cinder))", "@{ action = 'check'",
                  "if (Needs-NewCinder `$script:InstalledVersion `$c.cinder) { Say `$t; Gui-Note `$t }") {
    if ($text.Contains($want)) { "PASS: install.ps1 has $want" } else { "FAIL: install.ps1 lacks $want"; $fail++ }
}
if ($text.Contains("@{ action = 'install'")) { "FAIL: install.ps1 still asks the updater to install unasked"; $fail++ }
else { "PASS: install.ps1 never asks the updater to install by itself" }
exit $fail
