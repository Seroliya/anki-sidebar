#requires -Version 5.1
[CmdletBinding()]
param([string]$CodexCli)

$ErrorActionPreference = 'Stop'
$project = Split-Path -Parent $PSScriptRoot
$source = Join-Path $project 'scripts\codex.ps1'
if ($CodexCli) { $CodexCli = (Get-Item -LiteralPath $CodexCli).FullName }

# Use a temporary directory outside the system temp tree so Codex can create its helpers.
$parent = (Resolve-Path -LiteralPath $env:LOCALAPPDATA).ProviderPath
$lab = Join-Path $parent ('anki test ' + [char]0x6D4B + '-' + [guid]::NewGuid().ToString('N').Substring(0, 12))
$homeDirectory = Join-Path $lab 'home'
$profileDirectory = Join-Path $lab 'user'
$localDirectory = Join-Path $lab 'local'
$roamingDirectory = Join-Path $lab 'roaming'
$fixture = Join-Path $lab 'source'
$manager = Join-Path $fixture 'scripts\codex.ps1'
$data = Join-Path $localDirectory 'DSH-Anki\codex'
$market = Join-Path $data 'marketplace'
$bridge = Join-Path $data 'bridge.json'
$package = Join-Path $market 'plugins\anki-sidebar'
$cache = Join-Path $homeDirectory 'plugins\cache\anki-local\anki-sidebar'
$config = Join-Path $homeDirectory 'config.toml'
$utf8 = New-Object System.Text.UTF8Encoding($false)
$marketJson = '{"name":"anki-local","plugins":[{"name":"anki-sidebar","source":{"source":"local","path":"./plugins/anki-sidebar"}}]}'
$pluginJson = '{"$schema":"https://agent-plugins.org/schemas/1.0.0/plugin.schema.json","name":"anki-sidebar","version":"VERSION","description":"Installer fixture"}'
$payload = @('mcp.json', 'codex\mcp.mjs', 'codex\mcp-client.js',
    'skills\anki\SKILL.md', 'lib\host.js', 'lib\protocol.js', 'assets\icon.svg',
    'codex\panel.mjs', 'codex\panel.html', 'codex\panel.css', 'codex\client.js')
$isolation = @{
    CODEX_HOME = $homeDirectory; USERPROFILE = $profileDirectory; HOME = $profileDirectory
    LOCALAPPDATA = $localDirectory; APPDATA = $roamingDirectory
    CODEX_SQLITE_HOME = $homeDirectory; CODEX_LOG_DIR = $homeDirectory
}
$saved = @{}
$junction = $null

function Assert-InstallerTest([bool]$Condition, [string]$Message) {
    if (!$Condition) { throw "Installer regression: $Message" }
}

function Assert-Isolation {
    foreach ($entry in $isolation.GetEnumerator()) {
        $actual = [Environment]::GetEnvironmentVariable($entry.Key, 'Process')
        Assert-InstallerTest ($actual -ceq $entry.Value) "unexpected environment path for $($entry.Key)"
        $directory = Get-Item -LiteralPath $actual -Force
        Assert-InstallerTest ($directory.Parent.FullName -eq $lab -and
            !$directory.Attributes.HasFlag([IO.FileAttributes]::ReparsePoint)) "unsafe test directory for $($entry.Key)"
    }
}

function Write-Fixture([string]$Path, [string]$Content) {
    [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($Path)) | Out-Null
    [IO.File]::WriteAllText($Path, $Content, $utf8)
}

function Invoke-Installer([string]$Action, [switch]$Discover) {
    Assert-Isolation
    if ($CodexCli -and !$Discover) { & $manager -Action $Action -CodexCli $CodexCli }
    else { & $manager -Action $Action }
}

function Assert-Refused([string]$Action, [string]$Message) {
    try { $null = Invoke-Installer $Action }
    catch {
        if ($_.Exception.Message.Contains($Message)) { return }
        throw
    }
    throw "Installer regression: expected refusal for $Message"
}

function Assert-State($Result, [bool]$Installed, [string]$Version) {
    Assert-InstallerTest ($Result.PluginId -ceq 'anki-sidebar@anki-local') 'wrong plugin ID'
    Assert-InstallerTest ($Result.MarketplacePath -ceq $market) 'wrong marketplace path'
    foreach ($property in @('Installed', 'Enabled', 'MarketplaceRegistered', 'BridgeConfigured')) {
        Assert-InstallerTest ($Result.$property -eq $Installed) "wrong $property state"
    }
    Assert-InstallerTest ([string]$Result.Version -ceq $Version) 'wrong installed version'
}

