import argparse
import json
import os
import socket
import sqlite3
import sys
import webbrowser
from pathlib import Path
from threading import Thread
from time import sleep
from urllib.error import URLError
from urllib.request import urlopen

import psutil
import uvicorn

from .app import create_app
from .maintenance import run_command
from .storage import MissingDatabase, Storage, StorageError, control_home, desktop_lease, prepare_desktop
from .support import record


class LocalServer(uvicorn.Server):
    desktop = False

    async def startup(self, sockets=None):
        await super().startup(sockets=sockets)
        if self.started and self.desktop:
            self.app.state.update_gate.listen(self)
            record(self.app.state.storage, "velvet", "ready")
        if self.started and sockets:
            print(f"VELVET_URL=http://127.0.0.1:{sockets[0].getsockname()[1]}", flush=True)


def main():
    parser = argparse.ArgumentParser(description="Velvet local demo")
    parser.add_argument("--port", type=int, default=0)
    parser.add_argument("--open", action="store_true")
    parser.add_argument("--parent-pid", type=int)
    parser.add_argument("--desktop-core", type=Path)
    parser.add_argument("--support", choices=["collect", "find", "restore", "new"])
    args = parser.parse_args()
    if args.support:
        if not args.desktop_core:
            parser.error("--support requires --desktop-core")
        run_command(args.desktop_core, args.support)
        return
    if args.desktop_core and "VELVET_DATA_DIR" not in os.environ:
        home = control_home()
        storage = Storage(args.desktop_core.resolve().parent)
        record(storage, "velvet", "start")
        try:
            with desktop_lease(home, wait=2):
                layout = prepare_desktop(args.desktop_core, home)
                record(layout, "storage", "check")
                updating = run_server(args, layout)
                record(layout, "velvet", "stop")
            if updating:
                # The database and the per-user lease have both been released.
                print("VELVET_STOPPED", flush=True)
        except (StorageError, OSError, sqlite3.Error) as error:
            message = str(error) if isinstance(error, StorageError) else "Не удалось подготовить хранилище Velvet."
            missing = isinstance(error, MissingDatabase)
            record(storage, "storage", "missing" if missing else "check", "error")
            print("VELVET_STORAGE_ERROR=" + json.dumps({"message": message, "missing": missing}), flush=True)
            sys.exit(1)
    else:
        if run_server(args):
            print("VELVET_STOPPED", flush=True)


def run_server(args, storage=None):
    with socket.socket() as listener:
        if os.name != "nt":
            listener.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        listener.bind(("127.0.0.1", args.port))
        port = listener.getsockname()[1]
        url = f"http://127.0.0.1:{port}"
        app = create_app(storage=storage)

        def open_when_ready():
            for _ in range(80):
                try:
                    with urlopen(f"{url}/api/v1/health", timeout=1):
                        webbrowser.open(url)
                        return
                except (URLError, TimeoutError):
                    sleep(0.1)

        if args.open:
            Thread(target=open_when_ready, daemon=True).start()
        server = LocalServer(uvicorn.Config(app, access_log=False, timeout_graceful_shutdown=15 if args.desktop_core else None))
        server.app = app
        server.desktop = args.desktop_core is not None
        if args.parent_pid:
            owner = psutil.Process(args.parent_pid)

            def watch_owner():
                while owner.is_running():
                    sleep(0.5)
                server.should_exit = True

            Thread(target=watch_owner, daemon=True).start()
        server.run(sockets=[listener])
        if not server.started:
            record(storage, "backend", "startup", "error")
            sys.exit(1)
        if server.desktop and app.state.update_gate.draining:
            if not app.state.update_gate.closed:
                sys.exit(1)
            return True
        return False


if __name__ == "__main__":
    main()
