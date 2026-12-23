# Cinder installer for Windows (plugins for Discord's native desktop app, "Phoenix").
#
#   irm https://cinder.inimi.dev/dl/install.ps1 | iex
#   & ([scriptblock]::Create((irm https://cinder.inimi.dev/dl/install.ps1))) -Mode Alongside
#   & ([scriptblock]::Create((irm https://cinder.inimi.dev/dl/install.ps1))) -Uninstall
#
# Installs Cinder for the current user the way CinderInstaller.exe does: %LOCALAPPDATA%\Cinder\app
# (Cinder.exe + vpcore.dll), the Start Menu shortcut, the Apps & Features entry, the sign-in watcher
# that patches each Discord update, and a first patch of Discord. No admin rights.
#
#   -Update        newest Cinder release (and the tested Phoenix if this script installed Phoenix)
#   -Repair        reinstall the current release (with -Mode: switch modes)
#   -Uninstall     remove Cinder and put back everything it changed (-Purge: also settings,
#                  -KeepPhoenix: keep a Phoenix this script downloaded, as -Yes does too)
#   -CheckUpdate   is the Discord build installed (or offered) supported by a Cinder release? If not,
#                  ask: pause Cinder, skip the Discord update, or uninstall (-Gui: in a window)
#   -Mode Replace|Alongside   opening Discord opens Cinder (default), or Cinder next to stock Discord
#   -Phoenix PATH  a Phoenix folder (one with phoenix-<version>\Discord.exe) to use
#   -Channel stable|ptb|canary   offer Discord's latest Phoenix build of this channel. ptb and canary
#                  are a Cinder of their own beside stable's: its files in %LOCALAPPDATA%\Cinder\ptb
#                  (or \canary), Discord PTB's own install (%LOCALAPPDATA%\DiscordPTB) as its Phoenix,
#                  "Cinder PTB" in the Start Menu, and never Discord's shortcuts or discord:// links.
#                  Its own install.ps1 (in that folder) knows its channel.
#   -Dir DIR       where a downloaded Phoenix goes (default %LOCALAPPDATA%\Cinder\phoenix)
#   -Gate Open|Leave   let you in where Discord shows "No Access", on the versions of Discord Cinder
#                  can do that on, or leave that page alone. Without it: asked, else the last choice, else Open
#   -Desktop       also a desktop shortcut
#   -Yes           no questions (defaults); -Verbose every command; -DryRun change nothing
#   -Detailed      also show what was found, the plan, a menu of Phoenix builds and the mode, and the
#                  scan's missing functions (the live step list stays; -Verbose includes this)
#
# By default it says what matters in plain words and asks one question ("Install Cinder?"); the
# detail is always written to install.log.
#
# Everything comes from CINDER_BASE_URL over HTTPS and is checked against the manifest's SHA-256;
# Phoenix only from https://*.dl2.discordapp.net/distro/phoenix/ and https://dl.discordapp.net/distro/phoenix/,
# checked the same way.
# For testing only: CINDER_ALLOW_LOCAL=1 lets a real install take CINDER_BASE_URL as a local
# folder (or file:///C:/folder) with a release in it; such a base is never saved.
# This file is ASCII on purpose: Windows PowerShell 5.1 reads a script without a BOM as ANSI.
param(
    [switch]$Update, [switch]$Uninstall, [switch]$Repair, [switch]$CheckUpdate,
    [string]$Mode,
    [string]$Phoenix,
    [string]$Channel,
    [string]$Dir,
    [string]$Gate,
    [switch]$Desktop, [switch]$Yes, [switch]$Verbose, [switch]$DryRun, [switch]$Purge, [switch]$KeepPhoenix,
    [switch]$Gui, [switch]$NoColor, [switch]$Detailed,
    [string]$TestHome
)

