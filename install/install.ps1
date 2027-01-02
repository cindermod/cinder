# Cinder installer for Windows (plugins for Discord's native desktop app, "Phoenix").
#
#   irm https://cinder.inimi.dev/dl/install.ps1 | iex
#   & ([scriptblock]::Create((irm https://cinder.inimi.dev/dl/install.ps1))) -Mode Alongside
#   & ([scriptblock]::Create((irm https://cinder.inimi.dev/dl/install.ps1))) -Uninstall
#
# Installs Cinder for the current user the way CinderInstaller.exe does: %LOCALAPPDATA%\Cinder\app
# (Cinder.exe + cindercore.dll), the Start Menu shortcut, the Apps & Features entry, and a first patch
# of Discord. Replace follows Discord's Windows startup preference. No admin rights.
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
#   -Dir DIR       where a downloaded Phoenix goes (default %LOCALAPPDATA%\Cinder\phoenix; no other
#                  folder in %LOCALAPPDATA%\Cinder)
#   -Gate Open|Leave   let you in where Discord shows "No Access", on the versions of Discord Cinder
#                  can do that on, or leave that page alone. Without it: asked, else the last choice, else Open
#   -Desktop       also a desktop shortcut (Cinder's own icon, so only with -Mode Alongside)
#   -OnlyShortcuts for CinderInstaller.exe: what opens Cinder, as -Mode says, for a Cinder that is installed
#   -Yes           no questions (defaults); -Verbose every command; -DryRun change nothing
#   -Detailed      also show what was found, the plan, a menu of Phoenix builds and the mode, and the
#                  scan's missing functions (the live step list stays; -Verbose includes this)
#
# By default it says what matters in plain words and asks "Install Cinder?", the first time also whether
# plugins should show privacy notes; the detail is always written to install.log.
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
    [switch]$Gui, [switch]$NoColor, [switch]$Detailed, [switch]$OnlyShortcuts,
    [string]$TestHome
)

