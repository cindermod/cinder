# run_windows.ps1: when a run that crashed may be made again. Nothing is installed or started. Loads only the functions
# that decide and report from the script's syntax tree.
#   powershell -NoProfile -File install/tests/test_run_windows.ps1
Set-StrictMode -Version 2
$ErrorActionPreference = 'Stop'
$err = $null
$ast = [System.Management.Automation.Language.Parser]::ParseFile((Resolve-Path (Join-Path $PSScriptRoot 'run_windows.ps1')), [ref]$null, [ref]$err)
if ($err) { "FAIL: run_windows.ps1 doesn't parse: $($err[0])"; exit 1 }
foreach ($name in 'Test-Crash', 'Test-ShellCrash', 'Write-Wrong', 'Write-Output-Of', 'Write-WrongRuns', 'Screen-Text', 'Has', 'Lacks') {
    $f = $ast.Find({ param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq $name }, $true)
    if (-not $f) { "FAIL: run_windows.ps1 has no function $name"; exit 1 }
    . ([scriptblock]::Create($f.Extent.Text))
}
$script:Fails = 0
function Check($What, $Got, $Want) {
    if ("$Got" -ceq "$Want") { "PASS: $What" } else { "FAIL: $What`n  got  $Got`n  want $Want"; $script:Fails++ }
}
Check 'an access violation is a crash' (Test-Crash -1073741819) 'True'
Check '... and a stack overrun' (Test-Crash -1073740791) 'True'
foreach ($code in 0, 1, 3, 5, -1) { Check "exit code $code is an answer" (Test-Crash $code) 'False' }

$windows = @("Faulting application name: pwsh.exe, version: 7.6.0.500`nFaulting module name: coreclr.dll`nException code: 0xc0000005")
$shell = $windows + @("Application: pwsh.exe`nCoreCLR Version: 10.0.1`nException Info: exception code c0000005`n   at System.Management.Automation.Runspaces.InitialSessionState.Bind()")
$ours = $windows + @("Application: pwsh.exe`nCoreCLR Version: 10.0.1`nException Info: exception code c0000005`n   at CinderInstall.Folder.CreateFileW(System.String, UInt32)")
Check 'PowerShell crashed by itself, before install.ps1 began' (Test-ShellCrash $shell 0) 'True'
Check '... after it began' (Test-ShellCrash $shell 1) 'False'
Check 'a native call of install.ps1 crashed' (Test-ShellCrash $ours 0) 'False'
Check '... also next to another record' (Test-ShellCrash ($shell + $ours) 0) 'False'
Check 'no record of what was running: not known to be PowerShell' (Test-ShellCrash $windows 0) 'False'
Check 'Windows recorded nothing: not known to be PowerShell' (Test-ShellCrash @() 0) 'False'

# A wrong check is named, and its run shows all it said: once, and no other run does
function Clean-Log($Text) { $Text -replace 'secret', '~' }
function Write-Right { }
$Out = Join-Path ([IO.Path]::GetTempPath()) "cinder-run-windows-$([Guid]::NewGuid().ToString('N'))"
New-Item -ItemType Directory -Path $Out | Out-Null
$shellName = 'sh'; $script:fail = 0; $script:wrongRuns = @()
foreach ($n in 'good', 'bad') {
    Set-Content -LiteralPath (Join-Path $Out "$n.sh.screen.txt") -Value "$n said this", '', 'secret'
    Set-Content -LiteralPath (Join-Path $Out "$n.sh.log") -Value "$n wrote that"
}
$said = @(Has 'good' @('said this'); Has 'bad' @('said this', 'nowhere'); Lacks 'bad' @('said'); Lacks 'gone' @('x'); Write-WrongRuns; Write-WrongRuns) -join "`n"
Remove-Item -LiteralPath $Out -Recurse
Check 'the wrong checks are counted' $script:fail 3
Check 'and named, with all that their runs said' $said (@("bad                screen LACKS 'nowhere'", "bad                screen HAS 'said'", 'gone               has no screen',
    '  ---- bad, its screen', '  | bad said this', '  | ~', '  ---- bad, its log', '  | bad wrote that', '  ---- the end of bad',
    '  ---- gone, its screen: none', '  ---- gone, its log: none', '  ---- the end of gone') -join "`n")

if ($script:Fails) { "$($script:Fails) failed"; exit 1 }
'all passed'