# The installer runs in its own module scope: under `irm | iex` it leaves no functions, variables,
# strict mode or error preference behind in the caller's session, and it never closes that session
# (no `exit` inside). Run with -File, the script's exit code is the installer's.
$CinderInstallArgs = [hashtable]::new([Collections.IDictionary]$PSBoundParameters)
$CinderInstallArgs['ScriptRoot'] = $PSScriptRoot   # %LOCALAPPDATA%\Cinder\ptb: a PTB install's own copy
$CinderInstallRc = New-Module -Name CinderInstall -ReturnResult -ArgumentList $CinderInstallArgs -ScriptBlock {
param($Bound)
foreach ($n in 'Update', 'Uninstall', 'Repair', 'CheckUpdate', 'Desktop', 'Yes', 'Verbose', 'DryRun', 'Purge', 'KeepPhoenix', 'Gui', 'NoColor', 'Detailed') {
    Set-Variable -Name $n -Value ([switch][bool]$Bound[$n])
}
foreach ($n in 'Mode', 'Phoenix', 'Channel', 'Dir', 'Gate', 'TestHome') { Set-Variable -Name $n -Value ([string]$Bound[$n]) }

$ReleaseKey = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIGR3fBcGomojMv7a2b5QLU2OqN/Wy/uyVFGzxLqHKjYN'
$CinderDefaultBase = 'https://cinder.inimi.dev/dl'
$CinderBaseUrl = if ($env:CINDER_BASE_URL) { $env:CINDER_BASE_URL } else { $CinderDefaultBase }
if ($CinderBaseUrl -match '^file:///?(.+)$') { $CinderBaseUrl = $Matches[1] }
# Local release files stand in for https: with -DryRun, or (testing) CINDER_ALLOW_LOCAL=1.
function Local-Ok { return [bool]($DryRun -or $env:CINDER_ALLOW_LOCAL -eq '1') }
# 1: offer to download Phoenix from Discord's servers when none is installed (or with -Channel).
$DownloadPhoenixAllowed = 1
$DiscordApi = 'https://discord.com/api/updates/distributions/phoenix/manifests/latest'

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version 2
# for `irm | iex` tests, which take no flags
if ($env:CINDER_DRY_RUN -eq '1') { $DryRun = [switch]$true }
if ($DryRun -and -not $TestHome -and $env:CINDER_TEST_HOME) { $TestHome = $env:CINDER_TEST_HOME }
if ($Gui) { $Yes = [switch]$true }
# Checked here, not with ValidateSet: under `irm | iex` a ValidateSet on an empty parameter fails.
foreach ($check in @(@('Mode', $Mode, 'Replace', 'Alongside'), @('Channel', $Channel, 'stable', 'ptb', 'canary'), @('Gate', $Gate, 'Open', 'Leave'))) {
    if ($check[1] -and ($check[2..9] -notcontains $check[1])) {
        Write-Host ("-{0} is {1}, not '{2}'" -f $check[0], ($check[2..9] -join ' or '), $check[1]) -ForegroundColor Red
        return 2
    }
}
if ($Mode) { $Mode = @('Replace', 'Alongside') | Where-Object { $_ -eq $Mode } }
if ($Gate) { $Gate = @('Open', 'Leave') | Where-Object { $_ -eq $Gate } }
if ($Channel) { $Channel = $Channel.ToLower() }
# The Cinder this run is about: stable's, or a PTB/canary one beside it (-Channel, or this script's
# own copy in %LOCALAPPDATA%\Cinder\ptb or \canary).
$script:Side = 'stable'
if ($Channel -eq 'ptb' -or $Channel -eq 'canary') { $script:Side = $Channel }
elseif ([string]$Bound['ScriptRoot'] -and -not $Channel) {
    $leaf = (Split-Path -Leaf ([string]$Bound['ScriptRoot'])).ToLower()
    $up = Split-Path -Leaf (Split-Path ([string]$Bound['ScriptRoot']))
    if (($leaf -eq 'ptb' -or $leaf -eq 'canary') -and $up -ieq 'Cinder') { $script:Side = $leaf; $Channel = $leaf }
}
$script:SideName = @{ stable = ''; ptb = ' PTB'; canary = ' Canary' }[$script:Side]
$script:LnkName = "Cinder$($script:SideName)"   # Start Menu name, sign-in watcher and Apps & Features

# ===================================================================== terminal UI

$script:Interactive = -not $Yes -and -not [Console]::IsInputRedirected -and [Environment]::UserInteractive
# The detail (facts, plan, build menu, scan ids) on screen; it always goes to the log.
$script:Detailed = [bool]$Detailed -or [bool]$Verbose
$script:Fancy = -not [Console]::IsOutputRedirected -and -not $Verbose
$script:Color = -not $NoColor -and -not $env:NO_COLOR -and -not [Console]::IsOutputRedirected
$script:Uni = $env:WT_SESSION -or $env:TERM_PROGRAM -or ($PSVersionTable.PSVersion.Major -ge 7 -and [Console]::OutputEncoding.CodePage -eq 65001)
if ($script:Uni) {
    try { [Console]::OutputEncoding = [Text.Encoding]::UTF8 } catch { }
    $G = @{ ok = [string][char]0x2713; bad = [string][char]0x2717; wait = [string][char]0x25CB; skip = [string][char]0x2013
        arrow = [string][char]0x276F; dot = [string][char]0x2022; full = [string][char]0x2501; empty = [string][char]0x2500
        tl = [string][char]0x256D; tr = [string][char]0x256E; bl = [string][char]0x2570; br = [string][char]0x256F
        h = [string][char]0x2500; v = [string][char]0x2502
        spin = @(0x280B, 0x2819, 0x2839, 0x2838, 0x283C, 0x2834, 0x2826, 0x2827, 0x2807, 0x280F | ForEach-Object { [string][char]$_ }) }
} else {
    $G = @{ ok = '+'; bad = 'x'; wait = '.'; skip = '-'; arrow = '>'; dot = '*'; full = '#'; empty = '-'
        tl = '+'; tr = '+'; bl = '+'; br = '+'; h = '-'; v = '|'; spin = @('|', '/', '-', '\') }
}
$script:Steps = New-Object System.Collections.ArrayList
# Set-StrictMode: every script-wide value exists from the start.
$script:Man = $null; $script:Release = $null; $script:ReleaseBuild = $null; $script:PickPhx = $null
$script:WantPhoenix = $false; $script:Takeover = @(); $script:ModeNow = $null; $script:GateNow = $null; $script:GateMaybe = $false
$script:Phx = $null; $script:PhxVersion = $null; $script:PhxOwned = $null; $script:PhxHow = $null; $script:PhxChannel = $null
$script:OsArch = $null; $script:Arch = $null; $script:ArchHow = $null; $script:TickWatch = $null; $script:TickIndex = 0
$script:PlanTop = -1
$script:PlanExtra = 0   # lines under the status line (the scan's list)
$script:Scan = $null
$script:Work = $null
$script:AppZip = $null; $script:AppStage = $null   # the release's Cinder zip, and where it is unpacked
$script:LogPath = $null
$script:RunArgs = (@($Bound.Keys | Sort-Object | ForEach-Object { if ($Bound[$_] -is [switch] -or $Bound[$_] -is [bool]) { "-$_" } else { "-$_ $($Bound[$_])" } }) -join ' ')

function Get-Width { try { $w = [Console]::WindowWidth; if ($w -gt 20) { return [Math]::Min($w, 120) } } catch { }; return 80 }
function Set-Cursor([bool]$Visible) { try { [Console]::CursorVisible = $Visible } catch { } }
function W([string]$Text, [string]$Fg = '', [switch]$NoNewline) {
    if ($script:Color -and $Fg) { Write-Host $Text -ForegroundColor $Fg -NoNewline:$NoNewline }
    else { Write-Host $Text -NoNewline:$NoNewline }
}
function Say([string]$Text) { W $Text }
# A path with the user's local app data folder shown as %LOCALAPPDATA% (summaries stay narrow).
function Short([string]$Path) {
    if ($Path -and $script:LocalAppData -and $Path.StartsWith($script:LocalAppData, [StringComparison]::OrdinalIgnoreCase)) {
        return '%LOCALAPPDATA%' + $Path.Substring($script:LocalAppData.Length)
    }
    return $Path
}
function Section([string]$Text) { W ''; W $Text 'White' }
# Facts are detail: on screen with -Detailed (or -Show), always in install.log.
function Fact([string]$Key, [string]$Value, [string]$Fg = '', [switch]$Show) {
    Log-Only ('  ' + $Key.PadRight(17) + $Value)
    if (-not $script:Detailed -and -not $Show) { return }
    W ('  ' + $Key.PadRight(17)) 'DarkGray' -NoNewline; W $Value $Fg
}
# A section of facts: its heading shows when they do.
function Detail-Section([string]$Text) {
    Log-Only ''; Log-Only $Text
    if ($script:Detailed) { Section $Text }
}
function Log-Only([string]$Text) {
    if ($script:LogPath) { Add-Content -LiteralPath $script:LogPath -Value $Text -Encoding UTF8 }
}
function Log([string]$Text) {
    Log-Only $Text
    if ($Verbose) { W ('  ' + $Text) 'DarkGray' }
}
# A line of detail: said with -Detailed, else only logged.
function Log-Or-Say([string]$Text) { if ($script:Detailed) { Log-Only $Text; Say $Text } else { Log $Text.Trim() } }
function Fail([string]$Text) {
    if ($script:PlanTop -ge 0) { End-Plan }
    W ''
    W ("$($G.bad) $Text") 'Red'
    throw [System.OperationCanceledException]::new($Text)
}

# Where a run's log is kept: install.log in the Cinder folder, every run appended under a header
# (install.log.1 holds the older runs once it passes 1 MB). A dry run keeps only its own log, in
# the temp folder (or CINDER_TEST_LOG).
function Log-Keep-Path {
    if ($DryRun) { if ($env:CINDER_TEST_LOG) { return $env:CINDER_TEST_LOG }; return Join-Path ([IO.Path]::GetTempPath()) 'cinder-install-dry-run.log' }
    return Join-Path $script:CinderHome 'install.log'
}

# A line of the log without what nobody should share when they ask for help: what follows the site in an address, the
# user's name in a path, and ids. The same as clean_log in patcher/buildinfo.py.
function Clean-Log([string]$Text) {
    $Text = $Text -replace '((?<=[A-Za-z0-9+.-][A-Za-z0-9]):(?:\\*/){2})(?:[^\s/?#"<>`\\]*@)?([A-Za-z0-9_.-]*(?::[0-9]+)?)[^\s"<>`]*', '$1$2'
    $Text = $Text -replace '((?<=[A-Za-z0-9+.-][A-Za-z0-9])%(?:25)*3a(?:%(?:25)*2f){2})[^\s"<>`]*', '$1'
    $Text = $Text -replace '((?:(?<=:)|(?<=[/\\][a-z]))[/\\]+users[/\\]+|\\[/\\]*users[/\\]+|/[/\\]*users\\[/\\]*)[^\\/:"<>|]+', '$1~'
    $Text = $Text -creplace '(/+Users/+|/+home/+)[^\\/:"<>|\s]+', '$1~'
    return $Text -replace '(?<![0-9])(?<![0-9]\.)[1-9][0-9]{15,}', ':id'
}
# People can put anything where a log is expected: a link to another file, a second name of one (a hard link), a folder.
# PowerShell can't open a file without following a link, so this never writes to a log at all: it makes a new file beside it
# and gives that the log's name. Removing a name and renaming never follow it, so nothing behind it is touched even if
# somebody swaps it in between. Test-PlainLog keeps what isn't a plain file with one name just where it is.
function Test-PlainLog([string]$Path) {
    try { $a = [IO.File]::GetAttributes($Path) }     # of a link itself
    catch [IO.FileNotFoundException], [IO.DirectoryNotFoundException] { return $true }
    catch { return $false }
    if ($a -band ([IO.FileAttributes]::ReparsePoint -bor [IO.FileAttributes]::Directory)) { return $false }
    return (Get-Item -LiteralPath $Path -Force -ErrorAction Stop).LinkType -ne 'HardLink'
}
# Cinder's folder may be a link, to another disk for example. A channel's folder in it (ptb, canary) may not: behind such a
# link can be any folder, and names like install.log exist in many. Nothing there counts as a log.
function Test-LogFolder([string]$Path) {
    if ($Path -ieq (Join-Path $script:LocalAppData 'Cinder')) { return $true }
    try { $a = [IO.File]::GetAttributes($Path) }     # of a link itself
    catch [IO.FileNotFoundException], [IO.DirectoryNotFoundException] { return $true }
    catch { return $false }
    return ($a -band ([IO.FileAttributes]::ReparsePoint -bor [IO.FileAttributes]::Directory)) -eq [IO.FileAttributes]::Directory
}
# These lines become the log at Path.
function Set-Log([string]$Path, [string[]]$Lines) {
    $new = Join-Path (Split-Path $Path) ('.log-' + [Guid]::NewGuid().ToString('N'))
    try {
        [IO.File]::WriteAllLines($new, $Lines, (New-Object Text.UTF8Encoding $false))
        if (-not (Test-PlainLog $Path)) { throw 'not a plain file' }
        [IO.File]::Delete($Path)
        [IO.File]::Move($new, $Path)
    } finally { if ([IO.File]::Exists($new)) { [IO.File]::Delete($new) } }
}
# The first line of every log says what isn't in it. One that Cinder wrote before that line was there is started
# again, and one that begins like nothing Cinder ever wrote is somebody else's: it stays as it is (restart_old_logs in patcher/buildinfo.py).
$script:LogNote = "Cinder's log (2). "
$script:LogFirst = $script:LogNote + 'No names, texts, links or ids'
# "now" (begins with that line), "older" (as Cinder's logs did before), "empty" or "foreign". As log_start in
# patcher/buildinfo.py, with the cases in runtime/test/log_starts.json.
function Get-LogStart([string]$Path) {
    $name = Split-Path $Path -Leaf
    $in = New-Object IO.FileStream $Path, ([IO.FileMode]::Open), ([IO.FileAccess]::Read), ([IO.FileShare]'ReadWrite, Delete')
    try { $b = New-Object byte[] 4096; $n = $in.Read($b, 0, 4096) } finally { $in.Dispose() }
    if ($n -eq 0) { return 'empty' }
    $lines = @((New-Object Text.UTF8Encoding $false).GetString($b, 0, $n).TrimStart([char]0xFEFF) -split "`n" | Where-Object { $_.Trim(' ', "`t", "`r") })
    if (-not $lines.Count) { return 'older' }
    if ($lines[0].StartsWith("Cinder's log", [StringComparison]::Ordinal)) {
        if ($lines[0].StartsWith($script:LogNote, [StringComparison]::Ordinal)) { return 'now' }
        return 'older'
    }
    $launcher = '^[0-9]{4}-[0-9]{2}-[0-9]{2} [0-9]{2}:[0-9]{2}:[0-9]{2},[0-9]{3} '
    if ($name -like 'launcher.*') {
        if (@($lines -cmatch "$launcher|^(cinder: |Cinder: |Cinder |Discord .* Cinder)").Count) { return 'older' }
        return 'foreign'
    }
    $shape = if ($name -match '^(vpcore|cinder)\.') { '^[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{3} ' }
             elseif ($name -like 'install.*') { '^===== [0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}  install\.' } else { $launcher }
    if ($lines[0] -cmatch $shape) { return 'older' }
    return 'foreign'
}
function Restart-OldLogs {
    $root = Join-Path $script:LocalAppData 'Cinder'
    foreach ($folder in $root, (Join-Path $root 'ptb'), (Join-Path $root 'canary')) {
        if (-not (Test-LogFolder $folder)) {
            if ($folder -ine $script:CinderHome) { W "  $folder isn't a plain folder: the logs in it are left as they are." 'Yellow' }   # else Keep-Log says it
            continue
        }
        foreach ($name in 'vpcore', 'cinder', 'launcher', 'redirect', 'install') {
            foreach ($end in '.log', '.log.1') {
                $old = Join-Path $folder ($name + $end)
                try {
                    if (-not (Test-Path -LiteralPath $old) -or -not (Test-PlainLog $old) -or (Get-Item -LiteralPath $old).Length -eq 0) { continue }
                    if ((Get-LogStart $old) -eq 'older') { Set-Log $old @($script:LogFirst) }
                } catch { }   # another program has it open: that one does it when it starts
            }
        }
    }
}

function Keep-Log([string]$Result) {
    if (-not $script:LogPath -or -not (Test-Path -LiteralPath $script:LogPath)) { return }
    $keep = Log-Keep-Path
    try {
        if ($DryRun) { New-Item -ItemType Directory -Force -Path (Split-Path $keep) | Out-Null; Set-Log $keep (@($script:LogFirst) + @(Get-Content -LiteralPath $script:LogPath -Encoding UTF8 | ForEach-Object { Clean-Log $_ })) }
        elseif ($Uninstall -and $Result -eq 'ok') { return }   # the uninstall took install.log away with the rest
        else {
            $own = Test-LogFolder $script:CinderHome
            if ($own -and -not (Test-Path -LiteralPath $script:CinderHome)) { New-Item -ItemType Directory -Force -Path $script:CinderHome | Out-Null }
            Restart-OldLogs
            if (-not $own) { W "  This run isn't logged: $($script:CinderHome) isn't a plain folder. Only the Cinder folder itself may be a link." 'Yellow'; return }
            if (-not (Test-PlainLog $keep)) { W "  This run isn't logged: $keep isn't a plain file. Move away what is there." 'Yellow'; return }
            if ((Test-Path -LiteralPath $keep) -and (Get-LogStart $keep) -eq 'foreign') { W "  This run isn't logged: $keep isn't a log of Cinder's. Move away what is there." 'Yellow'; return }
            if ((Test-Path -LiteralPath $keep) -and (Get-Item -LiteralPath $keep).Length -gt 1MB -and (Test-PlainLog "$keep.1") -and
                (-not (Test-Path -LiteralPath "$keep.1") -or (Get-LogStart "$keep.1") -ne 'foreign')) {
                [IO.File]::Delete("$keep.1")
                [IO.File]::Move($keep, "$keep.1")
            }
            $before = @(if (Test-Path -LiteralPath $keep) { Get-Content -LiteralPath $keep -Encoding UTF8 })
            if (-not $before.Count) { $before = @($script:LogFirst) }
            $head = "===== $(Get-Date -Format s)  install.ps1 $($script:RunArgs)  ($Result)"
            Set-Log $keep ($before + @(@('', $head) + @(Get-Content -LiteralPath $script:LogPath -Encoding UTF8) | ForEach-Object { Clean-Log $_ }))
        }
        if ($Result -ne 'ok') { W "  log: $keep" 'DarkGray' }
    } catch { }
}

function Banner([string]$Sub) {
    if ([Console]::IsOutputRedirected) { Say "Cinder installer ($Sub)"; return }
    W ''
    W '       )' 'Yellow'
    W '      ) \    ' 'Yellow' -NoNewline; W 'Cinder' 'DarkYellow'
    W '     / ) (   ' 'DarkYellow' -NoNewline; W "plugins for Discord's new desktop app" 'DarkGray'
    W '     \(_)/   ' 'DarkYellow' -NoNewline; W $Sub 'DarkGray'
    W ''
}

function Box([string[]]$Lines) {
    $w = ($Lines | ForEach-Object { $_.Length } | Measure-Object -Maximum).Maximum + 2
    W ($G.tl + ($G.h * $w) + $G.tr) 'DarkYellow'
    foreach ($l in $Lines) {
        W ($G.v + ' ') 'DarkYellow' -NoNewline; W ($l.PadRight($w - 2)) -NoNewline; W (' ' + $G.v) 'DarkYellow'
    }
    W ($G.bl + ($G.h * $w) + $G.br) 'DarkYellow'
}

# Menu: arrows (or the option's number) and Enter. Returns the chosen number (1-based).
function Menu([string]$Title, [int]$Default, [string[]]$Options) {
    if (-not $script:Interactive) {
        Say ("{0}: {1} (default)" -f $Title, $Options[$Default - 1])
        return $Default
    }
    W ''; W $Title 'White' -NoNewline; W '  (Use arrow keys, then Enter)' 'DarkGray'
    $pick = $Default
    $top = [Console]::CursorTop
    Set-Cursor $false
    try {
        while ($true) {
            [Console]::SetCursorPosition(0, $top)
            for ($i = 1; $i -le $Options.Count; $i++) {
                $line = $Options[$i - 1]
                if ($i -eq $pick) { W ("  $($G.arrow) $line".PadRight((Get-Width) - 1)) 'DarkYellow' }
                else { W ("    $line".PadRight((Get-Width) - 1)) }
            }
            $top = [Console]::CursorTop - $Options.Count
            $k = [Console]::ReadKey($true)
            switch ($k.Key) {
                'UpArrow' { if ($pick -gt 1) { $pick-- } }
                'DownArrow' { if ($pick -lt $Options.Count) { $pick++ } }
                'Enter' { return $pick }
                'Escape' { Fail 'cancelled' }
                default {
                    $n = 0
                    if ([int]::TryParse([string]$k.KeyChar, [ref]$n) -and $n -ge 1 -and $n -le $Options.Count) { $pick = $n }
                }
            }
        }
    } finally { Set-Cursor $true }
}

function Confirm([string]$Question) {
    if (-not $script:Interactive) { return $true }
    W ''; W $Question 'White' -NoNewline; W ' [Y/n] (Enter for yes) ' 'DarkGray' -NoNewline
    $a = [Console]::ReadLine()
    return ($a -eq '' -or $a -match '^(y|yes)$')
}

# ---- the step list: drawn once, then each line changes in place.
function Step([string]$Title) {
    [void]$script:Steps.Add(@{ title = $Title; state = 'wait'; time = '' })
    return $script:Steps.Count - 1
}

function Draw-Step([int]$I, [string]$Frame = '') {
    $s = $script:Steps[$I].Clone()
    if ($script:PlanTop -ge 0) {
        # one console line each, or the in-place redraw lands on the wrong lines
        $max = (Get-Width) - 14
        if ($s.title.Length -gt $max) { $s.title = $s.title.Substring(0, $max - 3) + '...' }
    }
    $line = $null
    if ($script:PlanTop -ge 0) {
        $save = [Console]::CursorTop
        [Console]::SetCursorPosition(0, $script:PlanTop + $I)
    }
    switch ($s.state) {
        'wait' { W ("  $($G.wait) " + $s.title) 'DarkGray' -NoNewline }
        'run' { W ('  ' + $(if ($Frame) { $Frame } else { $G.arrow }) + ' ') 'DarkYellow' -NoNewline; W $s.title 'White' -NoNewline }
        'ok' { W ("  $($G.ok) ") 'Green' -NoNewline; W $s.title -NoNewline; W (' ' + $s.time) 'DarkGray' -NoNewline }
        'skip' { W ("  $($G.skip) " + $s.title + ' ' + $s.time) 'DarkGray' -NoNewline }
        'fail' { W ("  $($G.bad) " + $s.title) 'Red' -NoNewline; W (' ' + $s.time) 'DarkGray' -NoNewline }
    }
    if ($script:PlanTop -ge 0) {
        $pad = (Get-Width) - [Console]::CursorLeft - 1
        if ($pad -gt 0) { W (' ' * $pad) -NoNewline }
        [Console]::SetCursorPosition(0, $save)
    } else { W '' }
}

function Status-Line([string]$Text) {
    if ($script:PlanTop -lt 0) { return }
    [Console]::SetCursorPosition(0, $script:PlanTop + $script:Steps.Count)
    $max = (Get-Width) - 5
    if ($Text.Length -gt $max) { $Text = $Text.Substring(0, $max) }
    W ('    ' + $Text.PadRight($max)) 'DarkGray' -NoNewline
    [Console]::SetCursorPosition(0, $script:PlanTop + $script:Steps.Count)
}

function Draw-Plan([string]$Title) {
    Section $Title
    if ($script:Fancy) {
        # room for the list and the status line, so the console does not scroll under it
        for ($i = 0; $i -le $script:Steps.Count; $i++) { W '' }
        $script:PlanTop = [Console]::CursorTop - $script:Steps.Count - 1
        if ($script:PlanTop -lt 0) { $script:PlanTop = 0 }
        for ($i = 0; $i -lt $script:Steps.Count; $i++) { Draw-Step $i }
        Set-Cursor $false
    }
    $script:PlanExtra = 0
}

function End-Plan {
    if ($script:PlanTop -ge 0) {
        Status-Line ''
        [Console]::SetCursorPosition(0, $script:PlanTop + $script:Steps.Count + 1 + $script:PlanExtra)
        Set-Cursor $true
    }
    $script:PlanTop = -1
    $script:PlanExtra = 0
}

# Plan-Rows N: N lines under the status line (new ones blank, dropped ones cleared).
function Plan-Rows([int]$N) {
    if ($script:PlanTop -lt 0) { return }
    $base = $script:PlanTop + $script:Steps.Count
    if ($N -gt $script:PlanExtra) {
        [Console]::SetCursorPosition(0, $base + $script:PlanExtra)
        for ($i = $script:PlanExtra; $i -lt $N; $i++) { W '' }
        # the console may have scrolled to make room
        $script:PlanTop = [Math]::Max(0, [Console]::CursorTop - $script:Steps.Count - $N)
        $script:PlanExtra = $N
    } else {
        for ($i = $N; $i -lt $script:PlanExtra; $i++) { Plan-Row ($i + 1) }
        $script:PlanExtra = $N
    }
    [Console]::SetCursorPosition(0, $script:PlanTop + $script:Steps.Count)
}

# Plan-Row K PARTS: line K (from 1) under the status line, from (text, colour) pairs, cut to the width.
function Plan-Row([int]$K, [string[]]$Parts = @()) {
    if ($script:PlanTop -lt 0 -or $K -gt $script:PlanExtra) { return }
    [Console]::SetCursorPosition(0, $script:PlanTop + $script:Steps.Count + $K)
    $room = (Get-Width) - 1
    for ($i = 0; $i + 1 -lt $Parts.Count -and $room -gt 0; $i += 2) {
        $t = $Parts[$i]
        if ($t.Length -gt $room) { $t = $t.Substring(0, $room) }
        W $t $Parts[$i + 1] -NoNewline
        $room -= $t.Length
    }
    if ($room -gt 0) { W (' ' * $room) -NoNewline }
    [Console]::SetCursorPosition(0, $script:PlanTop + $script:Steps.Count)
}

# ---- the scan's live list: which of Discord's functions the patcher looks for and finds. The
# launcher's patcher (patcher/progress_text.py, ScanReport) writes one tab-separated record per
# line to progress-detail.txt: scan, look, found, missing, done ("-" for an empty field).
$script:ScanRows = 8

function Scan-Begin([string]$Path) {
    $script:Scan = @{ file = $Path; offset = [long]0; total = 0; groups = ''; reused = $false; look = ''; done = $false
        found = 0; opt = ''; req = ''; list = (New-Object System.Collections.ArrayList); shown = $false; status = $false; last = '' }
    if (-not $DryRun) { Remove-Item -LiteralPath $Path -Force -ErrorAction SilentlyContinue }
}

function Scan-Headline {
    $sc = $script:Scan
    if ($sc.reused) { return "Reusing $($sc.total) Discord functions found before" }
    $out = "Looking for $($sc.total) Discord functions"
    $w = (Get-Width) - 6
    $g = @($sc.groups -split ', ' | Where-Object { $_ })
    for ($i = 0; $i -lt $g.Count; $i++) {
        $try = $out + $(if ($i -eq 0) { ': ' } else { ', ' }) + $g[$i]
        $more = if ($i + 1 -lt $g.Count) { ', ...' } else { '' }
        if (($try + $more).Length -gt $w) { if ($i -gt 0) { $out += ', ...' }; break }
        $out = $try
    }
    return $out
}

# The records written since the last call (whole lines only; the writer appends one at a time).
function Scan-Poll {
    $sc = $script:Scan
    if (-not $sc) { return }
    $text = $null
    try {
        $fs = [IO.File]::Open($sc.file, 'Open', 'Read', [IO.FileShare]'ReadWrite, Delete')
        try {
            if ($fs.Length -lt $sc.offset) { $sc.offset = 0 }
            if ($fs.Length -gt $sc.offset) {
                [void]$fs.Seek($sc.offset, 'Begin')
                $buf = New-Object byte[] ($fs.Length - $sc.offset)
                $n = $fs.Read($buf, 0, $buf.Length)
                $last = if ($n -gt 0) { [Array]::LastIndexOf($buf, [byte]10, $n - 1) } else { -1 }
                if ($last -ge 0) {
                    $text = [Text.Encoding]::UTF8.GetString($buf, 0, $last + 1)
                    $sc.offset += $last + 1
                }
            }
        } finally { $fs.Dispose() }
    } catch { return }
    if (-not $text) { return }
    foreach ($line in $text.Split("`n")) {
        if ($line) { Scan-Record ($line.TrimEnd("`r").Split("`t")) }
    }
    Scan-Draw
}

function Scan-Field([string[]]$F, [int]$I) { if ($I -lt $F.Count -and $F[$I] -ne '-') { return $F[$I] }; return '' }

function Scan-Record([string[]]$F) {
    $sc = $script:Scan
    $live = -not $script:Fancy -and $Verbose
    switch ($F[0]) {
        'scan' {
            $sc.total = [int](Scan-Field $F 1); $sc.groups = Scan-Field $F 2; $sc.reused = ((Scan-Field $F 3) -eq '1')
            $sc.list.Clear(); $sc.shown = $true
            if ($live) { W ('    ' + (Scan-Headline)) }
        }
        'look' { $sc.look = 'Locating {0} ({1} of {2})' -f (Scan-Field $F 4), (Scan-Field $F 1), (Scan-Field $F 2) }
        'found' { Scan-Push $G.ok 'Green' ('{0} ({1}) at {2}' -f (Scan-Field $F 3), (Scan-Field $F 1), (Scan-Field $F 2)) '' }
        'missing' {
            $fg = if ((Scan-Field $F 2) -eq 'required') { 'Red' } else { 'DarkYellow' }
            Scan-Push $G.bad $fg ('{0} ({1}) not found ({2})' -f (Scan-Field $F 3), (Scan-Field $F 1), (Scan-Field $F 2)) $fg
        }
        'done' {
            $sc.done = $true; $sc.found = [int](Scan-Field $F 1); $sc.total = [int](Scan-Field $F 2)
            $sc.opt = Scan-Field $F 3; $sc.req = Scan-Field $F 4
        }
    }
}

function Scan-Push([string]$Glyph, [string]$GlyphFg, [string]$Text, [string]$TextFg) {
    if (-not $script:Fancy) {
        if ($Verbose -and $script:Scan.last -ne $Text) { W ("    $Glyph ") $GlyphFg -NoNewline; W $Text $TextFg }
        $script:Scan.last = $Text
        return
    }
    $l = $script:Scan.list
    if ($l.Count -and $l[$l.Count - 1][2] -eq $Text) { return }   # the same line twice in a row: once
    [void]$l.Add(@($Glyph, $GlyphFg, $Text, $TextFg))
    while ($l.Count -gt $script:ScanRows) { $l.RemoveAt(0) }
}

function Scan-Draw {
    $sc = $script:Scan
    if (-not $script:Fancy -or $script:PlanTop -lt 0 -or -not $sc.shown) { return }
    Plan-Rows ($script:ScanRows + 1)
    Plan-Row 1 @('    ', '', (Scan-Headline), 'White')
    for ($i = 0; $i -lt $script:ScanRows; $i++) {
        if ($i -lt $sc.list.Count) { $e = $sc.list[$i]; Plan-Row ($i + 2) @('      ', '', ($e[0] + ' '), $e[1], $e[2], $e[3]) }
        else { Plan-Row ($i + 2) }
    }
    if ($sc.look -and $sc.status) { Status-Line $sc.look }   # a real build: progress.txt's line (with %) owns it
}

# After the build: the list gives way to how many were found and which are missing.
function Scan-End {
    $sc = $script:Scan
    if (-not $sc) { return }
    Scan-Poll
    $script:Scan = $null
    if (-not $sc.done) { if ($script:Fancy) { Plan-Rows 0 }; return }
    $rows = @()
    $head = "found $($sc.found) of $($sc.total) Discord functions"
    $count = "(found $($sc.found) of $($sc.total) functions)"
    if ($script:Detailed) {
        if ($sc.req) { $rows += , @('    ', '', ($G.bad + ' ' + $head), 'Red') }
        else { $rows += , @('    ', '', ($G.ok + ' '), 'Green', $head, '') }
        foreach ($m in @(@('optional', $sc.opt, 'DarkYellow'), @('required', $sc.req, 'Red'))) {
            if ($m[1]) { foreach ($line in (Wrap-Names "$($m[0]) missing" $m[1] ((Get-Width) - 7))) { $rows += , @('      ', '', $line, $m[2]) } }
        }
    } elseif ($sc.req) {
        # plain: one line, and where the details are (the missing ones are in install.log)
        $rows += , @('    ', '', "! Some of Cinder's features are off on this version of Discord ", 'DarkYellow', $count, 'DarkGray')
        $rows += , @('      ', '', "details: $(Short (Log-Keep-Path))", 'DarkGray')
    } else {
        $rows += , @('    ', '', ($G.ok + ' '), 'Green', 'Cinder works with this version of Discord ', '', $count, 'DarkGray')
    }
    Log ("scan: $head" + $(if ($sc.opt) { "; optional missing: $($sc.opt)" }) + $(if ($sc.req) { "; required missing: $($sc.req)" }))
    if ($script:Fancy -and $script:PlanTop -ge 0) {
        Plan-Rows $rows.Count
        for ($i = 0; $i -lt $rows.Count; $i++) { Plan-Row ($i + 1) $rows[$i] }
        Status-Line ''
    } else {
        foreach ($r in $rows) {
            for ($i = 0; $i + 1 -lt $r.Count; $i += 2) { W $r[$i] $r[$i + 1] -NoNewline }
            W ''
        }
    }
}

# Wrap-Names LABEL CSV WIDTH [MAX]: "LABEL: a, b, c" in lines of at most WIDTH, at most MAX lines;
# past that the last one says how many more there are (all of them are in install.log).
function Wrap-Names([string]$Label, [string]$Csv, [int]$Width, [int]$Max = 4) {
    $names = @($Csv -split ',' | Where-Object { $_ })
    if ($Width -lt 30) { $Width = 30 }
    $lines = New-Object System.Collections.ArrayList; $counts = New-Object System.Collections.ArrayList
    $cur = "${Label}:"; $n = 0
    for ($i = 0; $i -lt $names.Count; $i++) {
        $piece = $names[$i] + $(if ($i + 1 -lt $names.Count) { ',' } else { '' })
        if ($n -gt 0 -and ($cur.Length + 1 + $piece.Length) -gt $Width) { [void]$lines.Add($cur); [void]$counts.Add($n); $cur = ' ' + $piece; $n = 1 }
        else { $cur += ' ' + $piece; $n++ }
    }
    [void]$lines.Add($cur); [void]$counts.Add($n)
    if ($lines.Count -le $Max) { return $lines }
    $shown = 0; for ($i = 0; $i -lt $Max - 1; $i++) { $shown += $counts[$i] }
    return @($lines[0..($Max - 2)]) + @("  ... and $($names.Count - $shown) more (all in install.log)")
}

function Human([double]$B) {
    $u = 'B', 'KB', 'MB', 'GB'; $i = 0
    while ($B -ge 1000 -and $i -lt 3) { $B /= 1000; $i++ }
    if ($i -eq 0) { return ('{0} B' -f [int]$B) }
    return ('{0:N1} {1}' -f $B, $u[$i])
}

function Bar([long]$Done, [long]$Total, [double]$Speed) {
    $w = [Math]::Max(10, (Get-Width) - 50)
    $fill = 0; $pct = 0
    if ($Total -gt 0) { $fill = [Math]::Min($w, [int]($Done * $w / $Total)); $pct = [int]($Done * 100 / $Total) }
    return ('{0}{1} {2,3}%  {3} / {4}  {5}/s' -f ($G.full * $fill), ($G.empty * ($w - $fill)), $pct, (Human $Done), (Human $Total), (Human $Speed))
}

# Run-Step INDEX { work }: the work gets a callback to animate the spinner ($tick) and to show a
# status line; output and errors go to the log. A failure stops the run.
function Run-Step([int]$I, [scriptblock]$Body) {
    $s = $script:Steps[$I]
    $s.state = 'run'
    if (-not $script:Fancy) { W ("$($G.arrow) " + $s.title) 'DarkYellow' } else { Draw-Step $I }
    $sw = [Diagnostics.Stopwatch]::StartNew()
    $script:TickIndex = $I
    $script:TickWatch = $sw
    $failed = $null
    try { & $Body | ForEach-Object { Log ([string]$_) } }
    catch { $failed = $_ }
    $s.time = '{0:N1}s' -f $sw.Elapsed.TotalSeconds
    if ($failed) {
        $s.state = 'fail'
        Draw-Step $I
        Log ("error: " + $failed.Exception.Message)
        Fail ($s.title + ' failed: ' + $failed.Exception.Message)
    }
    $s.state = 'ok'
    if (-not $script:Fancy) { W ("  $($G.ok) done ($($s.time))") 'Green' } else { Draw-Step $I }
}

function Skip-Step([int]$I, [string]$Why) {
    $script:Steps[$I].state = 'skip'; $script:Steps[$I].time = "($Why)"
    if ($script:Fancy) { Draw-Step $I } else { W ("  $($G.skip) " + $script:Steps[$I].title + " ($Why)") 'DarkGray' }
}

# Called from long work: moves the spinner of the running step (at most every 100 ms).
$script:LastTick = 0
function Tick([string]$StatusText = $null) {
    if (-not $script:Fancy) { return }
    $ms = $script:TickWatch.ElapsedMilliseconds
    if ($ms - $script:LastTick -lt 100) { return }
    $script:LastTick = $ms
    $frame = $G.spin[[int]($ms / 100) % $G.spin.Count]
    Draw-Step $script:TickIndex $frame
    if ($null -ne $StatusText) { Status-Line $StatusText }
}

# ===================================================================== system

# -Real: tests (CINDER_TEST_LNK=1) let a dry run carry it out, for changes inside -TestHome only.
function Act([string]$What, [scriptblock]$Do, [string]$Real) {
    # (names here are seen by $Do: callers' variables must not be called What, Do, Real or actReal)
    $actReal = $DryRun -and $Real -and $TestHome -and $env:CINDER_TEST_LNK -eq '1' -and
        $Real.StartsWith($TestHome.TrimEnd('\') + '\', [StringComparison]::OrdinalIgnoreCase)
    if ($DryRun -and -not $actReal) { Log "would: $What"; return }
    Log "+ $What"
    & $Do
}

function Init-Paths {
    if ($TestHome -and -not $DryRun) { throw '-TestHome is for -DryRun only' }
    if ($TestHome) {
        $script:LocalAppData = Join-Path $TestHome 'AppData\Local'
        $script:RoamingAppData = Join-Path $TestHome 'AppData\Roaming'
        $script:DesktopDir = Join-Path $TestHome 'Desktop'
    } else {
        $script:LocalAppData = $env:LOCALAPPDATA
        $script:RoamingAppData = $env:APPDATA
        $script:DesktopDir = [Environment]::GetFolderPath('Desktop')
    }
    $script:ProgramsDir = Join-Path $script:RoamingAppData 'Microsoft\Windows\Start Menu\Programs'
    $script:TaskbarDir = Join-Path $script:RoamingAppData 'Microsoft\Internet Explorer\Quick Launch\User Pinned\TaskBar'
    $script:CinderHome = Join-Path $script:LocalAppData 'Cinder'
    if ($script:Side -ne 'stable') { $script:CinderHome = Join-Path $script:CinderHome $script:Side }
    $script:AppDir = Join-Path $script:CinderHome 'app'
    $script:BuildsDir = Join-Path $script:CinderHome 'builds'
    $script:DiscordDir = Join-Path $script:LocalAppData (@{ stable = 'Discord'; ptb = 'DiscordPTB'; canary = 'DiscordCanary' }[$script:Side])
    $script:AppExe = @{ stable = 'Discord.exe'; ptb = 'DiscordPTB.exe'; canary = 'DiscordCanary.exe' }[$script:Side]
    $script:OwnedDefault = if ($Dir) { $Dir } else { Join-Path $script:CinderHome 'phoenix' }
    $script:RecordPath = Join-Path $script:CinderHome 'install.json'
    $script:LauncherCfg = Join-Path $script:CinderHome 'launcher.json'
    $script:UninstallKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\Cinder' + $(if ($script:Side -ne 'stable') { "-$($script:Side)" })
    $script:RunKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
    $script:ProtoRoot = 'HKCU:\Software\Classes\discord'
    $script:ProtoKey = "$($script:ProtoRoot)\shell\open\command"
    $script:ProtoIcon = "$($script:ProtoRoot)\DefaultIcon"
}

# True while another process holds Path's lock: the self-update's update.lock (launcher/updater.py
# file_lock, a byte lock on the file's first byte).
function Lock-Held([string]$Path) {
    if (-not (Test-Path -LiteralPath $Path)) { return $false }
    try { $f = [IO.File]::Open($Path, 'Open', 'ReadWrite', 'ReadWrite, Delete') } catch { return $true }
    try { $f.Lock(0, 1); $f.Unlock(0, 1); return $false } catch { return $true } finally { $f.Dispose() }
}

# A swap cut short (power loss, a kill) between its two renames leaves no app\: the Cinder that was
# installed is aside as app.old (Put-App) or app.prev (the launcher's self-update, launcher/updater.py
# swap_in). It goes back before anything reads app\ (the installed version, the shortcuts' target),
# so Discord starts with Cinder again even if this run then fails. app.old first: it is newer than an
# app.prev a self-update kept. Not while the self-update holds update.lock: it finishes or rolls back
# by itself.
function App-Leftovers {
    if (Test-Path -LiteralPath $script:AppDir) { return }
    foreach ($aside in "$($script:AppDir).old", "$($script:AppDir).prev") {
        if (-not (Test-Path -LiteralPath (Join-Path $aside 'Cinder.exe'))) { continue }
        if (Lock-Held (Join-Path $script:CinderHome 'update.lock')) { Log "no $($script:AppDir), but a self-update is running: left to it"; return }
        Log "no $($script:AppDir): a swap was cut short; the previous Cinder is in $aside"
        Act "move $aside back to $($script:AppDir)" { Move-Item -LiteralPath $aside $script:AppDir } $aside
        return
    }
}

# Registry reads. A dry run with -TestHome reads <TestHome>\registry.json instead (path -> value).
function Get-RegValue([string]$Key, [string]$Name) {
    if ($TestHome) {
        $f = Join-Path $TestHome 'registry.json'
        if (-not (Test-Path -LiteralPath $f)) { return $null }
        $j = Get-Content -LiteralPath $f -Raw | ConvertFrom-Json
        $p = $j.PSObject.Properties["$Key|$Name"]
        if ($p) { return $p.Value } else { return $null }
    }
    try { return (Get-ItemProperty -LiteralPath $Key -Name $Name -ErrorAction Stop).$Name } catch { return $null }
}

function Read-Json([string]$Path) {
    if (-not (Test-Path -LiteralPath $Path)) { return $null }
    try { return Get-Content -LiteralPath $Path -Raw | ConvertFrom-Json } catch { return $null }
}

# install.json / launcher.json are written whole; a dry run only logs what they would hold.
function Save-Json([string]$Path, $Obj) {
    $text = $Obj | ConvertTo-Json -Depth 6
    if ($DryRun) { Log "would write ${Path}:"; $text -split "`n" | ForEach-Object { Log "    $_" }; return }
    New-Item -ItemType Directory -Force -Path (Split-Path $Path) | Out-Null
    [IO.File]::WriteAllText($Path + '.new', $text, (New-Object Text.UTF8Encoding $false))
    Move-Item -LiteralPath ($Path + '.new') $Path -Force
}

function To-Hash($Obj) {
    $h = @{}
    if ($Obj) { foreach ($p in $Obj.PSObject.Properties) { $h[$p.Name] = $p.Value } }
    return $h
}

function Detect-System {
    $a = if ($env:PROCESSOR_ARCHITEW6432) { $env:PROCESSOR_ARCHITEW6432 } else { $env:PROCESSOR_ARCHITECTURE }
    if ($env:CINDER_TEST_ARCH -and $DryRun) { $a = $env:CINDER_TEST_ARCH }
    switch ($a) {
        'AMD64' { $script:Arch = 'x86_64' }
        'ARM64' { $script:Arch = 'aarch64' }
        default { Fail "Cinder is unavailable for Windows on $a." }
    }
    $script:ArchHow = 'PROCESSOR_ARCHITECTURE'
    $script:Record = To-Hash (Read-Json $script:RecordPath)
    $script:LCfg = To-Hash (Read-Json $script:LauncherCfg)
    $script:InstalledVersion = $null
    $vt = Join-Path $script:AppDir 'version.txt'
    if (Test-Path -LiteralPath $vt) { $script:InstalledVersion = (Get-Content -LiteralPath $vt -Raw).Trim() }
    elseif ($script:Record['version']) { $script:InstalledVersion = $script:Record['version'] }
}

# The machine a PE file is built for: x86_64 or aarch64 (or $null).
function Pe-Arch([string]$Path) {
    try {
        $fs = [IO.File]::OpenRead($Path)
        try {
            $b = New-Object byte[] 4096
            [void]$fs.Read($b, 0, 4096)
            $pe = [BitConverter]::ToInt32($b, 0x3C)
            if ($pe -lt 0 -or $pe -gt 4000) { return $null }
            switch ([BitConverter]::ToUInt16($b, $pe + 4)) { 0x8664 { return 'x86_64' } 0xAA64 { return 'aarch64' } default { return $null } }
        } finally { $fs.Dispose() }
    } catch { return $null }
}

# The app's exe in a phoenix-<ver> folder (patcher/buildinfo.py app_exe): discord-packaging.json's
# runtime_executable, else Discord.exe, DiscordPTB.exe or DiscordCanary.exe, whichever is there.
function App-Exe([string]$Folder) {
    try {
        $n = [string]((Get-Content -LiteralPath (Join-Path $Folder 'discord-packaging.json') -Raw -ErrorAction Stop | ConvertFrom-Json).runtime_executable)
        if ($n -and $n -eq (Split-Path -Leaf $n) -and $n -match '\.exe$' -and (Test-Path -LiteralPath (Join-Path $Folder $n))) { return $n }
    } catch { }
    foreach ($n in @($script:AppExe, 'Discord.exe', 'DiscordPTB.exe', 'DiscordCanary.exe')) {
        if ($n -and (Test-Path -LiteralPath (Join-Path $Folder $n))) { return $n }
    }
    return $script:AppExe
}

# ---- Phoenix: a folder holding phoenix-<a.b.c>\Discord.exe (Discord's own, or Cinder's; PTB's
# and canary's have DiscordPTB.exe, DiscordCanary.exe)
function Phoenix-Builds([string]$Source) {
    if (-not $Source -or -not (Test-Path -LiteralPath $Source)) { return @() }
    $out = @()
    foreach ($d in Get-ChildItem -LiteralPath $Source -Directory -ErrorAction SilentlyContinue) {
        if ($d.Name -match '^phoenix-(\d+)\.(\d+)\.(\d+)$' -and (Test-Path -LiteralPath (Join-Path $d.FullName (App-Exe $d.FullName)))) {
            $out += [pscustomobject]@{ Name = $d.Name; Version = $d.Name.Substring(8); Key = [version]$d.Name.Substring(8) }
        }
    }
    return @($out | Sort-Object Key)
}

function Current-Build([string]$Source) {
    $b = @(Phoenix-Builds $Source)
    if ($b.Count -eq 0) { return $null }
    $pin = $script:LCfg['pin']
    if ($pin -and ($b | Where-Object { $_.Name -eq $pin })) { return $pin.Substring(8) }
    $toml = Join-Path $Source 'install-state\phoenix.toml'
    if (Test-Path -LiteralPath $toml) {
        $m = Select-String -LiteralPath $toml -Pattern '^\s*next\s*=\s*"([^"]+)"' | Select-Object -First 1
        if ($m) { $n = $m.Matches[0].Groups[1].Value; if ($b | Where-Object { $_.Version -eq $n }) { return $n } }
    }
    return $b[-1].Version
}

function Find-Phoenix {
    $script:Phx = $null; $script:PhxVersion = $null; $script:PhxOwned = $null; $script:PhxHow = $null; $script:PhxChannel = $null
    $cands = @()
    if ($Phoenix) {
        $p = $Phoenix
        if ((Split-Path -Leaf $p) -match '^phoenix-\d') { $p = Split-Path $p }
        $cands += , @($p, '-Phoenix')
    }
    if ($script:LCfg['source']) { $cands += , @($script:LCfg['source'], 'launcher.json') }
    $cands += , @($script:OwnedDefault, 'installed by Cinder')
    $cands += , @($script:DiscordDir, "Discord's own install")
    foreach ($c in $cands) {
        $v = Current-Build $c[0]
        if ($v) {
            $script:Phx = $c[0]; $script:PhxVersion = $v; $script:PhxHow = $c[1]
            $marker = Join-Path $c[0] '.cinder-phoenix'
            if (Test-Path -LiteralPath $marker) {
                $script:PhxOwned = $c[0]
                $script:PhxChannel = [string](Get-Content -LiteralPath $marker | Select-Object -Skip 1 -First 1)   # [string]: no PSPath notes in the JSON (5.1)
            }
            break
        }
    }
    if ($Phoenix -and $script:PhxHow -ne '-Phoenix') { Fail "Could not find phoenix-<version>\$($script:AppExe) in $Phoenix. Check the folder you chose." }
    if ($script:Phx) {
        $pf = Join-Path $script:Phx "phoenix-$($script:PhxVersion)"
        $pa = Pe-Arch (Join-Path $pf (App-Exe $pf))
        if ($pa) { if ($pa -ne $script:Arch) { Log "Phoenix is $pa, Windows says $($script:Arch): following Phoenix" }; $script:Arch = $pa; $script:ArchHow = 'the Phoenix binary' }
    }
    $script:OsArch = "windows-$($script:Arch)"
}

# ===================================================================== downloads

function Check-Base {
    if ($CinderBaseUrl -match '^https://') { return }
    if ((Local-Ok) -and (Test-Path -LiteralPath $CinderBaseUrl -PathType Container)) {
        if (-not $DryRun) { W "! CINDER_ALLOW_LOCAL=1: installing from the local folder $CinderBaseUrl (for testing)" 'Yellow' }
        return
    }
    Fail "CINDER_BASE_URL must be https:// (a local folder only with -DryRun or, for testing, CINDER_ALLOW_LOCAL=1), not $CinderBaseUrl"
}

# The base install.json keeps: not one from the environment (a test server, a local folder).
function Saved-Base { if ($CinderBaseUrl -eq $CinderDefaultBase) { return $CinderBaseUrl }; return $null }

function Join-Url([string]$Rel) {
    if ($CinderBaseUrl -match '^https://') { return $CinderBaseUrl.TrimEnd('/') + '/' + $Rel }
    return Join-Path $CinderBaseUrl ($Rel -replace '/', '\')
}

# Discord's package servers only: its feed names either of the two for the same package. install.sh, make_manifest.py and
# tools/discord_manifests.py have the same rule (tools/test_package_address.py compares them).
function Discord-UrlOk([string]$Url) {
    return $Url -cmatch '^https://(?:[a-z0-9-]+\.dl2|dl)\.discordapp\.net/distro/phoenix/[A-Za-z0-9._/-]+\z' -and -not $Url.Contains('..')
}

# A Discord build that isn't offered because of its address: said, not only logged.
function Say-PassedOver([string]$What, [string]$Url) {
    Log "skipping $What`: $Url is not an address of Discord's package servers"
    Say "  Left out $What`: Cinder doesn't know the address Discord gave for it. Please report this."
}

# A URL's stand-in under CINDER_FIXTURES (dry run only).
function Fixture([string]$Url) {
    if ($Url.StartsWith($DiscordApi)) {
        $q = $Url.Substring($Url.IndexOf('?') + 1) -replace '[^A-Za-z0-9]', '-'
        return Join-Path $env:CINDER_FIXTURES "api\$q.json"
    }
    return Join-Path $env:CINDER_FIXTURES ($Url.Substring(8) -replace '/', '\')
}

# @{ file } to read, or @{ url; fetch } to download (fetch: the address to ask, the URL itself, or
# with CINDER_TEST_WEB=1 in a dry run the fixture as a file:// URI, so tests go through the web path).
function Resolve-Source([string]$Url) {
    if ($Url -match '^https://' -or ($Url -match '^http://' -and (Url-Ok $Url))) {
        if ($DryRun -and $env:CINDER_FIXTURES) {
            $f = Fixture $Url
            if ($env:CINDER_TEST_WEB -eq '1') { return @{ url = $Url; fetch = ([Uri]$f).AbsoluteUri } }
            return @{ file = $f }
        }
        return @{ url = $Url; fetch = $Url }
    }
    if ((Local-Ok) -and (Test-Path -LiteralPath $Url -PathType Leaf)) { return @{ file = $Url } }
    throw "refusing $Url (not https)"
}

# https. For tests also http on this computer, with CINDER_ALLOW_LOCAL=1.
function Url-Ok([Uri]$Url) {
    return $Url.Scheme -eq 'https' -or ($Url.Scheme -eq 'http' -and $env:CINDER_ALLOW_LOCAL -eq '1' -and
        @('127.0.0.1', 'localhost') -contains $Url.Host)
}

# Only TLS 1.2 and 1.3 for the downloads. The setting belongs to the whole process: Main puts it back.
function Limit-Tls {
    $want = [Net.SecurityProtocolType]::Tls12
    # .NET before 4.8 has no Tls13, and Windows before build 20348 can't do it: asking for it there can break 1.2 too.
    if ([Enum]::GetNames([Net.SecurityProtocolType]) -contains 'Tls13' -and [Environment]::OSVersion.Version.Build -ge 20348) {
        $want = $want -bor [Net.SecurityProtocolType]::Tls13
    }
    $why = ''
    try { [Net.ServicePointManager]::SecurityProtocol = $want } catch { $why = ": $($_.Exception.Message)" }
    if ([Net.ServicePointManager]::SecurityProtocol -ne $want) {
        throw "Could not limit downloads to TLS 1.2 or newer$why. Nothing was downloaded. Try again in a new PowerShell window."
    }
}

# The response for an address of Resolve-Source. Only follows https redirects, one at a time, the same
# in Windows PowerShell 5.1 and PowerShell 7.
function Open-Url([string]$Url, [string]$Method = 'GET') {
    $u = [Uri]$Url
    if ($u.IsFile) { $r = [Net.WebRequest]::Create($u); $r.Method = $Method; return $r.GetResponse() }   # (CINDER_TEST_WEB)
    for ($hop = 0; $hop -lt 10; $hop++) {
        $site = "$($u.Scheme)://$($u.Authority)"   # (people share the log: no path, query or name of a redirect)
        if (-not (Url-Ok $u)) { throw "redirected to $site (not https)" }
        if ($hop) { Log "redirected to $site" }
        $r = [Net.WebRequest]::Create($u)
        $r.Method = $Method; $r.UserAgent = 'cinder-install'; $r.AllowAutoRedirect = $false
        $r.ConnectionGroupName = 'cinder-install'   # never a connection this session opened before Limit-Tls
        $resp = $r.GetResponse()
        if (@(301, 302, 303, 307, 308) -notcontains [int]$resp.StatusCode) { return $resp }
        $to = $resp.Headers['Location']
        $resp.Close()
        if (-not $to) { throw "$site redirects to nowhere" }
        try { $u = [Uri]::new($u, $to) } catch { throw "$site redirects to something that is no address" }
    }
    throw "too many redirects from $Url"
}

function Get-Text([string]$Url) {
    $src = Resolve-Source $Url
    if ($src.ContainsKey('file')) { return [IO.File]::ReadAllText($src.file) }
    Log "GET $Url"
    $resp = Open-Url $src.fetch
    try { return (New-Object IO.StreamReader($resp.GetResponseStream(), [Text.Encoding]::UTF8)).ReadToEnd() } finally { $resp.Close() }
}

# A small file as it is, byte for byte; more than $Max bytes is an error.
function Get-Bytes([string]$Url, [int]$Max) {
    $src = Resolve-Source $Url
    $resp = $null
    if ($src.ContainsKey('file')) { $in = [IO.File]::OpenRead($src.file) }
    else { Log "GET $Url"; $resp = Open-Url $src.fetch; $in = $resp.GetResponseStream() }
    $all = New-Object IO.MemoryStream
    try {
        $buf = New-Object byte[] 65536
        while (($n = $in.Read($buf, 0, $buf.Length)) -gt 0) {
            $all.Write($buf, 0, $n)
            if ($all.Length -gt $Max) { throw "more than $Max bytes" }
        }
    } finally { $in.Dispose(); if ($resp) { $resp.Close() } }
    return , $all.ToArray()
}

function Head-Size([string]$Url) {
    $src = Resolve-Source $Url
    if ($src.ContainsKey('file')) { return (Get-Item -LiteralPath $src.file).Length }
    try {
        $resp = Open-Url $src.fetch 'HEAD'; $n = $resp.ContentLength; $resp.Close(); return $n
    } catch { return 0 }
}

# Download-Step INDEX URL DEST SIZE SHA256: progress bar in the status line, then size and SHA-256
# checks; a file that fails them is deleted.
function Download-Step([int]$I, [string]$Url, [string]$Dest, [long]$Size, [string]$Sha) {
    Run-Step $I {
        $src = Resolve-Source $Url
        $in = $null; $resp = $null
        if ($src.ContainsKey('file')) { $in = [IO.File]::OpenRead($src.file); if (-not $Size) { $Size = $in.Length } }
        else {
            Log "GET $Url"
            $resp = Open-Url $src.fetch
            if (-not $Size -and $resp.ContentLength -gt 0) { $Size = $resp.ContentLength }
            $in = $resp.GetResponseStream()
        }
        $out = [IO.File]::Create($Dest)
        $hasher = [Security.Cryptography.SHA256]::Create()
        $buf = New-Object byte[] 262144
        $got = [long]0; $lastGot = [long]0; $lastMs = 0; $speed = 0.0
        $sw = [Diagnostics.Stopwatch]::StartNew()
        try {
            while (($n = $in.Read($buf, 0, $buf.Length)) -gt 0) {
                $out.Write($buf, 0, $n)
                [void]$hasher.TransformBlock($buf, 0, $n, $null, 0)
                $got += $n
                $ms = $sw.ElapsedMilliseconds
                if ($ms - $lastMs -ge 500) { $speed = ($got - $lastGot) * 1000.0 / ($ms - $lastMs); $lastGot = $got; $lastMs = $ms }
                Tick (Bar $got $Size $speed)
            }
            [void]$hasher.TransformFinalBlock($buf, 0, 0)
        } finally { $out.Dispose(); $in.Dispose(); if ($resp) { $resp.Close() } }
        $hex = ([BitConverter]::ToString($hasher.Hash) -replace '-', '').ToLower()
        if ($Size -and $got -ne $Size) { Remove-Item -LiteralPath $Dest -Force; throw "size: got $got bytes, expected $Size" }
        if ($hex -ne $Sha.ToLower()) { Remove-Item -LiteralPath $Dest -Force; throw "SHA-256 mismatch: got $hex, expected $Sha" }
        Log "verified ${Dest}: $got bytes, sha256 $hex"
        Status-Line ''
        $script:Steps[$I].title += " ($(Human $got), $(if ($script:Detailed) { 'SHA-256 ok' } else { 'verified' }))"
    }
}

# ---- the release's signature, for a Windows without ssh-keygen (it is an optional part). Ed25519 as in RFC 8032,
# checking only: everything here is public. launcher/tests/test_installer_signature.py has the official test vectors.
function Ed-Int([byte[]]$B) { return New-Object Numerics.BigInteger (, [byte[]]($B + [byte]0)) }   # little-endian, never negative
function Ed-Mod($A) { $r = [Numerics.BigInteger]::Remainder($A, $EdP); if ($r.Sign -lt 0) { $r += $EdP }; return $r }
function Ed-Inv($A) { return [Numerics.BigInteger]::ModPow($A, $EdP - 2, $EdP) }
function Ed-Add($P, $Q) {
    $a = ($P[1] - $P[0]) * ($Q[1] - $Q[0]) % $EdP; $b = ($P[1] + $P[0]) * ($Q[1] + $Q[0]) % $EdP
    $c = 2 * $P[3] * $Q[3] % $EdP * $EdD % $EdP; $d = 2 * $P[2] * $Q[2] % $EdP
    $e = $b - $a; $f = $d - $c; $g = $d + $c; $h = $b + $a
    return , @(($e * $f % $EdP), ($g * $h % $EdP), ($f * $g % $EdP), ($e * $h % $EdP))
}
function Ed-Mul($S, $P) {
    $q = @([Numerics.BigInteger]::Zero, [Numerics.BigInteger]::One, [Numerics.BigInteger]::One, [Numerics.BigInteger]::Zero)
    while ($S.Sign -gt 0) { if (-not $S.IsEven) { $q = Ed-Add $q $P }; $P = Ed-Add $P $P; $S = [Numerics.BigInteger]::Divide($S, 2) }
    return , $q
}
# The point of 32 bytes. $null when they are none, or not in the one form that is allowed.
function Ed-Point([byte[]]$B) {
    $c = [byte[]]$B.Clone(); $odd = $c[31] -shr 7; $c[31] = $c[31] -band 127; $y = Ed-Int $c
    if ($y -ge $EdP) { return $null }
    $x2 = Ed-Mod (($y * $y - 1) * (Ed-Inv (Ed-Mod ($EdD * $y * $y + 1))))
    $x = [Numerics.BigInteger]::ModPow($x2, ($EdP + 3) / 8, $EdP)
    if ((Ed-Mod ($x * $x - $x2)).Sign) { $x = $x * $EdI % $EdP }
    if ((Ed-Mod ($x * $x - $x2)).Sign -or ($x.IsZero -and $odd)) { return $null }
    if ([int](-not $x.IsEven) -ne $odd) { $x = $EdP - $x }
    return , @($x, $y, [Numerics.BigInteger]::One, ($x * $y % $EdP))
}
function Test-Ed25519([byte[]]$Public, [byte[]]$Message, [byte[]]$Signature) {
    if ($Public.Length -ne 32 -or $Signature.Length -ne 64) { return $false }
    # (the functions above see these four: they are only called from here)
    $EdP = [Numerics.BigInteger]::Pow(2, 255) - 19
    $EdL = [Numerics.BigInteger]::Pow(2, 252) + [Numerics.BigInteger]::Parse('27742317777372353535851937790883648493')
    $EdD = Ed-Mod (-121665 * (Ed-Inv ([Numerics.BigInteger]121666)))
    $EdI = [Numerics.BigInteger]::ModPow(2, ($EdP - 1) / 4, $EdP)
    $a = Ed-Point $Public; $r = Ed-Point $Signature[0..31]; $s = Ed-Int $Signature[32..63]
    if ($null -eq $a -or $null -eq $r -or $s -ge $EdL) { return $false }
    $sha = [Security.Cryptography.SHA512]::Create()
    try { $k = [Numerics.BigInteger]::Remainder((Ed-Int $sha.ComputeHash([byte[]]($Signature[0..31] + $Public + $Message))), $EdL) }
    finally { $sha.Dispose() }
    $base = Ed-Point ([byte[]](@(0x58) + @(0x66) * 31))
    $left = Ed-Mul $s $base; $right = Ed-Add $r (Ed-Mul $k $a)
    return (Ed-Mod ($left[0] * $right[2] - $right[0] * $left[2])).IsZero -and (Ed-Mod ($left[1] * $right[2] - $right[1] * $left[2])).IsZero
}

# (PowerShell's own -ceq and -cne ignore NUL and some other characters in text)
function Same-Bytes([byte[]]$A, [byte[]]$B) { return [string]::Equals([BitConverter]::ToString($A), [BitConverter]::ToString($B), [StringComparison]::Ordinal) }

# $Count fields of an SSH signature, each with its length in front, and nothing after them.
function Read-SshFields([byte[]]$B, [int]$Count) {
    $all = New-Object Collections.ArrayList; $at = 0
    for ($i = 0; $i -lt $Count; $i++) {
        if ($B.Length - $at -lt 4) { throw 'cut short' }
        $n = [long]$B[$at] * 16777216 + [long]$B[$at + 1] * 65536 + [long]$B[$at + 2] * 256 + $B[$at + 3]; $at += 4
        if ($n -gt $B.Length - $at) { throw 'cut short' }
        $part = New-Object byte[] $n; [Array]::Copy($B, $at, $part, 0, $n); [void]$all.Add($part); $at += $n
    }
    if ($at -ne $B.Length) { throw 'something after the end' }
    return , $all
}

# Throws unless $Signature is what `ssh-keygen -Y sign -n $Space` makes of $Data with the key $Key
# (OpenSSH's PROTOCOL.sshsig, the same checks as verify_manifest in launcher/updater.py).
function Assert-SshSignature([byte[]]$Data, [byte[]]$Signature, [string]$Space, [string]$Key) {
    $armor = '\A-----BEGIN SSH SIGNATURE-----\r?\n([A-Za-z0-9+/=\r\n]+)\n-----END SSH SIGNATURE-----\s*\z'
    if ([Text.Encoding]::ASCII.GetString($Signature) -cnotmatch $armor) { throw 'not an SSH signature' }
    $blob = [Convert]::FromBase64String($Matches[1])
    if ($blob.Length -lt 11 -or -not (Same-Bytes $blob[0..9] ([byte[]](83, 83, 72, 83, 73, 71, 0, 0, 0, 1)))) { throw 'not a version 1 SSH signature' }
    $f = Read-SshFields ([byte[]]$blob[10..($blob.Length - 1)]) 5   # key, purpose, reserved, hash, signature
    # The signature names its own key, purpose and hash: none of them is taken on trust.
    if (-not (Same-Bytes $f[0] ([Convert]::FromBase64String(($Key -split ' ')[1])))) { throw 'made with another key' }
    $ascii = [Text.Encoding]::ASCII; $sha512 = Same-Bytes $f[3] $ascii.GetBytes('sha512')
    if (-not (Same-Bytes $f[1] $ascii.GetBytes($Space)) -or $f[2].Length -or -not ($sha512 -or (Same-Bytes $f[3] $ascii.GetBytes('sha256')))) { throw 'made for something else' }
    $public = Read-SshFields $f[0] 2; $raw = Read-SshFields $f[4] 2
    foreach ($kind in $public[0], $raw[0]) { if (-not (Same-Bytes $kind $ascii.GetBytes('ssh-ed25519'))) { throw 'not an Ed25519 signature' } }
    $sha = if ($sha512) { [Security.Cryptography.SHA512]::Create() } else { [Security.Cryptography.SHA256]::Create() }
    try { $digest = $sha.ComputeHash($Data) } finally { $sha.Dispose() }
    $signed = New-Object IO.MemoryStream
    $signed.Write([Text.Encoding]::ASCII.GetBytes('SSHSIG'), 0, 6)
    foreach ($part in $f[1], $f[2], $f[3], $digest) {
        $n = [BitConverter]::GetBytes([int]$part.Length); [Array]::Reverse($n)
        $signed.Write($n, 0, 4); $signed.Write($part, 0, $part.Length)
    }
    if (-not (Test-Ed25519 $public[1] $signed.ToArray() $raw[1])) { throw 'not made for this release' }
}

# ---- the release manifest

# Windows' own ssh-keygen. A 32-bit PowerShell finds the real System32 under the name Sysnative.
function Ssh-Keygen {
    $dir = [Environment]::SystemDirectory
    if ([Environment]::Is64BitOperatingSystem -and -not [Environment]::Is64BitProcess) { $dir = Join-Path $env:SystemRoot 'Sysnative' }
    return Join-Path $dir 'OpenSSH\ssh-keygen.exe'
}

# Whether it can check signatures: OpenSSH before 8.1 has no -Y.
function Can-SshVerify([string]$Exe) {
    if (-not (Test-Path -LiteralPath $Exe -PathType Leaf)) { return $false }
    $i = New-Object Diagnostics.ProcessStartInfo $Exe, '-Y x'
    $i.UseShellExecute = $false; $i.CreateNoWindow = $true; $i.RedirectStandardError = $true
    try { $proc = [Diagnostics.Process]::Start($i) } catch { Log "ssh-keygen doesn't start: $($_.Exception.Message)"; return $false }
    try { return $proc.StandardError.ReadToEnd() -notmatch "option -- '?Y" } finally { $proc.Dispose() }
}

function Get-VerifiedManifest {
    if ($CinderBaseUrl -notmatch '^https://') { return Get-Text (Join-Url 'manifest.json') }
    if (-not $ReleaseKey) { throw 'this script has no release key, so it can not check a release' }
    $verifier = Ssh-Keygen
    $allowed = Join-Path $script:Work 'release-allowed'
    $sig = Join-Path $script:Work 'manifest.json.sig'
    [IO.File]::WriteAllText($allowed, "cinder $ReleaseKey" + [char]10, [Text.Encoding]::ASCII)
    $bytes = Get-Bytes (Join-Url 'manifest.json') 4194304
    $sigBytes = Get-Bytes (Join-Url 'manifest.json.sig') 16384
    if (-not (Can-SshVerify $verifier)) {
        Log 'no ssh-keygen that can check signatures: checking the release signature here'
        try { Assert-SshSignature $bytes $sigBytes 'cinder-release-json' $ReleaseKey }
        catch { throw "Release signature verification failed: $($_.Exception.Message)" }
        return [Text.Encoding]::UTF8.GetString($bytes)
    }
    [IO.File]::WriteAllBytes($sig, $sigBytes)
    # PowerShell pipelines recode strings. Feed the original manifest bytes directly to OpenSSH.
    # In a console set to UTF-8, .NET Framework would write a byte order mark before them.
    $proc = New-Object Diagnostics.Process
    $console = [Console]::InputEncoding
    $mark = $console.GetPreamble().Length -gt 0
    try {
        if ($mark) { [Console]::InputEncoding = New-Object Text.UTF8Encoding $false }
        $proc.StartInfo.FileName = $verifier
        $proc.StartInfo.Arguments = "-Y verify -f ""$allowed"" -I cinder -n cinder-release-json -s ""$sig"""
        $proc.StartInfo.UseShellExecute = $false
        $proc.StartInfo.CreateNoWindow = $true
        $proc.StartInfo.RedirectStandardInput = $true
        [void]$proc.Start()
        try { $proc.StandardInput.BaseStream.Write($bytes, 0, $bytes.Length) }
        finally { $proc.StandardInput.BaseStream.Close() }
        if (-not $proc.WaitForExit(15000)) { $proc.Kill(); throw 'Release verification timed out' }
        if ($proc.ExitCode -ne 0) { throw 'Release signature verification failed' }
    } finally { $proc.Dispose(); if ($mark) { [Console]::InputEncoding = $console } }
    return [Text.Encoding]::UTF8.GetString($bytes)
}

function Load-Manifest {
    Check-Base
    try { $script:Man = (Get-VerifiedManifest) | ConvertFrom-Json }
    catch [System.OperationCanceledException] { throw }      # (Fail has said it)
    catch { Fail "could not read the Cinder manifest at $(Join-Url 'manifest.json'): $($_.Exception.Message)" }
    if ($script:Man.schema -ne 1 -or $script:Man.name -ne 'cinder') { Fail 'Setup stopped because the release file is not a valid Cinder manifest (schema 1).' }
    $script:Release = $script:Man.version
    $script:ReleaseBuild = $script:Man.build
    if ($script:Release -notmatch '^\d+\.\d+\.\d+\z') { Fail 'Setup stopped because the release has no valid version number.' }
    Log "manifest: Cinder $($script:Release) ($($script:ReleaseBuild))"
}

function Asset([string]$Role, [string]$Os = 'windows', [string]$Arch = $script:Arch) {
    return $script:Man.files | Where-Object { $_.os -eq $Os -and $_.arch -eq $Arch -and $_.role -eq $Role } | Select-Object -First 1
}

function Version-Ge([string]$A, [string]$B) { return ([version]$A) -ge ([version]$B) }

# Compat BUILD: @{ status = ok|partial|unlisted; cinder; gate; unlisted = pause|try }
function Compat([string]$Build) {
    $r = @{ status = 'unlisted'; cinder = $null; gate = $null; unlisted = 'pause' }   # gate $null: not known
    $d = $script:Man.discord.PSObject.Properties[$script:OsArch]
    if (-not $d) { return $r }
    if ($d.Value.PSObject.Properties['unlisted']) { $r.unlisted = $d.Value.unlisted }
    $b = $d.Value.builds.PSObject.Properties[$Build]
    if ($b) { $r.status = $b.Value.status; $r.cinder = $b.Value.cinder
        if ($b.Value.PSObject.Properties['gate']) { $r.gate = [bool]$b.Value.gate } }
    return $r
}

# The installed Cinder ("0.14.0+abc") is known and older than $Need, the first release that
# supports a Discord build. Unknown: $false (the updater cannot compare it either).
function Needs-NewCinder([string]$Installed, [string]$Need) {
    $mine = ($Installed -split '[+-]')[0]
    if ($mine -notmatch '^\d+\.\d+\.\d+$' -or $Need -notmatch '^\d+\.\d+\.\d+$') { return $false }
    return -not (Version-Ge $mine $Need)
}

# This release is older than the installed Cinder. A signature never runs out, so an old release that is
# offered again still has a good one: only this comparison keeps it from going over a newer Cinder.
function Older-Release {
    $mine = ([string]$script:InstalledVersion -split '[+-]')[0]
    return $mine -match '^\d+\.\d+\.\d+\z' -and -not (Version-Ge $script:Release $mine)
}

function Supported([string]$Build) {
    $c = Compat $Build
    if ($c.status -eq 'ok' -or $c.status -eq 'partial') { return (Version-Ge $script:Release $c.cinder) }
    return $c.unlisted -eq 'try'
}

# ===================================================================== Phoenix downloads

function Phoenix-Offers {
    $offers = @()
    $script:WrongAnswers = @()   # the channels Discord answered for with a package of another one (never taken)
    $cdn = if ($script:Arch -eq 'x86_64') { 'x64' } else { 'arm64' }
    $d = $script:Man.discord.PSObject.Properties[$script:OsArch]
    if ($d -and $script:Side -eq 'stable') {   # the release's tested builds are stable's
        foreach ($b in $d.Value.builds.PSObject.Properties) {
            if (-not $b.Value.PSObject.Properties['url']) { continue }
            if (-not (Discord-UrlOk $b.Value.url)) { Say-PassedOver "Phoenix $($b.Name)" $b.Value.url; continue }
            $offers += [pscustomobject]@{ Label = "Phoenix $($b.Name) (tested with Cinder: $($b.Value.status))"; Version = $b.Name
                Url = $b.Value.url; Sha = $b.Value.sha256; Size = [long]$b.Value.size; Supported = (Supported $b.Name)
                Pinned = ($b.Name -eq $d.Value.pin); Channel = 'pinned' }
        }
        $offers = @($offers | Sort-Object { -not $_.Pinned })
    }
    $chs = if ($Channel) { @($Channel) } else { @('stable', 'ptb', 'canary') }
    foreach ($ch in $chs) {
        try { $j = (Get-Text "$($DiscordApi)?channel=$ch&platform=win&arch=$cdn") | ConvertFrom-Json } catch { Log "latest $ch`: $($_.Exception.Message)"; continue }
        $url = $j.full.url
        if (-not $url) { Log "skipping $ch`: no package in Discord's answer"; continue }
        if (-not (Discord-UrlOk $url)) { Say-PassedOver "Discord's latest $ch version" $url; continue }
        if (($url -replace '^https://[^/]+') -notlike "/distro/phoenix/$ch/*") { Log "skipping $ch`: $url is not a package of this channel"; $script:WrongAnswers += $ch; continue }
        $v = ($j.full.host_version -join '.')
        $at = $url -replace '^https://[^/]+'   # the same package, whichever of the servers it is on
        if ($offers | Where-Object { ($_.Url -replace '^https://[^/]+') -ceq $at }) { continue }
        $sup = Supported $v
        $t = if ($sup) { "supported by Cinder $($script:Release)" } else { 'not tested with Cinder yet' }
        $offers += [pscustomobject]@{ Label = "Latest ${ch}: Phoenix $v ($t)"; Version = $v; Url = $url; Sha = $j.full.package_sha256
            Size = [long]0; Supported = $sup; Pinned = $false; Channel = $ch }
    }
    return $offers
}

function Choose-Phoenix {
    Detail-Section 'Discord Phoenix'
    if ($DownloadPhoenixAllowed -ne 1) {
        if ($script:Phx) { return }
        Fail "Setup could not find Discord's new desktop app. Install it and open it once, then run this installer again. If it is already installed, use -Phoenix to specify its folder."
    }
    if (-not $script:Phx) { Log-Or-Say "  Setup could not find Discord's new desktop app (Phoenix). Cinder can download it directly from Discord." }
    $offers = @(Phoenix-Offers)
    if ($Channel -and $script:WrongAnswers -contains $Channel -and -not ($Channel -eq 'stable' -and $offers.Count)) {   # (stable has the release's tested build)
        Fail "Discord's answer for its $Channel channel names a package of another channel. Nothing was changed. Try again later."
    }
    if ($offers.Count -eq 0) { if ($script:Phx) { return }; Fail "Check your connection and try again. If no download appears, Discord may not offer its new app for $($script:OsArch) yet." }
    $labels = @($offers | ForEach-Object { 'Download ' + $_.Label })
    $labels += $(if ($script:Phx) { "Keep Phoenix $($script:PhxVersion)" } else { 'Cancel and install Discord yourself, then rerun this installer' })
    # The default: with -Channel, that channel's latest build; else the pinned build (the one this
    # release was tested with) if Cinder supports it, else the newest build Cinder supports.
    $pinOk = $offers | Where-Object { $_.Pinned -and $_.Supported } | Select-Object -First 1
    $ok = if ($Channel) { $offers | Where-Object { $_.Channel -eq $Channel } | Select-Object -First 1 }
        elseif ($pinOk) { $pinOk }
        else { $offers | Where-Object { $_.Supported } | Sort-Object { [version]$_.Version } -Descending | Select-Object -First 1 }
    # A repair never goes back to an older build of the same channel by itself: the app that is there stays.
    $same = $script:PhxChannel -eq $Channel -or ($Channel -eq 'stable' -and $script:PhxChannel -notin 'ptb', 'canary')
    if ($Repair -and $ok -and $Channel -and $same -and $script:PhxVersion -and [version]$ok.Version -lt [version]$script:PhxVersion) {
        $ok = $null
        if (-not (Supported $script:PhxVersion)) {
            Say "  Cinder $($script:Release) does not support Discord $($script:PhxVersion) yet. It stays, because the other build is older. To go back to it, run this installer without -Yes and choose it."
        }
    }
    if ($Update -and -not $Channel) {
        # -Update moves Cinder's own Phoenix to the pinned build when that is newer (Do-Install
        # calls this only then); never to an untested build.
        $pick = if ($pinOk -and (-not $script:PhxVersion -or [version]$pinOk.Version -gt [version]$script:PhxVersion)) {
            [array]::IndexOf($offers, $pinOk) + 1 } else { $labels.Count }
    } elseif ($Channel -or $script:Detailed -or -not $ok) {
        $def = if ($ok) { [array]::IndexOf($offers, $ok) + 1 } else { $labels.Count }
        $pick = Menu 'Which Phoenix build?' $def $labels
    } else { $pick = [array]::IndexOf($offers, $ok) + 1 }
    if ($pick -eq $labels.Count) {
        if ($script:Phx) { return }
        if (-not ($offers | Where-Object { $_.Supported })) { Fail "Cinder $($script:Release) does not yet support any available version of Discord's new app." }
        Fail "cancelled: Cinder needs Discord's new desktop app"
    }
    # the build Cinder already has: nothing to download
    if ($script:PhxOwned -and $offers[$pick - 1].Version -eq $script:PhxVersion) { Log "Phoenix build: keeping $($script:PhxVersion)"; return }
    Log "Phoenix build: $($offers[$pick - 1].Label)"

    $script:PickPhx = $offers[$pick - 1]
    if (-not $script:PickPhx.Size) { $script:PickPhx.Size = Head-Size $script:PickPhx.Url }
    $script:WantPhoenix = $true
}

# Brotli: .NET's BrotliStream (PowerShell 7), else pwsh, brotli.exe or node, else Cinder.exe from
# the release's zip (Cinder.exe --expand-brotli), which a stock Windows with only Windows PowerShell
# 5.1 needs. Tests: CINDER_TEST_NO_DECODER=1 in a dry run hides all but Cinder.exe.
function Brotli-Decoder {
    if ($DryRun -and $env:CINDER_TEST_NO_DECODER -eq '1') { return @{ how = 'cinder' } }
    if ('System.IO.Compression.BrotliStream' -as [type]) { return @{ how = 'dotnet' } }
    foreach ($n in 'pwsh', 'brotli', 'node') {
        $c = Get-Command $n -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
        if ($c) { return @{ how = $n; exe = $c.Source } }
    }
    return @{ how = 'cinder' }
}

function Expand-Brotli([string]$In, [string]$Out) {
    $d = Brotli-Decoder
    Log "unpack $In with $($d.how)"
    switch ($d.how) {
        'dotnet' {
            $src = [IO.File]::OpenRead($In); $dst = [IO.File]::Create($Out)
            try {
                $br = New-Object System.IO.Compression.BrotliStream($src, [IO.Compression.CompressionMode]::Decompress)
                $buf = New-Object byte[] 1048576; $done = [long]0
                while (($n = $br.Read($buf, 0, $buf.Length)) -gt 0) { $dst.Write($buf, 0, $n); $done += $n; Tick ("unpacked {0}" -f (Human $done)) }
            } finally { $dst.Dispose(); $src.Dispose() }
        }
        'pwsh' {
            $cmd = "`$s=[IO.File]::OpenRead('$In');`$d=[IO.File]::Create('$Out');`$b=New-Object IO.Compression.BrotliStream(`$s,[IO.Compression.CompressionMode]::Decompress);`$b.CopyTo(`$d);`$d.Dispose();`$s.Dispose()"
            Wait-Process-Ticking (Start-Process $d.exe -ArgumentList '-NoProfile', '-Command', $cmd -NoNewWindow -PassThru) 'unpacking (pwsh)' $Out
        }
        'brotli' { Wait-Process-Ticking (Start-Process $d.exe -ArgumentList '-d', '-f', '-o', "`"$Out`"", "`"$In`"" -NoNewWindow -PassThru) 'unpacking (brotli)' $Out }
        'node' {
            $js = "require('fs').createReadStream(process.argv[1]).pipe(require('zlib').createBrotliDecompress()).pipe(require('fs').createWriteStream(process.argv[2]))"
            Wait-Process-Ticking (Start-Process $d.exe -ArgumentList '-e', "`"$js`"", "`"$In`"", "`"$Out`"" -NoNewWindow -PassThru) 'unpacking (node)' $Out
        }
        default {
            if (-not $script:AppZip) {
                throw "Setup needs a Brotli decoder to unpack Discord. Run the installer again or install PowerShell 7 with winget install Microsoft.PowerShell."
            }
            # a windowed app: the exit code says how it went, its message (if any) comes from stderr
            $exe = Join-Path (Stage-App $script:AppZip) 'Cinder.exe'
            $err = Join-Path $script:Work 'expand-brotli.err'
            Log "Cinder.exe --expand-brotli: $exe"
            Wait-Process-Ticking (Start-Process $exe -ArgumentList '--expand-brotli', "`"$In`"", "`"$Out`"" -NoNewWindow -PassThru -RedirectStandardError $err) 'unpacking (Cinder.exe)' $Out $err
        }
    }
}

# -Grow: a file whose size shows how far it got. -ErrFile: the process's stderr, for the message.
function Wait-Process-Ticking($P, [string]$Text, [string]$Grow = '', [string]$ErrFile = '') {
    $null = $P.Handle   # Windows PowerShell only reports ExitCode for a process whose handle was opened
    while (-not $P.HasExited) {
        $t = $Text
        if ($Grow) { try { $f = New-Object IO.FileInfo $Grow; if ($f.Exists) { $t = "$Text, $(Human $f.Length)" } } catch { } }
        Tick $t; Start-Sleep -Milliseconds 100
    }
    $P.WaitForExit()
    if ($P.ExitCode -ne 0) {
        $why = ''
        if ($ErrFile -and (Test-Path -LiteralPath $ErrFile)) { $why = ((Get-Content -LiteralPath $ErrFile -Raw -ErrorAction SilentlyContinue) -as [string]) }
        if ($why) { $why = ': ' + $why.Trim() }
        throw "$Text failed (exit $($P.ExitCode))$why"
    }
}

# The release's Cinder zip unpacked once into the temp folder: Cinder.exe for unpacking Phoenix,
# then the files Put-App installs.
function Stage-App([string]$Zip) {
    $stage = Join-Path $script:Work 'app'
    if ($script:AppStage -ne $stage) {
        if (Test-Path -LiteralPath $stage) { Remove-Item -LiteralPath $stage -Recurse -Force }
        Add-Type -AssemblyName System.IO.Compression.FileSystem
        [IO.Compression.ZipFile]::ExtractToDirectory($Zip, $stage)
        if (-not (Test-Path -LiteralPath (Join-Path $stage 'Cinder.exe'))) { throw 'The download is missing Cinder.exe. Run the installer again.' }
        $script:AppStage = $stage
    }
    return $stage
}

# Discord's .distro: a brotli-compressed tar; the app is under files/. Unpacked beside its target
# as phoenix-<version>, then moved in. Only into a folder Cinder made (.cinder-phoenix).
function Install-Phoenix([string]$Package) {
    $o = $script:PickPhx
    $tar = Join-Path $script:Work 'phoenix.tar'
    Expand-Brotli $Package $tar
    $un = Join-Path $script:Work 'phoenix-unpacked'
    New-Item -ItemType Directory -Force -Path $un | Out-Null
    $tarExe = Join-Path $env:SystemRoot 'System32\tar.exe'
    if (-not (Test-Path -LiteralPath $tarExe)) { $tarExe = 'tar' }
    Wait-Process-Ticking (Start-Process $tarExe -ArgumentList '-x', '-f', "`"$tar`"", '-C', "`"$un`"", '--strip-components=1', 'files' -NoNewWindow -PassThru) 'unpacking (tar)'
    if (-not (Test-Path -LiteralPath (Join-Path $un (App-Exe $un)))) { throw "The Discord download is missing $(App-Exe $un). Run the installer again." }
    $target = if ($Dir) { $Dir } elseif ($script:PhxOwned) { $script:PhxOwned } else { $script:OwnedDefault }
    if ((Test-Path -LiteralPath $target) -and -not (Test-Path -LiteralPath (Join-Path $target '.cinder-phoenix')) -and
        (Get-ChildItem -LiteralPath $target -Force | Select-Object -First 1)) {
        throw "$target contains other files. Setup left them untouched. Use -Dir to choose an empty folder."
    }
    $dest = Join-Path $target "phoenix-$($o.Version)"
    Act "create $target and move the unpacked Phoenix to $dest" {
        New-Item -ItemType Directory -Force -Path $target | Out-Null
        if (Test-Path -LiteralPath $dest) { Remove-Item -LiteralPath $dest -Recurse -Force }
        Move-Item -LiteralPath $un $dest
        [IO.File]::WriteAllText((Join-Path $target '.cinder-phoenix'), "$($o.Version)`n$($o.Channel)`n")
    }
    Act "point $target\install-state\phoenix.toml at $($o.Version)" {
        New-Item -ItemType Directory -Force -Path (Join-Path $target 'install-state') | Out-Null
        Set-Content -LiteralPath (Join-Path $target 'install-state\phoenix.toml') -Value "next = `"$($o.Version)`"" -Encoding ASCII
        # older builds this script installed (Cinder's launcher keeps its own copies)
        foreach ($b in Phoenix-Builds $target) { if ($b.Version -ne $o.Version) { Remove-Item -LiteralPath (Join-Path $target $b.Name) -Recurse -Force -ErrorAction SilentlyContinue } }
    }
    $script:Phx = $target; $script:PhxOwned = $target; $script:PhxVersion = $o.Version; $script:PhxChannel = $o.Channel
}

# ===================================================================== install

function Show-Facts {
    Detail-Section 'This system'
    Fact 'System' "Windows $([Environment]::OSVersion.Version) ($($script:OsArch); arch from $($script:ArchHow))"
    Fact 'PowerShell' "$($PSVersionTable.PSVersion)"
    if ($script:Phx) {
        $ch = if ($script:PhxChannel) { " ($($script:PhxChannel))" } else { '' }
        Fact 'Discord Phoenix' "$($script:PhxVersion)$ch"
        Fact '  where' "$(Short $script:Phx) ($($script:PhxHow))"
    } else { Fact 'Discord Phoenix' 'not found' 'Yellow' }
    $m = if ($script:Record['mode']) { " ($($script:Record['mode']))" } else { '' }
    $other = if ($script:InstalledVersion -and -not $script:Record['version']) { ' (not installed by this script)' } else { '' }
    Fact 'Cinder' $(if ($script:InstalledVersion) { "$($script:InstalledVersion)$other$m" } else { 'not installed' })
    if ($script:LCfg['paused']) { Fact '  paused for' "Discord $($script:LCfg['paused']) (no Cinder release supports it yet)" 'Yellow' }
    if ($script:Release) { Fact 'Release' "$($script:ReleaseBuild) from $CinderBaseUrl" }
    if ($script:Release -and $CinderBaseUrl -ne $CinderDefaultBase) { Fact '  source' 'CINDER_BASE_URL, for this run only (not saved)' }
    Fact 'Install folder' (Short $script:CinderHome)
    if ($DryRun) { Fact 'Dry run' 'nothing on this system changes' 'Yellow' }
}

function Do-Install {
    Banner 'installer - windows'
    Load-Manifest
    if (Older-Release) {
        $said = "Cinder $($script:InstalledVersion) is installed. The download server offers an older one ($($script:Release))"
        if ($Update) { Section 'Up to date'; Say "  $said, so nothing changes."; return }
        Fail "$said. Nothing was changed. To go back to the older one, uninstall Cinder first (your settings stay), then install it."
    }
    Find-Phoenix
    Show-Facts
    if ($script:Man.missing -contains $script:OsArch) {
        Section 'Not available yet'
        Say "  Cinder $($script:Release) is not available for $($script:OsArch) yet."
        if ($script:Arch -eq 'aarch64') { Say '  This release requires an x64 PC.' }
        throw [System.OperationCanceledException]::new('not available')
    }
    $app = Asset 'app'; $rt = Asset 'runtime'
    if (-not $app -or -not $rt) { Fail "the manifest lists no Cinder.exe/vpcore.dll for $($script:OsArch)" }
    $self = $script:Man.files | Where-Object { $_.role -eq 'script' -and $_.name -eq 'install.ps1' } | Select-Object -First 1
    if (-not $self) { Fail 'the manifest lists no install.ps1' }

    $pinned = $null
    $d = $script:Man.discord.PSObject.Properties[$script:OsArch]
    if ($d -and $d.Value.pin) { $pinned = $d.Value.pin }
    $pinnedNewer = $script:PhxOwned -and $pinned -and ([version]$pinned -gt [version]$script:PhxVersion)
    if ($Update -and $script:Record['version'] -and $script:InstalledVersion -eq $script:ReleaseBuild -and -not $pinnedNewer) {
        Section 'Up to date'; Say "  Cinder $($script:ReleaseBuild) is installed."; return
    }

    # ---- questions first: none by default (the one is "Install Cinder?" below)
    $script:WantPhoenix = $false
    # A Phoenix that is there stays: only -Update (to the pinned build, when it is newer than Cinder's
    # own) or -Channel downloads another one. -Repair and plain re-runs never replace it.

    # (A PTB/canary Cinder's -Channel names its channel: it downloads only without Discord's own.)
    if (-not $script:Phx -or ($Channel -and $script:Side -eq 'stable') -or ($Update -and $pinnedNewer)) { Choose-Phoenix }

    $mode = $Mode
    if ($script:Side -ne 'stable') { $mode = 'Alongside' }   # Discord's shortcuts and discord:// stay stable's
    if (-not $mode) {
        $prev = $script:Record['mode']
        if ($script:Detailed -and -not ($Update -or $Repair -or $Yes)) {
            $def = if ($prev -eq 'Alongside') { 2 } else { 1 }
            $c = Menu 'Open Cinder when you open Discord?' $def @(
                'Yes (recommended)',
                'No, keep Cinder separate and leave Discord unchanged')
            $mode = @('Replace', 'Alongside')[$c - 1]
        } elseif ($prev) { $mode = $prev }
        else { $mode = 'Replace' }
    }
    $script:ModeNow = $mode
    # -Gate, else the last choice (install.json, or launcher.json alone after CinderInstaller.exe),
    # else Open (where it does nothing, it changes nothing)
    $named = [bool]$Gate   # ($gate below is the same name to PowerShell)
    $gate = $Gate
    if (-not $named) {
        $gate = if ($script:Record['gate']) { $script:Record['gate'] }
            elseif ($script:LCfg['app_access'] -is [bool] -and -not $script:LCfg['app_access']) { 'Leave' }
            else { 'Open' }
    }
    # Whether Cinder can get past Discord's "No Access" screen on the Phoenix it will run (compat's gate):
    # $true, $false, or $null when only the patcher can tell (Patch-Source says it afterwards)
    $v = if ($script:WantPhoenix) { $script:PickPhx.Version } else { $script:PhxVersion }
    $gateWorks = (Compat $v).gate
    $desk = [bool]$Desktop -or [bool]$script:Record['desktop']
    $fresh = -not $Update -and -not $Repair
    # Replace takes over the Discord shortcuts there are (Set-EntryPoints): those that start Discord
    # now, or the ones the last install took over that are still there (they are put back first,
    # then taken over again). With none, opening Discord does not open Cinder.
    $takes = $mode -eq 'Replace' -and (@(Discord-Shortcuts).Count -gt 0 -or
        @($script:Record['takeover'] | Where-Object { $_ -and $_.kind -eq 'shortcut' -and $_.path -and (Test-Path -LiteralPath $_.path) }).Count -gt 0)
    # The regular Discord: its shortcuts, or its install in %LOCALAPPDATA%\Discord
    $regular = @(Discord-Shortcuts).Count -gt 0 -or (Test-Path -LiteralPath (Join-Path $script:DiscordDir 'Update.exe')) -or
        (Test-Path -LiteralPath (Join-Path $script:DiscordDir $script:AppExe))
    if ($fresh) {
        Gate-Note $mode $takes $regular $gateWorks
        # not asked where the answer changes nothing on this version of Discord
        if ($gateWorks -ne $false -and -not $named -and -not $Yes) {
            if ($null -eq $gateWorks) { Say-Para "Cinder can't tell yet if it can change that on this version of Discord. It says so when it's done." }
            $c = Menu 'If Discord shows "No Access", should Cinder let you in?' $(if ($gate -eq 'Leave') { 2 } else { 1 }) @(
                'Yes', 'No, leave that page as it is')
            $gate = @('Open', 'Leave')[$c - 1]
        } elseif ($gateWorks -ne $false -and $gate -eq 'Leave') { Say-Para 'Cinder leaves the "No Access" page as it is, as you chose.' }
    }
    $script:GateNow = $gate
    $script:GateMaybe = $gateWorks -ne $false
    Log "mode: $mode; gate: $gate; gate patch for $v`: $(if ($null -eq $gateWorks) { 'unknown' } else { $gateWorks })"

    # ---- the plan
    $script:Steps.Clear()
    # The Cinder zip comes before Phoenix is unpacked: its Cinder.exe unpacks Discord's package where
    # nothing else on the system can (Windows PowerShell 5.1 without pwsh, brotli or node).
    if ($script:WantPhoenix) { $sPdl = Step "Download Discord's new app from Discord" }
    $sApp = Step "Download Cinder $($script:Release)"
    if ($script:WantPhoenix) { $sPin = Step "Set up Discord's new app" }
    $sClose = Step 'Close Discord if it is running with Cinder'
    $sRt = Step 'Download the Cinder runtime'
    $sSelf = Step "Download Cinder's updater"
    $sPut = Step 'Install Cinder'
    $sLnk = Step $(if ($takes) { 'Make Discord open with Cinder' } else { 'Add Cinder to the Start Menu' })
    $sReg = Step 'Finish setting up'
    $sBuild = Step 'Get Cinder ready for your Discord (about 2 minutes)'
    if ($script:Detailed -and -not $Yes -and $fresh) {
        Section 'Plan'
        foreach ($s in $script:Steps) { Say "  $($G.dot) $($s.title)" }
        Say "  $($G.dot) Mode: $mode"
    }
    if ($fresh) {
        Plain-Plan $mode $takes
        if (-not $Yes -and -not (Confirm 'Install Cinder?')) { Fail 'cancelled' }
    } elseif ($script:WantPhoenix) {
        # -Repair or -Update with no Phoenix there (or a newer pinned one): say so before the download
        $size = if ($script:PickPhx.Size) { " ($(Human $script:PickPhx.Size))" } else { '' }
        Say ''; Say "  Cinder will download Discord's new desktop app from Discord$size first."
    }

    Dry-Downloads @($app, $rt, $self)
    Draw-Plan 'Installing'
    $pkg = Join-Path $script:Work 'phoenix.distro'
    if ($script:WantPhoenix) { Download-Step $sPdl $script:PickPhx.Url $pkg $script:PickPhx.Size $script:PickPhx.Sha }
    $zip = Join-Path $script:Work $app.name
    Download-Step $sApp (Join-Url $app.url) $zip $app.size $app.sha256
    $script:AppZip = $zip
    if ($script:WantPhoenix) { Run-Step $sPin { Install-Phoenix $pkg } }
    Run-Step $sClose { Close-Cinder }
    $dll = Join-Path $script:Work $rt.name
    Download-Step $sRt (Join-Url $rt.url) $dll $rt.size $rt.sha256
    $ps1 = Join-Path $script:Work 'install.ps1'
    Download-Step $sSelf (Join-Url $self.url) $ps1 $self.size $self.sha256
    Run-Step $sPut { Put-App $zip $dll $ps1 }
    Run-Step $sLnk { Set-EntryPoints $mode $desk }
    Run-Step $sReg { Register-Cinder $mode $gate $desk }
    Run-Step $sBuild { First-Build }
    End-Plan
    $how = Patch-Source
    foreach ($line in $how) { Say $line }
    $dr = if ($DryRun) { ' (dry run: nothing changed)' } else { '' }
    $sub = if ($script:Side -ne 'stable') { "\$($script:Side)" } else { '' }
    $update = 'powershell -ExecutionPolicy Bypass -File "$env:LOCALAPPDATA\Cinder' + $sub + '\install.ps1" -Update'
    Section 'Done'
    # What this run took over (not what it planned): the box says how Cinder opens now.
    $tookLnk = @($script:Takeover | Where-Object { $_.kind -eq 'shortcut' }).Count -gt 0
    if ($script:Detailed) {
        $start = if ($tookLnk) { 'Discord (Start Menu, taskbar, discord:// links) or "Cinder"' }
            elseif ($mode -eq 'Replace') { '"Cinder" in the Start Menu, or discord:// links' }
            else { "`"$($script:LnkName)`" in the Start Menu" }
        Box @(
            "Cinder $($script:ReleaseBuild) installed$dr",
            "Mode:       $mode",
            "Phoenix:    $($script:PhxVersion) in $(Short $script:Phx)",
            "Where:      $(Short $script:AppDir)",
            "Start:      $start",
            "Update:     $update",
            "Uninstall:  Settings > Apps > Installed apps > $($script:LnkName), or the same with -Uninstall$(if ($script:Side -ne 'stable') { " -Channel $($script:Side)" })")
        return
    }
    $lines = @("Cinder $($script:Release) is ready$dr")

    $lines += $(if ($tookLnk) { 'Open Discord from the Start Menu or the taskbar, as always.' } else { "Open `"$($script:LnkName)`" from the Start Menu." })
    if ($fresh -and $script:WantPhoenix) { $lines += "Log in once in Discord's new app to finish setup." }
    $lines += "To update: $update"
    $lines += "To remove: Settings > Apps > Installed apps > $($script:LnkName)"
    $lines += "(Windows 10: Settings > Apps > Apps & features > $($script:LnkName))"

    Box $lines
}

# Discord's access gate, said before anything is installed: Discord opens its new desktop app
# (Phoenix) to some accounts only. Shown for every new install, also with a Phoenix the user
# already has: an official build that was never logged in to is just as gated.
function Gate-Note([string]$Mode, [bool]$Takes, [bool]$Regular, $GateWorks) {
    Section 'Good to know'
    # "can't change that" only where it is true: on a build where the launcher's app-access patch
    # works (compat gate: true) the note says nothing about it: Do-Install asks.
    $t = "Cinder needs Discord's new desktop app. Only some accounts have access. " +
        "If yours isn't one of them yet, Discord shows `"No Access`" after you log in." +
        $(if ($GateWorks -eq $false) { " On this version of Discord, Cinder can't change that." } else { '' })
    # The regular Discord, only when there is one. Replace points its shortcuts (when there are
    # any) and discord:// links at Cinder until Cinder is uninstalled.
    if ($Regular) {
        $t += $(if ($Takes) { ' Your regular Discord stays installed, and uninstalling Cinder gives it its shortcuts and links back.' }
            elseif ($Mode -eq 'Replace') { ' Your regular Discord stays installed. Discord links (discord://) open Cinder until you uninstall Cinder.' }
            else { ' Your regular Discord keeps working either way.' })
    }
    Say-Para $t
    Say-Para "Client mods are against Discord's Terms of Service and can put your account at risk."
}

# TEXT as lines of at most 92 characters, indented by two spaces.
function Say-Para([string]$Text) {
    $line = ''
    foreach ($w in ($Text -split ' ')) {
        if ($line -and ($line.Length + 1 + $w.Length) -gt 90) { Say "  $line"; $line = $w }
        elseif ($line) { $line += ' ' + $w } else { $line = $w }
    }
    if ($line) { Say "  $line" }
}

# What a dry run downloads (these files of Cinder's, and Discord's app when this run needs it), said
# before it starts.
function Dry-Downloads([object[]]$Files, [bool]$Phoenix = [bool]$script:WantPhoenix) {
    if (-not $DryRun) { return }
    $what = @()
    $n = 0; foreach ($f in $Files) { if ($f) { $n += [long]$f.size } }
    if ($n) { $what += "Cinder ($(Human $n))" }
    if ($Phoenix) { $what += "Discord's app ($(if ($script:PickPhx.Size) { Human $script:PickPhx.Size } else { 'size unknown' }))" }
    Say ''
    Say "  Dry run: this downloads $($what -join ' and ') into a temporary folder,"
    Say '  checks it and deletes it again. Nothing else on this system changes.'
}

# What will happen, in a few plain lines, before the one question.
function Plain-Plan([string]$Mode, [bool]$Takes) {
    Section 'Cinder will'
    if ($script:WantPhoenix) {
        $size = if ($script:PickPhx.Size) { " ($(Human $script:PickPhx.Size))" } else { '' }
        Say "  $($G.dot) download Discord's new desktop app from Discord$size"
    }
    if ($Takes) { Say "  $($G.dot) open whenever you open Discord or a Discord link" }
    elseif ($Mode -eq 'Replace') { Say "  $($G.dot) be in your Start Menu as `"Cinder`", and open Discord links" }
    else { Say "  $($G.dot) be its own app in your Start Menu and leave Discord unchanged" }
    Say "  $($G.dot) run in the background when you sign in to handle Discord updates"
    if ($script:WantPhoenix) { Say "  $($G.dot) ask you to log in to Discord once, in the new app" }
}

# Discord processes started from Cinder\builds, and the watcher (Cinder\app\Cinder.exe).
function Cinder-Processes {
    $builds = $script:BuildsDir + '\'; $exe = Join-Path $script:AppDir 'Cinder.exe'
    $out = @()
    foreach ($p in Get-Process -Name Discord, DiscordPTB, DiscordCanary, Cinder -ErrorAction SilentlyContinue) {
        $path = $null; try { $path = $p.Path } catch { }
        if (-not $path) { continue }
        if ($path.StartsWith($builds, [StringComparison]::OrdinalIgnoreCase) -or $path -ieq $exe -or $path.StartsWith((Join-Path $script:CinderHome 'updates\'), [StringComparison]::OrdinalIgnoreCase)) { $out += $p }
    }
    return $out
}

function Close-Cinder {
    $ps = @(Cinder-Processes)
    if ($TestHome) { $ps = @() }
    if ($ps.Count -eq 0) { 'nothing running'; return }
    Act "stop $($ps.Count) process(es): $(($ps | ForEach-Object { "$($_.Name) $($_.Id)" }) -join ', ')" {
        foreach ($p in $ps) { try { $p.Kill(); [void]$p.WaitForExit(5000) } catch { } }
    }
}

# app.new, swapped in at the end (a failure leaves the installed Cinder working), like CinderInstaller.
function Put-App([string]$Zip, [string]$Dll, [string]$Ps1) {
    $new = $script:AppDir + '.new'; $old = $script:AppDir + '.old'
    $stage = Stage-App $Zip
    Copy-Item -LiteralPath $Dll (Join-Path $stage 'vpcore.dll')
    [IO.File]::WriteAllText((Join-Path $stage 'version.txt'), $script:ReleaseBuild)
    Act "copy the new files to $new, move $($script:AppDir) aside, move $new into place" {
        if (Test-Path -LiteralPath $new) { Remove-Item -LiteralPath $new -Recurse -Force }
        New-Item -ItemType Directory -Force -Path $script:CinderHome | Out-Null
        Copy-Item -LiteralPath $stage $new -Recurse
        if (Test-Path -LiteralPath $old) { Remove-Item -LiteralPath $old -Recurse -Force }
        if (Test-Path -LiteralPath $script:AppDir) { Move-Item -LiteralPath $script:AppDir $old }
        try { Move-Item -LiteralPath $new $script:AppDir }
        catch { if (Test-Path -LiteralPath $old) { Move-Item -LiteralPath $old $script:AppDir }; throw }
        Remove-Item -LiteralPath $old -Recurse -Force -ErrorAction SilentlyContinue
        foreach ($f in "$($script:AppDir).prev", (Join-Path $script:CinderHome 'update.json')) { Remove-Item -LiteralPath $f -Recurse -Force -ErrorAction SilentlyContinue }   # a fresh app: no self-update state to roll back
    }
    Act "save this installer as $($script:CinderHome)\install.ps1" { Copy-Item -LiteralPath $Ps1 (Join-Path $script:CinderHome 'install.ps1') -Force }
}

function New-Shortcut([string]$Lnk, [string]$Target, [string]$LnkArgs, [string]$WorkDir, [string]$Desc, [string]$Icon) {
    Act "shortcut $Lnk -> $Target $LnkArgs" {
        New-Item -ItemType Directory -Force -Path (Split-Path $Lnk) | Out-Null
        $s = (New-Object -ComObject WScript.Shell).CreateShortcut($Lnk)
        $s.TargetPath = $Target; $s.Arguments = $LnkArgs; $s.WorkingDirectory = $WorkDir; $s.Description = $Desc
        $s.IconLocation = $(if ($Icon) { $Icon } else { "$Target,0" })
        $s.Save()
    } $Lnk
}

function Read-Shortcut([string]$Lnk) {
    try { $s = (New-Object -ComObject WScript.Shell).CreateShortcut($Lnk); return @{ target = $s.TargetPath; args = $s.Arguments; icon = $s.IconLocation } }
    catch { return $null }
}

# Discord's entry points a Replace install takes over: shortcuts called Discord that start stock
# Discord (its Electron host or a Phoenix), and the discord:// handler.
function Discord-Shortcuts {
    if ($script:Side -ne 'stable') { return @() }   # a PTB/canary Cinder takes over nothing
    $dirs = @($script:ProgramsDir, (Join-Path $script:ProgramsDir 'Discord Inc'), $script:DesktopDir, $script:TaskbarDir)
    $stock = @($script:DiscordDir + '\')
    if ($script:PhxOwned) { $stock += $script:PhxOwned + '\' }
    $out = @()
    foreach ($d in $dirs) {
        $l = Join-Path $d 'Discord.lnk'
        if (-not (Test-Path -LiteralPath $l)) { continue }
        $s = Read-Shortcut $l
        if (-not $s) { continue }
        foreach ($p in $stock) { if ($s.target.StartsWith($p, [StringComparison]::OrdinalIgnoreCase)) { $out += @{ path = $l; info = $s }; break } }
    }
    return $out
}

function Set-EntryPoints([string]$Mode, [bool]$Desk) {
    $exe = Join-Path $script:AppDir 'Cinder.exe'
    # Switching or repairing: what the last install took over goes back first.
    Restore-EntryPoints
    Save-ProtoBefore
    $script:Takeover = @()
    Save-Takeover
    New-Shortcut (Join-Path $script:ProgramsDir "$($script:LnkName).lnk") $exe '' $script:AppDir "Discord$($script:SideName) with Cinder" $null
    $dl = Join-Path $script:DesktopDir "$($script:LnkName).lnk"
    if ($Desk) { New-Shortcut $dl $exe '' $script:AppDir "Discord$($script:SideName) with Cinder" $null }
    elseif (Test-Path -LiteralPath $dl) { Act "remove $dl" { Remove-Item -LiteralPath $dl -Force } }
    $gl = Join-Path $script:ProgramsDir "$($script:LnkName) (access gate only).lnk"
    if ($script:GateNow -eq 'Open') { New-Shortcut $gl $exe '--gate-only' $script:AppDir 'Discord with only its access gate opened (no plugins)' $null }
    elseif (Test-Path -LiteralPath $gl) { Act "remove $gl" { Remove-Item -LiteralPath $gl -Force } }
    if ($Mode -ne 'Replace') { 'alongside: Discord''s own shortcuts and links stay as they are'; return }
    $bk = Join-Path $script:CinderHome 'takeover'
    $n = 0
    foreach ($s in @(Discord-Shortcuts)) {
        $n++
        $backup = Join-Path $bk "shortcut-$n.lnk"
        Act "back up $($s.path) to $backup" { New-Item -ItemType Directory -Force -Path $bk | Out-Null; Copy-Item -LiteralPath $s.path $backup -Force }
        $icon = if ($s.info.icon -and $s.info.icon -notmatch '^,') { $s.info.icon } else { "$($s.info.target),0" }
        $script:Takeover += @{ kind = 'shortcut'; path = $s.path; backup = $backup }
        Save-Takeover
        New-Shortcut $s.path $exe '' $script:AppDir 'Discord with Cinder' $icon
    }
    $before = Proto-Now
    $cmd = "`"$exe`" -- --url -- `"%1`""   # after the first --, Cinder.exe passes everything to Discord
    $icon = "`"$exe`",0"
    $created = -not $before.existed
    # old/created: what install.ps1 before 0.13.3 read back
    $script:Takeover += @{ kind = 'protocol'; key = $script:ProtoKey; old = $before.command; created = $created; value = $cmd; icon = $icon }
    Save-Takeover
    Act "set $($script:ProtoKey) to $cmd and its icon to $icon (was: $($before.command))" {
        if ($created) { New-Item -Path $script:ProtoRoot -Force | Out-Null
            Set-ItemProperty -LiteralPath $script:ProtoRoot -Name '(default)' -Value 'URL:discord'
            Set-ItemProperty -LiteralPath $script:ProtoRoot -Name 'URL Protocol' -Value '' }
        New-Item -Path $script:ProtoKey -Force | Out-Null
        Set-ItemProperty -LiteralPath $script:ProtoKey -Name '(default)' -Value $cmd
        New-Item -Path $script:ProtoIcon -Force | Out-Null
        Set-ItemProperty -LiteralPath $script:ProtoIcon -Name '(default)' -Value $icon
    }
    "took over $n shortcut(s) and discord://"
}

# install.json gets each takeover (and protocol_before) before the change is made, so a run that
# stops halfway (a failed step, a closed window) still leaves a record -Repair and -Uninstall can put
# back from. That is safe for an item recorded but never changed: each one is put back only while it
# points at Cinder. Register-Cinder writes the whole record at the end.
function Save-Takeover {
    $script:Record['takeover'] = @($script:Takeover)
    # and what -Repair and -Uninstall need with them: the mode, the gate, the Phoenix Cinder downloaded
    if ($script:ModeNow) { $script:Record['mode'] = $script:ModeNow }
    if ($script:GateNow) { $script:Record['gate'] = $script:GateNow }
    if ($script:PhxOwned) { $script:Record['phoenix_owned'] = $script:PhxOwned }
    Save-Json $script:RecordPath $script:Record
}


# Puts back what install.json says was taken over, each only while it still points at Cinder
# (Discord may have rewritten it since; then Discord's version stays).
function Restore-EntryPoints {
    Restore-Protocol
    $list = $script:Record['takeover']
    if (-not $list) { return }
    $exe = Join-Path $script:AppDir 'Cinder.exe'
    foreach ($t in $list) {
        if ($t.kind -eq 'shortcut') {
            $now = Read-Shortcut $t.path
            if ($now -and $now.target -ine $exe -and -not $DryRun) { "left $($t.path): it no longer points at Cinder"; continue }
            if (Test-Path -LiteralPath $t.backup) { Act "restore $($t.path) from $($t.backup)" { Copy-Item -LiteralPath $t.backup $t.path -Force; Remove-Item -LiteralPath $t.backup -Force } }
        }
    }
    $script:Record['takeover'] = @()
}

# discord:// as it is now: @{ command; icon; existed }.
function Proto-Now {
    $c = Get-RegValue $script:ProtoKey '(default)'
    return @{ command = $c; icon = (Get-RegValue $script:ProtoIcon '(default)')
        existed = ($null -ne $c -or $null -ne (Get-RegValue $script:ProtoRoot 'URL Protocol')) }
}

function Into-Cinder([string]$Value) {
    return [bool]($Value -and $Value.IndexOf($script:CinderHome, [StringComparison]::OrdinalIgnoreCase) -ge 0)
}

# discord:// as it was before Cinder, kept in install.json (protocol_before) from the first install
# on, in either mode: Cinder's own build is a Discord.exe, and Discord registers discord:// (command
# and icon) to whatever Discord.exe starts, so even an Alongside install leaves it pointing into
# Cinder\builds. Not recorded while it already points into Cinder (then nothing is known).
function Save-ProtoBefore {
    if ($script:Record['protocol_before']) { return }
    $n = Proto-Now
    if ((Into-Cinder $n.command) -or (Into-Cinder $n.icon)) { return }
    $script:Record['protocol_before'] = $n
}

function Proto-Before {
    $b = $script:Record['protocol_before']
    if ($b) { if ($b -is [hashtable]) { return $b }; return To-Hash $b }
    # an install.json from before protocol_before: the takeover entry knew the command
    foreach ($t in @($script:Record['takeover'])) {
        if ($t -and $t.kind -eq 'protocol') { return @{ command = $t.old; icon = $null; existed = -not $t.created } }
    }
    return $null
}

# discord:// back to what it was before Cinder, wherever it points into Cinder's folder now: the
# handler a Replace install set, or the one Discord's exe registered from Cinder\builds. A value
# anything else wrote since (Discord's own install) stays.
function Restore-Protocol {
    $n = Proto-Now
    $cmdOurs = Into-Cinder $n.command; $iconOurs = Into-Cinder $n.icon
    if (-not $cmdOurs -and -not $iconOurs) { return }
    $b = Proto-Before
    if (-not $b -or -not $b.existed) {
        Act "remove the discord:// handler (it points into $(Short $script:CinderHome); there was none before Cinder)" {
            Remove-Item -LiteralPath $script:ProtoRoot -Recurse -Force }
        return
    }
    if ($cmdOurs) {
        if ($null -ne $b.command) { Act "restore discord:// to $($b.command)" { Set-ItemProperty -LiteralPath $script:ProtoKey -Name '(default)' -Value $b.command } }
        else { Act "remove the discord:// command (it points into $(Short $script:CinderHome))" { Remove-Item -LiteralPath (Split-Path $script:ProtoKey) -Recurse -Force } }
    }
    if ($iconOurs) {
        if ($null -ne $b.icon) { Act "restore the discord:// icon to $($b.icon)" { Set-ItemProperty -LiteralPath $script:ProtoIcon -Name '(default)' -Value $b.icon } }
        else { Act "remove the discord:// icon (it points into $(Short $script:CinderHome))" { Remove-Item -LiteralPath $script:ProtoIcon -Recurse -Force } }
    }
}

function Register-Cinder([string]$Mode, [string]$Gate, [bool]$Desk) {
    $exe = Join-Path $script:AppDir 'Cinder.exe'
    $ps = Join-Path $script:CinderHome 'install.ps1'
    $un = "powershell.exe -NoProfile -ExecutionPolicy Bypass -File `"$ps`" -Uninstall" + $(if ($script:Side -ne 'stable') { " -Channel $($script:Side)" })
    Act "Apps & Features entry $($script:UninstallKey) (UninstallString: $un)" {
        New-Item -Path $script:UninstallKey -Force | Out-Null
        $k = $script:UninstallKey
        Set-ItemProperty -LiteralPath $k -Name DisplayName -Value $script:LnkName
        Set-ItemProperty -LiteralPath $k -Name DisplayVersion -Value $script:ReleaseBuild
        Set-ItemProperty -LiteralPath $k -Name Publisher -Value 'Cinder'
        Set-ItemProperty -LiteralPath $k -Name DisplayIcon -Value $exe
        Set-ItemProperty -LiteralPath $k -Name InstallLocation -Value $script:AppDir
        Set-ItemProperty -LiteralPath $k -Name UninstallString -Value $un
        New-ItemProperty -LiteralPath $k -Name NoModify -Value 1 -PropertyType DWord -Force | Out-Null
        New-ItemProperty -LiteralPath $k -Name NoRepair -Value 1 -PropertyType DWord -Force | Out-Null
    }
    $cfg = $script:LCfg
    # the launcher's Phoenix: Discord's own folder is its default; anything else is written down
    if ($script:Phx -and $script:Phx -ine $script:DiscordDir) { $cfg['source'] = $script:Phx } else { $cfg.Remove('source') }
    $cfg['app_access'] = ($Gate -eq 'Open')
    $cfg['check_update'] = $ps
    $cfg.Remove('paused'); $cfg.Remove('pin')
    # Replace: the watcher puts discord:// back when Discord re-registers it to Cinder's build
    $p = @($script:Takeover | Where-Object { $_.kind -eq 'protocol' }) | Select-Object -First 1
    if ($p) { $cfg['url_handler'] = $p.value; $cfg['url_icon'] = $p.icon } else { $cfg.Remove('url_handler'); $cfg.Remove('url_icon') }
    Save-Json $script:LauncherCfg $cfg
    $rec = @{ version = $script:ReleaseBuild; mode = $Mode; gate = $Gate; desktop = $Desk; base_url = (Saved-Base)
        phoenix = $script:Phx; phoenix_owned = $script:PhxOwned; channel = $script:PhxChannel
        discord_build = $script:PhxVersion; takeover = @($script:Takeover); protocol_before = $script:Record['protocol_before']
        installed = (Get-Date -Format s) }
    Save-Json $script:RecordPath $rec
    Act "sign-in watcher: $($script:RunKey)\$($script:LnkName) = `"$exe`" --watch" {
        Set-ItemProperty -LiteralPath $script:RunKey -Name $script:LnkName -Value "`"$exe`" --watch"
    }
}

# Cinder.exe --build-only, with the launcher's own progress (progress.txt: "<pct>\t<text>").
function First-Build {
    $exe = Join-Path $script:AppDir 'Cinder.exe'
    $prog = Join-Path $script:CinderHome 'progress.txt'
    if ($DryRun) {
        Log "would run: `"$exe`" --build-only (and show its progress.txt and progress-detail.txt)"
        Log "would start the watcher: `"$exe`" --watch"
        Replay-Scan
        return
    }
    Remove-Item -LiteralPath $prog -Force -ErrorAction SilentlyContinue
    Scan-Begin (Join-Path $script:CinderHome 'progress-detail.txt')
    $p = Start-Process $exe -ArgumentList '--build-only' -WorkingDirectory $script:AppDir -WindowStyle Hidden -PassThru
    $null = $p.Handle   # Windows PowerShell only reports ExitCode for a process whose handle was opened
    $sw = [Diagnostics.Stopwatch]::StartNew()
    while (-not $p.HasExited -and $sw.Elapsed.TotalMinutes -lt 15) {
        $t = $null
        try { $t = [IO.File]::ReadAllText($prog) } catch { }
        if ($t -and $t.Contains("`t")) { $pc, $tx = $t.Split("`t", 2); Tick ("{0}  {1}%" -f $tx, $pc) } else { Tick 'preparing Cinder for Discord' }
        Scan-Poll
        Start-Sleep -Milliseconds 100
    }
    $p.WaitForExit()
    Scan-End
    Start-Process $exe -ArgumentList '--watch' -WorkingDirectory $script:AppDir -WindowStyle Hidden | Out-Null
    if ($p.ExitCode -ne 0) { throw "Cinder is installed, but setup for this version of Discord failed. See $($script:CinderHome)\launcher.log" }
}

# How the first build patched Discord (docs/patch-maps.md): with a signed patch map (CINDER_MAP_URL,
# the release's maps folder, or the hosted maps at cinder.inimi.dev) when one matches this exact
# build, else the local scan (experimental). And, where it wasn't said before, that this Discord's
# "No Access" page can't be changed: the patcher's own answer (build.json's gate_open).
function Patch-Source {
    if ($DryRun) {
        $m = if ($env:CINDER_MAP_URL) { "the patch map at $($env:CINDER_MAP_URL)" } else { "a signed patch map from the release's maps folder or cinder.inimi.dev/maps" }
        Log "would build with $m if it is signed and matches this Discord build, else with the local scan (experimental)"
        return $null
    }
    try {
        $b = Get-ChildItem -LiteralPath $script:BuildsDir -Directory -Filter 'phoenix-*' -ErrorAction Stop |
            Sort-Object LastWriteTime -Descending | Select-Object -First 1
        $info = Get-Content -LiteralPath (Join-Path $b.FullName 'build.json') -Raw | ConvertFrom-Json
    } catch { return $null }
    if (-not $info.PSObject.Properties['status'] -or $info.status -ne 'ok') { return $null }
    if ($script:GateNow -eq 'Open' -and $script:GateMaybe -and $info.PSObject.Properties['gate_open'] -and -not $info.gate_open) {
        '  If you see "No Access": Cinder can''t change that on this version of Discord.'
    }
    $pm = $info.PSObject.Properties['patch_map']
    if ($pm -and $pm.Value) { return "  Cinder used the signed patch map for this Discord build ($($pm.Value.status))." }
    return '  Cinder scanned this Discord build itself (experimental: no signed patch map for it).'
}

# Dry run: the records of a scan (CINDER_TEST_SCAN, from install/tests/make_fixtures.py) appear
# as the patcher would write them, read the same way.
function Replay-Scan {
    $src = $env:CINDER_TEST_SCAN
    if (-not $src -or -not (Test-Path -LiteralPath $src)) { return }
    $f = Join-Path $script:Work 'progress-detail.txt'
    Scan-Begin $f
    $script:Scan.status = $true
    $slow = [bool]$env:CINDER_TEST_SLOW
    $enc = New-Object Text.UTF8Encoding $false
    $n = 0
    foreach ($line in [IO.File]::ReadAllLines($src)) {
        [IO.File]::AppendAllText($f, $line + "`n", $enc)
        if ($slow) {
            Scan-Poll
            Tick $script:Scan.look
            Start-Sleep -Milliseconds 30
            # the screen mid-scan, for the tests
            if (++$n -eq 150 -and $env:CINDER_TEST_SCREEN_MID) { Save-Screen $env:CINDER_TEST_SCREEN_MID }
        }
    }
    Scan-End
}

# ===================================================================== uninstall

function Do-Uninstall {
    Banner 'uninstall - windows'
    Find-Phoenix
    Show-Facts
    # (.setup: CinderInstaller.exe was cut off in a first install)
    if (-not $script:InstalledVersion -and -not (Test-Path -LiteralPath $script:AppDir) -and -not (Test-Path -LiteralPath "$($script:AppDir).setup") -and -not $script:Record.Count) {
        Section 'Nothing to do'; Say '  Cinder is not installed.'; return
    }
    $owned = $script:Record['phoenix_owned']
    $removeOwned = $false
    if ($owned -and -not $KeepPhoenix) {
        # nobody to ask: keep it, as install.sh does (removing it can't be undone)
        $c = Menu "Cinder downloaded Discord's new app to $(Short $owned)" $(if ($script:Interactive) { 1 } else { 2 }) @('Remove this copy too (keep your Discord login and data)', 'Keep it')
        $removeOwned = ($c -eq 1)
    }
    $script:Steps.Clear()
    $sClose = Step 'Close Discord if it is running with Cinder'
    $sEntry = Step "Restore Discord shortcuts and links"
    $sRm = Step "Remove Cinder$(if ($Purge) { ' and its settings' })"
    if ($removeOwned) { $sPx = Step "Remove the copy of Discord's app Cinder downloaded" }
    Draw-Plan 'Uninstalling'
    Run-Step $sClose { Close-Cinder }
    Run-Step $sEntry { Restore-EntryPoints }
    Run-Step $sRm { Remove-Cinder }
    if ($removeOwned) {
        Run-Step $sPx {
            if (-not (Test-Path -LiteralPath (Join-Path $owned '.cinder-phoenix'))) { "$owned has no Cinder marker; left alone"; return }
            Act "remove $owned" { Remove-Item -LiteralPath $owned -Recurse -Force }
        }
    }
    End-Plan
    Section 'Done'
    $dr = if ($DryRun) { ' (dry run: nothing changed)' } else { '' }
    $lines = @("Cinder is uninstalled$dr", "Discord's own files were never changed.",
        $(if ($Purge) { 'Settings and plugins were deleted.' } else { "Settings and plugins stay in $(Short $script:CinderHome)" }))
    foreach ($l in $script:Left) { if (-not $removeOwned -or (In-Folder $l $owned) -ne $true) { $lines += "Not deleted: $(Short $l)" } }
    Box $lines
}

# A folder's full path with no backslash at the end and its short names (LONGNA~1) written out. $null: can't tell.
function Full-Folder([string]$Path) {
    $Path = $Path -replace '^\\\\\?\\(?=[A-Za-z]:)', ''
    if ($Path -notmatch '^([A-Za-z]:|[\\/]{2}[^\\/?.][^\\/]*[\\/]+[^\\/]+)([\\/]|$)' -or $Path -match '^[A-Za-z]:$') { return $null }
    try {
        $full = [IO.Path]::GetFullPath($Path).TrimEnd('\')
        if ($full -notmatch '~') { return $full }
        $root = [IO.Path]::GetPathRoot($full + '\').TrimEnd('\')
        $out = $root
        foreach ($part in $full.Substring($root.Length).Split([char[]]'\', [StringSplitOptions]::RemoveEmptyEntries)) {
            if ($part -notmatch '~') { $out = "$out\$part"; continue }
            $found = @([IO.Directory]::GetFileSystemEntries("$out\", $part))
            if ($found.Count -ne 1) { return $null }
            $out = "$out\" + [IO.Path]::GetFileName($found[0])
        }
        return $out
    } catch { return $null }
}

# Is $Inner the folder $Outer, or somewhere in it? $null: can't tell.
function In-Folder([string]$Inner, [string]$Outer) {
    $i = Full-Folder $Inner; $o = Full-Folder $Outer
    if (-not $i -or -not $o) { return $null }
    return "$i\".StartsWith("$o\", [StringComparison]::OrdinalIgnoreCase)
}

# Whether deleting $Folder would delete a Discord that Cinder downloaded: the recorded one ($Kept), or any with its
# marker in there (the same folder can have other names: a link, another drive letter). Can't tell: yes.
function Holds-Discord([string]$Folder, [string]$Kept) {
    if ($Kept -and (In-Folder $Kept $Folder) -ne $false) { return $true }
    if ($Kept -and (In-Folder $Folder $Kept) -ne $false) { return $true }
    try {
        $i = Get-Item -LiteralPath $Folder -Force -ErrorAction Stop
        if (-not $i.PSIsContainer) { return $false }
        if ($i.Attributes -band [IO.FileAttributes]::ReparsePoint) { return $true }
        return @(Get-ChildItem -LiteralPath $Folder -Recurse -Force -Filter '.cinder-phoenix' -ErrorAction Stop).Count -gt 0
    } catch { return $true }
}

# As CinderInstaller.exe's do_uninstall, plus what this script adds.
function Remove-Cinder {
    $n = $script:LnkName
    $script:Left = @()   # what stayed because a downloaded Discord is, or may be, in there
    $kept = [string]$script:Record['phoenix_owned']
    Act "remove the sign-in watcher ($($script:RunKey)\$n)" { Remove-ItemProperty -LiteralPath $script:RunKey -Name $n -ErrorAction SilentlyContinue }
    foreach ($l in @((Join-Path $script:ProgramsDir "$n.lnk"), (Join-Path $script:DesktopDir "$n.lnk"), (Join-Path $script:ProgramsDir "$n (access gate only).lnk"), (Join-Path $script:ProgramsDir "$n (try again).lnk"))) {
        if (Test-Path -LiteralPath $l) { Act "remove $l" { Remove-Item -LiteralPath $l -Force } }
    }
    Act "remove $($script:UninstallKey)" { Remove-Item -LiteralPath $script:UninstallKey -Recurse -Force -ErrorAction SilentlyContinue }
    foreach ($d in @($script:BuildsDir, $script:AppDir, (Join-Path $script:CinderHome 'takeover'), (Join-Path $script:CinderHome 'updates'), "$($script:AppDir).prev", "$($script:AppDir).new", "$($script:AppDir).setup", "$($script:AppDir).old", "$($script:AppDir).failed")) {
        if (-not (Test-Path -LiteralPath $d)) { continue }
        $in = if ($kept) { In-Folder $kept $d } else { $false }
        # (a marker without a record: a Discord it downloaded there earlier)
        $marked = @(Get-ChildItem -LiteralPath $d -Recurse -Force -Filter '.cinder-phoenix' -ErrorAction SilentlyContinue).Count -gt 0
        if ($in -or $marked -or ($null -eq $in -and (Holds-Discord $d ''))) {
            Log "left alone: $d (a Discord that Cinder downloaded is in there)"; $script:Left += $d
            # what is left of app is no Cinder any more
            $vt = Join-Path $d 'version.txt'
            if ($d -eq $script:AppDir -and (Test-Path -LiteralPath $vt)) { Act "remove $vt" { Remove-Item -LiteralPath $vt -Force } }
            continue
        }
        Act "remove $d" { Remove-Item -LiteralPath $d -Recurse -Force }
    }
    foreach ($f in 'launcher.json', 'launcher-state.json', 'launcher-state.json.lock', 'update.json', 'update.json.lock', 'update-request.json', 'update.lock', 'install.json', 'progress.txt', 'progress-detail.txt', 'install.log') {
        $p = Join-Path $script:CinderHome $f
        if (Test-Path -LiteralPath $p) { Act "remove $p" { Remove-Item -LiteralPath $p -Force } }
    }
    if ($Purge -and (Test-Path -LiteralPath $script:CinderHome)) {
        # everything else under Cinder (settings, plugin data, themes) except a Phoenix it installed: whether that one
        # goes was a question of its own, and its own step removes it
        foreach ($e in Get-ChildItem -LiteralPath $script:CinderHome -Force) {
            if ($script:Side -eq 'stable' -and ($e.Name -ieq 'ptb' -or $e.Name -ieq 'canary')) { continue }   # their own Cinder
            if ($e.Name -ieq 'install.ps1') { continue }
            if (Holds-Discord $e.FullName $kept) { Log "left alone: $($e.FullName) (a Discord that Cinder downloaded is, or may be, in there)"; if ($script:Left -notcontains $e.FullName) { $script:Left += $e.FullName }; continue }
            Act "remove $($e.FullName)" { Remove-Item -LiteralPath $e.FullName -Recurse -Force }
        }
    }
    # this script's own copy goes last (it may be what is running)
    $self = Join-Path $script:CinderHome 'install.ps1'
    if (Test-Path -LiteralPath $self) { Act "remove $self" { Remove-Item -LiteralPath $self -Force -ErrorAction SilentlyContinue } }
}

# ===================================================================== Discord update check

# Is the Discord build installed (or, for a Phoenix Cinder installed, the one Discord offers)
# supported by a Cinder release? Supported: update Cinder if needed and patch it. Not: ask
# (pause Cinder / skip the update / uninstall). State: launcher.json (paused, pin), install.json.
function Do-CheckUpdate {
    if (-not $script:Record.Count) { Say 'Cinder was not installed by this script (no install.json); nothing to check.'; return }
    if (-not $Gui) { Banner 'update check - windows' }
    Load-Manifest
    if (Older-Release) {   # what it says about Discord is older than this Cinder too: no reason to pause or ask
        Say "Cinder $($script:InstalledVersion) is installed. The download server offers an older one ($($script:Release)), so nothing changes."
        return
    }
    Find-Phoenix
    $current = $script:PhxVersion
    $offered = $null
    if ($script:PhxOwned) {
        $ch = if ($script:PhxChannel -and $script:PhxChannel -ne 'pinned') { $script:PhxChannel } else { 'stable' }
        $script:ChannelNow = $ch
        Set-Variable -Name Channel -Value $ch -Scope Script
        $o = @(Phoenix-Offers) | Where-Object { $_.Channel -eq $ch } | Select-Object -First 1
        if ($o) { $offered = $o.Version; $script:PickPhx = $o }
    } else {
        # Discord updated itself: the newest build it installed, even while a pin keeps an older one.
        $all = @(Phoenix-Builds $script:Phx)
        if ($all.Count) { $offered = $all[-1].Version }
    }
    $target = if ($offered) { $offered } else { $current }
    if (-not $target) { Say 'Cinder could not tell which version of Discord is installed.'; return }
    if ($target -eq $script:Record['skipped']) { Say "Discord ${target}: skipped earlier; nothing to do."; return }
    if (-not $Gui) {
        Section 'Discord update check'
        Fact 'Installed' $current -Show; if ($offered -and $offered -ne $current) { Fact 'New build' $offered -Show }
        Fact 'Cinder' "$($script:InstalledVersion) (release $($script:ReleaseBuild))" -Show
    }
    if (Supported $target) {
        $c = Compat $target
        Say "Discord $target is supported by Cinder $($script:Release) ($($c.status))."
        $cfg = $script:LCfg
        # -Gui never installs: if only the new release supports $target, Cinder stays paused for it and
        # the launcher's updater is asked to check; it asks the user before installing that release
        # even with a valid signature, and
        # unpauses once it is in.
        if ($Gui -and (Needs-NewCinder $script:InstalledVersion $c.cinder)) {
            if (-not $cfg['pin']) { $cfg['paused'] = $target }
            Save-Json (Join-Path $script:CinderHome 'update-request.json') @{ action = 'check'; at = (Get-Date).ToUniversalTime().ToString('s') + 'Z' }
        } else { $cfg.Remove('paused'); $cfg.Remove('pin') }
        Save-Json $script:LauncherCfg $cfg
        $script:Record['discord_build'] = $target; Save-Json $script:RecordPath $script:Record
        if ($script:InstalledVersion -ne $script:ReleaseBuild -or ($script:PhxOwned -and $offered -ne $current)) {
            # From the watcher (-Gui): never install here (no rollback, and it would race the
            # watcher's own updater, launcher/updater.py, which honours "updates" and rolls back).
            if ($Gui) {
                if ($script:PhxOwned -and $offered -ne $current) { Update-OwnedPhoenix }   # a new folder; the watcher patches it
                if ($script:InstalledVersion -ne $script:ReleaseBuild) {
                    if ($script:LCfg['updates'] -eq 'off') {
                        # the watcher runs this hidden: the reason Discord stays without Cinder goes in a window
                        $t = "Discord $target needs Cinder $($script:Release). Cinder is paused because updates are off.`n`nRun the Cinder installer or install.ps1 -Update. You can also turn on updates in launcher.json (`"updates`")."
                        if (Needs-NewCinder $script:InstalledVersion $c.cinder) { Say $t; Gui-Note $t }
                        else { Say "Cinder $($script:Release) is out; updates are off (launcher.json `"updates`"), so it is not installed." }
                    }
                    else { Say "Cinder $($script:Release) is out; the launcher's updater offers it (it installs by itself only with `"updates`": `"auto`" in launcher.json)." }
                }
                return
            }
            Say 'Updating Cinder and patching Discord...'
            Set-Variable -Name Update -Value ([switch]$true) -Scope Script
            Set-Variable -Name Yes -Value ([switch]$true) -Scope Script
            $script:Interactive = $false
            Do-Install
        } elseif (-not $Gui) {
            Act "repatch: `"$(Join-Path $script:AppDir 'Cinder.exe')`" --build-only" { & (Join-Path $script:AppDir 'Cinder.exe') --build-only | Out-Null }
        }
        return
    }
    if ($target -eq $script:LCfg['paused']) { Say "Discord ${target}: still waiting for a Cinder release that supports it (Cinder is paused)."; return }
    $q = "Discord $target is not yet supported by Cinder $($script:Release)."
    if ($Gui) { $choice = Gui-Choice $q } else {
        Say $q
        $choice = Menu 'How should Cinder handle this update?' 1 @(
            "Update Discord, pause Cinder until it supports $target (recommended)",
            "Skip this Discord update for now (keep Discord $current with Cinder)",
            'Update Discord and uninstall Cinder')
    }
    $cfg = $script:LCfg
    switch ($choice) {
        1 {
            $cfg['paused'] = $target; $cfg.Remove('pin'); Save-Json $script:LauncherCfg $cfg
            if ($script:PhxOwned -and $offered -ne $current) { Update-OwnedPhoenix }
            Say "Cinder is paused: Discord $target starts without it until a Cinder release supports it."
        }
        2 {
            $script:Record['skipped'] = $target; Save-Json $script:RecordPath $script:Record
            if (-not $script:PhxOwned) {
                $built = Phoenix-Builds $script:BuildsDir | Where-Object { Test-Path -LiteralPath (Join-Path $script:BuildsDir "$($_.Name)\build.json") } | Select-Object -Last 1
                if ($built -and (Test-Path -LiteralPath (Join-Path $script:Phx $built.Name))) {
                    $cfg['pin'] = $built.Name; Save-Json $script:LauncherCfg $cfg
                    Say "Skipped: Cinder keeps starting Discord $($built.Version) while Discord keeps that folder."
                } else { Say 'The previous Discord version is missing. Cinder will try the new version. If that fails, Discord will open without Cinder.' }
            } else { Say "Skipped: Discord's new app stays at $current, with Cinder." }
        }
        3 {
            if ($script:PhxOwned -and $offered -ne $current) { Update-OwnedPhoenix }
            Set-Variable -Name KeepPhoenix -Value ([switch]$true) -Scope Script
            $script:Interactive = $false
            Do-Uninstall
        }
    }
}

function Update-OwnedPhoenix {
    $script:Steps.Clear()
    $a = Step "Download Discord's new app $($script:PickPhx.Version) from Discord"
    # nothing else unpacks Discord's package here: the release's Cinder.exe does (the installed one
    # may be too old to know --expand-brotli)
    $app = $null
    if ((Brotli-Decoder).how -eq 'cinder') {
        $app = Asset 'app'
        if (-not $app) { Fail "the manifest lists no Cinder.exe for $($script:OsArch)" }
        $c = Step "Download Cinder $($script:Release) to unpack it"
    }
    $b = Step "Set up Discord's new app"
    if (-not $script:PickPhx.Size) { $script:PickPhx.Size = Head-Size $script:PickPhx.Url }
    Dry-Downloads @($app) $true
    Draw-Plan "Updating Discord's new app"
    $pkg = Join-Path $script:Work 'phoenix.distro'
    Download-Step $a $script:PickPhx.Url $pkg $script:PickPhx.Size $script:PickPhx.Sha
    if ($app) {
        $zip = Join-Path $script:Work $app.name
        Download-Step $c (Join-Url $app.url) $zip $app.size $app.sha256
        $script:AppZip = $zip
    }
    Run-Step $b { Install-Phoenix $pkg }
    End-Plan
}

# A message in a window (the watcher runs -CheckUpdate -Gui hidden, so Say is not seen).
function Gui-Note([string]$Text) {
    if ($DryRun) { Log "would show in a window: $Text"; return }
    try { Add-Type -AssemblyName System.Windows.Forms; [void][Windows.Forms.MessageBox]::Show($Text, 'Cinder') } catch { Log "could not show a window: $_" }
}

# Three buttons in a small window (the watcher runs -CheckUpdate -Gui). Pause is the default.
function Gui-Choice([string]$Text) {
    if ($DryRun) { Log "would ask in a window: $Text (Pause / Skip / Uninstall); taking Pause"; return 1 }
    try {
        Add-Type -AssemblyName System.Windows.Forms
        $f = New-Object Windows.Forms.Form
        $f.Text = 'Cinder'; $f.Width = 520; $f.Height = 210; $f.StartPosition = 'CenterScreen'; $f.TopMost = $true
        $f.FormBorderStyle = 'FixedDialog'; $f.MaximizeBox = $false; $f.MinimizeBox = $false
        $l = New-Object Windows.Forms.Label
        $l.Text = "$Text`n`nPause Cinder and use the new Discord version without plugins for now.`nSkip the update to keep your current version for now.`nUninstall Cinder and update Discord."
        $l.SetBounds(14, 12, 480, 100); $f.Controls.Add($l)
        $i = 0; $picked = @{ n = 1 }   # a reference the button closures share
        foreach ($t in 'Pause Cinder', 'Skip update', 'Uninstall Cinder') {
            $i++; $btn = New-Object Windows.Forms.Button; $btn.Text = $t; $btn.SetBounds(14 + ($i - 1) * 162, 120, 150, 32)
            $n = $i; $btn.Add_Click({ $picked.n = $n; $f.Close() }.GetNewClosure()); $f.Controls.Add($btn)
            if ($i -eq 1) { $f.AcceptButton = $btn }
        }
        [void]$f.ShowDialog()
        return $picked.n
    } catch { return 1 }
}

# ===================================================================== main

# Tests (install/tests/run_windows.ps1): the console as a person saw it, written to a file at the end
# of a dry run, so the in-place step list can be checked without a person watching.
function Save-Screen([string]$Path) {
    try {
        $raw = $Host.UI.RawUI
        $w = $raw.BufferSize.Width
        $h = [Math]::Max($raw.CursorPosition.Y, $script:PlanTop + $script:Steps.Count + $script:PlanExtra) + 1   # the list under the cursor too
        $rect = New-Object System.Management.Automation.Host.Rectangle 0, 0, ($w - 1), ($h - 1)
        $cells = $raw.GetBufferContents($rect)
        $lines = for ($y = 0; $y -lt $h; $y++) {
            $sb = New-Object Text.StringBuilder
            for ($x = 0; $x -lt $w; $x++) { [void]$sb.Append($cells.GetValue($y, $x).Character) }
            $sb.ToString().TrimEnd()
        }
        [IO.File]::WriteAllLines($Path, [string[]]$lines, (New-Object Text.UTF8Encoding $false))
    } catch { [IO.File]::WriteAllText($Path, "no console: $($_.Exception.Message)") }
}

function Main {
    if (-not [Environment]::Is64BitOperatingSystem) { Fail 'Cinder needs 64-bit Windows' }
    Init-Paths
    $script:Work = Join-Path ([IO.Path]::GetTempPath()) ('cinder-install-' + [Guid]::NewGuid().ToString('N').Substring(0, 8))
    New-Item -ItemType Directory -Force -Path $script:Work | Out-Null
    $script:LogPath = Join-Path $script:Work 'install.log'
    $script:TickWatch = [Diagnostics.Stopwatch]::StartNew(); $script:TickIndex = 0
    App-Leftovers
    Detect-System
    $script:OsArch = "windows-$($script:Arch)"
    $result = 'failed'
    $tlsBefore = [Net.ServicePointManager]::SecurityProtocol
    try {
        if (-not $Uninstall) { Limit-Tls }   # (an uninstall downloads nothing)
        if ($Uninstall) { Do-Uninstall }
        elseif ($CheckUpdate) { Do-CheckUpdate }
        else { Do-Install }
        $result = 'ok'
    } finally {
        try { [Net.ServicePointManager]::SecurityProtocol = $tlsBefore } catch { }   # (with irm | iex it is the user's own session)
        if ($script:PlanTop -ge 0) { End-Plan }
        Set-Cursor $true
        Keep-Log $result
        if ($DryRun -and $env:CINDER_TEST_SCREEN) { Save-Screen $env:CINDER_TEST_SCREEN }
        Remove-Item -LiteralPath $script:Work -Recurse -Force -ErrorAction SilentlyContinue
    }
}

Export-ModuleMember -Function @() -Variable @()
$rc = 0
try { Main }
catch [System.OperationCanceledException] { $rc = 1 }
catch {
    W ("$($G.bad) " + $_.Exception.Message) 'Red'
    if ($Verbose) { W $_.ScriptStackTrace 'DarkGray' }
    $rc = 1
}
$rc
}
$CinderInstallRc = @($CinderInstallRc)[-1]
Remove-Variable CinderInstallArgs -ErrorAction SilentlyContinue
if ($PSCommandPath) { exit $CinderInstallRc }
$global:LASTEXITCODE = $CinderInstallRc
# under `irm | iex` the parameters above are the caller's variables now; take them away again
Remove-Variable CinderInstallRc, Update, Uninstall, Repair, CheckUpdate, Mode, Phoenix, Channel, Dir, Gate, Desktop, Yes,
    Verbose, DryRun, Purge, KeepPhoenix, Gui, NoColor, Detailed, TestHome -ErrorAction SilentlyContinue
