# install.ps1 -CheckUpdate for a Discord version the release's list doesn't have, or calls bad: when Cinder is
# used without a question, when it asks, and what each answer writes. Loads only these functions from the
# script's syntax tree and replaces everything that would touch the PC, so nothing of the installer runs.
#   powershell -NoProfile -File install/tests/test_map_permission.ps1
# It runs a function that can install and uninstall, so nothing below runs on a PC that somebody uses: only on GitHub Actions, or in a virtual
# machine made for this whose user is called "cinder".
if (-not ($env:GITHUB_ACTIONS -eq 'true' -and $env:RUNNER_ENVIRONMENT -eq 'github-hosted' -and $env:USERNAME -eq 'runneradmin') -and
    ((Get-CimInstance Win32_ComputerSystem).Model -ne 'Virtual Machine' -or $env:USERNAME -ne 'cinder')) {
    'refused: only on GitHub Actions, or in a virtual machine for tests with the user "cinder"'; exit 2
}
$err = $null
$ast = [System.Management.Automation.Language.Parser]::ParseFile((Resolve-Path (Join-Path $PSScriptRoot '..\install.ps1')), [ref]$null, [ref]$err)
if ($err) { "FAIL: install.ps1 doesn't parse: $($err[0])"; exit 1 }
. (Join-Path $PSScriptRoot 'copied.ps1'); . ([scriptblock]::Create((Not-Copied $ast)))
foreach ($name in 'Version-Ge', 'Needs-NewCinder', 'Older-Release', 'Compat', 'Supported', 'To-Hash', 'Allowed-By', 'Allow', 'Reload-Settings', 'Get-NewDiscord', 'Pin-Works', 'Renew-Discord', 'Do-CheckUpdate') {
    $f = $ast.Find({ param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq $name }, $true)
    if (-not $f) { "FAIL: install.ps1 has no function $name"; exit 1 }
    . ([scriptblock]::Create($f.Extent.Text))
}
function Load-Manifest { }
function Find-Phoenix { }
function Phoenix-Builds($Dir) { foreach ($v in $(if ($Dir -eq 'S') { $script:InStandIn } else { $script:There })) { [pscustomobject]@{ Name = "phoenix-$v"; Version = $v } } }
function Test-Path { return $true }   # (what Phoenix-Builds says is there)
function Say($Text) { $script:Said += $Text }
# launcher.json ('L') is kept as text, so what is compared below is what was saved. $script:Meanwhile: what somebody else
# does to it during the download ('download') or the question ('question'): updates off, or it can't be read any more.
function Save-Json($Path, $Value) { if ($Path -eq 'L') { $script:File = $Value | ConvertTo-Json -Depth 6 } }
function Read-Json($Path) { if ($Path -eq 'L' -and -not $script:Held) { return $script:File | ConvertFrom-Json } }
function Start-Sleep { }
function Fail($Text) { $script:Did += 'failed'; throw $Text }
function Meanwhile($When) {
    if ($script:Meanwhile -eq "$When, updates off") { $h = To-Hash ($script:File | ConvertFrom-Json); $h['updates'] = 'off'; Save-Json 'L' $h }
    if ($script:Meanwhile -eq "$When, unreadable") { $script:Held = $true }
}
function Gui-Note($Text) { $script:Did += 'told' }
function Do-Uninstall { $script:Did += 'uninstall'; if ($script:Stuck) { throw 'a file is in use' } }
function Open-AfterUninstall($Folder) { $script:Did += "open from $Folder" }
function Do-Install { $script:Did += 'install' }
function Discord-InTheWay { if ($script:InWay) { $script:Did += 'in the way' }; return $script:InWay }   # (itself: test_download_folder.ps1)
function Discord-InApp { return $(if ($script:InWay) { 'X\app' } else { '' }) }
function Phoenix-Offers { [pscustomobject]@{ Channel = 'stable'; Latest = 'stable'; Version = $script:Newest } }
function Update-OwnedPhoenix { $script:Did += 'download'; Meanwhile 'download'; if ($script:Comes) { if ($script:DiscordDir -eq 'X') { $script:InStandIn += '2.0.8'; $script:Phx = 'S' } else { $script:There += '2.0.8' } } }
function Map-Fits($Build) { $script:Did += 'map-check'; return $script:Map -and -not ($script:Phx -eq 'S' -and $script:Misfit) }
function Send-News { }
function Gui-Choice($Text, $Try, $Skip) { $script:Asked1 = $Text; $script:Skip1 = $Skip; $script:Did += "asked$(if ($Try) { ' with try' })"; Meanwhile 'question'; return $script:Answer }

