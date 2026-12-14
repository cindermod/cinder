# Online test: copy the patched build, launch it, mirror Cinder logs to C:\out every 5 s.
$out = "C:\out"; $app = "$env:USERPROFILE\phx"
Copy-Item C:\phx $app -Recurse
Start-Process "$app\Discord.exe"
"launched $(Get-Date -Format o)" | Out-File "$out\online-progress.txt"
$cinder = "$env:LOCALAPPDATA\Cinder"
while ($true) {
  Start-Sleep 5
  foreach ($f in "vpcore.log", "msglog.jsonl") {
    if (Test-Path "$cinder\$f") { Copy-Item "$cinder\$f" "$out\$f" -Force -ErrorAction SilentlyContinue }
  }
  $alive = [bool](Get-Process Discord -ErrorAction SilentlyContinue)
  "$(Get-Date -Format HH:mm:ss) alive=$alive" | Out-File "$out\online-progress.txt" -Append
}
