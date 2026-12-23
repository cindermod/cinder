# Unit test of install.ps1's Remove-Cinder: what a setup that was cut off leaves behind (app.setup, app.old)
# goes with an uninstall, and what isn't Cinder's program stays. Loads the function, and those it asks where a
# downloaded Discord is, from the script's syntax tree and runs it on a temp folder with made-up registry keys, so nothing of an installed Cinder is touched.
#   pwsh -NoProfile -File install/tests/test_uninstall_setup.ps1
$ErrorActionPreference = 'Stop'
$err = $null
$ast = [System.Management.Automation.Language.Parser]::ParseFile((Resolve-Path (Join-Path $PSScriptRoot '..\install.ps1')), [ref]$null, [ref]$err)
foreach ($want in 'Full-Folder', 'In-Folder', 'Holds-Discord', 'Remove-Cinder') {
    $f = $ast.Find({ param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq $want }, $true)
    if (-not $f) { "FAIL: install.ps1 has no function $want"; exit 1 }
    . ([scriptblock]::Create($f.Extent.Text))
}
function Log([string]$Text) { }
function Act([string]$What, [scriptblock]$Do) { & $Do }
$fail = 0
function Check([string]$Name, [bool]$Ok) { if ($Ok) { "PASS: $Name" } else { "FAIL: $Name"; $script:fail++ } }

$id = [Guid]::NewGuid().ToString('N')
$top = Join-Path ([IO.Path]::GetTempPath()) "cinder-uninstall-test-$id"
$script:Side = 'stable'; $script:LnkName = 'Cinder test'; $script:Record = @{}
$script:RunKey = "HKCU:\Software\cinder-uninstall-test-$id"; $script:UninstallKey = "$($script:RunKey)\Uninstall"   # never made
$script:ProgramsDir = Join-Path $top 'programs'; $script:DesktopDir = Join-Path $top 'desktop'
$program = 'app', 'app.setup', 'app.old', 'app.prev', 'app.new', 'app.failed', 'builds', 'updates'

# cut off while it unpacked over a Cinder, between its two renames, and in a first install
$cases = [ordered]@{ 'while it unpacked' = 'app', 'app.setup', 'builds'; 'between its renames' = 'app.old', 'app.setup', 'builds'; 'a first install' = , 'app.setup' }
foreach ($Purge in $false, $true) {
    foreach ($case in $cases.Keys) {
        $script:CinderHome = Join-Path $top ([Guid]::NewGuid().ToString('N')); $h = $script:CinderHome
        $script:AppDir = Join-Path $h 'app'; $script:BuildsDir = Join-Path $h 'builds'
        foreach ($d in $cases[$case]) {
            New-Item -ItemType Directory -Path (Join-Path $h "$d\_internal") | Out-Null
            [IO.File]::WriteAllText((Join-Path $h "$d\_internal\part.bin"), 'half')
        }
        New-Item -ItemType Directory -Path (Join-Path $h 'plugins') | Out-Null
        [IO.File]::WriteAllText((Join-Path $h 'settings.json'), '{}')
        Remove-Cinder
        $there = @(Get-ChildItem -LiteralPath $h -Force | ForEach-Object Name)
        $name = "cut off $case$(if ($Purge) { ', with -Purge' })"
        Check "${name}: nothing of the program is left" (-not @($there | Where-Object { $_ -in $program }).Count)
        Check "${name}: settings and plugins $(if ($Purge) { 'go' } else { 'stay' })" ($(if ($Purge) { $there.Count -eq 0 } else { ($there -join ' ') -eq 'plugins settings.json' }))
    }
}
# a Discord that Cinder downloaded into one of its own folders earlier, while install.json names another one
foreach ($Purge in $false, $true) {
    $script:CinderHome = Join-Path $top ([Guid]::NewGuid().ToString('N')); $h = $script:CinderHome
    $script:AppDir = Join-Path $h 'app'; $script:BuildsDir = Join-Path $h 'builds'
    $script:Record = @{ phoenix_owned = (Join-Path $h 'phoenix\') }
    foreach ($d in 'app', 'builds\mine', 'phoenix') { New-Item -ItemType Directory -Path (Join-Path $h $d) | Out-Null }
    foreach ($d in 'builds\mine', 'phoenix') { [IO.File]::WriteAllText((Join-Path $h "$d\.cinder-phoenix"), 'x') }
    Remove-Cinder
    $there = @(Get-ChildItem -LiteralPath $h -Force | ForEach-Object Name) -join ' '
    Check "both downloaded Discords stay$(if ($Purge) { ', with -Purge' })" ($there -eq 'builds phoenix' -and (Test-Path -LiteralPath (Join-Path $h 'builds\mine\.cinder-phoenix')))
    Check "and it says which folder stayed$(if ($Purge) { ', with -Purge' })" (@($script:Left | Where-Object { $_ -eq $script:BuildsDir }).Count -eq 1)
}
# the same in app and app.prev: both stay and are named, and what is left of app is no installed Cinder
foreach ($Purge in $false, $true) {
    $script:CinderHome = Join-Path $top ([Guid]::NewGuid().ToString('N')); $h = $script:CinderHome
    $script:AppDir = Join-Path $h 'app'; $script:BuildsDir = Join-Path $h 'builds'; $script:Record = @{}
    foreach ($d in 'app', 'app.prev') {
        New-Item -ItemType Directory -Path (Join-Path $h "$d\mine") | Out-Null
        [IO.File]::WriteAllText((Join-Path $h "$d\mine\.cinder-phoenix"), 'x')
        [IO.File]::WriteAllText((Join-Path $h "$d\version.txt"), '1.0')
    }
    Remove-Cinder
    $with = if ($Purge) { ', with -Purge' } else { '' }
    Check "a downloaded Discord in app and app.prev stays$with" (@('app', 'app.prev' | Where-Object { Test-Path -LiteralPath (Join-Path $h "$_\mine\.cinder-phoenix") }).Count -eq 2)
    Check "app doesn't count as an installed Cinder any more$with" (-not (Test-Path -LiteralPath (Join-Path $h 'app\version.txt')))
    Check "and both are named, each once$with" ((@($script:Left | Sort-Object) -join '|') -eq "$($script:AppDir)|$($script:AppDir).prev")
}
"what the test made is in $top"
exit $fail
