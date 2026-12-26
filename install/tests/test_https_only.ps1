# Unit test of install.ps1's downloads: https at every step, also after a redirect. Loads only the
# download functions from the script's syntax tree, so nothing of the installer runs, and talks only to
# the server test_https_only.py started on this computer (its address is $Base, another one's $Other).
param([Parameter(Mandatory)][string]$Base, [Parameter(Mandatory)][string]$Other)
$script = Join-Path $PSScriptRoot '..\install.ps1'
$err = $null
$ast = [System.Management.Automation.Language.Parser]::ParseFile((Resolve-Path $script), [ref]$null, [ref]$err)
if ($err) { "FAIL: install.ps1 does not parse: $($err[0])"; exit 1 }
. (Join-Path $PSScriptRoot 'copied.ps1'); . ([scriptblock]::Create((Not-Copied $ast)))
foreach ($name in 'Local-Ok', 'Url-Ok', 'Limit-Tls', 'Open-Url', 'Resolve-Source', 'Get-Text', 'Head-Size') {
    $f = $ast.Find({ param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq $name }, $true)
    if (-not $f) { "FAIL: install.ps1 has no function $name"; exit 1 }
    . ([scriptblock]::Create($f.Extent.Text))
}
$logged = New-Object Collections.Generic.List[string]
function Log([string]$Text) { $logged.Add($Text) }
$DryRun = $false
$fail = 0
function Check([string]$Name, [bool]$Ok) { if ($Ok) { "PASS: $Name" } else { "FAIL: $Name"; $script:fail++ } }
function Refused([scriptblock]$Do) { try { [void](& $Do); return '' } catch { return "$($_.Exception.Message)" } }

$env:CINDER_ALLOW_LOCAL = '1'
Check 'a text from this computer, for tests' ((Get-Text "$Base/text") -eq ('caf' + [char]0xe9))
Check 'a redirect on this computer, a relative one and one with another name' ((Get-Text "$Base/hop") -eq ('caf' + [char]0xe9))
Check 'the size after a redirect' ((Head-Size "$Base/hop") -eq 5)
Check 'a redirect to http is refused' ((Refused { Get-Text "$Base/away" }) -like '*not https*')
Check 'also when a later one leads back' ((Refused { Get-Text "$Base/through" }) -like '*not https*')
Check 'no size from there either' ((Head-Size "$Base/away") -eq 0)
Check 'a redirect to a file is refused' ((Refused { Get-Text "$Base/file" }) -like '*not https*')
Check 'a circle ends' ((Refused { Get-Text "$Base/circle" }) -like '*too many*')
$said = @($logged) + (Refused { Get-Text "$Base/away" }) + (Refused { Get-Text "$Base/file" }) -join "`n"
Check 'the log has where a redirect leads' ($said -like "*redirected to http://localhost:*")
Check 'and nothing else a server said' ($said -notlike '*SECRET*')
Check 'http elsewhere is refused at once' ((Refused { Get-Text "$Other/text" }) -like '*not https*')
Remove-Item Env:CINDER_ALLOW_LOCAL
Check 'without CINDER_ALLOW_LOCAL http is refused on this computer too' ((Refused { Get-Text "$Base/text" }) -like '*not https*')
$DryRun = $true
Check 'and in a dry run' ((Refused { Get-Text "$Base/text" }) -like '*not https*')
Check 'https is fine' ((Url-Ok 'https://cinder.inimi.dev/dl/manifest.json') -and -not (Url-Ok 'http://cinder.inimi.dev/') -and -not (Url-Ok 'http://localhost.example/'))

