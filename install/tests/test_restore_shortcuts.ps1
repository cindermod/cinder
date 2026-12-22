# Unit test of install.ps1's Restore-EntryPoints for Discord's shortcuts: the backup goes back; without
# one the shortcut starts Discord itself; what cannot be put back stays in the record, with the reason.
# Loads the functions from the script's syntax tree and runs them on real .lnk files in a temp folder;
# the registry (Restore-Protocol) is left out.
#   powershell -NoProfile -ExecutionPolicy Bypass -File install/tests/test_restore_shortcuts.ps1
Set-StrictMode -Version 2
$ErrorActionPreference = 'Stop'
$ast = [System.Management.Automation.Language.Parser]::ParseFile((Resolve-Path (Join-Path $PSScriptRoot '..\install.ps1')), [ref]$null, [ref]$null)
foreach ($name in 'Restore-EntryPoints', 'Discord-Own', 'Read-Shortcut', 'New-Shortcut', 'Current-Build', 'Phoenix-Builds', 'App-Exe') {
    $f = $ast.Find({ param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq $name }, $true)
    . ([scriptblock]::Create($f.Extent.Text))
}
function Act([string]$What, [scriptblock]$Do, [string]$Real) { & $Do }
function Restore-Protocol { }
$DryRun = $false
$fail = 0
function Check([string]$Name, $Got, $Want) {
    if ("$Got" -eq "$Want") { "PASS: $Name" } else { "FAIL: $Name`n   got  $Got`n   want $Want"; $script:fail++ }
}
$top = Join-Path ([IO.Path]::GetTempPath()) ('cinder-restore-test-' + [Guid]::NewGuid().ToString('N').Substring(0, 8))
New-Item -ItemType Directory -Force -Path $top | Out-Null
$top = (Get-Item -LiteralPath $top).FullName
$script:AppDir = "$top\Cinder\app"; $script:DiscordDir = "$top\Discord"; $script:AppExe = 'Discord.exe'; $script:LCfg = @{}
$lnk = "$top\Discord.lnk"; $backup = "$top\Cinder\takeover\shortcut-1.lnk"
function Put([string]$File) { New-Item -ItemType Directory -Force -Path (Split-Path $File) | Out-Null; [IO.File]::WriteAllText($File, 'x') }
# a Discord.lnk that Cinder took over, with DISCORD files there, and its backup or not
function Taken([string[]]$Discord, [bool]$WithBackup) {
    Get-ChildItem -LiteralPath $top -Force | Remove-Item -Recurse -Force
    Put "$script:AppDir\Cinder.exe"
    foreach ($d in $Discord) { Put "$script:DiscordDir\$d" }
    New-Shortcut $lnk "$script:AppDir\Cinder.exe" '' $script:AppDir 'Discord with Cinder' $null
    if ($WithBackup) { New-Shortcut $backup 'C:\Windows\notepad.exe' 'before' $top 'the original' $null }
    $script:Record = @{ takeover = @(@{ kind = 'shortcut'; path = $lnk; backup = $backup }, @{ kind = 'protocol' }) }
}
function Now { $s = Read-Shortcut $lnk; return ("$($s.target) $($s.args)".Trim()).Replace("$top\", '') }
function State { return "$(Now) | kept $(@($script:Record['takeover']).Count) | $($script:NotBack.Count) not back" }
try {
    Taken @('Discord.exe') $true; $null = Restore-EntryPoints
    Check 'the backup goes back' (State) 'C:\Windows\notepad.exe before | kept 0 | 0 not back'
    Taken @('Discord.exe', 'Update.exe', 'phoenix-2.0.9\Discord.exe') $false; $null = Restore-EntryPoints
    Check 'no backup: Discord''s own exe' (State) 'Discord\Discord.exe | kept 0 | 0 not back'
    Taken @('Update.exe') $false; $null = Restore-EntryPoints
    Check 'only its updater there' (State) 'Discord\Update.exe --processStart Discord.exe | kept 0 | 0 not back'
    Taken @('phoenix-2.0.9\Discord.exe') $false; $null = Restore-EntryPoints
    Check 'only the new app there' (State) 'Discord\phoenix-2.0.9\Discord.exe | kept 0 | 0 not back'

    Taken @() $false; $null = Restore-EntryPoints
    Check 'no backup and no Discord: kept' (State) 'Cinder\app\Cinder.exe | kept 1 | 1 not back'
    Check 'and it says what to do' ($script:NotBack[0]) "${lnk}: its backup is gone and Discord is not installed: install Discord, or delete this shortcut"
    Remove-Item -LiteralPath $lnk; $null = Restore-EntryPoints
    Check 'the second try, the shortcut deleted' (State) ' | kept 0 | 0 not back'

    Taken @('Discord.exe') $true
    $held = [IO.File]::Open($lnk, 'Open', 'ReadWrite', 'None')
    try { $null = Restore-EntryPoints } finally { $held.Dispose() }
    Check 'in use: kept, with its backup' "$(State) | $(Test-Path -LiteralPath $backup)" 'Cinder\app\Cinder.exe | kept 1 | 1 not back | True'
    $null = Restore-EntryPoints
    Check 'the second try' (State) 'C:\Windows\notepad.exe before | kept 0 | 0 not back'

    Taken @('Discord.exe') $false; New-Shortcut $lnk 'C:\Windows\notepad.exe' 'mine' $top 'changed since' $null; $null = Restore-EntryPoints
    Check 'one that no longer points at Cinder stays' (State) 'C:\Windows\notepad.exe mine | kept 0 | 0 not back'
} finally { Remove-Item -LiteralPath $top -Recurse -Force -ErrorAction SilentlyContinue }
exit $fail
