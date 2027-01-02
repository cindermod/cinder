# Only the command and shortcut selection functions, with in-memory stand-ins.
# Neither the registry nor the user's shortcut folders are accessed.
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version 2
$file = Join-Path $PSScriptRoot '../install.ps1'
$errors = $null
$ast = [Management.Automation.Language.Parser]::ParseFile((Resolve-Path $file), [ref]$null, [ref]$errors)
if ($errors) { throw "$file $errors" }
. (Join-Path $PSScriptRoot 'copied.ps1'); . ([scriptblock]::Create((Not-Copied $ast)))
foreach ($name in 'Discord-StartupCommand','Set-DiscordStartup','Set-OneStartup','Startup-InCinder','Prop','Discord-Shortcuts') {
    $def = $ast.Find({param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq $name},$true)
    . ([scriptblock]::Create($def.Extent.Text))
}
$script:Side = 'stable'
$script:DiscordDir = 'X:\Apps [1]\Discord'
$script:CinderHome = 'X:\Apps [1]\Cinder'
$script:AppDir = 'X:\Apps [1]\Cinder\app'
$script:RunKey = 'MockOnly:\Startup'
$script:PhxOwned = $null
$script:Record = @{}
$script:Takeover = @()
$script:newEntry = $null   # (Discord's new app: 'Discord (GPUI)')
function Get-RegValue($key,$name) {
    if ($key -ne $script:RunKey -or $name -notin 'Discord', 'Discord (GPUI)') { throw 'unrelated preference' }
    if ($name -eq 'Discord') { $script:entry } else { $script:newEntry }
}
function Set-ItemProperty($LiteralPath,$Name,$Value,$ErrorAction) {
    if ($LiteralPath -ne $script:RunKey -or $Name -notin 'Discord', 'Discord (GPUI)') { throw 'wrong destination' }
    if ($Name -eq 'Discord') { $script:entry = $Value } else { $script:newEntry = $Value }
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
    @(($base + '\Discord.exe" --start-minimized'), ($own + ' -- --start-minimized')),
    @(($base + '\Update.exe" --processStart Discord.exe'), $own),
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
foreach ($original in $null,'', 'unrelated', ($base + '\Update.exe" --processStart Discord.exe --process-start-args "--start-inactive --other"'), ($base + '\Update.exe" --uninstall'), ($base + '\Discord.exe" --other')) {
    $script:entry = $original
    Set-DiscordStartup
    if ($script:entry -cne $original) { throw 'unexpected change' }
}
# The entry of Discord's new app, beside the old one: each gets its own command back.
$new = $base + '\phoenix-2.0.102170\Discord.exe" --start-inactive'; $old = $base + '\Update.exe" --processStart Discord.exe'
$build = '"' + $script:CinderHome + '\builds\phoenix-2.0.102170\Discord.exe" --start-inactive'
foreach ($later in $null, $build) {     # ($build: Discord wrote it again meanwhile)
    $script:entry = $old; $script:newEntry = $new; $script:Takeover = @()
    Set-DiscordStartup
    if ("$script:entry | $script:newEntry" -cne "$own | $own -- --start-inactive") { throw "both entries: $script:entry | $script:newEntry" }
    if ($later) { $script:newEntry = $later }
    Set-DiscordStartup -Restore
    if ("$script:entry | $script:newEntry" -cne "$old | $new") { throw "both back: $script:entry | $script:newEntry" }
}
# Never made, and a record of the old entry (one without a name is from before) says nothing about the new one
$script:entry = $own; $script:newEntry = $build; $script:Record = @{ takeover = @(@{ kind = 'startup'; old = $old }) }
Set-DiscordStartup -Restore
if ("$script:entry | $script:newEntry" -cne "$old | $build") { throw "a record from before: $script:entry | $script:newEntry" }
foreach ($kept in $null, 'another choice', ('"' + $script:CinderHome + '\ptb\builds\phoenix-2.0.1\DiscordPTB.exe" --start-inactive')) {
    $script:entry = $null; $script:newEntry = $new; $script:Takeover = @()
    Set-DiscordStartup
    $script:newEntry = $kept
    Set-DiscordStartup -Restore
    if ($script:newEntry -cne $kept) { throw "overwrote a later choice: $kept" }
}
$script:newEntry = $null; $script:Takeover = @()
Set-DiscordStartup
if ($null -ne $script:newEntry -or $script:Takeover.Count) { throw 'made an entry' }
$script:Side = 'ptb'
$script:entry = $base + '\Discord.exe"'; $script:newEntry = $new
Set-DiscordStartup
if ($script:entry -ceq $own -or $script:newEntry -cne $new) { throw 'wrong channel' }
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
'Startup and shortcut checks passed using only mock entries'