# TLS. What a client offers is in its first message, so no certificate is needed: a listener on this computer reads it.
Add-Type -TypeDefinition @'
using System; using System.Collections.Generic; using System.Net; using System.Net.Sockets; using System.Threading.Tasks;
public static class Hello {
    static TcpListener l; static Task<string> t;
    public static int Start() {
        l = new TcpListener(IPAddress.Loopback, 0); l.Start();
        // Only one: Windows PowerShell tries again after the first is closed, and would wait 100 s for an answer to that.
        t = Task.Run(() => { using (var c = l.AcceptTcpClient()) { l.Stop(); c.ReceiveTimeout = 10000; return Versions(c.GetStream()); } });
        return ((IPEndPoint)l.LocalEndpoint).Port;
    }
    public static string Result() { try { return t.Wait(15000) ? t.Result : "nothing came"; } catch (Exception e) { return e.GetBaseException().Message; } finally { l.Stop(); } }
    static byte[] Read(NetworkStream s, int n) {
        var b = new byte[n]; int at = 0;
        while (at < n) { int k = s.Read(b, at, n - at); if (k <= 0) throw new Exception("cut short"); at += k; }
        return b;
    }
    static string Versions(NetworkStream s) {
        var h = Read(s, 5); if (h[0] != 22) return "not TLS";
        var b = Read(s, h[3] * 256 + h[4]);
        string best = b[4].ToString("x2") + b[5].ToString("x2");
        int p = 38; p += 1 + b[p]; p += 2 + b[p] * 256 + b[p + 1]; p += 1 + b[p]; p += 2;
        while (p + 4 <= b.Length) {
            int type = b[p] * 256 + b[p + 1], len = b[p + 2] * 256 + b[p + 3]; p += 4;
            if (type == 43) {
                var v = new List<string>();
                for (int i = p + 1; i < p + len; i += 2) if ((b[i] & 15) != 10 || b[i] != b[i + 1]) v.Add(b[i].ToString("x2") + b[i + 1].ToString("x2"));
                v.Sort(); return string.Join(" ", v);
            }
            p += len;
        }
        return best;   // the newest it offers; the client's own setting says which older ones it takes
    }
}
// Stand-ins for ServicePointManager: one that refuses a new value, and one that ignores it.
public static class TlsThrows { public static SecurityProtocolType SecurityProtocol { get { return SecurityProtocolType.Tls11; } set { throw new NotSupportedException("not here"); } } }
public static class TlsIgnores { public static SecurityProtocolType SecurityProtocol { get { return SecurityProtocolType.Tls12 | SecurityProtocolType.Tls11; } set { } } }
'@
$spm = [Net.ServicePointManager]
$before = $spm::SecurityProtocol
$t12 = [Net.SecurityProtocolType]::Tls12
$old = [Net.SecurityProtocolType]'Tls, Tls11, Tls12'
$spm::SecurityProtocol = $old
Check 'the test can turn old versions on' ($spm::SecurityProtocol -eq $old)
Limit-Tls
$now = [int]$spm::SecurityProtocol
Check 'afterwards TLS 1.2 is on' (($now -band 3072) -eq 3072)
Check 'nothing but TLS 1.2 and 1.3 is' (($now -band -bnot (3072 -bor 12288)) -eq 0)
$has13 = [Enum]::GetNames([Net.SecurityProtocolType]) -contains 'Tls13' -and [Environment]::OSVersion.Version.Build -ge 20348
Check 'TLS 1.3 is where Windows and .NET have it' ((($now -band 12288) -ne 0) -eq $has13)
$DryRun = $false
$port = [Hello]::Start()
$refused = Refused { Get-Text "https://localhost:$port/text" }
$offer = [Hello]::Result()
Check "a download offers only these ($offer)" ($refused -and $offer -eq $(if ($has13) { '0303 0304' } else { '0303' }))
$spm::SecurityProtocol = $before
$text = $ast.Find({ param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq 'Limit-Tls' }, $true).Extent.Text
foreach ($fake in 'TlsThrows', 'TlsIgnores') {
    . ([scriptblock]::Create($text.Replace('[Net.ServicePointManager]', "[$fake]")))
    Check "it stops when the setting fails ($fake)" ((Refused { Limit-Tls }) -like '*TLS 1.2 or newer*Nothing was downloaded*')
}
$main = $ast.Find({ param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq 'Main' }, $true)
$try = $main.Body.Find({ param($n) $n -is [System.Management.Automation.Language.TryStatementAst] -and $n.Finally }, $true)
Check 'the installer limits it before anything else' ($try.Body.Statements[0].Extent.Text -like 'if (-not $Uninstall) { Limit-Tls }*')
Check 'and puts the old setting back at the end' ($try.Finally.Statements[0].Extent.Text -like '*SecurityProtocol = $tlsBefore*')
"$fail failed"
exit $fail
