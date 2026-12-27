# Scans the final files with Windows Defender on its normal settings. Only on GitHub's own runners.
#   pwsh -File install/tests/check_defender.ps1 -Folder DIST
# GitHub's image turns most of Defender off and excludes whole drives. This turns it on again, proves with the standard
# harmless test file (EICAR) that it finds something, and only then scans. The result is the first line of the job's summary:
#   CLEAN (exit code 0): scanned on disk with real-time protection on, nothing found.
#   FOUND (1): a detection names a final file.
#   NOT COMPLETE (3): the scan found nothing, but some required protection was unavailable.
#   NOT RUN (3): the files were not scanned, or not reliably.
# Only CLEAN is a pass. Cinder isn't started here, so none of them says what Defender does while it runs.
# The cloud part stays off: it would send files that aren't released yet to Microsoft.
param([Parameter(Mandatory)][string]$Folder)
$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted') { 'refused: this changes the settings of Windows Defender. Only on GitHub Actions'; exit 2 }

# The decisions. They change nothing and ask nobody (test_check_defender.ps1).
function Test-Live($Status) { [bool]($Status.RealTimeProtectionEnabled -and $Status.BehaviorMonitorEnabled -and $Status.IoavProtectionEnabled) }
# Windows takes the settings at once, but starts the protection a while later. $Look gives Defender's status, $Clock the seconds since the beginning.
function Wait-Live([scriptblock]$Look, [scriptblock]$Clock, [scriptblock]$Nap, [int]$Limit = 60) {
    while ($true) {
        $live = Test-Live (& $Look)
        $at = & $Clock
        if ($live -or $at -ge $Limit) { return @{ live = $live; seconds = [Math]::Round($at, 1) } }
        & $Nap
    }
}
# Why a scan would say nothing or isn't allowed, or ''
function Get-Blocker($Status, $Settings) {
    if ($Status.AMRunningMode -ne 'Normal') { return "Defender's mode is '$($Status.AMRunningMode)', not Normal" }
    if ($Settings.ExclusionPath) { return "Defender still leaves folders out: $($Settings.ExclusionPath -join ', ')" }
    if ($Settings.MAPSReporting -ne 0 -or $Settings.SubmitSamplesConsent -ne 2) { return 'the cloud part of Defender is not off, so it could send the files to Microsoft' }
    ''
}
# Require a detection for this exact path. Neither a write error nor exit code 2
# distinguishes a detection from an unrelated failure.
function Test-DetectionPath($Detection, [string]$Path) {
    foreach ($resource in $Detection.Resources) {
        if (($resource -replace '^(?:file|containerfile):_?', '') -ieq $Path) { return $true }
    }
    return $false
}
function Get-Verdict([int]$Code, [int]$Gone, [int]$Findings, [bool]$Live, [int]$Files) {
    if ($Findings) { return @{ exit = 1; line = "FOUND: Defender reported something in the final files (code $Code, $Gone files gone, $Findings findings)." } }
    if ($Gone) { return @{ exit = 3; line = "NOT RUN: $Gone files disappeared without a confirmed detection." } }
    if ($Code -ne 0) { return @{ exit = 3; line = "NOT RUN: the scan of the final files ended with code $Code, so it says nothing about them." } }
    if (-not $Live) { return @{ exit = 3; line = "NOT COMPLETE: $Files files were scanned on disk and nothing was found. At least one required protection was unavailable (real-time, behaviour or download monitoring)." } }
    @{ exit = 0; line = "CLEAN: $Files files were scanned on disk with real-time protection on, and nothing was found. Not checked: Cinder while it runs, and the cloud part of Defender." }
}

function Exit-With([int]$Code, [string]$Line) {
    $Line = $Line -replace '\s+', ' '     # (one line, also with an error of Windows in it)
    if ($env:GITHUB_STEP_SUMMARY) { Add-Content -LiteralPath $env:GITHUB_STEP_SUMMARY -Value "**Windows Defender: $Line**" -Encoding utf8 }
    if ($Code) { "::error::$Line" } else { $Line }
    exit $Code
}
function Exit-NotRun([string]$Why) { Exit-With 3 "NOT RUN: $Why" }
trap { Exit-NotRun "an error before the result: $($_.Exception.Message)" }     # (else it would end with 1, like something found)

