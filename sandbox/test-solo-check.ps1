# Run in a fresh PowerShell process. Uses only synthetic settings and log entries.
$ErrorActionPreference = 'Stop'
. "$PSScriptRoot/solo-check.ps1"
$dir = Join-Path ([IO.Path]::GetTempPath()) ([IO.Path]::GetRandomFileName())
$null = [IO.Directory]::CreateDirectory($dir)
$config = Join-Path $dir settings.json
$journal = Join-Path $dir vpcore.log
$base = '{"plugins":{"Other":{"enabled":true,"note":"private marker"},"TextReplace":{"enabled":false},"MessageLinkEmbeds":{"idList":"preserve","enabled":false}}}'
function Assert-Check($Good) { if (!$Good) { throw "Failed at $($MyInvocation.ScriptLineNumber)" } }
function Assert-Rejected([scriptblock]$Call) {
    try { & $Call } catch { return }
    throw "Accepted at $($MyInvocation.ScriptLineNumber)"
}
function Read-Host {
    $observed = ConvertFrom-Json -InputObject ([IO.File]::ReadAllText($config))
    Assert-Check ($observed.plugins.Other.note -ceq 'private marker')
    Assert-Check ($observed.plugins.$plugin.enabled -eq $true)
    Assert-Check ($observed.plugins.MessageLinkEmbeds.idList -ceq 'preserve')
    switch ($Number) {
        2 { Assert-Check ($observed.plugins.NoReplyMention.shouldPingListed -and !$observed.plugins.NoReplyMention.userList) }
        3 { Assert-Check (!$observed.plugins.MessageClickActions.enableDeleteOnClick) }
        8 { Assert-Check $observed.plugins.SendTimestamps.replaceMessageContents }
        9 { Assert-Check ($observed.plugins.BetterFormatting.superscriptWrapper -ceq '^^') }
        10 { Assert-Check ($observed.plugins.NoServerEmojis.shownEmojis -ceq 'onlyUnicode') }
        16 { Assert-Check ($observed.plugins.ServerListIndicators.mode -eq 3) }
        20 { Assert-Check $observed.plugins.ViewRaw.stripSensitiveData }
        22 { Assert-Check ($observed.plugins.ReplaceGoogleSearch.replacementEngine -ceq 'off') }
        23 { Assert-Check ($observed.plugins.MessageLinkEmbeds.automodEmbeds -ceq 'always') }
        4 { Assert-Check ($observed.plugins.TextReplace.stringRules[0].replace -ceq 'forgegreen') }
    }
    if ($mode -eq 'interrupt') { throw 'cancelled' }
    if ($mode -eq 'drift') { [IO.File]::WriteAllText($config, '{}') }
}
# Simulate a runtime observing the new settings before the helper checks each log event.
$reader = ${function:Wait-ProbeEvent}
function Wait-ProbeEvent($Log, $Offset, $Plugin, $Event, $RestoreAt = -1) {
    $verb = if ($Event -eq 'started') { 'started' } else { 'stopped' }
    [IO.File]::AppendAllText($Log, "03:04:05.001 js info: plugin $Plugin $verb" + [Environment]::NewLine)
    & $reader $Log $Offset $Plugin $Event 1 $RestoreAt
}
try {
    [IO.File]::WriteAllText($journal, "01:01:01.001 js error: private marker" + [Environment]::NewLine)
    $mode = 'normal'
    foreach ($n in 1..23) {
        [IO.File]::WriteAllText($config, $base)
        $result = @(Invoke-SoloCheck $dir $n)
        Assert-Check ($result.Count -eq 3 -and $result[2] -match 'STOP observed')
        Assert-Check (-not ($result -match 'private marker|Other'))
        Assert-Check ([Linq.Enumerable]::SequenceEqual([IO.File]::ReadAllBytes($config), [Text.Encoding]::UTF8.GetBytes($base)))
    }
    $mode = 'interrupt'
    Assert-Rejected { $null = Invoke-SoloCheck $dir 4 }
    Assert-Check ([Linq.Enumerable]::SequenceEqual([IO.File]::ReadAllBytes($config), [Text.Encoding]::UTF8.GetBytes($base)))
    $mode = 'drift'
    Assert-Rejected { $null = Invoke-SoloCheck $dir 4 }
    Assert-Check ([IO.File]::ReadAllText($config) -ceq '{}')
    foreach ($bad in 'invalid','{}','{"plugins":{"GifPaste":{"enabled":true}}}','{"plugins":{"TextReplace":{"enabled":"false"}}}') {
        [IO.File]::WriteAllText($config, $bad)
        Assert-Rejected { $null = Invoke-SoloCheck $dir 1 }
        Assert-Check ([IO.File]::ReadAllText($config) -ceq $bad)
    }
    $start = '01:02:03.004 js info: plugin ClearURLs started'
    $nl = [Environment]::NewLine
    foreach ($line in $start, "prefix $start$nl", "$start$nl$start$nl", "$start${nl}01:02:04.005 js error: private marker$nl", "01:02:04.005 js info: plugin Other started$nl") {
        [IO.File]::WriteAllText($journal, $line)
        Assert-Rejected { & $reader $journal 0 ClearURLs started 1 }
    }
    Assert-Rejected { & $reader $journal 50000 ClearURLs started 1 }
    $stop = '01:02:04.005 js info: plugin ClearURLs stopped'
    [IO.File]::WriteAllText($journal, "$start$nl$stop$nl")
    $end = [IO.FileInfo]::new($journal).Length
    Assert-Rejected { & $reader $journal 0 ClearURLs startedstopped 1 $end }
    & $reader $journal 0 ClearURLs startedstopped 1 ($start.Length + $nl.Length)
    '23 cases, interrupted run, concurrent edit, invalid baselines and log controls passed.'
} finally { [IO.Directory]::Delete($dir, $true) }
