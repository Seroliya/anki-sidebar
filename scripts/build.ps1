#requires -Version 5.1
param([switch]$Replace)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression
$root = Split-Path -Parent $PSScriptRoot
$manifest = [IO.File]::ReadAllText((Join-Path $root 'package.json')) | ConvertFrom-Json
$addon = [IO.File]::ReadAllText((Join-Path $root 'anki_addon\manifest.json')) | ConvertFrom-Json
$codex = [IO.File]::ReadAllText((Join-Path $root 'codex\plugin.json')) | ConvertFrom-Json
if ($manifest.name -ne 'dsh-anki-sidebar' -or $manifest.version -notmatch '^\d+\.\d+\.\d+$' -or
    $codex.name -ne 'anki-sidebar' -or $codex.version -ne $manifest.version -or
    $manifest.version -ne $addon.human_version) {throw 'Inconsistent package versions.'}

# Never include a profile, credentials, collection, generated cache or installed dependencies.
$files = @(
    'README.md', 'PROJECT.md', 'package.json', 'cordis.patch.yml', 'assets/icon.svg', 'docs/codex-launcher.png',
    'lib/client.js', 'lib/host.js', 'lib/protocol.js',
    'anki_addon/__init__.py', 'anki_addon/dock.py', 'anki_addon/manifest.json',
    'anki_addon/protocol.py', 'anki_addon/win32.py',
    'codex/client.js', 'codex/marketplace.json', 'codex/panel.css', 'codex/panel.html',
    'codex/panel.mjs', 'codex/plugin.json', 'codex/skills/anki/SKILL.md',
    'codex/mcp.json', 'codex/mcp.mjs', 'codex/mcp-client.js',
    'scripts/manage.ps1', 'scripts/build.ps1', 'scripts/codex.ps1',
    'tests/sandbox.py', 'tests/install.ps1', 'tests/host.test.js', 'tests/client.test.js',
    'tests/test_protocol.py', 'tests/test_dock.py', 'tests/codex.test.js', 'tests/mcp.test.js',
    'tests/install-codex.ps1', 'tests/codex-entry.mjs'
)
$dir = Join-Path $root 'dist'
if ((Test-Path -LiteralPath $dir) -and ((Get-Item -LiteralPath $dir).Attributes -band [IO.FileAttributes]::ReparsePoint)) {
    throw 'Unexpected output directory link.'
}
[IO.Directory]::CreateDirectory($dir) | Out-Null
$outFile = Join-Path $dir ('anki-sidebar-' + $manifest.version + '.zip')
$buffer = [IO.MemoryStream]::new()
try {
    $archive = [IO.Compression.ZipArchive]::new($buffer, [IO.Compression.ZipArchiveMode]::Create, $true)
    try {
        foreach ($relative in $files) {
            $source = Get-Item -LiteralPath (Join-Path $root $relative)
            if ($source.Attributes -band [IO.FileAttributes]::ReparsePoint) {throw "File link not packaged: $relative"}
            $entry = $archive.CreateEntry($relative, [IO.Compression.CompressionLevel]::Optimal)
            $entry.LastWriteTime = [DateTimeOffset]::new(2000,1,1,0,0,0,[TimeSpan]::Zero)
            $dest = $entry.Open()
            try {
                $bytes = [IO.File]::ReadAllBytes($source.FullName)
                $dest.Write($bytes, 0, $bytes.Length)
            } finally { $dest.Dispose() }
        }
    } finally { $archive.Dispose() }
    $buffer.Position = 0
    $hash = (Get-FileHash -InputStream $buffer -Algorithm SHA256).Hash
    if (Test-Path -LiteralPath $outFile) {
        if ((Get-Item -LiteralPath $outFile).Attributes -band [IO.FileAttributes]::ReparsePoint) {throw 'Unexpected file link.'}
        if (!$Replace -and (Get-FileHash -LiteralPath $outFile).Hash -ne $hash) {
            throw 'Different output exists. Bump the version or use -Replace.'
        }
    }
    [IO.File]::WriteAllBytes($outFile, $buffer.ToArray())
    if ((Get-FileHash -LiteralPath $outFile).Hash -ne $hash) {throw 'Archive verification failed.'}
    [PSCustomObject]@{File=$outFile; Count=$files.Count; SHA256=$hash}
} finally { $buffer.Dispose() }