$Folder = (Resolve-Path -LiteralPath $Folder).Path
$files = @(Get-ChildItem -LiteralPath $Folder -File -Recurse)
if (-not $files) { Exit-NotRun "$Folder has no files" }
$before = $files | Get-FileHash -Algorithm SHA256     # (now: real-time protection can take a file away as soon as it is on)
function Show-Defender {
    Get-MpComputerStatus | Format-List AMRunningMode, AMServiceEnabled, RealTimeProtectionEnabled, BehaviorMonitorEnabled, IoavProtectionEnabled, AntivirusSignatureVersion, AntivirusSignatureLastUpdated | Out-String
    Get-MpPreference | Format-List ExclusionPath, DisableRealtimeMonitoring, DisableArchiveScanning, PUAProtection, MAPSReporting, SubmitSamplesConsent | Out-String
}
try {
    'As the image has it:'; Show-Defender
    $old = (Get-MpPreference).ExclusionPath
    if ($old) { Remove-MpPreference -ExclusionPath $old }
    Set-MpPreference -DisableRealtimeMonitoring $false -DisableBehaviorMonitoring $false -DisableIOAVProtection $false -DisableScriptScanning $false -DisableArchiveScanning $false -PUAProtection Enabled -MAPSReporting Disabled -SubmitSamplesConsent NeverSend
    $watch = [Diagnostics.Stopwatch]::StartNew()
    Update-MpSignature
    $wait = Wait-Live { Get-MpComputerStatus } { $watch.Elapsed.TotalSeconds } { Start-Sleep -Seconds 2 }
    "Real-time protection, behaviour monitoring and the check of downloads: $(if ($wait.live) { 'all on' } else { 'NOT all on' }), $($wait.seconds) s after the settings were made"
    'As it is for this scan:'; Show-Defender
    $status = Get-MpComputerStatus
    $now = Get-MpPreference
} catch { Exit-NotRun "Defender can't be set here: $($_.Exception.Message)" }
$why = Get-Blocker $status $now
if ($why) { Exit-NotRun $why }
$live = Test-Live $status

$engine = Get-ChildItem -Path "$env:ProgramData\Microsoft\Windows Defender\Platform\*\MpCmdRun.exe" -ErrorAction SilentlyContinue | Sort-Object LastWriteTime | Select-Object -Last 1 -ExpandProperty FullName
if (-not $engine) { $engine = "$env:ProgramFiles\Windows Defender\MpCmdRun.exe" }
function Invoke-Scan([string]$Path) { & $engine -Scan -ScanType 3 -File $Path -DisableRemediation | Out-Host; $LASTEXITCODE }

$proof = Join-Path $env:RUNNER_TEMP ('proof-' + [Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $proof | Out-Null
$sample = Join-Path $proof 'sample.com'
# in two parts, so that this script isn't a finding itself
$text = 'X5O!P%@AP[4\PZX54(P^)7CC)7}$' + 'EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*'
try {
    [IO.File]::WriteAllText($sample, $text)
    $proofCode = Invoke-Scan $sample
} catch [IO.IOException], [UnauthorizedAccessException] {
    $proofCode = 'file unavailable'
}
# Real-time protection can act before the explicit scan. Allow time for its report.
for ($attempt = 0; $attempt -lt 6; $attempt++) {
    if ($attempt) { Start-Sleep -Seconds 2 }
    $proofHits = @(Get-MpThreatDetection | Where-Object { Test-DetectionPath $_ $sample })
    if ($proofHits.Count) { break }
}
if (-not $proofHits.Count) { Exit-NotRun "no confirmed detection for the test file ($proofCode)" }

$code = Invoke-Scan $Folder
$gone = @($before | Where-Object { -not (Test-Path -LiteralPath $_.Path) })
$found = @(foreach ($hit in Get-MpThreatDetection) {
    foreach ($file in $files) {
        if (Test-DetectionPath $hit $file.FullName) { $hit; break }
    }
})
if ($found) { $found | Format-List | Out-String }
$before | ForEach-Object { "$($_.Hash.ToLower())  $([IO.Path]::GetRelativePath($Folder, $_.Path))" }
$verdict = Get-Verdict $code $gone.Count $found.Count $live $files.Count
Exit-With $verdict.exit $verdict.line
