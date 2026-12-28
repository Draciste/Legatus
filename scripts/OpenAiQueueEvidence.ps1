function Get-OpenAiExecutionSettings([Text.Json.JsonElement]$Object) {
    $model = [Text.Json.JsonElement]::new()
    $reasoning = [Text.Json.JsonElement]::new()
    $effort = [Text.Json.JsonElement]::new()
    $modelName = if ($Object.TryGetProperty('model', [ref]$model) -and $model.ValueKind -eq 'String') {
        $model.GetString()
    }
    $effortName = if ($Object.TryGetProperty('reasoning', [ref]$reasoning) -and $reasoning.ValueKind -eq 'Object') {
        # A conflicting or malformed optional setting must not invalidate an otherwise usable Response.
        $fields = @($reasoning.EnumerateObject() | Where-Object { $_.Name -ieq 'effort' })
        if ($fields.Count -eq 1 -and $reasoning.TryGetProperty('effort', [ref]$effort) -and $effort.ValueKind -eq 'String') {
            $effort.GetString()
        }
    }
    @{
        model = if ($modelName -cmatch '\A[A-Za-z0-9][A-Za-z0-9._:-]{0,255}\z') { $modelName }
        reasoningEffort = if ($effortName -cmatch '\A[A-Za-z0-9][A-Za-z0-9_-]{0,63}\z') { $effortName }
    }
}

function ConvertTo-OpenAiDelegationRequest([Collections.IDictionary]$Request, [ref]$ExecutionSettings) {
    $wire = ConvertTo-Json -InputObject $Request -Compress -Depth 100 -WarningAction Stop
    if ([Text.Encoding]::UTF8.GetByteCount($wire) -gt 16MB) { throw 'Request exceeds 16 MiB.' }
    $document = [Text.Json.JsonDocument]::Parse($wire)
    try {
        $root = $document.RootElement
        if ($root.ValueKind -ne 'Object') { throw 'Expected a JSON request object.' }
        Assert-OpenAiJsonMembers $root
        foreach ($property in $root.EnumerateObject()) {
            if ($property.Name -in 'background','store','stream' -and $property.Name -cnotin 'background','store','stream') {
                throw 'Use case-exact JSON members background, store and stream on a delegation request.'
            }
        }
        $field = [Text.Json.JsonElement]::new()
        foreach ($name in 'background','store') {
            if (!$root.TryGetProperty($name, [ref]$field) -or $field.ValueKind -ne 'True') {
                throw 'Submit requires a non-streaming Responses request with background=true and store=true.'
            }
        }
        if ($root.TryGetProperty('stream', [ref]$field) -and $field.ValueKind -ne 'False') {
            throw 'Submit requires stream=false or an omitted stream member.'
        }
        if ($ExecutionSettings) { $ExecutionSettings.Value = Get-OpenAiExecutionSettings $root }
    } finally { $document.Dispose() }
    $wire
}

# Retain a digest, never the submitted prompt, field names or schema body.
function Get-OpenAiStrictSchemaDigest([Text.Json.JsonElement]$Root) {
    $text = [Text.Json.JsonElement]::new()
    $format = [Text.Json.JsonElement]::new()
    $field = [Text.Json.JsonElement]::new()
    if ($Root.TryGetProperty('text',[ref]$text) -and $text.ValueKind -eq 'Object' -and
        $text.TryGetProperty('format',[ref]$format) -and $format.ValueKind -eq 'Object' -and
        $format.TryGetProperty('type',[ref]$field) -and $field.ValueKind -eq 'String' -and $field.GetString() -ceq 'json_schema' -and
        $format.TryGetProperty('strict',[ref]$field) -and $field.ValueKind -eq 'True') {
        if (!$format.TryGetProperty('schema',[ref]$field) -or $field.ValueKind -ne 'Object') { return 'invalid' }
        Assert-OpenAiJsonMembers $field
        return Get-OpenAiDelegationRequestFingerprint $field.GetRawText() 'json_schema' 'strict'
    }
}

