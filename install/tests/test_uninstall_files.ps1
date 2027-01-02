# Unit test of install.ps1's Remove-Cinder: what an uninstall takes along and what stays. Loads the
# function and its lists from the script's syntax tree and runs them for real on a temp folder and a
# registry key of its own, so nothing of the installer runs and the real Cinder is not touched.
#   powershell -NoProfile -ExecutionPolicy Bypass -File install/tests/test_uninstall_files.ps1
# It really deletes, so nothing below runs on a PC that somebody uses: only on GitHub Actions, or in a virtual machine
# made for this whose user is called "cinder".
if (-not ($env:GITHUB_ACTIONS -eq 'true' -and $env:RUNNER_ENVIRONMENT -eq 'github-hosted' -and $env:USERNAME -eq 'runneradmin') -and
    ((Get-CimInstance Win32_ComputerSystem).Model -ne 'Virtual Machine' -or $env:USERNAME -ne 'cinder')) {
    'refused: only on GitHub Actions, or in a virtual machine for tests with the user "cinder"'; exit 2
}
Set-StrictMode -Version 2
$ErrorActionPreference = 'Stop'
$script = Join-Path $PSScriptRoot '..\install.ps1'
$err = $null
$ast = [System.Management.Automation.Language.Parser]::ParseFile((Resolve-Path $script), [ref]$null, [ref]$err)
. (Join-Path $PSScriptRoot 'copied.ps1'); . ([scriptblock]::Create((Not-Copied $ast)))
$functions = 'Read-Shortcut', 'Startup-InCinder', 'Startup-Flags', 'Set-Startup', 'Startup-ToCinder', 'Startup-ToDiscord', 'Discord-Own', 'Current-Build', 'Phoenix-Builds', 'App-Exe', 'Is-OurExe', 'Opens-Cinder', 'Remove-Cinder', 'Remove-HalfIcons', 'Get-SignInEntry', 'Remove-UninstallEntry', 'Remove-EmptyFolder', 'Remove-OwnedPhoenix', 'Is-Link', 'Is-CinderName', 'App-Names', 'Files-In', 'Remove-App', 'Is-Phoenix', 'Has-Phoenix', 'Remove-Tree', 'Remove-Ours', 'Load-Remover', 'Start-Remover', 'Get-Place', 'Is-There', 'Holds-Cinder', 'Holds-Settings', 'Raw-Path', 'Linked-Elsewhere', 'Is-SharedPlace', 'Is-Marked', 'Is-Recorded', 'Folder-Times', 'Real-Path', 'Mark-Recorded', 'Is-OursIn', 'Remove-Named', 'Copies-In', 'Full-Folder', 'In-Folder'
foreach ($name in $functions) {
    $fn = $ast.Find({ param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq $name }, $true)
    . ([scriptblock]::Create($fn.Extent.Text))
}
$DryRun = $false
$lists = 'CinderDirs', 'CinderFiles', 'CinderData', 'CinderDataFolders', 'CinderLeft', 'CinderApps', 'CinderAppFiles', 'DiscordLnks'
foreach ($name in $lists) {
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
$ours = @('app\Cinder.exe', 'app\install-unfinished', 'app.prev\Cinder.exe', 'app.old\Cinder.exe', 'app.setup\_internal\part.bin', 'builds\phoenix-2.0.7\Discord.exe', 'updates\0.15.0\staged.json',
    'launcher.json', 'launcher-state.json', 'watch.lock', 'launcher.lock', 'update.json', 'update.json.ab_d3fgh.tmp', 'update.lock',
    'update-stage.lock', 'install.json', 'install.log', 'install.ps1', 'install.ps1.ab_d3fgh.tmp', 'progress.txt',
    'discord-end.json', 'discord-end.json.ab_d3fgh.tmp', 'discord-request.json', 'discord-request.json.tmp', '.log-0123456789abcdef0123456789abcdef')
$users = @('datastore.json', 'launcher.log', 'userplugins\mine\index.js', 'settings.json', 'settings.json.damaged-1700000000123-0',
    'settings.json.last-good.json', 'themes\a.css')
$never = @('.log-notes.txt', 'notes.txt', 'takeover\not given back.lnk', 'canary\launcher.json', 'map-signing\key.dpapi', 'ptb\app\Cinder.exe')

# (nothing, when the folder is gone)
function Left { return ((Get-ChildItem -LiteralPath $script:CinderHome -Force -ErrorAction SilentlyContinue | Sort-Object Name | ForEach-Object { $_.Name }) -join ' ') }
function Run([string]$Side, [bool]$All) {
    $script:Side = $Side; $script:Purge = $All; $script:Record = @{ phoenix_owned = $null }; $script:PhxOwned = $null; $script:Phx = $null; $script:KeptPhoenix = @()
    $script:LnkName = $(if ($Side -eq 'stable') { 'Cinder' } else { 'Cinder PTB' })
    $script:CinderHome = Join-Path $top "Cinder$(if ($Side -ne 'stable') { "\$Side" })"
    $script:AppDir = Join-Path $script:CinderHome 'app'
    $script:ProgramsDir = Join-Path $top 'programs'; $script:DesktopDir = Join-Path $top 'desktop'; $script:TaskbarDir = Join-Path $top 'taskbar'
    $script:RunKey = "$reg\Run"; $script:RunOnceKey = "$reg\RunOnce"; $script:UninstallKey = "$reg\Uninstall\Cinder$(if ($Side -ne 'stable') { "-$Side" })"
    $script:AppExe = $(if ($Side -eq 'stable') { 'Discord.exe' } else { 'DiscordPTB.exe' }); $script:DiscordDir = Join-Path $top 'Discord of this test'; $script:LCfg = @{}; $script:StartupWrote = @()
    Start-Remover   # (as Do-Uninstall: the folder can be a new one)
    foreach ($f in $ours + $users + $(if ($Side -eq 'stable') { $never })) {
        $p = Join-Path $script:CinderHome $f
        New-Item -ItemType Directory -Force -Path (Split-Path $p) | Out-Null; [IO.File]::WriteAllText($p, 'x')
    }
    New-Item -ItemType Directory -Force -Path "$top\outside" | Out-Null; [IO.File]::WriteAllText("$top\outside\source.js", 'x')
    New-Item -ItemType Junction -Path (Join-Path $script:CinderHome 'userplugins\linked') -Value "$top\outside" | Out-Null
    foreach ($k in 'Run', 'RunOnce', 'Uninstall\Cinder', 'Uninstall\Cinder-ptb') { New-Item -Path "$reg\$k" -Force | Out-Null }
    foreach ($v in @('Cinder', "`"$top\Cinder\app\Cinder.exe`" --watch"), @('Cinder PTB', "`"$top\Cinder\ptb\app\Cinder.exe`" --watch"), @('Other', 'x')) { Set-ItemProperty -LiteralPath "$reg\Run" -Name $v[0] -Value $v[1] }
    foreach ($v in 'CinderUpdate', 'CinderUpdate-ptb', 'Other') { Set-ItemProperty -LiteralPath "$reg\RunOnce" -Name $v -Value x }
    Remove-Cinder
    $script:before = "$(Test-Path -LiteralPath $script:UninstallKey) $(Test-Path -LiteralPath (Join-Path $script:CinderHome 'install.json')) $(Test-Path -LiteralPath (Join-Path $script:CinderHome 'install.ps1'))"
    Remove-UninstallEntry
}
# What a second try is in real life: a new process that Windows' settings start with the entry's own command. So
# install.ps1 is really in the folder: the uninstall of the script under test, with the paths of this test and
# without a window, and nothing that this process knows.
function Put-Script {
    $text = @('param([switch]$Uninstall)', 'Set-StrictMode -Version 2', "`$ErrorActionPreference = 'Stop'", (Not-Copied $ast))
    foreach ($name in 'Side', 'LnkName', 'AppExe', 'DiscordDir', 'CinderHome', 'ProgramsDir', 'DesktopDir', 'TaskbarDir', 'RunKey', 'RunOnceKey', 'UninstallKey') {
        $text += "`$script:$name = '$((Get-Variable -Scope Script -Name $name -ValueOnly).Replace("'", "''"))'" }
    $text += "`$script:LocalAppData = '$($top.Replace("'", "''"))'"
    $text += '$script:AppDir = "$script:CinderHome\app"; $script:RecordPath = "$script:CinderHome\install.json"'
    $text += "`$script:ProtoRoot = '$reg\discord'; `$script:ProtoKey = `"`$script:ProtoRoot\shell\open\command`"; `$script:ProtoIcon = `"`$script:ProtoRoot\DefaultIcon`""
    $text += '$DryRun = $false; $Purge = $false; $KeepPhoenix = $false; $TestHome = ""; $script:Record = @{}; $script:PhxOwned = $null; $script:Phx = $null; $script:KeptPhoenix = @(); $script:InstalledVersion = $null; $script:Away = $null'
    $text += '$script:StayedBehind = ""; $script:StayedInApp = ""; $script:StayedInPhoenix = ""; $script:NotBack = @(); $script:Gone = @(); $script:Steps = New-Object Collections.ArrayList'
    foreach ($name in $lists) { $text += $ast.Find({ param($n) $n -is [System.Management.Automation.Language.AssignmentStatementAst] -and $n.Left.Extent.Text -eq "`$$name" }, $true).Extent.Text }
    foreach ($name in $functions + 'Do-Uninstall', 'Data-Note', 'Proto-Now', 'Into-Cinder', 'Prop', 'Get-RegValue') {
        $text += $ast.Find({ param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq $name }, $true).Extent.Text }
    foreach ($name in 'Banner', 'Find-Phoenix', 'Stands-In', 'Show-Facts', 'Section', 'Say', 'Draw-Plan', 'End-Plan', 'Box', 'Close-Cinder', 'Restore-EntryPoints', 'Gone-Lines', 'Taken-Shortcuts') { $text += "function $name { }" }
    $text += 'function Short([string]$Path) { $Path }', 'function Step([string]$Title) { $script:Steps.Add($Title) }', 'function Run-Step([int]$I, [scriptblock]$Body) { $null = & $Body }'
    $text += 'function Act([string]$What, [scriptblock]$Do, [string]$Real) { & $Do }', 'try { Do-Uninstall; exit 0 } catch { Write-Output "$_"; exit 1 }'
    [IO.File]::WriteAllText("$script:CinderHome\install.ps1", ($text -join "`r`n"), (New-Object Text.UTF8Encoding $true))
    New-Item -Path $script:UninstallKey -Force | Out-Null
    Set-ItemProperty -LiteralPath $script:UninstallKey -Name DisplayName -Value $script:LnkName
    New-ItemProperty -LiteralPath $script:UninstallKey -Name NoModify -Value 1 -PropertyType DWord -Force | Out-Null
    Set-ItemProperty -LiteralPath $script:UninstallKey -Name UninstallString -Value "powershell.exe -NoProfile -ExecutionPolicy Bypass -File `"$script:CinderHome\install.ps1`" -Uninstall"
}
# starts COMMAND; its exit code, and what it said when that isn't 0
function Start-New([string]$Command) {
    $si = New-Object Diagnostics.ProcessStartInfo 'powershell.exe', ($Command -replace '^powershell\.exe ', '')
    $si.UseShellExecute = $false; $si.CreateNoWindow = $true; $si.RedirectStandardOutput = $true
    $p = [Diagnostics.Process]::Start($si); $said = $p.StandardOutput.ReadToEnd(); $p.WaitForExit()
    if ($p.ExitCode) { return "$($p.ExitCode) $said".Trim() }; return '0'
}
function Entry { $e = Get-ItemProperty -LiteralPath $script:UninstallKey -ErrorAction SilentlyContinue; if ($e) { return "$($e.DisplayName) $($e.NoModify) $($e.UninstallString)" }; return 'none' }
function Kept { return ((('app', 'builds', 'launcher.json', 'install.json', 'install.ps1') | Where-Object { Test-Path -LiteralPath (Join-Path $script:CinderHome $_) }) -join ' ') }
function Values([string]$Key) { return (((Get-Item -LiteralPath "$reg\$Key").Property | Sort-Object) -join ', ') }
try {
    # names that Cinder puts something changing into, and the closest ones somebody could give a file
    $hex = '0123456789abcdef0123456789abcdef'
    $yes = 'launcher.json.tmp', 'launcher.json.ab_d3fgh.tmp', 'launcher-state.ab_d3fgh.tmp', "update-request.json.1700000000.$hex.taking", ".log-$hex",
        'launcher.json.broken', 'install.json.broken-1', 'launcher.json.broken-999', 'LAUNCHER.json'
    $no = 'launcher.json.mine.tmp', 'launcher.json.my-notes.tmp', 'launcher.json.AB_D3FGH.tmp', 'launcher.json.bak', 'launcher.json.broken-mine', 'launcher.json.broken-0',
        'launcher.json.broken-1000', 'launcher.json.broken.txt', 'update-request.json.mine.taking', '.log-notes.txt', ".log-$hex.txt", ".log-${hex}0", 'my launcher.json'
    Check 'the names of Cinder''s files' (($yes | Where-Object { -not (Is-CinderName $_ $CinderFiles) }) -join ' ') ''
    Check 'no name of somebody else''s' (($no | Where-Object { Is-CinderName $_ ($CinderFiles + $CinderData) }) -join ' ') ''
    $yes = 'settings.json', 'settings.json.tmp', 'settings.json.damaged-1700000000123-0', 'settings.json.damaged-1700000000123-7', 'settings.json.damaged-1700000000123-99',
        'settings.json.last-good.json', 'settings.json.last-good.json.tmp', 'user-plugins.json', 'user-plugins.json.tmp', 'user-plugins-running.json', 'datastore.json.bad-1700000000', 'msglog.jsonl', 'msglog.jsonl.old', 'cindercore.log', 'cindercore.log.1', 'vpcore.log.1', 'launcher.log.1',
        'import-vencord.read.json', 'cinder-settings-before-import-1700000000.json', 'cinder-settings-before-import-1700000000-12.json',
        'cinder-settings-before-import-1700000000.json.tmp', 'cinder-settings-before-import-1700000000-12.json.tmp'
    $no = 'user-plugins.json.bak', 'user-plugins.json.mine', 'my user-plugins.json', 'settings.json.bak', 'settings.json.mine', 'settings.json.damaged-mine', 'settings.json.damaged-1700000000-0', 'settings.json.damaged-1700000000123-07',
        'settings.json.damaged-1700000000123-100', 'settings.json.damaged-1700000000123-0.txt', 'settings.json.last-good.json.mine', 'datastore.json.bad-mine', 'datastore.json.bad-17000000001', 'msglog.jsonl.mine', 'msglog.jsonl.old.mine', 'cindercore.log.user', 'cindercore.log.10', 'cindercore.log.mine', 'vpcore.log.mine', 'vpcore.log.10',
        'cinder-settings-before-import-mine.json', 'cinder-settings-before-import-1700000000.json.bak', 'cinder-settings-before-import-1700000000-100.json',
        'cinder-settings-before-import-mine.json.tmp', 'cinder-settings-before-import-1700000000.json.tmp.bak', 'cinder-settings-before-import-1700000000-100.json.tmp', 'cinder-settings-before-import-1700000000.tmp'
    Check 'the names of the settings' (($yes | Where-Object { -not (Is-CinderName $_ $CinderData) }) -join ' ') ''
    Check 'and no copy somebody made of them' (($no | Where-Object { Is-CinderName $_ ($CinderFiles + $CinderData) }) -join ' ') ''
    # copies of an icon beside it, from a Cinder that was ended meanwhile; and names that somebody else gave
    $half = '0123456789abcdef0123456789abcdef.cinder-new'; $icons = 'programs', 'programs\Discord Inc', 'desktop', 'taskbar'
    $mine = 'Discord.lnk', 'Discord.lnk.cinder-new', "Other.lnk.$half", 'Discord.lnk.0123.cinder-new', "Discord.lnk.$half.txt"
    foreach ($d in $icons) { New-Item -ItemType Directory -Force -Path "$top\$d" | Out-Null
        foreach ($f in $mine + "Discord.lnk.$half", "Cinder.lnk.$half", "Cinder PTB.lnk.$half") { [IO.File]::WriteAllText("$top\$d\$f", 'x') } }
    $mine += 'Cinder.lnk'
    foreach ($d in $icons) {
        $other = (New-Object -ComObject WScript.Shell).CreateShortcut("$top\$d\Cinder.lnk")
        $other.TargetPath = "$top\outside\Other.exe"
        $other.Save()
    }
    $ownIcon = (New-Object -ComObject WScript.Shell).CreateShortcut("$top\programs\Cinder (try again).lnk")
    $ownIcon.TargetPath = "$top\Cinder\app.prev\Cinder.exe"
    $ownIcon.Save()
    Run 'stable' $false
    foreach ($d in $icons) { Check "a half made icon goes, nothing else: $d" ((Get-ChildItem -LiteralPath "$top\$d" -File | ForEach-Object Name | Sort-Object) -join ' ') (($mine + "Cinder PTB.lnk.$half" + $(if ($d -in 'programs\Discord Inc', 'taskbar') { "Cinder.lnk.$half" }) | Sort-Object) -join ' ') }
    Check 'the settings, the log and what is not this Cinder stay' (Left) '.log-notes.txt canary datastore.json launcher.log map-signing notes.txt ptb settings.json settings.json.damaged-1700000000123-0 settings.json.last-good.json takeover themes userplugins'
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
    # every step fails once, alone and with all later ones. Either the entry in Windows' settings is still there, and
    # what it starts finishes the uninstall, or there is no entry. Act reads names of its own ($script:FailAt): it is
    # called from the code under test, whose variables ($n in Remove-Cinder) PowerShell would find before the ones here.
    ${function:Act-Real} = ${function:Act}
    foreach ($rest in $false, $true) {
        $bad = @(); $n = 0
        while ($true) {
            $n++
            foreach ($f in 'app\Cinder.exe', 'builds\phoenix-2.0.9\x.dll', 'install.json', 'launcher.json') {
                $p = Join-Path $script:CinderHome $f; New-Item -ItemType Directory -Force -Path (Split-Path $p) | Out-Null; [IO.File]::WriteAllText($p, 'x') }
            Put-Script; $entry = Entry
            $script:Now1 = 0; $script:Names1 = @(); $script:FailAt = $n; $script:FailLater = $rest
            function Act([string]$What, [scriptblock]$Do, [string]$Real) {
                $script:Now1++; $script:Names1 += $What
                if ($script:Now1 -eq $script:FailAt -or ($script:FailLater -and $script:Now1 -gt $script:FailAt)) { throw "made up: $What" }
                & $Do
            }
            $said = 'done'; try { $null = Remove-Cinder; $null = Remove-UninstallEntry } catch { $said = 'stopped' }
            ${function:Act} = ${function:Act-Real}
            if ($script:Now1 -lt $n) { break }
            $step = "$n ($($script:Names1[$n - 1]))"
            if ($said -ne 'stopped') { $bad += "$step $said" }
            $command = "powershell.exe -NoProfile -ExecutionPolicy Bypass -File `"$script:CinderHome\install.ps1`" -Uninstall"
            # (the script stayed, and its entry could not come back either: no entry, and the message names the script)
            if ($rest -and $script:Names1[$n - 1] -like '*install.ps1') { if ("$(Entry) $(Kept)" -ne 'none install.ps1') { $bad += "$step $(Entry) $(Kept)" } }
            elseif ((Entry) -cne $entry) { $bad += "$step entry $(Entry)" }
            else { $command = (Get-ItemProperty -LiteralPath $script:UninstallKey).UninstallString }
            $code = Start-New $command
            if ("$code $(Entry) $(Kept)" -ne '0 none ') { $bad += "$step afterwards $code $(Entry) $(Kept)" }
        }
        # (at least app, builds, launcher.json, takeover, install.json, the entry and install.ps1)
        Check "each of the $($n - 1) steps fails$(if ($rest) { ', with all later ones' })" "$($n -gt 7) $($bad -join '; ')" 'True '
    }
    # the same with a script that is really in use
    Put-Script; $entry = Entry; $h = [IO.File]::Open("$script:CinderHome\install.ps1", 'Open', 'Read', 'Read'); $said = 'done'
    try { $null = Remove-Cinder; $null = Remove-UninstallEntry } catch { $said = 'stopped' }
    Check 'install.ps1 in use: stopped, and its entry is back as it was' "$said $((Entry) -ceq $entry)" 'stopped True'
    $h.Dispose()
    Check 'and what the entry starts finishes' "$(Start-New (Get-ItemProperty -LiteralPath $script:UninstallKey).UninstallString) $(Entry) $(Kept)" '0 none '
    # a file of the user's in Cinder's own folder stays, and is named
    $p = Join-Path $script:CinderHome 'app\mine.txt'; New-Item -ItemType Directory -Force -Path (Split-Path $p) | Out-Null
    [IO.File]::WriteAllText($p, 'mine'); [IO.File]::WriteAllText((Join-Path $script:CinderHome 'app\Cinder.exe'), 'x')
    Remove-Cinder; Remove-UninstallEntry
    Check 'a file of the user''s in app stays, Cinder''s goes' "$([IO.File]::ReadAllText($p)) $(Test-Path -LiteralPath (Join-Path $script:CinderHome 'app\Cinder.exe'))" 'mine False'
    Check 'and is named' $script:StayedInApp "$(Join-Path $script:CinderHome 'app'): mine.txt"
    Remove-Item -LiteralPath $script:CinderHome -Recurse -Force
    Run 'stable' $true
    Check 'purge: only what Cinder makes' (Left) '.log-notes.txt canary map-signing notes.txt ptb takeover'
    Check 'and what stayed is named' $script:StayedBehind '.log-notes.txt, map-signing, notes.txt, takeover'
    Check 'a linked plugin folder is unlinked, not emptied' (Test-Path -LiteralPath "$top\outside\source.js") $true
    Check 'the signing key is whole' (Test-Path -LiteralPath (Join-Path $script:CinderHome 'map-signing\key.dpapi')) $true
    foreach ($f in 'phoenix-2.0.9\Discord.exe', 'phoenix-2.0.10.partial\x', 'phoenix-2.0.8.old-1700000000-1\x', 'install-state\phoenix.toml', '.cinder-phoenix', 'my films\a.mkv',
        'phoenix-2.0.9.photos\a.jpg', 'phoenix-2.0.9.old-1\a.jpg') {
        $p = Join-Path "$top\own" $f; New-Item -ItemType Directory -Force -Path (Split-Path $p) | Out-Null; [IO.File]::WriteAllText($p, 'x')
    }
    # the user's: a file with the name of a build, and a link to a folder of theirs
    [IO.File]::WriteAllText("$top\own\phoenix-2.0.9.txt", 'mine'); New-Item -ItemType Junction -Path "$top\own\phoenix-3.0.0" -Value "$top\outside" | Out-Null
    function Own([string]$Name) { return ((Get-ChildItem -LiteralPath "$top\$Name" -Force | ForEach-Object { $_.Name } | Sort-Object) -join ' ') }
    Remove-OwnedPhoenix "$top\own"
    Check 'and that is said' $script:StayedInPhoenix "$top\own: my films, phoenix-2.0.9.old-1, phoenix-2.0.9.photos, phoenix-2.0.9.txt, phoenix-3.0.0"
    Check 'a downloaded Phoenix goes, what else is in its folder stays' "$(Own 'own') $(Test-Path -LiteralPath "$top\outside\source.js")" '.cinder-phoenix my films phoenix-2.0.9.old-1 phoenix-2.0.9.photos phoenix-2.0.9.txt phoenix-3.0.0 True'
    Check 'with the files in it' ((('my films\a.mkv', 'phoenix-2.0.9.photos\a.jpg', 'phoenix-2.0.9.old-1\a.jpg') | ForEach-Object { [IO.File]::ReadAllText("$top\own\$_") }) -join ' ') 'x x x'
    foreach ($f in 'phoenix-2.0.9\Discord.exe', 'install-state', '.cinder-phoenix\x') {
        $p = Join-Path "$top\own2" $f; New-Item -ItemType Directory -Force -Path (Split-Path $p) | Out-Null; [IO.File]::WriteAllText($p, 'x') }
    New-Item -ItemType Junction -Path "$top\own3" -Value "$top\own2" | Out-Null
    Remove-OwnedPhoenix "$top\own3"
    Check 'nothing is removed through a link' (Own 'own2') '.cinder-phoenix install-state phoenix-2.0.9'
    Remove-OwnedPhoenix "$top\own2"
    Check 'a file called install-state and a folder called .cinder-phoenix stay' (Own 'own2') '.cinder-phoenix install-state'
    # -KeepPhoenix with -Dir somewhere in Cinder's folder: the copy and the way to it stay, what is Cinder's beside it goes
    Run 'stable' $true
    $deep = 'custom\Phoenix', 'themes\own\Phoenix', 'builds\a\b\Phoenix', 'app\Phoenix'
    foreach ($d in $deep) { foreach ($f in 'phoenix-2.0.9\Discord.exe', 'install-state\phoenix.toml', '.cinder-phoenix', 'mine.txt') {
        $p = Join-Path $script:CinderHome "$d\$f"; New-Item -ItemType Directory -Force -Path (Split-Path $p) | Out-Null; [IO.File]::WriteAllText($p, $f) } }
    # known by the record only, which writes it in another way: capitals and a slash at the end, a short name, through a link.
    # And by nothing but the build in it
    $bare = 'updates\only in the record', 'userplugins\a long name here', 'builds\linked', 'updates\cut off'
    foreach ($d in $bare) { $p = Join-Path $script:CinderHome "$d\$(if ($d -eq $bare[3]) { 'phoenix-2.0.9' } else { 'files' })\Discord.exe"; New-Item -ItemType Directory -Force -Path (Split-Path $p) | Out-Null; [IO.File]::WriteAllText($p, 'x') }
    New-Item -ItemType Junction -Path "$top\way" -Value (Join-Path $script:CinderHome 'builds') | Out-Null
    $short = (New-Object -ComObject Scripting.FileSystemObject).GetFolder((Join-Path $script:CinderHome $bare[1])).ShortPath
    $script:Record = @{ phoenix_owned = (Join-Path $script:CinderHome $bare[0]).ToUpper() + '\' }; $script:PhxOwned = $short; $script:Phx = "$top\way\linked"
    foreach ($f in 'builds\phoenix-2.0.6.partial\x.dll', 'builds\phoenix-2.0.7\Discord.exe', 'themes\own\a.css', 'updates\0.15.0\staged.json', 'app\Cinder.exe') {
        $p = Join-Path $script:CinderHome $f; New-Item -ItemType Directory -Force -Path (Split-Path $p) | Out-Null; [IO.File]::WriteAllText($p, 'x') }
    # and what nobody has written down anywhere: it has none of the names that Cinder gives
    $other = 'updates\my notes', 'builds\photos', 'app.prev\mine', 'app.new\mine', 'app.setup\mine', 'app.old\mine', 'app.failed\mine', 'app\mine'
    foreach ($d in $other) { $p = Join-Path $script:CinderHome "$d\a.txt"; New-Item -ItemType Directory -Force -Path (Split-Path $p) | Out-Null; [IO.File]::WriteAllText($p, 'x') }
    $before = @(Get-ChildItem -LiteralPath (@($deep) + $bare + $other | ForEach-Object { Join-Path $script:CinderHome $_ }) -Recurse -Force -File | ForEach-Object { $_.FullName } | Sort-Object)
    # the third time as a new process after an uninstall that was cut short once the record was gone
    foreach ($try in 1, 2, 3) { $null = Remove-Cinder; if ($try -eq 2) { $script:Record = @{}; $script:PhxOwned = $script:Phx = $null } }
    Check 'each one that only the record knew is marked' (($bare | Where-Object { Test-Path -LiteralPath (Join-Path $script:CinderHome "$_\.cinder-keep") }) -join ' ') ($bare[0..2] -join ' ')
    $after = @(foreach ($d in 'app', 'app.prev', 'app.new', 'app.setup', 'app.old', 'app.failed', 'builds', 'updates', 'themes', 'userplugins', 'custom') { Get-ChildItem -LiteralPath (Join-Path $script:CinderHome $d) -Recurse -Force -File -ErrorAction SilentlyContinue | Where-Object { $_.Name -ne '.cinder-keep' } | ForEach-Object { $_.FullName } })
    Check 'a kept Discord deep in Cinder''s folder stays whole, and only that' (($after | Sort-Object) -join "`n") ($before -join "`n")
    Check 'and that was all of them' $before.Count (4 * $deep.Count + $bare.Count + $other.Count)
    [IO.Directory]::Delete("$top\way"); Remove-Item -LiteralPath $script:CinderHome -Recurse -Force
    Run 'stable' $true
    # names of files that are folders, and the other way round: somebody else's, also with purge
    foreach ($f in 'settings.json\child.txt', 'launcher.log\child.txt', 'launcher.json\child.txt') {
        $p = Join-Path $script:CinderHome $f; New-Item -ItemType Directory -Force -Path (Split-Path $p) | Out-Null; [IO.File]::WriteAllText($p, 'mine')
    }
    [IO.File]::WriteAllText((Join-Path $script:CinderHome 'themes'), 'mine'); [IO.File]::WriteAllText((Join-Path $script:CinderHome 'updates'), 'mine')
    foreach ($try in 1, 2) { $null = Remove-Cinder }
    Check 'a folder with the name of a file stays, twice' ((('settings.json\child.txt', 'launcher.log\child.txt', 'launcher.json\child.txt', 'themes', 'updates') | ForEach-Object { [IO.File]::ReadAllText((Join-Path $script:CinderHome $_)) }) -join ' ') 'mine mine mine mine mine'
    Check 'and is named' $script:StayedBehind '.log-notes.txt, launcher.json, launcher.log, map-signing, notes.txt, settings.json, takeover, themes, updates'
    Run 'ptb' $true
    Check 'purge of PTB' (Left) ''
    Check 'PTB''s entries only' "$(Values 'Run') | $(Values 'RunOnce')" 'Cinder, Other | CinderUpdate, Other'
    Set-ItemProperty -LiteralPath "$reg\Run" -Name 'Cinder PTB' -Value '"C:\Games\Cinder.exe" --watch'; Remove-Cinder
    Check 'somebody else''s sign-in entry with that name stays' (Values 'Run') 'Cinder, Cinder PTB, Other'
    # Discord's sign-in entries, in the same order as an uninstall. Each: what the new app's has, whether there is a Discord, and
    # both entries after Remove-Cinder and at the very end
    function Both { return "$(Get-RegValue "$reg\Run" 'DiscordPTB') | $(Get-RegValue "$reg\Run" 'Discord (GPUI)')" }
    $ptb = "`"$top\Cinder\ptb\"; $there = "`"$script:DiscordDir\DiscordPTB.exe`" --processStart DiscordPTB.exe --process-start-args `"--start-inactive`" | "
    foreach ($c in @("${ptb}app\Cinder.exe`" -- --start-inactive", $true, $there, $there), @("${ptb}builds\phoenix-2.0.1\DiscordPTB.exe`" --start-inactive", $true, $there, $there),
                   @("${ptb}app\Cinder.exe`" -- --start-inactive", $false, 'same', ' | '), @("${ptb}builds\phoenix-2.0.1\DiscordPTB.exe`"", $false, 'same', ' | '),
                   @("${ptb}tools\Backup.exe`"", $true, 'same', 'same'), @("${ptb}tools\Backup.exe`"", $false, 'same', 'same'), @("${ptb}app\Cinder.exe`" --other", $false, 'same', 'same'),
                   @("`"$top\Cinder\app\Cinder.exe`" -- --start-inactive", $false, 'same', 'same')) {
        if (Test-Path -LiteralPath $script:DiscordDir) { Remove-Item -LiteralPath $script:DiscordDir -Recurse -Force }
        if ($c[1]) { New-Item -ItemType Directory -Path $script:DiscordDir | Out-Null; [IO.File]::WriteAllText("$script:DiscordDir\DiscordPTB.exe", 'x') }
        Remove-ItemProperty -LiteralPath "$reg\Run" -Name 'DiscordPTB' -ErrorAction SilentlyContinue
        Set-ItemProperty -LiteralPath "$reg\Run" -Name 'Discord (GPUI)' -Value $c[0]
        Remove-Cinder; $then = Both; Remove-UninstallEntry
        foreach ($s in @('then', $then, $c[2]), @('at the end', (Both), $c[3])) { Check "the new app's entry, a Discord there: $($c[1]), $($c[0].Replace($top, '')), $($s[0])" $s[1] $(if ($s[2] -eq 'same') { " | $($c[0])" } else { $s[2] }) }
    }
} finally {
    Remove-Item -LiteralPath $reg -Recurse -Force -ErrorAction SilentlyContinue
    Remove-Item -LiteralPath $top -Recurse -Force -ErrorAction SilentlyContinue
}
exit $fail
