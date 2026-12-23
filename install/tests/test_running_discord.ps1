# install.ps1: which builds of Discord go when a new one is in, and Discord opening after an uninstall that the check's
# question led to. Loads only these functions from the script's syntax tree, and what they call is made up here.
#   powershell -NoProfile -File install/tests/test_running_discord.ps1
# It starts nothing and deletes only the folder it makes, but like its neighbours it only runs on GitHub Actions, or in a virtual
# machine made for this whose user is called "cinder".
if (-not ($env:GITHUB_ACTIONS -eq 'true' -and $env:RUNNER_ENVIRONMENT -eq 'github-hosted' -and $env:USERNAME -eq 'runneradmin') -and
    ((Get-CimInstance Win32_ComputerSystem).Model -ne 'Virtual Machine' -or $env:USERNAME -ne 'cinder')) {
    'refused: only on GitHub Actions, or in a virtual machine for tests with the user "cinder"'; exit 2
}
Set-StrictMode -Version 2
$ErrorActionPreference = 'Stop'
$err = $null
$ast = [System.Management.Automation.Language.Parser]::ParseFile((Resolve-Path (Join-Path $PSScriptRoot '..\install.ps1')), [ref]$null, [ref]$err)
if ($err) { "FAIL: install.ps1 doesn't parse: $($err[0])"; exit 1 }
. (Join-Path $PSScriptRoot 'copied.ps1'); . ([scriptblock]::Create((Not-Copied $ast)))
foreach ($name in 'Remove-OldBuilds', 'Discord-Runs', 'Open-AfterUninstall', 'Load-Remover', 'Real-Path') {
    $f = $ast.Find({ param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq $name }, $true)
    if (-not $f) { "FAIL: install.ps1 has no function $name"; exit 1 }
    . ([scriptblock]::Create($f.Extent.Text))
}
$script:Fails = 0
$at = "$env:SystemDrive\cinder-is-not-there"     # (Join-Path wants a drive that exists); X:\d in what is compared
function Check($What, $Got, $Want) {
    $Got = "$Got".Replace($at, 'X:\d')
    if ("$Got" -eq "$Want") { "PASS: $What" } else { "FAIL: $What`n  got  $Got`n  want $Want"; $script:Fails++ }
}

# the real Real-Path, with a junction
$dir = Join-Path ([IO.Path]::GetTempPath()) ('cinder-test-' + [Guid]::NewGuid().ToString('N'))
$far = Join-Path $dir 'far'; $link = Join-Path $dir 'link'; $file = Join-Path $far 'Discord.exe'
New-Item -ItemType Directory -Path $far | Out-Null
[IO.File]::WriteAllText($file, 'x')
New-Item -ItemType Junction -Path $link -Target $far | Out-Null
$real = Real-Path $file
Check 'a path is found'                          ($real.EndsWith('\far\Discord.exe')) 'True'
Check 'through a junction it is the same one'    ((Real-Path (Join-Path $link 'Discord.exe')) -eq $real) 'True'
Check 'one that is not there'                    (Real-Path (Join-Path $far 'none.exe')) ''
[IO.Directory]::Delete($link)   # (only the junction)
[IO.File]::Delete($file); [IO.Directory]::Delete($far); [IO.Directory]::Delete($dir)

