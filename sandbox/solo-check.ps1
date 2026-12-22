# Windows Sandbox only. The caller operates the UI and records the result separately.
[CmdletBinding()]
param([ValidateRange(1,23)][int]$Case = 1, [switch]$DisposableGuest)

$ErrorActionPreference = 'Stop'
$cases = @(
    'ClearURLs','NoReplyMention','MessageClickActions','TextReplace','NoMaskedUrlPaste','GifPaste'
    'CharacterCounter','SendTimestamps','BetterFormatting','NoServerEmojis','FavoriteEmojiFirst'
    'JumpToTop','DontRoundMyTimestamps','BetterSearch','MemberCount','ServerListIndicators'
    'HideMedia','ImageLink','PictureInPicture','ViewRaw','ReverseImageSearch','ReplaceGoogleSearch','MessageLinkEmbeds'
)

function New-ProbeSettings([byte[]]$Original, [int]$Number) {
    $utf8 = [Text.UTF8Encoding]::new($false, $true)
    $state = ConvertFrom-Json -InputObject ($utf8.GetString($Original))
    if ($state.plugins -isnot [pscustomobject]) { throw 'settings' }
    # Require the first six (including outgoing transforms) and the target
    # to be off. Earlier sessions can still run with their original baseline.
    foreach ($key in ($cases[0..5] + $cases[$Number-1])) {
        $entry = $state.plugins.$key
        if ($null -ne $entry -and ($entry -isnot [pscustomobject] -or
            ($null -ne $entry.enabled -and $entry.enabled -isnot [bool]) -or $entry.enabled)) {
            throw 'baseline'
        }
    }
    # Preserve all unrelated options, especially list filters and redaction.
    $options = @{}
    $current = $state.plugins.($cases[$Number-1])
    if ($null -ne $current) {
        foreach ($prop in $current.PSObject.Properties) { $options[$prop.Name] = $prop.Value }
    }
    $options.enabled = $true
    switch ($Number) {
        2 {
            $options.userList = ''
            $options.roleList = ''
            $options.shouldPingListed = $true
            $options.inverseShiftReply = $false
        }
        3 {
            $options.enableDeleteOnClick = $false
            $options.enableDoubleClickToEdit = $true
            $options.enableDoubleClickToReply = $false
            $options.requireModifier = $false
        }
        4 {
            $options.stringRules = @(@{id='probe';name='';find='forgeblue';replace='forgegreen';onlyIfIncludes=''})
            $options.regexRules = @()
        }
        8 { $options.replaceMessageContents = $true }
        9 { $options.superscriptFormat = $true; $options.superscriptWrapper = '^^' }
        10 { $options.shownEmojis = 'onlyUnicode' }
        16 { $options.mode = 3 }
        20 { $options.stripSensitiveData = $true; $options.sortKeys = $true }
        22 { $options.replacementEngine = 'off' }
        23 { $options.automodEmbeds = 'always' }
    }
    $state.plugins | Add-Member -NotePropertyName $cases[$Number-1] -NotePropertyValue $options -Force
    $json = ConvertTo-Json -InputObject $state -Compress -Depth 64 -WarningAction Stop
    return ,$utf8.GetBytes($json)
}

function Write-ProbeState($Path, [byte[]]$Expected, [byte[]]$Replacement) {
    $temp = $Path + '.' + [IO.Path]::GetRandomFileName()
    try {
        [IO.File]::WriteAllBytes($temp, $Replacement)
        if (![Linq.Enumerable]::SequenceEqual([IO.File]::ReadAllBytes($Path), $Expected)) { throw 'changed' }
        # A writer can win between the comparison and Replace. Keep its file
        # for recovery inside the guest if we displaced unexpected settings.
        $saved = $temp + '.saved'
        [IO.File]::Replace($temp, $Path, $saved)
        if (![Linq.Enumerable]::SequenceEqual([IO.File]::ReadAllBytes($saved), $Expected)) { throw 'race' }
        [IO.File]::Delete($saved)
    } finally {
        if ([IO.File]::Exists($temp)) { [IO.File]::Delete($temp) }
    }
}

