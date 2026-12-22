# The keyboard and the screen of the sandbox, for desk.mjs: one JSON order per line on stdin, one answer per line.
$ErrorActionPreference = 'Stop'
if ($env:USERNAME -ne 'WDAGUtilityAccount') { throw 'refused: this is not the Windows Sandbox' }
[Console]::InputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
Add-Type @"
using System;
using System.Runtime.InteropServices;
public static class Desk {
  // KEYBDINPUT inside INPUT, as 64-bit Windows lays it out (the union is as big as MOUSEINPUT)
  [StructLayout(LayoutKind.Explicit, Size = 40)] struct INPUT {
    [FieldOffset(0)] public uint type; [FieldOffset(8)] public ushort vk; [FieldOffset(10)] public ushort scan;
    [FieldOffset(12)] public uint flags; [FieldOffset(16)] public uint time; [FieldOffset(24)] public IntPtr extra;
  }
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }
  [DllImport("user32.dll")] static extern uint SendInput(uint n, INPUT[] i, int size);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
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
}
"@
function Front([int]$Id) {
    $h = (Get-Process -Id $Id).MainWindowHandle
    if ($h -eq [IntPtr]::Zero) { throw 'the client has no window' }
    foreach ($i in 1..20) { if ([Desk]::GetForegroundWindow() -eq $h) { return $h }; [void][Desk]::SetForegroundWindow($h); Start-Sleep -Milliseconds 100 }
    throw 'the client is not in front, so nothing was typed'
}
while ($null -ne ($line = [Console]::In.ReadLine())) {
    try {
        $o = $line | ConvertFrom-Json
        $h = Front $o.pid
        $answer = 'ok'
        switch ($o.do) {
            'keys' { [Desk]::Keys([uint16[]]$o.vks) }
            'type' { [Desk]::Text($o.text) }
            'close' { [void](Get-Process -Id $o.pid).CloseMainWindow() }
            'shot' {
                $r = New-Object Desk+RECT; [void][Desk]::GetWindowRect($h, [ref]$r)
                $w = $r.R - $r.L; $t = $r.B - $r.T; $x = $r.L; $y = $r.T
                # the channel list: right of the servers, above the user panel, below the title bar
                if ($o.part -eq 'channels') { $x += 80; $w = 220; $y += 90; $t -= 260 }
                $bmp = New-Object Drawing.Bitmap $w, $t
                $g = [Drawing.Graphics]::FromImage($bmp); $g.CopyFromScreen($x, $y, 0, 0, $bmp.Size)
                $bmp.Save($o.file); $g.Dispose(); $bmp.Dispose()
            }
            default { throw "no such order: $($o.do)" }
        }
    } catch { $answer = 'error ' + ($_.Exception.Message -replace '\s+', ' ') }
    [Console]::Out.WriteLine($answer)
}