$Gui = $true
$script:OsArch = 'windows-x86_64'; $script:Release = '1.0.0'; $script:ReleaseBuild = '1.0.0+a'; $script:InstalledVersion = '1.0.0+a'
$script:PhxVersion = '2.0.8'; $script:PhxOwned = $false; $script:Phx = 'X'; $script:BuildsDir = 'X'
$script:CinderHome = 'X'; $script:DiscordDir = 'other'; $script:OwnedDefault = 'S'; $script:InStandIn = @(); $script:Misfit = $false; $script:LauncherCfg = 'L'; $script:RecordPath = 'X'
$script:PhxChannel = 'stable'; $script:ChannelNow = 'stable'; $script:PickPhx = $null; $Channel = 'stable'
$script:Fails = 0

# What it is told: $Status in the release's list ('' = not listed), whether a map fits, and the answer to the question.
# With: launcher.json (cfg), install.json (record), the Discord versions that are there and built (there), and who made the
# install (by): 'script'; 'exe' (CinderInstaller.exe: no record, launcher.json names the script); 'owned' (Cinder
# downloaded Discord itself: 2.0.7 is there and in the list, or bad there (old), 2.0.8 is out; its download fails: fails).
# in the way: a copy of Discord's app is in a folder of Cinder's program. stuck: the uninstall fails.
# look: the watcher only asks about a newer Discord (quiet, ask or late). newest: what Discord's server offers.
# twice: a second check after it, which reads launcher.json again.
# Want: what it did, then launcher.json's paused, pin and allowed, and install.json's tried and skipped.
function Check($What, $Status, $Map, $Answer, $Want, $With = @{}) {
    $by = $With['by']
    $builds = @{ '2.0.7' = @{ status = $(if ($With['old']) { $With['old'] } else { 'ok' }) } }
    if ($With['old'] -ne 'bad') { $builds['2.0.7'].cinder = '1.0.0' }
    $script:Comes = -not $With['fails']; $script:InWay = [bool]$With['in the way']; $script:Stuck = [bool]$With['stuck']
    if ($Status) { $builds['2.0.8'] = @{ status = $Status }; if ($Status -ne 'bad') { $builds['2.0.8'].cinder = '1.0.0' } }   # (make_manifest.py: "bad" has no "cinder")
    $script:Man = @{ discord = @{ 'windows-x86_64' = @{ unlisted = 'pause'; builds = $builds } } } | ConvertTo-Json -Depth 6 | ConvertFrom-Json
    $script:Map = $Map; $script:Answer = $Answer; $script:Did = @(); $script:Said = @()
    $script:LCfg = @{}; $script:Record = @{}
    if ($With['cfg']) { $script:LCfg = To-Hash ($With['cfg'] | ConvertTo-Json -Depth 6 | ConvertFrom-Json) }   # as it is read from the file
    if ($With['record']) { $script:Record += $With['record'] }
    if ($by -eq 'exe') { $script:LCfg['check_update'] = 'X' } else { $script:Record['version'] = '1.0.0' }
    $script:PhxOwned = $by -eq 'owned'; $script:PhxVersion = $(if ($script:PhxOwned) { '2.0.7' } else { '2.0.8' })
    $script:There = @(if ($With['there']) { $With['there'] } else { $script:PhxVersion })
    $script:Release = $(if ($With['offers']) { $With['offers'] } else { '1.0.0' })
    $script:Newest = $(if ($With['newest']) { $With['newest'] } else { '2.0.8' }); $env:CINDER_NEWER_DISCORD = $With['look']; $script:Asked1 = ''
    if ($With['needs']) { $script:Man.discord.'windows-x86_64'.builds.'2.0.8'.cinder = $With['needs'] }
    $script:Phx = 'X'; $script:PickPhx = $null; $script:DiscordDir = $(if ($by -eq 'app') { 'X' } else { 'other' })
    $script:InStandIn = @(if ($With['stand-in']) { $With['stand-in'] }); $script:Misfit = [bool]$With['misfit']
    if ($by -eq 'app') { $script:PhxVersion = $script:There[-1] }
    $script:Meanwhile = $With['meanwhile']; $script:Held = $false; Save-Json 'L' $script:LCfg
    try { Do-CheckUpdate | Out-Null } catch { $script:Said += "$_" }
    if ($With['twice']) {
        $script:LCfg = To-Hash ($script:File | ConvertFrom-Json)
        try { Do-CheckUpdate | Out-Null } catch { $script:Said += "$_" }
    }
    $saved = To-Hash ($script:File | ConvertFrom-Json); $a = To-Hash $saved['allowed']
    $got = @($script:Did -join ', ') + @(foreach ($k in 'paused', 'pin', 'updates', 'own_app', 'source') { if ($saved[$k]) { "$k $($saved[$k])" } }) +
        @(foreach ($k in @($a.Keys) | Sort-Object) { "$k by $($a[$k])" }) + @(foreach ($k in 'tried', 'skipped') { if ($script:Record[$k]) { "$k $($script:Record[$k])" } }) -join '; '
    if ($got -eq $Want) { "PASS: $What" } else { "FAIL: $What`n  got  $got`n  want $Want`n  said $($script:Said -join ' | ')"; $script:Fails++ }
}
$on = @{ paused = '2.0.8' }; $tried = @{ tried = '2.0.8' }; $both = '2.0.7', '2.0.8'
Check 'a map fits: no question'                   ''    $true  1 'map-check; 2.0.8 by map'
Check 'a map fits: the pause goes'                ''    $true  1 'map-check; 2.0.8 by map' @{ cfg = $on }
Check 'no map, pause'                             ''    $false 1 'map-check, asked with try; paused 2.0.8'
Check 'no map, uninstall: Discord still opens'    ''    $false 3 'map-check, asked with try, uninstall, open from X'
Check 'the uninstall fails: it opens as well'     ''    $false 3 'map-check, asked with try, uninstall, open from X' @{ stuck = $true }
Check 'no map, try it'                            ''    $false 4 'map-check, asked with try; 2.0.8 by try; tried 2.0.8'
Check 'tried before: not asked again'             ''    $false 1 '; 2.0.8 by try; tried 2.0.8' @{ record = $tried }
Check 'tried, then paused: a map ends the pause'  ''    $true  1 'map-check; 2.0.8 by map; tried 2.0.8' @{ record = $tried; cfg = $on }
Check 'tried, then paused, no map: quiet'         ''    $false 1 'map-check; paused 2.0.8; tried 2.0.8' @{ record = $tried; cfg = $on }
Check 'tried another version: asked'              ''    $false 1 'map-check, asked with try; paused 2.0.8; tried 2.0.7' @{ record = @{ tried = '2.0.7' } }
Check 'paused and still no map: quiet'            ''    $false 1 'map-check; paused 2.0.8' @{ cfg = $on }
Check 'other versions stay allowed'               ''    $true  1 'map-check; 2.0.6 by list; 2.0.8 by map' @{ cfg = @{ allowed = @{ '2.0.6' = 'list' } } }
Check 'listed: no map needed'                     'ok'  $false 1 '; 2.0.8 by list' @{ cfg = $on }

