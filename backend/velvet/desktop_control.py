"""A private stdin control channel for graceful desktop updates."""
import asyncio
import sqlite3
import sys
from threading import Thread

from .db import records
from .jobs import ACTIVE
from .support import record
from .storage import StorageError, backup_before_update


class UpdateGate:
    def __init__(self):
        self.mutations = 0
        self.draining = False

    def request_shutdown(self, engine):
        if self.mutations or self.draining:
            return False
        with engine.connect() as connection:
            if any(job["status"] in ACTIVE for job in records(connection, "jobs", all_personas=True)):
                return False
        self.draining = True
        return True

    def listen(self, server):
        loop = asyncio.get_running_loop()

        async def prepare():
            setup = server.app.state.engine_setup
            if server.app.state.jobs.cancels or (setup and setup.is_busy()) or not self.request_shutdown(server.app.state.engine):
                record(server.app.state.storage, "updater", "prepare", "busy")
                print("VELVET_UPDATE=busy", flush=True)
                return
            try:
                if server.app.state.storage is None:
                    raise StorageError("Для обновления требуется установленный Velvet.")
                await asyncio.to_thread(backup_before_update, server.app.state.storage)
            except (StorageError, OSError, sqlite3.Error):
                record(server.app.state.storage, "storage", "backup", "error")
                self.draining = False
                print("VELVET_UPDATE=backup-error", flush=True)
                return
            record(server.app.state.storage, "storage", "backup")
            print("VELVET_UPDATE=ready", flush=True)
            server.should_exit = True

        def schedule():
            asyncio.create_task(prepare())

        def read_commands():
            for line in sys.stdin:
                if line.strip() == "prepare-update":
                    loop.call_soon_threadsafe(schedule)
                elif line.startswith("updater "):
                    parts = line.split()
                    if len(parts) == 3:
                        record(server.app.state.storage, *parts)

        Thread(target=read_commands, daemon=True).start()
