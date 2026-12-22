# Registers the scheduled map job (docs/map-schedule.md) with Windows Task Scheduler, for the user
# running this script. Inimi runs it himself, once, on the map build machine, after
# `python tools\mappipeline.py key-setup` as that same user. It is not run by anything else.
#
#   powershell -ExecutionPolicy Bypass -File tools\schedule\register-windows-task.ps1 `
#       -Root D:\map-job -CinderMin 0.39.0 [-To maps@example.com:/srv/maps] [-Every 6]
param(
    [Parameter(Mandatory)] [string] $Root,
    [Parameter(Mandatory)] [string] $CinderMin,
    [string] $To = '',
    [int] $Every = 6,                                   # hours between runs
    [string] $CleanOlderThan = '7d',                    # work\: packages and run folders this old go ('' keeps all)
    [string] $Python = (Get-Command python -ErrorAction Stop).Source,
    [string] $Repo = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path,
    [string] $Name = 'Cinder patch maps'
)
$ErrorActionPreference = 'Stop'
$job = Join-Path $Repo 'tools\mapjob.py'
$jobArgs = @("`"$job`"", '--root', "`"$Root`"", '--cinder-min', $CinderMin, '--key-store')
if ($To) { $jobArgs += @('--to', $To) }
if ($CleanOlderThan) { $jobArgs += @('--clean-older-than', $CleanOlderThan) }
$log = Join-Path $Root 'job.log'
# cmd /c so the job's output lands in job.log next to last-run.json
$action = New-ScheduledTaskAction -Execute 'cmd.exe' -WorkingDirectory $Repo `
    -Argument "/c `"`"$Python`" $($jobArgs -join ' ') >> `"$log`" 2>&1`""
$trigger = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(5) `
    -RepetitionInterval (New-TimeSpan -Hours $Every)
# The task runs as this user, because the DPAPI-protected key only opens for them. It runs while they
# are logged on: running logged off would mean giving Task Scheduler their Windows password.
$principal = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType Interactive -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Hours 3) `
    -StartWhenAvailable -DontStopIfGoingOnBatteries -AllowStartIfOnBatteries
New-Item -ItemType Directory -Force $Root | Out-Null
Register-ScheduledTask -TaskName $Name -Action $action -Trigger $trigger -Principal $principal -Settings $settings `
    -Description 'Builds, verifies, signs and publishes Cinder patch maps for new Discord builds (tools/mapjob.py)' | Out-Null
Write-Host "registered '$Name': every $Every h, log $log"