Check 'skip, with an earlier build'               ''    $false 2 'map-check, asked with try; pin phoenix-2.0.7; skipped 2.0.8' @{ there = $both }
Check 'skip without one pauses, and says so'      ''    $false 2 'map-check, asked with try, told; paused 2.0.8'
Check 'skipped: quiet while the earlier one runs' ''    $true  1 '; pin phoenix-2.0.7; skipped 2.0.8' @{ there = $both; cfg = @{ pin = 'phoenix-2.0.7' }; record = @{ skipped = '2.0.8' } }
Check 'skipped, the earlier one is gone'          ''    $false 1 'map-check, asked with try; paused 2.0.8; skipped 2.0.8' @{ cfg = @{ pin = 'phoenix-2.0.7' }; record = @{ skipped = '2.0.8' } }

Check 'known bad wins over a map'                 'bad' $true  1 'asked; paused 2.0.8'
Check 'known bad stays paused with a map'         'bad' $true  1 '; paused 2.0.8' @{ cfg = $on }
Check 'known bad after it was tried'              'bad' $true  1 'asked; paused 2.0.8; tried 2.0.8' @{ record = $tried }
Check 'known bad wins over a skip without effect' 'bad' $true  1 'asked; paused 2.0.8; skipped 2.0.8' @{ record = @{ skipped = '2.0.8' } }
Check 'known bad, skip, no earlier build'         'bad' $true  2 'asked, told; paused 2.0.8'

