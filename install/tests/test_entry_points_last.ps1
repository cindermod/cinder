# install.ps1 Complete-Install: what opens Cinder (Discord's shortcuts, discord://, the line in Windows' list of apps)
# is changed only once Cinder is ready, and when something fails, it is as it was before that run. Loads the functions from
# the script's syntax tree and runs them on real .lnk files in a temp folder and a registry key of its own.
#   powershell -NoProfile -ExecutionPolicy Bypass -File install/tests/test_entry_points_last.ps1
# It really deletes, so nothing below runs on a PC that somebody uses: only on GitHub Actions, or in a virtual machine
# made for this whose user is called "cinder".
if (-not ($env:GITHUB_ACTIONS -eq 'true' -and $env:RUNNER_ENVIRONMENT -eq 'github-hosted' -and $env:USERNAME -eq 'runneradmin') -and
    ((Get-CimInstance Win32_ComputerSystem).Model -ne 'Virtual Machine' -or $env:USERNAME -ne 'cinder')) {
    'refused: only on GitHub Actions, or in a virtual machine for tests with the user "cinder"'; exit 2
}
$ErrorActionPreference = 'Stop'
$err = $null
$ast = [System.Management.Automation.Language.Parser]::ParseFile((Resolve-Path (Join-Path $PSScriptRoot '..\install.ps1')), [ref]$null, [ref]$err)
if ($err) { "FAIL: install.ps1 doesn't parse: $($err[0])"; exit 1 }
. (Join-Path $PSScriptRoot 'copied.ps1'); . ([scriptblock]::Create((Not-Copied $ast)))
foreach ($name in 'Find-DiscordLinks', 'Discord-StartupCommand', 'Set-DiscordStartup', 'Startup-InCinder', 'Startup-Flags', 'Set-Startup', 'Startup-ToCinder', 'Startup-ToDiscord', 'Complete-Install', 'Remove-OldEntries', 'Get-SignInEntry', 'Entries-Before', 'Undo-Install', 'Clear-OldCopy', 'Put-App', 'Save-Settings', 'Set-EntryPoints', 'Set-OwnIcons', 'New-DiscordPlace', 'Discord-Icon', 'Save-LinkHandler', 'Do-Shortcuts', 'Register-Cinder', 'Start-Watcher',
        'Restore-EntryPoints', 'Discord-Own', 'Plain-Folder', 'Surely-Gone', 'Discord-Gone', 'Gone-Discord', 'Read-Shortcut', 'Opens-Cinder', 'Is-OurExe', 'New-Shortcut', 'Menu-Icon', 'Set-ReadOnly', 'Current-Build', 'Phoenix-Builds', 'App-Exe', 'Taken-Shortcuts', 'Check-ShortcutBackup',
        'Remove-Backup', 'Remove-Later', 'Keep-Once', 'Copy-Whole', 'Discord-Shortcuts', 'Save-Takeover', 'Save-Json', 'Read-Json', 'To-Hash', 'Restore-Protocol', 'Proto-Now',
        'Proto-Before', 'Save-ProtoBefore', 'Into-Cinder', 'Prop', 'Remove-ProtoValue', 'Reload-Settings', 'Move-Whole', 'Held-File', 'Files-In', 'Raw-Path', 'Is-There', 'Is-Link', 'Gone-Lines', 'Others-In', 'Is-OurBackup',
        'App-Leftovers', 'Is-Unfinished', 'Restore-OldApp', 'Swap-OldApp', 'Join-Halves', 'Lock-Held', 'Do-Install', 'Forget-OtherApp', 'Pinned-Newer', 'Own-Channel', 'Older-Release', 'Version-Ge',
        # what makes the name of an old copy free, as it really is
        'Set-Aside', 'Has-Phoenix', 'Is-Phoenix', 'Is-Marked', 'Is-Recorded', 'Real-Path', 'Folder-Times', 'App-Names', 'Remove-App', 'Remove-Ours', 'Copies-In', 'Load-Remover', 'Start-Remover') {
    $f = $ast.Find({ param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq $name }, $true)
    if (-not $f) { "FAIL: install.ps1 has no function $name"; exit 1 }
    . ([scriptblock]::Create($f.Extent.Text))
}
foreach ($name in '$DiscordLnks', '$CinderAppFiles', '$CinderUnfinished') {
    $f = $ast.Find({ param($n) $n -is [System.Management.Automation.Language.AssignmentStatementAst] -and $n.Left.Extent.Text -eq $name }, $true)
    . ([scriptblock]::Create($f.Extent.Text))
}

$top = Join-Path ([IO.Path]::GetTempPath()) ('cinder-order-test-' + [Guid]::NewGuid().ToString('N').Substring(0, 8))
New-Item -ItemType Directory -Path $top | Out-Null
$top = (Get-Item -LiteralPath $top).FullName
$reg = 'HKCU:\Software\' + (Split-Path -Leaf $top)
$script:Side = 'stable'; $script:LnkName = 'Cinder'; $script:SideName = ''; $script:AppExe = 'Discord.exe'
$script:DiscordDir = "$top\Discord"; $script:CinderHome = "$top\Cinder"; $script:AppDir = "$top\Cinder\app"
$script:ProgramsDir = "$top\programs"; $script:DesktopDir = "$top\desktop"; $script:TaskbarDir = "$top\taskbar"
$script:RecordPath = "$top\Cinder\install.json"; $script:LauncherCfg = "$top\Cinder\launcher.json"
$script:ProtoRoot = "$reg\discord"; $script:ProtoKey = "$($script:ProtoRoot)\shell\open\command"; $script:ProtoIcon = "$($script:ProtoRoot)\DefaultIcon"
$script:UninstallKey = "$reg\Uninstall\Cinder"; $script:RunKey = "$reg\Run"
$script:Phx = $script:DiscordDir; $script:PhxOwned = $null; $script:PhxVersion = '2.0.9'; $script:PhxChannel = 'stable'
$CinderAppDll = 'cindercore.dll'; $DryRun = $false; $script:KeptStill = @(); $script:NotBack = @(); $script:Kept = $null
$script:KeptFiles = @(); $script:KeptPhoenix = @(); $script:StayedInApp = ''; $script:Away = $null; $script:Stuck = @(); $script:Steps = New-Object Collections.ArrayList

