param([Parameter(Mandatory)][string]$Binary)
$ErrorActionPreference = 'Stop'
$Binary = (Resolve-Path -LiteralPath $Binary).Path

# Profiling is opt-in. The runner can continue watching the app and release
# its workspace independently of slow Windows performance counters.
function Write-DesktopMemory([int]$AppId) {
    Start-Sleep -Milliseconds 800
    $app = Get-Process -Id $AppId -ErrorAction SilentlyContinue
    if (!$app -or $app.Path -ne $Binary) { return }
    $tree = Get-CimInstance Win32_Process -Filter "Name = 'msedgewebview2.exe' OR ProcessId = $AppId" -Property ProcessId,ParentProcessId,Name,WorkingSetSize,PrivatePageCount
    $ids = @($AppId)
    for ($i = 0; $i -lt 5; $i++) {
        $ids += @($tree | Where-Object { $_.ParentProcessId -in $ids -and $_.ProcessId -notin $ids } | ForEach-Object { $_.ProcessId })
    }
    $procs = @($tree | Where-Object { $_.ProcessId -in $ids })
    if (!$procs.Count) { return }
    $private = ($procs | Measure-Object PrivatePageCount -Sum).Sum / 1MB
    $ws = ($procs | Measure-Object WorkingSetSize -Sum).Sum / 1MB
    Write-Output ('Processes {0} private MiB {1:N1} sum WS MiB {2:N1}' -f $procs.Count,$private,$ws)
    $condition = ($ids | ForEach-Object { "IDProcess = $_" }) -join ' OR '
    try {
        $meters = @(Get-CimInstance Win32_PerfFormattedData_PerfProc_Process -Filter $condition -Property IDProcess,WorkingSetPrivate)
        if ($meters.Count -eq $procs.Count) {
            Write-Output ('Private working set MiB {0:N1}' -f (($meters | Measure-Object WorkingSetPrivate -Sum).Sum / 1MB))
        }
    } catch { Write-Output 'Private working set counters unavailable' }
}

$runner = Join-Path $PSScriptRoot 'chat-regression.mjs'
node.exe $runner --measure $Binary | ForEach-Object {
    $eventData = $_ | ConvertFrom-Json
    $report = $eventData.report
    Write-Output ("{0}ms {1}" -f $eventData.ms,($report | ConvertTo-Json -Compress -Depth 8))
    if ($report.point -ne 'ok' -and $report.point -notlike 'passed *') {
        Write-DesktopMemory $eventData.pid
    }
}
if ($LASTEXITCODE -ne 0) { throw "Desktop measurement failed ($LASTEXITCODE)" }