Check 'exe: a map fits, no question'              ''    $true  1 'map-check; 2.0.8 by map' @{ by = 'exe' }
Check 'exe: a map fits, the pause goes'           ''    $true  1 'map-check; 2.0.8 by map' @{ by = 'exe'; cfg = $on }
Check 'exe: no map, asked after the look'         ''    $false 1 'map-check, asked with try; paused 2.0.8' @{ by = 'exe' }
Check 'exe: no map, try it'                       ''    $false 4 'map-check, asked with try; 2.0.8 by try; tried 2.0.8' @{ by = 'exe' }
Check 'exe: known bad wins over a map'            'bad' $true  1 'asked; paused 2.0.8' @{ by = 'exe' }

# Discord 2.0.8 isn't there yet, so nothing allows it: it is looked at again once it is
Check 'own Discord: a map fits, it comes'         ''    $true  1 'map-check, download; 2.0.7 by list' @{ by = 'owned' }
Check 'own Discord: try it'                       ''    $false 4 'map-check, asked with try, download; 2.0.7 by list; tried 2.0.8' @{ by = 'owned' }
Check 'own Discord: tried, but it did not come'   ''    $false 1 'download; 2.0.7 by list; tried 2.0.8' @{ by = 'owned'; record = $tried; fails = $true }
Check 'own Discord: pause the new one, it comes'  ''    $false 1 'map-check, asked with try, download; paused 2.0.8; 2.0.7 by list' @{ by = 'owned' }
Check 'the same, it fails: the next check gets it' ''   $false 1 'map-check, asked with try, download, map-check, asked with try, download; 2.0.7 by list' @{ by = 'owned'; fails = $true; twice = $true }
Check 'own Discord: the pause of the old one'     'bad' $true  2 'asked; 2.0.7 by list; skipped 2.0.8' @{ by = 'owned'; cfg = @{ paused = '2.0.7' } }
# A copy of Discord is in the way: the one that runs keeps its permission, and nothing is asked or downloaded
$way = @{ by = 'owned'; 'in the way' = $true }
Check 'in the way: a map fits the new one'        ''    $true  1 'map-check, in the way; 2.0.7 by list' $way
Check 'in the way: nothing fits the new one'      ''    $false 4 'map-check, in the way; 2.0.7 by list' $way
Check 'in the way: the pause of the old one goes' ''    $true  1 'map-check, in the way; 2.0.7 by list' ($way + @{ cfg = @{ paused = '2.0.7' } })
# The one that runs is paused: that pause stays until the new one is really there
$old = @{ by = 'owned'; old = 'bad'; cfg = @{ paused = '2.0.7' } }; $fails = $old + @{ fails = $true }
Check 'own, paused: a map fits, it comes'         ''    $true  1 'map-check, download' $old
Check 'own, paused: a map fits, it fails'         ''    $true  1 'map-check, download; paused 2.0.7' $fails
Check 'own, paused: pause the new one, it comes'  ''    $false 1 'map-check, asked with try, download; paused 2.0.8' $old
Check 'own, paused: pause the new one, it fails'  ''    $false 1 'map-check, asked with try, download; paused 2.0.7' $fails
Check 'own, paused: try it, it comes'             ''    $false 4 'map-check, asked with try, download; tried 2.0.8' $old
Check 'own, paused: try it, it fails'             ''    $false 4 'map-check, asked with try, download; paused 2.0.7; tried 2.0.8' $fails

