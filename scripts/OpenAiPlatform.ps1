function Find-LegatusProgram([string]$Name) {
    $command = Get-Command -Name $Name -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($command -and [IO.Path]::IsPathFullyQualified($command.Source)) { return $command.Source }
    return $null
}

function Get-LegatusNode {
    if ($env:LEGATUS_NODE_EXECUTABLE) {
        if (![IO.Path]::IsPathFullyQualified($env:LEGATUS_NODE_EXECUTABLE) -or
            !(Test-Path -LiteralPath $env:LEGATUS_NODE_EXECUTABLE -PathType Leaf)) {
            throw 'LEGATUS_NODE_EXECUTABLE must name an existing absolute Node executable.'
        }
        return $env:LEGATUS_NODE_EXECUTABLE
    }
    if ($IsWindows) {
        $base = [Environment]::GetFolderPath('ProgramFiles')
        if ([IO.Path]::IsPathFullyQualified($base)) {
            $installed = Join-Path $base 'nodejs/node.exe'
            if (Test-Path -LiteralPath $installed -PathType Leaf) { return $installed }
        }
    }
    $node = Find-LegatusProgram 'node'
    if (!$node) { throw 'Install Node.js 22 or later and make node available on PATH.' }
    return $node
}

function Get-LegatusMissingComponents([string]$Directory) {
    foreach ($name in @('openai','saxes','ajv','gpt-tokenizer')) {
        if (!(Test-Path -LiteralPath (Join-Path $Directory "node_modules/$name/package.json") -PathType Leaf)) { $name }
    }
}

function Test-LegatusSdkInstalled([string]$Directory) {
    return @(Get-LegatusMissingComponents $Directory).Count -eq 0
}

function Get-LegatusStateRoot {
    if ($env:LEGATUS_STATE_DIR) {
        if (![IO.Path]::IsPathFullyQualified($env:LEGATUS_STATE_DIR)) { throw 'LEGATUS_STATE_DIR must be an absolute directory.' }
        return [IO.Path]::GetFullPath($env:LEGATUS_STATE_DIR)
    }
    if ($IsWindows) {
        $base = [Environment]::GetFolderPath('LocalApplicationData')
        if (![IO.Path]::IsPathFullyQualified($base)) { throw 'LocalApplicationData unavailable. Set LEGATUS_STATE_DIR to a private absolute directory.' }
        return Join-Path $base 'OpenAI/Legatus'
    }
    $profileDirectory = [Environment]::GetFolderPath('UserProfile')
    if (![IO.Path]::IsPathFullyQualified($profileDirectory)) { throw 'Could not resolve the user profile directory.' }
    if ($IsMacOS) { return Join-Path $profileDirectory 'Library/Application Support/Legatus' }
    if ($env:XDG_STATE_HOME -and [IO.Path]::IsPathFullyQualified($env:XDG_STATE_HOME)) {
        return Join-Path $env:XDG_STATE_HOME 'legatus'
    }
    return Join-Path $profileDirectory '.local/state/legatus'
}

function New-LegatusStateDirectory([string]$Directory) {
    if ($IsWindows) { return [IO.Directory]::CreateDirectory($Directory) }
    if ($PSVersionTable.PSVersion -lt [version]'7.4') { throw 'Use PowerShell 7.4 or later on Linux or macOS.' }
    $private = [IO.UnixFileMode]::UserRead -bor [IO.UnixFileMode]::UserWrite -bor [IO.UnixFileMode]::UserExecute
    return [IO.Directory]::CreateDirectory($Directory, $private)
}
