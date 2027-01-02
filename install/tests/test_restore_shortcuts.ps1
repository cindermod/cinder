# Unit test of install.ps1's Restore-EntryPoints for Discord's shortcuts: the backup goes back; without
# one the shortcut starts Discord itself; what cannot be put back stays in the record, with the reason.
# A broken or missing record is not "nothing to do": what really opens Cinder counts. Loads the functions
# from the script's syntax tree and runs them on real .lnk files in a temp folder and a registry key of
# its own.
#   powershell -NoProfile -ExecutionPolicy Bypass -File install/tests/test_restore_shortcuts.ps1
# It really deletes, so nothing below runs on a PC that somebody uses: only on GitHub Actions, or in a virtual machine
# made for this whose user is called "cinder".
if (-not ($env:GITHUB_ACTIONS -eq 'true' -and $env:RUNNER_ENVIRONMENT -eq 'github-hosted' -and $env:USERNAME -eq 'runneradmin') -and
    ((Get-CimInstance Win32_ComputerSystem).Model -ne 'Virtual Machine' -or $env:USERNAME -ne 'cinder')) {
    'refused: only on GitHub Actions, or in a virtual machine for tests with the user "cinder"'; exit 2
}
Set-StrictMode -Version 2
$ErrorActionPreference = 'Stop'
$ast = [System.Management.Automation.Language.Parser]::ParseFile((Resolve-Path (Join-Path $PSScriptRoot '..\install.ps1')), [ref]$null, [ref]$null)
. (Join-Path $PSScriptRoot 'copied.ps1'); . ([scriptblock]::Create((Not-Copied $ast)))
foreach ($name in 'Find-DiscordLinks', 'Discord-StartupCommand', 'Set-DiscordStartup', 'Startup-InCinder', 'Startup-Flags', 'Set-Startup', 'Startup-ToCinder', 'Startup-ToDiscord', 'Restore-EntryPoints', 'Is-OurBackup', 'Is-There', 'Is-Link', 'Raw-Path', 'Discord-Own', 'Plain-Folder', 'Surely-Gone', 'Discord-Gone', 'Gone-Discord', 'Read-Shortcut', 'Opens-Cinder', 'Is-OurExe', 'New-Shortcut', 'Menu-Icon', 'Set-ReadOnly', 'Current-Build', 'Phoenix-Builds', 'App-Exe',
        'Taken-Shortcuts', 'Check-ShortcutBackup', 'Remove-Backup', 'Remove-Later', 'Keep-Once', 'Copy-Whole', 'Discord-Shortcuts', 'Set-EntryPoints', 'Set-OwnIcons', 'New-DiscordPlace', 'Discord-Icon', 'Save-Takeover', 'Save-Json', 'Read-Json', 'To-Hash', 'Restore-Protocol', 'Proto-Now', 'Proto-Before', 'Into-Cinder', 'Prop', 'Remove-ProtoValue', 'Gone-Lines') {
    $f = $ast.Find({ param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq $name }, $true)
    . ([scriptblock]::Create($f.Extent.Text))
}
$f = $ast.Find({ param($n) $n -is [System.Management.Automation.Language.AssignmentStatementAst] -and $n.Left.Extent.Text -eq '$DiscordLnks' }, $true)
. ([scriptblock]::Create($f.Extent.Text))
# ($lnk below is one of the known places in the first half of this)
$places = $DiscordLnks; $DiscordLnks = { @(& $places) + $lnk }
function Act([string]$What, [scriptblock]$Do, [string]$Real) { & $Do }
function Short([string]$Path) { return $Path }
function Log { }
function Get-RegValue([string]$Key, [string]$Name) { try { return (Get-ItemProperty -LiteralPath $Key -Name $Name -ErrorAction Stop).$Name } catch { return $null } }
$DryRun = $false; $Update = $false; $script:Gone = @(); $script:LeaveGone = @()
$fail = 0
function Check([string]$Name, $Got, $Want) {
    if ("$Got" -eq "$Want") { "PASS: $Name" } else { "FAIL: $Name`n   got  $Got`n   want $Want"; $script:fail++ }
}
$top = Join-Path ([IO.Path]::GetTempPath()) ('cinder-restore-test-' + [Guid]::NewGuid().ToString('N').Substring(0, 8))
New-Item -ItemType Directory -Force -Path $top | Out-Null
$top = (Get-Item -LiteralPath $top).FullName
$script:AppDir = "$top\Cinder\app"; $script:DiscordDir = "$top\Discord"; $script:AppExe = 'Discord.exe'; $script:LCfg = @{}
$script:CinderHome = "$top\Cinder"; $script:Side = 'stable'
$script:ProgramsDir = "$top\programs"; $script:DesktopDir = "$top\desktop"; $script:TaskbarDir = "$top\taskbar"
$reg = 'HKCU:\Software\' + (Split-Path -Leaf $top)
$script:RunKey = "$reg\Run"
$script:ProtoRoot = "$reg\discord"; $script:ProtoKey = "$($script:ProtoRoot)\shell\open\command"; $script:ProtoIcon = "$($script:ProtoRoot)\DefaultIcon"
function Url([string]$Command) {
    foreach ($k in @($script:ProtoKey, $Command), @($script:ProtoIcon, $Command)) { New-Item -Path $k[0] -Force | Out-Null; Set-ItemProperty -LiteralPath $k[0] -Name '(default)' -Value $k[1] }
}
function UrlNow { $c = (Proto-Now).command; if ($null -eq $c) { return 'none' }; return $c.Replace("$top\", '') }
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

    # an uninstall after Discord's own: what opens Cinder goes, and nothing that opens a Discord that is gone comes back
    foreach ($old in 'its copy', 'no copy', 'the icon is gone') {
        Taken @() ($old -ne 'no copy'); if ($old -ne 'no copy') { New-Shortcut $backup "$script:DiscordDir\Discord.exe" 'before' $top 'the original' $null }
        [IO.File]::SetAttributes($lnk, 'ReadOnly'); if ($old -eq 'the icon is gone') { Remove-Item -LiteralPath $lnk -Force }
        $null = Restore-EntryPoints -Leaving
        Check "Discord is gone too, $old" "$(Test-Path -LiteralPath $lnk) $(Test-Path -LiteralPath $backup) | $(State) | $($script:Gone.Count)" 'False False |  | kept 0 | 0 not back | 0'
    }
    Taken @() $true; $null = Restore-EntryPoints -Leaving
    Check 'Discord is gone, and the icon opened something else before Cinder' (State) 'C:\Windows\notepad.exe before | kept 0 | 0 not back'
    Taken @() $false; New-Shortcut $lnk 'C:\Windows\notepad.exe' 'mine' $top 'changed since' $null; $null = Restore-EntryPoints -Leaving
    Check 'Discord is gone, and the icon is the user''s by now' (State) 'C:\Windows\notepad.exe mine | kept 0 | 0 not back'
    Taken @() $true; [IO.File]::WriteAllText($backup, 'hi'); $null = Restore-EntryPoints -Leaving
    Check 'Discord is gone, and the copy can''t be read' "$(State) | $(Test-Path -LiteralPath $backup)" 'Cinder\app\Cinder.exe | kept 1 | 1 not back | True'
    Taken @('phoenix-2.0.9\Discord.exe') $true; New-Shortcut $backup "$script:DiscordDir\Discord.exe" 'before' $top 'x' $null; $null = Restore-EntryPoints -Leaving
    Check 'only the Discord it opened is gone' (State) 'Discord\phoenix-2.0.9\Discord.exe | kept 0 | 0 not back'
    # what an uninstall of Discord can leave in its folder
    Taken @('app.ico', 'phoenix-2.0.9\left.txt') $true; New-Shortcut $backup "$script:DiscordDir\phoenix-2.0.9\Discord.exe" 'before' $top 'x' $null; $null = Restore-EntryPoints -Leaving
    Check 'Discord is gone, but its folder is still there' "$(Test-Path -LiteralPath $lnk) | $(State)" 'False |  | kept 0 | 0 not back'
    Taken @('Update.exe') $false; $null = Restore-EntryPoints -Leaving
    Check 'only its updater there, an uninstall' (State) 'Discord\Update.exe --processStart Discord.exe | kept 0 | 0 not back'
    # a build whose program has another name, which only discord-packaging.json says
    foreach ($json in '{"runtime_executable": "Other.exe"}', '{') {
        Taken @('phoenix-2.0.9\Other.exe') $false; [IO.File]::WriteAllText("$script:DiscordDir\phoenix-2.0.9\discord-packaging.json", $json); $null = Restore-EntryPoints -Leaving
        Check "Discord's program has another name: $json" (State) $(if ($json -eq '{') { 'Cinder\app\Cinder.exe | kept 1 | 1 not back' } else { 'Discord\phoenix-2.0.9\Other.exe | kept 0 | 0 not back' })
    }
    # Discord can't be seen, but isn't gone for sure: its folder (or one in it) is a link to a drive that is away, or can't be looked into
    foreach ($why in 'a link', 'a link in it', 'a link to an empty folder', 'a link to an empty folder in it', 'locked', 'locked in it') { foreach ($with in $true, $false) {
        Taken @() $with; $at = "$script:DiscordDir$(if ($why -like '*in it') { '\phoenix-2.0.9' })"; New-Item -ItemType Directory -Force -Path (Split-Path $at) | Out-Null
        if ($with) { New-Shortcut $backup "$at\Discord.exe" 'before' $top 'the original' $null }
        if ($why -like 'a link*') { New-Item -ItemType Directory -Path "$top\far" | Out-Null; New-Item -ItemType Junction -Path $at -Value "$top\far" | Out-Null; if ($why -notlike '*empty*') { [IO.Directory]::Move("$top\far", "$top\away") } }
        else { New-Item -ItemType Directory -Path $at | Out-Null; $null = & icacls.exe $at /deny '*S-1-1-0:(RD)' }
        try { $null = Restore-EntryPoints -Leaving }
        finally { if ($why -like 'a link*') { [IO.Directory]::Delete($at) } else { $null = & icacls.exe $at /remove:d '*S-1-1-0' } }
        Check "Discord can't be seen: $why, with its copy: $with" (State) $(if ($with) { "$($at.Replace("$top\", ''))\Discord.exe before | kept 0 | 0 not back" } else { 'Cinder\app\Cinder.exe | kept 1 | 1 not back' })
    } }
    # the copy of Discord that Cinder downloaded: removed too, kept, away (its folder is a link, or on a drive that isn't there), or not marked as Cinder's (then it stays)
    foreach ($copy in 'removed too', 'kept', 'gone already', 'away', 'a link', 'on a drive', 'not marked') {
        Taken @() $true; $phx = "$top\Cinder$(if ($copy -eq 'on a drive') { '\drive' })\phoenix"; $script:Record['phoenix_owned'] = $phx; New-Shortcut $backup "$phx\phoenix-2.0.9\Discord.exe" 'before' $top 'the original' $null
        if ($copy -notin 'gone already', 'on a drive') { Put "$phx\phoenix-2.0.9\Discord.exe"; if ($copy -ne 'not marked') { Put "$phx\.cinder-phoenix" } }
        if ($copy -in 'away', 'a link') { [IO.Directory]::Move($phx, "$top\far"); New-Item -ItemType Junction -Path $phx -Value "$top\far" | Out-Null; if ($copy -eq 'away') { [IO.Directory]::Move("$top\far", "$top\away") } }
        try { $null = Restore-EntryPoints -Leaving ($copy -notin 'kept', 'gone already') } finally { if ($copy -in 'away', 'a link') { [IO.Directory]::Delete($phx) } }
        Check "the downloaded copy: $copy" "$(Test-Path -LiteralPath $lnk) | $(State)" $(if ($copy -in 'removed too', 'gone already') { 'False |  | kept 0 | 0 not back' } else { "True | $($phx.Replace("$top\", ''))\phoenix-2.0.9\Discord.exe before | kept 0 | 0 not back" })
    }

    # an update that was cut short: Windows wrote the program from before it into the icon
    foreach ($with in $true, $false) {
        Taken @('Discord.exe') $with; New-Shortcut $lnk "$script:AppDir.prev\Cinder.exe" '' "$script:AppDir.prev" 'x' $null; $null = Restore-EntryPoints
        Check "it opens the Cinder from before an update, with its backup: $with" (State) "$(if ($with) { 'C:\Windows\notepad.exe before' } else { 'Discord\Discord.exe' }) | kept 0 | 0 not back"
    }
    # a saved copy that opens Cinder itself is not Discord's icon
    foreach ($folder in 'app', 'app.prev') {
        Taken @('Discord.exe') $true; New-Shortcut $backup "$top\Cinder\$folder\Cinder.exe" '' $top 'x' $null; $null = Restore-EntryPoints
        Check "its saved copy opens $folder\Cinder.exe: not used, and kept" "$(State) | $(Test-Path -LiteralPath $backup)" 'Cinder\app\Cinder.exe | kept 1 | 1 not back | True'
    }

    Taken @('Discord.exe') $true
    $held = [IO.File]::Open($lnk, 'Open', 'ReadWrite', 'None')
    try { $null = Restore-EntryPoints } finally { $held.Dispose() }
    Check 'in use: kept, with its backup' "$(State) | $(Test-Path -LiteralPath $backup)" 'Cinder\app\Cinder.exe | kept 1 | 1 not back | True'
    $null = Restore-EntryPoints
    Check 'the second try' (State) 'C:\Windows\notepad.exe before | kept 0 | 0 not back'

    Taken @('Discord.exe') $false; New-Shortcut $lnk 'C:\Windows\notepad.exe' 'mine' $top 'changed since' $null; $null = Restore-EntryPoints
    Check 'one that no longer points at Cinder stays' (State) 'C:\Windows\notepad.exe mine | kept 0 | 0 not back'

    # opens fine, but is no shortcut that can be read: not known to be Cinder's, so left alone
    foreach ($how in 'text', 'empty', 'cut off') {
        Taken @('Discord.exe') $true
        $bytes = [IO.File]::ReadAllBytes($lnk)
        $new = @{ 'text' = [byte[]](104, 105); 'empty' = (New-Object byte[] 0); 'cut off' = [byte[]]$bytes[0..90] }[$how]
        [IO.File]::WriteAllBytes($lnk, $new)
        $was = [Convert]::ToBase64String([IO.File]::ReadAllBytes($lnk)); $null = Restore-EntryPoints
        Check "unreadable ($how): left alone, kept, said" "$([Convert]::ToBase64String([IO.File]::ReadAllBytes($lnk)) -ceq $was) | kept $(@($script:Record['takeover']).Count) | $(Test-Path -LiteralPath $backup) | $($script:NotBack[0].Replace("$top\", ''))" 'True | kept 1 | True | Discord.lnk: it cannot be read, so it is not known where it points: delete it if you do not need it'
    }
    Taken @('Update.exe') $false; New-Item -ItemType Directory -Force -Path "$script:DiscordDir\Discord.exe" | Out-Null; $null = Restore-EntryPoints
    Check 'a folder called Discord.exe is not Discord' (State) 'Discord\Update.exe --processStart Discord.exe | kept 0 | 0 not back'

    # a backup that is no shortcut is not written over the live one, and stays
    foreach ($how in 'empty', 'text', 'points at Cinder') {
        Taken @('Discord.exe') $true
        if ($how -eq 'points at Cinder') { New-Shortcut $backup "$script:AppDir\Cinder.exe" '' $top 'x' $null } else { [IO.File]::WriteAllText($backup, $(if ($how -eq 'text') { 'hi' } else { '' })) }
        $was = [Convert]::ToBase64String([IO.File]::ReadAllBytes($backup)); $null = Restore-EntryPoints
        Check "a bad backup ($how): nothing is replaced or lost" "$(State) | $([Convert]::ToBase64String([IO.File]::ReadAllBytes($backup)) -ceq $was)" 'Cinder\app\Cinder.exe | kept 1 | 1 not back | True'
        Move-Item -LiteralPath $backup "$backup.aside"; $null = Restore-EntryPoints
        Check "moved away ($how): Discord's own" (State) 'Discord\Discord.exe | kept 0 | 0 not back'
    }
    # a record that names a file outside Cinder's folder: it can be read, but is not Cinder's to delete
    Taken @('Discord.exe') $false; New-Shortcut "$top\mine.lnk" 'C:\Windows\notepad.exe' 'mine' $top 'x' $null
    $script:Record = @{ takeover = @(@{ kind = 'shortcut'; path = $lnk; backup = "$top\mine.lnk" }) }; $null = Restore-EntryPoints
    Check 'a backup outside takeover is not used or deleted' "$(State) | $(Test-Path -LiteralPath "$top\mine.lnk")" 'Discord\Discord.exe | kept 0 | 0 not back | True'
    # a path that is none of the places Discord's shortcuts are in: nothing is written or changed there, and it is said
    foreach ($there in $false, $true) {
        Taken @('Discord.exe') $true; $else = "$top\else\Discord.lnk"
        if ($there) { New-Shortcut $else "$script:AppDir\Cinder.exe" '' $top 'x' $null }
        $script:Record = @{ takeover = @(@{ kind = 'shortcut'; path = $else; backup = $backup }) }; Remove-Item -LiteralPath $lnk; $null = Restore-EntryPoints
        Check "a place Cinder doesn't know, a shortcut there: $there" "$(Test-Path -LiteralPath $else) | $((Read-Shortcut $else).target.Replace("$top\", '')) | kept $(@($script:Record['takeover']).Count) | $($script:NotBack.Count) not back | $(Test-Path -LiteralPath $backup) | $((Gone-Lines).Replace("$top\", ''))" "$there | $(if ($there) { 'Cinder\app\Cinder.exe' }) | kept 1 | 0 not back | True | The shortcut else\Discord.lnk was left as it is: Cinder only restores shortcuts in the places it knows. Its saved copy is Cinder\takeover\shortcut-1.lnk"
    }
    Taken @('Discord.exe') $false; Remove-Item -LiteralPath $lnk
    $script:Record = @{ takeover = @(@{ kind = 'shortcut'; path = $lnk; backup = "$top\Cinder\takeover\..\mine.lnk" }) }; New-Shortcut "$top\Cinder\mine.lnk" 'C:\Windows\notepad.exe' 'mine' $top 'x' $null; $null = Restore-EntryPoints
    Check 'gone, and its backup is somewhere else' "$(Test-Path -LiteralPath $lnk) | kept $(@($script:Record['takeover']).Count) | $(@(Gone-Lines).Count) said" 'False | kept 1 | 1 said'
    # what the original opened went away with an update of Discord: Discord's own exe. Something of the user's comes back as it was
    foreach ($to in 'app-1.0.9\Discord.exe', 'Update.exe') {
        Taken @('Discord.exe') $true; New-Shortcut $backup "$script:DiscordDir\$to" 'before' $top 'x' $null; $null = Restore-EntryPoints
        Check "the original opened $to, which is gone" "$(State) | $(Test-Path -LiteralPath $backup)" 'Discord\Discord.exe | kept 0 | 0 not back | False'
    }
    Taken @('Discord.exe', 'Update.exe') $true; New-Shortcut $backup "$script:DiscordDir\Update.exe" '--processStart Discord.exe' $top 'x' $null; $null = Restore-EntryPoints
    Check 'what the original opened is there: the original' (State) 'Discord\Update.exe --processStart Discord.exe | kept 0 | 0 not back'
    Taken @() $true; New-Shortcut $backup "$script:DiscordDir\Update.exe" 'before' $top 'x' $null; $null = Restore-EntryPoints
    Check 'no Discord at all: the original' (State) 'Discord\Update.exe before | kept 0 | 0 not back'
    Taken @('Discord.exe') $true; New-Shortcut $backup "$top\Discord tools\mine.exe" 'before' $top 'x' $null; $null = Restore-EntryPoints
    Check 'something of the user''s that is gone: the original' (State) 'Discord tools\mine.exe before | kept 0 | 0 not back'

    # what Cinder.exe saved beside the original goes with it, and nothing else does
    $later = 'shortcut-1.lnk.kept-1', 'shortcut-1.lnk.kept-12', 'shortcut-1.lnk.new-4711', 'shortcut-1.lnk.part', 'shortcut-1.lnk.0a1b2c3d.part'
    $others = 'shortcut-1.lnk.kept-1.txt', 'shortcut-1.lnk.kept-x', 'shortcut-11.lnk.kept-1', 'shortcut-2.lnk.kept-1', 'xshortcut-1.lnk.kept-1', 'shortcut-1xlnk.kept-1', 'shortcut-1.lnk.mine.part'
    function Saved { return @(Get-ChildItem -LiteralPath "$script:CinderHome\takeover" -Force | ForEach-Object { $_.Name } | Sort-Object) -join ' ' }
    foreach ($how in 'restored', 'its own now', 'not possible') {
        Taken @('Discord.exe') $true; foreach ($n in $later + $others) { Put "$script:CinderHome\takeover\$n" }
        New-Item -ItemType Directory -Path "$script:CinderHome\takeover\shortcut-1.lnk.kept-3" | Out-Null
        if ($how -eq 'its own now') { New-Shortcut $lnk "$script:DiscordDir\Discord.exe" '' $top 'x' $null }
        if ($how -eq 'not possible') { [IO.File]::WriteAllText($backup, 'hi') }
        $null = Restore-EntryPoints
        $want = $others + 'shortcut-1.lnk.kept-3' + $(if ($how -ne 'restored') { 'shortcut-1.lnk' }) + $(if ($how -eq 'not possible') { $later })
        Check "Discord's later versions, $how" (Saved) (@($want | Where-Object { $_ } | Sort-Object) -join ' ')
    }
    Taken @('Discord.exe') $true; Put "$top\mine.lnk"; Put "$top\mine.lnk.kept-1"
    $script:Record = @{ takeover = @(@{ kind = 'shortcut'; path = $lnk; backup = "$top\mine.lnk" }) }; $null = Restore-EntryPoints
    Check 'and only in Cinder''s own folder' "$(Test-Path -LiteralPath "$top\mine.lnk.kept-1")" 'True'

    # the one in the Start menu that Discord made, after the install or over the one Cinder made: Cinder.exe saved it as start-menu.lnk
    $menu = "$top\programs\Discord.lnk"; $menuSaved = "$script:CinderHome\takeover\start-menu.lnk"
    function Menu([string[]]$Discord, [bool]$Created, [bool]$Saved) {
        Taken $Discord $false; Remove-Item -LiteralPath $lnk
        New-Shortcut $menu "$script:AppDir\Cinder.exe" '' $script:AppDir 'Discord with Cinder' $null; [void](Set-ReadOnly $menu $true)
        if ($Saved) { New-Shortcut $menuSaved "$script:DiscordDir\Discord.exe" '' $top 'x' $null; Put "$menuSaved.kept-1"; Put "$menuSaved.new-4711" }
        $script:Record = @{ takeover = @(@{ kind = 'protocol' }) + @(if ($Created) { @{ kind = 'shortcut'; path = $menu; backup = ''; created = $true; locked = $true } }) }
    }
    function MenuNow {
        $s = if (Test-Path -LiteralPath $menu) { "$((Read-Shortcut $menu).target.Replace("$top\", ''))$(if ([IO.File]::GetAttributes($menu) -band [IO.FileAttributes]::ReadOnly) { ', read-only' })" } else { 'none' }
        return "$s | kept $(@($script:Record['takeover']).Count) | $($script:NotBack.Count) not back | $(@(Get-ChildItem -LiteralPath "$script:CinderHome\takeover" -Force -ErrorAction SilentlyContinue).Count) saved"
    }
    foreach ($created in $true, $false) {
        Menu @('Discord.exe') $created $true; $null = Restore-EntryPoints
        Check "Discord made the one in the Start menu, Cinder's before it: $created" (MenuNow) 'Discord\Discord.exe | kept 0 | 0 not back | 0 saved'
        Menu @() $created $true; $null = Restore-EntryPoints
        Check "and Discord is gone: $created" (MenuNow) 'none | kept 0 | 0 not back | 0 saved'
        Menu @('Discord.exe') $created $true; New-Shortcut $menu 'C:\Windows\notepad.exe' '' $top 'x' $null; if ($created) { [IO.File]::SetAttributes($menu, 'ReadOnly') }; $null = Restore-EntryPoints
        Check "and it is the user's by now: $created" (MenuNow) 'C:\Windows\notepad.exe | kept 0 | 0 not back | 0 saved'
        Menu @('Discord.exe') $created $true; Remove-Item -LiteralPath $menu -Force; $null = Restore-EntryPoints
        Check "and it was deleted: $created" (MenuNow) 'none | kept 0 | 0 not back | 0 saved'
    }
    foreach ($created in $true, $false) {
        Menu @('Discord.exe', 'Update.exe') $created $true; New-Shortcut $menuSaved "$script:DiscordDir\Update.exe" '--theirs' $top 'x' $null
        $was = [Convert]::ToBase64String([IO.File]::ReadAllBytes($menuSaved)); $null = Restore-EntryPoints
        Check "Discord's own comes back as it was: $created" "$([Convert]::ToBase64String([IO.File]::ReadAllBytes($menu)) -ceq $was) | $(MenuNow)" 'True | Discord\Update.exe | kept 0 | 0 not back | 0 saved'
        Menu @('Discord.exe') $created $true; New-Shortcut $menuSaved "$script:DiscordDir\app-1.0.9\Discord.exe" '' $top 'x' $null; $null = Restore-EntryPoints
        Check "what it opened is gone: $created" (MenuNow) 'Discord\Discord.exe | kept 0 | 0 not back | 0 saved'
        Menu @('Discord.exe') $created $true; [IO.File]::WriteAllText($menuSaved, 'hi'); $null = Restore-EntryPoints
        Check "it is no shortcut: $created" (MenuNow) 'Discord\Discord.exe | kept 0 | 0 not back | 0 saved'
    }
    # and in an uninstall after Discord's own
    foreach ($created in $true, $false) {
        Menu @() $created $true; $null = Restore-EntryPoints -Leaving
        Check "an uninstall, and Discord is gone: $created" (MenuNow) 'none | kept 0 | 0 not back | 0 saved'
        Menu @() $created $true; New-Shortcut $menuSaved 'C:\Windows\notepad.exe' '' $top 'x' $null; $null = Restore-EntryPoints -Leaving
        Check "it opened something else: $created" (MenuNow) 'C:\Windows\notepad.exe | kept 0 | 0 not back | 0 saved'
        Menu @() $created $true; [IO.File]::WriteAllText($menuSaved, 'hi'); $null = Restore-EntryPoints -Leaving
        Check "Discord is gone, and it is no shortcut: $created" (MenuNow) 'none | kept 0 | 0 not back | 0 saved'
        Menu @() $created $true; New-Item -ItemType Directory -Path "$top\far" | Out-Null; New-Item -ItemType Junction -Path $script:DiscordDir -Value "$top\far" | Out-Null; [IO.Directory]::Move("$top\far", "$top\away")
        try { $null = Restore-EntryPoints -Leaving } finally { [IO.Directory]::Delete($script:DiscordDir) }
        Check "Discord can't be seen: $created" (MenuNow) 'Discord\Discord.exe | kept 0 | 0 not back | 0 saved'
        foreach ($copyToo in $true, $false) {
            Menu @() $created $true; $phx = "$top\Cinder\phoenix"; $script:Record['phoenix_owned'] = $phx; Put "$phx\phoenix-2.0.9\Discord.exe"; Put "$phx\.cinder-phoenix"
            New-Shortcut $menuSaved "$phx\phoenix-2.0.9\Discord.exe" '' $top 'x' $null; $null = Restore-EntryPoints -Leaving $copyToo
            Check "it opened the downloaded copy, which goes too: $copyToo, $created" (MenuNow) "$(if ($copyToo) { 'none' } else { 'Cinder\phoenix\phoenix-2.0.9\Discord.exe' }) | kept 0 | 0 not back | 0 saved"
        }
    }
    Menu @('Discord.exe') $true $false; $null = Restore-EntryPoints
    Check 'only Cinder made it: it goes' (MenuNow) 'none | kept 0 | 0 not back | 0 saved'
    Menu @('Discord.exe') $true $true; $held = [IO.File]::Open($menu, 'Open', 'Read', 'None')
    try { $null = Restore-EntryPoints } finally { $held.Dispose() }
    Check 'in use: what is needed for a second try stays' (MenuNow) 'Cinder\app\Cinder.exe, read-only | kept 1 | 1 not back | 3 saved'
    $null = Restore-EntryPoints
    Check 'and the second try' (MenuNow) 'Discord\Discord.exe | kept 0 | 0 not back | 0 saved'

    # somebody changed the shortcut since: that stays, and the original too
    Taken @('Discord.exe') $true; New-Shortcut $lnk 'C:\Windows\notepad.exe' 'newer' $top 'x' $null; $null = Restore-EntryPoints
    Check 'changed since: both stay' "$(State) | $(Test-Path -LiteralPath $backup)" 'C:\Windows\notepad.exe newer | kept 0 | 0 not back | True'

    # gone from its place, with Cinder.exe or without it: the original comes back, also when its folder is gone too
    foreach ($how in 'only the shortcut', 'Cinder.exe too', 'its folder too') {
        Taken @('Discord.exe') $true; $at = $lnk
        if ($how -eq 'its folder too') { $at = "$top\programs\Discord Inc\Discord.lnk"; $script:Record['takeover'][0]['path'] = $at }
        if ($how -eq 'Cinder.exe too') { Remove-Item -LiteralPath "$script:AppDir\Cinder.exe" }
        Remove-Item -LiteralPath $lnk; $null = Restore-EntryPoints
        $s = Read-Shortcut $at
        Check "gone ($how): the original is back" "$($s.target) $($s.args) | kept $(@($script:Record['takeover']).Count) | $(@(Gone-Lines).Count) said | $(Test-Path -LiteralPath $backup)" 'C:\Windows\notepad.exe before | kept 0 | 0 said | False'
    }
    # it can't come back: said, with where its copy is, and no reason to stop an uninstall
    Taken @('Discord.exe') $false; New-Shortcut $backup "$top\old\Discord.exe" '' $top 'x' $null; Remove-Item -LiteralPath $lnk; $null = Restore-EntryPoints
    Check 'gone, and so is what it opened' "$(State) | $(Test-Path -LiteralPath $backup) | $((Gone-Lines).Replace("$top\", ''))" ' | kept 1 | 0 not back | True | The Discord shortcut Discord.lnk is missing and could not be put back (what it opened is not there any more: old\Discord.exe). Its saved copy is Cinder\takeover\shortcut-1.lnk'
    Taken @('Discord.exe') $true; [IO.File]::WriteAllText($backup, 'hi'); Remove-Item -LiteralPath $lnk; $null = Restore-EntryPoints
    Check 'gone, and its backup is no shortcut' "$(State) | $(Test-Path -LiteralPath $backup) | $(@(Gone-Lines).Count) said" ' | kept 1 | 0 not back | True | 1 said'
    # -Update leaves it gone, and the record still has it for the uninstall
    Taken @('Discord.exe') $true; Remove-Item -LiteralPath $lnk; $script:LeaveGone = @($lnk); $null = Restore-EntryPoints; $script:LeaveGone = @()
    Check 'gone, in an update' "$(State) | $(Test-Path -LiteralPath $backup) | $(@(Gone-Lines).Count) said" ' | kept 1 | 0 not back | True | 0 said'
    # something takes the place in the meantime: it stays, whatever it is
    Taken @('Discord.exe') $true; [IO.File]::WriteAllText($lnk, 'theirs'); $said = ''
    try { Copy-Whole $backup $lnk -IfFree } catch { $said = 'refused' }
    Check 'never over something new' "$said | $([IO.File]::ReadAllText($lnk)) | $(@(Get-ChildItem -LiteralPath $top -Filter *.cinder-new).Count)" 'refused | theirs | 0'

    # a file of the user's that has the name the temporary copy had: untouched, also when the restore fails
    $mine = "$lnk.cinder-new"
    Taken @('Discord.exe') $true; [IO.File]::WriteAllText($mine, 'mine'); $null = Restore-EntryPoints
    Check 'restored, the neighbour untouched' "$(State) | $([IO.File]::ReadAllText($mine)) | $(@(Get-ChildItem -LiteralPath $top -Filter '*.cinder-new').Count)" 'C:\Windows\notepad.exe before | kept 0 | 0 not back | mine | 1'
    Taken @('Discord.exe') $true; [IO.File]::WriteAllText($mine, 'mine')
    function Move-Item { throw 'made up: in use' }
    try { $null = Restore-EntryPoints } finally { Remove-Item -LiteralPath function:Move-Item }
    Check 'the move fails: the neighbour, the shortcut and the backup stay' "$(State) | $([IO.File]::ReadAllText($mine)) | $(@(Get-ChildItem -LiteralPath $top -Filter '*.cinder-new').Count) | $(Test-Path -LiteralPath $backup)" 'Cinder\app\Cinder.exe | kept 1 | 1 not back | mine | 1 | True'
    Remove-Item -LiteralPath $mine

    # a backup is written once, read back, and never written over
    New-Item -ItemType Directory -Force -Path "$top\keep" | Out-Null; $names = { param($n) "a-$($n + 1).lnk" }
    foreach ($t in 'first', 'second', 'third') { [IO.File]::WriteAllText("$top\src", $t); $null = Keep-Once "$top\src" "$top\keep" $names }
    Check 'three backups beside each other' ((Get-ChildItem -LiteralPath "$top\keep" | Sort-Object Name | ForEach-Object { "$($_.Name)=$([IO.File]::ReadAllText($_.FullName))" }) -join ' ') 'a-1.lnk=first a-2.lnk=second a-3.lnk=third'
    New-Item -ItemType Directory -Force -Path "$top\keep\a-4.lnk" | Out-Null
    Check 'a folder with the name stays' (Split-Path -Leaf (Keep-Once "$top\src" "$top\keep" $names)) 'a-5.lnk'
    $said = ''; try { $null = Keep-Once "$top\gone" "$top\keep" $names } catch { $said = 'refused' }
    Check 'a file that cannot be read is not saved' "$said $(@(Get-ChildItem -LiteralPath "$top\keep").Count)" 'refused 5'

    # install, then a second repair: with the record, without it, and with a backup nobody names
    $DiscordLnks = $places
    function Save-ProtoBefore { }
    $script:PhxOwned = $null; $script:GateNow = 'Keep'; $script:ModeNow = 'Replace'; $script:LnkName = 'Cinder'; $script:SideName = ''
    $script:RecordPath = "$script:CinderHome\install.json"
    foreach ($how in 'whole record', 'record gone', 'record cut off', 'a second one by the user') {
        Taken @('Discord.exe') $false
        foreach ($d in 'programs', 'desktop', 'taskbar') { New-Item -ItemType Directory -Force -Path "$top\$d" | Out-Null }
        $own = "$top\desktop\Discord.lnk"; New-Shortcut $own "$script:DiscordDir\Discord.exe" 'original' $top 'mine' $null
        $orphan = "$script:CinderHome\takeover\shortcut-1.lnk"; New-Shortcut $orphan 'C:\Windows\notepad.exe' 'orphan' $top 'x' $null
        $was = [Convert]::ToBase64String([IO.File]::ReadAllBytes($orphan)); $first = [Convert]::ToBase64String([IO.File]::ReadAllBytes($own))
        $script:Record = @{ }; $null = Set-EntryPoints 'Replace' $false
        $kept = "$script:CinderHome\takeover\shortcut-2.lnk"
        $ok = [Convert]::ToBase64String([IO.File]::ReadAllBytes($kept)) -ceq $first
        if ($how -eq 'record gone') { Remove-Item -LiteralPath $script:RecordPath }
        if ($how -eq 'record cut off') { [IO.File]::WriteAllText($script:RecordPath, '{"takeover": [') }
        if ($how -eq 'a second one by the user') { New-Shortcut $own "$script:DiscordDir\Discord.exe" 'newer' $top 'mine' $null }
        $script:Record = To-Hash (Read-Json $script:RecordPath); $null = Set-EntryPoints 'Replace' $false
        $all = @(Get-ChildItem -LiteralPath "$script:CinderHome\takeover" | ForEach-Object { [Convert]::ToBase64String([IO.File]::ReadAllBytes($_.FullName)) })
        $script:Record = To-Hash (Read-Json $script:RecordPath)
        Check "repair twice, $how" "$ok $($all -ccontains $first) $([Convert]::ToBase64String([IO.File]::ReadAllBytes($orphan)) -ceq $was) $((Read-Shortcut $own).target -ieq "$script:AppDir\Cinder.exe")" 'True True True True'
    }

    # an icon that can't be given back: Cinder gets its own unless it opens app\Cinder.exe
    foreach ($folder in 'app', 'app.prev') {
        Taken @('Discord.exe') $false; Remove-Item -LiteralPath $lnk
        $way = "$top\programs\Discord.lnk"; $copy = "$script:CinderHome\takeover\shortcut-1.lnk"
        foreach ($d in 'programs', 'desktop', 'taskbar') { New-Item -ItemType Directory -Force -Path "$top\$d" | Out-Null }
        foreach ($l in $way, $copy) { New-Shortcut $l "$script:CinderHome\$folder\Cinder.exe" '' $top 'x' $null }
        $script:Record = @{ takeover = @(@{ kind = 'shortcut'; path = $way; backup = $copy }) }; $null = Set-EntryPoints 'Replace' $false
        Check "it still opens $folder\Cinder.exe: Cinder's own icon too?" "$($script:NotBack.Count) $(Test-Path -LiteralPath "$top\programs\Cinder.lnk")" "1 $($folder -eq 'app.prev')"
    }

    # Discord's icon in the Start menu is read-only while it opens Cinder, and only that one. One that was read-only before
    # goes back like that.
    $menu = "$top\programs\Discord.lnk"
    function Locked([string]$Path) { return [bool]([IO.File]::GetAttributes($Path) -band [IO.FileAttributes]::ReadOnly) }
    function Start-Menu([bool]$Before) {
        Taken @('Discord.exe') $false; Remove-Item -LiteralPath $lnk; $script:Record = @{}
        foreach ($d in 'programs', 'desktop', 'taskbar') { New-Item -ItemType Directory -Force -Path "$top\$d" | Out-Null }
        foreach ($l in $menu, $own) { New-Shortcut $l "$script:DiscordDir\Discord.exe" 'original' $top 'mine' $null }
        if ($Before) { [IO.File]::SetAttributes($menu, 'ReadOnly') }
    }
    function Menu-Now { $s = Read-Shortcut $menu; return "$($s.target.Replace("$top\", '')) $($s.args) locked $(Locked $menu), desktop $(Locked $own)" }
    function Flags { return @((To-Hash (Read-Json $script:RecordPath))['takeover'] | Where-Object { $_.kind -eq 'shortcut' } | ForEach-Object { "$(Split-Path -Leaf (Split-Path $_.path)):$([bool](Prop $_ 'locked')):$([bool](Prop $_ 'readonly'))" }) -join ' ' }
    foreach ($before in $false, $true) {
        Start-Menu $before
        foreach ($time in 'an install', 'a repair') {
            $null = Set-EntryPoints 'Replace' $false
            Check "the Start menu's icon, read-only before: $before, $time" "$(Menu-Now) | $(Flags)" "Cinder\app\Cinder.exe  locked True, desktop False | programs:$(-not $before):$before desktop:False:False"
            $script:Record = To-Hash (Read-Json $script:RecordPath)
        }
        $null = Restore-EntryPoints
        Check "the Start menu's icon, read-only before: $before, given back" "$(Menu-Now) | $($script:NotBack.Count) not back" "Discord\Discord.exe original locked $before, desktop False | 0 not back"
        # its copy is gone, or it is, or the record
        foreach ($lost in 'copies', 'icon', 'record') {
            Start-Menu $before; $null = Set-EntryPoints 'Replace' $false; $script:Record = To-Hash (Read-Json $script:RecordPath)
            if ($lost -eq 'copies') { Remove-Item -Path "$script:CinderHome\takeover\*.lnk" -Force }
            if ($lost -eq 'icon') { Remove-Item -LiteralPath $menu -Force }
            if ($lost -eq 'record') { $script:Record = @{} }
            $null = Restore-EntryPoints
            Check "read-only before: $before, without its $lost" "$(Menu-Now) | $($script:NotBack.Count) not back" "Discord\Discord.exe $(if ($lost -eq 'icon') { 'original' }) locked $($before -and $lost -ne 'record'), desktop False | 0 not back"
        }
    }
    # a copy of the read-only icon is read-only too, over Discord's own or where there was none
    foreach ($to in 'an uninstall', 'Alongside') {
        Start-Menu $false; $null = Set-EntryPoints 'Replace' $false; $script:Record = To-Hash (Read-Json $script:RecordPath)
        $copy = "$top\taskbar\Discord.lnk"; foreach ($l in $own, $copy) { [IO.File]::Copy($menu, $l, $true) }; $was = "$(Locked $own) $(Locked $copy)"
        if ($to -eq 'Alongside') { $null = Set-EntryPoints 'Alongside' $false } else { $null = Restore-EntryPoints }
        Check "copies of the read-only icon, $to" "$was | $(Menu-Now) | $((Read-Shortcut $own).args) | $((Read-Shortcut $copy).target.Replace("$top\", '')) $(Locked $copy) | $($script:NotBack.Count) not back" 'True True | Discord\Discord.exe original locked False, desktop False | original | Discord\Discord.exe False | 0 not back'
    }
    # read-only before Cinder, and what it opened is gone since: it opens today's Discord, read-only as it was
    Start-Menu $true; New-Shortcut $menu "$script:DiscordDir\phoenix-2.0.1\Discord.exe" 'old' $top 'mine' $null; [IO.File]::SetAttributes($menu, 'ReadOnly')
    $null = Set-EntryPoints 'Replace' $false; $script:Record = To-Hash (Read-Json $script:RecordPath); $was = Menu-Now; $null = Restore-EntryPoints
    Check 'read-only before, and the Discord it opened is gone' "$was | $(Menu-Now) | $($script:NotBack.Count) not back" 'Cinder\app\Cinder.exe  locked True, desktop False | Discord\Discord.exe  locked True, desktop False | 0 not back'
    # a read-only copy that opens the Cinder from before an update, in no record
    Start-Menu $false; $copy = "$top\taskbar\Discord.lnk"; New-Shortcut $copy "$script:AppDir.prev\Cinder.exe" '' "$script:AppDir.prev" 'x' $null; [IO.File]::SetAttributes($copy, 'ReadOnly')
    $null = Restore-EntryPoints
    Check 'a read-only copy that opens the Cinder from before an update' "$((Read-Shortcut $copy).target.Replace("$top\", '')) $(Locked $copy) | $($script:NotBack.Count) not back" 'Discord\Discord.exe False | 0 not back'
    # it can't be given back: it goes on opening Cinder, read-only as before
    Start-Menu $false; $null = Set-EntryPoints 'Replace' $false; $script:Record = To-Hash (Read-Json $script:RecordPath)
    function Move-Item { throw 'made up: in use' }
    try { $null = Restore-EntryPoints } finally { Remove-Item -LiteralPath function:Move-Item }
    Check 'the Start menu''s icon can''t be given back' "$(Menu-Now) | $($script:NotBack.Count) not back" 'Cinder\app\Cinder.exe  locked True, desktop False | 2 not back'
    # somebody made it open something else, and it is still read-only: that was Cinder
    [IO.File]::SetAttributes($menu, 'Normal'); New-Shortcut $menu 'C:\Windows\notepad.exe' 'theirs' $top 'x' $null; [IO.File]::SetAttributes($menu, 'ReadOnly')
    $null = Restore-EntryPoints
    Check 'the Start menu''s icon opens something else by then' (Menu-Now) 'C:\Windows\notepad.exe theirs locked False, desktop False'
    # Windows refuses to make it read-only: a line in the log, and the install goes on
    ${function:Set-ReadOnly-Real} = ${function:Set-ReadOnly}; $script:Logged = @()
    function Refuse { throw 'made up: refused' }
    ${function:Set-ReadOnly} = [scriptblock]::Create(([string]${function:Set-ReadOnly}).Replace('[IO.File]::SetAttributes(', 'Refuse; [IO.File]::SetAttributes('))
    function Log([string]$Text) { $script:Logged += $Text }
    Start-Menu $false; $null = Set-EntryPoints 'Replace' $false
    Check 'it can''t be made read-only: the install goes on' "$(Menu-Now) | $($script:Logged -join ', ')" "Cinder\app\Cinder.exe  locked False, desktop False | $menu could not be made read-only: made up: refused"
    ${function:Set-ReadOnly} = ${function:Set-ReadOnly-Real}; function Log { }
    # no other file, no folder, and nothing behind a link
    Start-Menu $false; $far = "$top\far.lnk"; [IO.File]::WriteAllText($far, 'x')
    $did = @(Set-ReadOnly $own $true) + @(Set-ReadOnly "$script:DiscordDir\Discord.exe" $true)
    Remove-Item -LiteralPath $menu; New-Item -ItemType Directory -Path $menu | Out-Null; $did += Set-ReadOnly $menu $true
    Remove-Item -LiteralPath $menu; New-Item -ItemType SymbolicLink -Path $menu -Value $far | Out-Null; $did += Set-ReadOnly $menu $true
    Check 'nothing else is made read-only' "$did $(Locked $own) $(Locked $far)" 'False False False False False False'
    [IO.File]::SetAttributes($own, 'ReadOnly')
    Check 'a read-only one that opens Discord stays so' "$(Set-ReadOnly $own $false) $(Locked $own)" 'False True'
    [IO.File]::SetAttributes($own, 'Normal')
    Remove-Item -LiteralPath $menu

    # the names: shortcut-1 is there and in no record, shortcut-2 is gone but another shortcut's in the record
    Taken @('Discord.exe') $false
    foreach ($d in 'programs', 'desktop', 'taskbar') { New-Item -ItemType Directory -Force -Path "$top\$d" | Out-Null }
    $own = "$top\desktop\Discord.lnk"; New-Shortcut $own "$script:DiscordDir\Discord.exe" 'original' $top 'mine' $null
    New-Shortcut "$script:CinderHome\takeover\shortcut-1.lnk" 'C:\Windows\notepad.exe' 'orphan' $top 'x' $null
    Remove-Item -LiteralPath $lnk; $way = "$top\taskbar\Discord.lnk"; Put "$way\in-the-way"   # (cannot be given back: it keeps its line)
    $script:Record = @{ takeover = @(@{ kind = 'shortcut'; path = $way; backup = "$script:CinderHome\takeover\shortcut-2.lnk" }) }
    $null = Set-EntryPoints 'Replace' $false
    $rec = @((To-Hash (Read-Json $script:RecordPath))['takeover'] | Where-Object { $_.kind -eq 'shortcut' } | ForEach-Object { "$(Split-Path -Leaf (Split-Path $_.path))=$(Split-Path -Leaf $_.backup)" })
    Check 'an orphan and a reserved name: neither is used' "$($rec -join ' ') $(Test-Path -LiteralPath "$script:CinderHome\takeover\shortcut-2.lnk")" "taskbar=shortcut-2.lnk desktop=shortcut-3.lnk False"
    $script:Record = To-Hash (Read-Json $script:RecordPath); $null = Restore-EntryPoints
    Check 'and the restore gives each its own' "$((Read-Shortcut $own).args) $(Test-Path -LiteralPath "$way\in-the-way") $($script:NotBack.Count)" 'original True 1'

    # every step of a repair, and of giving everything back, fails once. (What an install changes goes through
    # Act or Save-Json.) The user's original is always there whole, and a later uninstall finishes.
    ${function:Act-Real} = ${function:Act}; ${function:Save-Json-Real} = ${function:Save-Json}
    function Step-Now([string]$What) { $script:Now1++; $script:Names1 += $What; if ($script:Now1 -eq $script:Fail1 -or ($script:Rest1 -and $script:Fail1 -and $script:Now1 -gt $script:Fail1)) { throw "made up: $What" } }
    function Act([string]$What, [scriptblock]$Do, [string]$Real) { Step-Now $What; & $Do }
    function Save-Json([string]$Path, $Obj) { Step-Now "write $(Split-Path -Leaf $Path)"; Save-Json-Real $Path $Obj }
    foreach ($what in 'install', 'uninstall') { foreach ($rest in $false, $true) {
        $bad = @(); $n = 0
        while ($true) {
            $n++; $script:Fail1 = 0; $script:Now1 = 0; $script:Names1 = @(); $script:Rest1 = $rest
            Taken @('Discord.exe') $false; Remove-Item -LiteralPath $lnk
            foreach ($d in 'programs', 'desktop', 'taskbar') { New-Item -ItemType Directory -Force -Path "$top\$d" | Out-Null }
            Url '"C:\x\Discord.exe" --url -- "%1"'; $script:Record = @{}
            New-Shortcut $own "$script:DiscordDir\Discord.exe" 'original' $top 'mine' $null
            $want = [Convert]::ToBase64String([IO.File]::ReadAllBytes($own))
            if ($what -eq 'uninstall') { $null = Set-EntryPoints 'Replace' $false; $script:Record = To-Hash (Read-Json $script:RecordPath) }
            $script:Now1 = 0; $script:Names1 = @(); $script:Fail1 = $n; $said = 'done'
            try { if ($what -eq 'install') { $null = Set-EntryPoints 'Replace' $false } else { $null = Restore-EntryPoints; if ($script:NotBack.Count) { $said = 'failed' } } } catch { $said = 'failed' }
            $script:Fail1 = 0
            if ($script:Now1 -lt $n) { break }
            $step = "$n ($($script:Names1[$n - 1].Replace("$top\", '')))"
            $have = @($own) + @(Get-ChildItem -LiteralPath "$script:CinderHome\takeover" -ErrorAction SilentlyContinue | ForEach-Object { $_.FullName })
            if (-not ($have | Where-Object { (Test-Path -LiteralPath $_) -and [Convert]::ToBase64String([IO.File]::ReadAllBytes($_)) -ceq $want })) { $bad += "$step lost" }
            if ($what -eq 'uninstall' -and $said -eq 'done' -and (Read-Shortcut $own).args -cne 'original') { $bad += "$step said done" }
            if (-not $rest -and $what -eq 'install' -and $said -eq 'done' -and (Read-Shortcut $own).target -ine "$script:AppDir\Cinder.exe") { $bad += "$step said done" }
            $script:Record = To-Hash (Read-Json $script:RecordPath); $null = Restore-EntryPoints
            if ((Read-Shortcut $own).args -cne 'original' -or $script:NotBack.Count) { $bad += "$step afterwards" }
        }
        Check "${what}: each of its $($n - 1) steps fails$(if ($rest) { ', with all later ones' })" ($bad -join '; ') ''
        if (-not $rest) { "      steps: $(($script:Names1 | ForEach-Object { $_.Replace("$top\", '') }) -join ' | ')" }
    } }
    ${function:Act} = ${function:Act-Real}; ${function:Save-Json} = ${function:Save-Json-Real}

    # the record is broken or missing (read as empty), or knows only some of them
    foreach ($record in @{}, @{ takeover = $null }, @{ takeover = @(@{ kind = 'protocol' }) }) {
        Taken @('Discord.exe') $false
        foreach ($d in 'programs', 'programs\Discord Inc', 'desktop', 'taskbar') { New-Item -ItemType Directory -Force -Path "$top\$d" | Out-Null }
        foreach ($d in 'programs\Discord Inc', 'taskbar') { New-Shortcut "$top\$d\Discord.lnk" "$script:AppDir\Cinder.exe" '' $top 'x' $null }
        New-Shortcut "$top\desktop\Discord.lnk" 'C:\Windows\notepad.exe' '' $top 'the user''s' $null
        [IO.File]::WriteAllText("$top\programs\Discord.lnk", 'not ours, not readable')
        $script:Record = $record; Url "`"$script:CinderHome\builds\phoenix-2.0.9\Discord.exe`" --url -- `"%1`""
        $null = Restore-EntryPoints
        $got = foreach ($d in 'programs\Discord Inc', 'taskbar', 'desktop') { (Read-Shortcut "$top\$d\Discord.lnk").target.Replace("$top\", '') }
        Check 'no record: whatever opens Cinder opens Discord again' "$($got -join ', ') | $($script:NotBack.Count) not back | $(UrlNow)" 'Discord\Discord.exe, Discord\Discord.exe, C:\Windows\notepad.exe | 0 not back | "Discord\Discord.exe" --url -- "%1"'
    }
    Remove-Item -LiteralPath $script:DiscordDir -Recurse -Force; New-Shortcut "$top\taskbar\Discord.lnk" "$script:AppDir\Cinder.exe" '' $top 'x' $null
    $script:Record = @{}; $null = Restore-EntryPoints
    Check 'no record and no Discord: not done' "$($script:NotBack.Count) not back | kept $(@($script:Record['takeover']).Count)" '1 not back | kept 1'
    Url "`"$script:CinderHome\app\Cinder.exe`""; Restore-Protocol
    Check 'links without Discord: removed' (UrlNow) 'none'
    foreach ($was in "$script:DiscordDir\Discord.exe", 'C:\Windows\notepad.exe') { foreach ($leaving in $true, $false) {
        Url "`"$script:CinderHome\app\Cinder.exe`""; $script:Record = @{ protocol_before = @{ existed = $true; command = "`"$was`" --url -- `"%1`""; icon = "`"$was`",0" } }
        Restore-Protocol $leaving
        Check "links without Discord, before Cinder: $was, an uninstall: $leaving" (UrlNow) $(if ($leaving -and $was -like '*\Discord.exe') { 'none' } else { "`"$($was.Replace("$top\", ''))`" --url -- `"%1`"" })
    } }
    $phx = "$script:CinderHome\phoenix"; Put "$phx\.cinder-phoenix"; Put "$phx\Discord.exe"
    foreach ($too in $true, $false) {
        Url "`"$script:CinderHome\app\Cinder.exe`""; $script:Record = @{ phoenix_owned = $phx; protocol_before = @{ existed = $true; command = "`"$phx\Discord.exe`" --url -- `"%1`""; icon = "`"$phx\Discord.exe`",0" } }
        Restore-Protocol $true $too
        Check "links that opened the downloaded copy, removed too: $too" (UrlNow) $(if ($too) { 'none' } else { '"Cinder\phoenix\Discord.exe" --url -- "%1"' })
    }
    $script:Record = @{}
    # nothing recorded, no Discord: of the command and the icon only the one that points into Cinder goes, and what
    # somebody else put beside them stays
    $other = '"C:\x\Other.exe" "%1"'; $mine = "`"$script:CinderHome\app\Cinder.exe`""
    function Link($Command, $Icon, [string]$Beside) {
        Remove-Item -LiteralPath $script:ProtoRoot -Recurse -Force -ErrorAction SilentlyContinue
        New-Item -Path $script:ProtoRoot -Force | Out-Null
        Set-ItemProperty -LiteralPath $script:ProtoRoot -Name '(default)' -Value 'URL:discord'; Set-ItemProperty -LiteralPath $script:ProtoRoot -Name 'URL Protocol' -Value ''
        foreach ($k in @($script:ProtoKey, $Command), @($script:ProtoIcon, $Icon)) { if ($k[1]) { New-Item -Path $k[0] -Force | Out-Null; Set-ItemProperty -LiteralPath $k[0] -Name '(default)' -Value $k[1] } }
        if ($Beside) { New-Item -Path "$($script:ProtoRoot)\$Beside" -Force | Out-Null }
    }
    function LinkNow {
        if (-not (Test-Path -LiteralPath $script:ProtoRoot)) { return 'gone' }
        $n = Proto-Now; $keys = @(Get-ChildItem -LiteralPath $script:ProtoRoot -Recurse | ForEach-Object { $_.Name.Substring($_.Name.IndexOf('\discord\') + 9) } | Sort-Object) -join ','
        return "$($n.command) | $($n.icon) | $($n.existed) | $keys"
    }
    foreach ($record in @{}, @{ protocol_before = [pscustomobject]@{ command = $null; icon = $null; existed = $false } }) {
        $script:Record = $record
        Link $other $mine; Restore-Protocol
        Check 'only the icon is ours: somebody else''s command stays' (LinkNow) "$other |  | True | shell,shell\open,shell\open\command"
        Link $mine 'C:\x\their.ico'; Restore-Protocol
        Check 'only the command is ours: somebody else''s icon stays' (LinkNow) ' | C:\x\their.ico | True | DefaultIcon'
        Link $mine $mine 'shell\theirs'; Restore-Protocol
        Check 'both are ours: what is beside them stays' (LinkNow) ' |  | True | shell,shell\theirs'
        Link $mine $mine; Restore-Protocol
        Check 'both are ours, and nothing else is there: all of it goes' (LinkNow) 'gone'
    }
    $script:Record = @{ protocol_before = [pscustomobject]@{ command = $null; icon = $null; existed = $true } }
    Link $mine $mine 'shell\open\ddeexec'; Restore-Protocol
    Check 'one that had no command before Cinder: only ours goes' (LinkNow) ' |  | True | shell,shell\open,shell\open\ddeexec'
    $script:Record = @{}
    Url "`"$script:CinderHome\ptb\app\Cinder.exe`""; Restore-Protocol
    Check 'links of Cinder PTB stay' (UrlNow) '"Cinder\ptb\app\Cinder.exe"'
} finally { Remove-Item -LiteralPath $reg -Recurse -Force -ErrorAction SilentlyContinue; Remove-Item -LiteralPath $top -Recurse -Force -ErrorAction SilentlyContinue }
exit $fail
