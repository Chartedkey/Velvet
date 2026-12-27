import sys
from pathlib import Path

if __name__ == "__main__":
    if sys.argv[1:] == ["--detect-face"]:
        from velvet.ai_lab.face_search import worker

        sys.exit(worker())
    elif sys.argv[1:] == ["--check-face-detector"]:
        import asyncio

        from velvet.ai_lab.face_search import locate

        data = (Path(sys._MEIPASS) / "frontend/dist/portrait.webp").read_bytes()
        if asyncio.run(locate(data, asyncio.Event())) is None:
            sys.exit(1)
    else:
        from velvet.__main__ import main

        main()
