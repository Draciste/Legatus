# Hidden Windows pwsh can emit OEM instead of UTF-8. In a direct script process,
# use a UTF-8 pipe writer without changing console code pages or the calling shell.
if ($IsWindows -and [Console]::IsOutputRedirected -and [Console]::Out.Encoding.CodePage -ne 65001) {
    & {
        param([string]$Caller)
        $argv = [Environment]::GetCommandLineArgs()
        for ($i = 1; $i -lt $argv.Length; $i++) {
            if ($argv[$i] -in '-Command','-c','-EncodedCommand','-CommandWithArgs') { break }
            if ($argv[$i] -notin '-File','-f') { continue }
            if ($i + 1 -lt $argv.Length -and $Caller -and $PWD.Provider.Name -eq 'FileSystem' -and
                [IO.Path]::GetFullPath($argv[$i+1], $PWD.ProviderPath) -eq $Caller) {
                $writer = [IO.StreamWriter]::new([Console]::OpenStandardOutput(),[Text.UTF8Encoding]::new($false))
                $writer.AutoFlush = $true
                [Console]::SetOut($writer)
            }
            break
        }
    } $MyInvocation.PSCommandPath
}

function Assert-OpenAiJsonMembers([Text.Json.JsonElement]$Element, [switch]$Recursive) {
    if ($Element.ValueKind -eq 'Object') {
        $keys = [Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
        foreach ($property in $Element.EnumerateObject()) {
            if (!$keys.Add($property.Name)) { throw 'Ambiguous duplicate JSON member.' }
            if ($Recursive) { Assert-OpenAiJsonMembers $property.Value -Recursive }
        }
    } elseif ($Recursive -and $Element.ValueKind -eq 'Array') {
        foreach ($item in $Element.EnumerateArray()) { Assert-OpenAiJsonMembers $item -Recursive }
    }
}

function ConvertFrom-OpenAiJsonObject([string]$Text, [int]$Depth = 16, [string[]]$PreserveStrings = @()) {
    $document = [Text.Json.JsonDocument]::Parse($Text, [Text.Json.JsonDocumentOptions]@{MaxDepth=$Depth})
    try {
        if ($document.RootElement.ValueKind -ne 'Object') { throw 'Expected a JSON object.' }
        Assert-OpenAiJsonMembers $document.RootElement -Recursive
        $values = ConvertFrom-Json -InputObject $Text -AsHashtable -Depth $Depth
        # Older PowerShell versions infer local DateTime values and discard offsets.
        foreach ($name in $PreserveStrings) {
            $raw = [Text.Json.JsonElement]::new()
            if ($document.RootElement.TryGetProperty($name, [ref]$raw) -and $raw.ValueKind -eq 'String') {
                $values[$name] = $raw.GetString()
            }
        }
        $values
    } finally { $document.Dispose() }
}

function Test-OpenAiExactCount([Text.Json.JsonElement]$Element, [ref]$Value) {
    if ($Element.ValueKind -ne 'Number') { return $false }
    $count = 0L
    if (!$Element.TryGetInt64([ref]$count)) {
        $text = $Element.GetRawText()
        if ($text -notmatch '\A(-?)(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?\z') { return $false }
        $fraction = [string]$Matches[3]
        $digits = ($Matches[2] + $fraction).TrimStart('0')
        if ($digits.Length) {
            if ($Matches[1]) { return $false }
            $exponent = 0
            if ($Matches[4] -and ![int]::TryParse($Matches[4], [ref]$exponent)) { return $false }
            $significant = $digits.TrimEnd('0')
            $scale = [long]$exponent - $fraction.Length + $digits.Length - $significant.Length
            if ($scale -lt 0 -or $significant.Length + $scale -gt 16) { return $false }
            $count = [long]($significant + ('0' * [int]$scale))
        }
    }
    if ($count -lt 0 -or $count -gt 9007199254740991L) { return $false }
    $Value.Value = $count
    return $true
}

function Get-OpenAiBatchCountIssue([Text.Json.JsonElement]$Batch) {
    $counts = [Text.Json.JsonElement]::new()
    $seen = $false
    foreach ($property in $Batch.EnumerateObject()) {
        if ($property.Name -cne 'request_counts') { continue }
        if ($seen) { return 'count-ambiguous' }
        $seen = $true
        $counts = $property.Value
    }
    if (!$seen) { return }
    if ($counts.ValueKind -ne 'Object') { return 'count-format' }
    try { Assert-OpenAiJsonMembers $counts } catch { return 'count-ambiguous' }
    $numbers = @{}
    foreach ($key in 'total','completed','failed') {
        $field = [Text.Json.JsonElement]::new()
        $value = 0L
        if (!$counts.TryGetProperty($key, [ref]$field) -or !(Test-OpenAiExactCount $field ([ref]$value))) { return 'count-format' }
        $numbers[$key] = $value
    }
    $status = [Text.Json.JsonElement]::new()
    $completed = $Batch.TryGetProperty('status', [ref]$status) -and $status.ValueKind -eq 'String' -and $status.GetString() -ceq 'completed'
    $remaining = $numbers.total - $numbers.completed - $numbers.failed
    if ($remaining -lt 0 -or ($completed -and $remaining -ne 0)) { return 'count-total' }
}

function Read-OpenAiLocalBytes([string]$Path, [int]$Limit, [switch]$LiveJournal) {
    $share = if ($LiveJournal) { [IO.FileShare]::ReadWrite -bor [IO.FileShare]::Delete } else { [IO.FileShare]::Read }
    $file = [IO.File]::Open($Path, 'Open', 'Read', $share)
    try {
        $initialLength = $file.Length
        if ($initialLength -gt $Limit) { throw 'Local evidence exceeds its byte limit.' }
        $bytes = [byte[]]::new([int]$initialLength)
        $offset = 0
        while ($offset -lt $bytes.Length) {
            $count = $file.Read($bytes, $offset, $bytes.Length - $offset)
            if (!$count) { break }
            $offset += $count
        }
        if (!$LiveJournal -and ($offset -ne $initialLength -or $file.Length -ne $initialLength)) {
            throw 'Local evidence changed while it was read.'
        }
        @{ bytes = $bytes; length = $offset }
    } finally { $file.Dispose() }
}

function Read-OpenAiLocalText([string]$Path, [int]$Limit) {
    $source = Read-OpenAiLocalBytes $Path $Limit
    [Text.UTF8Encoding]::new($false, $true).GetString($source.bytes).TrimStart([char]0xfeff)
}

function Get-OpenAiZonedTimestamp($Value) {
    if ($Value -is [DateTimeOffset]) {
        if ($Value -le [DateTimeOffset]::UtcNow) { return $Value.ToUniversalTime().ToString('o') }
        return
    }
    if ($Value -is [DateTime] -and $Value.Kind -ne [DateTimeKind]::Unspecified) {
        if ($Value.ToUniversalTime() -le [DateTime]::UtcNow) { return $Value.ToUniversalTime().ToString('o') }
        return
    }
    if ($Value -isnot [string] -or $Value -cnotmatch 'T.+(?:Z|[+-]\d\d:\d\d)\z') { return }
    $parsed = [DateTimeOffset]::MinValue
    if ([DateTimeOffset]::TryParse($Value,[Globalization.CultureInfo]::InvariantCulture,
        [Globalization.DateTimeStyles]::None,[ref]$parsed) -and $parsed -le [DateTimeOffset]::UtcNow) {
        return $parsed.ToUniversalTime().ToString('o')
    }
}
function Read-OpenAiStableInstructions([string]$Path) {
    $item = Get-Item -LiteralPath $Path
    if ($item.PSProvider.Name -ne 'FileSystem' -or $item.PSIsContainer) {
        throw 'Expected a stable instructions text file up to 1 MiB.'
    }
    Read-OpenAiLocalText $item.FullName 1MB
}

# Keep the absence of an optional echo distinct from an explicit null.
function Get-OpenAiResponseHistory([System.Text.Json.JsonElement]$Root) {
    $out = @{}
    foreach ($pair in @(@('previous_response_id','previousResponse','resp'), @('conversation','conversation','conv'))) {
        $raw = [System.Text.Json.JsonElement]::new()
        if (!$Root.TryGetProperty($pair[0],[ref]$raw)) { continue }
        if ($raw.ValueKind -eq 'Null') { $out[$pair[1]] = $null; continue }
        if ($raw.ValueKind -eq 'Object' -and $pair[1] -eq 'conversation') {
            Assert-OpenAiJsonMembers $raw
            $raw = $raw.GetProperty('id')
        }
        if ($raw.ValueKind -ne 'String' -or $raw.GetString() -cnotmatch ('\A' + $pair[2] + '_[A-Za-z0-9_-]{1,235}\z')) {
            throw 'Invalid response history ID.'
        }
        $out[$pair[1]] = $raw.GetString()
    }
    if ($out['previousResponse'] -and $out['conversation']) { throw 'Ambiguous response history.' }
    return $out
}

function Set-OpenAiResponseScope($Receipt, [System.Text.Json.JsonElement]$Root, $RequestHistory, $DesiredStore, $DesiredModel, [bool]$NewRequest = $false) {
    $value = [System.Text.Json.JsonElement]::new()
    if ($DesiredStore -is [bool]) {
        $Receipt.storeRequested = $DesiredStore
        $Receipt.storeVerification = 'not-reported'
    }
    if ($Root.TryGetProperty('store',[ref]$value) -and $value.ValueKind -ne 'Null') {
        if ($value.ValueKind -notin 'True','False') { $Receipt.storeVerification = 'conflicting' }
        else {
            $Receipt.storeObserved = $value.GetBoolean()
            if ($DesiredStore -is [bool]) {
                $Receipt.storeVerification = if ($DesiredStore -eq $Receipt.storeObserved) { 'matching' } else { 'conflicting' }
            }
        }
    }
    $identifier = '\A[A-Za-z0-9_][A-Za-z0-9_.:-]{0,255}\z'
    if ($DesiredModel -cmatch $identifier) { $Receipt.requestedModel = $DesiredModel }
    if ($Root.TryGetProperty('model',[ref]$value) -and $value.ValueKind -ne 'Null') {
        if ($value.ValueKind -ne 'String' -or $value.GetString() -cnotmatch $identifier) {
            $Receipt.modelVerification = 'invalid-report'
        } else { $Receipt.reportedModel = $value.GetString() }
    }
    if ($Receipt['requestedModel'] -and !$Receipt['modelVerification']) {
        $Receipt.modelVerification = if (!$Receipt['reportedModel']) { 'not-reported' }
            elseif ($Receipt.requestedModel -cne $Receipt.reportedModel) { 'different-identifier' }
            else { 'exact' }
    }
    if ($null -eq $RequestHistory) { $RequestHistory = @{} }
    try { $reported = Get-OpenAiResponseHistory $Root }
    catch {
        $Receipt.historyIssue = 'invalid-report'
        $Receipt.historyVerification = 'conflicting'
        return
    }
    foreach ($name in 'previousResponse','conversation') {
        if ($reported.ContainsKey($name)) { $Receipt[$name+'Observed'] = $reported[$name] }
        if ($RequestHistory.ContainsKey($name)) {
            $Receipt[$name+'Requested'] = $RequestHistory[$name]
            if ($reported.ContainsKey($name) -and $reported[$name] -cne $RequestHistory[$name]) {
                $Receipt.historyIssue = $name+'-mismatch'
            }
        } elseif ($NewRequest -and $reported[$name]) {
            $Receipt.historyIssue = $name+'-not-requested'
        }
    }
    if (($RequestHistory['conversation'] -and $reported['previousResponse']) -or
        ($RequestHistory['previousResponse'] -and $reported['conversation'])) { $Receipt.historyIssue = 'ambiguous-history' }
    if ($Receipt['historyIssue']) { $Receipt.historyVerification = 'conflicting' }
    elseif (($RequestHistory['conversation'] -and !$reported.ContainsKey('conversation')) -or
        ($RequestHistory['previousResponse'] -and !$reported.ContainsKey('previousResponse'))) { $Receipt.historyVerification = 'not-reported' }
    elseif ($RequestHistory.Count -and $reported.Count) { $Receipt.historyVerification = 'matching' }
    elseif ($reported.Count) { $Receipt.historyVerification = 'observed' }
}

# Read a comparison separately from actual input token accounting.
function Get-OpenAiCacheBaseline([System.Text.Json.JsonElement]$Root) {
    $options = $field = [System.Text.Json.JsonElement]::new()
    if (!$Root.TryGetProperty('prompt_cache_options',[ref]$options) -or $options.ValueKind -eq 'Null') { return }
    if ($options.ValueKind -ne 'Object') { throw 'Invalid cache options.' }
    Assert-OpenAiJsonMembers $options
    if (!$options.TryGetProperty('comparison_response_id',[ref]$field) -or $field.ValueKind -eq 'Null') { return }
    if ($field.ValueKind -ne 'String' -or $field.GetString() -cnotmatch '\Aresp_[A-Za-z0-9_-]{1,251}\z') {
        throw 'Invalid cache baseline.'
    }
    return $field.GetString()
}

function Set-OpenAiCacheEvidence($Receipt,[System.Text.Json.JsonElement]$Root,$Expected) {
    $field = $diag = [System.Text.Json.JsonElement]::new()
    $seen = $Root.TryGetProperty('prompt_cache_diagnostics',[ref]$diag) -and $diag.ValueKind -ne 'Null'
    try { $reported = Get-OpenAiCacheBaseline $Root } catch { $Receipt.cacheIssue = 'invalid-baseline'; return }
    if (!$seen -and !$Expected -and !$reported) { return }
    $Receipt.cacheBinding = if ($Expected -and $reported) {
        if ($Expected -ceq $reported) { 'matched' } else { 'mismatch' }
    } elseif ($Expected) { 'expected-only' } elseif ($reported) { 'reported-only' } else { 'unknown' }
    if ($Expected) { $Receipt.cacheExpected = $Expected }
    if ($reported) { $Receipt.cacheReported = $reported }
    if ($Receipt.cacheBinding -notin 'matched','reported-only' -or $Receipt.responseId -ceq $reported) {
        $Receipt.cacheIssue = 'unverified-baseline'
    }
    if (!$seen -or $diag.ValueKind -ne 'Object') { $Receipt.cacheIssue = 'missing-diagnostic'; return }
    try { Assert-OpenAiJsonMembers $diag } catch { $Receipt.cacheIssue = 'ambiguous-diagnostic'; return }
    foreach ($key in 'type','reason') {
        if ($diag.TryGetProperty($key,[ref]$field) -and $field.ValueKind -eq 'String' -and
            $field.GetString() -cmatch '\A[A-Za-z0-9_.-]{1,100}\z') { $Receipt['cache'+$key] = $field.GetString() }
    }
    if ($Receipt['cacheType'] -cnotin 'cache_miss','cache_hit','comparison_response_not_found','unavailable') {
        $Receipt.cacheIssue = 'unknown-diagnostic'; return
    }
    if ($Receipt['cacheType'] -cne 'cache_miss') {
        foreach ($key in 'reason','cache_missed_tokens','comparison_reusable_tokens') {
            if ($diag.TryGetProperty($key,[ref]$field)) { $Receipt.cacheIssue = 'unexpected-miss-fields' }
        }
        return
    }
    if ($Receipt['cacheReason'] -cnotin 'model_changed','prompt_cache_key_changed','tools_changed','text_format_changed',
        'reasoning_effort_changed','verbosity_changed','context_compacted','input_changed','service_tier_changed') {
        $Receipt.cacheIssue = 'unverified-reason'
    }
    foreach ($key in 'cache_missed_tokens','comparison_reusable_tokens') {
        $number = 0L
        if (!$diag.TryGetProperty($key,[ref]$field)) {
            if ($key -eq 'cache_missed_tokens') { $Receipt.cacheIssue = 'missing-count' }
        } elseif ($field.ValueKind -ne 'Number' -or !$field.TryGetInt64([ref]$number) -or
            $number -lt 0 -or $number -gt 9007199254740991L) { $Receipt.cacheIssue = 'invalid-count' }
        else { $Receipt[$key] = $number }
    }
    if ($null -ne $Receipt['comparison_reusable_tokens'] -and $Receipt['cache_missed_tokens'] -gt $Receipt['comparison_reusable_tokens']) {
        $Receipt.cacheIssue = 'missed-exceeds-comparison'
    }
}
