# install.ps1's reading of the release's list (install/compat.json) for each kind of entry, as make_manifest.py lets them
# through: one that is "bad" has no "cinder". Only these functions are loaded, they touch nothing. Any PowerShell, any system:
#   powershell -NoProfile -File install/tests/test_compat.ps1
$err = $null
$ast = [System.Management.Automation.Language.Parser]::ParseFile((Resolve-Path ([IO.Path]::Combine($PSScriptRoot, '..', 'install.ps1'))), [ref]$null, [ref]$err)
if ($err) { "FAIL: install.ps1 doesn't parse: $($err[0])"; exit 1 }
. (Join-Path $PSScriptRoot 'copied.ps1'); . ([scriptblock]::Create((Not-Copied $ast)))
foreach ($name in 'Version-Ge', 'Needs-NewCinder', 'Compat', 'Supported', 'Allowed-By') {
    $f = $ast.Find({ param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq $name }, $true)
    if (-not $f) { "FAIL: install.ps1 has no function $name"; exit 1 }
    . ([scriptblock]::Create($f.Extent.Text))
}
function Map-Fits { return $script:Map }
Set-StrictMode -Version 2   # as the script does
$ErrorActionPreference = 'Stop'
$script:OsArch = 'windows-x86_64'; $script:Release = '1.2.1'; $script:Record = @{}; $script:LCfg = @{}
$script:Man = '{"discord": {"windows-x86_64": {"unlisted": "pause", "builds": {
    "2.0.1": {"status": "ok", "cinder": "1.0.0", "gate": true}, "2.0.2": {"status": "partial", "cinder": "1.3.0"},
    "2.0.3": {"status": "bad", "note": "made up"}, "2.0.4": {"status": "bad"}}}}}' | ConvertFrom-Json
$fails = 0
function Check($What, $Build, $Want) {
    try {
        $c = Compat $Build
        $got = "$($c.status)|$($c.cinder)|$($c.gate)|supported $(Supported $Build)|may '$(Allowed-By $Build)'|newer Cinder $(Needs-NewCinder '1.2.1+abc' $c.cinder)"
    } catch { $got = "stopped: $($_.Exception.Message)" }
    if ($got -eq $Want) { "PASS: $What" } else { "FAIL: $What`n  got  $got`n  want $Want"; $script:fails++ }
}
foreach ($script:Map in $false, $true) {
    $m = if ($script:Map) { 'a map fits' } else { 'no map' }
    Check "$m, works"                     '2.0.1' "ok|1.0.0|True|supported True|may 'list'|newer Cinder False"
    Check "$m, needs a newer Cinder"      '2.0.2' "partial|1.3.0||supported False|may ''|newer Cinder True"
    Check "$m, doesn't work, with a note" '2.0.3' "bad|||supported False|may ''|newer Cinder False"
    Check "$m, doesn't work"              '2.0.4' "bad|||supported False|may ''|newer Cinder False"
    Check "$m, not in the list"           '2.0.5' "unlisted|||supported False|may '$(if ($script:Map) { 'map' })'|newer Cinder False"
}
if ($fails) { "$fails failed"; exit 1 }
'all passed'
