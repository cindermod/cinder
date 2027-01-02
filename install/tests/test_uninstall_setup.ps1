# Unit test of install.ps1's Remove-Cinder: what a setup that was cut off leaves behind (app.setup, app.old)
# goes with an uninstall, and what isn't Cinder's program stays. Loads the functions and lists from the script's
# syntax tree and runs them on a temp folder with made-up registry keys, so nothing of an installed Cinder is touched.
#   powershell -NoProfile -ExecutionPolicy Bypass -File install/tests/test_uninstall_setup.ps1
# It really deletes, so nothing below runs on a PC that somebody uses: only on GitHub Actions, or in a virtual machine
# made for this whose user is called "cinder".
if (-not ($env:GITHUB_ACTIONS -eq 'true' -and $env:RUNNER_ENVIRONMENT -eq 'github-hosted' -and $env:USERNAME -eq 'runneradmin') -and
    ((Get-CimInstance Win32_ComputerSystem).Model -ne 'Virtual Machine' -or $env:USERNAME -ne 'cinder')) {
    'refused: only on GitHub Actions, or in a virtual machine for tests with the user "cinder"'; exit 2
}
$ErrorActionPreference = 'Stop'
$ast = [System.Management.Automation.Language.Parser]::ParseFile((Resolve-Path (Join-Path $PSScriptRoot '..\install.ps1')), [ref]$null, [ref]$null)
$is = [System.Management.Automation.Language.FunctionDefinitionAst]
foreach ($f in $ast.FindAll({ param($n) $n -is $is }, $true)) { . ([scriptblock]::Create($f.Extent.Text)) }
$is = [System.Management.Automation.Language.AssignmentStatementAst]
foreach ($l in $ast.FindAll({ param($n) $n -is $is -and $n.Left.Extent.Text -cmatch '^\$(Cinder(Dirs|Files|Data|DataFolders|Left|App[a-zA-Z]*)|DiscordLnks)$' }, $true)) { . ([scriptblock]::Create($l.Extent.Text)) }
function Act([string]$What, [scriptblock]$Do, [string]$Real) { & $Do }
$fail = 0
function Check([string]$Name, [bool]$Ok) { if ($Ok) { "PASS: $Name" } else { "FAIL: $Name"; $script:fail++ } }
function Put([string]$Path, [string]$Text) { New-Item -ItemType Directory -Force -Path (Split-Path $Path) | Out-Null; [IO.File]::WriteAllText($Path, $Text) }

$id = [Guid]::NewGuid().ToString('N')
$top = Join-Path ([IO.Path]::GetTempPath()) "cinder-uninstall-test-$id"
$DryRun = $false; $script:Side = 'stable'; $script:AppExe = 'Discord.exe'; $script:DiscordDir = Join-Path $top 'Discord'; $script:LnkName = 'Cinder test'; $script:Record = @{}; $script:PhxOwned = $script:Phx = $null
$script:RunKey = $script:RunOnceKey = "HKCU:\Software\cinder-uninstall-test-$id"; $script:UninstallKey = "$($script:RunKey)\Uninstall"   # never made
$script:ProgramsDir = Join-Path $top 'programs'; $script:DesktopDir = Join-Path $top 'desktop'; $script:TaskbarDir = Join-Path $top 'taskbar'
$program = 'app', 'app.setup', 'app.old', 'app.prev', 'app.new', 'app.failed', 'builds', 'updates'

