param([Parameter(Mandatory)][string]$Binary)
$ErrorActionPreference='Stop'
$Binary=(Resolve-Path -LiteralPath $Binary).Path
$env:WEBVIEW2_USER_DATA_FOLDER=Join-Path $env:TEMP ("leysena-webview-"+[guid]::NewGuid().ToString('N'))
$server=Start-Process -FilePath (Get-Command node.exe).Source -ArgumentList 'tests/mock.mjs' -PassThru -WindowStyle Hidden
try {
 Start-Sleep -Milliseconds 700
 if ($server.HasExited) {throw 'Local mock did not start'}
 $clock=[Diagnostics.Stopwatch]::StartNew()
 $proc=Start-Process -FilePath $Binary -PassThru -WindowStyle Hidden
 $report=Join-Path $env:TEMP "leysena-smoke-$($proc.Id)\report.json"
 $last=''
 while (!$proc.HasExited -and $clock.Elapsed.TotalSeconds -lt 85){
  if (Test-Path -LiteralPath $report) {
   try {$r=Get-Content -Raw -LiteralPath $report -Encoding utf8 | ConvertFrom-Json} catch {continue}
   if ($r.point -ne $last){
    $last=$r.point
    Write-Output ("{0}ms {1}" -f $clock.ElapsedMilliseconds,($r | ConvertTo-Json -Compress))
    Start-Sleep -Milliseconds 800
    $tree=Get-CimInstance Win32_Process -Filter "Name = 'msedgewebview2.exe' OR ProcessId = $($proc.Id)" -Property ProcessId,ParentProcessId,Name,WorkingSetSize,PrivatePageCount
    $ids=@($proc.Id)
    for($i=0;$i -lt 5;$i++){$ids+=@($tree | Where-Object {$_.ParentProcessId -in $ids -and $_.ProcessId -notin $ids} | ForEach-Object {$_.ProcessId})}
    $procs=@($tree | Where-Object {$_.ProcessId -in $ids})
    if($procs.Count){
      $private=($procs|Measure-Object PrivatePageCount -Sum).Sum /1MB
      $ws=($procs|Measure-Object WorkingSetSize -Sum).Sum /1MB
      Write-Output ('Processes {0} private MiB {1:N1} sum WS MiB {2:N1}' -f $procs.Count,$private,$ws)
      $condition=($ids | ForEach-Object {"IDProcess = $_"}) -join ' OR '
      try {
        $meters=@(Get-CimInstance Win32_PerfFormattedData_PerfProc_Process -Filter $condition -Property IDProcess,WorkingSetPrivate)
        if ($meters.Count -eq $procs.Count) {Write-Output ('Private working set MiB {0:N1}' -f (($meters | Measure-Object WorkingSetPrivate -Sum).Sum /1MB))}
      } catch {Write-Output 'Private working set counters unavailable'}
    }
   }
  }
  Start-Sleep -Milliseconds 80
 }
 if (!$proc.HasExited) { $proc.CloseMainWindow() | Out-Null }
 if ($last -ne 'ok') {throw "Smoke test failed, last status $last"}
} finally {
 if (!$server.HasExited){ Stop-Process -InputObject $server }
}
