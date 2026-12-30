#requires -Version 5.1
[CmdletBinding()]
param(
    [ValidateSet('Install', 'Status', 'Remove')]
    [string]$Action = 'Status',
    [string]$CodexCli
)

$ErrorActionPreference = 'Stop'
$marketName = 'anki-local'
$pluginName = 'anki-sidebar'
$pluginId = "$pluginName@$marketName"
$utf8 = New-Object System.Text.UTF8Encoding($false)
$versionPattern = '\A[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?\z'
$marketManifest = '.agents\plugins\marketplace.json'
$pluginRelative = 'plugins\anki-sidebar'
$pluginFiles = [ordered]@{
    'plugin.json'          = 'codex\plugin.json'
    'mcp.json'             = 'codex\mcp.json'
    'codex\mcp.mjs'        = 'codex\mcp.mjs'
    'codex\mcp-client.js'  = 'codex\mcp-client.js'
    'skills\anki\SKILL.md' = 'codex\skills\anki\SKILL.md'
    'lib\host.js'          = 'lib\host.js'
    'lib\protocol.js'      = 'lib\protocol.js'
    'assets\icon.svg'      = 'assets\icon.svg'
    'codex\panel.mjs'      = 'codex\panel.mjs'
    'codex\panel.html'     = 'codex\panel.html'
    'codex\panel.css'      = 'codex\panel.css'
    'codex\client.js'      = 'codex\client.js'
}

