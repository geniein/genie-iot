"""Read nested license text without extracting jar entries to disk."""
import io
import re
import sys
import zipfile

with zipfile.ZipFile(sys.argv[1]) as boot:
    for lib in sorted(boot.namelist()):
        if not (lib.startswith("BOOT-INF/lib/") and lib.endswith(".jar")):
            continue
        print("\n---", lib, "---")
        with zipfile.ZipFile(io.BytesIO(boot.read(lib))) as jar:
            names = [name for name in jar.namelist() if re.fullmatch(
                r"(?:META-INF/)?(?:LICENSE|LICENCE|NOTICE|COPYING)(?:[.-][^/]*)?", name, re.I)]
            if not names:
                print("Manual review required")
            for name in sorted(names):
                print(name)
                print(jar.read(name).decode("utf-8", errors="replace"))
