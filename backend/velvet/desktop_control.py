"""A private stdin control channel for graceful desktop updates."""
import asyncio
import sys
from threading import Thread

from .db import records
from .jobs import ACTIVE
from .support import record
from .storage import StorageError, backup_before_update


class UpdateGate:
    def __init__(self):
        self.mutations = 0
        self.closed = False
        self.draining = False

    def request_shutdown(self, engine):
        if self.mutations or self.draining:
            return False
        with engine.connect() as connection:
            if any(job["status"] in ACTIVE for job in records(connection, "jobs", all_personas=True)):
                return False
        self.draining = True
        return True

    async def prepare(self, server):
        state = server.app.state
        setup = state.engine_setup
        try:
            if state.jobs.cancels or (setup and setup.is_busy()) or not self.request_shutdown(state.engine):
                record(state.storage, "updater", "prepare", "busy")
                print("VELVET_UPDATE=busy", flush=True)
                return False
            if state.storage is None:
                raise StorageError("Для обновления требуется установленный Velvet.")
            await asyncio.to_thread(backup_before_update, state.storage)
        except Exception:
            # Always answer the control channel, including on SQLite/SQLAlchemy failures.
            self.draining = False
            record(state.storage, "storage", "backup", "error")
            print("VELVET_UPDATE=backup-error", flush=True)
            return False
        record(state.storage, "storage", "backup")
        print("VELVET_UPDATE=ready", flush=True)
        server.should_exit = True
        return True

    def listen(self, server):
        loop = asyncio.get_running_loop()

        def read_commands():
            for line in sys.stdin:
                if line.strip() == "prepare-update":
                    # Never leave a daemon blocked on buffered stdin during interpreter shutdown.
                    if asyncio.run_coroutine_threadsafe(self.prepare(server), loop).result():
                        return
                elif line.startswith("updater "):
                    parts = line.split()
                    if len(parts) == 3:
                        record(server.app.state.storage, *parts)

        Thread(target=read_commands, daemon=True).start()
