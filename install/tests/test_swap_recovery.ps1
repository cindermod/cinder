# Unit test of install.ps1's App-Leftovers: an app swap cut short between its two renames (no app\,
# the old Cinder aside as app.old or app.prev) is put back before anything reads app\. Loads the
# functions from the script's syntax tree and runs them on temp folders, so nothing of the
# installer runs and nothing outside the temp folder is touched.
#   pwsh -NoProfile -File install/tests/test_swap_recovery.ps1
# It deletes those again, so nothing below runs on a PC that somebody uses: only on GitHub Actions, or in a virtual machine
# made for this whose user is called "cinder".
if (-not ($env:GITHUB_ACTIONS -eq 'true' -and $env:RUNNER_ENVIRONMENT -eq 'github-hosted' -and $env:USERNAME -eq 'runneradmin') -and
    ((Get-CimInstance Win32_ComputerSystem).Model -ne 'Virtual Machine' -or $env:USERNAME -ne 'cinder')) {
    'refused: only on GitHub Actions, or in a virtual machine for tests with the user "cinder"'; exit 2
}
$script = Join-Path $PSScriptRoot '..\install.ps1'
$err = $null
$ast = [System.Management.Automation.Language.Parser]::ParseFile((Resolve-Path $script), [ref]$null, [ref]$err)
. (Join-Path $PSScriptRoot 'copied.ps1'); . ([scriptblock]::Create((Not-Copied $ast)))
$CinderUnfinished = 'install-unfinished'; $Uninstall = $CheckUpdate = $false
foreach ($name in 'Is-Unfinished', 'Restore-OldApp', 'Lock-Held', 'App-Leftovers', 'Move-Whole', 'Held-File', 'Files-In', 'Join-Halves', 'Only-In', 'Remove-Hollow', 'Raw-Path', 'Is-There', 'Is-Link') {
    $f = $ast.Find({ param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq $name }, $true)
    if (-not $f) { "FAIL: install.ps1 has no function $name"; exit 1 }
    . ([scriptblock]::Create($f.Extent.Text))
}
$script:logged = @(); $script:Away = $null
function Log([string]$Text) { $script:logged += $Text }
function Act([string]$What, [scriptblock]$Do, [string]$Real) { $script:logged += "+ $What"; & $Do }

$fail = 0
function Check([string]$Name, [bool]$Ok) {
    if ($Ok) { "PASS: $Name" } else { "FAIL: $Name"; $script:fail++ }
}
function New-Home([string[]]$Folders) {
    $h = Join-Path ([IO.Path]::GetTempPath()) ('cinder-swap-test-' + [Guid]::NewGuid().ToString('N').Substring(0, 8))
    foreach ($d in $Folders) {
        $p = Join-Path $h $d
        New-Item -ItemType Directory -Force -Path $p | Out-Null
        if ($d -ne 'app.partial') { [IO.File]::WriteAllText((Join-Path $p 'Cinder.exe'), "MZ $d") }
    }
    $script:CinderHome = $h; $script:AppDir = Join-Path $h 'app'; $script:logged = @()
    return $h
}
function App-Is([string]$Was) {
    $exe = Join-Path $script:AppDir 'Cinder.exe'
    return (Test-Path -LiteralPath $exe) -and ([IO.File]::ReadAllText($exe) -eq "MZ $Was")
}

# killed inside Put-App: the old app is app.old
$h = New-Home @('app.old'); App-Leftovers
Check 'app.old goes back to app' ((App-Is 'app.old') -and -not (Test-Path -LiteralPath "$h\app.old"))
Check 'and the log says why' ([bool]($script:logged | Where-Object { $_ -like '*a swap was cut short*' }))
Remove-Item -LiteralPath $h -Recurse -Force

# killed inside the self-update's swap_in: the old app is app.prev
$h = New-Home @('app.prev'); App-Leftovers
Check 'app.prev goes back to app' ((App-Is 'app.prev') -and -not (Test-Path -LiteralPath "$h\app.prev"))
Remove-Item -LiteralPath $h -Recurse -Force

