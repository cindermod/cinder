# install.ps1 Install-Phoenix and Find-Tar: which tar unpacks Discord's download. Always one with its full path, never the name alone.
# Loads only these two functions from the script's syntax tree. Nothing is unpacked or started: Invoke-Decoder only says what it would start.
#   powershell -NoProfile -ExecutionPolicy Bypass -File install/tests/test_find_tar.ps1
$err = $null
$ast = [System.Management.Automation.Language.Parser]::ParseFile((Resolve-Path (Join-Path $PSScriptRoot '..\install.ps1')), [ref]$null, [ref]$err)
if ($err) { "FAIL: install.ps1 doesn't parse: $($err[0])"; exit 1 }
. (Join-Path $PSScriptRoot 'copied.ps1'); . ([scriptblock]::Create((Not-Copied $ast)))
foreach ($name in 'Find-Tar', 'Install-Phoenix') {
    $f = $ast.Find({ param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq $name }, $true)
    if (-not $f) { "FAIL: install.ps1 has no function $name"; exit 1 }
    . ([scriptblock]::Create($f.Extent.Text))
}
function Expand-Brotli { }
function Invoke-Decoder([string]$Exe) { throw "would start $Exe" }
# (only the question for Windows' own tar.exe is answered here)
function Test-Path([string]$LiteralPath) { return $script:HasTar -and $LiteralPath -eq $script:WindowsTar }

$top = Join-Path ([IO.Path]::GetTempPath()) "cinder-tar-test-$([guid]::NewGuid().ToString('N').Substring(0, 8))"
$script:Work = Join-Path $top 'work'; $script:PickPhx = [pscustomobject]@{ Version = '2.0.9'; Channel = 'stable' }
$script:WindowsTar = Join-Path $env:SystemRoot 'System32\tar.exe'
$path = $env:PATH; $fails = 0; $n = 0
function Check([string]$What, [bool]$HasTar, [string]$Path, [string]$Want) {
    $script:HasTar = $HasTar; $env:PATH = $Path; $got = 'nothing was started'
    try { Install-Phoenix 'x' } catch { $got = $_.Exception.Message }
    $script:n++
    if ($got -notlike $Want) { "FAIL: ${What}: $got, not $Want"; $script:fails++ }
}
try {
    foreach ($d in 'work', 'on-path', 'empty', 'here') { $null = New-Item -ItemType Directory -Force -Path (Join-Path $top $d) }
    foreach ($d in 'on-path', 'here') { [IO.File]::WriteAllText((Join-Path $top "$d\tar.exe"), '') }
    Push-Location -LiteralPath (Join-Path $top 'here'); $folder = [Environment]::CurrentDirectory
    [Environment]::CurrentDirectory = Join-Path $top 'here'
    try {
        $onPath = Join-Path $top 'on-path'; $empty = Join-Path $top 'empty'
        Check "Windows' own tar.exe goes first" $true $onPath "would start $script:WindowsTar"
        Check 'without it, the one on the PATH' $false $onPath 'would start *\on-path\tar.exe'
        Check 'the first one on the PATH' $false "$empty;$onPath;$top\here" 'would start *\on-path\tar.exe'
        Check 'without any, it stops and says so' $false $empty 'This Windows has no tar program*'
    } finally { [Environment]::CurrentDirectory = $folder; Pop-Location }
} finally {
    $env:PATH = $path
    Remove-Item -LiteralPath $top -Recurse -Force -ErrorAction SilentlyContinue
}
if ($fails -or $n -ne 4) { "$fails of $n failed"; exit 1 }
"all $n passed"
