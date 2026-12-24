# Unit test of install.ps1's Check-Dir: a folder for the downloaded Discord (-Dir) in Cinder's own folder is refused,
# also through a link or a short name. Loads the functions from the script's syntax tree and runs them on a new temp
# folder with real links in it. Nothing is deleted.
#   pwsh -NoProfile -File install/tests/test_download_folder.ps1
# It makes links and runs functions that can delete, so nothing below runs on a PC that somebody uses: only on GitHub Actions, or in a virtual machine
# made for this whose user is called "cinder".
if (-not ($env:GITHUB_ACTIONS -eq 'true' -and $env:RUNNER_ENVIRONMENT -eq 'github-hosted' -and $env:USERNAME -eq 'runneradmin') -and
    ((Get-CimInstance Win32_ComputerSystem).Model -ne 'Virtual Machine' -or $env:USERNAME -ne 'cinder')) {
    'refused: only on GitHub Actions, or in a virtual machine for tests with the user "cinder"'; exit 2
}
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version 2
$err = $null
$ast = [System.Management.Automation.Language.Parser]::ParseFile((Resolve-Path (Join-Path $PSScriptRoot '..\install.ps1')), [ref]$null, [ref]$err)
. (Join-Path $PSScriptRoot 'copied.ps1'); . ([scriptblock]::Create((Not-Copied $ast)))
foreach ($want in 'Full-Folder', 'In-Folder', 'Real-Folder', 'Dir-Problem', 'Check-Dir', 'Raw-Path', 'Is-Link', 'Is-Marked', 'Is-Phoenix', 'Is-Recorded', 'Folder-Times', 'Real-Path', 'Load-Remover', 'Has-Phoenix', 'Discord-InApp',
    'Assert-NoDiscord', 'Assert-NotInBuilds', 'Do-Install', 'Discord-InTheWay', 'Update-OwnedPhoenix', 'Version-Ge', 'Needs-NewCinder', 'Do-CheckUpdate') {
    $f = $ast.Find({ param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq $want }, $true)
    if (-not $f) { "FAIL: install.ps1 has no function $want"; exit 1 }
    . ([scriptblock]::Create($f.Extent.Text))
}
$script:said = @()
function Log([string]$Text) { }
function Short([string]$Path) { return $Path }
function W([string]$Text, [string]$Fg = '', [switch]$NoNewline) { }
function Say([string]$Text) { $script:said += $Text }
function Say-Para([string]$Text) { $script:said += $Text }
$fail = 0
function Check([string]$Name, [bool]$Ok) { if ($Ok) { "PASS: $Name" } else { "FAIL: $Name"; $script:fail++ } }

$top = Join-Path ([IO.Path]::GetTempPath()) ('cinder-folder-test-' + [Guid]::NewGuid().ToString('N'))
$script:LocalAppData = Join-Path $top 'A long local folder'
$cinder = Join-Path $script:LocalAppData 'Cinder'
foreach ($d in "$cinder\app\sub", "$cinder\ptb", "$($script:LocalAppData)\Cinder2", "$top\else", "$top\gone") { New-Item -ItemType Directory -Path $d | Out-Null }
[IO.File]::WriteAllText("$top\a file", 'x')
foreach ($l in @("$top\to cinder", $cinder), @("$top\to app", "$cinder\app"), @("$top\to nowhere", "$top\gone"), @("$cinder\out", "$top\else")) {
    New-Item -ItemType Junction -Path $l[0] -Target $l[1] | Out-Null
}
Rename-Item -LiteralPath "$top\gone" 'gone2'   # what "to nowhere" led to
$Update = $false