function Get-OpenAiQueueChecks([Collections.IDictionary]$Current, [Collections.IDictionary]$Result) {
    $receipt = $Result.receipt
    $expected = $Current['strictSchemaSha256']
    $observed = $Result['strictSchemaSha256']
    $claim = $receipt['schemaVerification']
    $reasons = [Collections.Generic.List[string]]::new()
    $schema = if ($expected -or $observed -or $null -ne $claim) {
        $state = if ($expected -and ($expected -cnotmatch '\A[0-9A-F]{64}\z' -or ($observed -and $expected -cne $observed))) {
            'schema-conflict'
        } elseif (!$expected -or ($receipt.action -ceq 'responses.retrieve' -and !$observed)) {
            'unbound'
        } elseif ($claim -is [Collections.IDictionary] -and $claim['state'] -cin
            'matches-checked-subset','mismatch','invalid-or-unverified-json','unsupported','refused','incomplete','unverified') {
            $claim['state']
        } else { 'not-reported' }
        if ($state -ceq 'schema-conflict') { $reasons.Add($state) }
        elseif ($state -cne 'matches-checked-subset') { $reasons.Add('schema-'+$state) }
        $source = if ($receipt.action -ceq 'responses.create' -and $expected) { 'request' }
                  elseif ($observed) { 'provider-echo' }
                  else { 'unavailable' }
        @{state=$state; scope='local-structural-subset'; source=$source}
    }
    if ($receipt['nextStep'] -in 'review','blocked' -or $receipt['responseCompletion'] -eq 'review-required') { $reasons.Add('receipt-review') }
    if ($receipt['toolEvidence'] -is [Collections.IDictionary] -and $receipt.toolEvidence['state'] -eq 'review') { $reasons.Add('tool-evidence') }
    if ($receipt['responseOutputKinds'] -ccontains 'empty') { $reasons.Add('empty-output') }
    if ($receipt['responseOutputKinds'] -ccontains 'refusal') { $reasons.Add('refusal') }
    @{schema=$schema; reasons=$reasons.ToArray()}
}

function Get-OpenAiResponseVerification([Collections.IDictionary]$Receipt, [string]$Facet) {
    $verification = $Receipt['response' + $Facet + 'Verification']
    $legacyIssue = $Receipt['response' + $Facet + 'Issue']
    if ($verification -is [Collections.IDictionary] -and $verification['state'] -ceq 'verified') {
        return @{ state = 'verified' }
    }
    $reason = if ($verification -is [Collections.IDictionary] -and $verification['state'] -ceq 'unverified') {
        $verification['reason']
    } else { $legacyIssue }
    if ($reason -is [string] -and $reason -cmatch '\A[a-z][a-z0-9_-]{0,119}\z') {
        return @{ state = 'unverified'; reason = $reason }
    }
    if ($verification -is [Collections.IDictionary] -and $verification['state'] -ceq 'unverified') {
        return @{ state = 'unverified' }
    }
}

function Get-OpenAiResponseObservation([string]$Wire) {
    $document = [Text.Json.JsonDocument]::Parse($Wire, [Text.Json.JsonDocumentOptions]@{MaxDepth=128})
    try {
        $root = $document.RootElement
        Assert-OpenAiJsonMembers $root
        $data = $root.GetProperty('data')
        Assert-OpenAiJsonMembers $data
        $receipt = ConvertFrom-OpenAiJsonObject ($root.GetProperty('receipt').GetRawText())
        $errorField = [Text.Json.JsonElement]::new()
        $failure = if ($data.TryGetProperty('error', [ref]$errorField) -and $errorField.ValueKind -eq 'Object') {
            ConvertFrom-OpenAiJsonObject ($errorField.GetRawText())
        }
        $id = $data.GetProperty('id').GetString()
        $status = $data.GetProperty('status').GetString()
        if ($data.GetProperty('object').GetString() -cne 'response' -or $id -cnotmatch '\Aresp_[A-Za-z0-9_-]+\z' -or
            $status -cnotmatch '\A[A-Za-z0-9_-]+\z' -or $receipt['action'] -cnotin 'responses.create','responses.retrieve' -or
            ($receipt['requestedId'] -and $receipt['requestedId'] -cne $id) -or
            ($receipt['resourceId'] -and $receipt['resourceId'] -cne $id) -or
            ($receipt['resourceStatus'] -and $receipt['resourceStatus'] -cne $status)) {
            throw 'Response identity or status does not match its receipt.'
        }
        if (($receipt.Contains('httpStatus') -and $null -ne $receipt['httpStatus'] -and
             $receipt['httpStatus'] -notin 200,201)) {
            throw 'Response transport evidence is incomplete.'
        }
        if ($status -ceq 'completed') {
            foreach ($field in 'error','incomplete_details') {
                if ($data.TryGetProperty($field,[ref]$errorField) -and $errorField.ValueKind -ne 'Null') {
                    $receipt.responseOutputVerification = @{ state='unverified'; reason="output-conflict-$field" }
                    $receipt.responseCompletion = 'review-required'
                    break
                }
            }
        }
        $store = [Text.Json.JsonElement]::new()
        $storage = if ($data.TryGetProperty('store', [ref]$store) -and $store.ValueKind -in 'True','False') {
            if ($store.GetBoolean()) { 'matching' } else { 'conflicting' }
        } else { 'not-reported' }
        if ($receipt['storeVerification'] -ceq 'conflicting') { $storage = 'conflicting' }
        @{ id=$id; status=$status; storage=$storage; terminal=$status -cin 'completed','failed','incomplete','cancelled'
           receipt=$receipt; error=$failure; executionSettings=(Get-OpenAiExecutionSettings $data)
           strictSchemaSha256=(Get-OpenAiStrictSchemaDigest $data) }
    } finally { $document.Dispose() }
}

