# Scans the final files with Windows Defender on its normal settings. Only on GitHub's own runners.
#   pwsh -File install/tests/check_defender.ps1 -Folder DIST
# GitHub's image turns most of Defender off and excludes whole drives. This turns it on again, proves with the standard
# harmless test file (EICAR) that it finds something, and only then scans. Exit code 0: scanned, nothing found. 1: something
# was found. 3: NOT RUN, Defender couldn't be brought to normal settings. That is never a pass.
# The cloud part stays off: it would send files that aren't released yet to Microsoft.
param([Parameter(Mandatory)][string]$Folder)
$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted') { 'refused: this changes the settings of Windows Defender. Only on GitHub Actions'; exit 2 }
$Folder = (Resolve-Path -LiteralPath $Folder).Path
$files = @(Get-ChildItem -LiteralPath $Folder -File -Recurse)
if (-not $files) { "$Folder has no files"; exit 2 }

function Exit-NotRun([string]$Why) { "::error::NOT RUN: $Why"; exit 3 }
function Show-Defender {
    Get-MpComputerStatus | Format-List AMRunningMode, AMServiceEnabled, RealTimeProtectionEnabled, BehaviorMonitorEnabled, IoavProtectionEnabled, AntivirusSignatureVersion, AntivirusSignatureLastUpdated | Out-String
    Get-MpPreference | Format-List ExclusionPath, DisableRealtimeMonitoring, DisableArchiveScanning, PUAProtection, MAPSReporting, SubmitSamplesConsent | Out-String
}
try {
    'As the image has it:'; Show-Defender
    $old = (Get-MpPreference).ExclusionPath
    if ($old) { Remove-MpPreference -ExclusionPath $old }
    Set-MpPreference -DisableRealtimeMonitoring $false -DisableBehaviorMonitoring $false -DisableIOAVProtection $false -DisableScriptScanning $false -DisableArchiveScanning $false -PUAProtection Enabled -MAPSReporting Disabled -SubmitSamplesConsent NeverSend
    Update-MpSignature
    'As it is for this scan:'; Show-Defender
    $status = Get-MpComputerStatus
    $now = Get-MpPreference
} catch { Exit-NotRun "Defender can't be set here: $($_.Exception.Message)" }
if ($status.AMRunningMode -ne 'Normal' -or -not $status.RealTimeProtectionEnabled -or $now.ExclusionPath) { Exit-NotRun 'Defender is not on its normal settings' }
if ($now.MAPSReporting -ne 0 -or $now.SubmitSamplesConsent -ne 2) { Exit-NotRun 'the cloud part of Defender is not off, so it could send the files to Microsoft' }

$engine = Get-ChildItem -Path "$env:ProgramData\Microsoft\Windows Defender\Platform\*\MpCmdRun.exe" -ErrorAction SilentlyContinue | Sort-Object LastWriteTime | Select-Object -Last 1 -ExpandProperty FullName
if (-not $engine) { $engine = "$env:ProgramFiles\Windows Defender\MpCmdRun.exe" }
# MpCmdRun -Scan: 0 nothing found, 2 something found (or an error, which the text says)
function Invoke-Scan([string]$Path) { & $engine -Scan -ScanType 3 -File $Path -DisableRemediation | Out-Host; $LASTEXITCODE }

$proof = Join-Path $env:RUNNER_TEMP ('proof-' + [Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $proof | Out-Null
$sample = Join-Path $proof 'sample.com'
# in two parts, so that this script isn't a finding itself
$text = 'X5O!P%@AP[4\PZX54(P^)7CC)7}$' + 'EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*'
$caught = $false
try { [IO.File]::WriteAllText($sample, $text); $caught = (Invoke-Scan $sample) -eq 2 } catch [IO.IOException], [UnauthorizedAccessException] { $caught = $true }
if (-not $caught -and (Test-Path -LiteralPath $sample)) { Exit-NotRun 'Defender did not find the harmless test file' }

$before = $files | Get-FileHash -Algorithm SHA256
$code = Invoke-Scan $Folder
$gone = @($before | Where-Object { -not (Test-Path -LiteralPath $_.Path) })
$found = @(Get-MpThreatDetection | Where-Object { ($_.Resources -join "`n").Contains($Folder) })
if ($code -ne 0 -or $gone -or $found) { "::error::Defender found something in the final files (code $code, $($gone.Count) files gone, $($found.Count) findings)"; $found | Format-List | Out-String; exit 1 }
"Nothing found in $($files.Count) files:"
$before | ForEach-Object { "$($_.Hash.ToLower())  $([IO.Path]::GetRelativePath($Folder, $_.Path))" }
exit 0
