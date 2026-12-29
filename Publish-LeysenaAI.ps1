[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'

Push-Location -LiteralPath $PSScriptRoot
try {
    if (!(Test-Path -LiteralPath 'node_modules\@tauri-apps\cli\tauri.js')) {
        & npm.cmd ci --no-fund --no-audit
        if ($LASTEXITCODE -ne 0) { throw 'Failed to install locked dependencies.' }
    }
    & npm.cmd run package
    if ($LASTEXITCODE -ne 0) { throw 'Windows installer build failed.' }

    # Publish only this build's NSIS installer. Cargo's executable is a build input.
    $version = (Get-Content -LiteralPath 'src-tauri\tauri.conf.json' -Raw -Encoding UTF8 | ConvertFrom-Json).version
    $arch = & node.exe -p "process.arch === 'ia32' ? 'x86' : process.arch"
    if ($LASTEXITCODE -ne 0 -or $arch -notin 'x64','arm64','x86' -or $version -notmatch '^\d+\.\d+\.\d+$') {
        throw 'Invalid installer version or architecture.'
    }
    $name = 'LeysenaAI_{0}_{1}-setup.exe' -f $version, $arch
    $target = if ($env:CARGO_TARGET_DIR) { $env:CARGO_TARGET_DIR } else { 'src-tauri\target' }
    $installer = Get-Item -LiteralPath (Join-Path $target "release\bundle\nsis\$name")
    if ($installer.PSIsContainer -or ($installer.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $installer.VersionInfo.ProductVersion -ne $version) {
        throw 'Expected the matching Windows installer.'
    }
    $output = Join-Path $PSScriptRoot 'release'
    $directory = [IO.Directory]::CreateDirectory($output)
    if ($directory.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Unexpected release directory.' }
    $destination = Join-Path $output $name
    if (Test-Path -LiteralPath $destination) {
        $existing = Get-Item -LiteralPath $destination -Force
        if ($existing.PSIsContainer -or ($existing.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
            throw 'Unexpected installer destination.'
        }
    }
    Copy-Item -LiteralPath $installer.FullName -Destination $destination -Force
    Get-Item -LiteralPath $destination | Select-Object FullName, Length, LastWriteTime
}
finally {
    Pop-Location
}
