"""Fixed Windows dialogs and operations used by Engine Setup Manager."""
import ctypes
import os
import re
import subprocess
import uuid
from pathlib import Path

from .engine_archive import EngineError

OLLAMA_UNINSTALL = r"Software\Microsoft\Windows\CurrentVersion\Uninstall\{44E83376-CE68-45EB-8FC1-493500EB558C}_is1"
PICKER = r"""
Add-Type -AssemblyName System.Windows.Forms
$owner = [Windows.Forms.Form]::new()
$owner.TopMost = $true
if ($env:VELVET_PICK_MODE -eq 'directory') {
    $dialog = [Windows.Forms.FolderBrowserDialog]::new()
    $dialog.Description = 'Velvet'
    $dialog.ShowNewFolderButton = $false
} else {
    $dialog = [Windows.Forms.OpenFileDialog]::new()
    $dialog.Title = 'Velvet'
    $dialog.Filter = if ($env:VELVET_PICK_MODE -eq 'ollama') { 'OllamaSetup.exe|OllamaSetup.exe' } elseif ($env:VELVET_PICK_MODE -eq 'backup') { 'Velvet SQLite|*.sqlite3' } else { '7-Zip (*.7z)|*.7z' }
    $dialog.CheckFileExists = $true
}
try {
    if ($dialog.ShowDialog($owner) -eq [Windows.Forms.DialogResult]::OK) {
        if ($env:VELVET_PICK_MODE -eq 'directory') { $dialog.SelectedPath } else { $dialog.FileName }
    }
} finally { $dialog.Dispose(); $owner.Dispose() }
"""
SIGNER = r"""
$sig = Get-AuthenticodeSignature -LiteralPath $env:VELVET_ENGINE_PATH
if ($sig.Status -eq 'Valid' -and $sig.SignerCertificate) {
    $sig.SignerCertificate.GetNameInfo([Security.Cryptography.X509Certificates.X509NameType]::SimpleName, $false)
}
"""
VERSION = r"""
$file = Get-Item -LiteralPath $env:VELVET_ENGINE_PATH
$file.VersionInfo.ProductVersion
$file.VersionInfo.FileVersion
$app = Join-Path $file.DirectoryName 'ollama app.exe'
if (Test-Path -LiteralPath $app -PathType Leaf) {
    (Get-Item -LiteralPath $app).VersionInfo.ProductVersion
    (Get-Item -LiteralPath $app).VersionInfo.FileVersion
}
"""


def powershell(script: str, values: dict[str, str], timeout: int):
    program = Path(os.environ["SystemRoot"]) / "System32/WindowsPowerShell/v1.0/powershell.exe"
    result = subprocess.run(
        [str(program), "-NoProfile", "-NonInteractive", "-STA", "-Command",
         "[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false); $ErrorActionPreference = 'Stop'; " + script],
        env={**os.environ, **values}, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
        encoding="utf-8", errors="replace", timeout=timeout, creationflags=subprocess.CREATE_NO_WINDOW,
    )
    if result.returncode:
        raise EngineError("Не удалось выполнить системную операцию Windows.")
    return result.stdout.strip()


def choose(mode: str) -> Path | None:
    value = powershell(PICKER, {"VELVET_PICK_MODE": mode}, 600)
    return Path(value) if value else None


def local_path(path: Path) -> Path:
    try:
        if not path.is_absolute():
            raise ValueError
        if os.name == "nt" and not re.fullmatch(r"[A-Za-z]:", path.drive):
            raise ValueError
        resolved = path.resolve(strict=True)
        if os.name == "nt" and (
            not re.fullmatch(r"[A-Za-z]:", resolved.drive)
            or ctypes.windll.kernel32.GetDriveTypeW(ctypes.c_wchar_p(resolved.anchor)) not in (2, 3)
        ):
            raise ValueError
        return resolved
    except (OSError, ValueError, RuntimeError) as error:
        raise EngineError("Выберите доступный путь на локальном диске Windows.") from error


def run_ollama_setup(package: Path, target: Path):
    publisher = powershell(SIGNER, {"VELVET_ENGINE_PATH": str(package)}, 60)
    if publisher.casefold() != "ollama inc.":
        raise EngineError("Подлинность OllamaSetup.exe не подтверждена Windows. Выберите официальный установщик Ollama.")
    # The official Inno script can pass its destination to cmd.exe in a post-install action.
    if any(char in str(target) for char in '"&|<>^%!()\r\n'):
        raise EngineError("В пути установки Ollama есть символы, несовместимые с официальным установщиком.")
    completed = subprocess.run([str(package), f"/DIR={target}", "/NORESTART"], cwd=target)
    if completed.returncode:
        raise EngineError(f"Установщик Ollama завершился с кодом {completed.returncode}. Проверьте его окно и целевую папку.")


