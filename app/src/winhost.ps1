# Long-lived helper host. Node writes one command per line on stdin; results come back as "id|text".
$ErrorActionPreference = 'Stop'
# UTF-8 both ways, otherwise diacritics (e.g. accented letters in a song title) arrive in Node as "?".
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false
[Console]::InputEncoding = New-Object System.Text.UTF8Encoding $false
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
namespace Deck {
  [ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")] class MMDeviceEnumeratorCo {}

  [Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IMMDeviceEnumerator {
    int EnumAudioEndpoints(int dataFlow, int stateMask, out IMMDeviceCollection devices);
    int GetDefaultAudioEndpoint(int dataFlow, int role, out IMMDevice endpoint);
  }
  [Guid("0BD7A1BE-7A1A-44DB-8397-CC5392387B5E"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IMMDeviceCollection { int GetCount(out int n); int Item(int i, out IMMDevice d); }
  [Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IMMDevice {
    int Activate(ref Guid iid, int clsCtx, IntPtr p, [MarshalAs(UnmanagedType.IUnknown)] out object o);
    int OpenPropertyStore(int access, out IPropertyStore store);
  }
  [StructLayout(LayoutKind.Sequential)] struct PROPERTYKEY { public Guid fmtid; public int pid; }
  [StructLayout(LayoutKind.Explicit)] struct PROPVARIANT {
    [FieldOffset(0)] public short vt; [FieldOffset(8)] public IntPtr p; [FieldOffset(16)] public IntPtr p2;
  }
  [Guid("886d8eeb-8cf2-4446-8d02-cdba1dbdcf99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IPropertyStore { int GetCount(out int c); int GetAt(int i, out PROPERTYKEY k); int GetValue(ref PROPERTYKEY k, out PROPVARIANT v); }
  [Guid("5CDF2C82-841E-4546-9722-0CF74078229A"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IAudioEndpointVolume {
    int f1(); int f2(); int f3(); int f4(); int f5(); int f6(); int f7(); int f8(); int f9(); int f10(); int f11();
    int SetMute([MarshalAs(UnmanagedType.Bool)] bool mute, ref Guid ctx);
    int GetMute([MarshalAs(UnmanagedType.Bool)] out bool mute);
  }

  public static class Mic {
    static string Name(IMMDevice d) {
      IPropertyStore ps; d.OpenPropertyStore(0, out ps);
      var key = new PROPERTYKEY { fmtid = new Guid("a45c254e-df1c-4efd-8020-67d146a850e0"), pid = 14 };
      PROPVARIANT v; ps.GetValue(ref key, out v);
      return v.vt == 31 ? Marshal.PtrToStringUni(v.p) : "";
    }
    static IAudioEndpointVolume Find(string match, out string name) {
      var en = (IMMDeviceEnumerator)new MMDeviceEnumeratorCo();
      IMMDevice dev = null; name = "";
      if (!string.IsNullOrEmpty(match)) {
        IMMDeviceCollection col; en.EnumAudioEndpoints(1, 1, out col); // capture, active
        int n; col.GetCount(out n);
        for (int i = 0; i < n; i++) {
          IMMDevice d; col.Item(i, out d);
          string nm = Name(d);
          if (nm.IndexOf(match, StringComparison.OrdinalIgnoreCase) >= 0) { dev = d; name = nm; break; }
        }
      }
      if (dev == null) { en.GetDefaultAudioEndpoint(1, 2, out dev); name = Name(dev); } // default communications mic
      var iid = typeof(IAudioEndpointVolume).GUID; object o;
      dev.Activate(ref iid, 23, IntPtr.Zero, out o);
      return (IAudioEndpointVolume)o;
    }
    static string State(IAudioEndpointVolume v, string name) { bool m; v.GetMute(out m); return (m ? "muted" : "live") + "|" + name; }
    public static string Get(string match) { string n; var v = Find(match, out n); return State(v, n); }
    public static string Toggle(string match) {
      string n; var v = Find(match, out n); bool m; v.GetMute(out m);
      var g = Guid.Empty; v.SetMute(!m, ref g); return State(v, n);
    }
    public static string Set(string match, bool mute) {
      string n; var v = Find(match, out n);
      var g = Guid.Empty; v.SetMute(mute, ref g); return State(v, n);
    }
  }

  // Listens to a headset's HID reports for its hardware mute button.
  // A report starting with `prefix` carries the mute state in byte `index` (1 = muted, 0 = live).
  public static class Headset {
    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern Microsoft.Win32.SafeHandles.SafeFileHandle CreateFile(string name, uint access, uint share, IntPtr sec, uint disp, uint flags, IntPtr tmpl);
    public static volatile int State = -1;   // -1 unknown, 0 live, 1 muted
    public static volatile int Changes = 0;
    static int active = 0;
    public static int Active { get { return active; } }
    public static bool Listen(string path, byte[] prefix, int index) {
      var h = CreateFile(path, 0x80000000, 3, IntPtr.Zero, 3, 0, IntPtr.Zero);
      if (h.IsInvalid) return false;
      System.Threading.Interlocked.Increment(ref active);
      var t = new System.Threading.Thread(() => {
        try {
          using (var fs = new System.IO.FileStream(h, System.IO.FileAccess.Read, 1, false)) {
            var buf = new byte[1024];
            while (true) {
              int n = fs.Read(buf, 0, buf.Length);
              if (n <= 0) break;
              if (n <= index) continue;
              bool match = true;
              for (int i = 0; i < prefix.Length; i++) if (buf[i] != prefix[i]) { match = false; break; }
              if (match && buf[index] <= 1) { State = buf[index]; Changes++; }
            }
          }
        } catch { }
        finally { System.Threading.Interlocked.Decrement(ref active); }
      });
      t.IsBackground = true; t.Start();
      return true;
    }
  }

  public static class Keys {
    [DllImport("user32.dll")] static extern void keybd_event(byte b, byte s, uint f, UIntPtr e);
    public static void Press(byte vk) { keybd_event(vk, 0, 1, UIntPtr.Zero); keybd_event(vk, 0, 3, UIntPtr.Zero); }
    // Navigation, Windows and media keys need the "extended key" flag.
    static uint Ext(byte vk) { return ((vk >= 0x21 && vk <= 0x2E) || vk == 0x5B || vk == 0x5C || (vk >= 0xAD && vk <= 0xB3)) ? 1u : 0u; }
    // Hotkey: all keys down in order, then up in reverse order (e.g. ctrl, shift, M).
    public static void Combo(string csv) {
      var parts = csv.Split(',');
      var vks = new byte[parts.Length];
      for (int i = 0; i < parts.Length; i++) vks[i] = byte.Parse(parts[i]);
      foreach (var vk in vks) keybd_event(vk, 0, Ext(vk), UIntPtr.Zero);
      for (int i = vks.Length - 1; i >= 0; i--) keybd_event(vks[i], 0, Ext(vks[i]) | 2u, UIntPtr.Zero);
    }
  }

  // Milliseconds since the last keyboard/mouse input in this session (grows while the PC is locked).
  public static class Idle {
    [StructLayout(LayoutKind.Sequential)] struct LASTINPUTINFO { public uint cbSize; public uint dwTime; }
    [DllImport("user32.dll")] static extern bool GetLastInputInfo(ref LASTINPUTINFO li);
    public static long Ms() {
      var li = new LASTINPUTINFO(); li.cbSize = (uint)Marshal.SizeOf(li);
      if (!GetLastInputInfo(ref li)) return -1;
      return unchecked((uint)Environment.TickCount - li.dwTime);
    }
  }

  // Network sampler: runs on its own thread only while someone asks for it (stops after 30 s).
  public static class NetMon {
    static readonly object gate = new object();
    static string last = "{}";
    static long lastAsk = 0;
    static bool running = false;
    public static string PingHost = "1.1.1.1";

    public static string Get() {
      lock (gate) {
        lastAsk = Environment.TickCount;
        if (!running) { running = true; var t = new System.Threading.Thread(Loop); t.IsBackground = true; t.Start(); }
        return last;
      }
    }

    static System.Net.NetworkInformation.NetworkInterface Primary(out string gw) {
      gw = null;
      foreach (var ni in System.Net.NetworkInformation.NetworkInterface.GetAllNetworkInterfaces()) {
        if (ni.OperationalStatus != System.Net.NetworkInformation.OperationalStatus.Up) continue;
        if (ni.NetworkInterfaceType == System.Net.NetworkInformation.NetworkInterfaceType.Loopback) continue;
        if (System.Text.RegularExpressions.Regex.IsMatch(ni.Description, "Remote NDIS|RNDIS|VMware|Virtual|Hyper-V|Bluetooth", System.Text.RegularExpressions.RegexOptions.IgnoreCase)) continue;
        foreach (var g in ni.GetIPProperties().GatewayAddresses) {
          if (g.Address.AddressFamily == System.Net.Sockets.AddressFamily.InterNetwork && !g.Address.Equals(System.Net.IPAddress.Any)) { gw = g.Address.ToString(); return ni; }
        }
      }
      return null;
    }

    static long PingMs(string host) {
      if (string.IsNullOrEmpty(host)) return -1;
      try { using (var p = new System.Net.NetworkInformation.Ping()) { var r = p.Send(host, 1000); return r.Status == System.Net.NetworkInformation.IPStatus.Success ? r.RoundtripTime : -1; } }
      catch { return -1; }
    }

    static string Esc(string s) {
      var sb = new System.Text.StringBuilder();
      foreach (char c in s ?? "") { if (c == '"' || c == '\\') sb.Append('\\').Append(c); else if (c < 32) sb.Append(' '); else sb.Append(c); }
      return sb.ToString();
    }

    static void Loop() {
      long prevRx = -1, prevTx = -1, prevT = 0; int tick = 0; string apps = "{\"total\":0,\"list\":[]}";
      while (true) {
        lock (gate) { if (Environment.TickCount - lastAsk > 30000) { running = false; last = "{}"; return; } }
        try {
          string gw; var ni = Primary(out gw);
          long rx = -1, tx = -1, now = Environment.TickCount; double down = -1, up = -1;
          if (ni != null) {
            var st = ni.GetIPStatistics(); rx = st.BytesReceived; tx = st.BytesSent;
            if (prevRx >= 0 && now > prevT) { double dt = (now - prevT) / 1000.0; down = Math.Max(0, (rx - prevRx) * 8 / dt); up = Math.Max(0, (tx - prevTx) * 8 / dt); }
            prevRx = rx; prevTx = tx; prevT = now;
          }
          long pNet = PingMs(PingHost), pGw = PingMs(gw);
          if (tick++ % 2 == 0) apps = Conn.TopApps(6);
          var json = string.Format(System.Globalization.CultureInfo.InvariantCulture,
            "{{\"adapter\":\"{0}\",\"speed\":{1},\"down\":{2},\"up\":{3},\"pingNet\":{4},\"pingGw\":{5},\"gw\":\"{6}\",\"host\":\"{7}\",\"apps\":{8},\"t\":{9}}}",
            Esc(ni != null ? ni.Name : ""), ni != null ? ni.Speed : 0, Math.Round(down), Math.Round(up), pNet, pGw, Esc(gw), Esc(PingHost), apps,
            (long)(DateTime.UtcNow - new DateTime(1970, 1, 1)).TotalMilliseconds);
          lock (gate) { last = json; }
        } catch { }
        System.Threading.Thread.Sleep(2000);
      }
    }
  }

  // Established TCP connections to internet addresses, counted per process (IPv4 + IPv6).
  public static class Conn {
    [DllImport("iphlpapi.dll")] static extern uint GetExtendedTcpTable(IntPtr table, ref int size, bool sort, int af, int cls, uint reserved);
    static readonly System.Collections.Generic.Dictionary<int, string> names = new System.Collections.Generic.Dictionary<int, string>();

    static bool PublicV4(uint a) { // a is in network byte order as read little-endian
      byte b1 = (byte)(a & 0xFF), b2 = (byte)((a >> 8) & 0xFF);
      if (b1 == 10 || b1 == 127 || b1 == 0) return false;
      if (b1 == 172 && b2 >= 16 && b2 <= 31) return false;
      if (b1 == 192 && b2 == 168) return false;
      if (b1 == 169 && b2 == 254) return false;
      if (b1 == 100 && b2 >= 64 && b2 <= 127) return false;
      return true;
    }
    static bool PublicV6(byte[] a) {
      bool zero = true; for (int i = 0; i < 15; i++) if (a[i] != 0) { zero = false; break; }
      if (zero) return false;                                  // :: and ::1
      if (a[0] == 0xFE && (a[1] & 0xC0) == 0x80) return false; // link-local
      if ((a[0] & 0xFE) == 0xFC) return false;                // unique local
      bool mapped = true; for (int i = 0; i < 10; i++) if (a[i] != 0) { mapped = false; break; }
      if (mapped && a[10] == 0xFF && a[11] == 0xFF) return PublicV4((uint)(a[12] | a[13] << 8 | a[14] << 16 | a[15] << 24));
      return true;
    }
    static void Read(int af, System.Collections.Generic.Dictionary<int, int> count) {
      int size = 0; GetExtendedTcpTable(IntPtr.Zero, ref size, false, af, 4, 0);
      IntPtr buf = Marshal.AllocHGlobal(size + 4096);
      try {
        size += 4096;
        if (GetExtendedTcpTable(buf, ref size, false, af, 4, 0) != 0) return;
        int n = Marshal.ReadInt32(buf);
        int rowSize = af == 2 ? 24 : 56;
        for (int i = 0; i < n; i++) {
          IntPtr r = IntPtr.Add(buf, 4 + i * rowSize);
          int state, pid; bool pub;
          if (af == 2) {
            state = Marshal.ReadInt32(r, 0); pub = PublicV4((uint)Marshal.ReadInt32(r, 12)); pid = Marshal.ReadInt32(r, 20);
          } else {
            var ra = new byte[16]; Marshal.Copy(IntPtr.Add(r, 24), ra, 0, 16);
            pub = PublicV6(ra); state = Marshal.ReadInt32(r, 48); pid = Marshal.ReadInt32(r, 52);
          }
          if (state != 5 || !pub) continue; // 5 = ESTABLISHED
          int c; count.TryGetValue(pid, out c); count[pid] = c + 1;
        }
      } finally { Marshal.FreeHGlobal(buf); }
    }
    static string Name(int pid) {
      string n;
      if (names.TryGetValue(pid, out n)) return n;
      try { n = pid == 4 ? "System" : System.Diagnostics.Process.GetProcessById(pid).ProcessName; } catch { n = "proces " + pid; }
      names[pid] = n; return n;
    }
    public static string TopApps(int max) {
      var count = new System.Collections.Generic.Dictionary<int, int>();
      try { Read(2, count); Read(23, count); } catch { }
      var byName = new System.Collections.Generic.Dictionary<string, int>();
      foreach (var kv in count) { string nm = Name(kv.Key); int c; byName.TryGetValue(nm, out c); byName[nm] = c + kv.Value; }
      var list = new System.Collections.Generic.List<System.Collections.Generic.KeyValuePair<string, int>>(byName);
      list.Sort((a, b) => b.Value.CompareTo(a.Value));
      var sb = new System.Text.StringBuilder("[");
      for (int i = 0; i < list.Count && i < max; i++) {
        if (i > 0) sb.Append(',');
        sb.Append("{\"name\":\"").Append(list[i].Key.Replace("\\", "\\\\").Replace("\"", "\\\"")).Append("\",\"n\":").Append(list[i].Value).Append('}');
      }
      sb.Append(']');
      int total = 0; foreach (var kv in list) total += kv.Value;
      if (names.Count > 500) names.Clear(); // PIDs get reused; keep the cache small
      return "{\"total\":" + total + ",\"list\":" + sb.ToString() + "}";
    }
  }
}
'@

# --- Now playing (Windows media session: Tidal, Spotify, browsers...) via WinRT ---
$script:media = $null
try {
  Add-Type -AssemblyName System.Runtime.WindowsRuntime
  $script:asTask = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' } | Select-Object -First 1
  $null = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager, Windows.Media.Control, ContentType = WindowsRuntime]
  $null = [Windows.Storage.Streams.IRandomAccessStreamWithContentType, Windows.Storage.Streams, ContentType = WindowsRuntime]
  $script:media = @{ mgr = $null; key = ''; art = $null; artType = '' }
} catch { $script:media = $null }

# --- Data used per app today (Windows network usage statistics, updated about once a minute) ---
function Get-AppUsage([int]$max = 6) {
  if (-not $script:media) { return '[]' }
  if (-not $script:netInfo) {
    $null = [Windows.Networking.Connectivity.NetworkInformation, Windows.Networking.Connectivity, ContentType = WindowsRuntime]
    $script:netInfo = $true
  }
  $prof = [Windows.Networking.Connectivity.NetworkInformation]::GetInternetConnectionProfile()
  if (-not $prof) { return '[]' }
  $states = New-Object Windows.Networking.Connectivity.NetworkUsageStates
  $list = Wait-WinRT ($prof.GetAttributedNetworkUsageAsync([DateTimeOffset]::new([DateTime]::Today), [DateTimeOffset]::Now, $states)) `
    ([System.Collections.Generic.IReadOnlyList[Windows.Networking.Connectivity.AttributedNetworkUsage]])
  $by = @{}
  foreach ($u in $list) {
    $id = "$($u.AttributionId)"
    # exe path -> file name; Store package "OpenAI.Codex_2p2nq..." -> "Codex"; empty -> Windows itself
    $name = if (-not $id) { 'Windows' } elseif ($id -match '\\') { [IO.Path]::GetFileNameWithoutExtension($id) } else { ($id -split '_')[0].Split('.')[-1] }
    $name = $name -replace '(?i)-win64-shipping$', '' -replace '(?i)(?<=.)client$', ''   # FortniteClient-Win64-Shipping -> Fortnite
    if ($name.Length -gt 0) { $name = $name.Substring(0, 1).ToUpper() + $name.Substring(1) }
    $k = $name.ToLower()
    if (-not $by[$k]) { $by[$k] = [ordered]@{ name = $name; down = [long]0; up = [long]0 } }
    $by[$k].down += [long]$u.BytesReceived; $by[$k].up += [long]$u.BytesSent
  }
  $top = @($by.Values | Sort-Object { $_.down + $_.up } -Descending | Select-Object -First $max)
  if (-not $top.Count) { return '[]' }
  ConvertTo-Json -Compress -InputObject $top
}

function Wait-WinRT($op, [type]$type) {
  $task = $script:asTask.MakeGenericMethod($type).Invoke($null, @($op))
  if (-not $task.Wait(3000)) { throw 'timeout' }
  $task.Result
}

# $apps: comma-separated parts of app ids to show (e.g. "TIDAL"); empty = whatever Windows shows.
function Get-NowPlaying([string]$apps) {
  if (-not $script:media) { return '{"ok":false}' }
  if (-not $script:media.mgr) {
    $script:media.mgr = Wait-WinRT ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]::RequestAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager])
  }
  $want = @($apps -split ',' | ForEach-Object { $_.Trim() } | Where-Object { $_ })
  if ($want.Count) {
    $s = $script:media.mgr.GetSessions() | Where-Object { $id = $_.SourceAppUserModelId; $want | Where-Object { $id -like "*$_*" } } | Select-Object -First 1
  } else { $s = $script:media.mgr.GetCurrentSession() }
  if (-not $s) { return '{"ok":true,"none":true}' }
  $p = Wait-WinRT ($s.TryGetMediaPropertiesAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties])
  $info = $s.GetPlaybackInfo()
  $tl = $s.GetTimelineProperties()
  $playing = "$($info.PlaybackStatus)" -eq 'Playing'
  $pos = $tl.Position.TotalSeconds
  if ($playing -and $tl.LastUpdatedTime.Year -gt 2000) { $pos += ([DateTimeOffset]::Now - $tl.LastUpdatedTime).TotalSeconds }
  $dur = ($tl.EndTime - $tl.StartTime).TotalSeconds
  $key = "$($p.Title)|$($p.Artist)|$($p.AlbumTitle)"
  if ($key -ne $script:media.key) { $script:media.key = $key; $script:media.art = $null; $script:media.artType = ''; $script:media.tries = 0 }
  # Apps often publish the cover a moment after the title, so retry a few times.
  if (-not $script:media.art -and $p.Thumbnail -and $script:media.tries -lt 5) {
    $script:media.tries++
    try {
      $st = Wait-WinRT ($p.Thumbnail.OpenReadAsync()) ([Windows.Storage.Streams.IRandomAccessStreamWithContentType])
      # The stream arrives as an untyped COM object: call AsStreamForRead through reflection.
      $toStream = [System.IO.WindowsRuntimeStreamExtensions].GetMethod('AsStreamForRead', [type[]]@([Windows.Storage.Streams.IInputStream]))
      $net = $toStream.Invoke($null, @($st))
      $ms = New-Object System.IO.MemoryStream
      $net.CopyTo($ms); $net.Dispose()
      $b = $ms.ToArray()
      if ($b.Length -gt 8 -and $b.Length -lt 4MB) {
        $script:media.artType = if ($b[0] -eq 0x89 -and $b[1] -eq 0x50) { 'image/png' } elseif ($b[0] -eq 0xFF -and $b[1] -eq 0xD8) { 'image/jpeg' }
          elseif ($b[0] -eq 0x52 -and $b[8] -eq 0x57) { 'image/webp' } elseif ($b[0] -eq 0x47) { 'image/gif' } else { 'image/png' }
        $script:media.art = [Convert]::ToBase64String($b)
      }
    } catch { }
  }
  [ordered]@{
    ok = $true; app = $s.SourceAppUserModelId; title = $p.Title; artist = $p.Artist; album = $p.AlbumTitle
    playing = $playing; status = "$($info.PlaybackStatus)"; pos = [math]::Round([math]::Max(0, $pos), 1); dur = [math]::Round([math]::Max(0, $dur), 1)
    art = [bool]$script:media.art; key = $key
  } | ConvertTo-Json -Compress
}

[Console]::Out.WriteLine('ready|')
while ($true) {
  $line = [Console]::In.ReadLine()
  if ($line -eq $null) { break }
  $parts = $line.Split("`t")
  $id = $parts[0]
  try {
    switch ($parts[1]) {
      'key'       { [Deck.Keys]::Press([byte]$parts[2]); $out = 'ok' }
      'combo'     { [Deck.Keys]::Combo($parts[2]); $out = 'ok' }
      'mic-get'   { $out = [Deck.Mic]::Get($parts[2]) }
      'mic-toggle'{ $out = [Deck.Mic]::Toggle($parts[2]) }
      'mic-set'   { $out = [Deck.Mic]::Set($parts[2], $parts[3] -eq '1') }
      'hs-get'    { $out = [string][Deck.Headset]::State }
      'hs-ensure' {
        # args: VID PID prefixHex index  (e.g. 03F0 06BE 0D02030003 5)
        if ([Deck.Headset]::Active -eq 0) {
          $prefix = [byte[]]($parts[4] -split '(..)' -ne '' | ForEach-Object { [Convert]::ToByte($_, 16) })
          $guid = '{4d1e55b2-f16f-11cf-88cb-001111000030}'
          Get-PnpDevice -PresentOnly -Class HIDClass -ErrorAction SilentlyContinue |
            Where-Object { $_.InstanceId -match "VID_$($parts[2])&PID_$($parts[3])" } | ForEach-Object {
              $path = '\\?\' + ($_.InstanceId -replace '\\', '#') + '#' + $guid
              [void][Deck.Headset]::Listen($path, $prefix, [int]$parts[5])
            }
        }
        $out = [string][Deck.Headset]::Active
      }
      'idle'      { $out = [string][Deck.Idle]::Ms() }
      'net-get'   { if ($parts[2]) { [Deck.NetMon]::PingHost = $parts[2] }; $out = [Deck.NetMon]::Get() }
      'media'     { $out = Get-NowPlaying $parts[2] }
      'net-apps'  { $out = Get-AppUsage }
      'media-art' { $out = if ($script:media -and $script:media.art) { $script:media.artType + '|' + $script:media.art } else { '' } }
      default     { $out = 'error|unknown command' }
    }
  } catch { $out = 'error|' + $_.Exception.Message.Replace("`n", ' ') }
  [Console]::Out.WriteLine("$id|$out")
  [Console]::Out.Flush()
}
