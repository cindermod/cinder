# Starts a replay run in the test VM and waits for its end. The client needs a desktop: called from
# outside (PowerShell Direct has none), it hands the run to the user who is signed in there.
param([Parameter(Mandatory)][string]$Kit, [int]$Minutes = 60)
$ErrorActionPreference = 'Stop'
$Kit = (Resolve-Path $Kit).Path; $node = "$Kit\node.exe"; $results = "$Kit\results"
& $node "$Kit\replay\guest\allowed.mjs"
if ($LASTEXITCODE) { exit 2 }
if (Test-Path "$results\done.txt") { 'refused: this kit has results already. Set the VM back to its checkpoint and copy the kit in again.'; exit 2 }

if ([Diagnostics.Process]::GetCurrentProcess().SessionId -ne 0) {
    & $node "$Kit\replay\guest\run.mjs" $Kit $results
    exit $LASTEXITCODE
}
$user = (Get-CimInstance Win32_ComputerSystem).UserName
if (-not $user) { 'refused: nobody is signed in to Windows in the VM, so there is no desktop to run on'; exit 2 }
$name = 'cinder-replay'
$action = New-ScheduledTaskAction -Execute $node -Argument "`"$Kit\replay\guest\run.mjs`" `"$Kit`" `"$results`""
$who = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Highest
Register-ScheduledTask -TaskName $name -Action $action -Principal $who -Force | Out-Null
Start-ScheduledTask -TaskName $name
$end = (Get-Date).AddMinutes($Minutes)
while (-not (Test-Path "$results\done.txt") -and (Get-Date) -lt $end) { Start-Sleep 2 }
Unregister-ScheduledTask -TaskName $name -Confirm:$false
if (Test-Path "$results\run.txt") { Get-Content "$results\run.txt" -Encoding UTF8 }
if (-not (Test-Path "$results\done.txt")) { "the run didn't end within $Minutes minutes"; exit 1 }
exit [int](Get-Content "$results\done.txt")