# Dir, what it becomes; $null: refused, so the normal place
function Try-Dir([string]$Name, [string]$Folder, $Want, [string]$Side = 'stable') {
    $script:CinderHome = if ($Side -eq 'stable') { $cinder } else { Join-Path $cinder $Side }
    $normal = Join-Path $script:CinderHome 'phoenix'
    $script:Interactive = $false; $script:said = @(); $script:Dir = $script:OwnDir = $script:OwnedDefault = $Folder
    Check-Dir
    $to = if ($null -eq $Want) { $normal } else { $Want }
    Check $Name ($script:Dir.TrimEnd('\') -eq $to -and $script:OwnedDefault -eq $script:Dir -and $script:OwnDir -eq $script:Dir -and [bool]$script:said.Count -eq ($null -eq $Want))
}
Try-Dir 'the normal place' "$cinder\phoenix" "$cinder\phoenix"
Try-Dir 'the normal place, written differently' "$cinder\app\..\PHOENIX\" "$cinder\PHOENIX"
Try-Dir 'elsewhere' "$top\else" "$top\else"
Try-Dir 'elsewhere, not there yet' "$top\new\one" "$top\new\one"
Try-Dir 'a folder beside it with a longer name' "$($script:LocalAppData)\Cinder2\x" "$($script:LocalAppData)\Cinder2\x"
Try-Dir "Cinder's own folder itself" $cinder $null
foreach ($d in 'app', 'app\sub', 'app\new\one', 'app.prev', 'builds\x', 'mine', 'phoenix\sub', 'ptb\phoenix') { Try-Dir "in it: $d" "$cinder\$d" $null }
Try-Dir 'other case, slashes and dots' (($cinder.ToUpper() -replace '\\', '/') + '/x/../app') $null
Try-Dir 'a link to it' "$top\to cinder" $null
Try-Dir 'the normal place through a link' "$top\to cinder\phoenix" "$top\to cinder\phoenix"
Try-Dir 'through a link, not there yet' "$top\to app\new\one" $null
Try-Dir 'a link to nowhere' "$top\to nowhere\x" $null
Try-Dir 'a link in it that leads out' "$cinder\out\x" $null
Try-Dir 'a file' "$top\a file" $null
Try-Dir 'no folder at all' 'HKCU:\Software' $null
$used = @(Get-PSDrive | ForEach-Object { $_.Name }) + @([IO.DriveInfo]::GetDrives() | ForEach-Object { $_.Name.Substring(0, 1) })
$free = @([char[]](90..65) | ForEach-Object { "$_" } | Where-Object { $_ -notin $used })
if ($free.Count) {
    Try-Dir 'a drive that is not there' "$($free[0]):\x" $null
    Check 'and it says that it cannot tell' ("$($script:said)" -match "^Setup can't tell what folder $($free[0]):\\x is, ")
} else { 'SKIP: a drive that is not there (every letter is in use)' }
Try-Dir "PTB's normal place" "$cinder\ptb\phoenix" "$cinder\ptb\phoenix" 'ptb'
Try-Dir "stable's folder for PTB" "$cinder\phoenix" $null 'ptb'
$small = (New-Object -ComObject Scripting.FileSystemObject).GetFolder("$cinder\app").ShortPath
if ($small -match '~') { Try-Dir 'a short name' "$small\x" $null } else { 'SKIP: a short name (this drive has none)' }

# somebody to ask: again until one is good, enter for the normal place
foreach ($t in @('asks again', "$cinder\app`r`n`"$top\else`"`r`n", "$top\else", 2), @('enter', "`r`n", "$cinder\phoenix", 1), @('no more input', '', "$cinder\phoenix", 1)) {
    $script:CinderHome = $cinder; $script:Interactive = $true; $script:said = @(); $script:Dir = "$cinder\builds"; $script:OwnedDefault = $script:OwnDir = $script:Dir
    [Console]::SetIn([IO.StringReader]::new($t[1]))
    Check-Dir
    Check $t[0] ($script:Dir -eq $t[2] -and $script:OwnedDefault -eq $t[2] -and $script:OwnDir -eq $t[2] -and $script:said.Count -eq $t[3])
}
# a network folder: this PC's own disk by another name (without the right to open it: can't be told), and any other
Try-Dir 'a network folder' ('\\localhost\' + $cinder[0] + '$' + $cinder.Substring(2) + '\app\x') $null
function Real-Folder([string]$Path) { if ($Path -like "$cinder*") { return $Path } else { return $script:real } }
# (the folder is on a drive that is there: only where it really leads is made up)
foreach ($r in '\\?\UNC\server\share\x', '\\server\share\x') {
    $script:real = $r
    Try-Dir "a real path like $r" "$top\x" $null
    Check 'and it says so' ("$($script:said)" -match 'network folder')
}
foreach ($r in 'D:\x', '\\?\Volume{00000000-0000-0000-0000-000000000000}\x') { $script:real = $r; Try-Dir "a real path like $r" "$top\x" "$top\x" }

# A Discord that is in app already, or beside it, and no -Dir: nothing is downloaded, nothing is changed. -CheckUpdate -Gui
# downloads only with Update-OwnedPhoenix; -Update, -Repair, -Channel and an install only with Do-Install.
$line = $ast.Find({ param($n) $n -is [System.Management.Automation.Language.AssignmentStatementAst] -and $n.Left.Extent.Text -match 'CinderApps$' }, $true)
. ([scriptblock]::Create($line.Extent.Text))
$Gui = $false; $DryRun = $false; $script:Dir = ''; $script:OwnDir = $null; $script:Phx = $null; $script:PickPhx = @{ Version = '2.0.10' }
$script:Steps = New-Object Collections.ArrayList
function Banner { }
function Load-Manifest { throw 'it went on' }
function Step { throw 'it went on' }
# Every folder by its name, every file by its name, time, size and content. Not the time of a folder: Windows can write that a
# moment after something was made in it, so it would change here without anybody touching anything.
function Listing {
    @(Get-ChildItem -LiteralPath $script:CinderHome -Recurse -Force | ForEach-Object {
        if ($_.PSIsContainer) { "folder $($_.FullName)" }
        else { $all = [IO.File]::ReadAllBytes($_.FullName); "file $($_.FullName) $([IO.File]::GetLastWriteTimeUtc($_.FullName).Ticks) $($all.Length) $([Convert]::ToBase64String($all))" }
    }) -join "`n"
}
function Try-Owned([string]$Name, [string]$In, [bool]$Stops) {
    $script:CinderHome = Join-Path $top ([Guid]::NewGuid().ToString('N'))
    $owned = Join-Path $script:CinderHome $In
    New-Item -ItemType Directory -Force -Path "$owned\phoenix-2.0.9", "$($script:CinderHome)\app\_internal" | Out-Null
    [IO.File]::WriteAllText("$owned\.cinder-phoenix", 'x')
    $script:PhxOwned = $owned; $script:Record = @{ phoenix_owned = $owned }
    $before = Listing
    foreach ($do in 'Do-Install', 'Update-OwnedPhoenix') {
        $script:said = @()
        try { & $do; $why = "$($script:said)" } catch { $why = "$_" }
        $right = if ($Stops) { $why -match "a copy of Discord's app is, or may be, in .* Move that folder somewhere else" } else { $why -eq 'it went on' }
        Check "$Name, $do" ($right -and (Listing) -eq $before)
    }
}
foreach ($d in 'app\discord', 'app', 'app.prev\discord', 'app.old\a\b', 'app.setup\discord') { Try-Owned "Discord in $d" $d $true }
Try-Owned 'Discord in the normal place' 'phoenix' $false
# -CheckUpdate finds it before it saves anything (a pause would be taken away), and with -Gui a window says so.
function Load-Manifest { }
function Older-Release { $false }
function Find-Phoenix { }
function Phoenix-Offers { [pscustomobject]@{ Channel = 'stable'; Latest = 'stable'; Version = '2.0.10' } }
function Allowed-By([string]$Build) { if ($script:supported -and $Build -eq '2.0.10') { 'list' } else { '' } }   # (nothing about the one that runs)
function Section { throw 'it went on' }
function Compat { return @{ status = 'ok'; cinder = '0.15.0'; gate = $null; unlisted = 'pause' } }   # (the release's list: only read)
function Save-Json { throw 'it saved something' }
function Get-NewDiscord { throw 'it downloads' }
function Gui-Choice { throw 'it asked' }
function Menu { throw 'it asked' }
function Gui-Note([string]$Text) { $script:noted = $Text }
function Try-Check([string]$Name, [bool]$Window, [bool]$Ok, [string]$Paused, [string]$Current, [string]$Want) {
    $script:Gui = $Window; $script:supported = $Ok; $script:LCfg = @{ check_update = 'x'; paused = $Paused }
    $script:PhxVersion = $Current; $script:PhxChannel = 'stable'; $script:said = @(); $script:noted = ''; $why = ''
    try { Do-CheckUpdate } catch { $why = "$_" }
    $told = $(if ($Window) { $script:noted } else { "$($script:said)" })
    Check "-CheckUpdate, $Name" ($(if ($Want) { $why -eq $Want } else { -not $why -and $told -match 'Move that folder somewhere else' }))
}
$script:CinderHome = Join-Path $top 'check'; $script:AppDir = "$($script:CinderHome)\app"
New-Item -ItemType Directory -Force -Path "$($script:AppDir)\mine" | Out-Null
[IO.File]::WriteAllText("$($script:AppDir)\mine\.cinder-phoenix", 'x')
$script:PhxOwned = $script:Phx = "$($script:CinderHome)\phoenix"; $script:Record = @{ skipped = '' }; $script:Side = 'stable'
$script:InstalledVersion = '0.14.0'; $script:ReleaseBuild = $script:Release = '0.15.0'
foreach ($g in $true, $false) {
    Try-Check "a new Discord, in a window: $g" $g $true '2.0.10' '2.0.9' ''
    Try-Check "one that no Cinder supports, in a window: $g" $g $false '' '2.0.9' ''
}
Try-Check 'a new Cinder only' $false $true '2.0.10' '2.0.10' ''
Try-Check 'a new Cinder only, in the watcher, which never installs it here' $true $true '2.0.10' '2.0.10' 'it saved something'

# An earlier -Dir in builds: an install says to move it.
$f = $ast.Find({ param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq 'Real-Folder' }, $true)
. ([scriptblock]::Create($f.Extent.Text))
$script:BuildsDir = Join-Path $top 'moved\builds'
New-Item -ItemType Directory -Force -Path "$($script:BuildsDir)\mine", "$top\moved\builds2" | Out-Null
foreach ($t in @("$($script:BuildsDir)\mine", $true), @("$top\moved\builds2", $false), @("$top\moved", $false)) {
    $script:Phx = $t[0]; $why = ''
    try { Assert-NotInBuilds } catch { $why = "$_" }
    Check "Discord in $($t[0])" (($why -match 'Move that folder somewhere else') -eq $t[1])
}
"what the test made is in $top"
exit $fail
