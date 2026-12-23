# install.ps1: which builds of Discord go when a new one is in, and Discord opening after an uninstall that the check's
# question led to. Loads only these functions from the script's syntax tree, and what they call is made up here.
#   powershell -NoProfile -File install/tests/test_running_discord.ps1
# Nothing in it deletes or starts anything, but like its neighbours it only runs on GitHub Actions, or in a virtual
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
foreach ($name in 'Old-Builds', 'Open-AfterUninstall') {
    $f = $ast.Find({ param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq $name }, $true)
    if (-not $f) { "FAIL: install.ps1 has no function $name"; exit 1 }
    . ([scriptblock]::Create($f.Extent.Text))
}
function Phoenix-Builds($Source) { foreach ($v in $script:Has) { [pscustomobject]@{ Name = "phoenix-$v"; Version = $v } } }
function Discord-Runs($Folder) { return [bool]($script:Runs -and "$script:Runs\".StartsWith("$Folder\")) }
function Cinder-Processes { if ($script:Cinder) { 'Cinder' } }
function App-Exe($Folder) { 'Discord.exe' }
function Start-Process($FilePath, $WorkingDirectory) { if ($script:Breaks) { throw 'no' }; $script:Opened += "$FilePath in $WorkingDirectory" }
function Log($Text) { $script:Opened += "log: $Text" }
$script:Fails = 0
$at = "$env:SystemDrive\cinder-is-not-there"     # (Join-Path wants a drive that exists); X:\d in what is compared
function Check($What, $Got, $Want) {
    $Got = "$Got".Replace($at, 'X:\d')
    if ("$Got" -eq "$Want") { "PASS: $What" } else { "FAIL: $What`n  got  $Got`n  want $Want"; $script:Fails++ }
}

$script:Has = '2.0.5', '2.0.6', '2.0.7', '2.0.8'; $script:PhxVersion = '2.0.7'
function Old($Checks, $Runs) { $CheckUpdate = $Checks; $script:Runs = $Runs; @(Old-Builds "$at\" '2.0.8') -join ' ' }
Check 'the installer: all others go'             (Old $false '') 'X:\d\phoenix-2.0.5 X:\d\phoenix-2.0.6 X:\d\phoenix-2.0.7'
Check 'a check keeps the one before'             (Old $true '') 'X:\d\phoenix-2.0.5 X:\d\phoenix-2.0.6'
Check 'one that runs stays'                      (Old $true "$at\phoenix-2.0.5") 'X:\d\phoenix-2.0.6'
Check 'also with the installer'                  (Old $false "$at\phoenix-2.0.7") 'X:\d\phoenix-2.0.5 X:\d\phoenix-2.0.6'

$DryRun = $false; $TestHome = ''
function After($Click = '1', $Version = '2.0.7', $Cinder = $false, $Runs = '', $From = $at, $Breaks = $false) {
    $env:CINDER_OPENS_DISCORD = $Click
    $script:PhxVersion = $Version; $script:Cinder = $Cinder; $script:Runs = $Runs; $script:Breaks = $Breaks; $script:Opened = @()
    Open-AfterUninstall $From
    "$($script:Opened -join '; ')$(if ($env:CINDER_OPENS_DISCORD) { ' (still set)' })"
}
Check 'a click: Discord opens'                   (After) 'X:\d\phoenix-2.0.7\Discord.exe in X:\d\phoenix-2.0.7'
Check 'its version is not there: the newest'     (After -Version '1.0.0') 'X:\d\phoenix-2.0.8\Discord.exe in X:\d\phoenix-2.0.8'
Check "the watcher's check opens nothing"        (After -Click $null) ''
Check 'Cinder still runs: it opens Discord'      (After -Cinder $true) ''
Check 'Discord is open'                          (After -Runs "$at\phoenix-2.0.6") ''
Check 'no folder of Discord is known'            (After -From '') ''
Check "it can't be opened: no error"             (After -Breaks $true) 'log: Discord could not be opened: no'
$script:Has = @()
Check 'no Discord is there'                      (After) ''
exit $script:Fails
