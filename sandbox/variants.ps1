# Only inside the Windows Sandbox: this deletes folders in the user's profile.
if ($env:USERNAME -ne 'WDAGUtilityAccount') { "This runs in the Windows Sandbox only (see the .wsb files)."; exit 2 }
$out = "C:\out"; $app = "$env:USERPROFILE\phx"
Copy-Item C:\phx $app -Recurse
foreach ($v in "A_patched","B_nocert","C_section","D_full") {
  Copy-Item "C:\variants\$v.exe" "$app\Discord.exe" -Force
  Remove-Item -Recurse -Force "$env:LOCALAPPDATA\DiscordPhoenix" -ErrorAction SilentlyContinue
  $p = Start-Process "$app\Discord.exe" -PassThru; $h = $p.Handle
  $exited = $p.WaitForExit(20000)
  $code = if ($exited) { '0x{0:X8}' -f $p.ExitCode } else { "running" }
  $log = Test-Path "$env:LOCALAPPDATA\DiscordPhoenix\logs\libdiscord.log"
  $vp = Test-Path "$env:LOCALAPPDATA\VencordPhoenix\vpcore.log"
  "$v exited=$exited code=$code phoenixlog=$log vplog=$vp" | Out-File "$out\variants.txt" -Append
  Get-Process Discord* -ErrorAction SilentlyContinue | Stop-Process -Force; Start-Sleep 2
}
Get-WinEvent -LogName Application -MaxEvents 30 -ErrorAction SilentlyContinue | Where-Object { $_.ProviderName -match "Application Error|Windows Error" } | Format-List TimeCreated, Message | Out-String -Width 300 | Out-File "$out\app-errors.txt"
if (Test-Path "$env:LOCALAPPDATA\VencordPhoenix\vpcore.log") { Copy-Item "$env:LOCALAPPDATA\VencordPhoenix\vpcore.log" $out }
"done" | Out-File "$out\done.txt"
