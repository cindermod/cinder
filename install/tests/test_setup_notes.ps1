# install.ps1: what it says about "No Access", an older copy of Discord, and a scan that takes its time.
# Loads only these functions from the script's syntax tree, so nothing of the installer runs.
#   powershell -NoProfile -File install/tests/test_setup_notes.ps1
Set-StrictMode -Version 2
$ErrorActionPreference = 'Stop'
$err = $null
$ast = [System.Management.Automation.Language.Parser]::ParseFile((Resolve-Path (Join-Path $PSScriptRoot '..\install.ps1')), [ref]$null, [ref]$err)
if ($err) { "FAIL: install.ps1 doesn't parse: $($err[0])"; exit 1 }
. (Join-Path $PSScriptRoot 'copied.ps1'); . ([scriptblock]::Create((Not-Copied $ast)))
foreach ($name in 'Gate-Note', 'Older-Copy', 'Say-Para', 'Wrap-Text', 'Scan-Record', 'Scan-Field', 'Scan-Headline', 'Scan-List', 'Scan-Draw') {
    $f = $ast.Find({ param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq $name }, $true)
    if (-not $f) { "FAIL: install.ps1 has no function $name"; exit 1 }
    . ([scriptblock]::Create($f.Extent.Text))
}
$note = $ast.Find({ param($n) $n -is [System.Management.Automation.Language.AssignmentStatementAst] -and $n.Left.Extent.Text -eq '$ScanNote' }, $true)
if (-not $note) { "FAIL: install.ps1 has no `$ScanNote"; exit 1 }
. ([scriptblock]::Create($note.Extent.Text))

$script:Out = @(); $script:Rows = @{}
function W([string]$Text, [string]$Fg = '', [switch]$NoNewline) { $script:Out += $Text }
function Say([string]$Text) { W $Text }
function Section($Title) { }
function Get-Width { return 80 }
function Plan-Rows([int]$N) { $script:PlanExtra = $N }
function Plan-Row([int]$K, [string[]]$Parts = @()) { $script:Rows[$K] = $(for ($i = 0; $i -lt $Parts.Count; $i += 2) { $Parts[$i] }) -join '' }
function In-Frame([scriptblock]$Draw) { & $Draw }
function Current-Build($Source) { return $script:Own }
$script:Fails = 0
function Check($What, $Got, $Want) {
    if ("$Got" -eq "$Want") { "PASS: $What" } else { "FAIL: $What`n  got  $Got`n  want $Want"; $script:Fails++ }
}
function Said([scriptblock]$Body) { $script:Out = @(); $null = & $Body; return (@($script:Out | ForEach-Object { $_.Trim() }) -join ' ') }

# "No Access" is named, right after the sentence about it
$tell = 'If yours isn''t one of them yet, Discord shows "No Access" after you log in. Cinder can''t tell yet if it can change "No Access" on this version of Discord. It says so when it''s done. Your regular Discord'
Check 'only the patcher can tell'      (Said { Gate-Note 'Alongside' $false $true $null $true }).Contains($tell) $true
Check 'known: not said'                (Said { Gate-Note 'Alongside' $false $true $true $true }).Contains("can't tell") $false
Check 'it can''t: that is said'        (Said { Gate-Note 'Alongside' $false $true $false $true }).Contains("On this version of Discord, Cinder can't change that.") $true
Check 'nobody is asked: not said'      (Said { Gate-Note 'Alongside' $false $true $null $false }).Contains("can't tell") $false

# an older copy of Cinder's
$Phoenix = ''; $script:DiscordDir = 'C:\D'; $script:PhxOwned = 'C:\C'; $script:PhxVersion = '2.0.9'; $script:WantPhoenix = $false; $script:Own = '2.0.10'
Check 'Discord''s own is newer'        (Older-Copy) 'Discord has a newer version, 2.0.10. Cinder keeps using its own copy, 2.0.9. To use Discord''s, run this installer with -Phoenix "C:\D".'
$script:Own = '2.0.9';  Check 'the same version'          (Older-Copy) ''
$script:Own = $null;    Check 'no Discord of its own'     (Older-Copy) ''
$script:Own = '2.0.10'; $script:PhxOwned = $null
Check 'Discord''s own is used'         (Older-Copy) ''
$script:PhxOwned = 'C:\C'; $script:WantPhoenix = $true
Check 'another one is downloaded'      (Older-Copy) ''
$script:WantPhoenix = $false; $Phoenix = 'C:\C'
Check 'chosen with -Phoenix'           (Older-Copy) ''

# a scan says what it takes
function New-Scan { return @{ total = 0; groups = ''; reused = $false; look = ''; status = $false; shown = $false; note = @(); list = (New-Object System.Collections.ArrayList) } }
$Verbose = $false; $script:Fancy = $false
$step = 'Get Cinder ready for your Discord'
$script:Steps = @(@{ title = 'Install Cinder' }, @{ title = "$step (about 2 minutes)" })   # (the real ones come from Step)
$script:Scan = New-Scan
Check 'a scan'                         (Said { Scan-Record @('scan', '212', 'Menus', '0') }) $ScanNote
Check 'its step names no time'         (@($script:Steps | ForEach-Object { $_.title }) -join '|') "Install Cinder|$step"
$script:Steps[1].title = "$step (about 2 minutes)"
$script:Scan = New-Scan
Check 'found before: nothing to wait for' (Said { Scan-Record @('scan', '212', 'Menus', '1') }) ''
Check 'and its step still says how long' $script:Steps[1].title "$step (about 2 minutes)"
$script:Fancy = $true; $script:PlanTop = 0; $script:PlanExtra = 0; $script:ScanRows = 8; $script:Pace = 100
$script:Scan = New-Scan
Scan-Record @('scan', '212', 'Menus', '0'); [void]$script:Scan.list.Add(@('+', '', 'one', '')); Scan-Draw
$n = $script:Scan.note.Count
Check 'the live list has it on top'    ((1..$n | ForEach-Object { $script:Rows[$_].Trim() }) -join ' ') $ScanNote
Check 'then the headline and the list' "$($script:Rows[$n + 1].Trim())|$($script:Rows[$n + 2].Trim())|$($script:PlanExtra)|$($script:Rows.Count)" "Looking for 212 Discord functions: Menus|+ one|$($n + 9)|$($n + 9)"
$script:Rows = @{}; $script:Scan = New-Scan
Scan-Record @('scan', '212', 'Menus', '1'); Scan-Draw
Check 'without it nothing moves'       "$($script:Rows[1].Trim())|$($script:PlanExtra)" 'Reusing 212 Discord functions found before|9'

# the same words in CinderInstaller.exe
$text = [IO.File]::ReadAllText((Join-Path $PSScriptRoot '..\..\installer\wait.h'))
Check 'CinderInstaller.exe says the same' $text.Contains("L`"$ScanNote`"") $true
if ($script:Fails) { "$($script:Fails) failed"; exit 1 }
'all right'
