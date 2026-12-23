# install.ps1: what a failed download of Discord leaves behind, and that one that can't fit doesn't start. Loads only
# these functions from the script's syntax tree, so nothing of the installer runs.
#   powershell -NoProfile -File install/tests/test_failed_download.ps1
# It runs functions that delete files, so nothing below runs on a PC that somebody uses: only on GitHub Actions, or in
# a virtual machine made for this whose user is called "cinder".
if ($env:GITHUB_ACTIONS -ne 'true' -and ((Get-CimInstance Win32_ComputerSystem).Model -ne 'Virtual Machine' -or $env:USERNAME -ne 'cinder')) {
    'refused: only on GitHub Actions, or in a virtual machine for tests with the user "cinder"'; exit 2
}
$ErrorActionPreference = 'Stop'
$err = $null
$ast = [System.Management.Automation.Language.Parser]::ParseFile((Resolve-Path (Join-Path $PSScriptRoot '..\install.ps1')), [ref]$null, [ref]$err)
if ($err) { "FAIL: install.ps1 doesn't parse: $($err[0])"; exit 1 }
foreach ($name in 'Download-Step', 'Need-Space', 'Clear-OldDownloads', 'Human') {
    $f = $ast.Find({ param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq $name }, $true)
    if (-not $f) { "FAIL: install.ps1 has no function $name"; exit 1 }
    . ([scriptblock]::Create($f.Extent.Text))
}
function Log($Text) { }
function Status-Line { }
function Tick { if ($script:Breaks) { throw 'the disk is full' } }
function Bar { }
function Is-Link($Path) { return $false }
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

$DryRun = $false; $script:Detailed = $false; $script:Asked = $false; $script:Breaks = $false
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
Check 'too little space: it says so'     ($said -match '^There is not enough free space on [A-Z]:\\ to update Discord\. It needs at least \S+ GB') 'True'
Check 'as a failed download, no window'  "$($script:Began) $($script:Shown)" 'True '
$script:Asked = $true
$said = Try-It { Need-Space ([long]1e17) 0 }
Check 'after a question in a window too' ($script:Shown -eq $said) 'True'

# what runs that were stopped have left: only the two downloads, only old ones, only in folders named like a run's
$temp = [IO.Path]::GetTempPath(); $id = [Guid]::NewGuid().ToString('N').Substring(0, 7)
$old = Join-Path $temp "cinder-install-${id}a"; $new = Join-Path $temp "cinder-install-${id}b"; $other = Join-Path $temp "cinder-install-${id}c-mine"
foreach ($d in $old, $new, $other) {
    New-Item -ItemType Directory -Path $d | Out-Null
    foreach ($n in 'phoenix.distro', 'phoenix.tar', 'install.log') {
        [IO.File]::WriteAllText((Join-Path $d $n), 'x')
        if ($d -ne $new) { [IO.File]::SetLastWriteTimeUtc((Join-Path $d $n), [DateTime]::UtcNow.AddHours(-4)) }
    }
}
Clear-OldDownloads
Check 'old downloads go, the rest stays' (@(foreach ($d in $old, $new, $other) { @([IO.Directory]::GetFiles($d)).Count }) -join ' ') '1 3 3'
foreach ($d in $old, $new, $other, $dir) { foreach ($f in [IO.Directory]::GetFiles($d)) { [IO.File]::Delete($f) }; [IO.Directory]::Delete($d) }
exit $script:Fails
