# This test installs and removes Velvet on the disposable Windows Actions runner.
$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true') { throw 'Run this install test on an isolated GitHub Actions runner.' }
Set-Location (Join-Path $PSScriptRoot '..')
$Bundle = 'desktop/src-tauri/target/x86_64-pc-windows-msvc/release/bundle/nsis'
$Version = (Get-Content frontend/package.json | ConvertFrom-Json).version
$Installer = (Get-Item (Join-Path $Bundle "Velvet_${Version}_x64-setup.exe")).FullName
$Area = Join-Path $env:RUNNER_TEMP "velvet-install-$([guid]::NewGuid())"
$Root = Join-Path $Area 'Папка Velvet с пробелами'
$Core = Join-Path $Root 'Core'
$SavedLocal = $env:LOCALAPPDATA
$env:LOCALAPPDATA = Join-Path $Area 'Старый профиль'
$env:VELVET_TEST_LEGACY = Join-Path $env:LOCALAPPDATA 'Velvet/data'
$env:PYTHONPATH = Join-Path $PWD 'backend'
$Python = Join-Path $PWD '.venv/Scripts/python.exe'

function Start-TestSidecar {
    $Settings = [System.Diagnostics.ProcessStartInfo]::new((Join-Path $Core 'velvet-backend.exe'))
    $Settings.ArgumentList.Add('--desktop-core')
    $Settings.ArgumentList.Add($Core)
    $Settings.UseShellExecute = $false
    $Settings.RedirectStandardOutput = $true
    $Settings.RedirectStandardInput = $true
    $Settings.StandardOutputEncoding = [System.Text.Encoding]::UTF8
    $Settings.Environment['PYTHONIOENCODING'] = 'utf-8'
    [System.Diagnostics.Process]::Start($Settings)
}

function Read-ControlLine($Child) {
    $Read = $Child.StandardOutput.ReadLineAsync()
    if (!$Read.Wait(30000) -or $null -eq $Read.Result) { throw 'Sidecar readiness timed out or the process exited.' }
    $Read.Result
}

function Stop-TestSidecar($Child) {
    $Child.StandardInput.WriteLine('prepare-update')
    if ((Read-ControlLine $Child) -ne 'VELVET_UPDATE=ready') { throw 'Idle sidecar refused to shut down.' }
    if ((Read-ControlLine $Child) -ne 'VELVET_STOPPED') { throw 'Sidecar did not acknowledge a drained database.' }
    if (!$Child.WaitForExit(15000) -or $Child.ExitCode -ne 0) { throw 'Sidecar did not exit gracefully.' }
}

