# install.ps1: a line of the step list that stays the same isn't written again, and a long step still shows that it's alive.
# Loads only these functions from the script's syntax tree, so nothing of the installer runs.
#   powershell -NoProfile -File install/tests/test_less_drawing.ps1
Set-StrictMode -Version 2
$ErrorActionPreference = 'Stop'
$err = $null
$ast = [System.Management.Automation.Language.Parser]::ParseFile((Resolve-Path (Join-Path $PSScriptRoot '..\install.ps1')), [ref]$null, [ref]$err)
if ($err) { "FAIL: install.ps1 doesn't parse: $($err[0])"; exit 1 }
. (Join-Path $PSScriptRoot 'copied.ps1'); . ([scriptblock]::Create((Not-Copied $ast)))
foreach ($name in 'Same-Line', 'Draw-Step', 'Status-Line', 'Plan-Row', 'Run-Step', 'Tick') {
    $f = $ast.Find({ param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq $name }, $true)
    if (-not $f) { "FAIL: install.ps1 has no function $name"; exit 1 }
    . ([scriptblock]::Create($f.Extent.Text))
}
$script:Out = ''; $script:Width = 80
function W([string]$Text, [string]$Fg = '', [switch]$NoNewline) { $script:Out += $Text }
function Go-To([int]$Row) { }
function In-Frame([scriptblock]$Draw) { & $Draw }
function Get-Width { return $script:Width }
function Log($Text) { }
function Fail($Text) { throw $Text }
$script:Fails = 0
function Check($What, $Got, $Want) {
    if ("$Got" -eq "$Want") { "PASS: $What" } else { "FAIL: $What`n  got  $Got`n  want $Want"; $script:Fails++ }
}
function Written([scriptblock]$Body) { $script:Out = ''; & $Body; return $script:Out.Trim() }

$G = @{ ok = '+'; bad = 'x'; wait = '.'; skip = '-'; arrow = '>'; spin = @('1', '2', '3') }
$script:Fancy = $true; $script:PlanTop = 0; $script:PlanExtra = 2; $script:Frame = ''; $script:FrameRow = 0; $script:FrameCol = 0
$script:Shown = @{}; $script:ListWaits = $false; $script:LastTick = 0; $script:Spin = 0; $script:Pace = 100
$script:Steps = @(@{ title = 'one'; state = 'wait'; time = '' }, @{ title = 'two'; state = 'wait'; time = '' })

Check 'a step is written'                (Written { Draw-Step 0 }) '. one'
Check 'the same again is not'            (Written { Draw-Step 0 }) ''
$script:Steps[0].state = 'ok'; $script:Steps[0].time = '1.0s'
Check 'it is when it changes'            (Written { Draw-Step 0 }) '+ one 1.0s'
Check 'the line with the status'         (Written { Status-Line 'half'; Status-Line 'half' }) 'half'
Check 'a row of the live list'           (Written { Plan-Row 1 @('a', '', 'b', 'Red'); Plan-Row 1 @('a', '', 'b', 'Red') }) 'ab'
Check 'other colors count'               (Written { Plan-Row 1 @('a', '', 'b', 'Green') }) 'ab'
$script:Width = 60
Check 'another width: all of it again'   ((Written { Draw-Step 0; Status-Line 'half' }) -replace ' +', ' ') '+ one 1.0s half'

# Tick with a clock of its own
$script:TickIndex = 1; $script:Steps[1].state = 'run'; $script:TickWatch = @{ ElapsedMilliseconds = 0 }
function At([long]$Ms) { $script:TickWatch.ElapsedMilliseconds = $Ms; return [bool](Written { Tick 'half' }) }
Check 'every 100 ms'                     "$(At 50) $(At 100) $(At 150) $(At 200)" 'False True False True'
$script:Pace = 1000; $script:LastTick = 0
Check 'slower in a Terminal with the fault' "$(At 900) $(At 1000) $(At 9000)" 'False True True'
Check 'and every 5 seconds later on'     "$(At 13000) $(At 14000) $(At 18000) $(At 19000)" 'False True False True'
$script:TickWatch.ElapsedMilliseconds = 24000
Check 'the spinner and the time move'    (Written { Tick 'half' }) '1 two 24s'

$script:Steps[1].state = 'wait'
Run-Step 1 { }
Check 'the next step starts from nothing' $script:LastTick 0
if ($script:Fails) { "$($script:Fails) failed"; exit 1 }
'all right'
