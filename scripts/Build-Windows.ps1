param([switch]$SignedRelease)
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
    --add-data "$(Join-Path $PWD 'frontend/package.json'):frontend" `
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
    $Fixture = Join-Path ([System.IO.Path]::GetTempPath()) "velvet-signature-$([guid]::NewGuid())"
    New-Item -ItemType Directory $Fixture | Out-Null
    $SavedPrivateKey = $env:TAURI_SIGNING_PRIVATE_KEY
    $SavedPassword = $env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD
    try {
        Remove-Item Env:TAURI_SIGNING_PRIVATE_KEY -ErrorAction SilentlyContinue
        $FixturePassword = [guid]::NewGuid().ToString()
        $env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD = $FixturePassword
        node $TauriCli signer generate --ci --password $FixturePassword --write-keys "$Fixture/ephemeral.key" | Out-Null
        if ($LASTEXITCODE) { exit $LASTEXITCODE }
        Set-Content -Encoding utf8NoBOM "$Fixture/package.bin" 'Velvet signed test payload'
        node $TauriCli signer sign --private-key-path "$Fixture/ephemeral.key" --app-version 9.0.1 "$Fixture/package.bin" | Out-Null
        if ($LASTEXITCODE) { exit $LASTEXITCODE }
        $env:VELVET_CI_SIGNATURE_FIXTURE = $Fixture
        cargo test --release --locked --target $Target
        if ($LASTEXITCODE) { exit $LASTEXITCODE }
    } finally {
        Remove-Item Env:VELVET_CI_SIGNATURE_FIXTURE -ErrorAction SilentlyContinue
        Remove-Item -Recurse -Force $Fixture
        $env:TAURI_SIGNING_PRIVATE_KEY = $SavedPrivateKey
        $env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD = $SavedPassword
    }
    $BundleConfig = @()
    if ($SignedRelease) {
        foreach ($Required in @('TAURI_SIGNING_PRIVATE_KEY', 'VELVET_UPDATE_PUBLIC_KEY', 'VELVET_UPDATE_BASE_URL')) {
            if (![Environment]::GetEnvironmentVariable($Required)) { throw "Missing $Required" }
        }
        $Feed = [uri]$env:VELVET_UPDATE_BASE_URL
        if (!$Feed.IsAbsoluteUri -or $Feed.Scheme -ne 'https' -or $Feed.UserInfo -or $Feed.Query -or $Feed.Fragment) {
            throw 'VELVET_UPDATE_BASE_URL must be an HTTPS base URL.'
        }
        $Overlay = Join-Path $PWD 'target/release-updater.json'
        @{
            bundle = @{ createUpdaterArtifacts = $true }
            plugins = @{ updater = @{ pubkey = $env:VELVET_UPDATE_PUBLIC_KEY.Trim(); requireSignedVersion = $true } }
        } | ConvertTo-Json -Depth 6 | Set-Content -Encoding utf8NoBOM $Overlay
        $BundleConfig = @('--config', $Overlay)
    }
    node $TauriCli build --ci --target $Target @BundleConfig -- --locked
    exit $LASTEXITCODE
} finally {
    Pop-Location
}
