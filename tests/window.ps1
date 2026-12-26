# Tells how Windows sees the window of a program: its size, and what each edge does. For window.test.mjs.
param([int]$id)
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
  // WM_NCHITTEST: which part of a window is at this place
  public static int Hit(IntPtr h, int x, int y) { return (int)SendMessage(h, 0x84, IntPtr.Zero, (IntPtr)((y << 16) | (x & 0xffff))); }
}
'@
Add-Type -AssemblyName System.Windows.Forms
[void][Native]::SetProcessDPIAware()
$h = (Get-Process -Id $id).MainWindowHandle
$r = New-Object Native+Rect; [void][Native]::GetWindowRect($h, [ref]$r)
$c = New-Object Native+Rect; [void][Native]::GetClientRect($h, [ref]$c)
$style = [Native]::GetWindowLong($h, -16); $x = [int](($r.l + $r.r) / 2); $y = [int](($r.t + $r.b) / 2)
$area = [System.Windows.Forms.Screen]::FromHandle($h).WorkingArea
@{
  height = $r.b - $r.t; inside = @($c.r, $c.b); area = @($area.Width, $area.Height); large = [Native]::IsZoomed($h)
  canSize = [bool]($style -band 0x40000); canMaximise = [bool]($style -band 0x10000); canMinimise = [bool]($style -band 0x20000)
  left = [Native]::Hit($h, $r.l + 2, $y); right = [Native]::Hit($h, $r.r - 3, $y); top = [Native]::Hit($h, $x, $r.t + 2); bottom = [Native]::Hit($h, $x, $r.b - 3); corner = [Native]::Hit($h, $r.r - 3, $r.b - 3)
} | ConvertTo-Json -Compress
