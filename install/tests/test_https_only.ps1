# Unit test of install.ps1's downloads: https at every step, also after a redirect. Loads only the
# download functions from the script's syntax tree, so nothing of the installer runs, and talks only to
# the server test_https_only.py started on this computer (its address is $Base, another one's $Other).
param([Parameter(Mandatory)][string]$Base, [Parameter(Mandatory)][string]$Other)
$script = Join-Path $PSScriptRoot '..\install.ps1'
$err = $null
$ast = [System.Management.Automation.Language.Parser]::ParseFile((Resolve-Path $script), [ref]$null, [ref]$err)
if ($err) { "FAIL: install.ps1 does not parse: $($err[0])"; exit 1 }
foreach ($name in 'Local-Ok', 'Url-Ok', 'Open-Url', 'Resolve-Source', 'Get-Text', 'Head-Size') {
    $f = $ast.Find({ param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq $name }, $true)
    if (-not $f) { "FAIL: install.ps1 has no function $name"; exit 1 }
    . ([scriptblock]::Create($f.Extent.Text))
}
function Log([string]$Text) { }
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
Check 'http elsewhere is refused at once' ((Refused { Get-Text "$Other/text" }) -like '*not https*')
Remove-Item Env:CINDER_ALLOW_LOCAL
Check 'without CINDER_ALLOW_LOCAL http is refused on this computer too' ((Refused { Get-Text "$Base/text" }) -like '*not https*')
$DryRun = $true
Check 'and in a dry run' ((Refused { Get-Text "$Base/text" }) -like '*not https*')
Check 'https is fine' ((Url-Ok 'https://cinder.inimi.dev/dl/manifest.json') -and -not (Url-Ok 'http://cinder.inimi.dev/') -and -not (Url-Ok 'http://localhost.example/'))
"$fail failed"
exit $fail
