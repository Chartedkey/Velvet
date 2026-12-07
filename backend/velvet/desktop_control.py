"""A private stdin control channel for graceful desktop updates."""
import asyncio
import sys
from threading import Thread

from .db import records
from .jobs import ACTIVE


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

        def prepare():
            if self.request_shutdown(server.app.state.engine):
                print("VELVET_UPDATE=ready", flush=True)
                server.should_exit = True
            else:
                print("VELVET_UPDATE=busy", flush=True)

        def read_commands():
            for line in sys.stdin:
                if line.strip() == "prepare-update":
                    loop.call_soon_threadsafe(prepare)

        Thread(target=read_commands, daemon=True).start()
