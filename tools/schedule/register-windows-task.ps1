# Registers the scheduled map job (docs/map-schedule.md) with Windows Task Scheduler, for the user
# running this script. The job makes unsigned maps and nothing else, and it reads files from the
# internet. So run this as a Windows user of its own: a standard user (no administrator) without the
# map signing key and without a login to the map server. Nothing else runs this script.
#
#   powershell -ExecutionPolicy Bypass -File tools\schedule\register-windows-task.ps1 `
#       -Root D:\map-job -CinderMin 0.39.0 [-Every 6]
param(
    [Parameter(Mandatory)] [string] $Root,
    [Parameter(Mandatory)] [string] $CinderMin,
    [int] $Every = 6,                                   # hours between runs
    [string] $CleanOlderThan = '7d',                    # work\: packages and run folders this old go ('' keeps all)
    [string] $Python = (Get-Command python -ErrorAction Stop).Source,
    [string] $Repo = '',                                # the Cinder checkout (this one)
    [string] $Name = 'Cinder patch maps'
)
$ErrorActionPreference = 'Stop'
# Not as a default above: with -File, Windows PowerShell 5.1 has no $PSScriptRoot there yet
if (-not $Repo) { $Repo = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path }
$key = Join-Path $env:LOCALAPPDATA 'Cinder\map-signing\key.dpapi'
if ((Test-Path $key) -or (Test-Path "$key.elsewhere")) {
    throw "The user $env:USERNAME has the map signing key. The job reads files from the internet: register it as a user without the key."
}
$job = Join-Path $Repo 'tools\mapjob.py'
$jobArgs = @("`"$job`"", '--root', "`"$Root`"", '--cinder-min', $CinderMin)
if ($CleanOlderThan) { $jobArgs += @('--clean-older-than', $CleanOlderThan) }
$log = Join-Path $Root 'job.log'
# cmd /c so the job's output lands in job.log next to last-run.json
$action = New-ScheduledTaskAction -Execute 'cmd.exe' -WorkingDirectory $Repo `
    -Argument "/c `"`"$Python`" $($jobArgs -join ' ') >> `"$log`" 2>&1`""
$trigger = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(5) `
    -RepetitionInterval (New-TimeSpan -Hours $Every)
# It runs while this user is logged on: running logged off would mean giving Task Scheduler their
# Windows password.
$principal = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType Interactive -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Hours 3) `
    -StartWhenAvailable -DontStopIfGoingOnBatteries -AllowStartIfOnBatteries
New-Item -ItemType Directory -Force $Root | Out-Null
Register-ScheduledTask -TaskName $Name -Action $action -Trigger $trigger -Principal $principal -Settings $settings `
    -Description 'Makes unsigned Cinder patch maps for new Discord builds (tools/mapjob.py)' | Out-Null
Write-Host "registered '$Name': every $Every h, log $log"