function Get-AbsolutePath([string]$Path) {
    if ($Path -match '^\\\\\?\\UNC\\') { $Path = '\\' + $Path.Substring(8) }
    elseif ($Path -match '^\\\\\?\\[A-Za-z]:\\') { $Path = $Path.Substring(4) }
    if ($Path -notmatch '^(?:[A-Za-z]:[\\/]|\\\\[^?.\\/][^\\/]*[\\/][^\\/]+)') {
        throw "An absolute Windows path is required: $Path"
    }
    $full = [IO.Path]::GetFullPath($Path)
    if ($full.Length -gt [IO.Path]::GetPathRoot($full).Length) { $full = $full.TrimEnd('\') }
    return $full
}

function Test-SafePath([string]$Path, [bool]$Directory) {
    $parent = [IO.Path]::GetDirectoryName($Path)
    if ($parent -and !(Test-SafePath $parent $true)) { return $false }
    try { $attributes = [IO.File]::GetAttributes($Path) }
    catch [IO.FileNotFoundException], [IO.DirectoryNotFoundException] { return $false }
    if ($attributes -band [IO.FileAttributes]::ReparsePoint) { throw "Unexpected path link: $Path" }
    if ([bool]($attributes -band [IO.FileAttributes]::Directory) -ne $Directory) {
        throw "Unexpected path type: $Path"
    }
    return $true
}

function Get-Manifest([string]$Path) {
    if (!(Test-SafePath $Path $false)) { throw "Missing file: $Path" }
    try { return (ConvertFrom-Json -InputObject ([IO.File]::ReadAllText($Path, $utf8))) }
    catch { throw "Invalid JSON file: $Path" }
}

function Assert-MarketManifest([string]$Path) {
    $manifest = Get-Manifest $Path
    $entries = @($manifest.plugins)
    if ($manifest.name -cne $marketName -or $entries.Count -ne 1 -or $entries[0].name -cne $pluginName -or
        $entries[0].source.source -cne 'local' -or $entries[0].source.path -cne './plugins/anki-sidebar') {
        throw "Unexpected marketplace manifest: $Path"
    }
}

function Get-PackageVersion([string]$Path) {
    $manifest = Get-Manifest $Path
    if ($manifest.name -cne $pluginName -or $manifest.version -isnot [string] -or $manifest.version -cnotmatch $versionPattern) {
        throw "Unexpected plugin name or version: $Path"
    }
    return $manifest.version
}

function Assert-ManagedTree([string]$Root, [string[]]$Files) {
    $allowed = @{}
    foreach ($file in $Files) {
        $allowed[$file] = $false
        $parent = [IO.Path]::GetDirectoryName($file)
        while ($parent) {
            $allowed[$parent] = $true
            $parent = [IO.Path]::GetDirectoryName($parent)
        }
    }
    $pending = New-Object 'System.Collections.Generic.Stack[string]'
    $pending.Push($Root)
    while ($pending.Count) {
        foreach ($path in [IO.Directory]::EnumerateFileSystemEntries($pending.Pop())) {
            $relative = $path.Substring($Root.Length + 1)
            if (!$allowed.ContainsKey($relative)) { throw "Unexpected file in managed directory: $path" }
            if (!(Test-SafePath $path $allowed[$relative])) { throw "Managed path disappeared: $path" }
            if ($allowed[$relative]) { $pending.Push($path) }
        }
    }
}

function Assert-Cache {
    if (!(Test-SafePath $cache $true)) { return }
    foreach ($versionDirectory in [IO.Directory]::EnumerateFileSystemEntries($cache)) {
        $version = [IO.Path]::GetFileName($versionDirectory)
        if (!(Test-SafePath $versionDirectory $true) -or $version -cnotmatch $versionPattern -or
            (Get-PackageVersion (Join-Path $versionDirectory 'plugin.json')) -cne $version) {
            throw "Unexpected plugin cache entry: $versionDirectory"
        }
        Assert-ManagedTree $versionDirectory @($pluginFiles.Keys)
    }
}

function Get-Bridge {
    if (!(Test-SafePath $bridge $false)) { return }
    $record = Get-Manifest $bridge
    if ($record.node -isnot [string] -or
        $record.node -notmatch '^(?:[A-Za-z]:[\\/]|\\\\[^\\/]+[\\/][^\\/]+[\\/])(?:.*[\\/])?node\.exe\z' -or
        $record.key -isnot [string] -or $record.key -cnotmatch '\A[0-9a-f]{64}\z' -or
        @($record.PSObject.Properties).Count -ne 2) {
        throw "Unexpected bridge file: $bridge"
    }
    return $record
}

function Find-CodexCli([string]$Override) {
    if ($Override) {
        $item = Get-Item -LiteralPath $Override
        if ($item.PSIsContainer -or $item.Extension -ne '.exe') { throw '-CodexCli must point to an executable file.' }
        return $item.FullName
    }
    $paths = @(Get-Process -Name ChatGPT -ErrorAction SilentlyContinue | ForEach-Object { $_.Path } |
        Where-Object { $_ -match '\\WindowsApps\\[^\\]+\\app\\ChatGPT\.exe$' } | Sort-Object -Unique)
    if ($paths.Count -ne 1) { throw 'Start the WindowsApps ChatGPT desktop app or pass -CodexCli.' }
    $cli = Join-Path (Split-Path -Parent $paths[0]) 'resources\codex.exe'
    if (!(Test-Path -LiteralPath $cli -PathType Leaf)) { throw "Missing bundled Codex CLI: $cli" }
    return $cli
}

function Invoke-Codex([string[]]$CliArguments) {
    $start = New-Object System.Diagnostics.ProcessStartInfo
    $start.FileName = $cli
    $start.Arguments = (($CliArguments | ForEach-Object { '"' + $_ + '"' }) -join ' ')
    $start.WorkingDirectory = $local
    $start.EnvironmentVariables['CODEX_HOME'] = $codexHome
    $start.UseShellExecute = $false
    $start.CreateNoWindow = $true
    $start.RedirectStandardOutput = $true
    $start.RedirectStandardError = $true
    $start.StandardOutputEncoding = $utf8
    $process = [Diagnostics.Process]::Start($start)
    try {
        $stdout = $process.StandardOutput.ReadToEndAsync()
        $stderr = $process.StandardError.ReadToEndAsync()
        $process.WaitForExit()
        $output = $stdout.GetAwaiter().GetResult()
        $null = $stderr.GetAwaiter().GetResult()
        if ($process.ExitCode -ne 0) {
            throw "Codex CLI failed (exit $($process.ExitCode)): $($CliArguments[0..1] -join ' ')"
        }
        try { return (ConvertFrom-Json -InputObject $output) }
        catch { throw "Invalid JSON from Codex CLI: $($CliArguments[0..1] -join ' ')" }
    } finally { $process.Dispose() }
}

function Get-Inventory {
    $registration = $null
    $installed = $null
    if (Test-SafePath $codexHome $true) {
        $markets = Invoke-Codex @('plugin', 'marketplace', 'list', '--json')
        $matching = @($markets.marketplaces | Where-Object { $_.name -eq $marketName })
        if ($matching.Count -gt 1 -or ($matching.Count -eq 1 -and
            (Get-AbsolutePath $matching[0].root) -ne $market)) { throw "Marketplace name is in use: $marketName" }
        if ($matching.Count -eq 1) { $registration = $matching[0] }

        $listing = Invoke-Codex @('plugin', 'list', '--marketplace', $marketName, '--available', '--json')
        foreach ($entry in (@($listing.installed) + @($listing.available))) {
            if ($null -eq $entry -or $entry.pluginId -ne $pluginId) { continue }
            if ($entry.source.source -ne 'local' -or (Get-AbsolutePath $entry.source.path) -ne $package -or
                ($entry.marketplaceSource -and ($entry.marketplaceSource.sourceType -ne 'local' -or
                (Get-AbsolutePath $entry.marketplaceSource.source) -ne $market))) {
                throw "Plugin name is in use: $pluginId"
            }
            if ($entry.installed) { $installed = $entry }
        }
    }
    return [pscustomobject]@{ Registration = $registration; Installed = $installed }
}

function Write-Status($Inventory, [string]$BackupPath) {
    [pscustomobject]@{
        Action                = $Action
        PluginId              = $pluginId
        MarketplacePath       = $market
        MarketplaceRegistered = [bool]$Inventory.Registration
        Installed             = [bool]$Inventory.Installed
        Enabled               = [bool]$Inventory.Installed.enabled
        Version               = $Inventory.Installed.version
        BridgeConfigured      = [bool](Get-Bridge)
        BackupPath            = $BackupPath
    }
}

function Copy-PackageFile([string]$From, [string]$To) {
    if (!(Test-SafePath $From $false)) { throw "Missing file: $From" }
    [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($To)) | Out-Null
    [IO.File]::Copy($From, $To)
}

function New-Backup {
    $path = Join-Path $backups ((Get-Date -Format 'yyyyMMdd-HHmmss') + '-' + $Action.ToLowerInvariant() + '-' + [guid]::NewGuid().ToString('N'))
    [IO.Directory]::CreateDirectory($path) | Out-Null
    if (Test-SafePath $config $false) { [IO.File]::Copy($config, (Join-Path $path 'config.toml')) }
    if (Test-SafePath $cache $true) { Copy-Item -LiteralPath $cache -Destination (Join-Path $path 'plugin-cache') -Recurse }
    return $path
}

function Set-Bridge($Previous, [string]$NodePath, [string]$TransactionPath) {
    if ($Previous -and $Previous.node -ceq $NodePath) { return }
    $key = if ($Previous) { $Previous.key } else {
        $bytes = New-Object byte[] 32
        $random = [Security.Cryptography.RandomNumberGenerator]::Create()
        try { $random.GetBytes($bytes) } finally { $random.Dispose() }
        [BitConverter]::ToString($bytes).Replace('-', '').ToLowerInvariant()
    }
    $pending = Join-Path $TransactionPath 'bridge.pending'
    $json = ConvertTo-Json -InputObject ([ordered]@{node = $NodePath; key = $key})
    [IO.File]::WriteAllText($pending, $json, $utf8)
    if ($Previous) { [IO.File]::Replace($pending, $bridge, [NullString]::Value) }
    else { [IO.File]::Move($pending, $bridge) }
}

$sourceRoot = Split-Path -Parent $PSScriptRoot
$local = Get-AbsolutePath $env:LOCALAPPDATA
$homePath = if ($env:CODEX_HOME) { $env:CODEX_HOME } else { Join-Path (Get-AbsolutePath $env:USERPROFILE) '.codex' }
$codexHome = Get-AbsolutePath $homePath
$data = Join-Path $local 'DSH-Anki\codex'
$market = Join-Path $data 'marketplace'
$package = Join-Path $market $pluginRelative
$bridge = Join-Path $data 'bridge.json'
$backups = Join-Path $data 'backups'
$config = Join-Path $codexHome 'config.toml'
$cache = Join-Path $codexHome "plugins\cache\$marketName\$pluginName"
$lock = Join-Path $data 'installer.lock'
if ($codexHome -eq $data -or $codexHome.StartsWith($data + '\', [StringComparison]::OrdinalIgnoreCase) -or
    $data.StartsWith($codexHome.TrimEnd('\') + '\', [StringComparison]::OrdinalIgnoreCase)) {
    throw 'CODEX_HOME overlaps the managed data directory.'
}
if (!(Test-SafePath $local $true)) { throw 'LOCALAPPDATA does not exist.' }
$cli = Find-CodexCli $CodexCli

if ($Action -eq 'Status') {
    $null = Test-SafePath $config $false
    Write-Status (Get-Inventory)
    return
}

if ($Action -eq 'Install') {
    $node = (Get-Command node.exe -CommandType Application | Select-Object -First 1).Source
    $sourceManifest = Join-Path $sourceRoot 'codex\marketplace.json'
    Assert-MarketManifest $sourceManifest
    $version = Get-PackageVersion (Join-Path $sourceRoot $pluginFiles['plugin.json'])
    foreach ($file in $pluginFiles.Values) {
        $path = Join-Path $sourceRoot $file
        if (!(Test-SafePath $path $false)) { throw "Missing file: $path" }
    }
}

$null = Test-SafePath $lock $false
[IO.Directory]::CreateDirectory($data) | Out-Null
$lockHandle = [IO.File]::Open($lock, [IO.FileMode]::OpenOrCreate, [IO.FileAccess]::Write, [IO.FileShare]::None)
$backup = $null
try {
    $null = Test-SafePath $config $false
    $null = Test-SafePath $backups $true
    $hasMarket = Test-SafePath $market $true
    if ($hasMarket) {
        Assert-MarketManifest (Join-Path $market $marketManifest)
        $null = Get-PackageVersion (Join-Path $package 'plugin.json')
        $allowedMarketFiles = @($marketManifest) + @($pluginFiles.Keys | ForEach-Object { Join-Path $pluginRelative $_ })
        Assert-ManagedTree $market $allowedMarketFiles
    }
    Assert-Cache
    $previousBridge = Get-Bridge
    $state = Get-Inventory

    if ($Action -eq 'Remove') {
        if ($state.Installed -or $state.Registration -or $hasMarket -or $previousBridge -or (Test-SafePath $cache $true)) {
            $backup = New-Backup
            if ($state.Installed) { $null = Invoke-Codex @('plugin', 'remove', $pluginId, '--json') }
            if ($state.Registration) { $null = Invoke-Codex @('plugin', 'marketplace', 'remove', $marketName, '--json') }
            $state = Get-Inventory
            if ($state.Installed -or $state.Registration) { throw 'Codex did not remove the installation.' }
            if (Test-SafePath $cache $true) {
                Assert-Cache
                [IO.Directory]::Move($cache, (Join-Path $backup 'remaining-cache'))
            }
            if ($hasMarket) { [IO.Directory]::Move($market, (Join-Path $backup 'marketplace')) }
            if ($previousBridge) { [IO.File]::Move($bridge, (Join-Path $backup 'bridge.json')) }
        }
        Write-Status $state $backup
        return
    }

    $backup = New-Backup
    $staged = Join-Path $backup 'staged-marketplace'
    $oldMarket = Join-Path $backup 'marketplace'
    Copy-PackageFile $sourceManifest (Join-Path $staged $marketManifest)
    foreach ($file in $pluginFiles.Keys) {
        Copy-PackageFile (Join-Path $sourceRoot $pluginFiles[$file]) (Join-Path $staged (Join-Path $pluginRelative $file))
    }
    Assert-MarketManifest (Join-Path $staged $marketManifest)
    if ((Get-PackageVersion (Join-Path $staged (Join-Path $pluginRelative 'plugin.json'))) -cne $version) {
        throw 'The plugin manifest changed during staging. Retry with a stable source.'
    }
    if ($hasMarket) { [IO.Directory]::Move($market, $oldMarket) }
    try { [IO.Directory]::Move($staged, $market) }
    catch {
        if ($hasMarket -and !(Test-SafePath $market $true)) { [IO.Directory]::Move($oldMarket, $market) }
        throw
    }
    Set-Bridge $previousBridge $node $backup
    [IO.Directory]::CreateDirectory($codexHome) | Out-Null
    $addedMarket = Invoke-Codex @('plugin', 'marketplace', 'add', $market, '--json')
    if ($addedMarket.marketplaceName -cne $marketName -or (Get-AbsolutePath $addedMarket.installedRoot) -ne $market) {
        throw 'Codex registered an unexpected marketplace.'
    }
    $added = Invoke-Codex @('plugin', 'add', $pluginId, '--json')
    if ($added.pluginId -cne $pluginId -or $added.version -cne $version -or
        (Get-AbsolutePath $added.installedPath) -ne (Join-Path $cache $version)) {
        throw 'Codex installed an unexpected plugin or version.'
    }
    $state = Get-Inventory
    if (!$state.Registration -or !$state.Installed.enabled -or $state.Installed.version -cne $version) {
        throw 'Codex did not enable the requested plugin version.'
    }
    Write-Status $state $backup
} catch {
    if ($backup) { throw "$($_.Exception.Message) Backup directory: $backup" }
    throw
} finally { $lockHandle.Dispose() }
