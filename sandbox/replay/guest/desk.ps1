# The keyboard, the screen and the processes of the test machine, for desk.mjs: one JSON order per line on
# stdin, one answer per line: "ok <json>" or "error <text>".
$ErrorActionPreference = 'Stop'
$vm = $false
$marker = 'C:\ProgramData\cinder-test\disposable-vm.json'     # as in seal.mjs
if (Test-Path $marker) { $m = Get-Content -Raw $marker | ConvertFrom-Json; $vm = $m.purpose -eq 'cinder replay, disposable' -and $m.machine -eq $env:COMPUTERNAME }
if ($env:USERNAME -ne 'WDAGUtilityAccount' -and -not $vm) { throw 'refused: this is neither the Windows Sandbox nor the test VM' }
[Console]::InputEncoding = [Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
Add-Type @"
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
public static class Desk {
  // KEYBDINPUT inside INPUT, as 64-bit Windows lays it out (the union is as big as MOUSEINPUT)
  [StructLayout(LayoutKind.Explicit, Size = 40)] struct INPUT {
    [FieldOffset(0)] public uint type; [FieldOffset(8)] public ushort vk; [FieldOffset(10)] public ushort scan;
    [FieldOffset(12)] public uint flags; [FieldOffset(16)] public uint time; [FieldOffset(24)] public IntPtr extra;
  }
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }
  delegate bool Each(IntPtr h, IntPtr p);
  [DllImport("user32.dll")] static extern uint SendInput(uint n, INPUT[] i, int size);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] static extern bool EnumWindows(Each e, IntPtr p);
  [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr h, Each e, IntPtr p);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
  static string Title(IntPtr h) { var s = new StringBuilder(2048); GetWindowText(h, s, s.Capacity); return s.ToString(); }
  static void Send(ushort vk, ushort scan, uint flags) {
    var i = new INPUT[] { new INPUT { type = 1, vk = vk, scan = scan, flags = flags } };
    if (SendInput(1, i, Marshal.SizeOf(typeof(INPUT))) != 1) throw new Exception("SendInput was refused");
    System.Threading.Thread.Sleep(12);
  }
  public static void Keys(ushort[] vks) {   // together, let go in reverse
    foreach (ushort v in vks) Send(v, 0, 0);
    for (int i = vks.Length - 1; i >= 0; i--) Send(vks[i], 0, 2);
  }
  public static void Text(string s) { foreach (char c in s) { Send(0, c, 4); Send(0, c, 6); } }   // any character, whatever the keyboard layout
  // The visible windows of these processes: the title, then the texts in it, one string each
  public static string[] Windows(uint[] pids) {
    var found = new List<string>();
    EnumWindows((h, p) => {
      uint pid; GetWindowThreadProcessId(h, out pid);
      if (Array.IndexOf(pids, pid) >= 0 && IsWindowVisible(h) && Title(h) != "") {
        var all = new StringBuilder(Title(h));
        EnumChildWindows(h, (c, q) => { if (Title(c) != "") all.Append("\n" + Title(c)); return true; }, IntPtr.Zero);
        found.Add(all.ToString());
      }
      return true;
    }, IntPtr.Zero);
    return found.ToArray();
  }
  // Clicks the button with this text in a window of these processes
  public static bool Press(uint[] pids, string button) {
    bool done = false;
    EnumWindows((h, p) => {
      uint pid; GetWindowThreadProcessId(h, out pid);
      if (Array.IndexOf(pids, pid) >= 0 && IsWindowVisible(h))
        EnumChildWindows(h, (c, q) => { if (!done && Title(c).Replace("&", "") == button) { PostMessage(c, 0xF5, IntPtr.Zero, IntPtr.Zero); done = true; } return true; }, IntPtr.Zero);
      return true;
    }, IntPtr.Zero);
    return done;
  }
}
"@
$locks = @{}
function Discords { @(Get-Process -Name Discord -ErrorAction SilentlyContinue) }
function Cinders { [uint32[]]@(Get-Process -Name Cinder -ErrorAction SilentlyContinue | ForEach-Object Id) }
function Front {
    $p = Discords | Where-Object { $_.MainWindowHandle -ne [IntPtr]::Zero } | Select-Object -First 1
    if (-not $p) { throw 'the client has no window' }
    foreach ($i in 1..20) { if ([Desk]::GetForegroundWindow() -eq $p.MainWindowHandle) { return $p }; [void][Desk]::SetForegroundWindow($p.MainWindowHandle); Start-Sleep -Milliseconds 100 }
    throw 'the client is not in front, so nothing was typed'
}
function Save-Screen($File, $X, $Y, $W, $H) {
    $bmp = New-Object Drawing.Bitmap $W, $H
    $g = [Drawing.Graphics]::FromImage($bmp); $g.CopyFromScreen($X, $Y, 0, 0, $bmp.Size)
    $bmp.Save($File); $g.Dispose(); $bmp.Dispose()
}
while ($null -ne ($line = [Console]::In.ReadLine())) {
    try {
        $o = $line | ConvertFrom-Json
        $value = $null
        switch ($o.do) {
            'keys' { [void](Front); [Desk]::Keys([uint16[]]$o.vks) }
            'type' { [void](Front); [Desk]::Text($o.text) }
            'close' { [void](Front).CloseMainWindow() }
            'shot' {
                $r = New-Object Desk+RECT; [void][Desk]::GetWindowRect((Front).MainWindowHandle, [ref]$r)
                $x = $r.L; $y = $r.T; $w = $r.R - $r.L; $h = $r.B - $r.T
                # the channel list: right of the servers, above the user panel, below the title bar
                if ($o.part -eq 'channels') { $x += 80; $w = 220; $y += 90; $h -= 260 }
                Save-Screen $o.file $x $y $w $h
            }
            'screen' { $b = [Windows.Forms.Screen]::PrimaryScreen.Bounds; Save-Screen $o.file $b.X $b.Y $b.Width $b.Height }
            'files' { $l = New-Object Collections.Specialized.StringCollection; [void]$l.Add($o.file); [Windows.Forms.Clipboard]::SetFileDropList($l) }
            # Every running Discord, and whether Cinder is in it
            'discords' { $value = @(Discords | ForEach-Object { @{ pid = $_.Id; path = $_.Path; window = $_.MainWindowHandle -ne [IntPtr]::Zero
                cinder = @($_.Modules | Where-Object ModuleName -in 'cindercore.dll', 'vpcore.dll').Count -gt 0 } }) }
            'kill' { Discords | Stop-Process -Force }
            'windows' { $value = @([Desk]::Windows((Cinders))) }
            'press' { if (-not [Desk]::Press((Cinders), $o.button)) { throw "no button '$($o.button)'" } }
            'launchers' { $value = @(Cinders).Count }
            # Holds a file so that nobody else can open it, until 'unlock'
            'lock' { $locks[$o.file] = [IO.File]::Open($o.file, 'OpenOrCreate', 'Read', 'None') }
            'unlock' { $locks[$o.file].Close(); $locks.Remove($o.file) }
            default { throw "no such order: $($o.do)" }
        }
        $answer = 'ok ' + (ConvertTo-Json -InputObject $value -Compress -Depth 4)
    } catch { $answer = 'error ' + ($_.Exception.Message -replace '\s+', ' ') }
    [Console]::Out.WriteLine($answer)
}
