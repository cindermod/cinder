# install.ps1 -CheckUpdate for a Discord version the release's list doesn't have, or calls bad: when Cinder is
# used without a question, when it asks, and what each answer writes. Loads only these functions from the
# script's syntax tree and replaces everything that would touch the PC, so nothing of the installer runs.
#   powershell -NoProfile -File install/tests/test_map_permission.ps1
$err = $null
$ast = [System.Management.Automation.Language.Parser]::ParseFile((Resolve-Path (Join-Path $PSScriptRoot '..\install.ps1')), [ref]$null, [ref]$err)
if ($err) { "FAIL: install.ps1 doesn't parse: $($err[0])"; exit 1 }
foreach ($name in 'Version-Ge', 'Needs-NewCinder', 'Older-Release', 'Compat', 'Supported', 'Do-CheckUpdate') {
    $f = $ast.Find({ param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq $name }, $true)
    if (-not $f) { "FAIL: install.ps1 has no function $name"; exit 1 }
    . ([scriptblock]::Create($f.Extent.Text))
}
function Load-Manifest { }
function Find-Phoenix { }
function Phoenix-Builds($Dir) { @([pscustomobject]@{ Name = 'phoenix-2.0.8'; Version = '2.0.8' }) }
function Say($Text) { $script:Said += $Text }
function Save-Json($Path, $Value) { }
function Gui-Note($Text) { $script:Said += $Text }
function Do-Uninstall { $script:Did += 'uninstall' }
function Do-Install { $script:Did += 'install' }
function Map-Fits($Build) { $script:Did += 'map-check'; return $script:Map }
function Gui-Choice($Text, $Try) { $script:Did += "asked$(if ($Try) { ' with try' })"; return $script:Answer }

$Gui = $true
$script:OsArch = 'windows-x86_64'; $script:Release = '1.0.0'; $script:ReleaseBuild = '1.0.0+a'; $script:InstalledVersion = '1.0.0+a'
$script:PhxVersion = '2.0.8'; $script:PhxOwned = $false; $script:Phx = 'X'; $script:BuildsDir = 'X'
$script:CinderHome = 'X'; $script:LauncherCfg = 'X'; $script:RecordPath = 'X'
$script:Fails = 0

function Check($What, $Listed, $Map, $Answer, $Cfg, $Record, $Did, $Paused, $Tried) {
    $builds = if ($Listed) { @{ '2.0.8' = $Listed } } else { @{} }
    $script:Man = @{ discord = @{ 'windows-x86_64' = @{ unlisted = 'pause'; builds = $builds } } } | ConvertTo-Json -Depth 6 | ConvertFrom-Json
    $script:Map = $Map; $script:Answer = $Answer; $script:Did = @(); $script:Said = @()
    $script:LCfg = @{} + $Cfg; $script:Record = @{ version = '1.0.0' } + $Record
    Do-CheckUpdate | Out-Null
    $got = "did [$($script:Did -join ', ')] paused [$($script:LCfg['paused'])] tried [$($script:Record['tried'])]"
    $want = "did [$($Did -join ', ')] paused [$Paused] tried [$Tried]"
    if ($got -eq $want) { "PASS: $What" } else { "FAIL: $What`n  got  $got`n  want $want`n  said $($script:Said -join ' | ')"; $script:Fails++ }
}
$ok = @{ status = 'ok'; cinder = '1.0.0' }; $bad = @{ status = 'bad' }; $on = @{ paused = '2.0.8' }
Check 'a map fits: no question'                 $null $true  1 @{}  @{} @('map-check') '' ''
Check 'a map fits: the pause goes'              $null $true  1 $on  @{} @('map-check') '' ''
Check 'no map, pause'                           $null $false 1 @{}  @{} @('map-check', 'asked with try') '2.0.8' ''
Check 'no map, uninstall'                       $null $false 3 @{}  @{} @('map-check', 'asked with try', 'uninstall') '' ''
Check 'no map, try it'                          $null $false 4 @{}  @{} @('map-check', 'asked with try') '' '2.0.8'
Check 'tried before: not asked again'           $null $false 1 @{}  @{ tried = '2.0.8' } @() '' '2.0.8'
Check 'tried another version: asked'            $null $false 1 @{}  @{ tried = '2.0.7' } @('map-check', 'asked with try') '2.0.8' '2.0.7'
Check 'paused and still no map: quiet'          $null $false 1 $on  @{} @('map-check') '2.0.8' ''
Check 'skipped: nothing is looked for'          $null $true  1 @{}  @{ skipped = '2.0.8' } @() '' ''
Check 'known bad wins over a map'               $bad  $true  1 @{}  @{} @('asked') '2.0.8' ''
Check 'known bad stays paused with a map'       $bad  $true  1 $on  @{} @() '2.0.8' ''
Check 'known bad after it was tried'            $bad  $true  1 @{}  @{ tried = '2.0.8' } @('asked') '2.0.8' '2.0.8'
Check 'listed: no map needed'                   $ok   $false 1 $on  @{} @() '' ''
exit $script:Fails
