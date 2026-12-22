# Unit test of install.ps1's Remove-Cinder: what an uninstall takes along and what stays. Loads the
# function and its lists from the script's syntax tree and runs them for real on a temp folder and a
# registry key of its own, so nothing of the installer runs and the real Cinder is not touched.
#   powershell -NoProfile -ExecutionPolicy Bypass -File install/tests/test_uninstall_files.ps1
Set-StrictMode -Version 2
$ErrorActionPreference = 'Stop'
$script = Join-Path $PSScriptRoot '..\install.ps1'
$err = $null
$ast = [System.Management.Automation.Language.Parser]::ParseFile((Resolve-Path $script), [ref]$null, [ref]$err)
$fn = $ast.Find({ param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq 'Remove-Cinder' }, $true)
. ([scriptblock]::Create($fn.Extent.Text))
foreach ($name in 'CinderDirs', 'CinderFiles', 'CinderKeep') {
    $a = $ast.Find({ param($n) $n -is [System.Management.Automation.Language.AssignmentStatementAst] -and $n.Left.Extent.Text -eq "`$$name" }, $true)
    . ([scriptblock]::Create($a.Extent.Text))
}
function Act([string]$What, [scriptblock]$Do, [string]$Real) { & $Do }
function Get-RegValue([string]$Key, [string]$Name) { try { return (Get-ItemProperty -LiteralPath $Key -Name $Name -ErrorAction Stop).$Name } catch { return $null } }

$fail = 0
function Check([string]$Name, $Got, $Want) {
    if ("$Got" -ceq "$Want") { "PASS: $Name" } else { "FAIL: $Name`n   got  $Got`n   want $Want"; $script:fail++ }
}
$id = 'cinder-uninstall-test-' + [Guid]::NewGuid().ToString('N').Substring(0, 8)
$top = Join-Path ([IO.Path]::GetTempPath()) $id
$reg = "HKCU:\Software\$id"
$ours = @('app\Cinder.exe', 'app.prev\Cinder.exe', 'app.old\x', 'builds\phoenix-2.0.7\Discord.exe', 'updates\0.15.0\staged.json', 'takeover\shortcut-1.lnk',
    'launcher.json', 'launcher-state.json', 'watch.lock', 'launcher.lock', 'update.json', 'update.json.a1b2.tmp', 'update.lock',
    'update-stage.lock', 'install.json', 'install.log', 'install.ps1', 'install.ps1.a1b2.tmp', 'progress.txt')
$users = @('datastore.json', 'launcher.log', 'plugins\mine\index.js', 'settings.json', 'themes\a.css')
$never = @('canary\launcher.json', 'map-signing\key.dpapi', 'ptb\app\Cinder.exe')

function Left { return ((Get-ChildItem -LiteralPath $script:CinderHome -Force | Sort-Object Name | ForEach-Object { $_.Name }) -join ' ') }
function Run([string]$Side, [bool]$All) {
    $script:Side = $Side; $script:Purge = $All; $script:Record = @{ phoenix_owned = $null }
    $script:LnkName = $(if ($Side -eq 'stable') { 'Cinder' } else { 'Cinder PTB' })
    $script:CinderHome = Join-Path $top "Cinder$(if ($Side -ne 'stable') { "\$Side" })"
    $script:ProgramsDir = Join-Path $top 'programs'; $script:DesktopDir = Join-Path $top 'desktop'
    $script:RunKey = "$reg\Run"; $script:RunOnceKey = "$reg\RunOnce"; $script:UninstallKey = "$reg\Uninstall\Cinder$(if ($Side -ne 'stable') { "-$Side" })"
    foreach ($f in $ours + $users + $(if ($Side -eq 'stable') { $never })) {
        $p = Join-Path $script:CinderHome $f
        New-Item -ItemType Directory -Force -Path (Split-Path $p) | Out-Null; [IO.File]::WriteAllText($p, 'x')
    }
    New-Item -ItemType Directory -Force -Path "$top\outside" | Out-Null; [IO.File]::WriteAllText("$top\outside\source.js", 'x')
    New-Item -ItemType Junction -Path (Join-Path $script:CinderHome 'plugins\linked') -Value "$top\outside" | Out-Null
    foreach ($k in 'Run', 'RunOnce', 'Uninstall\Cinder', 'Uninstall\Cinder-ptb') { New-Item -Path "$reg\$k" -Force | Out-Null }
    foreach ($v in 'Cinder', 'Cinder PTB', 'Other') { Set-ItemProperty -LiteralPath "$reg\Run" -Name $v -Value x }
    foreach ($v in 'CinderUpdate', 'CinderUpdate-ptb', 'Other') { Set-ItemProperty -LiteralPath "$reg\RunOnce" -Name $v -Value x }
    Remove-Cinder
}
function Values([string]$Key) { return (((Get-Item -LiteralPath "$reg\$Key").Property | Sort-Object) -join ', ') }
try {
    Run 'stable' $false
    Check 'the settings, the log and what is not this Cinder stay' (Left) 'canary datastore.json launcher.log map-signing plugins ptb settings.json themes'
    Check 'its own sign-in entries go, others stay' "$(Values 'Run') | $(Values 'RunOnce')" 'Cinder PTB, Other | CinderUpdate-ptb, Other'
    Remove-Item -LiteralPath $script:CinderHome -Recurse -Force
    Run 'stable' $true
    Check 'purge: everything but the signing key and the other channels' (Left) 'canary map-signing ptb'
    Check 'a linked plugin folder is unlinked, not emptied' (Test-Path -LiteralPath "$top\outside\source.js") $true
    Check 'the signing key is whole' (Test-Path -LiteralPath (Join-Path $script:CinderHome 'map-signing\key.dpapi')) $true
    Run 'ptb' $true
    Check 'purge of PTB' (Left) ''
    Check 'PTB''s entries only' "$(Values 'Run') | $(Values 'RunOnce')" 'Cinder, Other | CinderUpdate, Other'
} finally {
    Remove-Item -LiteralPath $reg -Recurse -Force -ErrorAction SilentlyContinue
    Remove-Item -LiteralPath $top -Recurse -Force -ErrorAction SilentlyContinue
}
exit $fail