# from here on everything is made up
function Phoenix-Builds($Source) { foreach ($v in $script:Has) { [pscustomobject]@{ Name = "phoenix-$v"; Version = $v } } }
function Get-Process { [CmdletBinding()] param($Name) $script:Runs }
function Real-Path($Path) { if ($script:Links.ContainsKey($Path)) { return $script:Links[$Path] }; return $Path }
function Remove-Unused($Path, $Top) {
    $script:Gone += $Path.Substring($Path.LastIndexOf('-') + 1)
    if ($script:Later) { $script:Runs = @($script:Later); $script:Later = $null }
}
function Cinder-Processes { if ($script:Cinder) { 'Cinder' } }
function App-Exe($Folder) { 'Discord.exe' }
function Start-Process($FilePath, $WorkingDirectory) { if ($script:Breaks) { throw 'no' }; $script:Opened += "$FilePath in $WorkingDirectory" }
function Log($Text) { $script:Opened += "log: $Text" }
function Discord($Path, $Ended = $false) { [pscustomobject]@{ Path = $Path; HasExited = $Ended } }
$five = Discord "$at\phoenix-2.0.5\Discord.exe"; $six = Discord "$at\phoenix-2.0.6\Discord.exe"; $seven = Discord "$at\phoenix-2.0.7\Discord.exe"
$admin = Discord $null
$refuses = [pscustomobject]@{ HasExited = $false } | Add-Member -MemberType ScriptProperty -Name Path -Value { throw 'access is denied' } -PassThru
$linked = Discord 'L:\link\Discord.exe'; $lost = Discord 'L:\lost\Discord.exe'; $other = Discord 'L:\other\Discord.exe'
$script:Links = @{ 'L:\link\Discord.exe' = "$at\phoenix-2.0.6\Discord.exe"; 'L:\lost\Discord.exe' = '' }

# Which ones go when 2.0.8 is in and 2.0.7 was the one before. Later: what runs once the first one was deleted.
$script:Has = '2.0.5', '2.0.6', '2.0.7', '2.0.8'; $script:PhxVersion = '2.0.7'; $script:Opened = @()
function Old($Checks, $Runs = @(), $Later = $null) {
    $CheckUpdate = $Checks; $script:Runs = @($Runs); $script:Later = $Later; $script:Gone = @()
    Remove-OldBuilds "$at\" '2.0.8'
    $script:Gone -join ' '
}
Check 'the installer: all others go'             (Old $false) '2.0.5 2.0.6 2.0.7'
Check 'a check keeps the one before'             (Old $true) '2.0.5 2.0.6'
Check 'one that runs stays'                      (Old $true $five) '2.0.6'
Check 'also with the installer'                  (Old $false $seven) '2.0.5 2.0.6'
Check 'one opened during the deleting stays'     (Old $false @() $six) '2.0.5 2.0.7'
Check 'one runs as administrator: all stay'      (Old $false $admin) ''
Check 'the same, with an error'                  (Old $false $refuses) ''
Check 'the same, next to one that is known'      (Old $false @($five, $admin)) ''
Check 'that one starts during the deleting'      (Old $false @() $admin) '2.0.5'
Check 'it has ended: it does not count'          (Old $false (Discord $null $true)) '2.0.5 2.0.6 2.0.7'
Check 'one was started through a link: all stay' (Old $false $linked) ''
Check 'where a link leads is not known'          (Old $false $lost) ''
Check 'another Discord, somewhere else'          (Old $false $other) '2.0.5 2.0.6 2.0.7'

$DryRun = $false; $TestHome = ''
function After($Click = '1', $Version = '2.0.7', $Cinder = $false, $Runs = @(), $From = $at, $Breaks = $false) {
    $env:CINDER_OPENS_DISCORD = $Click
    $script:PhxVersion = $Version; $script:Cinder = $Cinder; $script:Runs = @($Runs); $script:Breaks = $Breaks; $script:Opened = @()
    Open-AfterUninstall $From
    "$($script:Opened -join '; ')$(if ($env:CINDER_OPENS_DISCORD) { ' (still set)' })"
}
Check 'a click: Discord opens'                   (After) 'X:\d\phoenix-2.0.7\Discord.exe in X:\d\phoenix-2.0.7'
Check 'its version is not there: the newest'     (After -Version '1.0.0') 'X:\d\phoenix-2.0.8\Discord.exe in X:\d\phoenix-2.0.8'
Check "the watcher's check opens nothing"        (After -Click $null) ''
Check 'Cinder still runs: it opens Discord'      (After -Cinder $true) ''
Check 'Discord is open'                          (After -Runs $six) ''
Check 'it is not clear where one runs from'      (After -Runs $admin) 'X:\d\phoenix-2.0.7\Discord.exe in X:\d\phoenix-2.0.7'
Check 'no folder of Discord is known'            (After -From '') ''
Check "it can't be opened: no error"             (After -Breaks $true) 'log: Discord could not be opened: no'
$script:Has = @()
Check 'no Discord is there'                      (After) ''
exit $script:Fails
