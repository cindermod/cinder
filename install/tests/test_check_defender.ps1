# check_defender.ps1: what it says for which answers of Defender. The answers are made up: nothing asks or changes Windows
# Defender, and nothing is scanned. Loads only the functions that decide from the script's syntax tree.
#   powershell -NoProfile -File install/tests/test_check_defender.ps1
Set-StrictMode -Version 2
$ErrorActionPreference = 'Stop'
$err = $null
$ast = [System.Management.Automation.Language.Parser]::ParseFile((Resolve-Path (Join-Path $PSScriptRoot 'check_defender.ps1')), [ref]$null, [ref]$err)
if ($err) { "FAIL: check_defender.ps1 doesn't parse: $($err[0])"; exit 1 }
foreach ($name in 'Test-Live', 'Wait-Live', 'Get-Blocker', 'Test-DetectionPath', 'Get-ScanFindings', 'Get-Verdict') {
    $f = $ast.Find({ param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq $name }, $true)
    if (-not $f) { "FAIL: check_defender.ps1 has no function $name"; exit 1 }
    . ([scriptblock]::Create($f.Extent.Text))
}
$script:Fails = 0
function Check($What, $Got, $Want) {
    if ("$Got" -ceq "$Want") { "PASS: $What" } else { "FAIL: $What`n  got  $Got`n  want $Want"; $script:Fails++ }
}
function New-Status([bool]$RealTime = $true, [bool]$Behaviour = $true, [bool]$Downloads = $true, [string]$Mode = 'Normal') {
    [pscustomobject]@{ RealTimeProtectionEnabled = $RealTime; BehaviorMonitorEnabled = $Behaviour; IoavProtectionEnabled = $Downloads; AMRunningMode = $Mode }
}
function New-Settings($Left = $null, [int]$Cloud = 0, [int]$Samples = 2) { [pscustomobject]@{ ExclusionPath = $Left; MAPSReporting = $Cloud; SubmitSamplesConsent = $Samples } }

# How long it waits. Each look and nap moves the made-up clock.
function Wait-For([int]$OnAt, [bool]$Behaviour = $true) {
    $script:Clock = 0; $script:Looks = 0
    $r = Wait-Live { $script:Looks++; New-Status ($script:Clock -ge $OnAt) ($Behaviour -and $script:Clock -ge $OnAt) } { $script:Clock } { $script:Clock += 2; if ($script:Clock -gt 200) { throw 'it waits without an end' } }
    "$($r.live) after $($r.seconds) s, $($script:Looks) looks"
}
Check 'on at once: no wait' (Wait-For 0) 'True after 0 s, 1 looks'
Check 'on after a while' (Wait-For 11) 'True after 12 s, 7 looks'
Check 'on at the last look' (Wait-For 60) 'True after 60 s, 31 looks'
Check 'never on: it ends' (Wait-For 1000) 'False after 60 s, 31 looks'
Check 'only a part of it on is not on' (Wait-For 0 $false) 'False after 60 s, 31 looks'
Check 'no download check is not on' (Test-Live (New-Status $true $true $false)) 'False'

