# install.ps1 First-Build and Start-Watcher: what each result of Cinder.exe --build-only says, and when it says that the watcher does the rest.
# Loads only these functions from the script's syntax tree and replaces everything that would start or remove something.
#   powershell -NoProfile -File install/tests/test_first_build.ps1
# Only on GitHub Actions, or in a virtual machine made for this whose user is called "cinder".
if (-not ($env:GITHUB_ACTIONS -eq 'true' -and $env:RUNNER_ENVIRONMENT -eq 'github-hosted' -and $env:USERNAME -eq 'runneradmin') -and
    ((Get-CimInstance Win32_ComputerSystem).Model -ne 'Virtual Machine' -or $env:USERNAME -ne 'cinder')) {
    'refused: only on GitHub Actions, or in a virtual machine for tests with the user "cinder"'; exit 2
}
$err = $null
$ast = [System.Management.Automation.Language.Parser]::ParseFile((Resolve-Path (Join-Path $PSScriptRoot '..\install.ps1')), [ref]$null, [ref]$err)
if ($err) { "FAIL: install.ps1 doesn't parse: $($err[0])"; exit 1 }
. (Join-Path $PSScriptRoot 'copied.ps1'); . ([scriptblock]::Create((Not-Copied $ast)))
foreach ($name in 'First-Build', 'Start-Watcher', 'Watcher-Runs') {
    $f = $ast.Find({ param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq $name }, $true)
    if (-not $f) { "FAIL: install.ps1 has no function $name"; exit 1 }
    . ([scriptblock]::Create($f.Extent.Text))
}
# the setup that takes longer than any limit still ends the wait only by ending
$loop = @($ast.FindAll({ param($n) $n -is [System.Management.Automation.Language.WhileStatementAst] -and $n.Condition.Extent.Text -like '*$p.HasExited*' }, $true))
if (@($loop | Where-Object { $_.Condition.Extent.Text -eq '-not $p.HasExited' }).Count -ne $loop.Count -or -not $loop.Count) { "FAIL: First-Build stops looking at a setup that still runs"; exit 1 }
function Log($Text) { $script:Logged += $Text }
function Tick { }
function Scan-Begin { }
function Scan-Poll { }
function Scan-End { }
function Remove-Item { }
function Reload-Settings { return $script:Read }
function Lock-Held($Path) { $script:Asked += $Path; return $script:Held }
# a program that ended with Code, or runs on (Code: $null)
function Program($Code) {
    $o = [pscustomobject]@{ Handle = 1; HasExited = $null -ne $Code; ExitCode = $Code }
    $o | Add-Member ScriptMethod WaitForExit { return $this.HasExited } -PassThru
}
function Start-Process($Exe, $ArgumentList) {
    if ($ArgumentList -contains '--watch') {
        $script:Asked += 'watcher'
        if ($script:Watcher -eq 'fails') { throw 'no right to' }
        return (Program $(if ($script:Watcher -eq 'stops') { 0 } else { $null }))
    }
    return (Program $script:Code)
}
$DryRun = $false
$script:AppDir = 'X:\cinder-is-not-there\app'; $script:CinderHome = 'X:\cinder-is-not-there'; $script:LauncherCfg = 'L'
# (Join-Path wants a drive that is there)
$null = New-PSDrive -Name X -PSProvider FileSystem -Root $env:SystemDrive\ -ErrorAction SilentlyContinue
$waits = 'Close Discord completely. Cinder then finishes by itself in a few minutes.'
$script:LnkName = 'Cinder Canary'
$again = 'Close Discord completely, then open "Cinder Canary" from the Start Menu.'
$fails = 0; $n = 0; $script:Read = $true
function Check($What, $Code, $Watcher, $Held, $Want) {
    $script:Code = $Code; $script:Watcher = $Watcher; $script:Held = $Held; $script:Logged = @(); $script:Asked = @()
    $script:MapGone = $true; $script:InUse = 'from before'; $threw = ''
    try { $null = First-Build; if ($script:Asked.Count) { throw 'the watcher started too early' }; $null = Start-Watcher } catch { $threw = $_.Exception.Message }
    $got = "$($script:MapGone)|$($script:InUse)|$(if ($threw -match 'setup for this version') { 'failed' } else { $threw })|$($script:Asked.Count)"
    $script:n++
    if ($got -ne $Want) { "FAIL: ${What}: $got, not $Want"; $script:fails++ }
}
Check 'it worked'                            0 'runs'  $false 'False|||1'
Check 'paused'                               3 'runs'  $false 'True|||1'
Check 'it failed'                            1 'runs'  $false 'False||failed|0'
Check 'Discord is open'                      8 'runs'  $false "False|$waits||1"
Check 'Discord is open, another watcher'     8 'stops' $true  "False|$waits||2"
Check 'Discord is open, the watcher stopped' 8 'stops' $false "False|$again||2"
Check 'Discord is open, no watcher'          8 'fails' $false "False|$again||1"
Check 'it worked, no watcher'                0 'fails' $false 'False||no right to|1'
$script:Read = $false
Check 'its settings are gone'                0 'runs'  $false "False||Cinder's settings can't be read: L|0"
if ($fails) { "$fails of $n failed"; exit 1 }
"all $n passed"