# Settings that somebody changes during the download or the question stay; one that can't be read is not written over
Check 'updates off during the download'           ''    $true  1 'map-check, download; updates off' ($old + @{ meanwhile = 'download, updates off' })
Check 'the same, and the new one is paused'       ''    $false 1 'map-check, asked with try, download; paused 2.0.8; updates off' ($old + @{ meanwhile = 'download, updates off' })
Check 'unreadable after the download'             ''    $true  1 'map-check, download; paused 2.0.7' ($old + @{ meanwhile = 'download, unreadable' })
Check 'updates off during the question'           ''    $false 1 'map-check, asked with try; paused 2.0.8; updates off' @{ meanwhile = 'question, updates off' }
Check 'unreadable after the question'             ''    $false 4 'map-check, asked with try, failed' @{ meanwhile = 'question, unreadable' }

# The server offers a release older than the installed one: what it lists doesn't count, and it allows nothing
$older = @{ offers = '0.9.0' }
Check 'older release, no map: nothing'            ''    $false 1 'map-check' $older
Check 'older release, a map fits'                 ''    $true  1 'map-check; 2.0.8 by map' $older
Check 'older release: a map entry stays'          ''    $false 1 '; 2.0.8 by map' ($older + @{ cfg = @{ allowed = @{ '2.0.8' = 'map' } } })
Check 'older release: a pause stays'              ''    $true  1 '; paused 2.0.8' ($older + @{ cfg = $on })
Check 'older release that calls it bad, no map'   'bad' $false 1 'map-check' $older

# The watcher looks for a newer Discord while the one here works
$quiet = @{ by = 'owned'; look = 'quiet' }; $ask = @{ by = 'owned'; look = 'ask' }; $late = @{ by = 'owned'; look = 'late' }
$skip = @{ record = @{ skipped = '2.0.8' } }; $new = @{ offers = '1.1.0'; needs = '1.1.0' }
Check 'look: a map fits, it comes'                ''    $true  1 'map-check, download; 2.0.7 by list' $quiet
Check 'look: listed, it comes'                    'ok'  $false 1 'download; 2.0.7 by list' $quiet
Check 'look: no map: nothing, no window'          ''    $false 1 'map-check; 2.0.7 by list' $quiet
Check 'look: known bad: nothing, no window'       'bad' $true  1 '; 2.0.7 by list' $quiet
Check 'look: no newer one'                        ''    $false 1 '' ($quiet + @{ newest = '2.0.7' })
Check 'look: the server has an older one'         ''    $true  1 '' ($quiet + @{ newest = '2.0.6' })
Check 'look: a copy in the way: no window'        ''    $true  1 'map-check; 2.0.7 by list' ($quiet + @{ 'in the way' = $true })
Check 'look: only for a newer Cinder: it waits'   'ok'  $false 1 '; 2.0.7 by list' ($quiet + $new)
Check 'getting old, for a newer Cinder: it waits' 'ok'  $false 1 '; 2.0.7 by list' ($ask + $new)
Check 'getting old, no map: asked, pause'         ''    $false 1 'map-check, asked with try, download; paused 2.0.8; 2.0.7 by list' $ask
if ($script:Asked1 -notlike 'Discord 2.0.7 will stop working soon. Discord 2.0.8 is not yet supported*') { "FAIL: the question says $script:Asked1"; $script:Fails++ }
if ($script:Skip1 -ne 'Skip: keep this Discord with Cinder. It will stop working soon.') { "FAIL: skip says $script:Skip1"; $script:Fails++ }
Check 'getting old, paused: asked, pause'         ''    $false 1 'map-check, asked with try, download; paused 2.0.8' ($ask + @{ old = 'bad'; cfg = @{ paused = '2.0.7' } })
Check 'getting old, skipped: not asked again'     ''    $false 1 '; 2.0.7 by list; skipped 2.0.8' ($ask + $skip)
Check 'too old, skipped: asked again'             ''    $false 1 'map-check, asked with try, download; paused 2.0.8; 2.0.7 by list; skipped 2.0.8' ($late + $skip)
if ($script:Skip1 -ne 'Skip: keep this Discord with Cinder. It may not work any more.') { "FAIL: skip says $script:Skip1"; $script:Fails++ }
Check 'without a look: asked as before'           ''    $false 1 'map-check, asked with try; paused 2.0.8'
if ($script:Skip1 -ne 'Skip: Cinder stays on. Discord can still update itself.') { "FAIL: skip says $script:Skip1"; $script:Fails++ }
Check 'too old, skipped, a map fits: it comes'    ''    $true  1 'map-check, download; 2.0.7 by list; skipped 2.0.8' ($late + $skip)

