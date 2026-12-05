param([int]$Port = 0)
$ErrorActionPreference = 'Stop'
Set-Location (Join-Path $PSScriptRoot '..')
$Python = Join-Path $PWD '.venv/Scripts/python.exe'
if (!(Test-Path $Python) -or !(Test-Path 'frontend/dist/index.html')) {
    throw 'Сначала установите зависимости и соберите интерфейс по README.md.'
}
$env:PYTHONPATH = Join-Path $PWD 'backend'
& $Python -m velvet --port $Port --open
exit $LASTEXITCODE