# cut off while it unpacked over a Cinder, between its two renames, and in a first install
$cases = [ordered]@{ 'while it unpacked' = 'app', 'app.setup', 'builds'; 'between its renames' = 'app.old', 'app.setup', 'builds'; 'a first install' = , 'app.setup' }
foreach ($Purge in $false, $true) {
    foreach ($case in $cases.Keys) {
        $script:CinderHome = Join-Path $top ([Guid]::NewGuid().ToString('N')); $h = $script:CinderHome
        $script:AppDir = Join-Path $h 'app'; $script:BuildsDir = Join-Path $h 'builds'; $script:KeptPhoenix = @(); $script:StayedBehind = ''
        foreach ($d in $cases[$case]) {
            if ($d -eq 'builds') { Put "$h\builds\phoenix-2.0.7\Discord.exe" 'x'; continue }
            Put "$h\$d\_internal\part.bin" 'half'
            if ($d -ne 'app.setup') { Put "$h\$d\Cinder.exe" 'x'; Put "$h\$d\cinder-files.txt" "Cinder.exe`n_internal/part.bin`n" }   # (a whole one has its list)
        }
        Put "$h\userplugins\mine.js" 'x'; Put "$h\settings.json" '{}'; Put "$h\notes.txt" 'x'
        Start-Remover
        Remove-Cinder
        $there = @(Get-ChildItem -LiteralPath $h -Force | ForEach-Object Name | Sort-Object)
        $name = "cut off $case$(if ($Purge) { ', with -Purge' })"
        Check "${name}: nothing of the program is left" (-not @($there | Where-Object { $_ -in $program }).Count)
        Check "${name}: settings and plugins $(if ($Purge) { 'go' } else { 'stay' }), somebody else's file stays" (($there -join ' ') -eq $(if ($Purge) { 'notes.txt' } else { 'notes.txt settings.json userplugins' }))
    }
}
# a Discord that Cinder downloaded into one of its own folders earlier, while install.json names another one
foreach ($Purge in $false, $true) {
    $script:CinderHome = Join-Path $top ([Guid]::NewGuid().ToString('N')); $h = $script:CinderHome; $with = if ($Purge) { ', with -Purge' } else { '' }
    $script:AppDir = Join-Path $h 'app'; $script:BuildsDir = Join-Path $h 'builds'; $script:StayedBehind = ''
    $script:Record = @{ phoenix_owned = "$h\phoenix\" }
    Put "$h\app\Cinder.exe" 'x'; Put "$h\builds\phoenix-2.0.7\Discord.exe" 'x'
    foreach ($d in 'builds\mine', 'phoenix') { Put "$h\$d\.cinder-phoenix" 'x'; Put "$h\$d\phoenix-2.0.9\Discord.exe" 'x' }
    # On a fast PC all of them are made in the same moment. Only the recorded folder itself is the recorded one: a build in it that
    # got a .cinder-keep would stay for good, also when somebody wants that Discord gone, and app would stay too
    $moment = [DateTime]::UtcNow
    foreach ($d in 'app', 'builds\mine\phoenix-2.0.9', 'phoenix\phoenix-2.0.9', 'phoenix') {
        [IO.Directory]::SetCreationTimeUtc("$h\$d", $moment); [IO.Directory]::SetLastWriteTimeUtc("$h\$d", $moment) }
    Start-Remover
    Remove-Cinder
    $there = @(Get-ChildItem -LiteralPath $h -Recurse -Force -File | ForEach-Object { $_.FullName.Substring($h.Length + 1) } | Sort-Object) -join ' '
    Check "both downloaded Discords stay, and nothing else$with" ($there -eq 'builds\mine\.cinder-phoenix builds\mine\phoenix-2.0.9\Discord.exe phoenix\.cinder-phoenix phoenix\phoenix-2.0.9\Discord.exe')
    # (without -Purge phoenix stays with the settings: "Settings and plugins stay in" names Cinder's folder)
    $named = @($script:KeptPhoenix) + $script:NotOurs + ($script:StayedBehind -split ', ' | Where-Object { $_ })
    Check "each one that stays is named once$with" (($named -join '|') -eq $(if ($Purge) { "$h\builds\mine|$h\phoenix" } else { "$h\builds\mine" }))
}
# Without its marker, which only the record knows then: it is marked, itself and nothing else, however the record writes its path
foreach ($Purge in $false, $true) {
    $script:CinderHome = Join-Path $top ([Guid]::NewGuid().ToString('N')); $h = $script:CinderHome; $with = if ($Purge) { ', with -Purge' } else { '' }
    $script:AppDir = Join-Path $h 'app'; $script:BuildsDir = Join-Path $h 'builds'; $script:StayedBehind = ''
    $script:Record = @{ phoenix_owned = "$($h.ToUpper())/updates\MINE\" }
    Put "$h\app\Cinder.exe" 'x'; Put "$h\updates\mine\files\Discord.exe" 'x'
    foreach ($d in 'app', 'updates\mine\files', 'updates\mine') { [IO.Directory]::SetCreationTimeUtc("$h\$d", $moment); [IO.Directory]::SetLastWriteTimeUtc("$h\$d", $moment) }
    Start-Remover
    # (a second try has no record)
    foreach ($try in 1, 2) {
        Remove-Cinder; $script:Record = @{}
        $there = @(Get-ChildItem -LiteralPath $h -Recurse -Force -File | ForEach-Object { $_.FullName.Substring($h.Length + 1) } | Sort-Object) -join ' '
        Check "a Discord that only the record knows gets one mark and stays$with, try $try" ($there -eq 'updates\mine\.cinder-keep updates\mine\files\Discord.exe')
    }
}
# Windows says of only one of the two folders where it really is (each time another one), and then of nothing when it was made: in
# doubt the Discord stays
${function:Real-Path2} = ${function:Real-Path}; ${function:Folder-Times2} = ${function:Folder-Times}
foreach ($case in 'only the folder', 'only the record', 'neither', 'nothing at all') {
    $script:CinderHome = Join-Path $top ([Guid]::NewGuid().ToString('N')); $h = $script:CinderHome; $Purge = $true
    $script:AppDir = Join-Path $h 'app'; $script:BuildsDir = Join-Path $h 'builds'; $script:StayedBehind = ''; $script:Case1 = $case
    $script:Record = @{ phoenix_owned = "$h\themes\mine" }
    Put "$h\themes\mine\files\Discord.exe" 'x'; Put "$h\themes\own\a.css" 'x'
    [IO.Directory]::SetCreationTimeUtc("$h\themes\own", [DateTime]::UtcNow.AddDays(-1))
    [IO.Directory]::SetCreationTimeUtc("$h\themes", [DateTime]::UtcNow.AddDays(-1))   # (made in the same moment as mine, it would count as that one)
    # (Is-Recorded asks for its folder with \\?\ in front, and for the record without)
    function Real-Path([string]$Path) {
        if ($script:Case1 -in 'neither', 'nothing at all' -or $Path.StartsWith('\\?\') -ne ($script:Case1 -eq 'only the folder')) { return '' }
        return (Real-Path2 $Path)
    }
    function Folder-Times([string]$Path) { if ($script:Case1 -eq 'nothing at all') { return '' }; return (Folder-Times2 $Path) }
    Start-Remover
    Remove-Cinder
    Check "Windows says where they are: $case. The recorded Discord stays" (Test-Path -LiteralPath "$h\themes\mine\files\Discord.exe")
    if ($case -ne 'nothing at all') { Check 'and what is not one goes' (-not (Test-Path -LiteralPath "$h\themes\own")) }
}
${function:Real-Path} = ${function:Real-Path2}; ${function:Folder-Times} = ${function:Folder-Times2}; $script:Record = @{}
# the same in app and app.prev: both stay and are named, and what is left of app is no installed Cinder
foreach ($Purge in $false, $true) {
    $script:CinderHome = Join-Path $top ([Guid]::NewGuid().ToString('N')); $h = $script:CinderHome; $with = if ($Purge) { ', with -Purge' } else { '' }
    $script:AppDir = Join-Path $h 'app'; $script:BuildsDir = Join-Path $h 'builds'; $script:Record = @{}; $script:StayedBehind = ''
    foreach ($d in 'app', 'app.prev') { Put "$h\$d\mine\.cinder-phoenix" 'x'; Put "$h\$d\version.txt" '1.0' }
    Start-Remover
    Remove-Cinder
    Check "a downloaded Discord in app and app.prev stays$with" (@('app', 'app.prev' | Where-Object { Test-Path -LiteralPath "$h\$_\mine\.cinder-phoenix" }).Count -eq 2)
    Check "app doesn't count as an installed Cinder any more$with" (-not (Test-Path -LiteralPath "$h\app\version.txt"))
    Check "and both are named, each once$with" ((@($script:KeptPhoenix | Sort-Object) -join '|') -eq "$h\app.prev\mine|$h\app\mine" -and -not "$($script:StayedInApp)$($script:StayedBehind)$($script:NotOurs)")
}
"what the test made is in $top"
exit $fail
