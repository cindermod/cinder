# Online test: copy the patched build, launch it, mirror Cinder logs to C:\out every 2 s.
# C:\script\cinder\* is copied into %LOCALAPPDATA%\Cinder (probes.txt etc.).
# Restart without a new login: create C:\out\restart.flag on the host -> Discord is
# stopped, the build is copied again from C:\phx and relaunched (the session survives).
# Only inside the Windows Sandbox: this deletes folders in the user's profile.
if ($env:USERNAME -ne 'WDAGUtilityAccount') { "This runs in the Windows Sandbox only (see the .wsb files)."; exit 2 }
$out = "C:\out"; $app = "$env:USERPROFILE\phx"; $cinder = "$env:LOCALAPPDATA\Cinder"
function Start-Cinder {
  Get-Process Discord -ErrorAction SilentlyContinue | Stop-Process -Force
  Start-Sleep 2
  if (Test-Path $app) { Remove-Item $app -Recurse -Force -ErrorAction SilentlyContinue }
  Copy-Item C:\phx $app -Recurse
  New-Item -ItemType Directory -Force $cinder | Out-Null
  if (Test-Path C:\script\cinder) { Copy-Item C:\script\cinder\* $cinder -Recurse -Force }
  Start-Process "$app\Discord.exe"
  "launched $(Get-Date -Format o)" | Out-File "$out\online-progress.txt" -Append
}
# The guest command queue (sandbox/cinder/runner.ps1) starts with the sandbox, so no typing is needed.
Start-Process powershell.exe -WindowStyle Minimized -ArgumentList "-ExecutionPolicy","Bypass","-File","C:\script\cinder\runner.ps1"
Start-Cinder
while ($true) {
  Start-Sleep 2
  if (Test-Path "$out\restart.flag") { Remove-Item "$out\restart.flag" -Force; Start-Cinder }
  foreach ($f in "cindercore.log", "msglog.jsonl") {
    if (Test-Path "$cinder\$f") { Copy-Item "$cinder\$f" "$out\$f" -Force -ErrorAction SilentlyContinue }
  }
  $alive = [bool](Get-Process Discord -ErrorAction SilentlyContinue)
  "$(Get-Date -Format HH:mm:ss) alive=$alive" | Out-File "$out\online-progress.txt" -Append
}