# by 'app': Discord's own app is here (2.0.7), and Cinder's copy of it stops working soon. The new version goes into Cinder's own
# folder, without a window, and "source" stays unset. stand-in: what is in that folder already. misfit: the map doesn't fit the files.
$app = @{ by = 'app'; look = 'quiet'; there = '2.0.7' }; $end = $app + @{ record = @{ skipped = '2.0.8' } }; $end['look'] = 'late'
Check 'own app: a map fits, it comes'             ''    $true  1 'map-check, download, map-check; own_app True; 2.0.8 by map' $app
Check 'own app: listed, it comes'                 'ok'  $false 1 'download; own_app True; 2.0.8 by list' $app
Check 'own app: it is asked for'                  'ok'  $false 1 'download; own_app True; 2.0.8 by list; skipped 2.0.8' @{ by = 'app'; look = 'now'; there = '2.0.7'; record = @{ skipped = '2.0.8' } }
Check 'own app: no map: nothing, no window'       ''    $false 1 'map-check' $app
Check 'own app, too old, no map: no window'       ''    $false 1 'map-check; skipped 2.0.8' $end
Check 'own app: known bad: nothing, no window'    'bad' $true  1 '' $app
Check 'own app: for a newer Cinder: it waits'     'ok'  $false 1 '' ($app + $new)
Check 'own app: a copy in the way: no window'     ''    $true  1 'map-check' ($app + @{ 'in the way' = $true })
Check 'own app: the download fails'               ''    $true  1 'map-check, download, failed; own_app True' ($app + @{ fails = $true })
Check 'own app: it is here already'               ''    $true  1 'map-check, map-check; own_app True; 2.0.8 by map' ($app + @{ 'stand-in' = '2.0.8' })
Check 'own app: the map does not fit the files'   ''    $true  1 'map-check, download, map-check; own_app True' ($app + @{ misfit = $true })
Check 'own app: paused for the new one: stays'    ''    $true  1 'map-check; paused 2.0.8' ($app + @{ cfg = @{ paused = '2.0.8' } })
Check 'own app has it by now: nothing to get'     ''    $true  1 'map-check; 2.0.8 by map' @{ by = 'app'; look = 'quiet'; there = '2.0.8' }
Check 'own app: updates off meanwhile stay off'   'ok'  $false 1 'download; updates off; own_app True; 2.0.8 by list' ($app + @{ meanwhile = 'download, updates off' })
Check 'own app: unreadable after the download'    'ok'  $false 1 'download, failed; own_app True' ($app + @{ meanwhile = 'download, unreadable' })
$script:DiscordDir = 'other'; $script:Phx = 'X'

