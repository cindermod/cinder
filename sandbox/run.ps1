# Runs inside Windows Sandbox (networking disabled). Launches the patched Phoenix copy,
# grabs screenshots, process list, network state and logs, writes them to C:\out.
$ErrorActionPreference = "Continue"
$out = "C:\out"
"start $(Get-Date -Format o)" | Out-File "$out\progress.txt"
Get-NetAdapter -ErrorAction SilentlyContinue | Format-Table -AutoSize | Out-String | Out-File "$out\net-adapters.txt"
Test-NetConnection discord.com -Port 443 -WarningAction SilentlyContinue | Out-String | Out-File "$out\net-test.txt"
$app = "$env:USERPROFILE\phx"
Copy-Item C:\phx $app -Recurse
"copied" | Out-File "$out\progress.txt" -Append
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
function Save-Shot($name) {
  $b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
  $bmp = New-Object System.Drawing.Bitmap $b.Width, $b.Height
  $g = [System.Drawing.Graphics]::FromImage($bmp); $g.CopyFromScreen($b.Location, [System.Drawing.Point]::Empty, $b.Size)
  $bmp.Save("$out\$name.png"); $g.Dispose(); $bmp.Dispose()
}
$p = Start-Process "$app\Discord.exe" -PassThru -RedirectStandardOutput "$out\stdout.txt" -RedirectStandardError "$out\stderr.txt"
"launched pid $($p.Id)" | Out-File "$out\progress.txt" -Append
foreach ($t in 10, 30, 60, 90) {
  Start-Sleep -Seconds ($t - $(if ($t -eq 10) {0} else {$last}))
  $last = $t
  Save-Shot "shot-$t"
  Get-Process | Where-Object { $_.Path -like "$app*" -or $_.Name -like "msedgewebview2*" } | Select-Object Id, Name, Path, StartTime | Format-Table -AutoSize | Out-String -Width 300 | Out-File "$out\procs-$t.txt"
  "t=$t alive=$(-not $p.HasExited)" | Out-File "$out\progress.txt" -Append
}
Get-NetTCPConnection -ErrorAction SilentlyContinue | Out-String -Width 300 | Out-File "$out\tcp.txt"
$dirs = @($env:APPDATA, $env:LOCALAPPDATA, $app)
foreach ($d in $dirs) {
  Get-ChildItem $d -Recurse -Force -ErrorAction SilentlyContinue -Include *.log, *.log.gz, *.zst |
    Where-Object { $_.FullName -notlike "*\Microsoft\*" } |
    ForEach-Object { $dest = "$out\logs\" + ($_.FullName -replace '[:\\]', '_'); New-Item -ItemType Directory -Force "$out\logs" | Out-Null; Copy-Item $_.FullName $dest }
}
Get-ChildItem $env:APPDATA, $env:LOCALAPPDATA -Directory -ErrorAction SilentlyContinue | Select-Object FullName, LastWriteTime | Out-String -Width 300 | Out-File "$out\appdata-dirs.txt"
"exit code: $(if ($p.HasExited) { $p.ExitCode } else { 'still running' })" | Out-File "$out\progress.txt" -Append
"done $(Get-Date -Format o)" | Out-File "$out\done.txt"
