$projectPath = Join-Path $PSScriptRoot 'LeysenaAI/LeysenaAI.csproj'
$publishPath = Join-Path $env:LOCALAPPDATA 'LeysenaAI-builds/appearance'
$artifactsPath = Join-Path $env:TEMP 'LeysenaAI-appearance-build'

dotnet publish $projectPath --configuration Release --artifacts-path $artifactsPath --output $publishPath
exit $LASTEXITCODE
