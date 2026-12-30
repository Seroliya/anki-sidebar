#requires -Version 5.1
param(
    [ValidateSet('Install', 'Remove', 'Status', 'Stage')]
    [string]$Action = 'Status',
    [switch]$BridgeOnly,
    [string]$DshDirectory = (Join-Path $env:LOCALAPPDATA 'Programs\DeepSeek Harness'),
    [string]$AnkiDirectory = (Join-Path $env:APPDATA 'Anki2')
)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$bin = Join-Path $DshDirectory 'resources\runtime\cli\bin\dsh.cmd'
$exe = Join-Path $DshDirectory 'DeepSeek Harness.exe'
$homeDirectory = if ($env:DSH_HOME) { $env:DSH_HOME } else { Join-Path $env:USERPROFILE '.dsh' }
$profileDirectory = Join-Path $homeDirectory 'profiles\desktop'
$profileJson = Join-Path $profileDirectory 'package.json'
$installed = Join-Path $profileDirectory 'node_modules\dsh-anki-sidebar'
$dataDirectory = Join-Path $env:LOCALAPPDATA 'DSH-Anki'
$plugin = Join-Path $dataDirectory 'plugin'
$addon = Join-Path $AnkiDirectory 'addons21\dsh_anki_sidebar'
$codexBridge = Join-Path $dataDirectory 'codex\bridge.json'
$name = 'dsh-anki-sidebar'
$bridgeFiles = @('__init__.py', 'dock.py', 'win32.py', 'protocol.py', 'manifest.json')
$pluginFiles = @('package.json', 'cordis.patch.yml', 'assets\icon.svg', 'lib\protocol.js', 'lib\host.js', 'lib\client.js')
$utf8 = New-Object System.Text.UTF8Encoding($false)