# Only examine complete new lines. A busy client, a truncated log or a JS error
# cannot be counted as evidence that the requested transition completed.
function Wait-ProbeEvent($Log, $Offset, $Plugin, $Event, $Attempts = 24, $RestoreAt = -1) {
    $stamp = '^\d\d:\d\d:\d\d\.\d{3} '
    for ($i = 0; $i -lt $Attempts; $i++) {
        $stream = [IO.File]::Open($Log, 'Open', 'Read', 'ReadWrite')
        try {
            $size = $stream.Length - $Offset
            if ($size -lt 0 -or $size -gt 1MB) { throw 'log' }
            $stream.Position = $Offset
            $bytes = [byte[]]::new($size)
            $count = $stream.Read($bytes, 0, $size)
            if ($count -ne $size) { throw 'short read' }
            $lines = [Text.Encoding]::UTF8.GetString($bytes, 0, $count).Split([char]10)
        } finally { $stream.Dispose() }
        $seen = ''
        $cursor = $Offset
        for ($j = 0; $j -lt $lines.Length - 1; $j++) {
            $start = $cursor
            $cursor += [Text.Encoding]::UTF8.GetByteCount($lines[$j]) + 1
            $line = $lines[$j].TrimEnd([char]13)
            if ($line -cmatch ($stamp + '(js error:|js warn: plugin .* failed to start|js: plugin .* did not start/stop|js: a call was cut off|settings: cannot write)')) {
                throw 'runtime'
            }
            if ($line -cmatch ($stamp + "js info: plugin $Plugin (started|stopped)$")) {
                if ($Matches[1] -eq 'stopped' -and $start -lt $RestoreAt) { throw 'early stop' }
                $seen += $Matches[1]
            }
        }
        if ($seen -ceq $Event) { return }
        if (!$Event.StartsWith($seen)) { throw 'unexpected event' }
        Start-Sleep -Milliseconds 500
    }
    throw 'unconfirmed'
}

function Invoke-SoloCheck($Directory, [int]$Number) {
    $path = Join-Path $Directory settings.json
    $log = Join-Path $Directory vpcore.log
    foreach ($item in $Directory,$path,$log) {
        if ([IO.File]::GetAttributes($item) -band [IO.FileAttributes]::ReparsePoint) { throw 'redirect' }
    }
    $plugin = $cases[$Number-1]
    if ([IO.FileInfo]::new($path).Length -gt 1MB) { throw 'profile' }
    $original = [IO.File]::ReadAllBytes($path)
    $active = New-ProbeSettings $original $Number
    $from = [IO.FileInfo]::new($log).Length
    Write-ProbeState $path $original $active
    try {
        Wait-ProbeEvent $log $from $plugin 'started'
        Write-Output "Case $Number START observed"
        $null = Read-Host 'Perform the numbered check, clean up, then press Enter'
    } finally {
        try { $restoreAt = [IO.FileInfo]::new($log).Length }
        finally { Write-ProbeState $path $active $original }
        if (![Linq.Enumerable]::SequenceEqual([IO.File]::ReadAllBytes($path), $original)) { throw 'restore' }
        Write-Output "Case $Number settings restored"
    }
    Wait-ProbeEvent $log $from $plugin 'startedstopped' -RestoreAt $restoreAt
    Write-Output "Case $Number STOP observed. Record the UI result separately."
}

if ($MyInvocation.InvocationName -eq '.') { return }
try {
    if (!$DisposableGuest -or [Environment]::OSVersion.Platform -ne 'Win32NT' -or
        [Environment]::UserName -ne 'WDAGUtilityAccount') { throw 'guest only' }
    $root = [Environment]::GetFolderPath('LocalApplicationData')
    if (!$root) { throw 'profile' }
    Invoke-SoloCheck (Join-Path $root Cinder) $Case
} catch {
    Write-Output "Case $Case INCOMPLETE. Check the guest and discard it before retrying."
    exit 1
}