def installed_ollama() -> dict[Path, str | None]:
    import winreg

    found = {}
    for view in (winreg.KEY_WOW64_64KEY, winreg.KEY_WOW64_32KEY):
        try:
            with winreg.OpenKey(winreg.HKEY_CURRENT_USER, OLLAMA_UNINSTALL, 0, winreg.KEY_READ | view) as key:
                def value(name):
                    try:
                        return winreg.QueryValueEx(key, name)[0] or ""
                    except FileNotFoundError:
                        return ""

                location = value("InstallLocation") or value("Inno Setup: App Path")
                if not location and value("UninstallString"):
                    uninstaller = Path(value("UninstallString").strip('"'))
                    if uninstaller.is_absolute() and uninstaller.name.lower().startswith("unins"):
                        location = uninstaller.parent
                path = Path(location)
                found[path] = value("DisplayVersion") or found.get(path)
        except FileNotFoundError:
            continue
    return found


def ollama_version(executable: Path):
    # Only read file metadata. An attached executable is not trusted to run.
    def parse(value):
        match = re.fullmatch(r"v?(\d+\.\d+\.\d+(?:\.\d+)?(?:[-+][\w.-]+)?)", value.strip())
        if match and match[1] not in {"0.0.0", "0.0.0.0"}:
            return match[1]
        return None

    for path, version in installed_ollama().items():
        if version and path.is_absolute() and path.resolve() == executable.parent and parse(version):
            return parse(version)
    for line in powershell(VERSION, {"VELVET_ENGINE_PATH": str(executable)}, 12).splitlines():
        if parsed := parse(line):
            return parsed
    return None


def set_ollama_models(path: Path):
    import winreg

    with winreg.CreateKeyEx(winreg.HKEY_CURRENT_USER, "Environment", 0, winreg.KEY_SET_VALUE) as key:
        winreg.SetValueEx(key, "OLLAMA_MODELS", 0, winreg.REG_SZ, str(path))
    result = ctypes.c_size_t()
    ctypes.windll.user32.SendMessageTimeoutW(0xFFFF, 0x001A, 0, ctypes.c_wchar_p("Environment"), 2, 2000,
                                              ctypes.byref(result))


def read_locked(path: Path):
    if os.name != "nt":
        return path.open("rb")

    import msvcrt
    from ctypes import wintypes

    create = ctypes.windll.kernel32.CreateFileW
    create.argtypes = [wintypes.LPCWSTR, wintypes.DWORD, wintypes.DWORD, wintypes.LPVOID,
                       wintypes.DWORD, wintypes.DWORD, wintypes.HANDLE]
    create.restype = wintypes.HANDLE
    # Lock out writes and renames while Authenticode/7-Zip opens the same path for reading.
    handle = create(str(path), 0x80000000, 1, None, 3, 0x80, None)
    if handle == ctypes.c_void_p(-1).value:
        raise EngineError("Исходный файл недоступен. Закройте программы, которые могут его изменять.")
    try:
        descriptor = msvcrt.open_osfhandle(handle, os.O_RDONLY | os.O_BINARY)
    except OSError:
        ctypes.windll.kernel32.CloseHandle(wintypes.HANDLE(handle))
        raise
    return os.fdopen(descriptor, "rb")


class EngineProcess:
    """An OS job per launch. No process or tree is ever adopted by PID or port."""

    def __init__(self, argv: list[str], cwd: Path, environment: dict, stop_on_exit: bool):
        import win32api
        import win32con
        import win32job
        import win32process
        import winerror

        # pywin32 requires a name. Never use an existing job, even on a collision.
        self.job = win32job.CreateJobObject(None, "Velvet-" + uuid.uuid4().hex)
        if win32api.GetLastError() == winerror.ERROR_ALREADY_EXISTS:
            self.job.Close()
            raise EngineError("Не удалось создать отдельную группу процессов движка.")
        if stop_on_exit:
            info = win32job.QueryInformationJobObject(self.job, win32job.JobObjectExtendedLimitInformation)
            info["BasicLimitInformation"]["LimitFlags"] |= win32job.JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
            win32job.SetInformationJobObject(self.job, win32job.JobObjectExtendedLimitInformation, info)
        # Bind the suspended process before it can create a runner. No shell,
        # inherited pipes, console window, registry command or user arguments.
        flags = win32con.CREATE_SUSPENDED | subprocess.CREATE_NO_WINDOW | win32con.CREATE_UNICODE_ENVIRONMENT
        self.process, thread, self.pid, _ = win32process.CreateProcess(
            argv[0], subprocess.list2cmdline(argv), None, None, False, flags,
            environment, str(cwd), win32process.STARTUPINFO(),
        )
        try:
            win32job.AssignProcessToJobObject(self.job, self.process)
            win32process.ResumeThread(thread)
        except Exception:
            win32api.TerminateProcess(self.process, 1)
            raise
        finally:
            thread.Close()

    def alive(self):
        import win32event
        return win32event.WaitForSingleObject(self.process, 0) == win32event.WAIT_TIMEOUT

    def stop(self):
        import win32event
        import win32job

        win32job.TerminateJobObject(self.job, 0)
        if win32event.WaitForSingleObject(self.process, 5000) != win32event.WAIT_OBJECT_0:
            raise EngineError("Движок не подтвердил остановку. Проверьте его состояние.")
        self.job.Close()
