param([switch]$SkipBuild)
$ErrorActionPreference = 'Stop'
Push-Location -LiteralPath (Split-Path -Parent $PSScriptRoot)
$preview = $env:LEYSENA_SMOKE_PREVIEW
$webview = $env:WEBVIEW2_USER_DATA_FOLDER
try {
    if (!$SkipBuild) {
        npm.cmd run test:smoke
        if ($LASTEXITCODE -ne 0) { throw "Chat test build failed ($LASTEXITCODE)" }
    }
    $binary = '.\src-tauri\target\smoke\release\leysenaai.exe'
    # Each run has a fresh database and browser profile. The mock shares a
    # local port, so these scenarios must run sequentially.
    $scenarios = Get-Content -Raw -LiteralPath .\tests\chat-scenarios.json | ConvertFrom-Json
    foreach ($scenario in $scenarios) {
        $env:LEYSENA_SMOKE_PREVIEW = $scenario
        $label = if ($scenario) { $scenario } else { 'full' }
        Write-Output "Running $label"
        & .\tests\measure.ps1 -Binary $binary | ForEach-Object {
            if ($_ -match '^\d+ms (\{.*\})$') {
                $report = $Matches[1] | ConvertFrom-Json
                if ($report.point -ne 'ok') {
                    Write-Output "$label - $($report.point)"
                } else {
                    if ($report.overflow) { throw "Layout overflow in $label" }
                    Write-Output "$label passed - $($report.milestones.Count) checkpoints"
                }
            }
        }
    }
} finally {
    $env:LEYSENA_SMOKE_PREVIEW = $preview
    $env:WEBVIEW2_USER_DATA_FOLDER = $webview
    Pop-Location
}