# both: app.old is the newer one (app.prev is what an earlier self-update kept)
$h = New-Home @('app.old', 'app.prev'); App-Leftovers
Check 'app.old before app.prev' ((App-Is 'app.old') -and (Test-Path -LiteralPath "$h\app.prev\Cinder.exe"))
Remove-Item -LiteralPath $h -Recurse -Force

# an app.old without Cinder.exe is not a Cinder: app.prev is used
$h = New-Home @('app.prev'); New-Item -ItemType Directory -Force -Path "$h\app.old" | Out-Null; App-Leftovers
Check 'an app.old without Cinder.exe is skipped' ((App-Is 'app.prev') -and (Test-Path -LiteralPath "$h\app.old"))
Remove-Item -LiteralPath $h -Recurse -Force

# Cinder's folder is a link to somebody else's (Linked-Elsewhere): nothing in there moves
$h = New-Home @('app.old'); $script:Away = 'D:\theirs'; App-Leftovers; $script:Away = $null
Check 'somebody else''s folder: nothing moves' ((Test-Path -LiteralPath "$h\app.old") -and -not (Test-Path -LiteralPath "$h\app"))
Remove-Item -LiteralPath $h -Recurse -Force

# an older install.ps1 stopped halfway while it moved app to app.old: some files are in each, somebody's own too
$h = New-Home @('app.old')
foreach ($n in 'app.old\cinder-files.txt', 'app.old\_internal\a.dll', 'app.old\mine\a.txt', 'app\_internal\b.dll', 'app\mine\b.txt', 'app\version.txt') {
    New-Item -ItemType Directory -Force -Path (Split-Path "$h\$n") | Out-Null; [IO.File]::WriteAllText("$h\$n", $n) }
App-Leftovers
$there = @(Get-ChildItem -LiteralPath $h -Recurse -File | ForEach-Object { $_.FullName.Substring($h.Length + 1) })
$want = 'app\Cinder.exe', 'app\cinder-files.txt', 'app\version.txt', 'app\_internal\a.dll', 'app\_internal\b.dll', 'app\mine\a.txt', 'app\mine\b.txt'
Check 'both halves are one Cinder again' (-not (Compare-Object $there $want) -and (App-Is 'app.old'))
Check 'and app.old is gone' (-not (Test-Path -LiteralPath "$h\app.old"))
Remove-Item -LiteralPath $h -Recurse -Force

# app there: nothing moves
$h = New-Home @('app', 'app.old', 'app.prev'); App-Leftovers
Check 'app there: nothing moves' ((App-Is 'app') -and (Test-Path -LiteralPath "$h\app.old") -and (Test-Path -LiteralPath "$h\app.prev") -and $script:logged.Count -eq 0)
Remove-Item -LiteralPath $h -Recurse -Force

# nothing aside: nothing to do (a first install)
$h = New-Home @(); New-Item -ItemType Directory -Force -Path $h | Out-Null; App-Leftovers
Check 'nothing aside: nothing done' (-not (Test-Path -LiteralPath "$h\app") -and $script:logged.Count -eq 0)
Remove-Item -LiteralPath $h -Recurse -Force

# a self-update holds update.lock (as launcher/updater.py's file_lock does: the first byte): left to it
$h = New-Home @('app.prev')
$lock = [IO.File]::Open((Join-Path $h 'update.lock'), 'OpenOrCreate', 'ReadWrite', 'ReadWrite, Delete')
$lock.Lock(0, 1)
App-Leftovers
Check 'update.lock held: left to the self-update' (-not (Test-Path -LiteralPath "$h\app") -and (Test-Path -LiteralPath "$h\app.prev\Cinder.exe"))
$lock.Unlock(0, 1); $lock.Dispose()
Check 'Lock-Held sees the lock gone' (-not (Lock-Held (Join-Path $h 'update.lock')))
App-Leftovers
Check 'once it is released, app.prev goes back' (App-Is 'app.prev')
Remove-Item -LiteralPath $h -Recurse -Force

# it runs before Detect-System reads app\version.txt, except for -OnlyShortcuts, which changes no app
$text = Get-Content -LiteralPath $script -Raw
Check 'Main runs App-Leftovers before Detect-System, and only -OnlyShortcuts leaves it out' ($text -match '\n\s*if \(-not \$OnlyShortcuts\) \{ App-Leftovers \}\r?\n\s*Detect-System')
exit $fail