# What an install changes goes through Act or Save-Json: each of these can fail here, the nth of a run.
${function:Save-Json-Real} = ${function:Save-Json}
function Step-Now([string]$What) { $script:Now++; $script:Names += $What.Replace("$top\", ''); if ($script:Now -eq $script:FailAt) { throw "made up: $What" } }
function Act([string]$What, [scriptblock]$Do, [string]$Real) { if ($script:Counts) { Step-Now $What }; & $Do }
function Save-Json([string]$Path, $Obj) { if ($script:Counts) { Step-Now "write $(Split-Path -Leaf $Path)" }; Save-Json-Real $Path $Obj }
$script:FailAfterLinks = $false
function Run-Step([int]$I, [scriptblock]$Body) {
    $script:Order += $I
    if ($script:FailAfterLinks -and $I -eq $script:stepOf.finish) { throw 'failure after shortcuts' }
    & $Body | Out-Null
}
function Log { }
function Say([string]$Text) { $script:Said += $Text.Trim() }
function Short([string]$Path) { return $Path.Replace("$top\", '') }
function Saved-Base { return $null }
function Compat { return @{ status = 'ok'; gate = $null } }
function Watcher-Runs { return $true }
function Get-RegValue([string]$Key, [string]$Name) { try { return (Get-ItemProperty -LiteralPath $Key -Name $Name -ErrorAction Stop).$Name } catch { return $null } }
function Start-Process($Exe, $ArgumentList) { $script:Started += "$([IO.File]::ReadAllText($Exe)) $ArgumentList"; return [pscustomobject]@{ Id = 0 } }
function Stage-App { return "$top\stage" }
function Assert-NoDiscord { }
function Linked-Elsewhere([switch]$Install) { }
function Remove-Whole([string]$Path) { if (Test-Path -LiteralPath $Path) { Remove-Item -LiteralPath $Path -Recurse -Force } }
function Remove-Unused([string]$Path) { Remove-Whole $Path }
# A folder with a program's file in it open: Windows gives it no other name.
${function:Move-Whole-Real} = ${function:Move-Whole}
function Move-Whole([string]$From, [string]$To) { if ($script:Stuck -contains (Split-Path -Leaf $From)) { throw "a program has a file in $(Split-Path -Leaf $From) open" }; Move-Whole-Real $From $To }
function Close-Cinder { $script:Stuck = @($script:Stuck | Where-Object { $_ -ne 'app' }); 'nothing running' }
# Do-Install up to where it would download
function Banner { }
function Load-Manifest { }
function Find-Phoenix { }
function Assert-NotInBuilds { }
function Show-Facts { }
function Section([string]$Title) { }
function Asset { return @{ } }
function Fail([string]$Text) { throw $Text }
function Step { throw 'goes on' }
function Try-Update {
    $script:Man = [pscustomobject]@{ missing = @(); files = @([pscustomobject]@{ role = 'script'; name = 'install.ps1' }); discord = [pscustomobject]@{ } }
    $script:Release = $script:InstalledVersion = $script:ReleaseBuild; $script:OsArch = 'windows-x86_64'
    $script:Record = To-Hash (Read-Json $script:RecordPath); $script:LCfg = To-Hash (Read-Json $script:LauncherCfg)
    try { $null = Do-Install; return 'up to date' } catch { return "$_" }
}
# Cinder.exe --build-only: writes down which Discord it may build for, and what of this run was there by then
function First-Build {
    $script:AtBuild = Entries
    $script:InUse = $null
    $script:Settings = To-Hash (Read-Json $script:LauncherCfg)
    if ($script:Build -eq 'all gone') {   # Cinder.exe and every shortcut to it, by another program
        foreach ($l in @(Get-ChildItem -LiteralPath $top -Recurse -Filter *.lnk)) { if ((Read-Shortcut $l.FullName).target -ieq "$script:AppDir\Cinder.exe") { Remove-Item -LiteralPath $l.FullName -Force } }
        Remove-Item -LiteralPath "$script:AppDir\Cinder.exe"; return
    }
    if ($script:Build -like 'stuck *') { $script:Stuck = $script:Build.Split(' ') }
    if ($script:Build -eq 'fails' -or $script:Build -like 'stuck *') { throw 'setup for this version of Discord failed' }
    $script:Settings['allowed'] = @{ '2.0.9' = 'install' }
    Save-Json-Real $script:LauncherCfg $script:Settings
    if (-not (Reload-Settings)) { throw 'not read' }
    if ($script:Build -eq 'open') { $script:InUse = 'Discord is open' }
    if ($script:Build -eq 'gone') { Remove-Item -LiteralPath "$script:AppDir\Cinder.exe" }
}

function Put([string]$File, [string]$Text) { New-Item -ItemType Directory -Force -Path (Split-Path $File) | Out-Null; [IO.File]::WriteAllText($File, $Text) }
function Tree([string]$Key) {
    if (-not (Test-Path -LiteralPath $Key)) { return "$(Split-Path -Leaf $Key): none" }
    foreach ($k in @(Get-Item -LiteralPath $Key) + @(Get-ChildItem -LiteralPath $Key -Recurse)) { "$($k.Name.Replace((Split-Path -Leaf $reg), '')): $(($k.GetValueNames() | Sort-Object | ForEach-Object { "$_=$($k.GetValue($_))" }) -join ', ')" }
}
# What opens Cinder or Discord: each shortcut's target, with whether it is read-only, and the registry
function Entries {
    $l = foreach ($d in 'programs', 'desktop', 'taskbar') {
        foreach ($e in @(Get-ChildItem -LiteralPath "$top\$d" -Recurse -Filter *.lnk | Sort-Object FullName)) { $s = Read-Shortcut $e.FullName; "$($e.FullName) > $($s.target) $($s.args) $($s.icon)$(if ($e.IsReadOnly) { ' read-only' })" }
    }
    return ((@($l) + @(Tree $script:ProtoRoot) + @(Tree $script:UninstallKey) + @(Tree $script:RunKey)) -join "`n").Replace("$top\", '')
}
function App { return "$(if (Test-Path -LiteralPath "$script:AppDir\Cinder.exe") { [IO.File]::ReadAllText("$script:AppDir\Cinder.exe") } else { 'none' })$(if (Test-Path -LiteralPath "$script:AppDir.old") { ', app.old' })$(if (Test-Path -LiteralPath "$script:AppDir\install-unfinished") { ', unfinished' })" }
function Json([string]$Path) { return $(if (Test-Path -LiteralPath $Path) { (To-Hash (Read-Json $Path)).GetEnumerator() | Where-Object { $_.Name -ne 'installed' } | Sort-Object Name | ForEach-Object { "$($_.Name)=$(ConvertTo-Json $_.Value -Compress -Depth 5)" } } else { 'none' }) -join '; ' }

$stepOf = @{ put = 1; build = 2; links = 3; finish = 4 }   # (used with $script: below, as a caller's own variable of that name would hide it)
function Install([string]$Version, [string]$Build, [int]$FailAt, [string]$Mode = 'Replace') {
    Put "$top\stage\Cinder.exe" $Version
    $script:ReleaseBuild = $Version; $script:Build = $Build; $script:FailAt = $FailAt; $script:Now = 0; $script:Names = @(); $script:Counts = $true
    $script:Order = @(); $script:Said = @(); $script:Started = @(); $script:AtBuild = $null; $script:Takeover = @()
    $script:ModeNow = $Mode; $script:GateNow = 'Open'
    $script:Record = To-Hash (Read-Json $script:RecordPath); $script:LCfg = To-Hash (Read-Json $script:LauncherCfg)
    try { Complete-Install $script:stepOf { $script:Counts = $false; Put-App 'x' "$top\new.dll" "$top\new.ps1"; $script:Counts = $true } $Mode 'Open' $false; return 'done' }
    catch { return "$_" } finally { $script:Counts = $false }
}
# A name in here that is also a script-wide one of install.ps1's (upper and lower case are the same) would change what is tested.
$own = @($ast.FindAll({ param($n) $n -is [System.Management.Automation.Language.VariableExpressionAst] -and $n.VariablePath.IsScript }, $true) |
    ForEach-Object { $_.VariablePath.UserPath -replace '^script:', '' } | Sort-Object -Unique)
$types = @{}
function Check-OwnVariables {
    $changed = foreach ($name in $own) {
        $v = Get-Variable -Name $name -Scope Script -ErrorAction SilentlyContinue
        if (-not $v -or $null -eq $v.Value) { continue }
        $is = $v.Value.GetType().Name
        if (-not $types[$name]) { $types[$name] = $is } elseif ($types[$name] -ne $is) { "$name was $($types[$name]) and is $is" }
    }
    Check "the types of install.ps1's own variables" ($changed -join ', ') ''
}
# A PC with Discord, and the Cinder from before (fresh: none)
function Start-Pc([string]$Before) {
    Get-ChildItem -LiteralPath $top -Force | Remove-Item -Recurse -Force
    if (Test-Path -LiteralPath $reg) { Remove-Item -LiteralPath $reg -Recurse -Force }
    foreach ($d in 'programs', 'desktop', 'taskbar', 'Cinder') { New-Item -ItemType Directory -Path "$top\$d" | Out-Null }
    $script:Stuck = @(); Start-Remover; $script:Watched = $Before -ne 'fresh'   # (Close-Cinder: its watcher ran)
    New-Item -Path $script:RunKey -Force | Out-Null
    Put "$top\new.dll" 'dll'; Put "$top\new.ps1" 'ps1'; Put "$script:DiscordDir\Discord.exe" 'discord'
    New-Shortcut "$top\programs\Discord.lnk" "$script:DiscordDir\Discord.exe" '' $top 'Discord' $null
    New-Shortcut "$top\desktop\Discord.lnk" "$script:DiscordDir\Discord.exe" 'mine' $top 'Discord' $null
    foreach ($k in @($script:ProtoRoot, 'URL:discord'), @($script:ProtoKey, 'C:\x\Discord.exe %1'), @($script:ProtoIcon, 'C:\x\Discord.exe,0')) { New-Item -Path $k[0] -Force | Out-Null; Set-ItemProperty -LiteralPath $k[0] -Name '(default)' -Value $k[1] }
    Set-ItemProperty -LiteralPath $script:ProtoRoot -Name 'URL Protocol' -Value ''
    Set-ItemProperty -LiteralPath $script:RunKey -Name 'Discord' -Value 'theirs'
    if ($Before -ne 'fresh') { $ended = Install '1.0.0' 'works' 0 $Before; if ($ended -ne 'done') { "FAIL: the Cinder from before could not be installed: $ended | $($script:Said)"; $script:fail++ } }
}
$fail = 0
function Check([string]$Name, $Got, $Want) {
    if ("$Got" -ceq "$Want") { "PASS: $Name" } else { "FAIL: $Name`n   got  $Got`n   want $Want"; $script:fail++ }
}

try {
    Check-OwnVariables
    # -Update brings a new version, -Repair the same one
    foreach ($c in @('a fresh install', 'fresh', '2.0.0'), @('-Update', 'Replace', '2.0.0'), @('-Repair', 'Replace', '1.0.0'), @('-Update, alongside', 'Alongside', '2.0.0')) {
        $what, $from, $to = $c
        $mode = if ($from -eq 'fresh') { 'Replace' } else { $from }
        $Update = $what -like '-Update*'

        Start-Pc $from; Check-OwnVariables
        $before = Entries; $cfg = Json $script:LauncherCfg; $rec = Json $script:RecordPath
        $ended = Install $to 'fails' 0 $mode
        Check "${what}: a first build that fails changes nothing that opens Cinder or Discord" (Entries) $before
        Check "${what}: it ends there, with the reason" "$ended | $($script:Order -join ' ')" 'setup for this version of Discord failed | 1 2'
        if ($from -eq 'fresh') {
            Check "${what}: and says what is there" "$($script:Said[0]) | $($script:Started.Count) started" 'Discord''s shortcuts and links are as they were, and nothing opens Cinder. Its files are in Cinder. | 0 started'
        } else {
            Check "${what}: the Cinder from before is back, with its settings and record" "$(App) | $(Json $script:LauncherCfg) | $(Json $script:RecordPath)" "1.0.0 | $cfg | $rec"
            Check "${what}: and says so" "$($script:Said -join ' ') | $($script:Started -join ' ')" 'The Cinder from before is back in its place, and opens as before. | 1.0.0 --watch'
        }
        Check "${what}: the next try works" (Install $to 'works' 0 $mode) 'done'
        $good = Entries

        Start-Pc $from
        $null = Install $to 'gone' 0 $mode
        Check "${what}: Cinder.exe is gone after the build" "$((Entries) -ceq $before) | $(App)" "True | $(if ($from -eq 'fresh') { 'none, unfinished' } else { '1.0.0' })"

        Start-Pc $from
        $null = Install $to 'all gone' 0 $mode
        Check "${what}: Cinder.exe and the shortcuts to it are gone after the build" "$(Entries)`n$(App)" "$before`n$(if ($from -eq 'fresh') { 'none, unfinished' } else { '1.0.0' })"

        # success, as before this order: everything there, the old copy gone, the watcher last
        Start-Pc $from
        Check "${what}: it works" "$(Install $to 'works' 0 $mode) | $($script:Order -join ' ') | $(App) | $($script:Started -join ' ')" "done | 1 2 3 4 | $to | $(if ($from -ne 'fresh') { "$to --watch" })"
        Check "${what}: nothing was changed before Cinder was ready" $script:AtBuild $before
        Check "${what}: the same as after a second try" (Entries) $good
        $set = To-Hash (Read-Json $script:LauncherCfg); $r = To-Hash (Read-Json $script:RecordPath)
        Check "${what}: what the first build saved is still there" "$($set['allowed'].'2.0.9') $($set['app_access']) $([bool]$set['url_handler'])" "install True $($mode -eq 'Replace')"
        Check "${what}: the record" "$($r['version']) $($r['mode']) $(@($r['takeover'] | Where-Object { $_ }).Count)" "$to $mode $(if ($mode -eq 'Replace') { 3 } else { 0 })"
        $n = @([regex]::Matches($good, '(?m)Discord\.lnk > Cinder\\app\\Cinder\.exe')).Count
        Check "${what}: who opens Cinder" "$n $($good.Contains('Cinder.lnk > Cinder\app\Cinder.exe')) $($good.Contains("DisplayVersion=$to")) $($good.Contains('--watch')) $($good.Contains('gate only'))" "$(if ($mode -eq 'Replace') { '2 False' } else { '0 True' }) True False False"
        Check "${what}: only the Start menu's icon is read-only, and only with Replace" (@($good -split "`n" -like '* read-only' | ForEach-Object { ($_ -split ' > ')[0] }) -join ' ') "$(if ($mode -eq 'Replace') { 'programs\Discord.lnk' })"
        $last = $script:Now

        # each step after the new files fails once
        $bad = @()
        for ($i = 1; $i -le $last; $i++) {
            Start-Pc $from
            # (an old shortcut that can't be given back first is no failure: it goes on opening Cinder)
            $done = (Install $to 'works' $i $mode) -eq 'done'
            if ($done -and $script:Names[$i - 1] -notlike '*takeover\shortcut-*') { $bad += "$i ($($script:Names[$i - 1])): said done" }
            if ((Entries) -cne $(if ($done) { $good } else { $before })) { $bad += "$i ($($script:Names[$i - 1])): $(Entries)" }
            $r = To-Hash (Read-Json $script:RecordPath)
            if ("$($r['mode'])" -ne $(if ($from -eq 'fresh') { '' } else { $mode })) { $bad += "$i ($($script:Names[$i - 1])): the record says $($r['mode'])" }
            if ((Install $to 'works' 0 $mode) -ne 'done' -or (Entries) -cne $good -or (App) -cne $to) { $bad += "$i ($($script:Names[$i - 1])): the next try" }
        }
        Check "${what}: each of its $last later steps fails, and what opens Cinder or Discord is as before" ($bad -join "`n") ''

        # Discord is open: not a failure
        Start-Pc $from
        Check "${what}: Discord is open" "$(Install $to 'open' 0 $mode) | $((Entries) -ceq $good) | $($script:Started -join ' ') | $($script:InUse)" "done | True | $to --watch | Close Discord completely. Cinder then finishes by itself in a few minutes."
    }
    # a Cinder from before 1.0: its sign-in entry and its shortcut for Discord without plugins go with the first run that works
    foreach ($c in @('works', $false), @('fails', $true)) {
        Start-Pc 'Replace'
        $run = "`"$script:AppDir\Cinder.exe`" --watch"; $gateLnk = "$top\programs\Cinder (access gate only).lnk"
        Set-ItemProperty -LiteralPath $script:RunKey -Name 'Cinder' -Value $run
        New-Shortcut $gateLnk "$script:AppDir\Cinder.exe" '--gate-only' $top 'Discord' $null
        $before = Entries
        $null = Install '2.0.0' $c[0] 0
        $left = Get-RegValue $script:RunKey 'Cinder'
        Check "a Cinder from before 1.0, the update $($c[0])" "$($left -eq $run) $(Test-Path -LiteralPath $gateLnk) $((Entries) -ceq $before) | theirs: $(Get-RegValue $script:RunKey 'Discord') | $($script:Started -join ' ')" "$($c[1]) $($c[1]) $($c[1]) | theirs: theirs | $(if ($c[1]) { '1.0.0' } else { '2.0.0' }) --watch"
    }
    # somebody else's sign-in entry that is called Cinder: never changed
    foreach ($c in 'works', 'fails') {
        Start-Pc 'Replace'; $theirs = '"C:\Games\Cinder.exe" --watch'
        Set-ItemProperty -LiteralPath $script:RunKey -Name 'Cinder' -Value $theirs
        $null = Install '2.0.0' $c 0
        Check "somebody else's sign-in entry named Cinder, the update $c" (Get-RegValue $script:RunKey 'Cinder') $theirs
    }
    Start-Pc 'Replace'; $script:Watched = $false; $null = Install '2.0.0' 'fails' 0
    Check 'no watcher ran before: none starts after the way back' "$($script:Started.Count) | $(App)" '0 | 1.0.0'
    # What comes after a run that was stopped or could not put everything back: -Update from 1.0.0 to 2.0.0
    $Update = $true; $mode = 'Replace'
    Start-Pc 'Replace'; $before = Entries; $null = Install '2.0.0' 'works' 0; $good = Entries
    $aside = "2.0.0, app.old, unfinished"

    Start-Pc 'Replace'; $null = Install '2.0.0' 'stuck app' 0
    Check 'somebody opened the new Cinder during its first build: it is closed, and the one from before is back' "$(App) | $((Entries) -ceq $before)" '1.0.0 | True'

    Start-Pc 'Replace'; $null = Install '2.0.0' 'stuck app.old' 0
    Check 'app.old can''t move: app stays there' "$(App) | $((Entries) -ceq $before)" "$aside | True"
    Check 'and it says so' ($script:Said -join ' ').Replace("$top\", '') 'The Cinder from before is still in Cinder\app.old and could not go back (a program has a file in app.old open). Close programs that use a file in there or in Cinder\app, then run this again.'
    Check '-Update is not up to date then' (Try-Update) 'goes on'
    App-Leftovers
    Check 'while it can''t move, nothing is lost' (App) $aside
    $script:Stuck = @('app.old')
    Check 'and no install replaces it' "$((Install '2.0.0' 'works' 0) -like 'The Cinder from before is still in *') | $(App)" "True | $aside"
    $script:Stuck = @(); App-Leftovers
    Check 'one that can start stays until another install really takes its place' (App) $aside
    Restore-OldApp
    Check 'which brings the one from before back first' "$(App) | $((Entries) -ceq $before)" '1.0.0 | True'

    Start-Pc 'Replace'; $null = Install '2.0.0' 'stuck app.old' 0; $script:Stuck = @()
    $null = Install '2.0.0' 'fails' 0
    Check 'a second first build that fails: still the one from before' "$(App) | $((Entries) -ceq $before)" '1.0.0 | True'

    Start-Pc 'Replace'; $null = Install '2.0.0' 'stuck app.old' 0; $script:Stuck = @()
    Remove-Item -LiteralPath "$script:AppDir\Cinder.exe"; App-Leftovers
    Check 'without a Cinder.exe nothing in app can start: the next run brings the one from before back at once' "$(App) | $((Entries) -ceq $before)" '1.0.0 | True'

    Start-Pc 'Replace'; Put "$top\stage\Cinder.exe" '2.0.0'; $script:ReleaseBuild = '2.0.0'; Put-App 'x' "$top\new.dll" "$top\new.ps1"
    Check 'the window is closed during the first build' (App) $aside
    Check '-Update after that goes on' (Try-Update) 'goes on'
    $Uninstall = $true; App-Leftovers; $Uninstall = $false
    Check 'an uninstall needs nothing back' (App) $aside

    Start-Pc 'Replace'; $null = Install '2.0.0' 'stuck app.old app.failed' 0
    Check 'neither of them can move: Discord opens without Cinder' "$(App) | $([regex]::IsMatch((Entries), 'Discord\.lnk > Cinder|command.*Cinder')) | $((Entries).Contains('desktop\Discord.lnk > Discord\Discord.exe mine'))" 'none, app.old | False | True'
    $script:Stuck = @(); App-Leftovers
    Check 'and the next run brings both back' "$(App) | $(Install '2.0.0' 'works' 0) | $(App) | $((Entries) -ceq $good)" '1.0.0 | done | 2.0.0 | True'

    Start-Pc 'Replace'; $script:Stuck = @('app.new', 'app.old'); $null = Install '2.0.0' 'works' 0
    Check 'the new files can''t go in, nor the old ones back: Discord opens without Cinder' "$(App) | $([regex]::IsMatch((Entries), 'Discord\.lnk > Cinder|command.*Cinder'))" 'none, app.old | False'

    Start-Pc 'Replace'; Remove-Item -LiteralPath "$top\new.ps1"; $null = Install '2.0.0' 'works' 0
    Check 'Put-App fails after the new files are in' "$(App) | $((Entries) -ceq $before)" '1.0.0 | True'

    Start-Pc 'Replace'; $null = Install '2.0.0' 'works' 1
    $null = Install '2.0.0' 'works' 0; $last = $script:Now
    Start-Pc 'Replace'; $null = Install '2.0.0' 'works' $last
    Check 'the last step fails: the new one stays, not finished' "$(App) | $((Entries) -ceq $before)" "$aside | True"
    Check '-Update finishes that' "$(Try-Update) | $(Install '2.0.0' 'works' 0) | $(App) | $((Entries) -ceq $good) | $(Try-Update)" 'goes on | done | 2.0.0 | True | up to date'

    Start-Pc 'Replace'; Put "$script:AppDir\notes.txt" 'mine'; $null = Install '2.0.0' 'works' 0
    Check 'a file in app that isn''t Cinder''s is kept' "$(App) | $(@(Get-ChildItem -LiteralPath "$script:CinderHome\kept-files" -Recurse -File | ForEach-Object { $_.Name }) -join ' ')" '2.0.0 | notes.txt'

    # a shortcut that was gone before this run: an update leaves it so, and its original stays for the uninstall; a repair brings it back
    foreach ($Update in $true, $false) {
        Start-Pc 'Replace'
        Remove-Item -LiteralPath "$top\desktop\Discord.lnk"
        $null = Install '2.0.0' 'works' 0
        $r = @((To-Hash (Read-Json $script:RecordPath))['takeover'] | Where-Object { $_.path -eq "$top\desktop\Discord.lnk" })
        Check "gone before, update ${Update}" "$(Test-Path -LiteralPath "$top\desktop\Discord.lnk") | $($r.Count) in the record | its original: $((Read-Shortcut $r[0].backup).args)" "$(-not $Update) | 1 in the record | its original: mine"
    }
    $Update = $false

    # Replace makes Discord's own icons open Cinder, so Cinder has none of its own; there is always something that opens it.
    # Each: what the PC has, what an install does, and what it leaves
    $exe = "$script:AppDir\Cinder.exe"; $menu = "$top\programs\Discord.lnk"
    function Remove-DiscordIcons { foreach ($d in 'programs', 'desktop') { Remove-Item -LiteralPath "$top\$d\Discord.lnk" } }
    function Add-OwnIcons { foreach ($d in 'programs', 'desktop') { New-Shortcut "$top\$d\Cinder.lnk" $exe '' $script:AppDir 'Discord with Cinder' $null } }
    # (CinderInstaller.exe installed it: no install.json, its own icon, its line in Windows' list of apps)
    function Start-Window {
        Start-Pc 'fresh'; Put $exe '2.0.0'; Put $script:LauncherCfg '{"app_access": true}'
        New-Shortcut "$top\programs\Cinder.lnk" $exe '' $script:AppDir 'Discord with Cinder' $null
        New-Item -Path $script:UninstallKey -Force | Out-Null; Set-ItemProperty -LiteralPath $script:UninstallKey -Name 'UninstallString' -Value '"C:\x\CinderInstaller.exe" --uninstall'
    }
    function Draw-Plan { }
    function End-Plan { }
    function Step { return 3 }
    function Shortcuts([string]$Mode, [int]$FailAt, [bool]$Desktop) {
        $script:FailAt = $FailAt; $script:Now = 0; $script:Names = @(); $script:Said = @(); $script:Takeover = @(); $script:GateNow = $null
        $script:Record = To-Hash (Read-Json $script:RecordPath); $script:LCfg = To-Hash (Read-Json $script:LauncherCfg)
        $script:Counts = $true
        try { $null = Do-Shortcuts; return 'done' } catch { return "$_" } finally { $script:Counts = $false }
    }
    # Every step of $Run fails once: what opens Cinder or Discord, and the mode in the record, are as before, and the next try works.
    function Test-EachStep([string]$What, [scriptblock]$Start, [scriptblock]$Run, [switch]$StillOne) {
        & $Start; $was = Entries; $modeWas = (To-Hash (Read-Json $script:RecordPath))['mode']
        $ended = & $Run 0; $want = Entries; $wantBoth = if ($StillOne) { Both }; $count = $script:Now; $bad = @()
        for ($n = 1; $n -le $count; $n++) {
            & $Start; $done = (& $Run $n) -eq 'done'; $name = "$n ($($script:Names[$n - 1]))"
            # (one that can't be given back first is no failure: it goes on opening Cinder)
            if ($done -and $script:Names[$n - 1] -notmatch 'takeover\\shortcut-|\(Cinder made it\)') { $bad += "${name}: said done" }
            # (StillOne: Discord's shortcut that couldn't go back opens Cinder until the next try. Only that one: what starts with Windows is right)
            if (-not ($StillOne -and $done -and $script:NotBack.Count) -and (Entries) -cne $(if ($done) { $want } else { $was })) { $bad += "${name}: $(Entries)" }
            if ($StillOne -and $done -and (Both) -cne $wantBoth) { $bad += "${name}: starts with Windows: $(Both)" }
            if (-not $done -and "$((To-Hash (Read-Json $script:RecordPath))['mode'])" -ne "$modeWas") { $bad += "${name}: the record has another mode" }
            if ((& $Run 0) -ne 'done' -or (Entries) -cne $want) { $bad += "${name}: the next try" }
        }
        Check "${What}: it works, and each of its $count steps that fails leaves all as before" "$ended $($count -gt 3) $($bad -join "`n")" 'done True '
        & $Start; $null = & $Run 0
    }
    function Opens { return @(Get-ChildItem -LiteralPath $top -Recurse -Filter *.lnk | Where-Object { $_.FullName -notlike '*\takeover\*' -and (Read-Shortcut $_.FullName).target -ieq $exe } | ForEach-Object { $_.FullName.Replace("$top\", '') } | Sort-Object) -join ' ' }
    function Give-Back { $script:Record = To-Hash (Read-Json $script:RecordPath); $script:LeaveGone = @(); $null = Restore-EntryPoints }

    Test-EachStep 'a Cinder from before with icons of its own' { Start-Pc 'Replace'; Add-OwnIcons } { param($nth) Install '2.0.0' 'works' $nth }
    Check 'they are gone, Discord''s icons open Cinder' (Opens) 'desktop\Discord.lnk programs\Discord.lnk'
    Test-EachStep 'somebody else''s shortcuts called Cinder' { Start-Pc 'Replace'; foreach ($d in 'programs', 'desktop') { New-Shortcut "$top\$d\Cinder.lnk" 'C:\Windows\notepad.exe' '' $top 'mine' $null } } { param($nth) Install '2.0.0' 'works' $nth }
    Check 'somebody else''s shortcut called Cinder stays' (Read-Shortcut "$top\programs\Cinder.lnk").target 'C:\Windows\notepad.exe'
    Set-OwnIcons $true $true
    foreach ($d in 'programs', 'desktop') {
        Check "Alongside leaves another app called Cinder alone in $d" (Read-Shortcut "$top\$d\Cinder.lnk").target 'C:\Windows\notepad.exe'
    }

    Start-Pc 'fresh'
    Remove-DiscordIcons
    $onlyLink = Join-Path $script:ProgramsDir 'Startup\Chat.lnk'
    New-Shortcut $onlyLink "$script:DiscordDir\Discord.exe" '--start-inactive' $top 'Discord' $null
    Check 'only a sign-in shortcut before install' (Install '2.0.0' 'works' 0) 'done'
    Check 'also gives a clickable Start menu icon' (Opens) 'programs\Discord.lnk programs\Startup\Chat.lnk'
    Check 'preserves inactive launch' (Read-Shortcut $onlyLink).args '-- --start-inactive'
    $held = [IO.File]::Open($onlyLink, 'Open', 'Read', 'None')
    try {
        Give-Back
        Check 'cannot finish uninstall with an unreadable sign-in shortcut' $script:NotBack.Count 1
    } finally { $held.Dispose() }
    Give-Back
    Check 'restores the renamed shortcut' (Read-Shortcut $onlyLink).target "$script:DiscordDir\Discord.exe"
    Check 'restores original argument' (Read-Shortcut $onlyLink).args '--start-inactive'
    Check 'removes only the extra menu icon' (Test-Path -LiteralPath $menu) 'False'

    Start-Pc 'fresh'
    $signInCommand = '"' + $script:DiscordDir + '\Discord.exe"'
    Set-ItemProperty -LiteralPath $script:RunKey -Name 'Discord' -Value $signInCommand
    $launchArgs = '--processStart Discord.exe --process-start-args "--start-minimized"'
    Put "$script:DiscordDir\Update.exe" 'stub'
    New-Shortcut $onlyLink "$script:DiscordDir\Update.exe" $launchArgs $top 'Discord' $null
    Check 'sign-in shortcut and Run entry' (Install '2.0.0' 'works' 0) 'done'
    Check 'both open Cinder' "$(Get-RegValue $script:RunKey 'Discord') | $((Read-Shortcut $onlyLink).target)" ('"' + $exe + '" | ' + $exe)
    Check 'keeps minimized launch' (Read-Shortcut $onlyLink).args '-- --start-minimized'
    Give-Back
    Check 'restores both entries' "$(Get-RegValue $script:RunKey 'Discord') | $((Read-Shortcut $onlyLink).args)" "$signInCommand | $launchArgs"

    # A previous Replace installation left sign-in alone. A failed mode switch must do the same.
    Start-Pc 'Replace'
    Set-ItemProperty -LiteralPath $script:RunKey -Name 'Discord' -Value $signInCommand
    New-Shortcut $onlyLink "$script:DiscordDir\Discord.exe" '--start-inactive' $top 'Discord' $null
    foreach ($managed in $false, $true) {
        if ($managed) {
            Check 'explicit Replace upgrade' (Install '2.0.0' 'works' 0) 'done'
            Check 'upgrade uses the existing startup entries' "$(Get-RegValue $script:RunKey 'Discord') | $((Read-Shortcut $onlyLink).target)" ('"' + $exe + '" | ' + $exe)
        }
        $beforeSwitch = Entries
        $script:FailAfterLinks = $true
        try { Check "failed switch, managed=$managed" (Install '2.0.1' 'works' 0 'Alongside') 'failure after shortcuts' }
        finally { $script:FailAfterLinks = $false }
        Check "restores exactly the prior startup choices, managed=$managed" (Entries) $beforeSwitch
    }
    Check 'switching to Alongside succeeds on retry' (Install '2.0.1' 'works' 0 'Alongside') 'done'
    Check 'Alongside returns both entries' "$(Get-RegValue $script:RunKey 'Discord') | $((Read-Shortcut $onlyLink).target)" "$signInCommand | $script:DiscordDir\Discord.exe"

    # "Discord (GPUI)", of the switch in Discord's new app: nothing is saved of it, so what counts is the command it has now and the
    # Discord there is now.
    $cinders = '"' + $exe + '" -- --start-inactive'; $regular = '"' + $script:DiscordDir + '\'; $inBuild = '"' + $script:CinderHome + '\builds\phoenix-2.0.9\Discord.exe" '
    $writes = 'Discord.exe" --processStart Discord.exe --process-start-args '
    function Both { return "$(Get-RegValue $script:RunKey 'Discord') | $(Get-RegValue $script:RunKey 'Discord (GPUI)')" }
    # (Discord's own entry: '' for none)
    function Sign-In([string]$Discord, [string]$NewApp) {
        foreach ($v in @('Discord', $Discord), @('Discord (GPUI)', $NewApp)) {
            if ($v[1]) { Set-ItemProperty -LiteralPath $script:RunKey -Name $v[0] -Value $v[1] } else { Remove-ItemProperty -LiteralPath $script:RunKey -Name $v[0] -ErrorAction SilentlyContinue }
        }
    }
    foreach ($c in @('Discord.exe" --start-inactive', $cinders), @('phoenix-2.0.1\Discord.exe" --start-minimized', $cinders.Replace('inactive', 'minimized')), @('Discord.exe" --other', "${regular}Discord.exe`" --other")) {
        Start-Pc 'fresh'; Sign-In 'theirs' "$regular$($c[0])"
        Check "the new app's entry, Replace: $($c[0])" "$(Install '2.0.0' 'works' 0) | $(Both)" "done | theirs | $($c[1])"
    }
    Start-Pc 'fresh'; Sign-In "$regular$writes`"--start-inactive --start-minimized`"" ''; $null = Install '2.0.0' 'works' 0
    Check 'what Discord itself writes, Replace' (Both) "$cinders --start-minimized | "
    $null = Install '2.0.0' 'works' 0 'Alongside'
    Check 'and back' (Both) "$regular$writes`"--start-inactive --start-minimized`" | "
    Start-Pc 'fresh'; Sign-In '' ''; $null = Install '2.0.0' 'works' 0; $null = Install '2.0.0' 'works' 0 'Alongside'
    Check 'none is made where there was none' (Both) ' | '
    Start-Pc 'Alongside'; Sign-In '' "${inBuild}--start-inactive"; $null = Install '2.0.0' 'works' 0 'Alongside'
    Check 'switched on in the Cinder alongside: an update leaves it' (Both) " | ${inBuild}--start-inactive"
    # The change to Alongside. Each: what Discord's folder has, and the two entries from then on
    foreach ($c in @('Discord.exe Update.exe', "$regular$writes`"--start-minimized`" | "), @('Update.exe', "${regular}Update.exe`" --processStart Discord.exe --process-start-args `"--start-minimized`" | "),
                   @('phoenix-2.0.9\Discord.exe phoenix-2.0.10\Discord.exe', " | ${regular}phoenix-2.0.10\Discord.exe`" --start-minimized"), @('', " | ${inBuild}--start-minimized")) {
        # (on with one flag and from a folder that Discord's update takes away, then the other flag, set in Cinder's Discord)
        Start-Pc 'fresh'; Sign-In '' "${regular}phoenix-2.0.1\Discord.exe`" --start-inactive"; $null = Install '2.0.0' 'works' 0
        Sign-In '' "${inBuild}--start-minimized"
        Remove-Item -LiteralPath $script:DiscordDir -Recurse -Force
        foreach ($f in $c[0] -split ' ' | Where-Object { $_ }) { Put "$script:DiscordDir\$f" 'discord' }
        Check "the change to Alongside, Discord has: $($c[0])" "$(Install '2.0.1' 'works' 0 'Alongside') | $(Both)" "done | $($c[1])"
    }
    # there and back with both flags, where Discord has only folders with versions
    Start-Pc 'Replace'; Sign-In '' "$cinders --start-minimized"; Remove-Item -LiteralPath $script:DiscordDir -Recurse -Force; Put "$script:DiscordDir\phoenix-2.0.10\Discord.exe" 'discord'
    foreach ($c in @('Alongside', "${regular}phoenix-2.0.10\Discord.exe`" --start-inactive --start-minimized"), @('Replace', "$cinders --start-minimized")) {
        Check "both flags, the change to $($c[0])" "$(Install '2.0.1' 'works' 0 $c[0]) | $(Both)" "done |  | $($c[1])"
    }
    Start-Pc 'Replace'; Sign-In 'theirs' $cinders; $null = Install '2.0.1' 'works' 0 'Alongside'
    Check 'the change to Alongside with another entry of Discord''s own' (Both) 'theirs | '
    Start-Pc 'Replace'; Sign-In '' $cinders; $marks = "$reg\Explorer\StartupApproved\Run"; New-Item -Path $marks -Force | Out-Null
    Set-ItemProperty -LiteralPath $marks -Name 'Discord (GPUI)' -Value ([byte[]](3, 0, 0, 0)); $null = Install '2.0.1' 'works' 0 'Alongside'
    Check 'the change to Alongside, switched off in Windows'' settings: none that is on' "$(Both) | $((Get-RegValue $marks 'Discord (GPUI)') -join ' ')" ' |  | 3 0 0 0'
    # An install that fails: both exactly as before, unless they were changed since
    foreach ($c in @('', "${inBuild}--start-minimized", 'Replace'), @('', "${regular}phoenix-2.0.1\Discord.exe`" --start-inactive", 'Replace'), @('', $cinders, 'Alongside'), @('theirs', $cinders, 'Alongside'), @($cinders, $cinders, 'Alongside')) {
        Start-Pc 'Replace'; Sign-In $c[0] $c[1]; $script:FailAfterLinks = $true
        try { $ended = Install '2.0.1' 'works' 0 $c[2] } finally { $script:FailAfterLinks = $false }
        Check "a failed install, $($c[2]), from $($c[0]) | $($c[1])" "$ended | $(Both)" "failure after shortcuts | $($c[0]) | $($c[1])"
    }
    Start-Pc 'Replace'; Sign-In '' "${inBuild}--start-inactive"; $was = Entries-Before; $null = Set-EntryPoints 'Replace' $false
    Sign-In '' 'another choice'; $script:Linked = $true; $null = Undo-Install $was
    Check 'changed since: that stays' (Both) ' | another choice'
    Test-EachStep 'the new app''s entry, Replace' { Start-Pc 'Replace'; Sign-In '' "${inBuild}--start-inactive" } { param($nth) Install '2.0.0' 'works' $nth }
    Test-EachStep 'the new app''s entry, to Alongside' { Start-Pc 'Replace'; Sign-In '' $cinders } { param($nth) Install '2.0.0' 'works' $nth 'Alongside' } -StillOne

    Test-EachStep 'no Discord shortcut, new' { Start-Pc 'fresh'; Remove-DiscordIcons } { param($nth) Install '2.0.0' 'works' $nth }
    Check 'one is made in the Start menu, read-only' "$(Opens) $((Get-Item -LiteralPath $menu).IsReadOnly)" 'programs\Discord.lnk True'
    Test-EachStep 'no Discord shortcut, again' { Start-Pc 'fresh'; Remove-DiscordIcons; $null = Install '1.0.0' 'works' 0 } { param($nth) Install '2.0.0' 'works' $nth }
    Check 'it is still the one' "$(Opens) $(@((To-Hash (Read-Json $script:RecordPath))['takeover']).Count)" 'programs\Discord.lnk 2'
    Test-EachStep 'no Discord shortcut, a Cinder from before with its own icon' { Start-Pc 'fresh'; Remove-DiscordIcons; $null = Install '1.0.0' 'works' 0
        Remove-Item -LiteralPath $menu -Force; Add-OwnIcons; $r = To-Hash (Read-Json $script:RecordPath)
        $r['takeover'] = @($r['takeover'] | Where-Object { (Prop $_ 'kind') -eq 'protocol' }); Save-Json-Real $script:RecordPath $r } { param($nth) Install '2.0.0' 'works' $nth }
    Check 'the made one instead of it' (Opens) 'programs\Discord.lnk'
    Give-Back
    Check 'given back: there was none, so it goes' "$(Test-Path -LiteralPath $menu) $($script:NotBack.Count) $($script:Gone.Count)" 'False 0 0'

    foreach ($later in 'C:\Windows\notepad.exe', "$script:DiscordDir\Discord.exe") {
        Start-Pc 'fresh'; Remove-DiscordIcons; $null = Install '2.0.0' 'works' 0; New-Shortcut $menu $later '' $top 'x' $null; [IO.File]::SetAttributes($menu, 'ReadOnly'); Give-Back
        Check "something else is in its place by then: it stays ($(Split-Path -Leaf $later))" "$((Read-Shortcut $menu).target) $((Get-Item -LiteralPath $menu).IsReadOnly)" "$later False"
    }
    Start-Pc 'fresh'; Remove-DiscordIcons; $null = Install '1.0.0' 'works' 0; Remove-Item -LiteralPath $menu -Force
    $Update = $true; $null = Install '2.0.0' 'works' 0; $null = Install '3.0.0' 'works' 0; $Update = $false
    Check 'somebody deleted it: an update does not make it again, and Cinder has its own icon' (Opens) 'programs\Cinder.lnk'
    $null = Install '3.0.0' 'works' 0
    Check 'and a repair makes it again' (Opens) 'programs\Discord.lnk'
    Start-Pc 'fresh'; Remove-DiscordIcons; New-Shortcut $menu 'C:\Windows\notepad.exe' '' $top 'mine' $null; $null = Install '2.0.0' 'works' 0
    Check 'something else is called Discord there: it stays, and Cinder has its own icon' "$((Read-Shortcut $menu).target) $(Opens)" 'C:\Windows\notepad.exe programs\Cinder.lnk'
    Start-Pc 'fresh'; Remove-DiscordIcons; Put "$script:DiscordDir\app.ico" 'ico'; $null = Install '2.0.0' 'works' 0
    Check 'it has Discord''s icon, from a place that stays' "$((Read-Shortcut $menu).icon.Replace("$top\", '')) $([IO.File]::ReadAllText("$script:CinderHome\cinder.ico"))" 'Cinder\cinder.ico,0 ico'

    $nth = 1 + @($script:Names | ForEach-Object { $_ -like 'copy *app.ico to *' }).IndexOf($true)
    Start-Pc 'fresh'; Remove-DiscordIcons; Put "$script:DiscordDir\app.ico" 'ico'
    Check 'an icon that can''t be copied stops nothing: it has Cinder''s' "$($nth -gt 0) $(Install '2.0.0' 'works' $nth) $(Opens) $((Read-Shortcut $menu).icon -ieq "$exe,0")" 'True done programs\Discord.lnk True'

    Test-EachStep 'from Replace to Alongside' { Start-Pc 'Replace' } { param($nth) Install '2.0.0' 'works' $nth 'Alongside' } -StillOne
    Check 'only Cinder''s icon opens it' "$(Opens) $((Read-Shortcut "$top\desktop\Discord.lnk").args) $((Entries) -match 'read-only')" 'programs\Cinder.lnk mine False'
    Test-EachStep 'from Alongside to Replace' { Start-Pc 'Alongside' } { param($nth) Install '2.0.0' 'works' $nth }

    # CinderInstaller.exe installed Cinder, and this makes what opens it
    Test-EachStep 'after the window, Replace' { Start-Window } { param($nth) Shortcuts 'Replace' $nth }
    $r = To-Hash (Read-Json $script:RecordPath); $set = To-Hash (Read-Json $script:LauncherCfg)
    Check 'the shortcuts, the record and the links' "$(Opens) | $($r['mode']) $($r['desktop']) $(@($r['takeover']).Count) | $([bool]$set['url_handler']) $($set['app_access'])" 'desktop\Discord.lnk programs\Discord.lnk | Replace False 3 | True True'
    Check 'its line in Windows'' list of apps is as it was' (Get-RegValue $script:UninstallKey 'UninstallString') '"C:\x\CinderInstaller.exe" --uninstall'
    Test-EachStep 'after the window, over an older Replace' { Start-Pc 'Replace'; Add-OwnIcons } { param($nth) Shortcuts 'Replace' $nth }
    Test-EachStep 'after the window, no Discord shortcut' { Start-Window; Remove-DiscordIcons } { param($nth) Shortcuts 'Replace' $nth }
    Check 'one is made' (Opens) 'programs\Discord.lnk'
    Test-EachStep 'after the window, Alongside' { Start-Window } { param($nth) Shortcuts 'Alongside' $nth $true }
    $r = To-Hash (Read-Json $script:RecordPath); $set = To-Hash (Read-Json $script:LauncherCfg)
    Check 'Cinder''s own icons only' "$(Opens) | $($r['mode']) $($r['desktop']) | $([bool]$set['url_handler'])" 'desktop\Cinder.lnk programs\Cinder.lnk | Alongside True | False'
    Check 'the icon on the desktop stays' "$(Shortcuts 'Alongside' 0) $(Opens) $((To-Hash (Read-Json $script:RecordPath))['desktop'])" 'done desktop\Cinder.lnk programs\Cinder.lnk True'
    Remove-Item -LiteralPath "$top\desktop\Cinder.lnk"
    Check 'and one that is gone stays gone' "$(Shortcuts 'Alongside' 0) $(Opens) $((To-Hash (Read-Json $script:RecordPath))['desktop'])" 'done programs\Cinder.lnk False'
    foreach ($Update in $true, $false) {
        Start-Window; $null = Shortcuts 'Replace' 0; Remove-Item -LiteralPath "$top\desktop\Discord.lnk"
        Check "somebody deleted a Discord icon, the window with -Update ${Update}" "$(Shortcuts 'Replace' 0) $(Opens)" "done $(if (-not $Update) { 'desktop\Discord.lnk ' })programs\Discord.lnk"
    }
    Test-EachStep 'after the window, from Replace to Alongside' { Start-Window; $null = Shortcuts 'Replace' 0 } { param($nth) Shortcuts 'Alongside' $nth }
    Check 'and Discord''s icons are its own again' "$(Opens) $((Read-Shortcut "$top\desktop\Discord.lnk").args)" 'programs\Cinder.lnk mine'
    Start-Window; $null = Shortcuts 'Alongside' 0
    Check 'without a mode: the one from before' "$(Shortcuts '' 0) $((To-Hash (Read-Json $script:RecordPath))['mode'])" 'done Alongside'
    foreach ($c in 'none', 'not finished') {
        Start-Window; if ($c -eq 'none') { Remove-Item -LiteralPath $exe } else { Put "$script:AppDir\$CinderUnfinished" 'x' }; $before = Entries
        Check "Cinder is ${c}: nothing changes" "$(Shortcuts 'Replace' 0) $((Entries) -ceq $before) $(Test-Path -LiteralPath $script:RecordPath)" 'Cinder is not installed yet. Nothing was changed True False'
    }
    Check-OwnVariables
} finally { Remove-Item -LiteralPath $reg -Recurse -Force -ErrorAction SilentlyContinue; Remove-Item -LiteralPath $top -Recurse -Force -ErrorAction SilentlyContinue }
if ($fail) { "$fail failed"; exit 1 }
'all passed'