$Child = $null
try {
    @'
import os
from pathlib import Path
from velvet.db import open_database, put
from velvet.demo import DEMO

folder = Path(os.environ["VELVET_TEST_LEGACY"])
engine = open_database(folder)
with engine.begin() as conn:
    put(conn, "character", {**DEMO.model_dump(exclude={"confirmed"}), "id": "active", "version": 1, "demo": True})
    put(conn, "messages", {"id": "sample", "role": "user", "content": "local test"})
    put(conn, "settings", {"id": "local", "panel": False, "profile": "balanced", "hardware": "auto"})
engine.dispose()
'@ | & $Python -
    if ($LASTEXITCODE) { exit $LASTEXITCODE }

    foreach ($Attempt in 1,2) {
        $Path = if ($Attempt -eq 1) { $Root } else { $Core }
        $InstallArgs = if ($Attempt -eq 1) { "/S /D=$Path" } else { "/S /UPDATE /D=$Path" }
        $Run = Start-Process -FilePath $Installer -ArgumentList $InstallArgs -Wait -PassThru
        if ($Run.ExitCode -ne 0 -or !(Test-Path (Join-Path $Core 'velvet.exe'))) {
            throw "NSIS installation $Attempt failed."
        }

        $Child = Start-TestSidecar
        $Line = Read-ControlLine $Child
        if (!$Line.StartsWith('VELVET_URL=')) { throw "Sidecar startup failed: $Line" }
        $Url = $Line.Substring('VELVET_URL='.Length)
        Invoke-RestMethod "$Url/api/v1/session" -Method Post -SessionVariable VelvetSession | Out-Null
        $InstalledVersion = (Invoke-RestMethod "$Url/openapi.json" -WebSession $VelvetSession).info.version
        if ($InstalledVersion -ne $Version) { throw "Expected installed Velvet $Version, found $InstalledVersion." }
        $State = Invoke-RestMethod "$Url/api/v1/state" -WebSession $VelvetSession
        if (!$State.image_workspace) { throw 'Installed app did not select the image workspace.' }
        if (!$State.character.persona_id -or $State.messages[0].content -ne 'local test' -or $State.settings.panel) {
            throw 'Legacy profile, history or settings did not survive installation.'
        }
        $Layout = Invoke-RestMethod "$Url/api/v1/storage" -WebSession $VelvetSession
        if ($Layout.root -ne $Root -or $Layout.folders.core -ne $Core) { throw 'Unexpected storage layout.' }
        $EngineSetup = Invoke-RestMethod "$Url/api/v1/engines" -WebSession $VelvetSession
        if (!$EngineSetup.enabled -or $EngineSetup.engines.comfyui.target -ne (Join-Path $Root 'Engines/ComfyUI')) {
            throw 'The packaged Engine Setup Manager did not use the installed storage root.'
        }
        if ($Attempt -eq 1) {
            New-Item -ItemType Directory -Force "$Root/Models/Text_Encoders/fixture" | Out-Null
            Set-Content "$Root/Models/Text_Encoders/fixture/one.safetensors" 'fixture'
        }
        $Lab = Invoke-RestMethod "$Url/api/v1/lab" -WebSession $VelvetSession
        if (!$Lab.enabled -or $Lab.state -ne 'idle' -or $Lab.preferences.keep_alive -ne 900 -or
            $Lab.preferences.protection.mode -ne 'adaptive' -or $Lab.preferences.protection.reserve -ne 1024 -or
            $Lab.preferences.protection.seconds -ne 2 -or
            $Lab.ram_total -le 0 -or $Lab.gpu.source -notin @('nvml','smi','unavailable')) {
            throw 'The packaged test lab did not expose a valid idle hardware snapshot.'
        }
        $Profiles = Invoke-RestMethod "$Url/api/v1/lab/images" -WebSession $VelvetSession
        if (!$Profiles.profiles.illustrious -or !$Profiles.profiles.anima -or !$Profiles.profiles.moss -or
            !$Profiles.profiles.krea2 -or !$Profiles.profiles.krea2_turbo) {
            throw 'The packaged ComfyUI profiles are missing.'
        }
        $Scan = Invoke-RestMethod "$Url/api/v1/engines/comfyui/scan" -Method Post -WebSession $VelvetSession
        $Group = $Scan.catalog.groups | Where-Object { $_.directory -eq 'Text_Encoders' }
        if (!$EngineSetup.preferences.auto_start -or $Group.checked -or $Group.files[0].name -ne 'fixture/one.safetensors') {
            throw 'The packaged catalog did not preserve the offline model list.'
        }
        foreach ($Directory in @('Core','Data','Engines/Ollama','Engines/ComfyUI','Models','Workflows','Backups','Cache','Logs')) {
            if (!(Test-Path (Join-Path $Root $Directory) -PathType Container)) { throw "Missing $Directory" }
        }
        if (!(Test-Path "$env:VELVET_TEST_LEGACY/velvet.sqlite3") -or @(Get-ChildItem "$Root/Backups" -Filter 'migration-*.sqlite3').Count -ne 1) {
            throw 'The source and exactly one migration backup must be preserved.'
        }
        $Backups = Join-Path $Root 'Backups'
        if ($Attempt -eq 1) {
            Rename-Item $Backups 'BackupsOffline'
            try {
                $Child.StandardInput.WriteLine('prepare-update')
                $Reply = Read-ControlLine $Child
                if ($Reply -ne 'VELVET_UPDATE=backup-error') {
                    throw "Sidecar did not reject an unavailable backup directory. Reply: $Reply."
                }
                if ((Invoke-RestMethod "$Url/api/v1/health").mode -ne 'mock') {
                    throw 'Sidecar became unavailable after a failed backup.'
                }
            } finally {
                Rename-Item (Join-Path $Root 'BackupsOffline') 'Backups'
            }
        }
        Stop-TestSidecar $Child
        if (@(Get-ChildItem $Backups -Filter 'update-*.sqlite3').Count -ne $Attempt) {
            throw 'Sidecar did not preserve a new update backup before shutdown.'
        }
        $Child.Dispose()
        $Child = $null
    }

    # Reproduce a missing Data folder in this disposable installation only.
    Rename-Item (Join-Path $Root 'Data') 'DataOffline'
    $Child = Start-TestSidecar
    $Failure = Read-ControlLine $Child
    if (!$Failure.StartsWith('VELVET_STORAGE_ERROR=') -or !$Child.WaitForExit(15000)) {
        throw 'Missing storage was not detected.'
    }
    $Detail = $Failure.Substring('VELVET_STORAGE_ERROR='.Length) | ConvertFrom-Json
    if (!$Detail.missing -or $Detail.message -notmatch 'Сохранённая база Velvet недоступна') {
        throw 'The UTF-8 recovery message was lost.'
    }
    $Child.Dispose()
    $Child = $null
    $Sidecar = Join-Path $Core 'velvet-backend.exe'
    $Support = & $Sidecar --desktop-core $Core --support collect | ConvertFrom-Json
    $Zip = @(Get-ChildItem (Join-Path $Root 'Logs') -Filter 'Velvet_Diagnostics_*.zip')
    if ($LASTEXITCODE -or $Zip.Count -ne 1 -or (Test-Path "$Root/Data/velvet.sqlite3")) {
        throw 'Offline diagnostics must work without creating a database.'
    }
    $Report = [System.IO.Compression.ZipFile]::OpenRead($Zip[0].FullName)
    try {
        if (!$Report.GetEntry('summary.txt') -or !$Report.GetEntry('storage.log')) {
            throw 'The offline archive is incomplete.'
        }
    } finally { $Report.Dispose() }
    $Recovered = & $Sidecar --desktop-core $Core --support new | ConvertFrom-Json
    if ($LASTEXITCODE -or $Recovered -notmatch 'База подготовлена' -or !(Test-Path "$Root/DataOffline/velvet.sqlite3")) {
        throw 'Explicit recovery failed or touched the original database.'
    }
    $Child = Start-TestSidecar
    if (!(Read-ControlLine $Child).StartsWith('VELVET_URL=')) { throw 'Recovered storage did not open.' }
    Stop-TestSidecar $Child
} finally {
    if ($Child -and !$Child.HasExited) { $Child.Kill($true); $Child.WaitForExit() }
    $Uninstall = Join-Path $Core 'uninstall.exe'
    if (Test-Path $Uninstall) { Start-Process -FilePath $Uninstall -ArgumentList '/S' -Wait }
    $env:LOCALAPPDATA = $SavedLocal
    Remove-Item -Recurse -Force $Area
}