Check 'normal settings: nothing in the way' (Get-Blocker (New-Status) (New-Settings)) ''
Check 'real-time protection off: the files are scanned all the same' (Get-Blocker (New-Status $false $false $false) (New-Settings)) ''
Check 'another mode' (Get-Blocker (New-Status -Mode 'Passive Mode') (New-Settings)) "Defender's mode is 'Passive Mode', not Normal"
Check 'folders left out' (Get-Blocker (New-Status) (New-Settings @('C:\', 'D:\'))) 'Defender still leaves folders out: C:\, D:\'
foreach ($cloud in (New-Settings $null 2 2), (New-Settings $null 0 1)) {
    Check 'the cloud part on' (Get-Blocker (New-Status) $cloud) 'the cloud part of Defender is not off, so it could send the files to Microsoft'
}

function Say([int]$Code, [int]$Gone, [int]$Findings, [bool]$Live) { $v = Get-Verdict $Code $Gone $Findings $Live 3; "$($v.exit) $($v.line)" }
Check 'nothing found' (Say 0 0 0 $true) '0 CLEAN: 3 files were scanned on disk with real-time protection on, and nothing was found. Not checked: Cinder while it runs, and the cloud part of Defender.'
Check 'nothing found, but no real-time protection' (Say 0 0 0 $false) '3 NOT COMPLETE: 3 files were scanned on disk and nothing was found. At least one required protection was unavailable (real-time, behaviour or download monitoring).'
Check 'the scan broke' (Say 5 0 0 $true) '3 NOT RUN: the scan of the final files ended with code 5, so it says nothing about them.'
$proofPath = 'X:\mock\sample.com'
Check 'confirmed detection for this sample' (Test-DetectionPath @{ Resources = @("file:_$proofPath") } $proofPath) 'True'
Check 'similar file name is unrelated' (Test-DetectionPath @{ Resources = @("file:_$proofPath.bak") } $proofPath) 'False'
Check 'write error without a detection proves nothing' (Test-DetectionPath @{ Resources = @() } $proofPath) 'False'
Check 'something packed in the file' (Test-DetectionPath @{ Resources = @('file:X:\mock\a.zip->b.exe') } 'X:\mock\a.zip') 'True'
Check 'something packed in another file' (Test-DetectionPath @{ Resources = @('file:X:\mock\a.zip.zip->b.exe') } 'X:\mock\a.zip') 'False'
# What MpCmdRun printed on GitHub on 2027-01-01, and nothing of it was in Get-MpThreatDetection
$printed = @('Scan starting...', 'Scan finished.', 'Scanning D:\a\_temp\proof\sample.com found 1 threats.', '',
    '<===========================LIST OF DETECTED THREATS==========================>',
    '----------------------------- Threat information ------------------------------',
    'Threat                  : Virus:DOS/EICAR_Test_File', 'Resources               : 1 total',
    '    file                : D:\a\_temp\proof\sample.com',
    '-------------------------------------------------------------------------------')
$hits = @(Get-ScanFindings $printed)
Check 'the finding in the printed list' "$($hits.Count) $($hits[0].Threat) $($hits[0].Resources)" '1 Virus:DOS/EICAR_Test_File file:D:\a\_temp\proof\sample.com'
Check '... is a detection of that file' (Test-DetectionPath $hits[0] 'D:\a\_temp\proof\sample.com') 'True'
Check '... and of no other' (Test-DetectionPath $hits[0] 'D:\a\_temp\proof\other.com') 'False'
$two = @(Get-ScanFindings ($printed + @('Threat                  : Trojan:Win32/Mock', 'Resources               : 2 total',
    '    containerfile       : X:\mock\a b.zip', '    file                : X:\mock\a b.zip->b.exe')))
Check 'two threats, one in an archive with a space in its name' (($two | ForEach-Object { "$($_.Threat) $($_.Resources)" }) -join '; ') 'Virus:DOS/EICAR_Test_File file:D:\a\_temp\proof\sample.com; Trojan:Win32/Mock containerfile:X:\mock\a b.zip; Trojan:Win32/Mock file:X:\mock\a b.zip->b.exe'
foreach ($none in @('Scan starting...', 'Scan finished.', 'Scanning X:\mock found no threats.'), @(), @('CmdTool: Failed with hr = 0x80508023. Check C:\mock\MpCmdRun.log for more information')) {
    Check "no finding in: $($none -join ' ')" @(Get-ScanFindings $none).Count 0
}
foreach ($live in $true, $false) {
    Check 'ambiguous scan code' ((Say 2 0 0 $live) -like '3 NOT RUN:*') 'True'
    Check 'missing file without detection' ((Say 0 1 0 $live) -like '3 NOT RUN:*') 'True'
    foreach ($case in @(2, 0, 1), @(0, 1, 1), @(0, 0, 1), @(5, 1, 1)) {
        $said = Say $case[0] $case[1] $case[2] $live
        Check "found ($case, real-time protection $live)" ($said -clike '1 FOUND: *') 'True'
    }
}
# Only one of all the answers is a pass
$passes = foreach ($code in 0, 1, 2, 5) { foreach ($gone in 0, 1) { foreach ($findings in 0, 1) { foreach ($live in $true, $false) { if ((Get-Verdict $code $gone $findings $live 3).exit -eq 0) { "$code $gone $findings $live" } } } } }
Check 'only one is a pass' ($passes -join '; ') '0 0 0 True'

if ($script:Fails) { "$($script:Fails) failed"; exit 1 }
'all passed'
