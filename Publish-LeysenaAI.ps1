[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'

Push-Location -LiteralPath $PSScriptRoot
try {
    if (!(Test-Path -LiteralPath 'node_modules\@tauri-apps\cli\tauri.js')) {
        & npm.cmd ci --no-fund --no-audit
        if ($LASTEXITCODE -ne 0) { throw 'Failed to install locked dependencies.' }
    }
    & npm.cmd run build:desktop
    if ($LASTEXITCODE -ne 0) { throw 'Desktop build failed.' }

    $target = if ($env:CARGO_TARGET_DIR) { $env:CARGO_TARGET_DIR } else { 'src-tauri\target' }
    $binary = Join-Path $target 'release\leysenaai.exe'
    $output = Join-Path $PSScriptRoot 'release'
    [IO.Directory]::CreateDirectory($output) | Out-Null
    Copy-Item -LiteralPath $binary -Destination (Join-Path $output 'LeysenaAI.exe') -Force
    Get-Item -LiteralPath (Join-Path $output 'LeysenaAI.exe') | Select-Object FullName, Length, LastWriteTime
}
finally {
    Pop-Location
}
