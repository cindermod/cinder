# install.ps1: what a failed download of Discord leaves behind, and that one that can't fit doesn't start. Loads only
# these functions from the script's syntax tree, so nothing of the installer runs.
#   powershell -NoProfile -File install/tests/test_failed_download.ps1
# It runs functions that delete files, so nothing below runs on a PC that somebody uses: only on GitHub Actions, or in
# a virtual machine made for this whose user is called "cinder".
if (-not ($env:GITHUB_ACTIONS -eq 'true' -and $env:RUNNER_ENVIRONMENT -eq 'github-hosted' -and $env:USERNAME -eq 'runneradmin') -and
    ((Get-CimInstance Win32_ComputerSystem).Model -ne 'Virtual Machine' -or $env:USERNAME -ne 'cinder')) {
    'refused: only on GitHub Actions, or in a virtual machine for tests with the user "cinder"'; exit 2
}
Set-StrictMode -Version 2
$ErrorActionPreference = 'Stop'
$err = $null
$ast = [System.Management.Automation.Language.Parser]::ParseFile((Resolve-Path (Join-Path $PSScriptRoot '..\install.ps1')), [ref]$null, [ref]$err)
if ($err) { "FAIL: install.ps1 doesn't parse: $($err[0])"; exit 1 }
. (Join-Path $PSScriptRoot 'copied.ps1'); . ([scriptblock]::Create((Not-Copied $ast)))
foreach ($name in 'Download-Step', 'Free-Space', 'Need-Space', 'Clear-OldDownloads', 'Human', 'Short', 'Is-Link', 'Raw-Path') {
    $f = $ast.Find({ param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq $name }, $true)
    if (-not $f) { "FAIL: install.ps1 has no function $name"; exit 1 }
    . ([scriptblock]::Create($f.Extent.Text))
}
function Log($Text) { }
function Status-Line { }
function Send-News { }
function Tick { if ($script:Breaks) { throw 'the disk is full' } }
function Bar { }
function Run-Step($I, $Body) { & $Body | Out-Null }
function Resolve-Source($Url) { if ($Url -eq 'offline') { return @{ fetch = $Url } }; return @{ file = $Url } }
function Open-Url($Url) { throw 'no connection' }
function Gui-Note($Text) { $script:Shown = $Text }
function Fail($Text) { throw $Text }
$script:Fails = 0
function Check($What, $Got, $Want) {
    if ("$Got" -eq "$Want") { "PASS: $What" } else { "FAIL: $What`n  got  $Got`n  want $Want"; $script:Fails++ }
}
function Try-It($Body) { $script:Began = $false; $script:Shown = ''; try { & $Body; 'worked' } catch { "$($_.Exception.Message)" } }