function Read-OpenAiSubmitJournal([string]$Path) {
    if (!(Test-Path -LiteralPath $Path -PathType Leaf)) { return @{ kind='absent' } }
    try {
        $source = Read-OpenAiLocalBytes $Path 2MB -LiveJournal
        $end = if ($source.length) { [Array]::LastIndexOf($source.bytes, [byte]10, $source.length - 1) } else { -1 }
        $partial = $end -ne ($source.length - 1)
        $text = [Text.UTF8Encoding]::new($false, $true).GetString($source.bytes,0,$end + 1).TrimStart([char]0xfeff)
        $client = $null
        $positive = $null
        $last = $null
        $seenError = $false
        $ids = [Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
        foreach ($line in $text.Split([char]10)) {
            if ([string]::IsNullOrWhiteSpace($line)) { continue }
            $row = ConvertFrom-OpenAiJsonObject $line
            if ($row['action'] -cne 'responses.create' -or $row['clientRequestId'] -isnot [string] -or
                $row['clientRequestId'] -cnotmatch '\A[A-Za-z0-9._-]{1,262}\z' -or
                $row['phase'] -cnotin 'dispatch_pending','http_received','response_received','accepted','error' -or
                ($client -and $row['clientRequestId'] -cne $client) -or
                ($row['phase'] -ceq 'error' -and $seenError)) {
                return @{ kind='invalid' }
            }
            $client = $row['clientRequestId']
            if ($row['phase'] -ceq 'error') { $seenError = $true }
            foreach ($field in 'resourceId','responseId') {
                if ($null -eq $row[$field]) { continue }
                if ($row[$field] -isnot [string] -or $row[$field] -cnotmatch '\Aresp_[A-Za-z0-9_-]+\z') {
                    return @{ kind='invalid' }
                }
                [void]$ids.Add($row[$field])
                $positive = $row
            }
            $last = $row
        }
        if ($ids.Count -gt 1) { return @{ kind='invalid' } }
        if ($ids.Count -eq 1) {
            $positive['kind'] = 'positive'
            $positive['responseId'] = @($ids)[0]
            return $positive
        }
        if ($partial) { return @{ kind='partial' } }
        if ($last -and $last['phase'] -ceq 'error') {
            $last['kind'] = 'error'
            return $last
        }
        @{ kind='unconfirmed'; clientRequestId=$client }
    } catch { @{ kind='invalid' } }
}

function Get-OpenAiDelegationRequestFingerprint([string]$Wire, [string]$Stable, [string]$Project) {
    function Write-OrderedJson([Text.Json.Utf8JsonWriter]$Writer, [Text.Json.JsonElement]$Value) {
        switch ($Value.ValueKind) {
            Object {
                $Writer.WriteStartObject()
                $names = [string[]]@($Value.EnumerateObject() | ForEach-Object Name)
                [Array]::Sort($names, [StringComparer]::Ordinal)
                foreach ($name in $names) {
                    $Writer.WritePropertyName($name)
                    Write-OrderedJson $Writer ($Value.GetProperty($name))
                }
                $Writer.WriteEndObject()
            }
            Array {
                $Writer.WriteStartArray()
                foreach ($item in $Value.EnumerateArray()) { Write-OrderedJson $Writer $item }
                $Writer.WriteEndArray()
            }
            default { $Value.WriteTo($Writer) }
        }
    }
    $document = [Text.Json.JsonDocument]::Parse($Wire)
    try {
        $stream = [IO.MemoryStream]::new()
        try {
            $writer = [Text.Json.Utf8JsonWriter]::new($stream)
            try {
                $writer.WriteStartArray()
                Write-OrderedJson $writer $document.RootElement
                $writer.WriteStringValue($Stable)
                $writer.WriteStringValue($Project)
                $writer.WriteEndArray()
                $writer.Flush()
                [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($stream.ToArray()))
            } finally { $writer.Dispose() }
        } finally { $stream.Dispose() }
    } finally { $document.Dispose() }
}
