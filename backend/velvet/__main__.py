import argparse
import os
import socket
import webbrowser
from threading import Thread
from time import sleep
from urllib.error import URLError
from urllib.request import urlopen

import psutil
import uvicorn

from .app import create_app


class LocalServer(uvicorn.Server):
    async def startup(self, sockets=None):
        await super().startup(sockets=sockets)
        if self.started and sockets:
            print(f"VELVET_URL=http://127.0.0.1:{sockets[0].getsockname()[1]}", flush=True)


def main():
    parser = argparse.ArgumentParser(description="Velvet local demo")
    parser.add_argument("--port", type=int, default=0)
    parser.add_argument("--open", action="store_true")
    parser.add_argument("--parent-pid", type=int)
    args = parser.parse_args()
    with socket.socket() as listener:
        if os.name != "nt":
            listener.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        listener.bind(("127.0.0.1", args.port))
        port = listener.getsockname()[1]
        url = f"http://127.0.0.1:{port}"
        app = create_app()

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
        server = LocalServer(uvicorn.Config(app, access_log=False))
        if args.parent_pid:
            owner = psutil.Process(args.parent_pid)

            def watch_owner():
                while owner.is_running():
                    sleep(0.5)
                server.should_exit = True

            Thread(target=watch_owner, daemon=True).start()
        server.run(sockets=[listener])


if __name__ == "__main__":
    main()