$script:LocalAppData = $env:LOCALAPPDATA; $DryRun = $false; $script:Detailed = $false; $script:Asked = $false; $script:Breaks = $false
$script:Steps = @([pscustomobject]@{ title = 'x' })
$dir = Join-Path ([IO.Path]::GetTempPath()) ('cinder-test-' + [Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $dir | Out-Null
$script:Work = $dir
$from = Join-Path $dir 'from'; $to = Join-Path $dir 'to'
[IO.File]::WriteAllText($from, 'Discord')
$sha = (Get-FileHash -LiteralPath $from -Algorithm SHA256).Hash

Check 'a download that works'            (Try-It { Download-Step 0 $from $to 7 $sha }) 'worked'
Check 'it is there'                      "$([IO.File]::Exists($to)) $($script:Began)" 'True True'
[IO.File]::Delete($to)
Check 'no connection'                    (Try-It { Download-Step 0 'offline' $to 7 $sha }) 'no connection'
Check 'then no download began'           "$([IO.File]::Exists($to)) $($script:Began)" 'False False'
$script:Breaks = $true
Check 'it breaks off'                    (Try-It { Download-Step 0 $from $to 7 $sha }) 'the disk is full'
Check 'the half one is gone'             "$([IO.File]::Exists($to)) $($script:Began)" 'False True'
$script:Breaks = $false
Check 'another file came'                ((Try-It { Download-Step 0 $from $to 7 ('0' * 64) }) -replace ':.*') 'SHA-256 mismatch'
Check 'it is gone too'                   ([IO.File]::Exists($to)) 'False'

Check 'enough space'                     (Try-It { Need-Space 1000 1000 }) 'worked'
Check 'the size is not known'            (Try-It { Need-Space 0 ([long]1e17) }) 'worked'
$said = Try-It { Need-Space ([long]1e17) 0 }
Check 'too little space: it says so'     ($said -match '^There is not enough free space to update Discord: .+ needs at least \S+ GB, and \S+ .?B is free there\.') 'True'
Check 'as a failed download, no window'  "$($script:Began) $($script:Shown)" 'True '
$script:Asked = $true
$said = Try-It { Need-Space ([long]1e17) 0 }
Check 'after a question in a window too' ($script:Shown -eq $said) 'True'

$script:Work = Join-Path $dir 'not there'
Check "a folder that can't be asked"     "$(Try-It { Need-Space ([long]1e17) 0 }) $($script:Began)" 'worked False'
$script:Work = $dir

# what runs that were stopped have left: only the two downloads, only old ones, only in folders named like a run's
$temp = [IO.Path]::GetTempPath(); $id = [Guid]::NewGuid().ToString('N').Substring(0, 7)
$old = Join-Path $temp "cinder-install-${id}a"; $new = Join-Path $temp "cinder-install-${id}b"; $other = Join-Path $temp "cinder-install-${id}c-mine"
$used = Join-Path $temp "cinder-install-${id}0"      # (before the others: one of its files can't be deleted)
$far = Join-Path $dir 'far'; $link = Join-Path $temp "cinder-install-${id}d"      # a junction that leads to somebody's folder
foreach ($d in $used, $old, $new, $other, $far) {
    New-Item -ItemType Directory -Path $d | Out-Null
    foreach ($n in 'phoenix.distro', 'phoenix.tar', 'install.log') {
        [IO.File]::WriteAllText((Join-Path $d $n), 'x')
        if ($d -ne $new) { [IO.File]::SetLastWriteTimeUtc((Join-Path $d $n), [DateTime]::UtcNow.AddHours(-4)) }
    }
}
New-Item -ItemType Junction -Path $link -Target $far | Out-Null
$script:Work = $link; $said = Try-It { Need-Space ([long]1e17) 0 }; $script:Work = $dir
Check 'the space behind a junction'      ($said -match '^There is not enough free space') 'True'
Check 'the junction leads there'         "$(Is-Link $link) $([IO.File]::Exists((Join-Path $link 'phoenix.distro')))" 'True True'
$open = [IO.File]::Open((Join-Path $used 'phoenix.distro'), 'Open', 'Read', 'None')
try { Clear-OldDownloads } finally { $open.Dispose() }
Check 'old downloads go, the rest stays' (@(foreach ($d in $old, $new, $other) { @([IO.Directory]::GetFiles($d)).Count }) -join ' ') '1 3 3'
Check 'behind a junction all stays'      (@([IO.Directory]::GetFiles($far)).Count) '3'
Check 'one in use keeps no other'        (@([IO.Directory]::GetFiles($used) | ForEach-Object { [IO.Path]::GetFileName($_) } | Sort-Object) -join ' ') 'install.log phoenix.distro'
# Stop in the middle of a download, then retry immediately. The file stays
# while the other installer holds the marker, even when the file is old.
$marker = Join-Path $new 'phoenix-download.lock'
$live = [IO.File]::Open($marker, 'CreateNew', 'Write', 'None')
[IO.File]::SetLastWriteTimeUtc((Join-Path $new 'phoenix.tar'), [DateTime]::UtcNow.AddHours(-4))
try { Clear-OldDownloads } finally { $live.Dispose() }
Check 'another installer is busy' (@([IO.Directory]::GetFiles($new)).Count) '4'
Clear-OldDownloads
Check 'immediate retry after a cut' (@([IO.Directory]::GetFiles($new) | ForEach-Object { [IO.Path]::GetFileName($_) } | Sort-Object) -join ' ') 'install.log phoenix-download.lock'
[IO.Directory]::Delete($link)   # (only the junction)
foreach ($d in $used, $old, $new, $other, $far, $dir) { foreach ($f in [IO.Directory]::GetFiles($d)) { [IO.File]::Delete($f) }; [IO.Directory]::Delete($d) }
exit $script:Fails
