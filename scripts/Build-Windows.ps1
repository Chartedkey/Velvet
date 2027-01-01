param([switch]$SignedRelease)
$ErrorActionPreference = 'Stop'
Set-Location (Join-Path $PSScriptRoot '..')
$Python = Join-Path $PWD '.venv/Scripts/python.exe'
$Target = 'x86_64-pc-windows-msvc'
$TauriCli = Join-Path $PWD 'frontend/node_modules/@tauri-apps/cli/tauri.js'
$Sidecar = 'desktop/src-tauri/binaries'
$SevenZip = Join-Path $PWD 'desktop/src-tauri/target/7zip-26.06'
$SevenZipArchive = Join-Path $SevenZip '7z2606-extra.7z'
$SevenZipHash = '396c180f12d2247c24b0b1fcd482c6fc2a2700f61211ffede1061dd971f5e104'
New-Item -ItemType Directory -Force $SevenZip | Out-Null
if (!(Test-Path $SevenZipArchive) -or (Get-FileHash $SevenZipArchive).Hash -ne $SevenZipHash) {
    Invoke-WebRequest 'https://github.com/ip7z/7zip/releases/download/26.06/7z2606-extra.7z' -OutFile $SevenZipArchive
}
if ((Get-FileHash $SevenZipArchive).Hash -ne $SevenZipHash) { throw 'Unexpected 7-Zip Extra SHA-256.' }
$Bootstrap = Join-Path $env:ProgramFiles '7-Zip/7z.exe'
if (Test-Path $Bootstrap) {
    & $Bootstrap x -y "-o$SevenZip" $SevenZipArchive 'x64/7za.exe' 'License.txt'
} else {
    & (Join-Path $env:SystemRoot 'System32/tar.exe') -xf $SevenZipArchive -C $SevenZip 'x64/7za.exe' 'License.txt'
}
if ($LASTEXITCODE -or !(Test-Path "$SevenZip/x64/7za.exe") -or !(Test-Path "$SevenZip/License.txt")) {
    throw 'Could not extract the x64 decoder from the verified 7-Zip Extra package.'
}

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
    --add-data "${SevenZip}/x64/7za.exe:7zip" --add-data "${SevenZip}/License.txt:7zip" `
    --collect-data cv2 --copy-metadata numpy --collect-submodules uvicorn --collect-data alembic scripts/backend_entry.py
if ($LASTEXITCODE) { exit $LASTEXITCODE }

if ($env:GITHUB_ACTIONS -eq 'true') {
    $Detector = Start-Process -FilePath "$Sidecar/velvet-backend-$Target.exe" -ArgumentList '--check-face-detector' -Wait -PassThru
    if ($Detector.ExitCode -ne 0) { throw 'Packaged face detector did not recognize the demo portrait.' }
    $env:VELVET_TEST_7ZIP = Join-Path $SevenZip 'x64/7za.exe'
    $env:PYTHONPATH = Join-Path $PWD 'backend'
    & $Python -m pytest -q backend/tests/test_engine_setup.py backend/tests/test_engine_runtime.py backend/tests/test_lab.py backend/tests/test_lab016.py backend/tests/test_lab017.py backend/tests/test_lab018.py backend/tests/test_lab019.py backend/tests/test_lab021.py backend/tests/test_lab022.py backend/tests/test_lab023.py backend/tests/test_lab024.py backend/tests/test_lab025.py backend/tests/test_dialogue.py backend/tests/test_chat_photos.py backend/tests/test_long_chat.py backend/tests/test_persona_assistant.py backend/tests/test_temperatures.py backend/tests/test_face.py backend/tests/test_image_graphs.py backend/tests/test_comfy.py backend/tests/test_support.py
    if ($LASTEXITCODE) { exit $LASTEXITCODE }
    Remove-Item Env:VELVET_TEST_7ZIP
}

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
        cargo test --release --locked --target $Target -- --nocapture --test-threads=1
        if ($LASTEXITCODE) { exit $LASTEXITCODE }
    } finally {
        Remove-Item Env:VELVET_CI_SIGNATURE_FIXTURE -ErrorAction SilentlyContinue
        Remove-Item -Recurse -Force $Fixture
        $env:TAURI_SIGNING_PRIVATE_KEY = $SavedPrivateKey
        $env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD = $SavedPassword
    }
    $BundleConfig = @()
    if ($SignedRelease) {
        foreach ($Required in @('TAURI_SIGNING_PRIVATE_KEY', 'VELVET_UPDATE_PUBLIC_KEY')) {
            if (![Environment]::GetEnvironmentVariable($Required)) { throw "Missing $Required" }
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