# The installer runs in its own module scope: under `irm | iex` it leaves no functions, variables,
# strict mode or error preference behind in the caller's session, and it never closes that session
# (no `exit` inside). Run with -File, the script's exit code is the installer's.
$CinderInstallArgs = [hashtable]::new([Collections.IDictionary]$PSBoundParameters)
$CinderInstallArgs['ScriptRoot'] = $PSScriptRoot   # %LOCALAPPDATA%\Cinder\ptb: a PTB install's own copy
$CinderInstallRc = New-Module -Name CinderInstall -ReturnResult -ArgumentList $CinderInstallArgs -ScriptBlock {
param($Bound)
# For the first command that is in a module, PowerShell looks through all modules that are installed, which can take most of a
# minute. The two that this script needs are PowerShell's own, so they are loaded from its folder first. If that fails, it looks for them.
# After irm | iex this is the user's own session: nothing they defined under one of those names is replaced (-NoClobber).
foreach ($m in 'Management', 'Utility') {
    if (Get-Module "Microsoft.PowerShell.$m") { continue }
    try { Import-Module "$PSHOME\Modules\Microsoft.PowerShell.$m\Microsoft.PowerShell.$m.psd1" -Global -NoClobber -Verbose:$false -ErrorAction Stop } catch { }
}
foreach ($n in 'Update', 'Uninstall', 'Repair', 'CheckUpdate', 'Desktop', 'Yes', 'Verbose', 'DryRun', 'Purge', 'KeepPhoenix', 'Gui', 'NoColor', 'Detailed', 'OnlyShortcuts') {
    Set-Variable -Name $n -Value ([switch][bool]$Bound[$n])
}
foreach ($n in 'Mode', 'Phoenix', 'Channel', 'Dir', 'Gate', 'TestHome') { Set-Variable -Name $n -Value ([string]$Bound[$n]) }

$ReleaseKey = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIGR3fBcGomojMv7a2b5QLU2OqN/Wy/uyVFGzxLqHKjYN'
$CinderDefaultBase = 'https://cinder.inimi.dev/dl'
$CinderAppDll = 'cindercore.dll'   # its name in Cinder's folder; vpcore.dll before Cinder 0.96.0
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
$script:LnkName = "Cinder$($script:SideName)"   # Start Menu name and Apps & Features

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
$script:WantPhoenix = $false; $script:SignIn = ''; $script:Takeover = @(); $script:StartupWrote = @(); $script:NotesOff = $false; $script:ModeNow = $null; $script:GateNow = $null; $script:GateMaybe = $false
$script:Phx = $null; $script:PhxVersion = $null; $script:PhxOwned = $null; $script:PhxHow = $null; $script:PhxChannel = $null
$script:Away = $null; $script:OwnDir = $null   # Linked-Elsewhere's answer; -Dir as a full path
$script:OsArch = $null; $script:Arch = $null; $script:ArchHow = $null; $script:TickWatch = $null; $script:TickIndex = 0
$script:PlanTop = -1
$script:PlanExtra = 0   # lines under the status line (the scan's list)
$script:Scan = $null
$script:Work = $null
$script:AppZip = $null; $script:AppStage = $null   # the release's Cinder zip, and where it is unpacked
$script:Decoder = $null   # what unpacks Discord's package (Brotli-Decoder)
$script:LogPath = $null
$script:Versions = @()     # Detect-System: of the Cinder in app, and of one in app.old
$script:Watched = $false   # Close-Cinder: whether something of the Cinder from before ran
$script:Asked = $false; $script:Began = $false   # -CheckUpdate: whether it asked the user in a window, whether a download began
$script:RunArgs = (@($Bound.Keys | Sort-Object | ForEach-Object { if ($Bound[$_] -is [switch] -or $Bound[$_] -is [bool]) { "-$_" } else { "-$_ $($Bound[$_])" } }) -join ' ')

function Get-Width { try { $w = [Console]::WindowWidth; if ($w -gt 20) { return [Math]::Min($w, 120) } } catch { }; return 80 }
function Set-Cursor([bool]$Visible) { try { [Console]::CursorVisible = $Visible } catch { } }
function W([string]$Text, [string]$Fg = '', [switch]$NoNewline) {
    if ($null -ne $script:Frame) {
        $sgr = if ($script:Color -and $Fg) { $script:Sgr[$Fg] }
        $esc = [string][char]27
        [void]$script:Frame.Append($(if ($sgr) { "$esc[${sgr}m$Text$esc[0m" } else { $Text }))
        $script:FrameCol += $Text.Length
        if (-not $NoNewline) { [void]$script:Frame.Append("`r`n"); $script:FrameRow++; $script:FrameCol = 0 }
        return
    }
    if ($script:Color -and $Fg) { Write-Host $Text -ForegroundColor $Fg -NoNewline:$NoNewline }
    else { Write-Host $Text -NoNewline:$NoNewline }
}
function Say([string]$Text) { W $Text }

# One redraw of the live list, put together and written in one go. While somebody has scrolled up, Windows Terminal before 1.25
# can keep one to two megabytes for every write until they scroll down again, with its Direct2D renderer, as over Remote Desktop
# (microsoft/terminal#20342): 13 GB in a first build. That fault is Terminal's. Fewer writes only slow it down.
$script:Frame = $null; $script:FrameRow = 0; $script:FrameCol = 0
$script:Sgr = @{ DarkRed = 31; DarkYellow = 33; Gray = 37; DarkGray = 90; Red = 91; Green = 92; Yellow = 93; White = 97 }
function In-Frame([scriptblock]$Draw) {
    # (escape codes only move inside the window, so a list that begins above it is drawn the old way)
    $one = $null -eq $script:Frame -and $script:PlanTop -ge 0 -and (Can-Move)
    if ($one) { try { $script:FrameRow = [Console]::CursorTop; $one = [Console]::WindowTop -le $script:PlanTop } catch { $one = $false } }
    if (-not $one) { & $Draw; return }
    $script:FrameCol = 0
    $script:Frame = New-Object Text.StringBuilder
    try { & $Draw } finally { $text = $script:Frame.ToString(); $script:Frame = $null }
    if ($text) { $Host.UI.Write($text) }
}
# Whether the console follows escape codes. Windows Terminal doesn't always say that it is one (WT_SESSION), but PowerShell knows.
function Can-Move {
    if ([Console]::IsOutputRedirected) { return $false }
    try { return [bool]$Host.UI.SupportsVirtualTerminal } catch { return $false }
}
# How long a redraw waits for the one before, in ms: longer where a Windows Terminal with that fault runs (Tick: longer still in
# a long step).
$script:Pace = 100
function Get-Pace {
    foreach ($p in @(Get-Process WindowsTerminal -ErrorAction SilentlyContinue)) {
        try { $v = $p.MainModule.FileVersionInfo; if ($v.FileMajorPart -eq 1 -and $v.FileMinorPart -lt 25) { return 1000 } } catch { return 1000 }
    }
    return 100
}
# What each line of the step list shows, so that one that stays the same isn't written again. Same-Line also notes the new text.
$script:Shown = @{}
function Same-Line([string]$Line, [string]$Text) {
    $now = "$(Get-Width) $Text"   # (another width: another cut and padding)
    if ($script:Shown[$Line] -ceq $now) { return $true }
    $script:Shown[$Line] = $now
    return $false
}
# The cursor to the start of a line of the console.
function Go-To([int]$Row) {
    if ($null -eq $script:Frame) { [Console]::SetCursorPosition(0, $Row); return }
    $by = $Row - $script:FrameRow
    if ($by) { [void]$script:Frame.Append([string][char]27 + '[' + [Math]::Abs($by) + $(if ($by -lt 0) { 'A' } else { 'B' })) }
    [void]$script:Frame.Append("`r")
    $script:FrameRow = $Row; $script:FrameCol = 0
}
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
$script:LogNote = "Cinder's log (3). "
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
    $shape = if ($name -match '^(cindercore|vpcore|cinder)\.') { '^[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{3} ' }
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
        foreach ($name in 'cindercore', 'vpcore', 'cinder', 'launcher', 'redirect', 'install') {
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
    if ($script:Away -and -not $DryRun) { return }   # (nothing is written into somebody else's folder)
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
    if ($script:Color -and (Can-Move)) {   # (the logo's half blocks are in every console font)
        $n = 0
        foreach ($line in Logo) {
            W $line -NoNewline
            if ($n -eq 3) { W '   Cinder' 'DarkYellow' }
            elseif ($n -eq 4) { W "   plugins for Discord's new desktop app" 'Gray' }
            elseif ($n -eq 5) { W "   $Sub" 'DarkGray' }
            else { W '' }
            $n++
        }
    } else {
        W '        (  .' 'Yellow'
        W '      . )\' 'Yellow'
        W '     (\/  )     ' 'DarkYellow' -NoNewline; W 'Cinder' 'DarkYellow'
        W '    / ' 'Red' -NoNewline; W '/\ ' 'Yellow' -NoNewline; W '\ \   ' 'Red' -NoNewline; W "plugins for Discord's new desktop app" 'Gray'
        W '    \ ' 'Red' -NoNewline; W '\_/ ' 'Yellow' -NoNewline; W '/    ' 'Red' -NoNewline; W $Sub 'DarkGray'
        W '     `---`' 'DarkRed'
    }
    W ''
}

# Cinder's ember (install/linux-pkg/dev.inimi.Cinder.svg) as lines of text: two rows of the grid in one line, the upper one as the
# color of a half block and the lower one as the color behind it. install.sh has the same grid.
function Logo {
    $grid = '........f...', '.....e......', '.....ee.....', '.....eee....', '.....eeee..e', '..d..eeedd..', '.ddd.eedddd.', '.ddd.dddddd.',
        'ccddddfdddcc', 'cccdddffdccc', 'ccccfdfffccc', 'bccffffffccb', 'bccggggggccb', '.bcgghhggcb.', '.abcghhgcba.', '..aabccbaa..'
    $colors = @{ a = 124; b = 160; c = 202; d = 208; e = 214; f = 220; g = 228; h = 230 }
    $esc = [string][char]27; $up = [string][char]0x2580; $low = [string][char]0x2584
    for ($y = 0; $y -lt $grid.Count; $y += 2) {
        $line = '   '
        for ($x = 0; $x -lt $grid[$y].Length; $x++) {
            $a = $colors[[string]$grid[$y][$x]]; $b = $colors[[string]$grid[$y + 1][$x]]
            if ($a -and $b) { $line += "$esc[38;5;${a};48;5;${b}m$up$esc[0m" }
            elseif ($a) { $line += "$esc[38;5;${a}m$up$esc[0m" }
            elseif ($b) { $line += "$esc[38;5;${b}m$low$esc[0m" }
            else { $line += ' ' }
        }
        $line
    }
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
    if ($script:PlanTop -ge 0) {
        if (Same-Line "step $I" "$($s.state) $Frame $($s.title) $($s.time)") { return }
        $save = if ($null -ne $script:Frame) { $script:FrameRow } else { [Console]::CursorTop }
        Go-To ($script:PlanTop + $I)
    }
    switch ($s.state) {
        'wait' { W ("  $($G.wait) " + $s.title) 'DarkGray' -NoNewline }
        'run' { W ('  ' + $(if ($Frame) { $Frame } else { $G.arrow }) + ' ') 'DarkYellow' -NoNewline; W $s.title 'White' -NoNewline; W (' ' + $s.time) 'DarkGray' -NoNewline }
        'ok' { W ("  $($G.ok) ") 'Green' -NoNewline; W $s.title -NoNewline; W (' ' + $s.time) 'DarkGray' -NoNewline }
        'skip' { W ("  $($G.skip) " + $s.title + ' ' + $s.time) 'DarkGray' -NoNewline }
        'fail' { W ("  $($G.bad) " + $s.title) 'Red' -NoNewline; W (' ' + $s.time) 'DarkGray' -NoNewline }
    }
    if ($script:PlanTop -ge 0) {
        $pad = (Get-Width) - $(if ($null -ne $script:Frame) { $script:FrameCol } else { [Console]::CursorLeft }) - 1
        if ($pad -gt 0) { W (' ' * $pad) -NoNewline }
        Go-To $save
    } else { W '' }
}

function Status-Line([string]$Text) {
    if ($script:PlanTop -lt 0) { return }
    $max = (Get-Width) - 5
    if ($Text.Length -gt $max) { $Text = $Text.Substring(0, $max) }
    if (Same-Line 'status' $Text) { return }
    Go-To ($script:PlanTop + $script:Steps.Count)
    W ('    ' + $Text.PadRight($max)) 'DarkGray' -NoNewline
    Go-To ($script:PlanTop + $script:Steps.Count)
}

function Draw-Plan([string]$Title) {
    Section $Title
    if ($script:Fancy) {
        $script:Pace = Get-Pace
        # room for the list and the status line, so the console does not scroll under it
        for ($i = 0; $i -le $script:Steps.Count; $i++) { W '' }
        $script:PlanTop = [Console]::CursorTop - $script:Steps.Count - 1
        if ($script:PlanTop -lt 0) { $script:PlanTop = 0 }
        $script:Shown = @{}
        In-Frame { for ($i = 0; $i -lt $script:Steps.Count; $i++) { Draw-Step $i } }
        Set-Cursor $false
    }
    $script:PlanExtra = 0
}

function End-Plan {
    if ($script:PlanTop -ge 0) {
        Status-Line ''
        Go-To ($script:PlanTop + $script:Steps.Count + $script:PlanExtra)
        W ''   # (the list can end on the console's last line)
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
        for ($i = $script:PlanExtra; $i -lt $N; $i++) { W ''; $script:Shown.Remove("row $($i + 1)") }
        # the console may have scrolled to make room
        $script:PlanTop = [Math]::Max(0, [Console]::CursorTop - $script:Steps.Count - $N)
        $script:PlanExtra = $N
    } else {
        for ($i = $N; $i -lt $script:PlanExtra; $i++) { Plan-Row ($i + 1) }
        $script:PlanExtra = $N
    }
    Go-To ($script:PlanTop + $script:Steps.Count)
}

# Plan-Row K PARTS: line K (from 1) under the status line, from (text, colour) pairs, cut to the width.
function Plan-Row([int]$K, [string[]]$Parts = @()) {
    if ($script:PlanTop -lt 0 -or $K -gt $script:PlanExtra -or (Same-Line "row $K" ($Parts -join "`t"))) { return }
    Go-To ($script:PlanTop + $script:Steps.Count + $K)
    $room = (Get-Width) - 1
    for ($i = 0; $i + 1 -lt $Parts.Count -and $room -gt 0; $i += 2) {
        $t = $Parts[$i]
        if ($t.Length -gt $room) { $t = $t.Substring(0, $room) }
        W $t $Parts[$i + 1] -NoNewline
        $room -= $t.Length
    }
    if ($room -gt 0) { W (' ' * $room) -NoNewline }
    Go-To ($script:PlanTop + $script:Steps.Count)
}

# ---- the scan's live list: which of Discord's functions the patcher looks for and finds. The
# launcher's patcher (patcher/progress_text.py, ScanReport) writes one tab-separated record per
# line to progress-detail.txt: scan, look, found, missing, done ("-" for an empty field).
$script:ScanRows = 8
# Said while Cinder looks through a Discord that no patch map fits. The same words are in CinderInstaller.exe (installer/wait.h kScanNote).
$ScanNote = "Cinder doesn't know this Discord version yet, so it has to look through it first. That takes a few minutes and needs a few GB of free memory."

function Scan-Begin([string]$Path) {
    $script:Scan = @{ file = $Path; offset = [long]0; total = 0; groups = ''; reused = $false; look = ''; done = $false
        found = 0; opt = ''; req = ''; list = (New-Object System.Collections.ArrayList); note = @(); shown = $false; status = $false; last = '' }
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
            $sc.note = @(if (-not $sc.reused) { Wrap-Text $ScanNote ((Get-Width) - 5) })
            if (-not $script:Fancy) { foreach ($line in $sc.note) { W "    $line" } }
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
    $rows = $sc.note.Count + 1 + $script:ScanRows
    if ($script:PlanExtra -ne $rows) { Plan-Rows $rows }
    if ($script:Pace -gt 100) { $script:ListWaits = $true; return }   # (Tick draws it, in one go with the spinner)
    In-Frame { Scan-List }
}

$script:ListWaits = $false
function Scan-List {
    $sc = $script:Scan
    $script:ListWaits = $false
    if ($sc) {
        $top = $sc.note.Count + 1
        for ($i = 0; $i -lt $sc.note.Count; $i++) { Plan-Row ($i + 1) @('    ', '', $sc.note[$i], '') }
        Plan-Row $top @('    ', '', (Scan-Headline), 'White')
        for ($i = 0; $i -lt $script:ScanRows; $i++) {
            if ($i -lt $sc.list.Count) { $e = $sc.list[$i]; Plan-Row ($top + 1 + $i) @('      ', '', ($e[0] + ' '), $e[1], $e[2], $e[3]) }
            else { Plan-Row ($top + 1 + $i) }
        }
        if ($sc.look -and $sc.status) { Status-Line $sc.look }   # a real build: progress.txt's line (with %) owns it
    }
}

# After the build: the list gives way to how many were found and which are missing.
function Scan-End {
    $sc = $script:Scan
    if (-not $sc) { return }
    Scan-Poll
    $script:Scan = $null; $script:ListWaits = $false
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
        In-Frame {
            for ($i = 0; $i -lt $rows.Count; $i++) { Plan-Row ($i + 1) $rows[$i] }
            Status-Line ''
        }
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
    if (-not $script:Fancy) { W ("$($G.arrow) " + $s.title) 'DarkYellow' } else { In-Frame { Draw-Step $I } }
    $sw = [Diagnostics.Stopwatch]::StartNew()
    $script:TickIndex = $I
    $script:TickWatch = $sw
    $script:LastTick = 0
    $failed = $null
    try { & $Body | ForEach-Object { Log ([string]$_) } }
    catch { $failed = $_ }
    $s.time = '{0:N1}s' -f $sw.Elapsed.TotalSeconds
    if ($failed) {
        $s.state = 'fail'
        In-Frame { Draw-Step $I }
        Log ("error: " + $failed.Exception.Message)
        Fail ($s.title + ' failed: ' + $failed.Exception.Message)
    }
    $s.state = 'ok'
    if (-not $script:Fancy) { W ("  $($G.ok) done ($($s.time))") 'Green' } else { In-Frame { Draw-Step $I } }
}

function Skip-Step([int]$I, [string]$Why) {
    $script:Steps[$I].state = 'skip'; $script:Steps[$I].time = "($Why)"
    if ($script:Fancy) { In-Frame { Draw-Step $I } } else { W ("  $($G.skip) " + $script:Steps[$I].title + " ($Why)") 'DarkGray' }
}

# Called from long work: moves the spinner and the time of the running step, at most every $script:Pace ms. With that fault in
# Windows Terminal it's every 5 seconds once a step has run for 10.
$script:LastTick = 0; $script:Spin = 0
function Tick([string]$StatusText = $null) {
    if (-not $script:Fancy) { return }
    $ms = $script:TickWatch.ElapsedMilliseconds
    $wait = if ($script:Pace -gt 100 -and $ms -ge 10000) { 5000 } else { $script:Pace }
    if ($ms - $script:LastTick -lt $wait) { return }
    $script:LastTick = $ms
    $frame = $G.spin[$script:Spin++ % $G.spin.Count]
    $script:Steps[$script:TickIndex].time = '{0}s' -f [int][Math]::Floor($ms / 1000)
    In-Frame {
        Draw-Step $script:TickIndex $frame
        if ($null -ne $StatusText) { Status-Line $StatusText }
        if ($script:ListWaits) { Scan-List }
    }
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

# A path as a full one. One that doesn't say its drive counts from PowerShell's current folder: Windows and .NET would take the
# folder of the process, which is another one. So this is done once, and only the full path is used. Empty when there is none.
function Full-Path([string]$Path) {
    $full = '^([A-Za-z]:[\\/]|[\\/]{2}[^\\/])'
    try {
        if ($Path -notmatch $full) { $Path = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Path) }
        if ($Path -notmatch $full) { return '' }   # (the registry has folders for PowerShell too)
        $Path = [IO.Path]::GetFullPath($Path)
        return $(if ($Path.Length -gt 3) { $Path.TrimEnd('\') } else { $Path })
    } catch { return '' }
}

function Init-Paths {
    if ($TestHome -and -not $DryRun) { throw '-TestHome is for -DryRun only' }
    if ($TestHome) {
        $script:LocalAppData = Join-Path $TestHome 'AppData\Local'
        $script:RoamingAppData = Join-Path $TestHome 'AppData\Roaming'
        $script:DesktopDir = Join-Path $TestHome 'Desktop'
    } else {
        # every path below starts here: never at a drive's root or in the current folder
        if ("$env:LOCALAPPDATA" -notmatch '^([A-Za-z]:\\|\\\\)[^\\]' -or -not (Test-Path -LiteralPath $env:LOCALAPPDATA -PathType Container)) { throw 'Windows does not say where your app data is (LOCALAPPDATA)' }
        $script:LocalAppData = $env:LOCALAPPDATA
        $script:RoamingAppData = $env:APPDATA
        $script:DesktopDir = [Environment]::GetFolderPath('Desktop')
        foreach ($p in @($script:RoamingAppData, 'your app data is (APPDATA)'), @($script:DesktopDir, 'your desktop is')) {
            if ("$($p[0])" -notmatch '^([A-Za-z]:\\|\\\\)[^\\]') { throw "Windows does not say where $($p[1]). Nothing was changed" }
        }
    }
    $script:ProgramsDir = Join-Path $script:RoamingAppData 'Microsoft\Windows\Start Menu\Programs'
    $script:TaskbarDir = Join-Path $script:RoamingAppData 'Microsoft\Internet Explorer\Quick Launch\User Pinned\TaskBar'
    $script:CinderHome = Join-Path $script:LocalAppData 'Cinder'
    if ($script:Side -ne 'stable') { $script:CinderHome = Join-Path $script:CinderHome $script:Side }
    $script:AppDir = Join-Path $script:CinderHome 'app'
    $script:BuildsDir = Join-Path $script:CinderHome 'builds'
    $script:DiscordDir = Join-Path $script:LocalAppData (@{ stable = 'Discord'; ptb = 'DiscordPTB'; canary = 'DiscordCanary' }[$script:Side])
    $script:AppExe = @{ stable = 'Discord.exe'; ptb = 'DiscordPTB.exe'; canary = 'DiscordCanary.exe' }[$script:Side]
    $script:OwnDir = $(if ($Dir) { Full-Path $Dir })
    if ($Dir -and -not $script:OwnDir) { throw "-Dir $Dir is not a folder on a drive" }
    $script:OwnedDefault = if ($script:OwnDir) { $script:OwnDir } else { Join-Path $script:CinderHome 'phoenix' }
    $script:RecordPath = Join-Path $script:CinderHome 'install.json'
    $script:LauncherCfg = Join-Path $script:CinderHome 'launcher.json'
    $script:UninstallKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\Cinder' + $(if ($script:Side -ne 'stable') { "-$($script:Side)" })
    $script:RunKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
    $script:RunOnceKey = $script:RunKey + 'Once'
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
    if ($script:Away) { return }   # (Main: somebody else's folder)
    if (Test-Path -LiteralPath $script:AppDir) {
        # (one that can start stays until Put-App really puts another in its place: it can work, although its install didn't end)
        if (-not $Uninstall -and -not $CheckUpdate -and -not [IO.File]::Exists((Raw-Path "$($script:AppDir)\Cinder.exe"))) {
            try { Restore-OldApp } catch { if (-not (Is-There $script:AppDir)) { throw }; Log "$_" }   # (Put-App tries it again once Discord is closed)
        }
        Join-Halves; return
    }
    foreach ($aside in "$($script:AppDir).old", "$($script:AppDir).prev") {
        if (-not (Test-Path -LiteralPath (Join-Path $aside 'Cinder.exe'))) { continue }
        if (Lock-Held (Join-Path $script:CinderHome 'update.lock')) { Log "no $($script:AppDir), but a self-update is running: left to it"; return }
        Log "no $($script:AppDir): a swap was cut short; the previous Cinder is in $aside"
        Act "move $aside back to $($script:AppDir)" { Move-Whole $aside $script:AppDir } $aside
        return
    }
}

# A Cinder that an install put in place but didn't finish has this file in it (Put-App, Complete-Install). An app.old beside it is
# the Cinder that worked.
$CinderUnfinished = 'install-unfinished'
function Is-Unfinished([string]$App) { return [IO.File]::Exists((Raw-Path "$App\$CinderUnfinished")) }
# After a run that was stopped, or one that could not put the Cinder from before back: that one gets its place again. Throws when
# it can't. app is then as it was, or, when even that didn't work, in app.failed.
function Restore-OldApp {
    $app = $script:AppDir; $old = "$app.old"
    if (-not (Is-Unfinished $app) -or (Is-Unfinished $old) -or (Is-Link $app) -or (Is-Link $old) -or -not [IO.File]::Exists((Raw-Path "$old\Cinder.exe"))) { return }
    if (Lock-Held (Join-Path $script:CinderHome 'update.lock')) { throw "the Cinder from before is still in $old, and an update of Cinder is running. Try again in a few minutes" }
    Log "the install of the Cinder in $app was not finished; the one from before is in $old"
    Act "move $old back to $app" { Swap-OldApp $old; Clear-OldCopy "$app.failed" } $old
}
# $Old becomes app, and app becomes app.failed. When $Old can't move, app gets its name back.
function Swap-OldApp([string]$Old) {
    $app = $script:AppDir; $failed = "$app.failed"; $moved = $false
    try {
        [void](Set-Aside $failed)
        if (Is-There $app) { Move-Whole $app $failed; $moved = $true }
        Move-Whole $Old $app
    } catch {
        $why = "$_"
        if ($moved) { try { Move-Whole $failed $app } catch { Log "$failed stays there: $_" } }
        throw "The Cinder from before is still in $Old and could not go back ($why). Close programs that use a file in there or in $app, then run this again."
    }
}

# Gives a folder of Cinder's another name in the same folder, in one step: all of it has the new name afterwards, or nothing has
# changed. (When a file in it is open, Move-Item goes on file by file and stops halfway, and it puts a folder into one that is
# there.) Of a link only the link gets the name. It tries for a few seconds, as a virus scanner looks at new files.
function Move-Whole([string]$From, [string]$To) {
    if ((Split-Path $From) -ne (Split-Path $To)) { throw "$To is not in the same folder as $From" }
    for ($i = 1; ; $i++) {
        if (Is-There $To) { throw "$To is already there" }
        try { [IO.Directory]::Move((Raw-Path $From), (Raw-Path $To)); return }
        catch {
            $why = $_.Exception.GetBaseException()
            if ($i -ge 20 -or $why -is [IO.DirectoryNotFoundException]) {
                $file = Held-File $From
                throw $(if ($file) { "a program has $file open" } else { $why.Message })
            }
            Start-Sleep -Milliseconds 250
        }
    }
}
# A file in that folder that a program has open. '' when Windows doesn't say: it can also be a folder in there, or a right that is missing.
function Held-File([string]$Folder) {
    if (Is-Link $Folder) { return '' }
    try {
        foreach ($n in Files-In $Folder) {
            if (Is-Link "$Folder\$n") { continue }
            try { [IO.File]::Open((Raw-Path "$Folder\$n"), 'Open', 'Read', 'None').Dispose() }
            catch { if (($_.Exception.GetBaseException().HResult -band 0xffff) -in 32, 33) { return "$Folder\$n" } }   # (a sharing violation, a lock)
        }
    } catch { }
    return ''
}
# An install.ps1 before 0.96 could stop halfway between app and app.old, with some of Cinder's files in each and Cinder.exe in
# app.old. Everything that app doesn't have goes back into it. Not when both have the same file, or app is one that an install
# didn't finish: then these are two Cinders.
function Join-Halves {
    $app = $script:AppDir; $old = "$app.old"
    if ((Is-There "$app\Cinder.exe") -or (Is-Unfinished $app) -or -not [IO.File]::Exists((Raw-Path "$old\Cinder.exe")) -or (Is-Link $app) -or (Is-Link $old)) { return }
    if (Lock-Held (Join-Path $script:CinderHome 'update.lock')) { return }
    try { $back = @(Only-In $old $app) } catch { Log "$app has no Cinder.exe, and $old is not the rest of it: $_"; return }
    Log "$app has no Cinder.exe: a move was cut short; the rest of that Cinder is in $old"
    Act "move what is in $old back to $app" {
        try {
            # (Cinder.exe last: until then the next run goes on with this)
            foreach ($n in $back | Sort-Object { $_ -eq '\Cinder.exe' }) {
                $from = Raw-Path "$old$n"; $to = Raw-Path "$app$n"
                if ([IO.Directory]::Exists($from)) { [IO.Directory]::Move($from, $to) } else { [IO.File]::Move($from, $to) }
            }
            Remove-Hollow $old
        } catch { Log "some of it is still in ${old}: $_" }
    } $old
}
# What $From has and $To doesn't, as paths in both ("\_internal\a.dll"). Throws when both have the same file, or a link of one name.
function Only-In([string]$From, [string]$To, [string]$In = '') {
    foreach ($e in [IO.Directory]::GetFileSystemEntries((Raw-Path "$From$In"))) {
        $n = "$In\$([IO.Path]::GetFileName($e))"
        if (-not (Is-There "$To$n")) { $n; continue }
        foreach ($d in $From, $To) { if ((Is-Link "$d$n") -or -not [IO.Directory]::Exists((Raw-Path "$d$n"))) { throw "$n is in both" } }
        Only-In $From $To $n
    }
}
# Removes a folder that has nothing in it but empty folders.
function Remove-Hollow([string]$Folder) {
    foreach ($d in [IO.Directory]::GetDirectories((Raw-Path $Folder))) { $sub = "$Folder\$([IO.Path]::GetFileName($d))"; if (-not (Is-Link $sub)) { Remove-Hollow $sub } }
    try { [IO.Directory]::Delete((Raw-Path $Folder), $false) } catch { }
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
    try {   # (not Get-Content: without a mark Windows PowerShell 5.1 reads UTF-8 as the system's code page)
        $text = [IO.File]::ReadAllText($Path)
        if ($text -match '^\s*\{') { return $text | ConvertFrom-Json }
    } catch { }
    return $null
}

# A field of a record's entry, $null when it is not there (a record can be incomplete).
function Prop($Obj, [string]$Name) {
    if ($Obj -is [hashtable]) { return $Obj[$Name] }
    if ($null -ne $Obj -and $Obj.PSObject.Properties[$Name]) { return $Obj.$Name }
    return $null
}

# Saves a file before something takes its place, as patcher/keep.py: a backup is written once, read back, and
# never written over. Names gives the name to try for 0, 1, 2, ...; returns the copy's path. When it cannot be
# written it throws, and the caller changes nothing.
function Keep-Once([string]$Src, [string]$Folder, [scriptblock]$Names, [string[]]$Reserved = @()) {
    [void][IO.Directory]::CreateDirectory($Folder)
    $want = [Convert]::ToBase64String([IO.File]::ReadAllBytes($Src))
    for ($n = 0; $n -lt 1000; $n++) {
        $to = Join-Path $Folder (& $Names $n)
        # (a name the record has is that shortcut's, also when its file is gone)
        if ($Reserved -contains $to -or (Test-Path -LiteralPath $to)) { continue }
        try { $f = New-Object IO.FileStream $to, ([IO.FileMode]::CreateNew) } catch { if (Test-Path -LiteralPath $to) { continue }; throw }
        try {
            try { $b = [Convert]::FromBase64String($want); $f.Write($b, 0, $b.Length); $f.Flush($true) } finally { $f.Dispose() }
            if ([Convert]::ToBase64String([IO.File]::ReadAllBytes($to)) -cne $want) { throw "the backup $to does not read back as it was written" }
        } catch { $why = $_; try { [IO.File]::Delete($to) } catch { }; throw $why }   # this run's own, unfinished
        return $to
    }
    throw "too many backups in $Folder"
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
    # A broken file is read as empty and gets replaced: a copy stays. What was taken over is then found
    # by looking at the shortcuts and discord:// themselves (Restore-EntryPoints).
    foreach ($f in @(@($script:RecordPath, $script:Record), @($script:LauncherCfg, $script:LCfg))) {
        if ($script:Away -or $f[1].Count -or -not (Test-Path -LiteralPath $f[0]) -or (Read-Json $f[0])) { continue }
        $leaf = Split-Path -Leaf $f[0]
        Act "keep the unreadable $($f[0]) as $leaf.broken" { [void](Keep-Once $f[0] $script:CinderHome { param($n) "$leaf.broken" + $(if ($n) { "-$n" }) }) }
        # (what it said about updates is lost: Cinder then asks first, launcher/updater.py mode_of)
        if ($f[0] -eq $script:LauncherCfg) { $script:LCfg['updates'] = 'notify' }
    }
    if ($script:Away) { $script:Record = @{}; $script:LCfg = @{}; $script:InstalledVersion = $null; return }   # (Main: somebody else's folder)
    # (written by an install.ps1 that took a -Dir as it was typed)
    foreach ($f in @(@($script:Record, 'phoenix_owned'), @($script:LCfg, 'source'))) {
        if (-not $f[0][$f[1]]) { continue }
        $full = Full-Path ([string]$f[0][$f[1]])
        if ($full) { $f[0][$f[1]] = $full } else { $f[0].Remove($f[1]) }
    }
    $script:InstalledVersion = $null
    $vt = Join-Path $script:AppDir 'version.txt'
    # (one whose install wasn't finished doesn't count: the record has the one before it)
    if ((Test-Path -LiteralPath $vt) -and -not (Is-Unfinished $script:AppDir)) { $script:InstalledVersion = (Get-Content -LiteralPath $vt -Raw).Trim() }
    elseif ($script:Record['version']) { $script:InstalledVersion = $script:Record['version'] }
    # (for Older-Release: after an install that didn't end there are two)
    $script:Versions = @(foreach ($d in $script:AppDir, "$($script:AppDir).old") {
        if ([IO.File]::Exists((Raw-Path "$d\Cinder.exe")) -and [IO.File]::Exists((Raw-Path "$d\version.txt"))) { try { [IO.File]::ReadAllText((Raw-Path "$d\version.txt")).Trim() } catch { Log "$d\version.txt: $_" } }
    })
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
        if ($n -and $n -eq (Split-Path -Leaf $n) -and $n -match '\.exe$' -and (Test-Path -LiteralPath (Join-Path $Folder $n) -PathType Leaf)) { return $n }
    } catch { }
    foreach ($n in @($script:AppExe, 'Discord.exe', 'DiscordPTB.exe', 'DiscordCanary.exe')) {
        if ($n -and (Test-Path -LiteralPath (Join-Path $Folder $n) -PathType Leaf)) { return $n }
    }
    return $script:AppExe
}

# ---- Phoenix: a folder holding phoenix-<a.b.c>\Discord.exe (Discord's own, or Cinder's; PTB's
# and canary's have DiscordPTB.exe, DiscordCanary.exe)
function Phoenix-Builds([string]$Source) {
    if (-not $Source -or -not (Test-Path -LiteralPath $Source)) { return @() }
    $out = @()
    foreach ($d in Get-ChildItem -LiteralPath $Source -Directory -ErrorAction SilentlyContinue) {
        if ($d.Name -match '^phoenix-(\d+)\.(\d+)\.(\d+)$' -and (Test-Path -LiteralPath (Join-Path $d.FullName (App-Exe $d.FullName)) -PathType Leaf)) {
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

# Whether the Discord in Cinder's folder only stands in for Discord's own app (launcher/cinder.py renewed_source), which is here too.
# An uninstall forgets launcher.json, but the launcher's mark stays with the folder.
function Stands-In {
    if ($script:LCfg['source'] -or -not (Current-Build $script:DiscordDir)) { return $false }
    return [bool]($script:LCfg['own_app'] -or (Test-Path -LiteralPath (Join-Path $script:OwnedDefault '.cinder-renewed') -PathType Leaf))
}

function Find-Phoenix {
    $script:Phx = $null; $script:PhxVersion = $null; $script:PhxOwned = $null; $script:PhxHow = $null; $script:PhxChannel = $null
    $cands = @()
    if ($Phoenix) {
        $p = Full-Path $Phoenix
        if ($p -and (Split-Path -Leaf $p) -match '^phoenix-\d') { $p = Split-Path $p }
        $cands += , @($p, '-Phoenix')
    }
    if ($script:LCfg['source']) { $cands += , @($script:LCfg['source'], 'launcher.json') }
    # (one that only stands in for Discord's own app is the launcher's to use, while there is that app: launcher/cinder.py renewed_source)
    if (-not (Stands-In)) { $cands += , @($script:OwnedDefault, 'installed by Cinder') }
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

# The PTB or canary app Cinder downloaded is gone, and Find-Phoenix found Discord's own (stable) app instead: not used unasked,
# so Choose-Phoenix says what to do. Who changed to Discord's own app has no "source" in launcher.json any more.
function Forget-OtherApp {
    $owned = $script:Record['phoenix_owned']
    if ($Phoenix -or $Channel -or $script:PhxHow -ne "Discord's own install" -or $script:Record['channel'] -notin 'ptb', 'canary') { return }
    if (-not $owned -or $script:LCfg['source'] -ne $owned -or @(Phoenix-Builds $owned).Count) { return }
    Log "the $($script:Record['channel']) app in $owned is gone: not changing to $($script:Phx)"
    $script:Phx = $null; $script:PhxVersion = $null; $script:PhxOwned = $null; $script:PhxHow = $null; $script:PhxChannel = $null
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

# For the watcher (launcher/cinder.py patient_call), which stops a check without news: that it goes on, and whether the user was asked.
function Send-News {
    if ($env:CINDER_CHECK_NEWS) { try { [IO.File]::WriteAllText($env:CINDER_CHECK_NEWS, $(if ($script:Asked) { 'asked' } else { 'download' })) } catch { } }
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
        $script:Began = $true   # (no connection ends before this)
        $whole = $false
        $out = [IO.File]::Create($Dest)
        $hasher = [Security.Cryptography.SHA256]::Create()
        $buf = New-Object byte[] 262144
        $got = [long]0; $lastGot = [long]0; $lastMs = 0; $speed = 0.0; $newsMs = -30000
        $sw = [Diagnostics.Stopwatch]::StartNew()
        try {
            while (($n = $in.Read($buf, 0, $buf.Length)) -gt 0) {
                $out.Write($buf, 0, $n)
                [void]$hasher.TransformBlock($buf, 0, $n, $null, 0)
                $got += $n
                $ms = $sw.ElapsedMilliseconds
                if ($ms - $lastMs -ge 500) { $speed = ($got - $lastGot) * 1000.0 / ($ms - $lastMs); $lastGot = $got; $lastMs = $ms }
                if ($ms - $newsMs -ge 30000) { Send-News; $newsMs = $ms }
                Tick (Bar $got $Size $speed)
            }
            [void]$hasher.TransformFinalBlock($buf, 0, 0)
            $out.Dispose()   # (writes the rest: a full disk can show only here)
            $whole = $true
        } finally {
            try { $out.Dispose() } catch { }
            $in.Dispose(); if ($resp) { $resp.Close() }
            if (-not $whole) { Remove-Item -LiteralPath $Dest -Force -ErrorAction SilentlyContinue }   # at once: the log needs room too
        }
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
    try {
        $said = $proc.StandardError.ReadToEndAsync()
        if (-not $proc.WaitForExit(15000)) { $proc.Kill(); Log "ssh-keygen doesn't answer"; return $false }   # (in an SSH session on Windows 11 it never ends)
        return $said.Result -notmatch "option -- '?Y"
    } finally { $proc.Dispose() }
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

# Compat BUILD: @{ status = ok|partial|bad|unlisted; cinder; gate; unlisted = pause|try }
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
    foreach ($v in @($script:Versions) + $script:InstalledVersion) {
        $mine = ([string]$v -split '[+-]')[0]
        if ($mine -match '^\d+\.\d+\.\d+\z' -and -not (Version-Ge $script:Release $mine)) { $script:InstalledVersion = $v; return $true }   # (the one that the message names)
    }
    return $false
}

function Supported([string]$Build) {
    $c = Compat $Build
    if ($c.status -eq 'ok' -or $c.status -eq 'partial') { return (Version-Ge $script:Release $c.cinder) }
    return $c.status -ne 'bad' -and $c.unlisted -eq 'try'
}

# Why Cinder may patch this Discord build ('': it may not, or not yet). launcher.json "allowed" keeps the answer
# for the launcher, which patches a new build only then (launcher/cinder.py may_build).
function Allowed-By([string]$Build) {
    $c = Compat $Build
    if ($c.status -eq 'bad') { return '' }
    if (Supported $Build) { return 'list' }
    if ($c.status -ne 'unlisted') { return '' }
    if ($Build -eq $script:Record['tried'] -and $Build -ne $script:LCfg['paused']) { return 'try' }   # (paused since: a map can end that)
    if (Map-Fits $Build) { return 'map' }
    return ''
}
function Allow([string]$Build, [string]$By) {
    $a = $script:LCfg['allowed']
    if ($a -isnot [hashtable]) { $a = To-Hash $a }
    $a[$Build] = $By
    $script:LCfg['allowed'] = $a
}

# Reads launcher.json again: it can have changed during a download or a question. $false: it can't be read now, or
# is gone, and then nothing older may be written over it.
function Reload-Settings {
    for ($n = 0; $n -lt 4; $n++) {
        if ($n) { Start-Sleep -Milliseconds 200 }
        $now = Read-Json $script:LauncherCfg
        if ($null -ne $now) { $script:LCfg = To-Hash $now; return $true }
    }
    return $false
}

# Shortly before Cinder's copy of Discord's own app stops working: gets the new version into Cinder's folder, unless Discord's
# own app has it by now ($Here). Discord's own folder is never changed, and "source" stays as it is: the launcher uses the new
# one once all of it is here (launcher/cinder.py mark_renewed).
function Renew-Discord([string]$Build, [string]$By, [bool]$Here) {
    if (-not $Here) {
        # First: whatever is in that folder doesn't count as the Discord of this PC (Find-Phoenix)
        if (-not (Reload-Settings)) { Fail "Cinder's settings can't be read now. Cinder tries again later." }
        $script:LCfg['own_app'] = $true
        Save-Json $script:LauncherCfg $script:LCfg
        $marked = Test-Path -LiteralPath (Join-Path $script:OwnedDefault '.cinder-phoenix') -PathType Leaf
        # (it can be here already: the PC went off after the download)
        if ($marked -and @(Phoenix-Builds $script:OwnedDefault | Where-Object { $_.Version -eq $Build }).Count) { $script:Phx = $script:OwnedDefault }
        else { Update-OwnedPhoenix }
        if (-not @(Phoenix-Builds $script:Phx | Where-Object { $_.Version -eq $Build }).Count) { Fail "Discord $Build isn't there after its download." }
        # (now its files are here: a map for this version that doesn't fit them is none. They stay, so that they aren't downloaded again)
        if ($By -eq 'map' -and -not (Map-Fits $Build)) { Say "Discord ${Build}: its patch map doesn't fit it, so Cinder doesn't use it yet."; return }
    }
    if (-not (Reload-Settings)) { Fail "Cinder's settings can't be read now. Cinder tries again later." }
    $script:LCfg.Remove('pin')
    Allow $Build $By
    Save-Json $script:LauncherCfg $script:LCfg
    $script:Record['discord_build'] = $Build; Save-Json $script:RecordPath $script:Record
    Say "Discord ${Build}: Cinder uses it from the next start on."
}

# Downloads the Discord $Build that Cinder installs itself. The pause and the pin are for the one that runs now, so
# they go only once $Build is there. $Pause: the build that Cinder is paused for then.
function Get-NewDiscord([string]$Build, [string]$Pause) {
    Update-OwnedPhoenix
    if (-not (Phoenix-Builds $script:Phx | Where-Object { $_.Version -eq $Build })) { return }
    if (-not (Reload-Settings)) { Say "Cinder's settings can't be read now, so they stay as they are."; return }
    $script:LCfg.Remove('pin')
    if ($Pause) { $script:LCfg['paused'] = $Pause } else { $script:LCfg.Remove('paused') }
    Save-Json $script:LauncherCfg $script:LCfg
}

# launcher.json's pin names a Discord build that is still there: the launcher uses that one (pick_build).
function Pin-Works([string]$Not) {
    $pin = $script:LCfg['pin']
    return [bool]($pin -and $pin -ne "phoenix-$Not" -and (Phoenix-Builds $script:Phx | Where-Object { $_.Name -eq $pin }))
}

# Whether a signed patch map fits this installed Discord build exactly. The installed Cinder.exe checks it
# (signature, Discord's files, what Cinder can't do without). An older one doesn't know the option: no.
function Map-Fits([string]$Build) {
    $exe = Join-Path $script:AppDir 'Cinder.exe'
    if (-not (Test-Path -LiteralPath $exe)) { return $false }
    try {
        $global:LASTEXITCODE = 1
        & $exe --map-check $Build --source $script:Phx | Out-Null
        $fits = $LASTEXITCODE -eq 0
    } catch { Log "looking for a patch map: $_"; $fits = $false }
    Log "patch map for Discord ${Build}: $(if ($fits) { 'fits' } else { 'none that fits' })"
    return $fits
}

# ===================================================================== Phoenix downloads

# The channel this run may take Discord builds from: the one named with -Channel (a PTB/canary Cinder's
# own), else the one Cinder's downloaded app is from (install.json's when that app is gone). "pinned" is
# a tested build of stable.
function Own-Channel {
    if ($Channel) { return $Channel }
    $c = if ($script:Phx) { $script:PhxChannel } else { $script:Record['channel'] }
    if ($c -eq 'ptb' -or $c -eq 'canary') { return $c }
    return 'stable'
}

# Is the release's tested build one that -Update moves Cinder's own Phoenix to? The tested builds are
# stable's, so a PTB or canary app never moves to one.
function Pinned-Newer([string]$Pinned) {
    return [bool]($script:PhxOwned -and $Pinned -and (Own-Channel) -eq 'stable' -and ([version]$Pinned -gt [version]$script:PhxVersion))
}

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
                Pinned = ($b.Name -eq $d.Value.pin); Channel = 'pinned'; Latest = '' }
        }
        $offers = @($offers | Sort-Object { -not $_.Pinned })
    }
    $chs = if ($Channel) { @($Channel) } else { @('stable', 'ptb', 'canary') }
    foreach ($ch in $chs) {
        # (an answer without a package, or without its version or hash, throws in strict mode: only this channel is left out)
        try {
            $j = (Get-Text "$($DiscordApi)?channel=$ch&platform=win&arch=$cdn") | ConvertFrom-Json
            $url = $j.full.url; $v = $j.full.host_version -join '.'; $sha = $j.full.package_sha256
        } catch { Log "latest $ch`: $($_.Exception.Message)"; continue }
        if (-not $url) { Log "skipping $ch`: no package in Discord's answer"; continue }
        if (-not (Discord-UrlOk $url)) { Say-PassedOver "Discord's latest $ch version" $url; continue }
        if (($url -replace '^https://[^/]+') -notlike "/distro/phoenix/$ch/*") { Log "skipping $ch`: $url is not a package of this channel"; $script:WrongAnswers += $ch; continue }
        $at = $url -replace '^https://[^/]+'   # the same package, whichever of the servers it is on
        $listed = $offers | Where-Object { ($_.Url -replace '^https://[^/]+') -ceq $at } | Select-Object -First 1
        if ($listed) { $listed.Latest = $ch; continue }   # (the release's list has it, with the package it was tested with)
        $sup = Supported $v
        $t = if ($sup) { "supported by Cinder $($script:Release)" } elseif ((Compat $v).status -eq 'bad') { "doesn't work with Cinder yet" } else { 'not tested with Cinder yet' }
        $offers += [pscustomobject]@{ Label = "Latest ${ch}: Phoenix $v ($t)"; Version = $v; Url = $url; Sha = $sha
            Size = [long]0; Supported = $sup; Pinned = $false; Channel = $ch; Latest = $ch }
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
    # The PTB or canary app Cinder downloaded is gone: only that channel again, never another one unasked.
    $own = Own-Channel
    $gone = -not $script:Phx -and -not $Channel -and $own -ne 'stable'
    if (($Channel -or $gone) -and $script:WrongAnswers -contains $own -and -not ($own -eq 'stable' -and $offers.Count)) {   # (stable has the release's tested build)
        Fail "Discord's answer for its $own channel names a package of another channel. Nothing was changed. Try again later."
    }
    if ($offers.Count -eq 0) { if ($script:Phx) { return }; Fail "Check your connection and try again. If no download appears, Discord may not offer its new app for $($script:OsArch) yet." }
    $labels = @($offers | ForEach-Object { 'Download ' + $_.Label })
    $labels += $(if ($script:Phx) { "Keep Phoenix $($script:PhxVersion)" } else { 'Cancel and install Discord yourself, then rerun this installer' })
    # The default: with -Channel, that channel's latest build, which can be the pinned one too (Latest says it; for stable
    # the pinned one also when Discord names none and there is no app yet); else the pinned build (the one this
    # release was tested with) if Cinder supports it, else the newest build Cinder supports.
    $pinOk = $offers | Where-Object { $_.Pinned -and $_.Supported } | Select-Object -First 1
    $latest = $offers | Where-Object { $Channel -and $_.Latest -eq $Channel } | Select-Object -First 1
    $ok = if ($latest) { $latest }
        elseif ($gone) { $offers | Where-Object { $_.Latest -eq $own -and $_.Supported } | Select-Object -First 1 }
        elseif ($Channel) { if ($Channel -eq 'stable' -and -not $script:Phx) { $pinOk } }
        elseif ($pinOk) { $pinOk }
        else { $offers | Where-Object { $_.Supported } | Sort-Object { [version]$_.Version } -Descending | Select-Object -First 1 }
    # Never back to an older build of the same channel by itself: a repair or an update keeps the app that is there, and so
    # does an install over Cinder's own app.
    $same = $script:PhxChannel -eq $Channel -or ($Channel -eq 'stable' -and $script:PhxChannel -notin 'ptb', 'canary')
    if (($Repair -or $Update -or $script:PhxOwned) -and $ok -and $Channel -and $same -and $script:PhxVersion -and [version]$ok.Version -lt [version]$script:PhxVersion) {
        $ok = $null
        if (-not (Supported $script:PhxVersion)) {
            Say "  Cinder $($script:Release) does not support Discord $($script:PhxVersion) yet. It stays, because the other build is older. To go back to it, run this installer without -Yes and choose it."
        }
    }
    # (-Update never asks which channel; -Repair and an install do with -Detailed)
    if ($gone -and ($Update -or -not ($script:Detailed -and $script:Interactive))) {
        if (-not $ok) {
            $n = @{ ptb = 'PTB'; canary = 'Canary' }[$own]
            Say ''
            if (-not ($offers | Where-Object { $_.Latest -eq $own })) {
                Say-Para "Discord gave no $n build. Try again later. To use the stable app instead, run this installer with -Channel stable."
                Fail "The Discord $n app that Cinder downloaded is gone, and Discord gave no new one. Nothing was changed."
            }
            Say-Para ("Cinder $($script:Release) does not support a current $n build yet. To install $n again anyway, run this installer with -Channel $own " +
                "(Cinder $n is then its own app). To use the stable app instead, run it with -Channel stable.")
            Fail "The Discord $n app that Cinder downloaded is gone. Nothing was changed."
        }
        $pick = [array]::IndexOf($offers, $ok) + 1
    } elseif ($Update -and -not $Channel) {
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

    Check-Dir
    $script:PickPhx = $offers[$pick - 1]
    if (-not $script:PickPhx.Size) { $script:PickPhx.Size = Head-Size $script:PickPhx.Url }
    $script:WantPhoenix = $true
}

# Brotli: .NET's BrotliStream (PowerShell 7), else pwsh, brotli.exe or node, else Cinder.exe from
# the release's zip (Cinder.exe --expand-brotli), which a stock Windows with only Windows PowerShell
# 5.1 needs. Tests: CINDER_TEST_NO_DECODER=1 in a dry run hides all but Cinder.exe.
# Decided once: the plan downloads Cinder.exe early when it is the one that unpacks.
function Brotli-Decoder {
    if (-not $script:Decoder) { $script:Decoder = Find-Decoder }
    return $script:Decoder
}

function Find-Decoder {
    if ($DryRun -and $env:CINDER_TEST_NO_DECODER -eq '1') { return @{ how = 'cinder' } }
    if ('System.IO.Compression.BrotliStream' -as [type]) { return @{ how = 'dotnet' } }
    foreach ($n in 'pwsh', 'brotli', 'node') {
        $c = Get-Command $n -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
        if ($c -and ($n -ne 'pwsh' -or (Pwsh-Starts $c.Source))) { return @{ how = $n; exe = $c.Source } }
    }
    return @{ how = 'cinder' }
}

# A pwsh from the Store can be there and still be refused ("Access is denied"), or never get ready.
function Pwsh-Starts([string]$Exe, [int]$Wait = 30000) {
    try {
        # not Start-Process: Windows PowerShell opens the process again after that, and has no exit code when it has already ended
        $how = New-Object Diagnostics.ProcessStartInfo $Exe, '-NoProfile -NonInteractive -Command "exit 7"'
        $how.UseShellExecute = $false
        $p = [Diagnostics.Process]::Start($how)
        if (-not $p.WaitForExit($Wait)) {
            try { $p.Kill() } catch { }
            $why = "no answer in $($Wait / 1000) seconds"
        } elseif ($p.ExitCode -eq 7) { return $true }
        else { $why = "exit $($p.ExitCode)" }
    } catch { $why = $_.Exception.Message }
    Log "pwsh does not start, so it is not used: $why"
    return $false
}

# Runs a program that unpacks something (a decoder, tar).
# Keep the original process handle as in Pwsh-Starts. A quick decoder can exit before
# Windows PowerShell looks up the process again, leaving the installer with no exit code.
function Invoke-Decoder([string]$Exe, [string[]]$Parts, [string]$Text, [string]$Out, [string]$Source = '') {
    $how = New-Object Diagnostics.ProcessStartInfo $Exe, ($Parts -join ' ')
    $how.UseShellExecute = $false
    if ($Source) {   # pass the two paths to pwsh as data, including any apostrophes
        $how.EnvironmentVariables['CINDER_BROTLI_SOURCE'] = $Source
        $how.EnvironmentVariables['CINDER_BROTLI_OUTPUT'] = $Out
    }
    $p = [Diagnostics.Process]::Start($how)
    try { Wait-Process-Ticking $p $Text $Out } finally { $p.Dispose() }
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
            $cmd = '$ErrorActionPreference=''Stop'';$s=[IO.File]::OpenRead($env:CINDER_BROTLI_SOURCE);$d=[IO.File]::Create($env:CINDER_BROTLI_OUTPUT);$b=New-Object IO.Compression.BrotliStream($s,[IO.Compression.CompressionMode]::Decompress);$b.CopyTo($d);$d.Dispose();$s.Dispose()'
            Invoke-Decoder $d.exe @('-NoProfile', '-NonInteractive', '-Command', $cmd) 'unpacking (pwsh)' $Out $In
        }
        'brotli' { Invoke-Decoder $d.exe @('-d', '-f', '-o', "`"$Out`"", "`"$In`"") 'unpacking (brotli)' $Out }
        'node' {
            $js = "require('fs').createReadStream(process.argv[1]).pipe(require('zlib').createBrotliDecompress()).pipe(require('fs').createWriteStream(process.argv[2]))"
            Invoke-Decoder $d.exe @('-e', "`"$js`"", "`"$In`"", "`"$Out`"") 'unpacking (node)' $Out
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

# The folder $Path is once links, short names and other drive letters are followed. What isn't there yet stays as
# it is written. $null: can't tell.
function Real-Folder([string]$Path) {
    try {
        if (-not ('CinderInstall.Folder' -as [type])) {
            Add-Type -Namespace CinderInstall -Name Folder -MemberDefinition @'
[DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
static extern Microsoft.Win32.SafeHandles.SafeFileHandle CreateFileW(string name, uint access, uint share, IntPtr security, uint disposition, uint flags, IntPtr template);
[DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
static extern uint GetFinalPathNameByHandleW(Microsoft.Win32.SafeHandles.SafeFileHandle file, System.Text.StringBuilder path, uint size, uint flags);
// null: it can't be opened
public static string Final(string folder) {
    using (var h = CreateFileW(folder, 0, 7, IntPtr.Zero, 3, 0x02000000, IntPtr.Zero)) {
        if (h.IsInvalid) return null;
        var path = new System.Text.StringBuilder(32768);
        uint n = GetFinalPathNameByHandleW(h, path, 32768, 0);
        return n == 0 || n >= 32768 ? null : path.ToString();
    }
}
'@
        }
        $at = [IO.Path]::GetFullPath(($Path -replace '^\\\\\?\\(?=[A-Za-z]:)', '')).TrimEnd('\')
        $rest = ''
        while ($at) {
            $real = [CinderInstall.Folder]::Final("$at\")
            if ($real) { return ($real -replace '^\\\\\?\\(?=[A-Za-z]:)', '').TrimEnd('\') + $rest }
            # there, but no folder that opens (a file, a link to nowhere)
            try { [void][IO.File]::GetAttributes($at); return $null }
            catch { $e = $_.Exception.GetBaseException(); if ($e -isnot [IO.FileNotFoundException] -and $e -isnot [IO.DirectoryNotFoundException]) { return $null } }
            $up = [IO.Path]::GetDirectoryName($at)
            if (-not $up) { return $null }
            $rest = '\' + [IO.Path]::GetFileName($at) + $rest
            $at = $up.TrimEnd('\')
        }
    } catch { Log "can't tell what folder $Path is: $_" }
    return $null
}

# Why Discord can't be downloaded into $Folder ('': it can). Cinder replaces and deletes its own folders with every
# install, update and uninstall; of what is in there only the normal place for Discord is left alone.
function Dir-Problem([string]$Folder) {
    $cinder = Join-Path $script:LocalAppData 'Cinder'   # (PTB's and Canary's Cinder are in there too)
    $at = Real-Folder $Folder; $own = Real-Folder $cinder
    if (-not $at -or -not $own) { return "Setup can't tell what folder $(Short $Folder) is, so Discord can't be downloaded there." }
    if ($at -eq (Real-Folder (Join-Path $script:CinderHome 'phoenix'))) { return '' }
    # (it can be this PC's own disk under another name, so nobody can tell whether it is in Cinder's folder)
    if ($at -match '^\\\\(\?\\UNC\\|[^?.\\])') { return "Discord can't be downloaded to $(Short $Folder): that is a network folder. Choose one on a drive of this PC." }
    # (as it is written too: app itself may be a link)
    if ((In-Folder $Folder $cinder) -ne $true -and -not "$at\".StartsWith("$own\", [StringComparison]::OrdinalIgnoreCase)) { return '' }
    return "Discord can't be downloaded to $(Short $Folder): that is in Cinder's own folder, where Cinder replaces and deletes files."
}

# Checks -Dir before a download into it: another folder is asked for until one is good. Nobody to ask: the normal place.
function Check-Dir {
    if (-not $script:Dir) { return }
    $normal = Join-Path $script:CinderHome 'phoenix'
    $d = $script:Dir
    while ($true) {
        try {
            $provider = $null; $drive = $null
            $full = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($d.Trim(' "'), [ref]$provider, [ref]$drive)
            $why = if ($provider.Name -eq 'FileSystem') { Dir-Problem $full } else { "$d is not a folder." }
        } catch { $why = "Setup can't tell what folder $d is, so Discord can't be downloaded there." }
        if (-not $why) { break }
        Log $why
        W ''; Say-Para $why
        if (-not $script:Interactive -or $Update) { $full = $normal; Say "  It goes to $(Short $normal) instead."; break }
        W "  Another folder (Enter for $(Short $normal)): " -NoNewline
        $d = [Console]::ReadLine()
        if ([string]::IsNullOrWhiteSpace($d)) { $full = $normal; break }
    }
    Log "folder for Discord: $full"
    if ($full.Length -gt 3) { $full = $full.TrimEnd('\') }
    $script:Dir = $script:OwnDir = $script:OwnedDefault = $full
}

# Another tar on the PATH, for a Windows that came without one: its full path, as in Find-Decoder.
function Find-Tar {
    $c = Get-Command tar -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if (-not $c) { throw 'This Windows has no tar program, which unpacks the Discord download. Install the latest Windows updates, then run the installer again.' }
    return $c.Source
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
    if (-not (Test-Path -LiteralPath $tarExe)) { $tarExe = Find-Tar }
    # (not Start-Process: a small package is unpacked before Windows PowerShell has looked up the process again)
    Invoke-Decoder $tarExe @('-x', '-f', "`"$tar`"", '-C', "`"$un`"", '--strip-components=1', 'files') 'unpacking (tar)' ''
    if (-not (Test-Path -LiteralPath (Join-Path $un (App-Exe $un)))) { throw "The Discord download is missing $(App-Exe $un). Run the installer again." }
    $target = if ($script:OwnDir) { $script:OwnDir } elseif ($script:PhxOwned) { $script:PhxOwned } else { $script:OwnedDefault }
    if (-not $DryRun) { (Get-Place $target).Dispose() }   # (what is deleted below has to be in this very folder)
    if ((Test-Path -LiteralPath $target) -and -not (Test-Path -LiteralPath (Join-Path $target '.cinder-phoenix')) -and
        (Get-ChildItem -LiteralPath $target -Force | Select-Object -First 1)) {
        throw "$target contains other files. Setup left them untouched. Use -Dir to choose an empty folder."
    }
    $dest = Join-Path $target "phoenix-$($o.Version)"; $part = "$dest.partial"
    Act "create $target and move the unpacked Phoenix to $dest" {
        New-Item -ItemType Directory -Force -Path $target | Out-Null
        if ((Is-There $dest) -and (Discord-Runs $dest) -ne $false) { throw "Discord is open, and it runs from $dest or may do so. Close it, then try again" }
        Remove-Whole $dest $target
        Remove-Whole $part $target
        # (first: without it, what a power cut leaves here would count as somebody's, and the next run would stop at it)
        if (-not (Is-There (Join-Path $target '.cinder-phoenix'))) { [IO.File]::WriteAllText((Join-Path $target '.cinder-phoenix'), "$($o.Version)`n$($o.Channel)`n") }
        # (it can come from another drive, file by file: only a whole one gets the name that counts)
        try { Move-Item -LiteralPath $un $part; Move-Whole $part $dest } catch { $why = $_; Remove-Unused $part $target; throw $why }
        [IO.File]::WriteAllText((Join-Path $target '.cinder-phoenix'), "$($o.Version)`n$($o.Channel)`n")
    }
    Act "point $target\install-state\phoenix.toml at $($o.Version)" {
        New-Item -ItemType Directory -Force -Path (Join-Path $target 'install-state') | Out-Null
        Set-Content -LiteralPath (Join-Path $target 'install-state\phoenix.toml') -Value "next = `"$($o.Version)`"" -Encoding ASCII
        # older builds this script installed (Cinder's launcher keeps its own copies)
        Remove-OldBuilds $target $o.Version
    }
    $script:Phx = $target; $script:PhxOwned = $target; $script:PhxVersion = $o.Version; $script:PhxChannel = $o.Channel
}
# Removes the builds in there that are not needed now that $New is in. Not one that runs. A check (-CheckUpdate) also keeps
# the one before this: the user can open that at any moment ("Open Discord without Cinder now"). It goes with the next version.
function Remove-OldBuilds([string]$Target, [string]$New) {
    foreach ($b in Phoenix-Builds $Target) {
        if ($b.Version -eq $New -or ($CheckUpdate -and $b.Version -eq $script:PhxVersion)) { continue }
        $old = "$($Target.TrimEnd('\'))\$($b.Name)"
        # Asked before each one: deleting takes a while, and Discord can be opened meanwhile
        $any = Discord-Runs $Target; $it = Discord-Runs $old
        if ($null -eq $any -or $null -eq $it) { Log "older builds of Discord stay: one is open, and it is not clear from which folder"; return }
        if (-not $it) { Remove-Unused $old $Target }
    }
}
# Whether a Discord runs from this folder. $null: can't tell, as Windows doesn't say where one runs from (it was started
# as administrator, for example), or one is in this folder but was started through a link.
function Discord-Runs([string]$Folder) {
    $top = $Folder.TrimEnd('\'); $runs = $false; $unsure = $false
    foreach ($p in Get-Process -Name Discord, DiscordPTB, DiscordCanary -ErrorAction SilentlyContinue) {
        $path = $null; try { $path = $p.Path } catch { }
        if (-not $path) {
            $ended = $false; try { $ended = $p.HasExited } catch { }
            if (-not $ended) { $unsure = $true }
            continue
        }
        if ($path.StartsWith("$top\", [StringComparison]::OrdinalIgnoreCase)) { $runs = $true; continue }
        $real = Real-Path $path; $in = Real-Path $top
        if (-not $real -or -not $in -or $real.StartsWith("$in\", [StringComparison]::OrdinalIgnoreCase)) { $unsure = $true }
    }
    if ($unsure) { return $null }
    return $runs
}
# Where a path really is, with every link on the way resolved. Empty: can't tell, or it isn't there.
function Real-Path([string]$Path) {
    try { Load-Remover; return [CinderRemover2]::Final($Path).TrimEnd('\') } catch { return '' }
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
    Assert-NoDiscord
    Banner 'installer - windows'
    Load-Manifest
    if (Older-Release) {
        $said = "Cinder $($script:InstalledVersion) is installed. The download server offers an older one ($($script:Release))"
        if ($Update -and -not (Is-Unfinished $script:AppDir)) { Section 'Up to date'; Say "  $said, so nothing changes."; return }
        Fail "$said. Nothing was changed. To go back to the older one, uninstall Cinder first (your settings, plugins and themes stay), then install it."
    }
    Find-Phoenix
    Forget-OtherApp
    Assert-NotInBuilds
    Show-Facts
    if ($script:Man.missing -contains $script:OsArch) {
        Section 'Not available yet'
        Say "  Cinder $($script:Release) is not available for $($script:OsArch) yet."
        if ($script:Arch -eq 'aarch64') { Say '  This release requires an x64 PC.' }
        throw [System.OperationCanceledException]::new('not available')
    }
    $app = Asset 'app'; $rt = Asset 'runtime'
    if (-not $app -or -not $rt) { Fail "the manifest lists no Cinder.exe/$($CinderAppDll) for $($script:OsArch)" }
    $self = $script:Man.files | Where-Object { $_.role -eq 'script' -and $_.name -eq 'install.ps1' } | Select-Object -First 1
    if (-not $self) { Fail 'the manifest lists no install.ps1' }

    $pinned = $null
    $d = $script:Man.discord.PSObject.Properties[$script:OsArch]
    if ($d -and $d.Value.pin) { $pinned = $d.Value.pin }
    $pinnedNewer = Pinned-Newer $pinned
    # the build Do-CheckUpdate found on the app's own channel
    $offeredNewer = $script:PhxOwned -and $script:PickPhx -and ([version]$script:PickPhx.Version -gt [version]$script:PhxVersion)
    # (with no Discord app there, there is something to do: Choose-Phoenix)
    if ($Update -and $script:Phx -and $script:Record['version'] -and $script:InstalledVersion -eq $script:ReleaseBuild -and -not $pinnedNewer -and -not $offeredNewer -and -not (Is-Unfinished $script:AppDir)) {
        Section 'Up to date'; Say "  Cinder $($script:ReleaseBuild) is installed."; return
    }

    # ---- questions first: none by default (the one is "Install Cinder?" below)
    $script:WantPhoenix = $false
    # A Phoenix that is there stays: only -Update (to the pinned build, when Cinder's own is an older one
    # of stable), -CheckUpdate (to the build it found) or -Channel downloads another one. -Repair and
    # plain re-runs never replace it.

    # (A PTB/canary Cinder's -Channel names its channel: it downloads only without Discord's own.)
    if (-not $script:Phx -or ($Channel -and $script:Side -eq 'stable') -or ($Update -and ($pinnedNewer -or $offeredNewer))) { Choose-Phoenix }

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
    # (the desktop icon is Cinder's own; with Replace, Discord's icons open Cinder)
    $desk = $mode -eq 'Alongside' -and ([bool]$Desktop -or [bool]$script:Record['desktop'])
    if ($Desktop -and $mode -eq 'Replace') { Say-Para '-Desktop has no effect with -Mode Replace: your usual Discord icon opens Discord with Cinder.' }
    $fresh = -not $Update -and -not $Repair
    # Replace takes over the Discord shortcuts there are (Set-EntryPoints): those that start Discord
    # now, or the ones the last install took over that are still there (they are put back first,
    # then taken over again). With none, it makes one in the Start Menu.
    $takes = $mode -eq 'Replace' -and (@(Discord-Shortcuts).Count -gt 0 -or
        @($script:Record['takeover'] | Where-Object { $_ -and $_.kind -eq 'shortcut' -and $_.path -and (Test-Path -LiteralPath $_.path) }).Count -gt 0)
    $makes = $mode -eq 'Replace' -and -not $takes -and [bool](New-DiscordPlace)
    # The regular Discord: its shortcuts, or its install in %LOCALAPPDATA%\Discord
    $regular = @(Discord-Shortcuts).Count -gt 0 -or (Test-Path -LiteralPath (Join-Path $script:DiscordDir 'Update.exe')) -or
        (Test-Path -LiteralPath (Join-Path $script:DiscordDir $script:AppExe))
    if ($fresh) {
        Gate-Note $mode $takes $regular $gateWorks (-not $named -and -not $Yes)
        $older = Older-Copy
        if ($older) { Say-Para $older }
        $script:SignIn = SignIn-Note ([bool]$script:InstalledVersion) (Copy-Used) (@('Update.exe', $script:AppExe | Where-Object { Test-Path -LiteralPath (Join-Path $script:DiscordDir $_) }).Count -gt 0)
        if ($script:SignIn) { Say-Para $script:SignIn }
        # not asked where the answer changes nothing on this version of Discord
        if ($gateWorks -ne $false -and -not $named -and -not $Yes) {
            $c = Menu 'If Discord shows "No Access", should Cinder let you in?' $(if ($gate -eq 'Leave') { 2 } else { 1 }) @(
                'Yes', 'No, leave that page as it is')
            $gate = @('Open', 'Leave')[$c - 1]
        } elseif ($gateWorks -ne $false -and $gate -eq 'Leave') { Say-Para 'Cinder leaves the "No Access" page as it is, as you chose.' }
    }
    $script:GateNow = $gate
    $script:GateMaybe = $gateWorks -ne $false
    Log "mode: $mode; gate: $gate; gate patch for $v`: $(if ($null -eq $gateWorks) { 'unknown' } else { $gateWorks })"
    $script:NotesOff = $fresh -and (Ask-NotesOff)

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
    $sBuild = Step 'Get Cinder ready for your Discord (about 2 minutes)'
    $sLnk = Step $(if ($takes) { 'Make Discord open with Cinder' } elseif ($makes) { 'Add Discord with Cinder to the Start Menu' } else { 'Add Cinder to the Start Menu' })
    $sReg = Step 'Finish setting up'
    if ($script:Detailed -and -not $Yes -and $fresh) {
        Section 'Plan'
        foreach ($s in $script:Steps) { Say "  $($G.dot) $($s.title)" }
        Say "  $($G.dot) Mode: $mode"
    }
    if ($fresh) {
        Plain-Plan $mode $takes $makes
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
    Complete-Install @{ put = $sPut; build = $sBuild; links = $sLnk; finish = $sReg } { Put-App $zip $dll $ps1; Save-NotesOff } $mode $gate $desk
    End-Plan
    $how = if ($script:MapGone -or $script:InUse) { $null } else { Patch-Source }
    foreach ($line in $how) { Say $line }
    $dr = if ($DryRun) { ' (dry run: nothing changed)' } else { '' }
    $sub = if ($script:Side -ne 'stable') { "\$($script:Side)" } else { '' }
    $update = 'powershell -ExecutionPolicy Bypass -File "$env:LOCALAPPDATA\Cinder' + $sub + '\install.ps1" -Update'
    Section 'Done'
    foreach ($k in Kept-Lines) { Say "  $k" }
    foreach ($l in Gone-Lines) { Say "  $l" }
    if ($mode -eq 'Alongside') { foreach ($l in $script:NotBack) { Say "  Could not put back $l" } }   # (it goes on opening Cinder)
    # What this run took over (not what it planned): the box says how Cinder opens now.
    $missing = @($script:LeaveGone) + @($script:Gone | ForEach-Object { $_.path })   # (in the record, but not there)
    $took = @($script:Takeover | Where-Object { $_.kind -eq 'shortcut' -and $missing -notcontains $_.path })
    $tookLnk = $took.Count -gt 0
    # ... and only the places it changed: with one shortcut on the desktop, the taskbar still opens Discord itself
    $where = @(Shortcut-Places @($took | ForEach-Object { $_.path }))
    $menu = Join-Path $script:ProgramsDir "$($script:LnkName).lnk"
    $conflict = -not $tookLnk -and (Is-There $menu) -and -not (Opens-Cinder $menu)
    if ($conflict -and $script:InUse -like '*from the Start Menu.') { $script:InUse = 'Close Discord completely first.' }
    $direct = "The Start Menu shortcut name is in use. Open $script:AppDir\Cinder.exe instead."
    if ($script:Detailed) {
        $start = if ($conflict) { $direct } elseif ($tookLnk) { "Discord ($($where -join ', '), discord:// links)" }
            elseif ($mode -eq 'Replace') { '"Cinder" in the Start Menu, or discord:// links' }
            else { "`"$($script:LnkName)`" in the Start Menu" }
        Box @(
            "Cinder $($script:ReleaseBuild) installed$dr",
            "Mode:       $mode$(if ($script:MapGone) { ", but paused for Discord $($script:PhxVersion): the patch map it needs doesn't fit it now" }
                elseif ($script:InUse) { ', but Discord was opened during setup' }
                elseif ($script:LCfg['paused']) { ", but off for Discord $($script:LCfg['paused']): it does not work with Cinder yet" })",
            "Phoenix:    $($script:PhxVersion) in $(Short $script:Phx)",
            "Where:      $(Short $script:AppDir)",
            "Start:      $start",
            "Update:     $update",
            "Uninstall:  Settings > Apps > Installed apps > $($script:LnkName), or the same with -Uninstall$(if ($script:Side -ne 'stable') { " -Channel $($script:Side)" })")
        if ($script:InUse) { Say $script:InUse }
        return
    }
    $lines = @(if ($script:MapGone) { "Cinder $($script:Release) is installed, but paused for Discord $($script:PhxVersion)$dr" }
        elseif ($script:InUse) { "Cinder $($script:Release) is installed, but Discord was opened during setup" }
        else { "Cinder $($script:Release) is ready$dr" })
    if ($script:MapGone) { $lines += "The patch map it needs doesn't fit this Discord now. Until one fits or a Cinder update supports it, Discord opens without Cinder." }
    elseif ($script:InUse) { $lines += $script:InUse }
    elseif ($script:LCfg['paused']) { $lines += "Discord $($script:LCfg['paused']) does not work with Cinder yet. Until it does, Discord opens without Cinder." }

    $lines += $(if ($conflict) { $direct } elseif ($tookLnk) { "Open Discord from $($where -join ' or ')$(if (@($took | Where-Object { -not (Prop $_ 'created') }).Count) { ', as always' })." } else { "Open `"$($script:LnkName)`" from the Start Menu." })
    if ($fresh -and $script:SignIn) { $lines += 'Sign in once in Discord to finish setup.' }
    $lines += "To update: $update"
    $lines += "To remove: Settings > Apps > Installed apps > $($script:LnkName)"
    $lines += "(Windows 10: Settings > Apps > Apps & features > $($script:LnkName))"

    Box $lines
}

# Where these shortcuts are, in words.
function Shortcut-Places([string[]]$Paths) {
    $bar = @($Paths | Where-Object { $_ -match '\\User Pinned\\' }); $menu = @($Paths | Where-Object { $_ -match '\\Start Menu\\' -and $_ -notin $bar })
    if ($menu) { 'the Start Menu' }
    if ($bar) { 'the taskbar' }
    if ($Paths.Count -gt $bar.Count + $menu.Count) { 'the desktop' }
}

# Discord's access gate, said before anything is installed: Discord opens its new desktop app
# (Phoenix) to some accounts only. Shown for every new install, also with a Phoenix the user
# already has: an official build that was never logged in to is just as gated.
# Said before the first install when it is true: Cinder's copy of Discord has a login of its own. The same words and the same
# rule are in installer/sign_in.h (sign_in::note). Used: that copy has data already, so most likely somebody is signed in there.
$SignInOnce = "Discord will ask you to sign in once. Cinder uses its own copy of Discord, and that copy can't see your login."
$SignInRegular = ' Your regular Discord stays signed in.'
function SignIn-Note([bool]$Installed, [bool]$Used, [bool]$Regular) {
    if ($Installed -or $Used) { return '' }
    return $SignInOnce + $(if ($Regular) { $SignInRegular } else { '' })
}
# Only whether these folders are there: nothing in them is looked at.
function Copy-Used {
    $name = @{ stable = 'DiscordPhoenix'; ptb = 'DiscordPhoenixPTB'; canary = 'DiscordPhoenixCanary' }[$script:Side]
    return (Is-There (Join-Path $script:LocalAppData $name)) -or (Is-There (Join-Path $script:RoamingAppData $name))
}
# Discord's own app is newer than the copy of Cinder's that is used: that copy stays (Do-Install), but nobody would know why Cinder
# is on an older Discord. Empty when there is nothing to say.
function Older-Copy {
    if ($Phoenix -or -not $script:PhxOwned -or $script:WantPhoenix) { return '' }
    $own = Current-Build $script:DiscordDir
    if (-not $own -or [version]$own -le [version]$script:PhxVersion) { return '' }
    return "Discord has a newer version, $own. Cinder keeps using its own copy, $($script:PhxVersion). To use Discord's, run this installer with -Phoenix `"$($script:DiscordDir)`"."
}

function Gate-Note([string]$Mode, [bool]$Takes, [bool]$Regular, $GateWorks, [bool]$Asks) {
    Section 'Good to know'
    # "can't change that" only where it is true: on a build where the launcher's app-access patch
    # works (compat gate: true) the note says nothing about it: Do-Install asks.
    $t = "Cinder needs Discord's new desktop app. Only some accounts have access. " +
        "If yours isn't one of them yet, Discord shows `"No Access`" after you log in." +
        $(if ($GateWorks -eq $false) { " On this version of Discord, Cinder can't change that." }
            elseif ($null -eq $GateWorks -and $Asks) { " Cinder can't tell yet if it can change `"No Access`" on this version of Discord. It says so when it's done." } else { '' })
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

# The question about privacy notes: only at the first install, and only with a person there. A settings.json, or the runtime's
# copy of the last good one, means that Cinder was here before: what is in there counts, and nothing is asked. $true: no notes.
# The same words are in install.sh, installer.cpp and CinderInstaller.swift (tools/test_notes_question.py).
$NotesQuestion = 'Do you want to see privacy notes on plugins?'
$NotesText = "Each plugin then says if it contacts another service, sends something about you or keeps data on this computer. You can change this later in Cinder's settings."
function Notes-File { return Join-Path (Join-Path $script:LocalAppData 'Cinder') 'settings.json' }   # (PTB and Canary use it too)
function Ask-NotesOff {
    if (-not $script:Interactive -or $script:InstalledVersion -or $env:CINDER_DATA_DIR) { return $false }
    if ((Is-There (Notes-File)) -or (Is-There ((Notes-File) + '.last-good.json'))) { return $false }
    Section $NotesQuestion
    Say-Para $NotesText
    return (Menu 'Show privacy notes?' 1 @('Yes (recommended)', 'No')) -eq 2
}
# Only a "no" is written: without a setting Cinder shows them. Never over a file that is there by now.
function Save-NotesOff {
    if (-not $script:NotesOff) { return }
    $file = Notes-File
    Act "write $file (privacy notes on plugins: off)" {
        $text = [Text.Encoding]::ASCII.GetBytes('{"plugins":{"Cinder":{"privacyNotes":false}}}' + "`n")
        try { $f = New-Object IO.FileStream $file, ([IO.FileMode]::CreateNew) }
        catch { Log "the answer about privacy notes was not saved, so they show: $_"; return }
        $ok = $false
        try { $f.Write($text, 0, $text.Length); $f.Flush($true); $ok = $true }
        catch { Log "the answer about privacy notes was not saved, so they show: $_" }
        finally { $f.Dispose(); if (-not $ok) { try { [IO.File]::Delete($file) } catch { } } }
    }
}

# TEXT as lines of at most 92 characters, indented by two spaces.
function Say-Para([string]$Text) { foreach ($line in (Wrap-Text $Text 90)) { Say "  $line" } }
function Wrap-Text([string]$Text, [int]$Width) {
    $line = ''
    foreach ($w in ($Text -split ' ')) {
        if ($line -and ($line.Length + 1 + $w.Length) -gt $Width) { $line; $line = $w }
        elseif ($line) { $line += ' ' + $w } else { $line = $w }
    }
    if ($line) { $line }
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
function Plain-Plan([string]$Mode, [bool]$Takes, [bool]$Makes) {
    Section 'Cinder will'
    if ($script:WantPhoenix) {
        $size = if ($script:PickPhx.Size) { " ($(Human $script:PickPhx.Size))" } else { '' }
        Say "  $($G.dot) download Discord's new desktop app from Discord$size"
    }
    if ($Takes) { Say "  $($G.dot) open whenever you open Discord or a Discord link" }
    elseif ($Mode -eq 'Replace') { Say "  $($G.dot) be in your Start Menu as `"$(if ($Makes) { 'Discord' } else { 'Cinder' })`", and open Discord links" }
    else { Say "  $($G.dot) be its own app in your Start Menu and leave Discord unchanged" }
    if ($Mode -eq 'Replace') { Say "  $($G.dot) open Discord with Cinder at sign-in if Discord startup is on" }
    Say "  $($G.dot) look after Discord updates while Discord is open"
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
    $exe = Join-Path $script:AppDir 'Cinder.exe'
    foreach ($p in $ps) { try { if ($p.Path -ieq $exe) { $script:Watched = $true } } catch { } }   # (for a way back: its watcher starts again)
    Act "stop $($ps.Count) process(es): $(($ps | ForEach-Object { "$($_.Name) $($_.Id)" }) -join ', ')" {
        foreach ($p in $ps) { try { $p.Kill(); [void]$p.WaitForExit(5000) } catch { } }
    }
}

# Which of Cinder's program folders has a copy of Discord's app ('': none), as somebody can have put one there with -Dir.
# It would go with the old program, so nothing is downloaded or replaced while it is there.
function Discord-InApp {
    foreach ($d in $CinderApps + 'app.new' + 'app.setup') {
        $p = Join-Path $script:CinderHome $d
        if (-not (Is-Link $p) -and [IO.Directory]::Exists($p) -and (Has-Phoenix $p)) { return $p }
    }
    return ''
}
function Assert-NoDiscord {
    $p = Discord-InApp
    if ($p) { throw "A copy of Discord's app is, or may be, in $p or a folder in there, and Cinder replaces and deletes files there. Move that folder somewhere else, then run this again. Cinder's program was not changed" }
}
# Cinder makes its copies of Discord in builds and deletes old ones there, so it never uses a Discord that is in there itself
# (an earlier -Dir): the launcher would not build with it (patcher/buildinfo.py overlap).
function Assert-NotInBuilds {
    if (-not $script:Phx) { return }
    $at = Real-Folder $script:Phx; $builds = Real-Folder $script:BuildsDir
    if (-not $at -or -not $builds -or -not "$at\".StartsWith("$builds\", [StringComparison]::OrdinalIgnoreCase)) { return }
    throw "Discord's app is in $($script:Phx), and Cinder makes its own copies in $($script:BuildsDir), so it can't use it there. Move that folder somewhere else, then run this again with -Phoenix and its new place. Nothing was changed"
}
# From the new files to the end. Cinder gets ready first: what opens it (the shortcuts, discord://, its line in Windows' list
# of apps) is only changed once that worked. When something fails, this run's changes go back.
# At: the numbers of the plan's steps. Put: puts the new files in place (Put-App).
function Complete-Install([hashtable]$At, [scriptblock]$Put, [string]$Mode, [string]$Gate, [bool]$Desk) {
    $was = Entries-Before
    $script:OldApp = $null; $script:NewApp = $script:Ready = $script:Linked = $false
    try {
        Run-Step $At.put $Put
        Run-Step $At.build {
            Save-Settings $Gate
            First-Build
            if (-not $DryRun -and -not [IO.File]::Exists((Join-Path $script:AppDir 'Cinder.exe'))) { throw "Cinder.exe is not in $($script:AppDir) any more" }
            $script:Ready = $true
        }
        Run-Step $At.links { $script:Linked = $true; Set-EntryPoints $Mode $Desk }
        Run-Step $At.finish { Register-Cinder $Mode $Gate $Desk; if ($script:Watched -or $script:InUse) { Start-Watcher } }
    } catch {
        $why = $_
        if (-not $DryRun) {
            foreach ($line in @(Undo-Install $was) + @(Gone-Lines)) { Log $line; Say "  $line" }
            # (the watcher from before was closed for the new files)
            if ($script:Watched -and [IO.File]::Exists((Join-Path $script:AppDir 'Cinder.exe'))) { try { $script:InUse = $null; Start-Watcher } catch { Log "the watcher didn't start: $_" } }
        }
        throw $why
    }
    Remove-OldEntries
    if ($DryRun) { return }
    # The mark goes first: with it, the next run would put back what is left of app.old.
    try { [IO.File]::Delete((Raw-Path "$($script:AppDir)\$CinderUnfinished")) } catch { Log "$CinderUnfinished could not be deleted: $_" }
    if ($script:OldApp -and -not (Is-Unfinished $script:AppDir)) { Clear-OldCopy $script:OldApp }
}

# -OnlyShortcuts: CinderInstaller.exe installs Cinder itself, and leaves what opens it to this. When something fails, all of
# it is as before.
function Do-Shortcuts {
    Banner 'shortcuts - windows'
    if ($script:Side -ne 'stable') { Fail "Cinder PTB and Canary always have their own icon. Nothing was changed" }
    if (-not [IO.File]::Exists((Join-Path $script:AppDir 'Cinder.exe')) -or (Is-Unfinished $script:AppDir)) { Fail 'Cinder is not installed yet. Nothing was changed' }
    $mode = $Mode
    if (-not $mode) { $mode = if ($script:Record['mode']) { [string]$script:Record['mode'] } else { 'Replace' } }
    # (the icon on the desktop stays when it was wanted and is still there: the window takes it away where it isn't)
    $desk = $mode -eq 'Alongside' -and ([bool]$Desktop -or ([bool]$script:Record['desktop'] -and (Opens-Cinder (Join-Path $script:DesktopDir "$($script:LnkName).lnk"))))
    $script:ModeNow = $mode; $script:PhxOwned = $script:Record['phoenix_owned']
    $script:Phx = if ($script:LCfg['source']) { $script:LCfg['source'] } else { $script:DiscordDir }
    $was = Entries-Before
    $script:Steps.Clear()
    $sLnk = Step $(if ($mode -eq 'Replace') { 'Make Discord open with Cinder' } else { 'Add Cinder to the Start Menu' })
    Draw-Plan 'Shortcuts'
    try {
        Run-Step $sLnk {
            Set-EntryPoints $mode $desk
            if ($mode -eq 'Alongside' -and $script:NotBack.Count) { throw "could not put back $($script:NotBack -join '; ')" }
            if (-not (Reload-Settings)) { throw "Cinder's settings can't be read: $($script:LauncherCfg)" }   # (a Cinder that runs saves there too)
            Save-LinkHandler
            $rec = $script:Record.Clone(); $rec['desktop'] = $desk
            Save-Json $script:RecordPath $rec
        }
    } catch {
        $why = $_
        if (-not $DryRun) {
            $script:OldApp = $null; $script:NewApp = $script:Ready = $script:Linked = $true   # (Cinder itself stays)
            foreach ($line in @(Undo-Install $was) + @(Gone-Lines)) { Log $line; Say "  $line" }
        }
        throw $why
    }
    End-Plan
    foreach ($l in Gone-Lines) { Say "  $l" }
}

# The sign-in entry of a Cinder before 1.0, when it is the one for this Cinder.exe (as launcher/cinder.py drop_sign_in_entry):
# any program can have one with that name.
function Get-SignInEntry {
    $now = Get-RegValue $script:RunKey $script:LnkName
    if ($now -is [string] -and $now -ieq "`"$($script:CinderHome)\app\Cinder.exe`" --watch") { return $now }
    return $null
}

# What an older Cinder set and this one doesn't: its sign-in entry, and its shortcut for Discord without plugins. Only once
# everything worked, as the Cinder from before still needs them. One that stays does no harm.
function Remove-OldEntries {
    try {
        if ($null -ne (Get-SignInEntry)) { Act "remove the sign-in entry ($($script:RunKey)\$($script:LnkName))" { Remove-ItemProperty -LiteralPath $script:RunKey -Name $script:LnkName } }
        $l = Join-Path $script:ProgramsDir "$($script:LnkName) (access gate only).lnk"
        if (Opens-Cinder $l) { Act "remove $l" { Remove-Item -LiteralPath $l -Force } }
    } catch { Log "left behind: $_" }
}

# What Undo-Install needs to know: what opened Cinder before this run.
function Entries-Before {
    $script:StartupWrote = @()   # (Set-Startup)
    # (-Update leaves a shortcut that is gone as it is; -Repair and -Uninstall put it back)
    $script:LeaveGone = @(if ($Update) { $script:Record['takeover'] | ForEach-Object { [string](Prop $_ 'path') } | Where-Object { $_ -and -not (Test-Path -LiteralPath $_) } })
    if ($DryRun) { return @{} }
    $entry = $null
    if (Test-Path -LiteralPath $script:UninstallKey) {
        $k = Get-Item -LiteralPath $script:UninstallKey
        $entry = @($k.GetValueNames() | ForEach-Object { @{ name = $_; value = $k.GetValue($_, $null, 'DoNotExpandEnvironmentNames'); kind = $k.GetValueKind($_) } })
        $k.Close()
    }
    $l = Join-Path $script:ProgramsDir $script:LnkName; $desk = Join-Path $script:DesktopDir "$($script:LnkName).lnk"
    $n = Proto-Now
    $links = Opens-Cinder "$l.lnk"; $taken = @(Taken-Shortcuts)
    if ($script:Side -eq 'stable') {
        # Include renamed and Startup shortcuts only while they are still ours.
        $recorded = @($script:Record['takeover'] | Where-Object { (Prop $_ 'kind') -eq 'shortcut' } | ForEach-Object { Prop $_ 'path' })
        if ($recorded.Count) {
            $taken += @(Find-DiscordLinks | Where-Object { $recorded -contains $_ -and $taken -notcontains $_ -and (Opens-Cinder $_) })
        }
    }
    return @{ there = [IO.File]::Exists((Join-Path $script:AppDir 'Cinder.exe')); entry = $entry; run = (Get-SignInEntry); settings = $script:LCfg.Clone(); record = $script:Record.Clone()
        discordRun = $(if ($script:Side -eq 'stable') { Get-RegValue $script:RunKey 'Discord' })
        lnk = $l; links = $links; taken = $taken; opens = $links -or $taken.Count -gt 0 -or (Into-Cinder $n.command) -or (Into-Cinder $n.icon)
        mode = $(if ($script:Record['mode']) { [string]$script:Record['mode'] } else { 'Alongside' })
        gate = $(if ($script:Record['gate']) { [string]$script:Record['gate'] } else { 'Leave' })
        desklnk = $desk; desk = Opens-Cinder $desk }
}

# Puts back what Complete-Install changed, and returns what to say about it. Each part on its own: one that can't go back
# doesn't keep the others from it.
function Undo-Install([hashtable]$Was) {
    $exe = Join-Path $script:AppDir 'Cinder.exe'
    # (without a new app, Put-App changed nothing, or the Cinder from before could not go back, and it said so)
    if (-not $script:NewApp -and -not ($Was.there -and -not [IO.File]::Exists($exe))) { return }
    $back = $false; $stuck = @()
    if ($script:OldApp -and -not ($script:Ready -and [IO.File]::Exists($exe))) {
        try {
            [void](Close-Cinder)   # (a Discord shortcut that was clicked meanwhile opened the new one)
            [void](Swap-OldApp $script:OldApp)
            $back = $true
            try { [void](Clear-OldCopy ($script:AppDir + '.failed')) } catch { Log "left behind: $_" }
        } catch {
            $stuck += "$_"
        }
        if ($back) {
            try {
                # (where Discord is stays as this run found it: it can have been downloaded by this run)
                $cfg = $Was.settings; $source = $script:LCfg['source']
                if ($source) { $cfg['source'] = $source } else { $cfg.Remove('source') }
                Save-Json $script:LauncherCfg $cfg
            } catch { $stuck += "Cinder's settings from before could not be saved ($_)." }
        }
    }
    # (what opened Cinder can be gone too, without this run having changed it: deleted together with Cinder.exe)
    if (@($Was.taken | Where-Object { $_ -and -not (Test-Path -LiteralPath $_) }).Count -or ($Was.links -and -not (Test-Path -LiteralPath "$($Was.lnk).lnk")) -or
        ($null -ne $Was.run -and $null -eq (Get-RegValue $script:RunKey $script:LnkName))) { $script:Linked = $true }
    # Nothing that opens Cinder may stay when there is no Cinder: Discord gets its own shortcuts and links back.
    if ($Was.opens -and -not [IO.File]::Exists($exe)) { $script:Linked = $true }
    if ($script:Linked) {
        $script:ModeNow = $Was.mode; $script:GateNow = $Was.gate   # (what Set-EntryPoints sets and records)
        $again = $false
        if ($Was.opens -and [IO.File]::Exists($exe)) { try { [void](Set-EntryPoints $Was.mode $Was.desk $Was); $again = $true } catch { Log "the shortcuts and links to Cinder: $_" } }
        if (-not $again) {
            try {
                [void](Restore-EntryPoints)
                $new = @($(if (-not $Was.links) { "$($Was.lnk).lnk" }), $(if (-not $Was.desk) { $Was.desklnk }) | Where-Object { $_ })
                foreach ($l in $new) { if (Opens-Cinder $l) { Act "remove $l" { Remove-Item -LiteralPath $l -Force } } }
                $script:Takeover = @($script:Record['takeover'])
                Save-Takeover
                if ($Was.opens) { $stuck += "Discord's own shortcuts and links open Discord without Cinder now." }
            } catch { $stuck += "Discord's shortcuts and links could not all be put back ($_). Uninstalling Cinder tries that again." }
        }
        foreach ($l in $script:NotBack) { $stuck += "Could not put back $l" }
        try {
            # (what is still taken over stays in the record)
            foreach ($n in 'mode', 'gate') { if ($Was.record[$n]) { $script:Record[$n] = $Was.record[$n] } else { $script:Record.Remove($n) } }
            if (-not $Was.record.ContainsKey('takeover') -and -not @($script:Record['takeover'] | Where-Object { $_ }).Count) { $script:Record.Remove('takeover') }
            Save-Json $script:RecordPath $script:Record
            if (-not $back) {
                foreach ($n in 'url_handler', 'url_icon') { if ($Was.settings[$n]) { $script:LCfg[$n] = $Was.settings[$n] } else { $script:LCfg.Remove($n) } }
                Save-Json $script:LauncherCfg $script:LCfg
            }
        } catch { $stuck += "Cinder's own record of this could not be saved ($_)." }
        try {
            if ($null -eq $Was.entry) {     # (the one this run made: it has no keys in it)
                if (Test-Path -LiteralPath $script:UninstallKey) { Act "remove $($script:UninstallKey)" { Remove-Item -LiteralPath $script:UninstallKey -Force } }
            } else {
                Act "put $($script:UninstallKey) back" {
                    New-Item -Path $script:UninstallKey -Force | Out-Null   # (empties it)
                    $k = (Get-Item -LiteralPath $script:UninstallKey).OpenSubKey('', $true)
                    try { foreach ($v in $Was.entry) { $k.SetValue($v.name, $v.value, $v.kind) } } finally { $k.Close() }
                }
            }
        } catch { $stuck += "Cinder's line in Windows' list of apps could not be put back ($_)." }
        try {
            if ($null -ne $Was.run) { Set-ItemProperty -LiteralPath $script:RunKey -Name $script:LnkName -Value $Was.run }
        } catch { $stuck += "Cinder's sign-in entry could not be put back ($_)." }
        try {
            # (only while it is still what this run wrote)
            foreach ($w in $script:StartupWrote) {
                if ((Get-RegValue $script:RunKey $w.name) -cne $w.new) { continue }
                if ($w.old) { Set-ItemProperty -LiteralPath $script:RunKey -Name $w.name -Value $w.old } elseif ($w.new) { Remove-ItemProperty -LiteralPath $script:RunKey -Name $w.name }
            }
        } catch { $stuck += "Discord's sign-in entry could not be put back ($_)." }
    }
    if ($back) { "The Cinder from before is back in its place$(if (-not $stuck) { ', and opens as before' })." }
    elseif ($Was.opens -and -not $stuck) { "The shortcuts and links are as they were before. To try again, run this once more." }
    elseif (-not $Was.opens -and -not $stuck) {
        "Discord's shortcuts and links are as they were, and nothing opens Cinder. Its files are in $(Short $script:CinderHome)."
        'To try again, run this once more. To remove the files, run it with -Uninstall.'
    }
    $stuck
}

# An old copy of app that nothing needs any more. What can't go now stays until the next install.
function Clear-OldCopy([string]$Folder) {
    try { Set-Aside $Folder } catch { if ([CinderRemover2]::Halted) { throw }; Log "left behind: $_"; if (Others-In $Folder) { $script:KeptStill += $Folder } }
}

# app.new, swapped in at the end (a failure leaves the installed Cinder working), like CinderInstaller. The old one stays as
# app.old until the new one is ready (Complete-Install).
function Put-App([string]$Zip, [string]$Dll, [string]$Ps1) {
    $new = $script:AppDir + '.new'; $old = $script:AppDir + '.old'
    $stage = Stage-App $Zip
    Copy-Item -LiteralPath $Dll (Join-Path $stage $CinderAppDll)
    [IO.File]::WriteAllText((Join-Path $stage 'version.txt'), $script:ReleaseBuild)
    Act "copy the new files to $new, move $($script:AppDir) aside, move $new into place" {
        New-Item -ItemType Directory -Force -Path $script:CinderHome | Out-Null
        [void](Linked-Elsewhere -Install)   # (Main has looked, but this can be a new folder)
        Assert-NoDiscord
        Remove-Whole $new
        Copy-Item -LiteralPath $stage $new -Recurse
        [IO.File]::WriteAllText((Raw-Path "$new\$CinderUnfinished"), "The install of this Cinder is not finished yet.`r`n")   # (until the end of Complete-Install)
        Restore-OldApp   # (or the next line deletes the one Cinder that works)
        Set-Aside $old
        if (Test-Path -LiteralPath $script:AppDir) {
            try { Move-Whole $script:AppDir $old }
            catch { $why = "$_"; Remove-Unused $new; throw "$($script:AppDir) could not be moved aside, so Cinder was not changed. Close programs that use a file in it, then try again ($why)" }
        }
        try { Move-Whole $new $script:AppDir }
        catch {
            $why = "$_"
            if (Is-There $old) {
                try { Move-Whole $old $script:AppDir }
                catch { throw "Cinder's new files could not take their place ($why). The Cinder from before is in $old and could not go back ($_). Close programs that use a file in there, then run this again" }
            }
            Remove-Unused $new
            throw "Cinder's new files could not take their place, so nothing was changed. Close programs that use a file in $($script:CinderHome), then try again ($why)"
        }
        $script:NewApp = $true
        if (Is-There $old) { $script:OldApp = $old }
        # a fresh app: no self-update state to roll back either (a folder called update.json is somebody else's)
        foreach ($f in "$($script:AppDir).prev", "$new-2") { Clear-OldCopy $f }
        $state = Join-Path $script:CinderHome 'update.json'
        if (Test-Path -LiteralPath $state -PathType Leaf) { Remove-Unused $state }
    }
    Act "save this installer as $($script:CinderHome)\install.ps1" { Copy-Item -LiteralPath $Ps1 (Join-Path $script:CinderHome 'install.ps1') -Force }
}

# Discord's icon in the Start Menu's Programs, which Replace makes read-only: Discord writes that one anew when it starts, and
# then it would open Discord without Cinder.
function Menu-Icon { return Join-Path $script:ProgramsDir 'Discord.lnk' }

# Makes that icon read-only, or takes that away: whether it did. A copy of it is read-only too, so that is also taken away in
# the other places of Discord's icons, from one that opens Cinder. Never another file, a folder or a link. When it can't, that
# is a line in the log, and everything else goes on.
function Set-ReadOnly([string]$Lnk, [bool]$On) {
    if ($DryRun -or -not [IO.File]::Exists($Lnk)) { return $false }
    if ($Lnk -ine (Menu-Icon) -and ($On -or @(& $DiscordLnks) -notcontains $Lnk -or -not (Opens-Cinder $Lnk))) { return $false }
    try {
        $now = [IO.File]::GetAttributes($Lnk)
        if ($now -band [IO.FileAttributes]::ReparsePoint -or [bool]($now -band [IO.FileAttributes]::ReadOnly) -eq $On) { return $false }
        [IO.File]::SetAttributes($Lnk, $now -bxor [IO.FileAttributes]::ReadOnly)
        return $true
    } catch { Log "$Lnk could not be made $(if ($On) { 'read-only' } else { 'writable' }): $($_.Exception.Message)"; return $false }
}

function New-Shortcut([string]$Lnk, [string]$Target, [string]$LnkArgs, [string]$WorkDir, [string]$Desc, [string]$Icon) {
    Act "shortcut $Lnk -> $Target $LnkArgs" {
        New-Item -ItemType Directory -Force -Path (Split-Path $Lnk) | Out-Null
        $s = (New-Object -ComObject WScript.Shell).CreateShortcut($Lnk)
        $s.TargetPath = $Target; $s.Arguments = $LnkArgs; $s.WorkingDirectory = $WorkDir; $s.Description = $Desc
        $s.IconLocation = $(if ($Icon) { $Icon } else { "$Target,0" })
        $open = Set-ReadOnly $Lnk $false
        try { $s.Save() } catch { if ($open) { [void](Set-ReadOnly $Lnk $true) }; throw }
    } $Lnk
}

function Read-Shortcut([string]$Lnk) {
    try { $s = (New-Object -ComObject WScript.Shell).CreateShortcut($Lnk); return @{ target = $s.TargetPath; args = $s.Arguments; icon = $s.IconLocation } }
    catch { return $null }
}

# Whether that is this Cinder's own program. app.prev has the one from before an update: Windows writes that into a shortcut
# somebody clicks while the update renames the folders.
function Is-OurExe([string]$Target) { return @('', '.prev' | ForEach-Object { "$($script:AppDir)$_\Cinder.exe" }) -contains $Target }

# Whether this shortcut is there and opens this Cinder: somebody else's can have the same name.
function Opens-Cinder([string]$Lnk) {
    return (Test-Path -LiteralPath $Lnk -PathType Leaf) -and -not (Is-Link $Lnk) -and ($s = Read-Shortcut $Lnk) -and (Is-OurExe $s.target)
}

# Discord's entry points a Replace install takes over: shortcuts called Discord that start stock
# Discord (its Electron host or a Phoenix), and the discord:// handler.
$DiscordLnks = { @($script:ProgramsDir, (Join-Path $script:ProgramsDir 'Discord Inc'), $script:DesktopDir, $script:TaskbarDir) | ForEach-Object { Join-Path $_ 'Discord.lnk' } }
# Discover renamed Discord shortcuts in the same user folders. Only use
# existing files, including in Startup. Never create a Startup shortcut.
function Find-DiscordLinks {
    $dirs = @($script:ProgramsDir, (Join-Path $script:ProgramsDir 'Discord Inc'),
              $script:DesktopDir, $script:TaskbarDir, (Join-Path $script:ProgramsDir 'Startup'))
    foreach ($dir in $dirs | Select-Object -Unique) {
        if (-not (Plain-Folder $dir)) { continue }
        foreach ($link in Get-ChildItem -LiteralPath $dir -File -Filter '*.lnk' -ErrorAction SilentlyContinue) {
            if ($link.Attributes -band [IO.FileAttributes]::ReparsePoint) { continue }
            $link.FullName
        }
    }
}

function Discord-Shortcuts {
    if ($script:Side -ne 'stable') { return @() }   # a PTB/canary Cinder takes over nothing
    $stock = @($script:DiscordDir + '\')
    if ($script:PhxOwned) { $stock += $script:PhxOwned + '\' }
    $out = @()
    $ordinary = @(& $DiscordLnks)
    $extra = @(Find-DiscordLinks | Where-Object { $ordinary -notcontains $_ })
    foreach ($l in $ordinary + $extra) {
        if (-not (Test-Path -LiteralPath $l)) { continue }
        $s = Read-Shortcut $l
        if (-not $s) { continue }
        foreach ($p in $stock) {
            if (-not $s.target.StartsWith($p, [StringComparison]::OrdinalIgnoreCase)) { continue }
            $forward = ''
            $rel = $s.target.Substring($p.Length)
            if ($rel -ieq 'Update.exe') {
                if ($s.args -notmatch '^--processStart (Discord\.exe|"Discord\.exe")(?: --process-start-args (?:"(?<start>--start-(?:inactive|minimized))"|(?<start>--start-(?:inactive|minimized))))?\z') { continue }
                if ($Matches['start']) { $forward = '-- ' + $Matches['start'] }
            } elseif ($rel -match '^((app|phoenix)-[0-9.]+\\)?Discord\.exe\z') {
                if ($s.args -match '^--start-(inactive|minimized)\z') { $forward = '-- ' + $s.args }
                elseif ($s.args -and $ordinary -notcontains $l) { continue }
            } else { continue }
            $out += @{ path = $l; info = $s; forward = $forward }
            break
        }
    }
    return $out
}

# Cinder's own icons: in the Start Menu, and on the desktop. One that is not wanted goes, if it opens this Cinder.
function Set-OwnIcons([bool]$InMenu, [bool]$OnDesk) {
    $exe = Join-Path $script:AppDir 'Cinder.exe'
    foreach ($i in @($script:ProgramsDir, $InMenu), @($script:DesktopDir, $OnDesk)) {
        $l = Join-Path $i[0] "$($script:LnkName).lnk"
        if ((Is-There $l) -and -not (Opens-Cinder $l)) { continue }
        if ($i[1]) { New-Shortcut $l $exe '' $script:AppDir "Discord$($script:SideName) with Cinder" $null }
        elseif (Opens-Cinder $l) { Act "remove $l" { Remove-Item -LiteralPath $l -Force } $l }
    }
}

# Where Replace makes a Discord shortcut when there is none to take over, or $null: something else is there, or it was
# there, somebody deleted it, and this is an -Update.
function New-DiscordPlace {
    $l = Join-Path $script:ProgramsDir 'Discord.lnk'
    if (Test-Path -LiteralPath $l) { return $null }
    if ($Update -and @($script:LeaveGone | ForEach-Object { $_.Replace('/', '\') }; $script:Record['takeover'] | ForEach-Object { ([string](Prop $_ 'path')).Replace('/', '\') }) -contains $l) { return $null }
    return $l
}

# Discord's icon for that shortcut. A copy, as the folders of Discord's builds come and go. $null, which is Cinder's own, when
# there is none or it can't be copied.
function Discord-Icon {
    $keep = Join-Path $script:CinderHome 'cinder.ico'
    $at = @(Join-Path $script:DiscordDir 'app.ico') + @(foreach ($d in $script:Phx, $script:DiscordDir) { if ($d -and ($v = Current-Build $d)) { Join-Path $d "phoenix-$v\app.ico" } })
    foreach ($ico in $at) {
        if (-not (Test-Path -LiteralPath $ico -PathType Leaf)) { continue }
        try { [void](Act "copy $ico to $keep" { Copy-Item -LiteralPath $ico $keep -Force }) } catch { Log "$_"; return $null }
        return "$keep,0"
    }
    return $null
}

# Keep Discord's single, user-controlled Startup Apps entry. Never create an
# entry, enable a disabled one, or restore a command supplied by another app.
function Discord-StartupCommand([string]$Original) {
    if (-not $Original) { return }
    $base = [regex]::Escape($script:DiscordDir)
    $app = $base + '\\Discord\.exe'
    $flag = '--start-(?:inactive|minimized)'
    $direct = '^(?:"' + $app + '"|' + $app + ')(?: (?<start>--start-inactive --start-minimized|' + $flag + '))?\z'
    # (Discord 1.0.9275 writes this one, with its own Discord.exe where there is one, and both flags when it starts minimized)
    $squirrel = '^(?:"' + $base + '\\(?:Update|Discord)\.exe"|' + $base + '\\(?:Update|Discord)\.exe) --processStart (?:"Discord\.exe"|Discord\.exe)(?: --process-start-args (?:"(?<start>--start-inactive --start-minimized|' + $flag + ')"|(?<start>' + $flag + ')))?\z'
    if ($Original -match $direct -or $Original -match $squirrel) {
        $argsForDiscord = if ($Matches['start']) { ' -- ' + $Matches['start'] } else { '' }
        return '"' + $script:AppDir + '\Cinder.exe"' + $argsForDiscord
    }
}

function Set-DiscordStartup([switch]$Restore, [hashtable]$Was) {
    if ($script:Side -ne 'stable') { return }
    $now = Get-RegValue $script:RunKey 'Discord'
    if ($now -isnot [string] -or -not $now) { return }
    if ($Restore) {
        $saved = @($script:Record['takeover'] | Where-Object { (Prop $_ 'kind') -eq 'startup' })
        if ($saved.Count -ne 1) { return }
        $next = Prop $saved[0] 'old'
        if ($next -isnot [string] -or (Discord-StartupCommand $next) -ine $now) { return }
        $action = 'Restore Discord at Windows sign-in'
    } else {
        $next = Discord-StartupCommand $now
        if (-not $next) { return }
        if ($Was) {
            # Undo may restore an existing choice, never extend it to an unmanaged entry.
            $prior = @($Was.record['takeover'] | Where-Object { (Prop $_ 'kind') -eq 'startup' })
            if ($prior.Count -ne 1 -or $Was.discordRun -ine $next -or (Prop $prior[0] 'old') -cne $now) { return }
        }
        $script:Takeover += @{ kind = 'startup'; old = $now }
        Save-Takeover
        $action = 'Open Discord with Cinder at Windows sign-in when enabled'
    }
    Act $action {
        if ((Get-RegValue $script:RunKey 'Discord') -ceq $now) {
            Set-ItemProperty -LiteralPath $script:RunKey -Name Discord -Value $next -ErrorAction Stop
        }
    }
}

# "Discord (GPUI)": the entry that the switch in Discord's new app makes. It names the program Discord runs as, and with Cinder
# that is a build in Cinder's folder. So nothing is saved of it: with Cinder it opens Cinder, and when Cinder goes, its choice
# moves to the regular Discord's own entry, each time with the flags it has then.

# Whether a sign-in command is this Cinder's as a whole: its Cinder.exe, or Discord in one of its builds, with Discord's own
# flags at most. Any other program in Cinder's folder is somebody else's.
function Startup-InCinder([string]$Command) {
    $flag = '(?:--start-inactive(?: --start-minimized)?|--start-minimized)'
    $exe = [regex]::Escape("$($script:AppDir)\Cinder.exe")
    $build = [regex]::Escape("$($script:CinderHome)\builds\") + '[^\\"]+\\Discord(?:PTB|Canary)?\.exe'
    return $Command -match ('^(?:"' + $exe + '"|' + $exe + ')(?: -- ' + $flag + ')?\z') -or $Command -match ('^(?:"' + $build + '"|' + $build + ')(?: ' + $flag + ')?\z')
}

# One of the two entries gets this command, or goes without one, if it is still what it was. Undo-Install knows it then.
function Set-Startup([string]$Name, $Now, $Next) {
    Act "$(if ($Next) { "set $($script:RunKey)\$Name to $Next" } else { "remove $($script:RunKey)\$Name" }) (was: $Now)" {
        if ((Get-RegValue $script:RunKey $Name) -cne $Now) { return }
        $script:StartupWrote += @{ name = $Name; old = $Now; new = $Next }
        if ($Next) { Set-ItemProperty -LiteralPath $script:RunKey -Name $Name -Value $Next -ErrorAction Stop }
        else { Remove-ItemProperty -LiteralPath $script:RunKey -Name $Name -ErrorAction Stop }
    }
}
function Startup-Flags([string]$Command) {
    if ($Command -match '(?:--start-inactive --start-minimized|--start-inactive|--start-minimized)(?="?\z)') { return $Matches[0] }
    return ''
}

# Mode Replace: an entry of the new app that starts the regular Discord or one of Cinder's builds opens Cinder.
function Startup-ToCinder {
    $now = Get-RegValue $script:RunKey 'Discord (GPUI)'
    if ($script:Side -ne 'stable' -or $now -isnot [string]) { return }
    # (Discord's own folder with a version counts here as well)
    if (-not (Startup-InCinder $now) -and -not (Discord-StartupCommand ($now -replace '\\phoenix-[0-9.]+\\Discord\.exe', '\Discord.exe'))) { return }
    $flags = Startup-Flags $now
    $next = "`"$($script:AppDir)\Cinder.exe`"" + $(if ($flags) { " -- $flags" })
    if ($next -cne $now) { Set-Startup 'Discord (GPUI)' $now $next }
}

# Cinder goes, or no longer stands in for Discord: no entry of these names opens it. Without another Discord they stay until
# the very end of an uninstall (Last).
function Startup-ToDiscord([switch]$Last) {
    $name = $script:AppExe -replace '\.exe$'   # (the regular Discord's own entry; its switch knows no other one)
    $exe = $null
    foreach ($n in 'Update.exe', $script:AppExe) { $at = Join-Path $script:DiscordDir $n; if (Test-Path -LiteralPath $at -PathType Leaf) { $exe = $at } }
    $now = Get-RegValue $script:RunKey $name; $new = Get-RegValue $script:RunKey 'Discord (GPUI)'
    # (as Discord 1.0.9275 writes it)
    $form = { param($flags) "`"$exe`" --processStart $($script:AppExe)" + $(if ($flags) { " --process-start-args `"$flags`"" }) }
    if ($now -is [string] -and (Startup-InCinder $now)) {
        if ($exe) { Set-Startup $name $now (& $form (Startup-Flags $now)) } elseif ($Last) { Set-Startup $name $now $null }
    }
    if ($new -isnot [string] -or -not (Startup-InCinder $new)) { return }
    if ($exe) {
        # (the first byte of Windows' own mark is odd for an entry that is switched off: then a new one would be on)
        $mark = @(Get-RegValue "$($script:RunKey -replace '\\[^\\]+\z')\Explorer\StartupApproved\Run" 'Discord (GPUI)')
        if ($null -eq $now -and -not ($mark.Count -and $mark[0] -band 1)) { Set-Startup $name $null (& $form (Startup-Flags $new)) }
    } elseif ($own = Discord-Own) {   # (only folders with versions: Discord's new app, whose own entry this is)
        $flags = Startup-Flags $new
        Set-Startup 'Discord (GPUI)' $new ("`"$($own.target)`"" + $(if ($flags) { " $flags" }))
        return
    } elseif (-not $Last) { return }
    Set-Startup 'Discord (GPUI)' $new $null
}

# Mode Replace: Discord's shortcuts and discord:// open Cinder, and Cinder has no icon of its own. Alongside: it has its
# own icon, and Discord's stay as they are. Was (Undo-Install): Cinder's icons as they were before.
function Set-EntryPoints([string]$Mode, [bool]$Desk, [hashtable]$Was) {
    $exe = Join-Path $script:AppDir 'Cinder.exe'
    $stoodIn = $script:Record['mode'] -eq 'Replace'   # (before Save-Takeover writes the new one)
    # Switching or repairing: what the last install took over goes back first.
    Restore-EntryPoints
    Save-ProtoBefore
    $script:Takeover = @($script:Record['takeover'])   # what could not be put back
    Save-Takeover
    if ($Mode -ne 'Replace') {
        Set-OwnIcons (-not $Was -or $Was.links) $Desk
        # (only at the change: later, a switch turned on in Cinder's Discord is meant for that one. Undo-Install does its own)
        if (-not $Was -and $stoodIn) { Startup-ToDiscord }
        'alongside: Discord''s own shortcuts and links stay as they are'
        return
    }
    $bk = Join-Path $script:CinderHome 'takeover'
    $n = 0
    $found = @(Discord-Shortcuts)
    if ($Was) { $found = @($found | Where-Object { $Was.taken -contains $_.path }) }
    if ($DryRun) { $found += @(Taken-Shortcuts | ForEach-Object { @{ path = $_; info = (Read-Shortcut $_) } }) }   # (none of them went back)
    foreach ($s in $found) {
        $n++
        $backup = Join-Path $bk "shortcut-$n.lnk"   # (or the next free one)
        $taken = @($script:Takeover | Where-Object { (Prop $_ 'kind') -eq 'shortcut' } | ForEach-Object { [string](Prop $_ 'backup') } | Where-Object { $_ })
        Act "back up $($s.path) to $backup" { $script:Kept = Keep-Once $s.path $bk { param($k) "shortcut-$($k + 1).lnk" } $taken }
        if (-not $DryRun) { $backup = $script:Kept }
        $icon = if ($s.info.icon -and $s.info.icon -notmatch '^,') { $s.info.icon } else { "$($s.info.target),0" }
        $t = @{ kind = 'shortcut'; path = $s.path; backup = $backup }
        # (locked: read-only since Cinder, below. readonly: it was before, and goes back like that)
        if ($s.path -ieq (Menu-Icon)) { $t[$(if ([IO.File]::GetAttributes($s.path) -band [IO.FileAttributes]::ReadOnly) { 'readonly' } else { 'locked' })] = $true }
        $script:Takeover += $t
        Save-Takeover
        New-Shortcut $s.path $exe ([string](Prop $s 'forward')) $script:AppDir 'Discord with Cinder' $icon
        [void](Set-ReadOnly $s.path $true)
    }
    # Something always opens Cinder: with no Discord shortcut at all it makes one, and where it can't, Cinder has its own icon.
    $own = [bool]($Was -and $Was.links)
    # A sign-in shortcut alone leaves no icon to click after closing Discord.
    $startupDir = Join-Path $script:ProgramsDir 'Startup'
    $manual = @($found | Where-Object { [IO.Path]::GetDirectoryName($_.path) -ine $startupDir })
    if (-not $manual.Count -and -not @(Taken-Shortcuts | Where-Object { (Read-Shortcut $_).target -ieq $exe }).Count) {   # (one that opens app.prev opens nothing soon)
        $l = New-DiscordPlace
        if ($Was -and $Was.taken -notcontains $l) { $l = $null }
        if ($l) {
            $icon = Discord-Icon
            $script:Takeover += @{ kind = 'shortcut'; path = $l; backup = ''; created = $true; locked = $true }
            Save-Takeover
            New-Shortcut $l $exe '' $script:AppDir 'Discord with Cinder' $icon
            [void](Set-ReadOnly $l $true)
        } elseif (-not $Was) { $own = $true }
    }
    if ($own) { Set-OwnIcons $true $Desk }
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
    Set-DiscordStartup -Was $Was
    if (-not $Was) { Startup-ToCinder }
    if (-not $own) { Set-OwnIcons $false $Desk }   # (last: until here they were what surely opens Cinder)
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
    # (nothing is taken over that the record does not name)
    if (-not $DryRun -and @((To-Hash (Read-Json $script:RecordPath))['takeover']).Count -ne @($script:Takeover).Count) { throw "$($script:RecordPath) could not be saved" }
}


# What starts Discord itself: @{ target; args; dir; icon }, or $null when it is not installed. Its own
# shortcuts start Discord\Discord.exe.
function Discord-Own {
    $ico = Join-Path $script:DiscordDir 'app.ico'
    $icon = if (Test-Path -LiteralPath $ico -PathType Leaf) { "$ico,0" } else { $null }
    $exe = Join-Path $script:DiscordDir $script:AppExe; $update = Join-Path $script:DiscordDir 'Update.exe'
    if (Test-Path -LiteralPath $exe -PathType Leaf) { return @{ target = $exe; args = ''; dir = $script:DiscordDir; icon = $icon } }
    if (Test-Path -LiteralPath $update -PathType Leaf) { return @{ target = $update; args = "--processStart $($script:AppExe)"; dir = $script:DiscordDir; icon = $icon } }
    $v = Current-Build $script:DiscordDir
    if (-not $v) { return $null }
    $dir = Join-Path $script:DiscordDir "phoenix-$v"
    return @{ target = (Join-Path $dir (App-Exe $dir)); args = ''; dir = $dir; icon = $icon }
}

# A folder that is no link, and that Windows can look into.
function Plain-Folder([string]$At) {
    try {
        $a = [IO.File]::GetAttributes($At)
        if ($a -band [IO.FileAttributes]::ReparsePoint -or -not ($a -band [IO.FileAttributes]::Directory)) { return $false }
        [void][IO.Directory]::GetFileSystemEntries($At); return $true
    } catch { return $false }
}

# REST, a path in FOLDER, is gone for sure: it, or a folder on the way to it, has no entry in a folder that can be looked into. Not
# seeing it isn't enough: behind a link there can be a drive that is away for now, and a folder can be locked.
function Surely-Gone([string]$Folder, [string]$Rest) {
    $at = $Folder.TrimEnd('\')
    foreach ($part in @('') + @($Rest.Split('\') | Where-Object { $_ })) {
        if ($part) { if (-not (Plain-Folder $at)) { return $false }; $at = "$at\$part" }
        try { [void][IO.File]::GetAttributes($at) } catch { return $_.Exception.GetBaseException() -is [IO.FileNotFoundException] }   # (no such folder on the way is another error)
    }
    return $false
}

# Discord is gone from the computer for sure: its folder is, or there is no Discord in it (nor any program in a build of it: which one
# is Discord's can be unknown).
function Discord-Gone {
    if (Surely-Gone $script:DiscordDir '') { return $true }
    foreach ($f in $script:AppExe, 'Update.exe') { if (-not (Surely-Gone $script:DiscordDir $f)) { return $false } }
    try {
        foreach ($b in [IO.Directory]::GetFileSystemEntries($script:DiscordDir, 'phoenix-*')) {
            if (-not (Plain-Folder $b) -or [IO.Directory]::GetFileSystemEntries($b, '*.exe').Length) { return $false }
        }
    } catch { return $false }
    return $true
}

# This program was in Discord's own folder or in the copy that Cinder downloaded, and is gone for sure. COPYTOO: that copy goes with
# this uninstall (only with Cinder's marker in it: Do-Uninstall).
function Gone-Discord([string]$Exe, [bool]$CopyToo) {
    $copy = ([string]$script:Record['phoenix_owned']).TrimEnd('\')
    foreach ($folder in @($script:DiscordDir, $copy | Where-Object { $_ })) {
        if (-not $Exe.StartsWith("$folder\", [StringComparison]::OrdinalIgnoreCase)) { continue }
        if ($CopyToo -and $folder -eq $copy -and (Plain-Folder $copy) -and [IO.File]::Exists("$copy\.cinder-phoenix")) { return $true }
        return Surely-Gone $folder $Exe.Substring($folder.Length + 1)
    }
    return $false
}

# Puts back what install.json says was taken over, each only while it still points at Cinder
# (Discord may have rewritten it since; then Discord's version stays). A shortcut whose backup is gone
# starts Discord itself. One that cannot be put back, or cannot be read (then it is not known to be
# Cinder's), is left alone and stays in the record, with why in $script:NotBack.
# The record can be broken, incomplete or missing: Discord's shortcuts that open Cinder count too.
# A backup is used only when it is a shortcut that can be read, and deleted only when it is in Cinder's own
# takeover folder.
# A backup that opened a Discord which an update of Discord has removed since: the shortcut starts Discord itself then.
# One that is gone from its place comes back from its backup, if the Discord it opens is still there, and never over something
# that is in that place by then. When that doesn't work, nothing opens Cinder there, so an uninstall goes on: it is in
# $script:Gone, for Gone-Lines. Gone and without a backup: the user deleted it, as the message above says.
# One that Cinder made (created) is deleted instead: there was none before it. But Discord makes the one in the Start menu too, when
# it starts and there is none, or writes over Cinder's. Cinder.exe then saved Discord's as takeover\start-menu.lnk before it pointed
# that one at Cinder (launcher/cinder.py, taken_shortcuts): that comes back, or it starts Discord itself, and without Discord it goes.
# -Leaving (an uninstall; -CopyToo: the copy of Discord that Cinder downloaded goes with it): when Discord is gone from the computer for
# sure, one that opens Cinder goes too, and Discord's doesn't come back: it would open nothing.
$script:NotBack = @()
$script:Gone = @()        # @{ path; backup; why; left }; left: it is in a place Cinder doesn't know
$script:LeaveGone = @()   # paths that stay gone in this run (Entries-Before)
$script:Kept = $null
function Check-ShortcutBackup([string]$Path) {
    $f = Get-Item -LiteralPath $Path -Force
    if (-not $f.PSIsContainer -and $f.Length -gt 0 -and -not ($f.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        $s = Read-Shortcut $Path
        if ($s -and $s.target -and ($DryRun -or -not (Is-OurExe $s.target))) { return }
    }
    throw "its backup $Path cannot be read: put a working copy there, or move it away"
}
function Remove-Backup([string]$Path) {
    $f = Get-Item -LiteralPath $Path -Force
    if ($f.PSIsContainer -or $f.Attributes -band [IO.FileAttributes]::ReparsePoint -or
        $f.DirectoryName -ine [IO.Path]::GetFullPath((Join-Path $script:CinderHome 'takeover'))) { return }
    Remove-Item -LiteralPath $Path -Force
}
# What Cinder.exe saved beside a backup (launcher/cinder.py, retake_shortcuts): Discord's own later versions of that shortcut,
# and what an ended Cinder left unfinished.
function Remove-Later([string]$Backup) {
    if (-not $Backup -or -not (Is-OurBackup $Backup)) { return }
    $names = '^' + [regex]::Escape((Split-Path -Leaf $Backup)) + '\.(kept-\d+|new-\d+|([0-9a-f]{8}\.)?part)$'
    foreach ($later in @(Get-ChildItem -LiteralPath (Split-Path $Backup) -Force -File -ErrorAction SilentlyContinue | Where-Object { $_.Name -match $names })) {
        try { Act "remove $($later.FullName)" { Remove-Backup $later.FullName } } catch { "$($later.FullName) could not be removed: $($_.Exception.Message)" }
    }
}
function Taken-Shortcuts {
    if ($script:Side -ne 'stable') { return @() }
    return @(& $DiscordLnks | Where-Object { Opens-Cinder $_ })
}
# Src over To, whole or not at all: written beside it first, under a name nobody has yet. When that fails, only
# the file this call made is removed. IfFree: only where nothing is.
function Copy-Whole([string]$Src, [string]$To, [switch]$IfFree) {
    $b = [IO.File]::ReadAllBytes($Src)
    $new = "$To.$([Guid]::NewGuid().ToString('N')).cinder-new"
    $f = New-Object IO.FileStream $new, ([IO.FileMode]::CreateNew)   # (fails when something has the name)
    $open = $false
    try {
        try { $f.Write($b, 0, $b.Length); $f.Flush($true) } finally { $f.Dispose() }
        if ($IfFree) { [IO.File]::Move($new, $To); return }
        $open = Set-ReadOnly $To $false
        Move-Item -LiteralPath $new $To -Force
    } catch { $why = $_; try { [IO.File]::Delete($new) } catch { }; if ($open) { [void](Set-ReadOnly $To $true) }; throw $why }
}

# Whether a saved copy is where Cinder keeps them: directly in its takeover folder, and that is no link.
function Is-OurBackup([string]$Path) {
    try {
        $in = [IO.Path]::GetFullPath((Join-Path $script:CinderHome 'takeover'))
        return [IO.Path]::GetDirectoryName([IO.Path]::GetFullPath($Path)) -ieq $in -and -not (Is-Link $in)
    } catch { return $false }
}

function Restore-EntryPoints([switch]$Leaving, [bool]$CopyToo) {
    $noDiscord = $Leaving -and (Discord-Gone)
    Set-DiscordStartup -Restore
    Restore-Protocol $noDiscord $CopyToo
    $script:NotBack = @(); $script:Gone = @()
    $list = @($script:Record['takeover'] | Where-Object { (Prop $_ 'kind') -eq 'shortcut' -and (Prop $_ 'path') } |
        ForEach-Object { [pscustomobject]@{ kind = 'shortcut'; path = $_.path; backup = [string](Prop $_ 'backup'); created = [bool](Prop $_ 'created')
            locked = [bool](Prop $_ 'locked'); readonly = [bool](Prop $_ 'readonly') } })
    foreach ($l in @(Taken-Shortcuts)) { if (-not ($list | Where-Object { $_.path -ieq $l })) { $list += [pscustomobject]@{ kind = 'shortcut'; path = $l; backup = ''; created = $false; locked = $false; readonly = $false } } }
    $existingLinks = @()
    if ($script:Side -eq 'stable') { $existingLinks = @(Find-DiscordLinks) }
    $menu = Menu-Icon; $menuSaved = Join-Path $script:CinderHome 'takeover\start-menu.lnk'
    $kept = @()
    foreach ($t in $list) {
        if ($t.kind -eq 'shortcut') {
            # (only in the places Cinder knows, and only from its own folder)
            $discords = $t.path -ieq $menu -and (Is-OurBackup $menuSaved) -and (Test-Path -LiteralPath $menuSaved -PathType Leaf)
            $known = @(& $DiscordLnks) -contains $t.path; $ours = $t.backup -and (Is-OurBackup $t.backup)
            # Extra links were never created by Cinder. Restore only a recorded,
            # backed-up link that still belongs to this install.
            $extra = -not $known -and $ours -and -not $t.created -and $existingLinks -contains $t.path
            if ((-not $known -and -not $extra) -or ($t.backup -and -not $ours -and -not (Test-Path -LiteralPath $t.path))) {
                $kept += $t
                if ($script:LeaveGone -contains $t.path) { "left $($t.path): it is gone"; continue }
                $script:Gone += @{ path = $t.path; backup = $t.backup; why = ''; left = $true }
                "left $($t.path) as it is: Cinder only restores shortcuts in the places it knows"
                continue
            }
            try {
                if (Test-Path -LiteralPath $t.path) { [IO.File]::OpenRead($t.path).Dispose() }   # in use: it would read as no shortcut at all
                $now = Read-Shortcut $t.path
                if ((Test-Path -LiteralPath $t.path) -and -not ($now -and $now.target) -and -not $DryRun) {
                    throw 'it cannot be read, so it is not known where it points: delete it if you do not need it'
                }
                if ($extra -and (-not $now -or -not (Is-OurExe $now.target))) {
                    "left $($t.path): it no longer points at Cinder"
                    continue
                }
                if ($t.created) {
                    if (-not (Test-Path -LiteralPath $t.path)) { if ($script:LeaveGone -contains $t.path) { $kept += $t }; "$($t.path) is gone already" }
                    elseif (-not $now -or -not (Is-OurExe $now.target)) { if ($t.locked) { [void](Set-ReadOnly $t.path $false) }; "left $($t.path): it no longer points at Cinder" }
                    elseif (-not $discords) { Act "remove $($t.path) (Cinder made it)" { Remove-Item -LiteralPath $t.path -Force } $t.path }
                    if (-not $discords -or -not $now -or -not (Is-OurExe $now.target)) { continue }
                }
                $saved = $ours -and (Test-Path -LiteralPath $t.backup)
                $there = Test-Path -LiteralPath $t.path
                $from = if ($saved) { $t.backup } elseif ($discords -and $there) { $menuSaved } else { '' }
                if ($noDiscord -and (-not $there -or ($now -and (Is-OurExe $now.target))) -and (-not $from -or (Gone-Discord ([string](Prop (Read-Shortcut $from) 'target')) $CopyToo))) {
                    if ($there) { Act "remove $($t.path) (Discord is gone)" { Remove-Item -LiteralPath $t.path -Force } $t.path }
                    if ($saved) { try { Act "remove $($t.backup)" { Remove-Backup $t.backup } } catch { "its backup $($t.backup) could not be removed: $($_.Exception.Message)" } }
                    continue
                }
                if ($extra -and -not $there) { continue }
                if ($saved -and -not $DryRun -and -not (Test-Path -LiteralPath $t.path)) {
                    if ($script:LeaveGone -contains $t.path) { $kept += $t; "left $($t.path): it is gone; the original stays in $($t.backup)"; continue }
                    try {
                        Check-ShortcutBackup $t.backup
                        $to = (Read-Shortcut $t.backup).target
                        if (-not [IO.File]::Exists($to)) { throw "what it opened is not there any more: $to" }
                        New-Item -ItemType Directory -Force -Path (Split-Path $t.path) | Out-Null
                        Copy-Whole $t.backup $t.path -IfFree
                        if ($t.readonly) { [void](Set-ReadOnly $t.path $true) }
                        "$($t.path) was gone: it is back from $($t.backup)"
                    } catch { $kept += $t; $script:Gone += @{ path = $t.path; backup = $t.backup; why = $_.Exception.Message; left = $false }; "$($t.path) is gone and could not be put back: $($_.Exception.Message)"; continue }
                    try { Remove-Backup $t.backup } catch { "its backup $($t.backup) could not be removed: $($_.Exception.Message)" }
                    continue
                }
                if ($now -and -not (Is-OurExe $now.target) -and -not $DryRun) {
                    if ($t.locked) { [void](Set-ReadOnly $t.path $false) }
                    "left $($t.path): it no longer points at Cinder$(if ($saved) { "; the original stays in $($t.backup)" })"
                    continue
                }
                if ($saved) {
                    Check-ShortcutBackup $t.backup
                    $to = [string](Read-Shortcut $t.backup).target; $own = $null
                    if ($to.StartsWith("$($script:DiscordDir)\", [StringComparison]::OrdinalIgnoreCase) -and -not [IO.File]::Exists($to)) { $own = Discord-Own }
                    # whole or not at all; and the backup goes only once the original is back
                    if ($own) {
                        "$($t.path): what it opened is not there any more ($to), so it starts $($own.target)"
                        New-Shortcut $t.path $own.target $own.args $own.dir 'Discord' $own.icon
                    } else { Act "restore $($t.path) from $($t.backup)" { Copy-Whole $t.backup $t.path } }
                    if ($t.readonly) { [void](Set-ReadOnly $t.path $true) }
                    try { Act "remove $($t.backup)" { Remove-Backup $t.backup } } catch { "$($t.path) is back, but its backup $($t.backup) could not be removed: $($_.Exception.Message)" }
                    continue
                }
                if ($discords) {
                    $to = $null
                    try { Check-ShortcutBackup $menuSaved; $to = [string](Read-Shortcut $menuSaved).target } catch { "$($_.Exception.Message)" }
                    if ($to -and [IO.File]::Exists($to)) { Act "restore $($t.path) from $menuSaved" { Copy-Whole $menuSaved $t.path }; continue }
                }
                $own = Discord-Own
                if (-not $own -and $discords) {     # (as it was, unless Discord is gone for sure: Discord-Gone)
                    $gone = Discord-Gone
                    if ($to -and -not ($gone -and (Gone-Discord $to $CopyToo))) { Act "restore $($t.path) from $menuSaved" { Copy-Whole $menuSaved $t.path }; continue }
                    if ($gone) { Act "remove $($t.path) (Discord is gone)" { Remove-Item -LiteralPath $t.path -Force } $t.path; continue }
                }
                if (-not $own) { throw "its backup is gone and Discord is not installed: install Discord, or delete this shortcut" }
                "$($t.path): $(if ($discords) { 'Discord made it' } else { 'its backup is gone' }), so it starts $($own.target)"
                New-Shortcut $t.path $own.target $own.args $own.dir 'Discord' $own.icon
                if ($t.readonly) { [void](Set-ReadOnly $t.path $true) }
            } catch { $kept += $t; $script:NotBack += "$($t.path): $($_.Exception.Message)"; "could not put back $($t.path): $($_.Exception.Message)" }
        }
    }
    $still = @($kept | ForEach-Object { $_.backup })
    foreach ($t in $list) { if ($still -notcontains $t.backup) { Remove-Later $t.backup } }
    if (@($kept | ForEach-Object { $_.path }) -notcontains $menu -and (Is-OurBackup $menuSaved)) {
        Remove-Later $menuSaved
        if (Test-Path -LiteralPath $menuSaved -PathType Leaf) {
            try { Act "remove $menuSaved" { Remove-Backup $menuSaved } } catch { "$menuSaved could not be removed: $($_.Exception.Message)" }
        }
    }
    $script:Record['takeover'] = $kept
}
# What to say about Discord's shortcuts that were gone and could not come back.
function Gone-Lines {
    foreach ($g in $script:Gone) {
        if ($g.left) { "The shortcut $($g.path) was left as it is: Cinder only restores shortcuts in the places it knows.$(if ($g.backup) { " Its saved copy is $($g.backup)" })"; continue }
        "The Discord shortcut $($g.path) is missing and could not be put back ($($g.why)). Its saved copy is $($g.backup)"
    }
}

# discord:// as it is now: @{ command; icon; existed }.
function Proto-Now {
    $c = Get-RegValue $script:ProtoKey '(default)'
    return @{ command = $c; icon = (Get-RegValue $script:ProtoIcon '(default)')
        existed = ($null -ne $c -or $null -ne (Get-RegValue $script:ProtoRoot 'URL Protocol')) }
}

function Into-Cinder([string]$Value) {
    # (not Cinder\ptb or Cinder\canary, another channel's own Cinder, for stable's)
    if ($script:Side -eq 'stable' -and $Value -match ([regex]::Escape($script:CinderHome) + '\\(ptb|canary)\\')) { return $false }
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
    if ($null -ne (Prop $b 'existed')) { return @{ command = (Prop $b 'command'); icon = (Prop $b 'icon'); existed = $b.existed } }
    # an install.json from before protocol_before: the takeover entry knew the command
    foreach ($t in @($script:Record['takeover'])) {
        if ((Prop $t 'kind') -eq 'protocol' -and $null -ne (Prop $t 'created')) { return @{ command = (Prop $t 'old'); icon = $null; existed = -not $t.created } }
    }
    return $null
}

# The default value of a key under discord://, and the keys above it as far as nothing else is in them.
# (Remove-ItemProperty cannot remove a default value)
function Remove-ProtoValue([string]$Key) {
    $k = (Get-Item -LiteralPath $Key).OpenSubKey('', $true)
    try { $k.DeleteValue('', $false) } finally { $k.Close() }
    while ($Key -ine $script:ProtoRoot) {
        $k = Get-Item -LiteralPath $Key; $more = $k.SubKeyCount + $k.ValueCount; $k.Close()
        if ($more) { return }
        Remove-Item -LiteralPath $Key
        $Key = Split-Path $Key
    }
}

# discord:// back to what it was before Cinder, wherever it points into Cinder's folder now: the
# handler a Replace install set, or the one Discord's exe registered from Cinder\builds. A value
# anything else wrote since (Discord's own install) stays: the command and the icon are looked at one by
# one, and without anything to put back only the one that points here goes.
function Restore-Protocol([bool]$NoDiscord, [bool]$CopyToo) {
    $n = Proto-Now
    $cmdOurs = Into-Cinder $n.command; $iconOurs = Into-Cinder $n.icon
    if (-not $cmdOurs -and -not $iconOurs) { return }
    $b = Proto-Before
    if ($NoDiscord -and $b -and [string]$b.command -match '^\s*"?([^"]+?\.exe)' -and (Gone-Discord $matches[1] $CopyToo)) { $b = $null }   # (it would open nothing)
    if (-not $b) {   # not recorded (or the record is lost): what Discord registers for itself
        $own = Discord-Own
        if ($own -and -not $own.args) { $b = @{ command = "`"$($own.target)`" --url -- `"%1`""; icon = "`"$($own.target)`",0"; existed = $true } }
    }
    if (-not $b -or -not $b.existed) {
        $which = @($(if ($cmdOurs) { 'command' }), $(if ($iconOurs) { 'icon' }) | Where-Object { $_ }) -join ' and '
        Act "remove the discord:// $which (it points into $(Short $script:CinderHome), and there was none before Cinder or Discord is not installed)" {
            if ($cmdOurs) { Remove-ProtoValue $script:ProtoKey }
            if ($iconOurs) { Remove-ProtoValue $script:ProtoIcon }
            # nothing below it any more, and no value of anybody else's: what is left only says "a link", and opens nothing
            $root = Get-Item -LiteralPath $script:ProtoRoot
            $more = $root.SubKeyCount -or ($root.GetValueNames() | Where-Object { $_ -notin '', 'URL Protocol' })
            $root.Close()
            if (-not $more) { Remove-Item -LiteralPath $script:ProtoRoot }
        }
        return
    }
    if ($cmdOurs) {
        if ($null -ne $b.command) { Act "restore discord:// to $($b.command)" { Set-ItemProperty -LiteralPath $script:ProtoKey -Name '(default)' -Value $b.command } }
        else { Act "remove the discord:// command (it points into $(Short $script:CinderHome))" { Remove-ProtoValue $script:ProtoKey } }
    }
    if ($iconOurs) {
        if ($null -ne $b.icon) { Act "restore the discord:// icon to $($b.icon)" { Set-ItemProperty -LiteralPath $script:ProtoIcon -Name '(default)' -Value $b.icon } }
        else { Act "remove the discord:// icon (it points into $(Short $script:CinderHome))" { Remove-ProtoValue $script:ProtoIcon } }
    }
}

# What Cinder.exe reads from launcher.json when it gets ready. Who opens its links comes later (Register-Cinder).
function Save-Settings([string]$Gate) {
    $cfg = $script:LCfg
    # the launcher's Phoenix: Discord's own folder is its default; anything else is written down
    if ($script:Phx -and $script:Phx -ine $script:DiscordDir) { $cfg['source'] = $script:Phx; $cfg.Remove('own_app') } else { $cfg.Remove('source') }
    $cfg['app_access'] = ($Gate -eq 'Open')
    $cfg['check_update'] = Join-Path $script:CinderHome 'install.ps1'
    $cfg.Remove('paused'); $cfg.Remove('pin')
    if ($script:PhxVersion -and (Compat $script:PhxVersion).status -eq 'bad') { $cfg['paused'] = $script:PhxVersion }   # known not to work
    Save-Json $script:LauncherCfg $cfg
    # (a Discord that Cinder downloaded is known from here on, also when the rest fails)
    if ($script:PhxOwned -and $script:PhxOwned -ne $script:Record['phoenix_owned']) { $script:Record['phoenix_owned'] = $script:PhxOwned; Save-Json $script:RecordPath $script:Record }
}

# Replace: each start of Cinder puts discord:// back, as Discord registers it to Cinder's build
function Save-LinkHandler {
    $cfg = $script:LCfg
    $p = @($script:Takeover | Where-Object { $_.kind -eq 'protocol' }) | Select-Object -First 1
    if ($p) { $cfg['url_handler'] = $p.value; $cfg['url_icon'] = $p.icon } else { $cfg.Remove('url_handler'); $cfg.Remove('url_icon') }
    Save-Json $script:LauncherCfg $cfg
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
    Save-LinkHandler
    $rec = @{ version = $script:ReleaseBuild; mode = $Mode; gate = $Gate; desktop = $Desk; base_url = (Saved-Base)
        phoenix = $script:Phx; phoenix_owned = $script:PhxOwned; channel = $script:PhxChannel
        discord_build = $script:PhxVersion; takeover = @($script:Takeover); protocol_before = $script:Record['protocol_before']
        installed = (Get-Date -Format s) }
    Save-Json $script:RecordPath $rec
}

# The watcher, once everything is in place. Cinder starts it with Discord, so this is only for one that this run closed, or for a
# Discord that was opened meanwhile.
function Start-Watcher {
    $exe = Join-Path $script:AppDir 'Cinder.exe'
    if ($DryRun) { Log "would start the watcher: `"$exe`" --watch"; return }
    $watcher = $null
    try { $watcher = Start-Process $exe -ArgumentList '--watch' -WorkingDirectory $script:AppDir -WindowStyle Hidden -PassThru }
    catch { if (-not $script:InUse) { throw }; Log "the watcher didn't start: $($_.Exception.Message)" }
    if ($script:InUse -and (Watcher-Runs $watcher)) { $script:InUse = 'Close Discord completely. Cinder then finishes by itself in a few minutes.' }
}

# Whether a watcher is there for what First-Build left to do. Process: the one just started. It stops at once when another
# one is there (watch.lock), so the lock is only looked at then: this look must not be what makes the new one stop.
function Watcher-Runs($Process) {
    if (-not $Process) { return $false }
    if (-not $Process.WaitForExit(5000)) { return $true }
    return (Lock-Held (Join-Path $script:CinderHome 'watch.lock'))
}

# Cinder.exe --build-only, with the launcher's own progress (progress.txt: "<pct>\t<text>").
function First-Build {
    $script:MapGone = $false; $script:InUse = $null
    $exe = Join-Path $script:AppDir 'Cinder.exe'
    $prog = Join-Path $script:CinderHome 'progress.txt'
    if ($DryRun) {
        Log "would run: `"$exe`" --build-only (and show its progress.txt and progress-detail.txt)"
        Replay-Scan
        return
    }
    Remove-Item -LiteralPath $prog -Force -ErrorAction SilentlyContinue
    Scan-Begin (Join-Path $script:CinderHome 'progress-detail.txt')
    $p = Start-Process $exe -ArgumentList '--build-only', '--allow-build' -WorkingDirectory $script:AppDir -WindowStyle Hidden -PassThru
    $null = $p.Handle   # Windows PowerShell only reports ExitCode for a process whose handle was opened
    $sw = [Diagnostics.Stopwatch]::StartNew()
    while (-not $p.HasExited) {   # (however long it takes: only its exit code says that it failed)
        $t = $null
        try { $t = [IO.File]::ReadAllText($prog) } catch { }
        if ($t -and $t.Contains("`t")) { $pc, $tx = $t.Split("`t", 2); $t = "$tx  $pc%" } else { $t = 'preparing Cinder for Discord' }
        if ($sw.Elapsed.TotalMinutes -ge 5) { $t = "takes longer on this PC: $t" }   # (the step says about 2 minutes)
        Tick $t
        Scan-Poll
        Start-Sleep -Milliseconds 100
    }
    $p.WaitForExit()
    Scan-End
    if ($p.ExitCode -notin 0, 3, 8) { throw "setup for this version of Discord failed. See $($script:CinderHome)\launcher.log" }
    # (it saves in there which Discord it may build for, and a pause)
    if (-not (Reload-Settings)) { throw "Cinder's settings can't be read: $($script:LauncherCfg)" }
    if ($p.ExitCode -eq 3) { $script:MapGone = $true }   # (launcher/cinder.py EXIT_PAUSED) it paused itself: Do-Install says so at the end
    if ($p.ExitCode -eq 8) {   # (launcher/updater.py EXIT_IN_USE) Discord runs from the build before this one: nothing is wrong, Do-Install says what to do
        $open = if ($script:ModeNow -eq 'Replace') { 'it as usual' } else { "`"$($script:LnkName)`" from the Start Menu" }
        $script:InUse = "Close Discord completely, then open $open."
        Log 'not built: Discord was opened during setup'
    }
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
    if (-not $DryRun) { Start-Remover }   # (when it can't be, before anything is changed)
    # (Cinder's folder is a link to somebody else's: only the link goes, and nothing in there is read)
    $away = Linked-Elsewhere
    if ($away) { $script:Record = @{}; $script:PhxOwned = $script:Phx = $null }
    # (.setup: CinderInstaller.exe was cut off in a first install)
    $left = $away -or (Test-Path -LiteralPath "$($script:AppDir).setup") -or (Test-Path -LiteralPath $script:RecordPath) -or @(Taken-Shortcuts).Count -or (Into-Cinder (Proto-Now).command) -or (Into-Cinder (Proto-Now).icon) -or
        $null -ne (Get-RegValue $script:UninstallKey 'UninstallString')   # (all that an uninstall that stopped at its last step left)
    if (-not $script:InstalledVersion -and -not (Test-Path -LiteralPath $script:AppDir) -and -not $script:Record.Count -and -not $left) {
        # (an uninstall that could delete neither this script nor put its entry back: only the script is left of it.
        # Nothing else is looked at here, so a copy of Discord's app that was kept stays)
        $last = Test-Path -LiteralPath (Join-Path $script:CinderHome 'install.ps1') -PathType Leaf
        if ($last) { Remove-UninstallEntry }
        Section 'Nothing to do'
        Say "  Cinder is not installed.$(if ($last -and -not $DryRun) { ' The script an earlier uninstall left behind is gone now.' })"; return
    }
    if (-not $script:Record.Count -and $script:PhxOwned) { $script:Record['phoenix_owned'] = $script:PhxOwned }   # (by its marker)
    $owned = $script:Record['phoenix_owned']
    $removeOwned = $false
    if (-not $owned -and -not $KeepPhoenix -and (Stands-In) -and (Test-Path -LiteralPath (Join-Path $script:OwnedDefault '.cinder-phoenix') -PathType Leaf)) {
        $owned = $script:OwnedDefault; $removeOwned = $true     # (it only stands in for Discord's own app, which stays)
    } elseif ($owned -and -not $KeepPhoenix) {
        # nobody to ask: keep it, as install.sh does (removing it can't be undone)
        $c = Menu "Cinder downloaded Discord's new app to $(Short $owned)" $(if ($script:Interactive) { 1 } else { 2 }) @('Remove this copy too (keep your Discord login and data)', 'Keep it')
        $removeOwned = ($c -eq 1)
    }
    $script:Steps.Clear()
    $sClose = Step 'Close Discord if it is running with Cinder'
    $sEntry = Step "Restore Discord shortcuts and links"
    $sRm = Step $(if ($away) { "Remove $($script:LnkName) (its folder is a link: only the link goes)" }
        else { "Remove $($script:LnkName)$(if ($Purge) { if ($script:Side -eq 'stable') { ' and its data' } else { ' and its own files' } })" })
    if ($removeOwned) { $sPx = Step "Remove the copy of Discord's app Cinder downloaded" }
    $sLast = Step 'Remove the uninstall entry'
    Draw-Plan 'Uninstalling'
    Run-Step $sClose { Close-Cinder }
    Run-Step $sEntry {
        Restore-EntryPoints -Leaving $removeOwned
        # before anything is removed: the record and this script are what a second try needs
        if ($script:NotBack.Count) { throw ($script:NotBack -join '; ') + '. Then uninstall again; nothing was deleted' }
    }
    Run-Step $sRm {
        if ($away) { Act "remove the link $($script:CinderHome)" { Remove-Ours $script:CinderHome (Split-Path $script:CinderHome) } }
        Remove-Cinder
    }
    if ($removeOwned) {
        Run-Step $sPx {
            if (-not $DryRun) { (Get-Place $owned).Dispose() }   # (this very folder, from the marker on)
            if (-not (Test-Path -LiteralPath (Join-Path $owned '.cinder-phoenix') -PathType Leaf)) { "$owned has no Cinder marker; left alone"; return }
            Remove-OwnedPhoenix $owned
        }
    }
    Run-Step $sLast { Remove-UninstallEntry }   # last: with anything still in the way, this is where a second try starts
    End-Plan
    Section 'Done'
    $dr = if ($DryRun) { ' (dry run: nothing changed)' } else { '' }
    $lines = @("Cinder is uninstalled$dr", "Discord's own files were never changed.",
        $(Data-Note))
    # launcher.json goes with every uninstall: it also has what an install worked out (where Discord is, who opens its links, a build
    # to keep), and a later install would take that for what somebody wants now
    if (-not $away -and ($script:Side -ne 'stable' -or -not $Purge)) { $lines += "What you chose about updates, a pause and ""No Access"" $(if ($DryRun) { 'would be' } else { 'is' }) forgotten." }
    Box $lines
    foreach ($l in Gone-Lines) { Say "  $l" }
    # (CinderInstaller.exe says it: nobody sees this script then)
    if ($env:CINDER_GONE_NEWS -and $script:Gone.Count) { try { [IO.File]::WriteAllLines($env:CINDER_GONE_NEWS, [string[]]@(Gone-Lines)) } catch { Log "$_" } }
    if ($away) { Say "  Cinder's folder was a link. Only the link was removed: the files are still in $away" }
    if ($script:StayedBehind) { Say "  Left in $(Short $script:CinderHome), as they are not Cinder's or still needed: $($script:StayedBehind)" }
    if ($script:StayedInApp) { Say "  These files stay, as Cinder did not put them there: $($script:StayedInApp)" }
    foreach ($p in $script:NotOurs) { if (Test-Path -LiteralPath $p) { Say "  Stays, as Cinder gives nothing such a name: $(Short $p)" } }
    # (the downloaded one that was to go has a line of its own when something is left of it)
    foreach ($p in $script:KeptPhoenix | Select-Object -Unique) { if ((Test-Path -LiteralPath $p) -and (-not $removeOwned -or (In-Folder $p $owned) -ne $true)) { Say "  Discord's app stays: $(Short $p)" } }
    if ($script:StayedInPhoenix) { Say "  Left where Cinder had put Discord's app, as it is not Cinder's: $($script:StayedInPhoenix)" }
}

# What happened to the user's data. Cinder PTB and Canary share stable's, one folder up.
function Data-Note {
    $did = if ($DryRun) { 'would be' } else { 'were' }
    if ($script:Away) { return "Cinder's folder is a link to $($script:Away). Nothing in there $(if ($DryRun) { 'would be' } else { 'was' }) deleted." }
    if ($script:Side -ne 'stable') {
        return "$(if ($Purge) { "The files of $($script:LnkName) $did deleted. " })Shared settings, plugins and themes stay in $(Short (Split-Path $script:CinderHome))"
    }
    if ($Purge) { return "Settings, plugins, themes and logs $did deleted." }
    return "Settings, plugins and themes stay in $(Short $script:CinderHome)"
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

# A Phoenix this script downloaded: only what it and Discord's updater put there. Anything else in the
# folder (-Dir can be any folder) stays, and then the folder too.
# With -Dir that is a folder the user chose, so the name alone does not make something Cinder's: Discord's builds and
# install-state are folders, the marker is a file, and none of them is a link. A build has exactly the name Discord gives
# it, or one that Cinder gives a build (patcher/update.py): phoenix-2.0.9.photos is a folder of the user's.
function Remove-OwnedPhoenix([string]$Folder) {
    if ($Folder.Length -gt 3) { $Folder = $Folder.TrimEnd('\') }
    if (Is-Link $Folder) { $script:StayedInPhoenix = "$Folder (it is a link)"; return }
    # (the marker last, and only when nothing else is left: a second try, and the uninstall of CinderInstaller.exe that goes on
    # after this one, know by it that this isn't a folder of Cinder's to delete as a whole)
    foreach ($e in @(Get-ChildItem -LiteralPath $Folder -Force | Sort-Object { [array]::IndexOf(@('.cinder-renewed', '.cinder-phoenix'), $_.Name) })) {
        if ($e.Name -eq '.cinder-phoenix' -and -not $DryRun -and @(Get-ChildItem -LiteralPath $Folder -Force).Count -gt 1) { continue }
        if ($e.Name -notmatch '\Aphoenix-[0-9]+\.[0-9]+\.[0-9]+(\.partial|\.old-[0-9]{10}(-[0-9]+)?)?\z' -and $e.Name -notin 'install-state', '.cinder-phoenix', '.cinder-renewed') { continue }
        if ((Is-Link $e.FullName) -or $e.PSIsContainer -eq ($e.Name -in '.cinder-phoenix', '.cinder-renewed')) { continue }
        Act "remove $($e.FullName)" { Remove-Ours "$Folder\$($e.Name)" $Folder }
    }
    Remove-EmptyFolder $Folder
    if (-not $DryRun -and (Test-Path -LiteralPath $Folder)) { $script:StayedInPhoenix = "${Folder}: " + ((Get-ChildItem -LiteralPath $Folder -Force | ForEach-Object { $_.Name } | Where-Object { $_ -ne '.cinder-phoenix' } | Sort-Object) -join ', ') }
}

# -Dir can be any folder, also one deep in Cinder's own. So before a folder of Cinder's goes as a whole: is a copy of
# Discord's app in it, at any depth? Known by what every copy has in it, and by the record. The record can write the path
# another way (a short name, through a link), so both are compared as Windows writes them, as CinderInstaller.exe does. Where
# it can't say, a folder too many stays (Is-Recorded).
# (The paths go to Windows with \\?\ in front, which takes every name as it is written: without it a space or a dot at the end
# of the last one is dropped, and "x" answers for "x ".)
function Raw-Path([string]$Path) {
    if ($Path -match '^[A-Za-z]:\\') { return "\\?\$Path" }
    if ($Path -match '^\\\\[^?]') { return '\\?\UNC' + $Path.Substring(1) }
    return $Path
}
function Is-Marked([string]$Folder) {
    foreach ($f in '.cinder-phoenix', 'install-state\phoenix.toml', '.cinder-keep') { if ([IO.File]::Exists((Raw-Path "$($Folder.TrimEnd('\'))\$f"))) { return $true } }   # (a record can end with "\")
    return $false
}
function Is-Phoenix([string]$Folder) {
    if (Is-Marked $Folder) { return $true }
    # (without its marker and state, by a build in it: Cinder's own are only in builds)
    try {
        if ($Folder.TrimEnd('\') -notin (Join-Path $script:CinderHome 'builds'), (Join-Path $script:CinderHome 'builds\gate') -and
            @([IO.Directory]::GetDirectories((Raw-Path $Folder)) | Where-Object { [IO.Path]::GetFileName($_) -match '\Aphoenix-[0-9]+\.[0-9]+\.[0-9]+(\.partial|\.old-[0-9]{10}(-[0-9]+)?)?\z' }).Count) { return $true }
    } catch { }
    return (Is-Recorded $Folder)
}
# Whether $Folder is one that the record names. Asked before something is deleted: when a recorded folder is there and nobody can
# tell whether it is this one, it is. By where both really are. When Windows doesn't say that of both in the same way, by their
# times (not by those alone: folders that are made in the same moment have the same ones).
function Is-Recorded([string]$Folder) {
    $mine = $null; $drive = '^\\\\\?\\[A-Za-z]:'
    foreach ($p in $script:Record['phoenix_owned'], $script:PhxOwned, $script:Phx) {
        if (-not $p -or -not [IO.Directory]::Exists($p)) { continue }
        try {
            $there = [IO.Path]::GetFullPath($p); $at = Real-Path $there
            if ($null -eq $mine) { $mine = Real-Path (Raw-Path $Folder) }
            if ($at -and $mine -and ($at -match $drive) -eq ($mine -match $drive)) { $same = [string]::Equals($at, $mine, [StringComparison]::OrdinalIgnoreCase) }
            else { $a = Folder-Times $there; $b = Folder-Times (Raw-Path $Folder); $same = -not $a -or -not $b -or $a -eq $b }
        } catch { $same = $true }
        if ($same) { return $true }
    }
    return $false
}
# When a folder was made and changed. Empty: can't tell, also for a link, which has times of its own.
function Folder-Times([string]$Path) {
    try {
        if ([IO.File]::GetAttributes($Path) -band [IO.FileAttributes]::ReparsePoint) { return '' }
        $made = [IO.Directory]::GetCreationTimeUtc($Path); $changed = [IO.Directory]::GetLastWriteTimeUtc($Path)
        if ($made.Year -le 1601 -or $changed.Year -le 1601) { return '' }   # (what .NET says when there is no answer)
        return "$($made.Ticks) $($changed.Ticks)"
    } catch { return '' }
}
# (a link: whether the way to a recorded copy leads through it; what it points at is never touched)
function Has-Phoenix([string]$Folder) {
    foreach ($p in $script:Record['phoenix_owned'], $script:PhxOwned, $script:Phx) {
        try { if ($p -and ([IO.Path]::GetFullPath($p).TrimEnd('\') + '\').StartsWith($Folder.TrimEnd('\') + '\', [StringComparison]::OrdinalIgnoreCase) -and [IO.Directory]::Exists($p)) { return $true } } catch { }
    }
    if (Is-Link $Folder) { return $false }
    if (Is-Phoenix $Folder) { return $true }
    try { $in = [IO.Directory]::GetDirectories((Raw-Path $Folder)) } catch { return $true }   # (can't be read: nobody knows)
    foreach ($d in $in) { if (Has-Phoenix "$Folder\$([IO.Path]::GetFileName($d))") { return $true } }
    return $false
}
# Deletes a folder of Cinder's, but not a copy of Discord's app in it, nor the folders on the way there.
function Remove-Tree([string]$Folder) {
    if (-not (Has-Phoenix $Folder)) { Act "remove $Folder" { Remove-Ours $Folder }; return }
    if ((Is-Link $Folder) -or (Is-Phoenix $Folder)) { $script:KeptPhoenix += $Folder; return }
    foreach ($e in @(Get-ChildItem -LiteralPath (Raw-Path $Folder) -Force -ErrorAction Stop)) {
        $path = "$Folder\$($e.Name)"
        if ($e.PSIsContainer) { Remove-Tree $path } else { Act "remove $path" { Remove-Ours $path } }
    }
}
# Deletes one file, link or folder of Cinder's inside $Top (Cinder's folder), by CinderInstaller.exe's rules (its OpenFolder and
# remove_ours): from $Top down, one name at a time, each folder held open so that nobody can put another one in its place.
# Whether something is a link says the list of its folder, and a link is never entered. A copy of Discord's app stays, whatever
# was found before. When something isn't what was listed, nothing more is deleted, by this or any later call.
# -Empty: only a folder with nothing in it, and no error when there is.
function Remove-Ours([string]$Path, [string]$Top, [switch]$Empty) {
    Load-Remover
    if (-not $Top) { $Top = $script:CinderHome }
    try { $keep = @([CinderRemover2]::Remove($Top, $Path, [bool]$Empty)) } catch { throw $_.Exception.GetBaseException().Message }
    if ($keep.Count) { $script:KeptPhoenix += $keep }
}
# The same for one that has to be gone, as something takes its place: moved to a folder that is still there, it would end up in it.
function Remove-Whole([string]$Path, [string]$Top) {
    Remove-Ours $Path $Top
    if (Is-There $Path) { throw "$Path is still there: it has something in it that this script does not delete, like a copy of Discord's app. Move that somewhere else, then try again" }
}
# And for one that can stay when a program still uses it.
function Remove-Unused([string]$Path, [string]$Top) {
    try { Remove-Ours $Path $Top } catch { if ([CinderRemover2]::Halted) { throw }; Log "left behind: $_" }
}
function Is-There([string]$Path) {
    try { [void][IO.File]::GetAttributes((Raw-Path $Path)); return $true } catch [IO.FileNotFoundException] { return $false } catch [IO.DirectoryNotFoundException] { return $false } catch { return $true }
}
# A folder as it is now, held open until Dispose(): Real (without any link), Linked, Files, Folders. For the rest of this run the
# path has to lead to this very folder, or nothing is deleted there.
function Get-Place([string]$Folder) {
    Load-Remover
    try { return [CinderRemover2]::Look($Folder) } catch { throw $_.Exception.GetBaseException().Message }
}
# Each run starts afresh: with irm | iex the class stays in the user's session, with what an earlier run stopped at.
function Start-Remover { Load-Remover; [CinderRemover2]::Start() }
# (A class can't be loaded twice in a session: the number in its name goes up with every change in it.)
function Load-Remover {
    if ('CinderRemover2' -as [type]) { return }
    try { Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using Microsoft.Win32.SafeHandles;

public static class CinderRemover2 {
    [StructLayout(LayoutKind.Sequential, Pack = 4)]
    struct Info { public uint Attributes; public long Created, Accessed, Written; public uint Volume, SizeHigh, SizeLow, Links, IndexHigh, IndexLow; }
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true, ExactSpelling = true)]
    static extern SafeFileHandle CreateFileW(string path, uint access, uint share, IntPtr security, uint how, uint flags, IntPtr template);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool GetFileInformationByHandle(SafeFileHandle h, out Info info);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool GetFileInformationByHandleEx(SafeFileHandle h, int kind, IntPtr data, uint size);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool SetFileInformationByHandle(SafeFileHandle h, int kind, byte[] data, uint size);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true, ExactSpelling = true)]
    static extern uint GetFinalPathNameByHandleW(SafeFileHandle h, StringBuilder path, uint size, uint flags);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true, ExactSpelling = true)]
    static extern uint GetFileAttributesW(string path);

    const uint Delete = 0x10000, ListFolder = 1, ReadAttributes = 0x80, WriteAttributes = 0x100, ShareReadWrite = 3, ShareAll = 7, Existing = 3,
               Backup = 0x02000000, NoFollow = 0x00200000, None = 0xffffffff, ReadOnly = 1, Directory = 0x10, Reparse = 0x400;
    static string halted;   // the path where something wasn't what it was listed as
    public static bool Halted { get { return halted != null; } }
    // The folders that were opened by their path in this run, and which ones they were: the path has to lead to the same one every time.
    static readonly Dictionary<string, string> seen = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
    public static void Start() { halted = null; seen.Clear(); }
    static void Stop() {
        if (halted != null) throw new IOException(halted + " was changed by something else at the same time, or is not what it looks like. Nothing more was deleted. Look at that folder");
    }
    // Anything else would count from the folder of the process, which isn't PowerShell's.
    public static bool IsFull(string p) { return Regex.IsMatch(p ?? "", @"\A([A-Za-z]:\\|\\\\[^\\?.]|\\\\\?\\([A-Za-z]:|UNC)\\)"); }

    // Every name as it is written, however long the path: without this Windows drops a space or a dot at the end of the last one.
    static string Raw(string p) {
        if (p.StartsWith(@"\\?\", StringComparison.Ordinal)) return p;
        return p.StartsWith(@"\\", StringComparison.Ordinal) ? @"\\?\UNC" + p.Substring(1) : @"\\?\" + p;
    }
    static string Final(SafeFileHandle h) {
        var b = new StringBuilder(32768);
        uint n = GetFinalPathNameByHandleW(h, b, (uint)b.Capacity, 0);
        if (n == 0) n = GetFinalPathNameByHandleW(h, b, (uint)b.Capacity, 2);   // (a drive without a letter)
        return n > 0 && n < b.Capacity ? b.ToString() : "";
    }
    // Where a path really is, with every link on the way resolved. Empty when Windows doesn't say.
    public static string Final(string path) {
        using (var h = CreateFileW(Raw(path), 0, ShareAll, IntPtr.Zero, Existing, Backup, IntPtr.Zero)) return h.IsInvalid ? "" : Final(h);
    }

    class Entry {
        public string Name;
        public uint Attributes;
        public bool Folder { get { return (Attributes & Directory) != 0; } }   // (also a link to one)
        public bool Link { get { return (Attributes & Reparse) != 0; } }
    }
    // Deletes an open file, link or empty folder.
    static bool Dispose(SafeFileHandle h, uint attributes) {
        if (SetFileInformationByHandle(h, 21, BitConverter.GetBytes(0x1 | 0x2 | 0x10), 4)) return true;   // (delete now, also when it is read-only)
        int why = Marshal.GetLastWin32Error();
        if (why != 87 && why != 50 && why != 1) return false;
        if ((attributes & ReadOnly) != 0) {   // (an older Windows, or a drive that isn't NTFS)
            var basic = new byte[40];
            BitConverter.GetBytes((attributes & ~ReadOnly) != 0 ? attributes & ~ReadOnly : 0x80u).CopyTo(basic, 32);
            SetFileInformationByHandle(h, 0, basic, 40);
        }
        return SetFileInformationByHandle(h, 4, new byte[] { 1 }, 1);
    }
    // A folder, held open: nobody else can rename or delete it until this is closed.
    class Folder : IDisposable {
        public readonly string Path, Real = "";
        public bool Gone;
        public string Id = "";      // which folder it is, whatever its path
        public readonly string At;   // its path for Windows
        SafeFileHandle handle;
        uint attributes;
        bool deletes;
        public bool Open { get { return handle != null; } }
        public Folder(string top) {   // (it may be a link: Linked-Elsewhere and Is-Link have looked)
            if (!IsFull(top)) throw new ArgumentException(top + " is not a full path. Nothing was deleted");
            string full = System.IO.Path.GetFullPath(top + "\\"), was;
            Path = full.TrimEnd('\\');
            At = full.Length > 3 ? Path : full;
            bool known = seen.TryGetValue(Path, out was);
            Try(At, ListFolder | ReadAttributes, Backup);
            if (!Open) { if (Gone && known) halted = Path; return; }
            Real = Final(handle).TrimEnd('\\');
            if (Real == "" || !Look() || (attributes & Directory) == 0) { Dispose(); return; }
            if (!known) seen[Path] = Id + " " + Real;
            else if (was != Id + " " + Real) { halted = Path; Dispose(); }
        }
        public Folder(Folder top, Entry e, bool delete) {
            Path = At = top.Path + "\\" + e.Name;
            Gone = !e.Folder || e.Link;
            if (Gone || !top.Open || halted != null) return;
            if (delete) { deletes = true; Try(Path, Delete | WriteAttributes | ListFolder | ReadAttributes, Backup | NoFollow); }
            if (!Open && !Gone) { deletes = false; Try(Path, ListFolder | ReadAttributes, Backup | NoFollow); }   // (what is in there can still go)
            if (!Open) return;
            Real = Final(handle);
            if (Real == top.Real + "\\" + e.Name && Look() && (attributes & Directory) != 0 && (attributes & Reparse) == 0) return;
            halted = Path;
            Dispose();
        }
        void Try(string path, uint access, uint flags) {
            handle = CreateFileW(Raw(path), access, ShareReadWrite, IntPtr.Zero, Existing, flags, IntPtr.Zero);
            if (!handle.IsInvalid) return;
            int why = Marshal.GetLastWin32Error();
            Gone = why == 2 || why == 3;
            Dispose();
        }
        bool Look() {
            Info i;
            if (!GetFileInformationByHandle(handle, out i)) return false;
            attributes = i.Attributes;
            Id = Number(i);
            return true;
        }
        public void Dispose() { if (handle != null) handle.Dispose(); handle = null; }
        // What is in it. all: that is really everything.
        public List<Entry> In(out bool all) {
            var found = new List<Entry>();
            all = false;
            if (!Open) return found;
            IntPtr data = Marshal.AllocHGlobal(65536);
            try {
                for (int kind = 15; ; kind = 14) {   // (from the start, then on)
                    if (!GetFileInformationByHandleEx(handle, kind, data, 65536)) { all = Marshal.GetLastWin32Error() == 18; return found; }
                    for (int at = 0; ; ) {
                        string name = Marshal.PtrToStringUni(IntPtr.Add(data, at + 68), Marshal.ReadInt32(data, at + 60) / 2);
                        if (name != "." && name != "..") found.Add(new Entry { Name = name, Attributes = (uint)Marshal.ReadInt32(data, at + 56) });
                        int next = Marshal.ReadInt32(data, at);
                        if (next == 0) break;
                        at += next;
                    }
                }
            } finally { Marshal.FreeHGlobal(data); }
        }
        public List<Entry> In() { bool all; return In(out all); }
        public Entry Find(string name) {
            Entry other = null;
            foreach (Entry e in In()) {
                if (e.Name == name) return e;
                if (string.Equals(e.Name, name, StringComparison.OrdinalIgnoreCase)) other = e;
            }
            return other;
        }
        // Deletes one file, one link (never what it leads to) or one empty folder in it. False when it is still there.
        public bool Erase(Entry e) {
            if (!Open || halted != null) return false;
            string path = Path + "\\" + e.Name;
            uint access = Delete | ReadAttributes | ((e.Attributes & ReadOnly) != 0 ? WriteAttributes : 0);
            using (var h = CreateFileW(Raw(path), access, ShareAll, IntPtr.Zero, Existing, Backup | NoFollow, IntPtr.Zero)) {
                if (h.IsInvalid) return Marshal.GetLastWin32Error() == 2;
                Info i;
                if (GetFileInformationByHandle(h, out i) && Final(h) == Real + "\\" + e.Name && ((i.Attributes & Directory) != 0) == e.Folder &&
                    (!e.Folder || ((i.Attributes & Reparse) != 0) == e.Link)) return CinderRemover2.Dispose(h, i.Attributes);
                halted = path;
                return false;
            }
        }
        // Deletes the folder itself, when nothing is in it.
        public bool Remove() {
            bool ok = Open && deletes && halted == null && CinderRemover2.Dispose(handle, attributes);
            Dispose();
            return ok || Gone;
        }
    }

    static string Number(Info i) { return i.Volume.ToString("x") + "-" + i.IndexHigh.ToString("x") + "-" + i.IndexLow.ToString("x"); }
    // What Get-Place returns.
    public sealed class Place : IDisposable {
        public readonly string Real;            // empty when it can't be opened, or isn't there
        public readonly bool Linked, All;       // All: Files and Folders are really everything
        public readonly string[] Files, Folders;
        readonly Folder folder;
        internal Place(string path) {
            folder = new Folder(path);
            Real = folder.Real;
            using (var h = CreateFileW(Raw(folder.At), ReadAttributes, ShareAll, IntPtr.Zero, Existing, Backup | NoFollow, IntPtr.Zero)) {
                var i = new Info();
                bool there = !h.IsInvalid && GetFileInformationByHandle(h, out i);
                Linked = there && (i.Attributes & Reparse) != 0;
                if (folder.Open && !Linked && Number(i) != folder.Id) halted = folder.Path;
            }
            var files = new List<string>();
            var folders = new List<string>();
            foreach (Entry e in folder.In(out All)) (e.Folder ? folders : files).Add(e.Name);
            Files = files.ToArray();
            Folders = folders.ToArray();
        }
        public void Dispose() { folder.Dispose(); }
    }
    public static Place Look(string path) {
        var place = new Place(path);
        if (halted != null) place.Dispose();
        Stop();
        return place;
    }

    // As Is-Phoenix and Has-Phoenix, without the record: a copy that only the record knows was marked before (Mark-Recorded).
    static bool IsDiscord(Folder dir) {
        foreach (string f in new[] { @"\.cinder-phoenix", @"\install-state\phoenix.toml", @"\.cinder-keep" }) {
            uint a = GetFileAttributesW(Raw(dir.Path + f));
            if (a != None && (a & Directory) == 0) return true;
        }
        foreach (Entry e in dir.In())
            if (e.Folder && Regex.IsMatch(e.Name, @"\Aphoenix-[0-9]+\.[0-9]+\.[0-9]+(\.partial|\.old-[0-9]{10}(-[0-9]+)?)?\z", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant)) return true;
        return false;
    }
    static bool HasDiscord(Folder dir) {
        if (IsDiscord(dir)) return true;
        bool all;
        List<Entry> list = dir.In(out all);
        if (!all) return true;   // (can't be read: nobody knows)
        foreach (Entry e in list) {
            if (!e.Folder || e.Link) continue;
            using (var sub = new Folder(dir, e, false)) if (sub.Open ? HasDiscord(sub) : !sub.Gone) return true;
        }
        return false;
    }
    static void Tree(Folder top, Entry e, bool look, List<string> kept, ref string stuck) {
        string path = top.Path + "\\" + e.Name;
        if (!e.Folder || e.Link) { if (!top.Erase(e) && stuck == null) stuck = path; return; }
        using (var dir = new Folder(top, e, true)) {
            if (!dir.Open) { if (!dir.Gone && stuck == null) stuck = path; return; }
            bool has = look && HasDiscord(dir);
            if (has && IsDiscord(dir)) { kept.Add(path); return; }
            foreach (Entry one in dir.In()) Tree(dir, one, has, kept, ref stuck);
            if (!has && !dir.Remove() && stuck == null) stuck = path;
        }
    }
    // Deletes path, which is somewhere in the folder top. Returns the copies of Discord's app in there: those stay.
    public static string[] Remove(string top, string path, bool empty) {
        if (!path.StartsWith(top.TrimEnd('\\') + "\\", StringComparison.OrdinalIgnoreCase)) throw new ArgumentException(path + " is not in " + top);
        var kept = new List<string>();
        var open = new List<Folder>();
        string stuck = null;
        try {
            var at = new Folder(top);
            open.Add(at);
            if (!at.Open) { if (at.Gone && halted == null) return kept.ToArray(); stuck = top; }
            string[] names = path.Substring(top.TrimEnd('\\').Length + 1).Split(new[] { '\\' }, StringSplitOptions.RemoveEmptyEntries);
            for (int i = 0; stuck == null && halted == null; i++) {
                Entry e = at.Find(names[i]);
                if (e == null) break;   // (gone already)
                if (i == names.Length - 1) {
                    if (!empty) Tree(at, e, true, kept, ref stuck);
                    else if (e.Folder && !e.Link) at.Erase(e);
                    break;
                }
                at = new Folder(at, e, false);
                open.Add(at);
                if (!at.Open) { stuck = at.Path; break; }
            }
        } finally { for (int i = open.Count; i-- > 0; ) open[i].Dispose(); }
        Stop();
        if (stuck != null) throw new IOException(stuck + " could not be deleted: a program still uses it, or it is protected");
        return kept.ToArray();
    }
}
'@
    } catch {
        $what = $(if ($Uninstall) { "uninstall Cinder here. Delete $($script:CinderHome)\install.ps1 (only that file), then start CinderInstaller.exe from Cinder's download page and choose Uninstall" }
            else { "install or update Cinder here, as it could not uninstall it either. Use CinderInstaller.exe from Cinder's download page" })
        throw "Windows PowerShell does not compile the part of this script that deletes files ($($_.Exception.Message.Split("`n")[0].Trim())). So this script cannot $what. Nothing was changed"
    }
}

# Cinder's folder can be a link that somebody made to have it on another drive. What is in there is only Cinder's when that is
# a folder of its own and has Cinder in it: no drive, nothing Windows or an account keeps its own things in, nor a folder above
# one. Returns where the link leads to when it isn't; an install (-Install) stops then, and it also takes a folder with nothing
# but what an uninstall leaves. As CinderInstaller.exe's check_home. The folder is held open while it is looked at, and
# [CinderRemover2] deletes nothing in it later when the path leads to another one than now.
function Linked-Elsewhere([switch]$Install) {
    $root = Join-Path $script:LocalAppData 'Cinder'; $above = $null; $at = $null
    try {
        foreach ($d in @($root, $script:CinderHome | Select-Object -Unique)) {
            if ($DryRun -and -not (Is-Link $d)) { continue }   # (nothing is deleted then)
            $above = $at; $at = $null
            $at = Get-Place $d
            if (-not $at.Linked) {
                if ($above -and $at.Real -and $at.Real -ne "$($above.Real)$($d.Substring($root.Length))") { throw "$root was changed by something else at the same time. Nothing was changed" }
                continue
            }
            if (-not (Is-SharedPlace $at.Real) -and ((Holds-Cinder $at.Real) -or (Holds-Cinder $script:CinderHome) -or ($Install -and (Holds-Settings $at)))) { continue }
            $to = $(if (-not $at.Real) { 'something that cannot be opened' } else { $at.Real -replace '^\\\\\?\\UNC\\', '\\' -replace '^\\\\\?\\', '' })
            if ($Install -or $d -ne $script:CinderHome) { $script:Away = $to; throw "$d is a link to $to, and that is not a folder of Cinder's. Nothing was changed" }
            return $to
        }
    } finally { foreach ($p in $above, $at) { if ($p) { $p.Dispose() } } }
}
function Holds-Cinder([string]$Folder) {
    foreach ($f in 'app\Cinder.exe', 'app\CinderInstaller.exe', 'CinderInstaller.removing.exe', 'launcher-state.json') { if ([IO.File]::Exists((Raw-Path "$Folder\$f"))) { return $true } }
    return $false
}
# What an uninstall leaves: the runtime's log is in it, or nothing but Cinder's names. An empty folder is that too.
function Holds-Settings($Place) {
    if ($Place.Files -contains 'cindercore.log' -or $Place.Files -contains 'vpcore.log') { return $true }   # vpcore.log: its name before 1.0.0
    $dirs = $CinderDataFolders
    return $Place.All -and -not @($Place.Files | Where-Object { $_ -in $dirs -or -not (Is-CinderName $_ ($CinderData + 'install.json', 'install.ps1')) }).Count -and
        -not @($Place.Folders | Where-Object { $_ -notin ($dirs + $CinderLeft) }).Count
}
function Is-SharedPlace([string]$Real) {
    if ($Real -notmatch '^\\\\\?\\' -or $Real.EndsWith('\') -or $Real -match '^\\\\\?\\UNC\\[^\\]+(\\[^\\]*)?$') { return $true }
    $known = @('UserProfile', 'LocalApplicationData', 'ApplicationData', 'CommonApplicationData', 'Windows', 'System', 'SystemX86', 'ProgramFiles', 'ProgramFilesX86',
        'DesktopDirectory', 'MyDocuments', 'MyPictures', 'MyMusic', 'MyVideos', 'StartMenu', 'Programs', 'Startup', 'Fonts', 'CommonDocuments' | ForEach-Object { [Environment]::GetFolderPath($_) })
    $known += $script:LocalAppData, $env:PUBLIC, $env:OneDrive
    if ($env:USERPROFILE) { $known += "$env:USERPROFILE\Downloads", "$env:USERPROFILE\Saved Games", "$env:USERPROFILE\AppData\LocalLow" }
    foreach ($k in $known) {
        $k = $(if ($k) { [CinderRemover2]::Final($k) })
        if ($k -and ($k.TrimEnd('\') + '\').StartsWith($Real + '\', [StringComparison]::OrdinalIgnoreCase)) { return $true }
    }
    return $false
}

# Deletes a folder only when nothing is in it.
function Remove-EmptyFolder([string]$Folder) {
    if (Test-Path -LiteralPath $Folder) { Act "remove $Folder if it is empty" { try { [IO.Directory]::Delete($Folder, $false) } catch { } } }
}

# What an uninstall removes from Cinder's folder without -Purge, besides app, install.json and this
# script: the same names as CinderInstaller.exe's kOurDirs and kOurFiles
# (launcher/tests/test_uninstall_lists.py compares them). Settings, plugins, themes and the logs of the
# launcher and the runtime stay. takeover goes only when it is empty: what is still in it was not given back.
$CinderDirs = 'builds', 'updates', 'app.new', 'app.setup'
# app and what an install or update keeps of an earlier one. In these only Cinder's own files go: the ones in
# their list, which comes with every release (install/make_manifest.py), and these.
$CinderApps = 'app', 'app.prev', 'app.old', 'app.failed', 'app.new-2'
$CinderAppFiles = 'Cinder.exe', 'cindercore.dll', 'vpcore.dll', 'version.txt', 'VERSION', 'CinderInstaller.exe', 'install-unfinished', 'cinder-files.txt'
$CinderFiles = 'launcher.json', 'launcher-state.json', 'launcher-state.json.lock', 'launcher.lock', 'watch.lock', 'check.lock', 'open.lock', 'waiting.lock',
    'update.json', 'update.json.lock', 'update-request.json', 'update.lock', 'update-stage.lock',
    'progress.txt', 'progress-detail.txt', 'install.log', 'install.log.1', 'cinder.ico', 'discord-end.json', 'discord-request.json',
    # written beside a file and renamed over it: left behind when that was cut short
    'launcher.json.tmp', 'launcher.json.<mkstemp>.tmp', 'launcher-state.<mkstemp>.tmp', 'shortcut.<mkstemp>.tmp', 'update.json.<mkstemp>.tmp',
    'update-request.json.tmp', 'update-request.json.<mkstemp>.tmp', 'update-request.json.<seconds>.<guid>.taking',
    'update-request.json.<seconds>.<guid>.taking.<mkstemp>.tmp',
    'install.json.<mkstemp>.tmp', 'install.ps1.<mkstemp>.tmp', 'progress.txt.tmp', 'launcher.json.new', 'install.json.new', 'update-request.json.new',
    'discord-end.json.<mkstemp>.tmp', 'discord-request.json.tmp', '.log-<guid>',
    # one that could not be read, kept beside the new one
    'launcher.json.broken', 'launcher.json.broken-<n>', 'install.json.broken', 'install.json.broken-<n>'
# What the runtime keeps there, removed with -Purge (as patcher/linux.py's DATA_NAMES). Anything else stays,
# and the message names it: Cinder's folder also has things that are not Cinder's, like the key a developer's
# PC signs patch maps with (map-signing, tools/mapkey.py).
# The folders that an uninstall can leave besides userplugins and themes: the other channels', and what a stopped install leaves.
$CinderLeft = 'phoenix', 'takeover', 'kept-files', 'ptb', 'canary', 'app.new', 'app.setup'
$CinderData = '.cinder-save-<guid>.tmp', 'settings.json', 'settings.json.tmp', 'settings.json.damaged-<ms>-0', 'settings.json.damaged-<ms>-<nn>',
    'settings.json.last-good.json', 'settings.json.last-good.json.tmp', 'datastore.json', 'datastore.json.tmp', 'datastore.json.bad-<seconds>',
    'msglog.jsonl', 'msglog.jsonl.old', 'notification-log.json', 'notification-log.json.tmp', 'health.json', 'health.json.tmp', 'login-picture.bin', 'login-picture.bin.tmp', 'errors.json',
    'user-plugins.json', 'user-plugins.json.tmp', 'user-plugins-running.json', 'import-vencord.json', 'import-vencord.imported.json', 'import-vencord.read.json',
    'cinder-settings-before-import-<seconds>.json', 'cinder-settings-before-import-<seconds>-<nn>.json',
    'cinder-settings-before-import-<seconds>.json.tmp', 'cinder-settings-before-import-<seconds>-<nn>.json.tmp', 'cindercore.log', 'cindercore.log.1', 'vpcore.log', 'vpcore.log.1', 'launcher.log', 'launcher.log.1',
    'core.lock', 'vp-symbols.json', 'dev-page', 'userplugins', 'themes', 'plugin-types', 'plugin-builds', 'plugin-data', 'userplugins-removed'
# The folders among them. plugin-types: what Cinder writes for a plugin author's editor. plugin-builds: what it compiled. plugin-data: files that plugins keep. userplugins-removed: plugins the user removed.
$CinderDataFolders = 'userplugins', 'themes', 'plugin-types', 'plugin-builds', 'plugin-data', 'userplugins-removed'
# Whether this is one of these names. What changes in a name is exactly as Cinder writes it, so that no name somebody
# gave a file matches: <mkstemp> 8 characters (Python's tempfile), <guid> 32 hex digits, <seconds> a unix time,
# <ms> one in milliseconds, <n> a number up to 999, <nn> one up to 99 (neither is ever 0). The same rules as CinderInstaller.exe's matches().
function Is-CinderName([string]$Name, [string[]]$Names) {
    if ($Name -cmatch '[^\x00-\x7f]') { return $false }   # (-match takes a dotted capital I or the Kelvin sign for an i or a k)
    foreach ($n in $Names) {
        $r = [regex]::Escape($n).Replace('<mkstemp>', '(?-i:[0-9a-z_]{8})').Replace('<guid>', '(?-i:[0-9a-f]{32})').Replace('<seconds>', '[0-9]{10}')
        $r = $r.Replace('<ms>', '[0-9]{13}').Replace('<n>', '[1-9][0-9]{0,2}').Replace('<nn>', '[1-9][0-9]?')
        if ($Name -match "\A$r\z") { return $true }
    }
    return $false
}
$script:StayedBehind = ''
$script:KeptPhoenix = @()   # Remove-Tree: copies of Discord's app in a folder of Cinder's
$script:StayedInPhoenix = ''
$script:StayedInApp = ''
$script:KeptFiles = @()   # Set-Aside: the folders it made in kept-files
$script:KeptStill = @()   # Put-App: the old copies of app that still have files of somebody's in them

function Is-Link([string]$Path) {
    try { return [bool]([IO.File]::GetAttributes((Raw-Path $Path)) -band [IO.FileAttributes]::ReparsePoint) } catch { return $false }
}

# The files Cinder put into its app folder, "/" between the parts, the list itself last (a second try needs
# it). Lines that are not a plain path inside the folder don't count.
function App-Names([string]$Folder) {
    $listed = @(); $list = Join-Path $Folder 'cinder-files.txt'
    if ([IO.File]::Exists($list)) { $listed = @([IO.File]::ReadAllLines($list)) }
    $part = '[^\\/:*?"<>|\x00-\x1f]*[^\\/:*?"<>|\x00-\x1f. ]'
    return @($listed | Where-Object { $_ -match "^$part(/$part)*\z" -and $_ -notin $CinderAppFiles }) + $CinderAppFiles
}
# The folders with a copy of Discord's app in $Folder (or that one itself), not looking for more in them.
function Copies-In([string]$Folder) {
    if (Is-Link $Folder) { return }
    if (Is-Phoenix $Folder) { return $Folder }
    try { $in = [IO.Directory]::GetDirectories((Raw-Path $Folder)) } catch { return }   # (nothing in there can be deleted either)
    foreach ($d in $in) { Copies-In "$Folder\$([IO.Path]::GetFileName($d))" }
}

# What is in a folder, as paths inside it. A folder is only named when it is empty, linked or can't be read.
function Files-In([string]$Folder, [string]$Before = '') {
    foreach ($e in @(Get-ChildItem -LiteralPath (Raw-Path $Folder) -Force)) {
        $name = "$Before$($e.Name)"
        if (-not $e.PSIsContainer -or (Is-Link "$Folder\$($e.Name)")) { $name; continue }
        $in = @(try { Files-In "$Folder\$($e.Name)" "$name\" } catch { })
        if ($in.Count) { $in } else { $name }
    }
}

# Removes Cinder's own files from its app folder, then the folder if nothing else is in it. Never looks
# through a link. What stays is added to $script:StayedInApp.
function Remove-App([string]$Folder) {
    $top = Split-Path $Folder
    if (Is-Link $Folder) { Remove-Ours $Folder $top; return }
    $dirs = @{}
    $copies = @(Copies-In $Folder)   # (each stays with everything in it)
    $within = { param($path) @($copies | Where-Object { $path.StartsWith("$_\", [StringComparison]::OrdinalIgnoreCase) }).Count -gt 0 }
    foreach ($n in App-Names $Folder) {
        if ($copies.Count -and $copies -notcontains $Folder -and (& $within "$Folder\$($n.Replace('/', '\'))")) { continue }
        $p = $Folder; $parts = $n.Split('/'); $linked = $false
        for ($i = 0; $i -lt $parts.Count - 1 -and -not $linked; $i++) {
            $p = Join-Path $p $parts[$i]
            if (Is-Link $p) { $linked = $true } else { $dirs[$p] = $true }
        }
        $p = Join-Path $p $parts[-1]
        if (-not $linked -and [IO.File]::Exists($p)) { Remove-Ours $p $top }
    }
    foreach ($d in @($dirs.Keys | Sort-Object Length -Descending)) { Remove-Ours $d $top -Empty }
    $left = @(Files-In $Folder)
    if ($left.Count -eq 0) {
        Remove-Ours $Folder $top -Empty   # (what somebody puts in there meanwhile stays)
        if (-not (Is-There $Folder)) { return }
        $left = @(Files-In $Folder)
        if ($left.Count -eq 0) { throw "$Folder could not be deleted: a program still uses it" }
    }
    $script:KeptPhoenix += $copies
    $left = @($left | Where-Object { -not (& $within "$Folder\$_") })
    if ($left.Count -eq 0) { return }
    $more = $(if ($left.Count -gt 10) { " and $($left.Count - 10) more" })
    $script:StayedInApp += "$(if ($script:StayedInApp) { '; ' })${Folder}: $(($left | Select-Object -First 10) -join ', ')$more"
}

# Makes the name of an old copy of app free, for an install (launcher/updater.py set_aside does the same for an update).
# Cinder's own files in it go. When anything else is in there, the folder with the rest is renamed into kept-files, which
# nothing of Cinder's ever deletes. All that isn't known counts as somebody's: without a list that is most of an old
# release, and with one that can't be read the whole folder. Throws when the name is not free afterwards; what isn't
# Cinder's is still in there then.
function Set-Aside([string]$Folder) {
    if (-not (Is-There $Folder)) { return }
    if (-not (Is-Link $Folder) -and (Has-Phoenix $Folder)) { throw "$Folder is still there: a copy of Discord's app is, or may be, in it. Move that somewhere else, then try again" }
    $known = $true
    try {
        if ([IO.Directory]::Exists((Raw-Path "$Folder\cinder-files.txt"))) { throw 'cinder-files.txt is a folder' }
        [void](App-Names $Folder)
    } catch { $known = $false; Log "the whole of $Folder is kept: $_" }
    if ($known) { Remove-App $Folder }
    if (-not (Is-There $Folder)) { return }
    if ([CinderRemover2]::Halted) { throw "$Folder was changed by something else at the same time" }
    $in = Join-Path (Split-Path $Folder) 'kept-files'
    if ((Is-There $in) -and ((Is-Link $in) -or -not [IO.Directory]::Exists((Raw-Path $in)))) {
        throw "$Folder is still there: it has files that aren't Cinder's, and they can't be moved, as $in is a link or a file. Rename or remove that, then try again"
    }
    [void][IO.Directory]::CreateDirectory((Raw-Path $in))
    $first = $to = Join-Path $in (Get-Date -Format 'yyyy-MM-dd'); $n = 1
    while (Is-There $to) { $n++; $to = "$first-$n" }
    [IO.Directory]::Move((Raw-Path $Folder), (Raw-Path $to))   # (a rename: never a copy to another drive, as Move-Item makes)
    $script:KeptFiles += $to
    Log "files in $($script:AppDir) that aren't Cinder's are in $to now"
}

# Whether something in an old copy of app isn't Cinder's, or may not be.
function Others-In([string]$Folder) {
    if (-not (Is-There $Folder) -or (Is-Link $Folder)) { return $false }
    try {
        $names = @(App-Names $Folder | ForEach-Object { $_.Replace('/', '\') })
        return @(Files-In $Folder | Where-Object { $_ -notin $names }).Count -gt 0
    } catch { return $true }
}
# What an install says at its end about files in app that aren't Cinder's.
function Kept-Lines {
    foreach ($k in $script:KeptFiles) { "The files in Cinder's app folder that aren't Cinder's are in $k now." }
    foreach ($k in $script:KeptStill) { "Some files of yours are still in $k. The next install tries to move them again." }
}

# A copy of Discord's app that only the record knows (no marker, no state) gets a mark of its own before anything is deleted:
# the record goes with this uninstall, and CinderInstaller.exe, which goes on after it, and a second try don't have it then.
function Mark-Recorded([string]$In) {
    try { $sub = [IO.Directory]::GetDirectories((Raw-Path $In)) } catch { return }   # (can't be read: Has-Phoenix keeps it)
    foreach ($d in $sub | ForEach-Object { "$In\$([IO.Path]::GetFileName($_))" }) {
        if (Is-Link $d) { continue }
        if ((Is-Recorded $d) -and -not (Is-Marked $d)) {
            Act "mark $d as a folder to keep" { [IO.File]::WriteAllText((Raw-Path "$d\.cinder-keep"), "Discord's app was put into this folder with install.ps1 -Dir. Cinder's uninstall leaves a folder with this file alone.`r`n") }
        }
        Mark-Recorded $d
    }
}
# Cinder's own names in one of its folders ($CinderDirs, app): the builds, the releases (launcher/updater.py _stage_entry) and
# what a release has in app (installer/build.py). Whatever else is in there is somebody else's. As CinderInstaller.exe's is_ours_in.
function Is-OursIn([string]$In, [string]$Name, [bool]$Folder) {
    # And what the patcher keeps beside the builds: what a scan found (update.py), and the patch maps from the server.
    # In gate are the builds of Cinder.exe --gate-only, with the same beside them.
    if ($In -in 'builds', 'builds\gate') {
        if (-not $Folder) { return $Name -cmatch '\Asymbols-cache\.json(\.[1-9][0-9]{0,9}\.tmp)?\z' }
        return $Name -ceq 'maps' -or ($Name -ceq 'gate' -and $In -eq 'builds') -or $Name -match '\Aphoenix-[0-9]+\.[0-9]+\.[0-9]+(\.partial|\.old-[0-9]{10}(-[0-9]+)?)?\z'
    }
    if ($In -in 'builds\maps', 'builds\gate\maps') { return -not $Folder -and $Name -cmatch '\A(stable|ptb|canary)-win-x64-[0-9]+\.[0-9]+\.[0-9]+\.json\z|\Atmp[a-z0-9_]{8}\z' }   # (mapapply.py map_name, _write_atomic)
    if ($In -eq 'updates') { return $Folder -and $Name -cmatch '\A(\.new-|\.old-)?[0-9]+\.[0-9]+\.[0-9]+([+-][0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?(\.new|\.old)?\z' }
    if ($Folder) { return $Name -in '_internal', 'licenses' }
    return $Name -in 'Cinder.exe', 'cindercore.dll', 'vpcore.dll', 'version.txt', 'VERSION', 'CinderInstaller.exe', 'install-unfinished', 'LICENSE', 'THIRD_PARTY_NOTICES.md', 'cinder-files.txt'
}
# Deletes what is Cinder's in its folder $In, and the folder when nothing else is in it. The rest is named at the end.
function Remove-Named([string]$In) {
    $dir = Join-Path $script:CinderHome $In
    if (-not (Test-Path -LiteralPath $dir -PathType Container)) { return }   # (a file of that name is not Cinder's folder)
    if (Is-Link $dir) { Act "remove $dir" { Remove-Ours $dir }; return }
    if (Is-Phoenix $dir) { $script:KeptPhoenix += $dir; return }
    foreach ($e in @(Get-ChildItem -LiteralPath (Raw-Path $dir) -Force -ErrorAction Stop)) {
        $path = "$dir\$($e.Name)"
        if (-not (Is-OursIn $In $e.Name $e.PSIsContainer)) {
            if ($e.PSIsContainer -and -not (Is-Link $path) -and (Has-Phoenix $path)) { $script:KeptPhoenix += $path } else { $script:NotOurs += $path }
        }
        elseif ($e.PSIsContainer -and $e.Name -in 'maps', 'gate') { Remove-Named "$In\$($e.Name)" }
        elseif ($e.PSIsContainer) { Remove-Tree $path }
        else { Act "remove $path" { Remove-Ours $path } }
    }
    Remove-EmptyFolder $dir
}
# A copy of an icon beside it, from a Cinder or an install that was ended before it took the icon's place (Copy-Whole here, put in launcher/shortcut.py).
function Remove-HalfIcons {
    $n = $script:LnkName
    $lnks = @(foreach ($d in $script:ProgramsDir, $script:DesktopDir) { foreach ($l in "$n.lnk", "$n (try again).lnk") { Join-Path $d $l } })
    if ($script:Side -eq 'stable') { $lnks += @(& $DiscordLnks) }   # (the others take over nothing)
    foreach ($of in $lnks) {
        foreach ($e in @(Get-ChildItem -LiteralPath (Split-Path $of) -Force -File -ErrorAction SilentlyContinue)) {
            if (-not (Is-CinderName $e.Name "$(Split-Path -Leaf $of).<guid>.cinder-new")) { continue }
            $l = $e.FullName
            try { Act "remove $l" { Remove-Item -LiteralPath $l -Force } } catch { "$l could not be removed: $($_.Exception.Message)" }
        }
    }
}
# cinder-check-own-icons
function Remove-Cinder {
    # A program's current folder can't be deleted. The question about a new Discord is started by Cinder.exe, whose folder is app
    if (-not $DryRun) { [Environment]::CurrentDirectory = [Environment]::SystemDirectory }
    $script:NotOurs = @(); $script:KeptPhoenix = @()
    # (only when there is one to mark: it looks at every folder)
    if (@($script:Record['phoenix_owned'], $script:PhxOwned, $script:Phx | Where-Object { $_ -and (Test-Path -LiteralPath $_ -PathType Container) -and -not (Is-Marked $_) }).Count) { Mark-Recorded $script:CinderHome }
    $n = $script:LnkName
    if ($null -ne (Get-SignInEntry)) { Act "remove the sign-in entry ($($script:RunKey)\$n)" { Remove-ItemProperty -LiteralPath $script:RunKey -Name $n } }
    Startup-ToDiscord   # (without a Discord they go at the very end: Remove-UninstallEntry)
    # left by a self-update cut short between its two renames (launcher/updater.py way_back)
    $once = 'CinderUpdate' + $(if ($script:Side -ne 'stable') { "-$($script:Side)" })
    if ($null -ne (Get-RegValue $script:RunOnceKey $once)) { Act "remove $($script:RunOnceKey)\$once" { Remove-ItemProperty -LiteralPath $script:RunOnceKey -Name $once } }
    foreach ($l in @((Join-Path $script:ProgramsDir "$n.lnk"), (Join-Path $script:DesktopDir "$n.lnk"), (Join-Path $script:ProgramsDir "$n (access gate only).lnk"), (Join-Path $script:ProgramsDir "$n (try again).lnk"))) {
        if (Opens-Cinder $l) { Act "remove $l" { Remove-Item -LiteralPath $l -Force } }
    }
    Remove-HalfIcons
    $script:StayedInApp = ''
    foreach ($d in $CinderApps) {
        $p = Join-Path $script:CinderHome $d
        if (Test-Path -LiteralPath $p -PathType Container) { Act "remove Cinder's files in $p" { Remove-App $p } }
    }
    foreach ($d in $CinderDirs) { Remove-Named $d }
    foreach ($e in @(Get-ChildItem -LiteralPath $script:CinderHome -Force -File -ErrorAction SilentlyContinue)) {
        if (-not (Is-CinderName $e.Name $CinderFiles)) { continue }
        Act "remove $($e.FullName)" { Remove-Ours "$($script:CinderHome)\$($e.Name)" }
    }
    $bk = Join-Path $script:CinderHome 'takeover'
    Remove-EmptyFolder $bk
    if (-not $DryRun) { $script:StayedBehind = @($bk, "$($script:CinderHome)\kept-files" | Where-Object { Test-Path -LiteralPath $_ } | Split-Path -Leaf) -join ', ' }
    if ($Purge -and (Test-Path -LiteralPath $script:CinderHome)) {
        foreach ($e in @(Get-ChildItem -LiteralPath $script:CinderHome -Force)) {
            if (-not (Is-CinderName $e.Name $CinderData)) { continue }
            # (a folder called settings.json, or a file called themes, is somebody else's)
            if ($e.PSIsContainer -ne ($e.Name -in $CinderDataFolders)) { continue }
            if ($e.PSIsContainer) { Remove-Tree "$($script:CinderHome)\$($e.Name)" } else { Act "remove $($e.FullName)" { Remove-Ours "$($script:CinderHome)\$($e.Name)" } }
        }
        # Whether the copy this script downloaded goes was a question of its own, and has its own step. Until then it stays, as any other one
        $own = "$($script:CinderHome)\phoenix"
        if ((Test-Path -LiteralPath $own -PathType Container) -and -not (Is-Link $own) -and (Has-Phoenix $own)) { $script:KeptPhoenix += $own }
        $named = @($script:KeptPhoenix) + $script:NotOurs   # (each with a line of its own)
        $script:StayedBehind = (@(Get-ChildItem -LiteralPath $script:CinderHome -Force | ForEach-Object { $_.Name } |
            Where-Object { $_ -notin (@('install.ps1', 'install.json', 'ptb', 'canary') + $CinderApps) -and -not $DryRun } |
            Where-Object { $at = "$($script:CinderHome)\$_"; -not @($named | Where-Object { "$_\".StartsWith("$at\", [StringComparison]::OrdinalIgnoreCase) }).Count } | Sort-Object) -join ', ')
    }
}

# What a second try needs, once nothing is left to do: the record, this script's own copy (it may be what is
# running) and, last of all, the entry in Windows' settings that starts it.
# Windows' settings start this script through the entry, so there is never an entry without its script. The record goes
# first (a second try does without), then the entry, then the script, and when the script stays its entry comes back.
function Remove-UninstallEntry {
    $json = Join-Path $script:CinderHome 'install.json'; $ps = Join-Path $script:CinderHome 'install.ps1'
    if (Test-Path -LiteralPath $json -PathType Leaf) { Act "remove $json" { Remove-Ours $json } }
    $entry = $null
    if (Test-Path -LiteralPath $script:UninstallKey) {
        $k = Get-Item -LiteralPath $script:UninstallKey
        $entry = @($k.GetValueNames() | ForEach-Object { @{ name = $_; value = $k.GetValue($_, $null, 'DoNotExpandEnvironmentNames'); kind = $k.GetValueKind($_) } })
        $k.Close()
        Act "remove $($script:UninstallKey)" { Remove-Item -LiteralPath $script:UninstallKey -Recurse -Force }
    }
    if (Test-Path -LiteralPath $ps -PathType Leaf) {
        try { Act "remove $ps" { Remove-Ours $ps } }
        catch {
            $why = $_.Exception.Message
            if ($null -ne $entry) {
                try {
                    Act "put $($script:UninstallKey) back" {
                        New-Item -Path $script:UninstallKey -Force | Out-Null
                        $k = (Get-Item -LiteralPath $script:UninstallKey).OpenSubKey('', $true)
                        try { foreach ($v in $entry) { $k.SetValue($v.name, $v.value, $v.kind) } } finally { $k.Close() }
                    }
                } catch { throw "$why. Everything else of Cinder is gone, also from the apps in Windows' settings: delete $ps yourself" }
            }
            throw $why
        }
    }
    Startup-ToDiscord -Last
    if ($Purge -and -not (Is-Link $script:CinderHome)) { Remove-EmptyFolder $script:CinderHome }   # (of a linked folder the link stays)
}

# ===================================================================== Discord update check

# Is the Discord build installed (or, for a Phoenix Cinder installed, the one Discord offers)
# supported by a Cinder release, or does a signed patch map fit it? Then: update Cinder if needed and
# patch it. Not: ask (pause Cinder / skip the update / uninstall / try it with a scan). A build the
# release lists as bad is never patched, whatever map there is. State: launcher.json (paused, pin),
# install.json.
function Do-CheckUpdate {
    if (-not $script:Record.Count -and -not (Test-Path -LiteralPath $script:RecordPath) -and -not $script:LCfg['check_update']) { Say 'Cinder was not installed by this script (no install.json); nothing to check.'; return }
    if (-not $Gui) { Banner 'update check - windows' }
    Load-Manifest
    if (Older-Release) {   # what it says about Discord is older than this Cinder too: no reason to pause or ask
        Say "Cinder $($script:InstalledVersion) is installed. The download server offers an older one ($($script:Release)), so nothing changes."
        Find-Phoenix
        # A new Discord gets no permission from that alone: only from a map that fits, and what is noted already stays
        $v = $script:PhxVersion
        if ($v -and $v -ne $script:LCfg['paused'] -and -not (To-Hash $script:LCfg['allowed'])[$v] -and (Map-Fits $v)) {
            Allow $v 'map'; Save-Json $script:LauncherCfg $script:LCfg
        }
        return
    }
    Find-Phoenix
    $current = $script:PhxVersion
    $offered = $null
    # The watcher only wants to know about a newer Discord. quiet or ask: the one here works; late: perhaps not any more;
    # now: the user asked for it (launcher/cinder.py check_update)
    $look = if ($Gui) { [string]$env:CINDER_NEWER_DISCORD } else { '' }
    # Discord's own app is here. It gets a new version only while it is open without Cinder, so shortly before this one ends Cinder
    # gets the new one into its own folder. Discord's folder stays as it is.
    $renew = $look -and $script:Phx -ieq $script:DiscordDir
    if ($renew) {
        $offered = @(Phoenix-Builds $script:DiscordDir)[-1].Version
        Set-Variable -Name Channel -Value $script:Side -Scope Script
        $o = @(Phoenix-Offers) | Where-Object { $_.Latest -eq $script:Side } | Select-Object -First 1
        if ($o -and [version]$o.Version -gt [version]$offered) { $offered = $o.Version; $script:PickPhx = $o }   # (else its own app has it)
    } elseif ($script:PhxOwned) {
        $ch = if ($script:PhxChannel -and $script:PhxChannel -ne 'pinned') { $script:PhxChannel } else { 'stable' }
        $script:ChannelNow = $ch
        Set-Variable -Name Channel -Value $ch -Scope Script
        $o = @(Phoenix-Offers) | Where-Object { $_.Latest -eq $ch } | Select-Object -First 1
        if ($o) { $offered = $o.Version; $script:PickPhx = $o }
    } else {
        # Discord updated itself: the newest build it installed, even while a pin keeps an older one.
        $all = @(Phoenix-Builds $script:Phx)
        if ($all.Count) { $offered = $all[-1].Version }
    }
    $target = if ($offered) { $offered } else { $current }
    if (-not $target) { Say 'Cinder could not tell which version of Discord is installed.'; return }
    # Whether $target is the Discord that runs: Cinder's own is downloaded only below, and looked at again once it is there
    $here = if ($renew) { -not $script:PickPhx } else { -not $script:PhxOwned -or -not $current -or $target -eq $current }
    if ($look -and -not $renew -and ($here -or [version]$target -lt [version]$current)) { Say "Discord ${current}: there is no newer one."; return }
    if (-not $here -and -not $renew) {
        $by = Allowed-By $current
        if ($by -and -not ($by -eq 'list' -and (Needs-NewCinder $script:InstalledVersion (Compat $current).cinder))) {
            Allow $current $by
            if ($current -eq $script:LCfg['paused']) { $script:LCfg.Remove('paused') }
            Save-Json $script:LauncherCfg $script:LCfg
        }
    }
    # A skipped version stays skipped only while another one runs instead of it
    if ($target -eq $script:Record['skipped'] -and -not $renew -and $look -notin 'late', 'now' -and (-not $here -or (Pin-Works $target))) { Say "Discord ${target}: skipped earlier; nothing to do."; return }
    $by = Allowed-By $target
    # Cinder can't use it yet, or only after an update of its own, which is offered anyway: no window and no pause while
    # the one here still works. A copy of Discord in the way is said only when it matters, too.
    $later = $by -and $by -ne 'try' -and (Needs-NewCinder $script:InstalledVersion (Compat $target).cinder)
    # (whoever has Discord's own app is told on the page in Discord, or at the next start: no window of this script. A version that
    # Cinder is paused for stays paused)
    if ($renew -and (-not $by -or $later -or $target -eq $script:LCfg['paused'] -or (Discord-InApp))) {
        if ($later) { Save-Json (Join-Path $script:CinderHome 'update-request.json') @{ action = 'check'; at = (Get-Date).ToUniversalTime().ToString('s') + 'Z' } }
        Say "Discord $target is out, but Cinder can't use it yet. Discord $current stays for now."; return
    }
    if ($renew) { Renew-Discord $target $by $here; return }
    if (($look -eq 'quiet' -and (-not $by -or $later -or (Discord-InApp))) -or ($look -eq 'ask' -and $later)) {
        Say "Discord $target is out. Discord $current stays for now."; return
    }
    # Before anything is saved about $target, when this would download Discord or replace Cinder
    if ((-not $here -and ($by -or $target -ne $script:LCfg['paused'])) -or ($by -and $by -ne 'try' -and -not $Gui -and $script:InstalledVersion -ne $script:ReleaseBuild)) {
        if (Discord-InTheWay) { return }
    }
    if (-not $Gui) {
        Section 'Discord update check'
        Fact 'Installed' $current -Show; if ($offered -and $offered -ne $current) { Fact 'New build' $offered -Show }
        Fact 'Cinder' "$($script:InstalledVersion) (release $($script:ReleaseBuild))" -Show
    }
    $c = Compat $target
    if ($by -eq 'try') {
        if ($here) { Allow $target $by; Save-Json $script:LauncherCfg $script:LCfg }
        # (that download can have failed, or stopped at a copy of Discord in Cinder's folder)
        if (-not $here) { Get-NewDiscord $target }
        else { Say "Discord ${target}: you chose to try it with Cinder; nothing to do." }
        return
    }
    if ($by) {
        if ($by -eq 'map') { Say "Discord $target has a signed patch map for Cinder." }
        else { Say "Discord $target is supported by Cinder $($script:Release) ($($c.status))." }
        $cfg = $script:LCfg
        # -Gui never installs: if only the new release supports $target, Cinder stays paused for it and
        # the launcher's updater is asked to check; it asks the user before installing that release
        # even with a valid signature, and
        # unpauses once it is in.
        $wait = $Gui -and (Needs-NewCinder $script:InstalledVersion $c.cinder)
        if ($wait) {
            if (-not $cfg['pin'] -and ($here -or $cfg['paused'] -ne $current)) { $cfg['paused'] = $target }
            Save-Json (Join-Path $script:CinderHome 'update-request.json') @{ action = 'check'; at = (Get-Date).ToUniversalTime().ToString('s') + 'Z' }
        } elseif ($here) { $cfg.Remove('paused'); $cfg.Remove('pin'); Allow $target $by }
        Save-Json $script:LauncherCfg $cfg
        $script:Record['discord_build'] = $target; Save-Json $script:RecordPath $script:Record
        if ($script:InstalledVersion -ne $script:ReleaseBuild -or -not $here) {
            # From the watcher (-Gui): never install here (no rollback, and it would race the
            # watcher's own updater, launcher/updater.py, which honours "updates" and rolls back).
            if ($Gui) {
                if (-not $here) {   # a new folder; the watcher patches it
                    if ($wait -and $cfg['pin']) { Update-OwnedPhoenix } else { Get-NewDiscord $target $(if ($wait) { $target }) }
                }
                if ($script:InstalledVersion -ne $script:ReleaseBuild) {
                    if ($script:LCfg['updates'] -eq 'off') {
                        # the watcher runs this hidden: the reason Discord stays without Cinder goes in a window
                        $t = "Discord $target needs Cinder $($script:Release). Cinder is paused because updates are off.`n`nRun the Cinder installer or install.ps1 -Update. You can also turn on updates in launcher.json (`"updates`")."
                        if (Needs-NewCinder $script:InstalledVersion $c.cinder) { Say $t; Gui-Note $t }
                        else { Say "Cinder $($script:Release) is out; updates are off (launcher.json `"updates`"), so it is not installed." }
                    }
                    else { Say "Cinder $($script:Release) is out; the launcher's updater sees to it (it asks first with `"updates`": `"notify`" in launcher.json)." }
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
    $try = $c.status -eq 'unlisted'
    $q = if ($try) { "Discord $target is not yet supported by Cinder $($script:Release)." }
        else { "Discord $target does not work with Cinder yet." }
    if ($look) { $q = "Discord $current $(if ($look -eq 'late') { 'may have stopped working' } else { 'will stop working soon' }). $q" }
    $skip = switch ($look) {
        '' { 'Skip: Cinder stays on. Discord can still update itself.' }
        'late' { 'Skip: keep this Discord with Cinder. It may not work any more.' }
        default { 'Skip: keep this Discord with Cinder. It will stop working soon.' }
    }
    if ($Gui) { $script:Asked = $true; Send-News; $choice = Gui-Choice $q $try $skip; Send-News } else {
        Say $q
        $choice = Menu 'How should Cinder handle this update?' 1 @(@(
            "Update Discord, pause Cinder until it supports $target (recommended)",
            "Skip this Discord update for now (keep Discord $current with Cinder)",
            'Update Discord and uninstall Cinder') + @(if ($try) { 'Update Discord and try it with Cinder (some plugins may not work)' }))
    }
    # (the question can have been open for long)
    if ($choice -ne 3 -and -not (Reload-Settings)) { Fail "Cinder's settings can't be read now, so your answer was not saved. Cinder asks again later." }
    $cfg = $script:LCfg
    switch ($choice) {
        1 {
            # (one that isn't there yet is paused once it is: with the pause before that, a failed download was never tried again)
            if ($here) { $cfg.Remove('pin'); $cfg['paused'] = $target; Save-Json $script:LauncherCfg $cfg }
            else { Get-NewDiscord $target $target }
            if ($script:LCfg['paused'] -eq $target) { Say "Cinder is paused: Discord $target starts without it until a Cinder release supports it." }
            else { Say "Cinder isn't paused for Discord $target yet. The next check looks again." }
        }
        2 {
            if ($here) {
                $built = Phoenix-Builds $script:BuildsDir | Where-Object { $_.Version -ne $target -and (Test-Path -LiteralPath (Join-Path $script:BuildsDir "$($_.Name)\build.json")) } | Select-Object -Last 1
                if ($built -and (Test-Path -LiteralPath (Join-Path $script:Phx $built.Name))) {
                    $cfg['pin'] = $built.Name; Save-Json $script:LauncherCfg $cfg
                    $script:Record['skipped'] = $target; Save-Json $script:RecordPath $script:Record
                    Say "Skipped: Cinder keeps starting Discord $($built.Version) while Discord keeps that folder."
                } else {   # nothing to go back to: the new one runs, without Cinder
                    $cfg['paused'] = $target; $cfg.Remove('pin'); Save-Json $script:LauncherCfg $cfg
                    $t = "The previous Discord version is missing, so Discord $target can't be skipped. Cinder is paused for it."
                    Say $t; if ($Gui) { Gui-Note $t }
                }
            } else { $script:Record['skipped'] = $target; Save-Json $script:RecordPath $script:Record; Say "Skipped: Discord's new app stays at $current, with Cinder." }
        }
        3 {
            if (-not $here) { Update-OwnedPhoenix }
            Set-Variable -Name KeepPhoenix -Value ([switch]$true) -Scope Script
            $script:Interactive = $false
            $from = $script:Phx
            try { Do-Uninstall } finally { Open-AfterUninstall $from }
        }
        4 {
            if ($here) { $cfg.Remove('paused'); $cfg.Remove('pin'); Allow $target 'try'; Save-Json $script:LauncherCfg $cfg }
            $script:Record['tried'] = $target; $script:Record['discord_build'] = $target; Save-Json $script:RecordPath $script:Record
            if (-not $here) { Get-NewDiscord $target }
            Say "Cinder tries Discord ${target}: it looks for what it needs in it by itself, which takes a few minutes. If that fails, Discord can start without Cinder."
        }
    }
}

# Whether a copy of Discord's app is in the way of a download or an update. Then it says so, with -Gui in a window.
function Discord-InTheWay {
    $in = Discord-InApp
    if (-not $in) { return $false }
    $why = "Discord and Cinder are not updated: a copy of Discord's app is, or may be, in $in or a folder in there, and Cinder replaces and deletes files there. Move that folder somewhere else, then run install.ps1 again."
    Log $why
    if ($Gui) { Gui-Note $why } else { Say $why }
    return $true
}

# The free space where this folder really is: Windows follows links and mounted folders to another disk.
function Free-Space([string]$Folder) {
    if (-not ('CinderInstall.Disk' -as [type])) {
        Add-Type -Namespace CinderInstall -Name Disk -MemberDefinition @'
[DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true, ExactSpelling = true)]
static extern bool GetDiskFreeSpaceExW(string folder, out ulong mine, out ulong total, out ulong free);
public static long Free(string folder) {
    ulong mine, total, free;
    if (!GetDiskFreeSpaceExW(folder, out mine, out total, out free)) throw new System.ComponentModel.Win32Exception();
    return (long)mine;
}
'@
    }
    return [CinderInstall.Disk]::Free($Folder.TrimEnd('\') + '\')
}

# The user clicked on Discord, and that start of Cinder's waits for this check (launcher/cinder.py check_update). An
# uninstall ends it, so Discord is opened here. Not when Cinder still runs (it does it then), or Discord is open already.
function Open-AfterUninstall([string]$Folder) {
    if (-not $env:CINDER_OPENS_DISCORD -or $DryRun -or $TestHome) { return }
    $env:CINDER_OPENS_DISCORD = $null
    if (-not $Folder -or @(Cinder-Processes).Count -or (Discord-Runs $Folder)) { return }
    $all = @(Phoenix-Builds $Folder)   # (the newest is the last one)
    $b = $all + @($all | Where-Object { $_.Version -eq $script:PhxVersion }) | Select-Object -Last 1
    if (-not $b) { return }
    $dir = Join-Path $Folder $b.Name
    try { Start-Process (Join-Path $dir (App-Exe $dir)) -WorkingDirectory $dir } catch { Log "Discord could not be opened: $($_.Exception.Message)" }
}

# Stops before a download of Discord that can't fit. The package, the tar in it and the files in that are in the temp
# folder at the same time, and the last two are no smaller than the package: what is asked for here is the least it takes.
function Need-Space([long]$Package, [long]$App) {
    if ($Package -le 0 -or $DryRun) { return }
    $need = 3 * $Package + [Math]::Max([long]0, $App)
    try { $free = Free-Space $script:Work }
    catch { Log "the free space can't be read: $($_.Exception.Message)"; return }
    if ($free -ge $need) { return }
    $script:Began = $true   # for the watcher the same as a download that failed
    $t = "There is not enough free space to update Discord: $(Short (Split-Path $script:Work)) needs at least $(Human $need), and $(Human $free) is free there. Free up some space. Cinder tries again later."
    if ($script:Asked) { Gui-Note $t }
    Fail $t
}

# Downloads of runs that were ended from outside (a check that took over an hour) are still in the temp folder. Only
# these two files, only in folders with the name Main gives them, and never one that another run may be using.
function Clear-OldDownloads {
    if ($DryRun) { return }
    try {
        foreach ($d in Get-ChildItem -LiteralPath ([IO.Path]::GetTempPath()) -Directory -Filter 'cinder-install-*' -ErrorAction Stop) {
            if ($d.Name -notmatch '^cinder-install-[0-9a-f]{8}\z' -or $d.FullName -eq $script:Work -or (Is-Link $d.FullName)) { continue }
            # A stopped run releases its exclusive handle, including on power loss. For older
            # installers without that marker keep the three-hour grace period.
            $lock = $null
            try {
                $marker = Join-Path $d.FullName 'phoenix-download.lock'
                if ([IO.File]::Exists($marker)) {
                    if (Is-Link $marker) { continue }
                    $lock = [IO.File]::Open($marker, 'Open', 'Read', 'None')
                    if ($lock.Length -ne 0) { continue }
                }
                foreach ($n in 'phoenix.distro', 'phoenix.tar') {
                    try {
                        $f = New-Object IO.FileInfo (Join-Path $d.FullName $n)
                        if ($f.Exists -and -not (Is-Link $f.FullName) -and ($lock -or $f.LastWriteTimeUtc -lt [DateTime]::UtcNow.AddHours(-3))) {
                            Log "delete an old download: $($f.FullName)"
                            $f.Delete()
                        }
                    } catch { Log "an old download stays: $($_.Exception.Message)" }
                }
            } catch { Log "download folder left alone: $($_.Exception.Message)" }
            finally { if ($lock) { $lock.Dispose() } }
        }
    } catch { Log "old downloads: $($_.Exception.Message)" }
}

function Update-OwnedPhoenix {
    Check-Dir
    if (Discord-InTheWay) { return }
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
    Need-Space $script:PickPhx.Size $(if ($app) { $app.size } else { 0 })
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

# Three or, with $Try, four buttons in a small window (the watcher runs -CheckUpdate -Gui). Pause is the default.
# $Skip: the line about the second one.
function Gui-Choice([string]$Text, [bool]$Try, [string]$Skip) {
    if ($DryRun) { Log "would ask in a window: $Text (Pause / Skip / Uninstall$(if ($Try) { ' / Try it' })); taking Pause"; return 1 }
    try {
        Add-Type -AssemblyName System.Windows.Forms
        $f = New-Object Windows.Forms.Form
        $f.Text = 'Cinder'; $f.Width = $(if ($Try) { 682 } else { 520 }); $f.Height = 225; $f.StartPosition = 'CenterScreen'; $f.TopMost = $true
        $f.FormBorderStyle = 'FixedDialog'; $f.MaximizeBox = $false; $f.MinimizeBox = $false
        $l = New-Object Windows.Forms.Label
        $l.Text = "$Text`n`nPause Cinder and use the new Discord version without plugins for now.`n$Skip`nUninstall Cinder and update Discord.$(if ($Try) { "`nTry it: use Cinder anyway. Some plugins may not work." })"
        $l.SetBounds(14, 12, $f.Width - 40, 115); $f.Controls.Add($l)
        $i = 0; $picked = @{ n = 1 }   # a reference the button closures share
        foreach ($t in @('Pause Cinder', 'Skip update', 'Uninstall Cinder') + @(if ($Try) { 'Try it' })) {
            $i++; $btn = New-Object Windows.Forms.Button; $btn.Text = $t; $btn.SetBounds(14 + ($i - 1) * 162, 135, 150, 32)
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
    # Before anything in Cinder's folder is read or moved, and before a download: an install stops here when it is a link to somebody else's
    if (-not $DryRun) { Start-Remover }
    $script:Away = Linked-Elsewhere -Install:(-not $Uninstall)
    $script:Work = Join-Path ([IO.Path]::GetTempPath()) ('cinder-install-' + [Guid]::NewGuid().ToString('N').Substring(0, 8))
    New-Item -ItemType Directory -Force -Path $script:Work | Out-Null
    $script:LogPath = Join-Path $script:Work 'install.log'
    $script:TickWatch = [Diagnostics.Stopwatch]::StartNew(); $script:TickIndex = 0
    if (-not $OnlyShortcuts) { App-Leftovers }
    Detect-System
    $script:OsArch = "windows-$($script:Arch)"
    $result = 'failed'
    $downloadLock = $null
    $tlsBefore = [Net.ServicePointManager]::SecurityProtocol
    try {
        if (-not $Uninstall) { Limit-Tls }   # (an uninstall downloads nothing)
        if (-not ($Uninstall -or $OnlyShortcuts -or $DryRun)) {
            $downloadLock = [IO.File]::Open((Join-Path $script:Work 'phoenix-download.lock'), 'CreateNew', 'Write', 'None')
            Clear-OldDownloads
        }
        if ($Uninstall) { Do-Uninstall }
        elseif ($CheckUpdate) { Do-CheckUpdate }
        elseif ($OnlyShortcuts) { Do-Shortcuts }
        else { Do-Install }
        $result = 'ok'
    } finally {
        try { [Net.ServicePointManager]::SecurityProtocol = $tlsBefore } catch { }   # (with irm | iex it is the user's own session)
        if ($downloadLock) { $downloadLock.Dispose() }
        if ($script:PlanTop -ge 0) { End-Plan }
        Set-Cursor $true
        # (Do-Install says it at its end, which an install that failed after the files were replaced doesn't get to)
        if ($result -ne 'ok') { foreach ($k in Kept-Lines) { Say "  $k" } }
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
# for CinderInstaller.exe: Discord's shortcuts could not be put back, and nothing was deleted
if ($rc -eq 1 -and $script:NotBack.Count -and $Uninstall) { $rc = 3 }
# for the watcher (launcher/cinder.py CHECK_ASKED, CHECK_FAILED): it failed after the user answered, or in or after a
# download, so it isn't tried again right away
if ($rc -eq 1 -and $CheckUpdate -and $script:Asked) { $rc = 4 }
if ($rc -eq 1 -and $CheckUpdate -and $script:Began) { $rc = 5 }
$rc
}
$CinderInstallRc = @($CinderInstallRc)[-1]
Remove-Variable CinderInstallArgs -ErrorAction SilentlyContinue
if ($PSCommandPath) { exit $CinderInstallRc }
$global:LASTEXITCODE = $CinderInstallRc
# under `irm | iex` the parameters above are the caller's variables now; take them away again
Remove-Variable CinderInstallRc, Update, Uninstall, Repair, CheckUpdate, Mode, Phoenix, Channel, Dir, Gate, Desktop, Yes,
    Verbose, DryRun, Purge, KeepPhoenix, Gui, NoColor, Detailed, OnlyShortcuts, TestHome -ErrorAction SilentlyContinue
