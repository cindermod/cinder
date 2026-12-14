# Opens the #cinder test channel in the online sandbox after a reload (Phoenix lands on Friends).
# Clicks inside the Windows Sandbox window: its title bar (focus), the server icon, then the channel.
# Coordinates are relative to the sandbox window at its default size; pass -Dry to only print them.
# The real cursor is moved for the clicks and put back afterwards.
param([switch]$Dry, [int]$ServerX = 164, [int]$ServerY = 140, [int]$ChannelX = 290, [int]$ChannelY = 727)
Add-Type @"
using System;
using System.Runtime.InteropServices;
public static class SbxInput {
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X, Y; }
  [DllImport("user32.dll")] public static extern IntPtr FindWindow(string c, string t);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT p);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint f, uint x, uint y, uint d, UIntPtr e);
  public static void Click(int x, int y) {
    SetCursorPos(x, y); System.Threading.Thread.Sleep(60);
    mouse_event(2, 0, 0, 0, UIntPtr.Zero); System.Threading.Thread.Sleep(40);
    mouse_event(4, 0, 0, 0, UIntPtr.Zero);
  }
}
"@
$proc = Get-Process WindowsSandboxRemoteSession -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1
$h = if ($proc) { $proc.MainWindowHandle } else { [IntPtr]::Zero }
if ($h -eq [IntPtr]::Zero) { Write-Error "Windows Sandbox window not found"; exit 1 }
$r = New-Object SbxInput+RECT; [void][SbxInput]::GetWindowRect($h, [ref]$r)
$sx = $r.L + $ServerX; $sy = $r.T + $ServerY; $cx = $r.L + $ChannelX; $cy = $r.T + $ChannelY
"window at $($r.L),$($r.T) -> server ($sx,$sy) channel ($cx,$cy)"
if ($Dry) { exit 0 }
$prevWin = [SbxInput]::GetForegroundWindow()
$p = New-Object SbxInput+POINT; [void][SbxInput]::GetCursorPos([ref]$p)
[void][SbxInput]::SetForegroundWindow($h); Start-Sleep -Milliseconds 150
[SbxInput]::Click($r.L + 700, $r.T + 17); Start-Sleep -Milliseconds 400   # focus the sandbox window first
[SbxInput]::Click($sx, $sy); Start-Sleep -Milliseconds 900
[SbxInput]::Click($cx, $cy); Start-Sleep -Milliseconds 100
[void][SbxInput]::SetCursorPos($p.X, $p.Y)
[void][SbxInput]::SetForegroundWindow($prevWin)
