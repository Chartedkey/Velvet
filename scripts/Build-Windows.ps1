$ErrorActionPreference = 'Stop'
Set-Location (Join-Path $PSScriptRoot '..')
$Python = Join-Path $PWD '.venv/Scripts/python.exe'
$Target = 'x86_64-pc-windows-msvc'
$TauriCli = Join-Path $PWD 'frontend/node_modules/@tauri-apps/cli/tauri.js'
$Sidecar = 'desktop/src-tauri/binaries'

npm --prefix frontend ci
if ($LASTEXITCODE) { exit $LASTEXITCODE }
npm --prefix frontend run build
if ($LASTEXITCODE) { exit $LASTEXITCODE }

& $Python -m PyInstaller --noconfirm --clean --onefile --name "velvet-backend-$Target" `
    --distpath $Sidecar --workpath 'desktop/src-tauri/target/pyinstaller' `
    --specpath 'desktop/src-tauri/target' --paths (Join-Path $PWD 'backend') `
    --add-data "$(Join-Path $PWD 'frontend/dist'):frontend/dist" `
    --add-data "$(Join-Path $PWD 'backend/alembic'):alembic" `
    --add-data "$(Join-Path $PWD 'config'):config" `
    --collect-submodules uvicorn --collect-data alembic scripts/backend_entry.py
if ($LASTEXITCODE) { exit $LASTEXITCODE }

# Confirm that the bundled Python runtime starts, migrates, and serves the browser UI.
$Directory = Join-Path ([System.IO.Path]::GetTempPath()) ([guid]::NewGuid().ToString())
$PreviousData = $env:VELVET_DATA_DIR
$env:VELVET_DATA_DIR = $Directory
$Process = $null
$StartupLog = Join-Path ([System.IO.Path]::GetTempPath()) "velvet-$([guid]::NewGuid()).log"
try {
    $Process = Start-Process -FilePath "$Sidecar/velvet-backend-$Target.exe" -PassThru `
        -RedirectStandardOutput $StartupLog
    for ($Attempt = 0; $Attempt -lt 100; $Attempt++) {
        $Line = Get-Content $StartupLog | Select-String '^VELVET_URL=' | Select-Object -First 1
        if ($Line) { break }
        if ($Process.HasExited) { throw 'Velvet backend sidecar exited before readiness.' }
        Start-Sleep -Milliseconds 200
    }
    if (!$Line) { throw 'Velvet backend sidecar did not report readiness.' }
    $Url = $Line.Line.Substring('VELVET_URL='.Length)
    $Health = Invoke-RestMethod "$Url/api/v1/health"
    if ($Health.mode -ne 'mock' -or (Invoke-WebRequest -UseBasicParsing $Url).StatusCode -ne 200) {
        throw 'Velvet backend sidecar did not serve the demo.'
    }
} finally {
    if ($Process -and !$Process.HasExited) { taskkill /PID $Process.Id /T /F | Out-Null }
    if (Test-Path $Directory) { Remove-Item -Recurse -Force $Directory }
    if (Test-Path $StartupLog) { Remove-Item -Force $StartupLog }
    $env:VELVET_DATA_DIR = $PreviousData
}

Push-Location desktop/src-tauri
try {
    cargo test --release --locked --target $Target
    if ($LASTEXITCODE) { exit $LASTEXITCODE }
    node $TauriCli build --ci --target $Target -- --locked
    exit $LASTEXITCODE
} finally {
    Pop-Location
}
