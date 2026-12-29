# Tells how Windows sees the window of a program: how many there are, its size, and what each edge does.
# With -close it asks the window to close, as the taskbar does; -move "x,y,width,height" puts it there. For window.test.mjs and crash.test.mjs.
param([int]$id, [switch]$close, [string]$move)
Add-Type @'
using System; using System.Runtime.InteropServices;
public class Native {
  public struct Rect { public int l, t, r, b; }
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern int GetWindowLong(IntPtr h, int i);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out Rect r);
  [DllImport("user32.dll")] public static extern bool GetClientRect(IntPtr h, out Rect r);
  [DllImport("user32.dll")] public static extern bool IsZoomed(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr SendMessage(IntPtr h, int m, IntPtr w, IntPtr l);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr FindWindowEx(IntPtr parent, IntPtr after, string kind, string title);
  [DllImport("user32.dll")] public static extern int GetWindowThreadProcessId(IntPtr h, out int id);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, int m, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int w, int t, int flags);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  // WM_NCHITTEST: which part of a window is at this place
  public static int Hit(IntPtr h, int x, int y) { return (int)SendMessage(h, 0x84, IntPtr.Zero, (IntPtr)((y << 16) | (x & 0xffff))); }
}
'@
Add-Type -AssemblyName System.Windows.Forms
[void][Native]::SetProcessDPIAware()
# Not the main window of the process: that is only the topmost one, and the window library has a tiny one of its own.
$all = @(); $h = [IntPtr]::Zero; $of = 0
while (($h = [Native]::FindWindowEx([IntPtr]::Zero, $h, 'Tauri Window', 'Tonearm')) -ne [IntPtr]::Zero) { [void][Native]::GetWindowThreadProcessId($h, [ref]$of); if ($of -eq $id -and [Native]::IsWindowVisible($h)) { $all += $h } }
$h = $all[0]
if ($close) { [void][Native]::PostMessage($h, 0x10, [IntPtr]::Zero, [IntPtr]::Zero); exit }
# 0x14: neither above the others nor active
if ($move) { $m = [int[]]($move -split ','); [void][Native]::SetWindowPos($h, [IntPtr]::Zero, $m[0], $m[1], $m[2], $m[3], 0x14) }
$r = New-Object Native+Rect; [void][Native]::GetWindowRect($h, [ref]$r)
$c = New-Object Native+Rect; [void][Native]::GetClientRect($h, [ref]$c)
$style = [Native]::GetWindowLong($h, -16); $x = [int](($r.l + $r.r) / 2); $y = [int](($r.t + $r.b) / 2)
$area = [System.Windows.Forms.Screen]::FromHandle($h).WorkingArea
@{
  place = @($r.l, $r.t, ($r.r - $r.l), ($r.b - $r.t)); front = [Native]::GetForegroundWindow() -eq $h
  count = $all.Count; height = $r.b - $r.t; inside = @($c.r, $c.b); area = @($area.Width, $area.Height); large = [Native]::IsZoomed($h)
  canSize = [bool]($style -band 0x40000); canMaximise = [bool]($style -band 0x10000); canMinimise = [bool]($style -band 0x20000)
  left = [Native]::Hit($h, $r.l + 2, $y); right = [Native]::Hit($h, $r.r - 3, $y); top = [Native]::Hit($h, $x, $r.t + 2); bottom = [Native]::Hit($h, $x, $r.b - 3); corner = [Native]::Hit($h, $r.r - 3, $r.b - 3)
} | ConvertTo-Json -Compress
