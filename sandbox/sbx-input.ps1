# Mouse input into the online sandbox window, for repeatable UI tests.
#   sbx-input.ps1 click:700,17 rclick:900,650 scroll:950,500,-20 key:34,5 wait:500
# type:<ascii text> types text into the focused field.
# key:<virtual-key code>,<times> (34 = PageDown, 27 = Esc). chord:<vk>,<vk>,... presses keys together. move:x,y hovers (menus want a hover before a click).
# Coordinates are relative to the Windows Sandbox window (as in screenshots taken with
# PrintWindow); scroll counts are wheel notches (negative = down). The title bar is clicked
# first to give the sandbox focus; the real cursor and foreground window are restored after.
param([Parameter(ValueFromRemainingArguments = $true)][string[]]$Actions)
Add-Type @"
using System;
using System.Runtime.InteropServices;
public static class SbxIn {
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X, Y; }
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT p);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint f, uint x, uint y, int d, UIntPtr e);
  [DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint f, UIntPtr e);
  public static void Key(int vk, int times) {
    for (int i = 0; i < times; i++) {
      keybd_event((byte)vk, 0, 0, UIntPtr.Zero); System.Threading.Thread.Sleep(30);
      keybd_event((byte)vk, 0, 2, UIntPtr.Zero); System.Threading.Thread.Sleep(60);
    }
  }
  public static void Chord(int[] vks) {   // press all, release in reverse
    foreach (int vk in vks) { keybd_event((byte)vk, 0, 0, UIntPtr.Zero); System.Threading.Thread.Sleep(30); }
    System.Threading.Thread.Sleep(60);
    for (int i = vks.Length - 1; i >= 0; i--) { keybd_event((byte)vks[i], 0, 2, UIntPtr.Zero); System.Threading.Thread.Sleep(30); }
  }
  [DllImport("user32.dll")] public static extern short VkKeyScan(char c);
  public static void Type(string text) {   // ASCII only: VkKeyScan + Shift
    foreach (char c in text) {
      short k = VkKeyScan(c);
      if (k == -1) continue;
      bool shift = (k & 0x100) != 0;
      if (shift) { keybd_event(0x10, 0, 0, UIntPtr.Zero); System.Threading.Thread.Sleep(10); }
      keybd_event((byte)(k & 0xFF), 0, 0, UIntPtr.Zero); System.Threading.Thread.Sleep(15);
      keybd_event((byte)(k & 0xFF), 0, 2, UIntPtr.Zero);
      if (shift) { System.Threading.Thread.Sleep(10); keybd_event(0x10, 0, 2, UIntPtr.Zero); }
      System.Threading.Thread.Sleep(25);
    }
  }
  public static void Button(int x, int y, uint down, uint up) {
    SetCursorPos(x, y); System.Threading.Thread.Sleep(60);
    mouse_event(down, 0, 0, 0, UIntPtr.Zero); System.Threading.Thread.Sleep(40);
    mouse_event(up, 0, 0, 0, UIntPtr.Zero);
  }
  public static void Wheel(int x, int y, int notches) {
    SetCursorPos(x, y); System.Threading.Thread.Sleep(60);
    int step = notches < 0 ? -120 : 120;
    for (int i = 0; i < Math.Abs(notches); i++) { mouse_event(0x800, 0, 0, step, UIntPtr.Zero); System.Threading.Thread.Sleep(15); }
  }
}
"@
$proc = Get-Process WindowsSandboxRemoteSession -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1
if (-not $proc) { Write-Error "Windows Sandbox window not found"; exit 1 }
$h = $proc.MainWindowHandle
$r = New-Object SbxIn+RECT; [void][SbxIn]::GetWindowRect($h, [ref]$r)
$prevWin = [SbxIn]::GetForegroundWindow()
$p = New-Object SbxIn+POINT; [void][SbxIn]::GetCursorPos([ref]$p)
[void][SbxIn]::SetForegroundWindow($h); Start-Sleep -Milliseconds 150
if ($Actions -notcontains 'nofocus') { [SbxIn]::Button($r.L + 700, $r.T + 17, 2, 4); Start-Sleep -Milliseconds 300 }   # 'nofocus': sandbox already focused (e.g. a menu is open)
$held = @()
try {
foreach ($a in $Actions) {
  $kind, $args_ = $a -split ':', 2
  # Keys go to whatever window is in front: never send them unless that is the sandbox (the
  # user may be typing on the host at the same time).
  if ($kind -in 'type', 'key', 'chord', 'keydown' -and [SbxIn]::GetForegroundWindow() -ne $h) {
    [void][SbxIn]::SetForegroundWindow($h); Start-Sleep -Milliseconds 200
    if ([SbxIn]::GetForegroundWindow() -ne $h) { Write-Error "sandbox is not the foreground window: '$a' not sent"; break }
  }
  if ($kind -eq 'type') { [SbxIn]::Type($args_); Start-Sleep -Milliseconds 250; continue }   # type:<ascii text>
  $n = @(); if ($args_) { $n = $args_ -split ',' | ForEach-Object { [int]$_ } }
  switch ($kind) {
    'click'  { [SbxIn]::Button($r.L + $n[0], $r.T + $n[1], 2, 4) }
    'rclick' { [SbxIn]::Button($r.L + $n[0], $r.T + $n[1], 8, 16) }
    'scroll' { [SbxIn]::Wheel($r.L + $n[0], $r.T + $n[1], $n[2]) }
    'wait'   { Start-Sleep -Milliseconds $n[0] }
    'move'   { [void][SbxIn]::SetCursorPos($r.L + $n[0], $r.T + $n[1]); Start-Sleep -Milliseconds 30; [void][SbxIn]::SetCursorPos($r.L + $n[0] + 1, $r.T + $n[1]) }
    'stay'   { }
    'nofocus' { }
    'chord'  { [SbxIn]::Chord([int[]]$n) }   # chord:17,16,121 = Ctrl+Shift+F10
    'key'    { [SbxIn]::Key($n[0], $(if ($n.Count -gt 1) { $n[1] } else { 1 })) }
    'keydown' { [SbxIn]::keybd_event([byte]$n[0], 0, 0, [UIntPtr]::Zero); $held += $n[0] }   # keydown:8 ... keyup:8 (released at the end anyway)
    'keyup'  { [SbxIn]::keybd_event([byte]$n[0], 0, 2, [UIntPtr]::Zero); $held = @($held | Where-Object { $_ -ne $n[0] }) }
    default  { Write-Error "unknown action $a" }
  }
  Start-Sleep -Milliseconds 250
}
} finally {
  foreach ($k in $held) { [SbxIn]::keybd_event([byte]$k, 0, 2, [UIntPtr]::Zero) }   # never leave a key down
}
if ($Actions -notcontains 'stay') {   # 'stay': leave the sandbox focused (a popup menu closes on focus loss)
  [void][SbxIn]::SetCursorPos($p.X, $p.Y)
  [void][SbxIn]::SetForegroundWindow($prevWin)
}
