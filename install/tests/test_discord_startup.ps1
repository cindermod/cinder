# Only the command and shortcut selection functions, with in-memory stand-ins.
# Neither the registry nor the user's shortcut folders are accessed.
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version 2
$file = Join-Path $PSScriptRoot '../install.ps1'
$errors = $null
$ast = [Management.Automation.Language.Parser]::ParseFile((Resolve-Path $file), [ref]$null, [ref]$errors)
if ($errors) { throw "$file $errors" }
. (Join-Path $PSScriptRoot 'copied.ps1'); . ([scriptblock]::Create((Not-Copied $ast)))
foreach ($name in 'Discord-StartupCommand','Set-DiscordStartup','Startup-InCinder','Startup-Flags','Set-Startup','Startup-ToCinder','Startup-ToDiscord','Prop','Discord-Shortcuts') {
    $def = $ast.Find({param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq $name},$true)
    . ([scriptblock]::Create($def.Extent.Text))
}
$script:Side = 'stable'
$script:DiscordDir = 'X:\Apps [1]\Discord'
$script:AppDir = 'X:\Apps [1]\Cinder\app'
$script:RunKey = 'MockOnly:\Startup'
$script:PhxOwned = $null
$script:Record = @{}
$script:Takeover = @()
function Get-RegValue($key,$name) { if ($key -ne $script:RunKey -or $name -ne 'Discord') { throw 'unrelated preference' }; $script:entry }
function Set-ItemProperty($LiteralPath,$Name,$Value,$ErrorAction) {
    if ($LiteralPath -ne $script:RunKey -or $Name -ne 'Discord') { throw 'wrong destination' }
    $script:entry = $Value
}
function Act($title,$code) { & $code }
function Save-Takeover { $script:Record['takeover'] = @($script:Takeover) }
$base = '"' + $script:DiscordDir
$own = '"' + $script:AppDir + '\Cinder.exe"'
foreach ($c in @(
    @(($base + '\Discord.exe" --start-inactive'), ($own + ' -- --start-inactive')),
    @(($base + '\Update.exe" --processStart Discord.exe --process-start-args "--start-inactive"'), ($own + ' -- --start-inactive')),
    @(($base + '\Update.exe" --processStart Discord.exe --process-start-args --start-inactive'), ($own + ' -- --start-inactive')),
    @(($base + '\Discord.exe"'), $own),
    @(($base + '\Discord.exe" --start-inactive --start-minimized'), ($own + ' -- --start-inactive --start-minimized')),
    @(($base + '\Discord.exe" --start-minimized'), ($own + ' -- --start-minimized')),
    @(($base + '\Update.exe" --processStart Discord.exe'), $own),
    @(($base + '\Discord.exe" --processStart Discord.exe --process-start-args "--start-inactive"'), ($own + ' -- --start-inactive')),
    @(($base + '\Discord.exe" --processStart Discord.exe --process-start-args "--start-inactive --start-minimized"'), ($own + ' -- --start-inactive --start-minimized')),
    @(($base + '\Update.exe" --processStart Discord.exe --process-start-args "--start-inactive --start-minimized"'), ($own + ' -- --start-inactive --start-minimized')),
    @(($base + '\Update.exe" --processStart "Discord.exe" --process-start-args "--start-minimized"'), ($own + ' -- --start-minimized'))
)) {
    $script:entry = $c[0]; $script:Takeover = @()
    Set-DiscordStartup
    if ($script:entry -cne $c[1]) { throw "replace $($c[0])" }
    Set-DiscordStartup -Restore
    if ($script:entry -cne $c[0]) { throw 'restore' }
    $script:entry = 'another choice'
    Set-DiscordStartup -Restore
    if ($script:entry -cne 'another choice') { throw 'overwrote a later preference' }
}
foreach ($original in $null,'', 'unrelated', ($base + '\Update.exe" --processStart Discord.exe --process-start-args "--start-inactive --other"'), ($base + '\Update.exe" --uninstall'), ($base + '\Discord.exe" --other'), ($base + '\Discord.exe" --start-minimized --start-inactive'),
        ($base + '\phoenix-2.0.1\Discord.exe"'), ($base + '\Discord.exe" --processStart Other.exe'), ($base + '\Discord.exe" --processStart Discord.exe --process-start-args "--start-minimized --start-inactive"')) {
    $script:entry = $original
    Set-DiscordStartup
    if ($script:entry -cne $original) { throw 'unexpected change' }
}
$script:Side = 'ptb'
$script:entry = $base + '\Discord.exe"'
Set-DiscordStartup
if ($script:entry -ceq $own) { throw 'wrong channel' }
$script:Side = 'stable'
$DiscordLnks = { 'Discord.lnk' }
function Find-DiscordLinks { 'renamed.lnk','Discord.lnk','other.lnk','maintenance.lnk','pinned.lnk' }
function Test-Path($LiteralPath) { return $true }
function Read-Shortcut($file) {
    if ($file -eq 'other.lnk') { return @{target='X:\Other\Discord.exe'; args=''} }
    if ($file -eq 'maintenance.lnk') { return @{target="$script:DiscordDir\Update.exe"; args='--uninstall'} }
    if ($file -eq 'pinned.lnk') { return @{target="$script:DiscordDir\phoenix-2.0.1\Discord.exe"; args=''} }
    return @{target="$script:DiscordDir\Discord.exe"; args=''}
}
$got = @(Discord-Shortcuts | ForEach-Object { $_.path }) -join ','
if ($got -ne 'Discord.lnk,renamed.lnk,pinned.lnk') { throw $got }
# The switch of Discord's new app has an entry of its own. From here on the stand-ins hold all of the sign-in values.
$script:CinderHome = 'X:\Apps [1]\Cinder'; $script:AppExe = 'Discord.exe'; $script:StartupWrote = @(); $script:files = @(); $script:ownNow = $null
$gpui = 'Discord (GPUI)'; $marks = 'MockOnly:\Explorer\StartupApproved\Run'
function Get-RegValue($key, $name) {
    if ($key -eq $marks) { return $script:mark[$name] }
    if ($key -ne $script:RunKey -or $name -notin 'Discord', $gpui) { throw "unrelated preference $key $name" }
    return $script:run[$name]
}
function Set-ItemProperty($LiteralPath, $Name, $Value, $ErrorAction) {
    if ($LiteralPath -ne $script:RunKey -or $Name -notin 'Discord', $gpui) { throw 'wrong destination' }
    $script:run[$Name] = $Value
}
function Remove-ItemProperty($LiteralPath, $Name, $ErrorAction) {
    if ($LiteralPath -ne $script:RunKey -or -not $script:run.ContainsKey($Name)) { throw 'wrong removal' }
    $script:run.Remove($Name)
}
function Test-Path($LiteralPath, $PathType) { return $script:files -contains $LiteralPath }
function Discord-Own { return $script:ownNow }
function Join-Path($Path, $ChildPath) { return "$Path\$ChildPath" }   # (the real one looks for the drive, and there is no X:)
$script:run = @{}; $script:mark = @{}
# TO: 'Cinder', 'Discord' or 'Last'. The two entries before and after: Discord's own, the new app's ($null: not there)
function Becomes([string]$To, $Before, $After) {
    $script:run = @{}
    if ($null -ne $Before[0]) { $script:run['Discord'] = $Before[0] }
    if ($null -ne $Before[1]) { $script:run[$gpui] = $Before[1] }
    if ($To -eq 'Cinder') { Startup-ToCinder } elseif ($To -eq 'Last') { Startup-ToDiscord -Last } else { Startup-ToDiscord }
    if ($script:run['Discord'] -cne $After[0] -or $script:run[$gpui] -cne $After[1]) { throw "to ${To}: $($Before -join ' | ') became $($script:run['Discord']) | $($script:run[$gpui])" }
}
$in = '"' + $script:CinderHome + '\'; $build = $in + 'builds\phoenix-2.0.1\Discord.exe"'
$root = "$script:DiscordDir\Discord.exe"; $update = "$script:DiscordDir\Update.exe"
foreach ($flags in '', '--start-inactive', '--start-minimized', '--start-inactive --start-minimized') {
    $direct = " $flags".TrimEnd(); $passed = if ($flags) { " -- $flags" } else { '' }; $quoted = if ($flags) { " --process-start-args `"$flags`"" } else { '' }
    foreach ($c in "$build$direct", "$own$passed") {
        Becomes 'Cinder' @('theirs', $c) @('theirs', "$own$passed")
        foreach ($to in 'Discord', 'Last') {
            foreach ($f in @($root, $root), @($update, $update), @(@($update, $root), $root)) {
                $script:files = @($f[0]); $regular = "`"$($f[1])`" --processStart Discord.exe$quoted"
                Becomes $to @($null, $c) @($regular, $null)
                Becomes $to @('theirs', $c) @('theirs', $null)
                Becomes $to @('', $c) @('', $null)
                Becomes $to @($c, $null) @($regular, $null)
                Becomes $to @($c, 'theirs') @($regular, 'theirs')
                Becomes $to @("$own -- --start-minimized", $c) @("`"$($f[1])`" --processStart Discord.exe --process-start-args `"--start-minimized`"", $null)
                # Windows' mark for an entry that is switched off: no new one. Its mark for one that is on, and one on Discord's own, don't count
                $script:mark = @{ $gpui = [byte[]](3, 0, 0) }; Becomes $to @($null, $c) @($null, $null)
                $script:mark = @{ $gpui = [byte[]](2, 0, 0); 'Discord' = [byte[]](3, 0, 0) }; Becomes $to @($null, $c) @($regular, $null)
                $script:mark = @{}
            }
        }
        # Discord's new app without Cinder, which has only folders with versions
        $script:files = @(); $script:ownNow = @{ target = $script:DiscordDir + '\phoenix-2.0.3\Discord.exe'; args = '' }
        foreach ($to in 'Discord', 'Last') { Becomes $to @($null, $c) @($null, ($base + '\phoenix-2.0.3\Discord.exe"' + $direct)) }
        # (and with Cinder again)
        Startup-ToCinder; if ($script:run[$gpui] -cne "$own$passed") { throw "to Cinder again: $($script:run[$gpui])" }
        # no Discord
        $script:ownNow = $null
        Becomes 'Discord' @($c, $c) @($c, $c)
        Becomes 'Last' @($c, $c) @($null, $null)
    }
}
foreach ($c in @('\phoenix-2.0.102170\Discord.exe" --start-inactive', ' -- --start-inactive'), @('\Discord.exe"', ''), @('\Discord.exe" --processStart Discord.exe --process-start-args "--start-inactive --start-minimized"', ' -- --start-inactive --start-minimized')) {
    Becomes 'Cinder' @($null, ($base + $c[0])) @($null, ($own + $c[1]))
}
foreach ($there in $true, $false) {
    $script:files = @(if ($there) { $root })
    foreach ($c in '', 'unrelated', "$own --start-inactive", "$own -- --start-inactive --other", "$own -- --start-minimized --start-inactive", "$own --watch", "$build --other", "$build --start-inactive --start-inactive", "$build -- --start-inactive",
            ($in + 'tools\Backup.exe"'), ($in + 'app\Other.exe"'), ($in + 'builds\phoenix-2.0.1\Other.exe"'), ($in + 'builds\Discord.exe"'), ($in + 'builds\a\b\Discord.exe"'),
            ($in + 'ptb\app\Cinder.exe"'), ($in + 'ptb\builds\phoenix-2.0.1\DiscordPTB.exe"'), ($base + '\phoenix-2.0.1\Discord.exe" --other')) {
        foreach ($to in 'Cinder', 'Discord', 'Last') { Becomes $to @($c, $c) @($c, $c) }
    }
    foreach ($c in ($base + '\Discord.exe"'), ($base + '\phoenix-2.0.1\Discord.exe" --start-inactive')) { foreach ($to in 'Discord', 'Last') { Becomes $to @($c, $c) @($c, $c) } }
    foreach ($to in 'Cinder', 'Discord', 'Last') { Becomes $to @($null, $null) @($null, $null) }
}
$script:Side = 'ptb'; Becomes 'Cinder' @($null, ($base + '\Discord.exe"')) @($null, ($base + '\Discord.exe"')); $script:Side = 'stable'
# A change between the look and the write: it stays
foreach ($later in $null, 'another choice') {
    $script:run = @{}; if ($later) { $script:run[$gpui] = $later }
    foreach ($next in 'x', $null) { Set-Startup $gpui $build $next; if ($script:run[$gpui] -cne $later) { throw 'overwrote a later preference' } }
}
'Startup and shortcut checks passed using only mock entries'
