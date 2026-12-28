param(
    [switch]$SkipBuild,
    [string[]]$Scenario
)
$ErrorActionPreference = 'Stop'
Push-Location -LiteralPath (Split-Path -Parent $PSScriptRoot)
try {
    if (!$SkipBuild) {
        npm.cmd run test:smoke
        if ($LASTEXITCODE -ne 0) { throw "Chat test build failed ($LASTEXITCODE)" }
    }
    # The same runner owns the mock and the disposable workspace on all platforms.
    node.exe .\tests\chat-regression.mjs @Scenario
    if ($LASTEXITCODE -ne 0) { throw "Desktop tests failed ($LASTEXITCODE)" }
} finally {
    Pop-Location
}
