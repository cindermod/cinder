# Unit test of install.ps1's Remove-Cinder: what a setup that was cut off leaves behind (app.setup, app.old)
# goes with an uninstall, and what isn't Cinder's program stays. Loads the functions and lists from the script's
# syntax tree and runs them on a temp folder with made-up registry keys, so nothing of an installed Cinder is touched.
# Even so: run it in a VM or the Windows Sandbox, not on a PC with files that matter.
#   powershell -NoProfile -ExecutionPolicy Bypass -File install/tests/test_uninstall_setup.ps1
$ErrorActionPreference = 'Stop'
$ast = [System.Management.Automation.Language.Parser]::ParseFile((Resolve-Path (Join-Path $PSScriptRoot '..\install.ps1')), [ref]$null, [ref]$null)
$is = [System.Management.Automation.Language.FunctionDefinitionAst]
foreach ($f in $ast.FindAll({ param($n) $n -is $is }, $true)) { . ([scriptblock]::Create($f.Extent.Text)) }
$is = [System.Management.Automation.Language.AssignmentStatementAst]
foreach ($l in $ast.FindAll({ param($n) $n -is $is -and $n.Left.Extent.Text -cmatch '^\$Cinder(Dirs|Files|Data|Left|App[a-zA-Z]*)$' }, $true)) { . ([scriptblock]::Create($l.Extent.Text)) }
function Act([string]$What, [scriptblock]$Do, [string]$Real) { & $Do }
$fail = 0
function Check([string]$Name, [bool]$Ok) { if ($Ok) { "PASS: $Name" } else { "FAIL: $Name"; $script:fail++ } }
function Put([string]$Path, [string]$Text) { New-Item -ItemType Directory -Force -Path (Split-Path $Path) | Out-Null; [IO.File]::WriteAllText($Path, $Text) }

$id = [Guid]::NewGuid().ToString('N')
$top = Join-Path ([IO.Path]::GetTempPath()) "cinder-uninstall-test-$id"
$DryRun = $false; $script:Side = 'stable'; $script:LnkName = 'Cinder test'; $script:Record = @{}; $script:PhxOwned = $script:Phx = $null
$script:RunKey = $script:RunOnceKey = "HKCU:\Software\cinder-uninstall-test-$id"; $script:UninstallKey = "$($script:RunKey)\Uninstall"   # never made
$script:ProgramsDir = Join-Path $top 'programs'; $script:DesktopDir = Join-Path $top 'desktop'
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
"what the test made is in $top"
exit $fail