# The real Phoenix-Offers: Discord's newest version is taken whether the release's list has it or not, with its address or
# without, and never the pin when that is older. Only the answers of Discord's server are made up.
foreach ($name in 'Phoenix-Offers', 'Discord-UrlOk') {
    $f = $ast.Find({ param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq $name }, $true)
    . ([scriptblock]::Create($f.Extent.Text))
}
function Log($Text) { }
function Say-PassedOver($What, $Url) { $script:Said += "passed over $What" }
function Get-Text($Url) {
    $ch = if ($Url -match 'channel=(\w+)') { $Matches[1] }
    if (-not $script:Feed[$ch]) { throw 'no answer' }
    return @{ full = @{ url = (Package-Url $ch $script:Feed[$ch] 'canary'); host_version = @($script:Feed[$ch] -split '\.' | ForEach-Object { [int]$_ }); package_sha256 = 'of the server' } } | ConvertTo-Json -Depth 4
}
function Package-Url($Ch, $Version, $Server = 'stable') { return "https://$Server.dl2.discordapp.net/distro/phoenix/$Ch/win/x64/$Version/full.distro" }
function Update-OwnedPhoenix { $script:Did += "download $($script:PickPhx.Version), sha $($script:PickPhx.Sha)" }
$DiscordApi = 'https://discord.com/api/updates/distributions/phoenix/manifests/latest'; $script:Arch = 'x86_64'; $script:Side = 'stable'
$env:CINDER_NEWER_DISCORD = 'quiet'
# $List: version = whether its address is in the list. $Copy: the channel in the copy's marker ("pinned" is stable's).
function Check-Offer($What, $List, $Pin, $Feed, $Want, $Copy = 'pinned') {
    $builds = @{}
    foreach ($v in $List.Keys) { $builds[$v] = @{ status = 'ok'; cinder = '1.0.0' }; if ($List[$v]) { $builds[$v] += @{ url = (Package-Url 'stable' $v); sha256 = 'of the list'; size = 7 } } }
    $script:Man = @{ discord = @{ 'windows-x86_64' = @{ pin = $Pin; unlisted = 'pause'; builds = $builds } } } | ConvertTo-Json -Depth 6 | ConvertFrom-Json
    $script:Feed = $Feed; $script:Map = $true; $script:Did = @(); $script:Said = @(); $script:Record = @{ version = '1.0.0' }; $script:LCfg = @{}
    $script:PhxOwned = $true; $script:PhxVersion = '2.0.7'; $script:There = @('2.0.7'); $script:PhxChannel = $Copy; $script:Release = '1.0.0'
    $script:InWay = $false; $script:Held = $false; $script:Meanwhile = $null; $script:PickPhx = $null; Save-Json 'L' $script:LCfg
    try { Do-CheckUpdate | Out-Null } catch { $script:Said += "$_" }
    $got = @($script:Did | Where-Object { $_ -ne 'map-check' }) -join ', '
    if ($got -eq $Want) { "PASS: $What" } else { "FAIL: $What`n  got  $got`n  want $Want`n  said $($script:Said -join ' | ')"; $script:Fails++ }
}
$theirs = 'download 2.0.8, sha of the server'; $ours = 'download 2.0.8, sha of the list'
Check-Offer 'newest: not in the list'                @{ '2.0.7' = $true }                    '2.0.7' @{ stable = '2.0.8' } $theirs
Check-Offer 'newest: listed without its address'     @{ '2.0.7' = $true; '2.0.8' = $false }  '2.0.7' @{ stable = '2.0.8' } $theirs
Check-Offer 'newest: listed with its address'        @{ '2.0.7' = $true; '2.0.8' = $true }   '2.0.7' @{ stable = '2.0.8' } $ours
Check-Offer 'newest: listed, and the pin'            @{ '2.0.7' = $true; '2.0.8' = $true }   '2.0.8' @{ stable = '2.0.8' } $ours
Check-Offer 'newest: above the pin'                  @{ '2.0.6' = $true; '2.0.7' = $true }   '2.0.6' @{ stable = '2.0.8' } $theirs
Check-Offer 'newest: the one that is here'           @{ '2.0.7' = $true; '2.0.8' = $true }   '2.0.8' @{ stable = '2.0.7' } ''
Check-Offer 'no answer: the list alone is no news'   @{ '2.0.7' = $true; '2.0.8' = $true }   '2.0.8' @{ } ''
Check-Offer 'a stable copy'                          @{ '2.0.8' = $true }                    '2.0.8' @{ stable = '2.0.8' } $ours 'stable'
Check-Offer 'a PTB copy takes PTB, not the list'     @{ '2.0.8' = $true }                    '2.0.8' @{ stable = '2.0.8'; ptb = '2.0.9' } 'download 2.0.9, sha of the server' 'ptb'
Check-Offer 'a Canary copy, no answer for Canary'    @{ '2.0.8' = $true }                    '2.0.8' @{ stable = '2.0.8' } '' 'canary'
$env:CINDER_NEWER_DISCORD = $null
exit $script:Fails
