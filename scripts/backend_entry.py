import sys
from pathlib import Path

from velvet.__main__ import main

if __name__ == "__main__":
    if sys.argv[1:] == ["--check-face-detector"]:
        from PIL import Image

        from velvet.ai_lab.detail import detect

        with Image.open(Path(sys._MEIPASS) / "frontend/dist/portrait.webp") as portrait:
            detect(portrait)
    else:
        main()
