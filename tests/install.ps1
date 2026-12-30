#requires -Version 5.1
param([Parameter(Mandatory)][string]$DshDirectory)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$manager = Join-Path $root 'scripts\manage.ps1'
$lab = Join-Path ([IO.Path]::GetTempPath()) ('dsh-anki-installer-' + [guid]::NewGuid().ToString('N'))
$old = @{}
foreach ($key in @('DSH_HOME', 'LOCALAPPDATA', 'APPDATA', 'USERPROFILE')) {
    $old[$key] = [Environment]::GetEnvironmentVariable($key, 'Process')
}
function Assert-PanelTest([bool]$Ok, [string]$Message) {
    if (!$Ok) { throw "Installer regression: $Message" }
}
try {
    $env:USERPROFILE = Join-Path $lab 'user'
    $env:LOCALAPPDATA = Join-Path $lab 'local'
    $env:APPDATA = Join-Path $lab 'roaming'
    $env:DSH_HOME = Join-Path $lab 'dsh'
    $profileDir = Join-Path $env:DSH_HOME 'profiles\desktop'
    $ankiDir = Join-Path $env:APPDATA 'Anki2'
    $other = Join-Path $ankiDir 'addons21\unrelated'
    foreach ($folder in @($env:USERPROFILE, $env:LOCALAPPDATA, $profileDir, $other)) {
        [IO.Directory]::CreateDirectory($folder) | Out-Null
    }
    [IO.File]::WriteAllText((Join-Path $other 'keep.txt'), 'untouched')
    $json = '{"name":"dsh-profile-desktop","private":true,"dependencies":{},"dsh":{"profile":{"bundles":["@deepseek-ai/dsh-base","@deepseek-ai/dsh-web-app","@deepseek-ai/dsh-desktop-host"]}}}'
    $yaml = "packages:" + [Environment]::NewLine + "  - ." + [Environment]::NewLine + "nodeLinker: hoisted" + [Environment]::NewLine + "autoInstallPeers: false"
    [IO.File]::WriteAllText((Join-Path $profileDir 'package.json'), $json)
    [IO.File]::WriteAllText((Join-Path $profileDir 'pnpm-workspace.yaml'), $yaml)
    $params = @{DshDirectory=$DshDirectory; AnkiDirectory=$ankiDir}
    "Isolated test path: $lab"
    $standalone = @{DshDirectory=(Join-Path $lab 'absent'); AnkiDirectory=$ankiDir; BridgeOnly=$true}
    $bridge = & $manager @standalone -Action Install
    Assert-PanelTest ($bridge.AnkiEnabled -and $bridge.AnkiFiles) 'Codex-only Anki install'
    & $manager @standalone -Action Remove | Out-Null
    Assert-PanelTest (!(Test-Path -LiteralPath $bridge.AnkiAddon)) 'standalone bridge removal'
    'PASS standalone bridge'
    foreach ($action in @('Install','Install','Remove','Install','Remove')) {
        & $manager @params -Action $action | Out-Null
        $status = & $manager @params -Action Status
        $expected = $action -eq 'Install'
        foreach ($property in @('Selected','DshFiles','AnkiEnabled','AnkiFiles')) {
            Assert-PanelTest ($status.$property -eq $expected) "$action, $property"
        }
        Assert-PanelTest ($status.Package -eq (Join-Path $lab 'local\DSH-Anki\plugin')) 'non-isolated package'
        Assert-PanelTest ($status.AnkiAddon -eq (Join-Path $ankiDir 'addons21\dsh_anki_sidebar')) 'non-isolated Anki'
        $bundle = (Get-Content -Raw -LiteralPath (Join-Path $profileDir 'package.json') | ConvertFrom-Json).dsh.profile.bundles
        Assert-PanelTest ($bundle -contains '@deepseek-ai/dsh-desktop-host') 'desktop bundle overwritten'
        Assert-PanelTest ((Get-Content -LiteralPath (Join-Path $other 'keep.txt')) -eq 'untouched') 'third party add-on'
        if (!$expected) {
            $modules = Join-Path $profileDir 'node_modules'
            $left = Get-ChildItem -LiteralPath $modules -Force -ErrorAction SilentlyContinue | Where-Object Name -eq 'dsh-anki-sidebar'
            Assert-PanelTest (!$left) 'dangling junction'
        }
        "PASS $action"
    }
    & $manager @params -Action Install | Out-Null
    $configHash = (Get-FileHash -LiteralPath (Join-Path $profileDir 'package.json')).Hash
    $staged = & $manager @params -Action Stage
    Assert-PanelTest ($staged.DshFiles -and $staged.Selected) 'refresh linked DSH plugin'
    Assert-PanelTest ((Get-FileHash -LiteralPath (Join-Path $profileDir 'package.json')).Hash -eq $configHash) 'Stage changed DSH configuration'
    'PASS existing DSH package update'
    $codex = Join-Path $lab 'local\DSH-Anki\codex'
    [IO.Directory]::CreateDirectory($codex) | Out-Null
    [IO.File]::WriteAllText((Join-Path $codex 'bridge.json'), '{}')
    & $manager @params -Action Remove | Out-Null
    $kept = & $manager @standalone -Action Status
    Assert-PanelTest ($kept.AnkiEnabled -and $kept.AnkiFiles) 'DSH removed a shared add-on'
    $blocked = $false
    try { & $manager @standalone -Action Remove | Out-Null }
    catch { $blocked = $_.Exception.Message.Contains('shared Anki add-on') }
    Assert-PanelTest $blocked 'Codex still needs shared Anki bridge'
    'PASS shared bridge'
} finally {
    foreach ($key in $old.Keys) { [Environment]::SetEnvironmentVariable($key, $old[$key], 'Process') }
}