function Read-PanelJson([string]$File) {
    return ([IO.File]::ReadAllText($File, [Text.Encoding]::UTF8) | ConvertFrom-Json)
}
function Test-PanelCopies([string]$From, [string]$To, [string[]]$Names) {
    foreach ($file in $Names) {
        $copy = Join-Path $To $file
        if (!(Test-Path -LiteralPath $copy -PathType Leaf)) {return $false}
        if ((Get-FileHash -LiteralPath (Join-Path $From $file)).Hash -ne (Get-FileHash -LiteralPath $copy).Hash) {return $false}
    }
    return $true
}
function Copy-PanelFiles([string]$From, [string]$To, [string[]]$Names) {
    foreach ($file in $Names) {
        $path = Join-Path $To $file
        [IO.Directory]::CreateDirectory((Split-Path -Parent $path)) | Out-Null
        Copy-Item -LiteralPath (Join-Path $From $file) -Destination $path -Force
    }
}
function Get-PanelStatus {
    $meta = Join-Path $addon 'meta.json'
    $enabled = (Test-Path -LiteralPath $meta) -and !(Read-PanelJson $meta).disabled
    if ($BridgeOnly) {
        return [PSCustomObject]@{
            AnkiEnabled = $enabled
            AnkiFiles = Test-PanelCopies (Join-Path $root 'anki_addon') $addon $bridgeFiles
            AnkiAddon = $addon
        }
    }
    $cfg = Read-PanelJson $profileJson
    [PSCustomObject]@{
        Desktop = (Get-Item -LiteralPath $exe).VersionInfo.FileVersion
        Selected = $cfg.dsh.profile.bundles -contains $name
        DshFiles = Test-PanelCopies $root $installed $pluginFiles
        AnkiEnabled = $enabled
        AnkiFiles = Test-PanelCopies (Join-Path $root 'anki_addon') $addon $bridgeFiles
        Package = $plugin
        AnkiAddon = $addon
    }
}
function Install-PanelBridge {
    Copy-PanelFiles (Join-Path $root 'anki_addon') $addon $bridgeFiles
    $manifest = Read-PanelJson (Join-Path $addon 'manifest.json')
    $metaPath = Join-Path $addon 'meta.json'
    $meta = if (Test-Path -LiteralPath $metaPath) {Read-PanelJson $metaPath} else {[PSCustomObject]@{}}
    foreach ($member in @('name','human_version','mod')) {
        $meta | Add-Member -NotePropertyName $member -NotePropertyValue $manifest.$member -Force
    }
    $meta | Add-Member -NotePropertyName disabled -NotePropertyValue $false -Force
    [IO.File]::WriteAllText($metaPath, ($meta | ConvertTo-Json -Depth 32), $utf8)
}
function Save-PanelDirectory([string]$Folder, [string]$BackupDirectory) {
    if (!(Test-Path -LiteralPath $Folder)) { return }
    $actual = (Resolve-Path -LiteralPath $Folder).Path
    $expected = [IO.Path]::GetFullPath($Folder)
    $destination = [IO.Path]::GetFullPath((Join-Path $BackupDirectory (Split-Path -Leaf $Folder)))
    if ($actual -ne $expected -or (Split-Path -Parent $destination) -ne (Resolve-Path -LiteralPath $BackupDirectory).Path) {
        throw 'Unexpected backup target.'
    }
    Move-Item -LiteralPath $actual -Destination $destination
}
if (!$BridgeOnly -and (!(Test-Path -LiteralPath $bin) -or !(Test-Path -LiteralPath $profileJson))) {
    throw 'Open the installed Windows DSH desktop once before installing the plugin.'
}
if ($Action -eq 'Status') { Get-PanelStatus; return }
if ($BridgeOnly -and $Action -eq 'Stage') { throw 'Stage only refreshes a linked DSH desktop package.' }
if (!$BridgeOnly -and $Action -ne 'Stage' -and (Get-Process -Name 'DeepSeek Harness' -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $exe })) {
    throw 'Quit DeepSeek Harness first to keep running tasks safe.'
}
if (!(Test-Path -LiteralPath (Join-Path $AnkiDirectory 'addons21') -PathType Container)) {
    throw 'Open Anki once, or specify the correct AnkiDirectory.'
}
$targets = if ($BridgeOnly) { @($addon) } else { @($plugin, $addon) }
foreach ($folder in $targets) {
    if (Test-Path -LiteralPath $folder) {
        if ((Get-Item -LiteralPath $folder).Attributes -band [IO.FileAttributes]::ReparsePoint) {
            throw "Unexpected directory link: $folder"
        }
        if ($folder -eq $plugin) {
            if ((Read-PanelJson (Join-Path $folder 'package.json')).name -ne $name) {throw "Unrelated directory: $folder"}
        } elseif ((Read-PanelJson (Join-Path $folder 'manifest.json')).package -ne 'dsh_anki_sidebar') {
            throw "Unrelated add-on: $folder"
        }
        if (Get-ChildItem -LiteralPath $folder -Recurse -Force -Attributes ReparsePoint) {
            throw "Unexpected file link in: $folder"
        }
    }
}
$backup = Join-Path $dataDirectory ('backups\panel-' + (Get-Date -Format 'yyyyMMdd-HHmmss-fff'))
[IO.Directory]::CreateDirectory($backup) | Out-Null
if ($BridgeOnly) {
    if ($Action -eq 'Remove') {
        $inDsh = (Test-Path -LiteralPath $profileJson) -and ((Read-PanelJson $profileJson).dsh.profile.bundles -contains $name)
        if ($inDsh -or (Test-Path -LiteralPath $codexBridge)) { throw 'Remove the DSH and Codex plugins before removing their shared Anki add-on.' }
        Save-PanelDirectory $addon $backup
        "Removed Anki bridge. Backup: $backup"
        return
    }
    if (Test-Path -LiteralPath $addon) { Copy-Item -LiteralPath $addon -Destination $backup -Recurse }
    Install-PanelBridge
    $status = Get-PanelStatus
    if (!$status.AnkiFiles -or !$status.AnkiEnabled) { throw "Anki installation did not verify. See $backup" }
    $status
    return
}
foreach ($file in @('package.json','pnpm-lock.yaml','pnpm-workspace.yaml')) {
    $source = Join-Path $profileDirectory $file
    if (Test-Path -LiteralPath $source) { Copy-Item -LiteralPath $source -Destination $backup }
}
$cfg = Read-PanelJson $profileJson
$previous = $cfg.dependencies.'dsh-anki-sidebar'
$target = 'link:' + $plugin.Replace('\','/')
if ($previous -and $previous.Replace('\','/') -ne $target) {throw 'A different Anki sidebar package is already installed.'}
if ($Action -eq 'Stage') {
    # Refresh only a verified, already linked package on disk. Never change
    # DSH's running extension registry, dependency graph or user sessions.
    $link = Get-Item -LiteralPath $installed -Force -ErrorAction SilentlyContinue
    if (!$previous -or $cfg.dsh.profile.bundles -notcontains $name -or !$link -or
        $link.LinkType -ne 'Junction' -or @($link.Target).Count -ne 1 -or
        [IO.Path]::GetFullPath(@($link.Target)[0]) -ne [IO.Path]::GetFullPath($plugin)) {
        throw 'Stage requires an existing DSH installation. Quit DSH and use Install for other layouts.'
    }
    Copy-Item -LiteralPath $plugin -Destination $backup -Recurse
    Copy-PanelFiles $root $plugin $pluginFiles
    $status = Get-PanelStatus
    if (!$status.DshFiles) { throw "Staged files did not verify. See $backup" }
    $status
    return
}
if ($Action -eq 'Remove') {
    if ($previous) {
        & $bin plugin --profile desktop remove $name --config.ignore-scripts=true
        if ($LASTEXITCODE -ne 0) {throw 'DSH removal failed. Anki files were retained.'}
    }
    if ((Read-PanelJson $profileJson).dsh.profile.bundles -contains $name) {throw 'DSH did not deselect the plugin.'}
    # Some pnpm versions leave the link: junction in a hoisted node_modules.
    # Delete only the verified junction itself. Never recurse into the package.
    $link = Get-Item -LiteralPath $installed -Force -ErrorAction SilentlyContinue
    if ($link -and $link.LinkType -eq 'Junction' -and
        $link.FullName -eq [IO.Path]::GetFullPath($installed) -and
        @($link.Target).Count -eq 1 -and
        [IO.Path]::GetFullPath(@($link.Target)[0]) -eq [IO.Path]::GetFullPath($plugin)) {
        [IO.Directory]::Delete($link.FullName, $false)
    }
    # Leave the previous package in the private backup location. Do not touch any profile.
    Save-PanelDirectory $plugin $backup
    if (Test-Path -LiteralPath $codexBridge) { 'Anki add-on retained for Codex.' }
    else { Save-PanelDirectory $addon $backup }
    "Removed. Backup: $backup"
    return
}
foreach ($folder in @($plugin, $addon)) {
    if (Test-Path -LiteralPath $folder) {Copy-Item -LiteralPath $folder -Destination $backup -Recurse}
}
Copy-PanelFiles $root $plugin $pluginFiles
if (!$previous -or $cfg.dsh.profile.bundles -notcontains $name -or !(Test-Path -LiteralPath (Join-Path $profileDirectory 'node_modules\dsh-anki-sidebar\package.json'))) {
    & $bin plugin --profile desktop add $target --ignore-scripts
    if ($LASTEXITCODE -ne 0) { throw "DSH plugin installation failed. See $backup" }
}
if ((Read-PanelJson $profileJson).dsh.profile.bundles -notcontains $name) {throw 'Plugin was not enabled by DSH.'}
Install-PanelBridge
$status = Get-PanelStatus
if (!$status.Selected -or !$status.DshFiles -or !$status.AnkiFiles -or !$status.AnkiEnabled) {
    throw "Installed files do not match. See $backup"
}
$status