function Assert-PrivateOutput($Result, [string]$Key) {
    Assert-InstallerTest (!(ConvertTo-Json -InputObject $Result -Depth 8).Contains($Key)) 'bridge key in installer output'
}

function Remove-IsolatedTree([string]$Path) {
    $attributes = [IO.File]::GetAttributes($Path)
    if (!$attributes.HasFlag([IO.FileAttributes]::Directory)) {
        [IO.File]::Delete($Path)
        return
    }
    if (!$attributes.HasFlag([IO.FileAttributes]::ReparsePoint)) {
        foreach ($child in [IO.Directory]::EnumerateFileSystemEntries($Path)) { Remove-IsolatedTree $child }
    }
    [IO.Directory]::Delete($Path, $false)
}

try {
    foreach ($entry in $isolation.GetEnumerator()) {
        $saved[$entry.Key] = [Environment]::GetEnvironmentVariable($entry.Key, 'Process')
        [IO.Directory]::CreateDirectory($entry.Value) | Out-Null
        [Environment]::SetEnvironmentVariable($entry.Key, $entry.Value, 'Process')
    }
    Assert-Isolation
    $settings = @('cli_auth_credentials_store = "file"', '[analytics]', 'enabled = false') -join [Environment]::NewLine
    Write-Fixture $config $settings
    [IO.Directory]::CreateDirectory((Split-Path -Parent $manager)) | Out-Null
    [IO.File]::Copy($source, $manager)
    Write-Fixture (Join-Path $fixture 'codex\marketplace.json') $marketJson
    Write-Fixture (Join-Path $fixture 'codex\plugin.json') ($pluginJson.Replace('VERSION', '1.0.0'))
    foreach ($file in $payload) {
        $relative = if ($file -in @('mcp.json', 'skills\anki\SKILL.md')) { 'codex\' + $file } else { $file }
        $content = if ($file -eq 'skills\anki\SKILL.md') {
            @('---', 'name: anki', 'description: Installer fixture only.', '---', 'Fixture.') -join [Environment]::NewLine
        } elseif ($file -eq 'mcp.json') {
            '{"$schema":"https://agent-plugins.org/schemas/1.0.0/mcp.schema.json","mcpServers":{}}'
        } else { "fixture: $file" }
        Write-Fixture (Join-Path $fixture $relative) $content
    }
    Write-Fixture (Join-Path $fixture 'codex\not-in-package.txt') 'excluded'
    $unrelated = Join-Path $localDirectory 'DSH-Anki\unrelated.txt'
    $otherCache = Join-Path $homeDirectory 'plugins\cache\anki-local\other\keep.txt'
    Write-Fixture $unrelated 'keep'
    Write-Fixture $otherCache 'keep'

    Assert-State (Invoke-Installer Status) $false ''
    $first = Invoke-Installer Install
    Assert-State $first $true '1.0.0'
    Assert-InstallerTest (([IO.File]::ReadAllText((Join-Path $first.BackupPath 'config.toml'))) -ceq $settings) 'initial config backup'
    Assert-InstallerTest (([IO.File]::ReadAllText((Join-Path $market '.agents\plugins\marketplace.json'))) -ceq $marketJson) 'marketplace manifest copy'
    foreach ($file in ($payload + 'plugin.json')) {
        $relative = if ($file -in @('mcp.json', 'plugin.json', 'skills\anki\SKILL.md')) { 'codex\' + $file } else { $file }
        $expected = (Get-FileHash -LiteralPath (Join-Path $fixture $relative)).Hash
        Assert-InstallerTest ((Get-FileHash -LiteralPath (Join-Path $package $file)).Hash -ceq $expected) "marketplace copy for $file"
        Assert-InstallerTest ((Get-FileHash -LiteralPath (Join-Path $cache (Join-Path '1.0.0' $file))).Hash -ceq $expected) "plugin cache copy for $file"
    }
    Assert-InstallerTest (!(Test-Path -LiteralPath (Join-Path $package 'codex\not-in-package.txt'))) 'unlisted source file copied'
    $firstBridge = [IO.File]::ReadAllText($bridge, $utf8) | ConvertFrom-Json
    $node = (Get-Command node.exe -CommandType Application | Select-Object -First 1).Source
    Assert-InstallerTest ($firstBridge.key -cmatch '\A[0-9a-f]{64}\z' -and $firstBridge.node -ceq $node) 'bridge file format'
    Assert-PrivateOutput $first $firstBridge.key

    $beforeUpdate = (Get-FileHash -LiteralPath $config).Hash
    Write-Fixture (Join-Path $fixture 'codex\panel.html') 'updated payload'
    $repeat = Invoke-Installer Install
    Assert-State $repeat $true '1.0.0'
    Assert-InstallerTest (([IO.File]::ReadAllText((Join-Path $cache '1.0.0\codex\panel.html'))) -ceq 'updated payload') 'same-version cache refresh'
    Assert-InstallerTest (([IO.File]::ReadAllText((Join-Path $repeat.BackupPath 'plugin-cache\1.0.0\codex\panel.html'))) -ceq 'fixture: codex\panel.html') 'previous installed cache backup'
    Assert-InstallerTest ((Get-FileHash -LiteralPath (Join-Path $repeat.BackupPath 'config.toml')).Hash -ceq $beforeUpdate) 'pre-update config backup'
    Assert-InstallerTest (([IO.File]::ReadAllText($bridge, $utf8) | ConvertFrom-Json).key -ceq $firstBridge.key) 'bridge key changed on reinstall'
    Assert-PrivateOutput $repeat $firstBridge.key

    Write-Fixture (Join-Path $fixture 'codex\plugin.json') ($pluginJson.Replace('VERSION', '1.1.0'))
    $movedNode = @{ node = 'C:\node.exe'; key = $firstBridge.key }
    Write-Fixture $bridge (ConvertTo-Json -InputObject $movedNode)
    $updated = Invoke-Installer Install
    Assert-State $updated $true '1.1.0'
    $updatedBridge = [IO.File]::ReadAllText($bridge, $utf8) | ConvertFrom-Json
    Assert-InstallerTest ($updatedBridge.node -ceq $node -and $updatedBridge.key -ceq $firstBridge.key) 'node path update changed bridge identity'
    $status = Invoke-Installer Status
    Assert-State $status $true '1.1.0'
    Assert-PrivateOutput $status $firstBridge.key
    if ($CodexCli -and (Get-Process -Name ChatGPT -ErrorAction SilentlyContinue | Where-Object { $_.Path -match '\\WindowsApps\\[^\\]+\\app\\ChatGPT\.exe$' })) {
        Assert-State (Invoke-Installer Status -Discover) $true '1.1.0'
    }

    $foreign = Join-Path $market 'foreign.txt'
    Write-Fixture $foreign 'keep'
    Assert-Refused Remove 'Unexpected file in managed directory'
    Assert-InstallerTest (([IO.File]::ReadAllText($foreign)) -ceq 'keep') 'unrecognized file changed'
    [IO.File]::Delete($foreign)
    $outside = Join-Path $lab 'junction-target'
    Write-Fixture (Join-Path $outside 'keep.txt') 'keep'
    $junction = Join-Path $cache '99.0.0'
    New-Item -ItemType Junction -Path $junction -Target $outside | Out-Null
    Assert-Refused Remove 'Unexpected path link'
    Assert-InstallerTest (([IO.File]::ReadAllText((Join-Path $outside 'keep.txt'))) -ceq 'keep') 'junction target changed'
    [IO.Directory]::Delete($junction, $false)
    $junction = $null

    $beforeRemove = (Get-FileHash -LiteralPath $config).Hash
    $removed = Invoke-Installer Remove
    Assert-State $removed $false ''
    Assert-InstallerTest (!(Test-Path -LiteralPath $market) -and !(Test-Path -LiteralPath $bridge) -and !(Test-Path -LiteralPath $cache)) 'active files left after remove'
    Assert-InstallerTest (([IO.File]::ReadAllText((Join-Path $removed.BackupPath 'bridge.json'), $utf8) | ConvertFrom-Json).key -ceq $firstBridge.key) 'original bridge not archived'
    Assert-InstallerTest ((Get-FileHash -LiteralPath (Join-Path $removed.BackupPath 'config.toml')).Hash -ceq $beforeRemove) 'pre-remove config backup'
    Assert-InstallerTest (Test-Path -LiteralPath (Join-Path $removed.BackupPath 'marketplace\plugins\anki-sidebar\plugin.json')) 'removed marketplace backup'
    Assert-PrivateOutput $removed $firstBridge.key
    Assert-State (Invoke-Installer Status) $false ''
    $again = Invoke-Installer Remove
    Assert-State $again $false ''
    Assert-InstallerTest (!$again.BackupPath) 'no-op remove created a backup'
    Assert-InstallerTest (([IO.File]::ReadAllText($unrelated)) -ceq 'keep' -and ([IO.File]::ReadAllText($otherCache)) -ceq 'keep') 'unrelated files changed'
    Assert-InstallerTest (([IO.File]::ReadAllText($config)).Contains('cli_auth_credentials_store = "file"')) 'unrelated Codex setting changed'

    if ($CodexCli) {
        $foreignMarket = Join-Path $lab 'other-market'
        Write-Fixture (Join-Path $foreignMarket '.agents\plugins\marketplace.json') $marketJson
        Write-Fixture (Join-Path $foreignMarket 'plugins\anki-sidebar\plugin.json') ($pluginJson.Replace('VERSION', '1.0.0'))
        Assert-Isolation
        Push-Location -LiteralPath $localDirectory
        try {
            & $CodexCli plugin marketplace add $foreignMarket --json | Out-Null
            Assert-InstallerTest ($LASTEXITCODE -eq 0) 'could not set up the marketplace collision'
            $collisionConfig = (Get-FileHash -LiteralPath $config).Hash
            Assert-Refused Install 'Marketplace name is in use'
            Assert-Refused Remove 'Marketplace name is in use'
            Assert-InstallerTest ((Get-FileHash -LiteralPath $config).Hash -ceq $collisionConfig) 'conflicting marketplace registration changed'
            Assert-InstallerTest (!(Test-Path -LiteralPath $market) -and !(Test-Path -LiteralPath $bridge)) 'collision created managed files'
            Assert-Isolation
            & $CodexCli plugin marketplace remove anki-local --json | Out-Null
            Assert-InstallerTest ($LASTEXITCODE -eq 0) 'could not clear the marketplace collision'
        } finally { Pop-Location }
    }

    $projectFiles = @('codex\marketplace.json', 'codex\plugin.json', 'codex\mcp.json', 'codex\skills\anki\SKILL.md') +
        @($payload | Where-Object { $_ -notin @('mcp.json','skills\anki\SKILL.md') })
    $missing = @($projectFiles | Where-Object { !(Test-Path -LiteralPath (Join-Path $project $_) -PathType Leaf) })
    if (!$missing.Count) {
        $projectVersion = ([IO.File]::ReadAllText((Join-Path $project 'codex\plugin.json'), $utf8) | ConvertFrom-Json).version
        $cliParameter = @{}
        if ($CodexCli) { $cliParameter.CodexCli = $CodexCli }
        Assert-Isolation
        $projectInstall = & $source -Action Install @cliParameter
        Assert-State $projectInstall $true $projectVersion
        $newBridge = [IO.File]::ReadAllText($bridge, $utf8) | ConvertFrom-Json
        Assert-InstallerTest ($newBridge.key -cne $firstBridge.key) 'fresh install reused the archived bridge key'
        Assert-PrivateOutput $projectInstall $newBridge.key
        $testCli = $CodexCli
        if (!$testCli) {
            $desktopProcess = Get-Process -Name ChatGPT -ErrorAction SilentlyContinue |
                Where-Object { $_.Path -match '\\WindowsApps\\[^\\]+\\app\\ChatGPT\.exe$' } | Select-Object -First 1
            $testCli = Join-Path (Split-Path -Parent $desktopProcess.Path) 'resources\codex.exe'
        }
        Assert-Isolation
        & node (Join-Path $PSScriptRoot 'codex-entry.mjs') $testCli
        Assert-InstallerTest ($LASTEXITCODE -eq 0) 'conversation menu did not open or close'
        Assert-Isolation
        Assert-State (& $source -Action Remove @cliParameter) $false ''
        'PASS workspace package install and remove'
    }
    'PASS Codex installer on PowerShell ' + $PSVersionTable.PSVersion
} finally {
    foreach ($key in $saved.Keys) { [Environment]::SetEnvironmentVariable($key, $saved[$key], 'Process') }
    if ($junction -and (Test-Path -LiteralPath $junction)) { [IO.Directory]::Delete($junction, $false) }
    if (Test-Path -LiteralPath $lab) {
        $item = Get-Item -LiteralPath $lab -Force
        if ($item.FullName -cne $lab -or $item.Parent.FullName -ne $parent -or
            $item.Attributes.HasFlag([IO.FileAttributes]::ReparsePoint)) { throw 'Unsafe test cleanup path.' }
        Remove-IsolatedTree $item.FullName
    }
}
