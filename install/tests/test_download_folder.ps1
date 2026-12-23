# Unit test of install.ps1's Check-Dir: a folder for the downloaded Discord (-Dir) in Cinder's own folder is refused,
# also through a link or a short name. Loads the functions from the script's syntax tree and runs them on a new temp
# folder with real links in it. Nothing is deleted.
#   pwsh -NoProfile -File install/tests/test_download_folder.ps1
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version 2
$err = $null
$ast = [System.Management.Automation.Language.Parser]::ParseFile((Resolve-Path (Join-Path $PSScriptRoot '..\install.ps1')), [ref]$null, [ref]$err)
foreach ($want in 'Full-Folder', 'In-Folder', 'Real-Folder', 'Dir-Problem', 'Check-Dir') {
    $f = $ast.Find({ param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq $want }, $true)
    if (-not $f) { "FAIL: install.ps1 has no function $want"; exit 1 }
    . ([scriptblock]::Create($f.Extent.Text))
}
$script:said = @()
function Log([string]$Text) { }
function Short([string]$Path) { return $Path }
function W([string]$Text, [string]$Fg = '', [switch]$NoNewline) { }
function Say([string]$Text) { $script:said += $Text }
function Say-Para([string]$Text) { $script:said += $Text }
$fail = 0
function Check([string]$Name, [bool]$Ok) { if ($Ok) { "PASS: $Name" } else { "FAIL: $Name"; $script:fail++ } }

$top = Join-Path ([IO.Path]::GetTempPath()) ('cinder-folder-test-' + [Guid]::NewGuid().ToString('N'))
$script:LocalAppData = Join-Path $top 'A long local folder'
$cinder = Join-Path $script:LocalAppData 'Cinder'
foreach ($d in "$cinder\app\sub", "$cinder\ptb", "$($script:LocalAppData)\Cinder2", "$top\else", "$top\gone") { New-Item -ItemType Directory -Path $d | Out-Null }
[IO.File]::WriteAllText("$top\a file", 'x')
foreach ($l in @("$top\to cinder", $cinder), @("$top\to app", "$cinder\app"), @("$top\to nowhere", "$top\gone"), @("$cinder\out", "$top\else")) {
    New-Item -ItemType Junction -Path $l[0] -Target $l[1] | Out-Null
}
Rename-Item -LiteralPath "$top\gone" 'gone2'   # what "to nowhere" led to
$Update = $false

# Dir, what it becomes; $null: refused, so the normal place
function Try-Dir([string]$Name, [string]$Folder, $Want, [string]$Side = 'stable') {
    $script:CinderHome = if ($Side -eq 'stable') { $cinder } else { Join-Path $cinder $Side }
    $normal = Join-Path $script:CinderHome 'phoenix'
    $script:Interactive = $false; $script:said = @(); $script:Dir = $script:OwnDir = $script:OwnedDefault = $Folder
    Check-Dir
    $to = if ($null -eq $Want) { $normal } else { $Want }
    Check $Name ($script:Dir.TrimEnd('\') -eq $to -and $script:OwnedDefault -eq $script:Dir -and $script:OwnDir -eq $script:Dir -and [bool]$script:said.Count -eq ($null -eq $Want))
}
Try-Dir 'the normal place' "$cinder\phoenix" "$cinder\phoenix"
Try-Dir 'the normal place, written differently' "$cinder\app\..\PHOENIX\" "$cinder\PHOENIX"
Try-Dir 'elsewhere' "$top\else" "$top\else"
Try-Dir 'elsewhere, not there yet' "$top\new\one" "$top\new\one"
Try-Dir 'a folder beside it with a longer name' "$($script:LocalAppData)\Cinder2\x" "$($script:LocalAppData)\Cinder2\x"
Try-Dir "Cinder's own folder itself" $cinder $null
foreach ($d in 'app', 'app\sub', 'app\new\one', 'app.prev', 'builds\x', 'mine', 'phoenix\sub', 'ptb\phoenix') { Try-Dir "in it: $d" "$cinder\$d" $null }
Try-Dir 'other case, slashes and dots' (($cinder.ToUpper() -replace '\\', '/') + '/x/../app') $null
Try-Dir 'a link to it' "$top\to cinder" $null
Try-Dir 'the normal place through a link' "$top\to cinder\phoenix" "$top\to cinder\phoenix"
Try-Dir 'through a link, not there yet' "$top\to app\new\one" $null
Try-Dir 'a link to nowhere' "$top\to nowhere\x" $null
Try-Dir 'a link in it that leads out' "$cinder\out\x" $null
Try-Dir 'a file' "$top\a file" $null
Try-Dir 'no folder at all' 'HKCU:\Software' $null
Try-Dir "PTB's normal place" "$cinder\ptb\phoenix" "$cinder\ptb\phoenix" 'ptb'
Try-Dir "stable's folder for PTB" "$cinder\phoenix" $null 'ptb'
$small = (New-Object -ComObject Scripting.FileSystemObject).GetFolder("$cinder\app").ShortPath
if ($small -match '~') { Try-Dir 'a short name' "$small\x" $null } else { 'SKIP: a short name (this drive has none)' }

# somebody to ask: again until one is good, enter for the normal place
foreach ($t in @('asks again', "$cinder\app`r`n`"$top\else`"`r`n", "$top\else", 2), @('enter', "`r`n", "$cinder\phoenix", 1), @('no more input', '', "$cinder\phoenix", 1)) {
    $script:CinderHome = $cinder; $script:Interactive = $true; $script:said = @(); $script:Dir = "$cinder\builds"; $script:OwnedDefault = $script:OwnDir = $script:Dir
    [Console]::SetIn([IO.StringReader]::new($t[1]))
    Check-Dir
    Check $t[0] ($script:Dir -eq $t[2] -and $script:OwnedDefault -eq $t[2] -and $script:OwnDir -eq $t[2] -and $script:said.Count -eq $t[3])
}
"what the test made is in $top"
exit $fail
