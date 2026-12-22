# Unit test of install.ps1's Remove-Cinder: what an uninstall takes along and what stays. Loads the
# function and its lists from the script's syntax tree and runs them for real on a temp folder and a
# registry key of its own, so nothing of the installer runs and the real Cinder is not touched.
# Even so: run it in a VM or the Windows Sandbox, not on a PC with files that matter.
#   powershell -NoProfile -ExecutionPolicy Bypass -File install/tests/test_uninstall_files.ps1
Set-StrictMode -Version 2
$ErrorActionPreference = 'Stop'
$script = Join-Path $PSScriptRoot '..\install.ps1'
$err = $null
$ast = [System.Management.Automation.Language.Parser]::ParseFile((Resolve-Path $script), [ref]$null, [ref]$err)
foreach ($name in 'Remove-Cinder', 'Remove-UninstallEntry', 'Remove-EmptyFolder', 'Remove-OwnedPhoenix', 'Is-Link', 'App-Names', 'Files-In', 'Remove-App') {
    $fn = $ast.Find({ param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq $name }, $true)
    . ([scriptblock]::Create($fn.Extent.Text))
}
$DryRun = $false
foreach ($name in 'CinderDirs', 'CinderFiles', 'CinderData', 'CinderApps', 'CinderAppFiles') {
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
$ours = @('app\Cinder.exe', 'app.prev\Cinder.exe', 'app.old\Cinder.exe', 'builds\phoenix-2.0.7\Discord.exe', 'updates\0.15.0\staged.json',
    'launcher.json', 'launcher-state.json', 'watch.lock', 'launcher.lock', 'update.json', 'update.json.a1b2.tmp', 'update.lock',
    'update-stage.lock', 'install.json', 'install.log', 'install.ps1', 'install.ps1.a1b2.tmp', 'progress.txt')
$users = @('datastore.json', 'launcher.log', 'userplugins\mine\index.js', 'settings.json', 'themes\a.css')
$never = @('notes.txt', 'takeover\not given back.lnk', 'canary\launcher.json', 'map-signing\key.dpapi', 'ptb\app\Cinder.exe')

# (nothing, when the folder is gone)
function Left { return ((Get-ChildItem -LiteralPath $script:CinderHome -Force -ErrorAction SilentlyContinue | Sort-Object Name | ForEach-Object { $_.Name }) -join ' ') }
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
    New-Item -ItemType Junction -Path (Join-Path $script:CinderHome 'userplugins\linked') -Value "$top\outside" | Out-Null
    foreach ($k in 'Run', 'RunOnce', 'Uninstall\Cinder', 'Uninstall\Cinder-ptb') { New-Item -Path "$reg\$k" -Force | Out-Null }
    foreach ($v in 'Cinder', 'Cinder PTB', 'Other') { Set-ItemProperty -LiteralPath "$reg\Run" -Name $v -Value x }
    foreach ($v in 'CinderUpdate', 'CinderUpdate-ptb', 'Other') { Set-ItemProperty -LiteralPath "$reg\RunOnce" -Name $v -Value x }
    Remove-Cinder
    $script:before = "$(Test-Path -LiteralPath $script:UninstallKey) $(Test-Path -LiteralPath (Join-Path $script:CinderHome 'install.json')) $(Test-Path -LiteralPath (Join-Path $script:CinderHome 'install.ps1'))"
    Remove-UninstallEntry
}
function Values([string]$Key) { return (((Get-Item -LiteralPath "$reg\$Key").Property | Sort-Object) -join ', ') }
try {
    Run 'stable' $false
    Check 'the settings, the log and what is not this Cinder stay' (Left) 'canary datastore.json launcher.log map-signing notes.txt ptb settings.json takeover themes userplugins'
    Check 'its own sign-in entries go, others stay' "$(Values 'Run') | $(Values 'RunOnce')" 'Cinder PTB, Other | CinderUpdate-ptb, Other'
    Check 'the entry, the record and the script were there until the end' $script:before 'True True True'
    Check 'and then its own entry goes' "$(Test-Path -LiteralPath $script:UninstallKey) $(Test-Path -LiteralPath "$reg\Uninstall\Cinder-ptb")" 'False True'
    # a file something still uses: the uninstall stops, and the entry is still there
    $held = Join-Path $script:CinderHome 'builds\phoenix-2.0.9\held.dll'; New-Item -ItemType Directory -Force -Path (Split-Path $held) | Out-Null
    foreach ($k in 'Uninstall\Cinder') { New-Item -Path "$reg\$k" -Force | Out-Null }
    $h = [IO.File]::Open($held, 'Create', 'ReadWrite', 'None'); $said = 'went on'
    try { Remove-Cinder; Remove-UninstallEntry } catch { $said = 'stopped' } finally { $h.Dispose() }
    Check 'a file in use: stopped, the entry stays' "$said $(Test-Path -LiteralPath $script:UninstallKey)" 'stopped True'
    Remove-Cinder; Remove-UninstallEntry
    Check 'the second try finishes' "$(Test-Path -LiteralPath $script:UninstallKey) $(Test-Path -LiteralPath (Join-Path $script:CinderHome 'builds'))" 'False False'
    # every step fails once, alone and with all later ones: the entry in Windows' settings is still there, and
    # the second try finishes. Act reads names of its own ($script:FailAt): it is called from the code under test,
    # whose variables ($n in Remove-Cinder) PowerShell would find before the ones here.
    ${function:Act-Real} = ${function:Act}
    foreach ($rest in $false, $true) {
        $bad = @(); $n = 0
        while ($true) {
            $n++
            foreach ($f in 'app\Cinder.exe', 'builds\phoenix-2.0.9\x.dll', 'install.json', 'install.ps1', 'launcher.json') {
                $p = Join-Path $script:CinderHome $f; New-Item -ItemType Directory -Force -Path (Split-Path $p) | Out-Null; [IO.File]::WriteAllText($p, 'x') }
            New-Item -Path $script:UninstallKey -Force | Out-Null
            $script:Now1 = 0; $script:Names1 = @(); $script:FailAt = $n; $script:FailLater = $rest
            function Act([string]$What, [scriptblock]$Do, [string]$Real) {
                $script:Now1++; $script:Names1 += $What
                if ($script:Now1 -eq $script:FailAt -or ($script:FailLater -and $script:Now1 -gt $script:FailAt)) { throw "made up: $What" }
                & $Do
            }
            $said = 'done'; try { $null = Remove-Cinder; $null = Remove-UninstallEntry } catch { $said = 'stopped' }
            ${function:Act} = ${function:Act-Real}
            if ($script:Now1 -lt $n) { break }
            if ($said -ne 'stopped' -or -not (Test-Path -LiteralPath $script:UninstallKey)) { $bad += "$n $said ($($script:Names1[$n - 1]))" }
            $null = Remove-Cinder; $null = Remove-UninstallEntry
            if ((Test-Path -LiteralPath $script:UninstallKey) -or (Test-Path -LiteralPath (Join-Path $script:CinderHome 'app')) -or (Test-Path -LiteralPath (Join-Path $script:CinderHome 'install.json'))) { $bad += "$n afterwards" }
        }
        # (app, builds, launcher.json, takeover, install.json, install.ps1 and the entry)
        Check "each of the 7 steps fails$(if ($rest) { ', with all later ones' })" "$($n - 1) $($bad -join '; ')" '7 '
    }
    # a file of the user's in Cinder's own folder stays, and is named
    $p = Join-Path $script:CinderHome 'app\mine.txt'; New-Item -ItemType Directory -Force -Path (Split-Path $p) | Out-Null
    [IO.File]::WriteAllText($p, 'mine'); [IO.File]::WriteAllText((Join-Path $script:CinderHome 'app\Cinder.exe'), 'x')
    Remove-Cinder; Remove-UninstallEntry
    Check 'a file of the user''s in app stays, Cinder''s goes' "$([IO.File]::ReadAllText($p)) $(Test-Path -LiteralPath (Join-Path $script:CinderHome 'app\Cinder.exe'))" 'mine False'
    Check 'and is named' $script:StayedInApp "$(Join-Path $script:CinderHome 'app'): mine.txt"
    Remove-Item -LiteralPath $script:CinderHome -Recurse -Force
    Run 'stable' $true
    Check 'purge: only what Cinder makes' (Left) 'canary map-signing notes.txt ptb takeover'
    Check 'and what stayed is named' $script:StayedBehind 'map-signing, notes.txt, takeover'
    Check 'a linked plugin folder is unlinked, not emptied' (Test-Path -LiteralPath "$top\outside\source.js") $true
    Check 'the signing key is whole' (Test-Path -LiteralPath (Join-Path $script:CinderHome 'map-signing\key.dpapi')) $true
    foreach ($f in 'phoenix-2.0.9\Discord.exe', 'phoenix-2.0.10.partial\x', 'install-state\phoenix.toml', '.cinder-phoenix', 'my films\a.mkv') {
        $p = Join-Path "$top\own" $f; New-Item -ItemType Directory -Force -Path (Split-Path $p) | Out-Null; [IO.File]::WriteAllText($p, 'x')
    }
    Remove-OwnedPhoenix "$top\own"
    Check 'and that is said' $script:StayedInPhoenix "$top\own: my films"
    Check 'a downloaded Phoenix goes, what else is in its folder stays' ((Get-ChildItem -LiteralPath "$top\own" -Force | ForEach-Object { $_.Name }) -join ' ') 'my films'
    # names of files that are folders, and the other way round: somebody else's, also with purge
    foreach ($f in 'settings.json\child.txt', 'launcher.log\child.txt', 'launcher.json\child.txt') {
        $p = Join-Path $script:CinderHome $f; New-Item -ItemType Directory -Force -Path (Split-Path $p) | Out-Null; [IO.File]::WriteAllText($p, 'mine')
    }
    [IO.File]::WriteAllText((Join-Path $script:CinderHome 'themes'), 'mine'); [IO.File]::WriteAllText((Join-Path $script:CinderHome 'updates'), 'mine')
    foreach ($try in 1, 2) { $null = Remove-Cinder }
    Check 'a folder with the name of a file stays, twice' ((('settings.json\child.txt', 'launcher.log\child.txt', 'launcher.json\child.txt', 'themes', 'updates') | ForEach-Object { [IO.File]::ReadAllText((Join-Path $script:CinderHome $_)) }) -join ' ') 'mine mine mine mine mine'
    Check 'and is named' $script:StayedBehind 'launcher.json, launcher.log, map-signing, notes.txt, settings.json, takeover, themes, updates'
    Run 'ptb' $true
    Check 'purge of PTB' (Left) ''
    Check 'PTB''s entries only' "$(Values 'Run') | $(Values 'RunOnce')" 'Cinder, Other | CinderUpdate, Other'
} finally {
    Remove-Item -LiteralPath $reg -Recurse -Force -ErrorAction SilentlyContinue
    Remove-Item -LiteralPath $top -Recurse -Force -ErrorAction SilentlyContinue
}
exit $fail
