"""Read the signed release without extracting files or executing kit code."""
import hashlib
import json
import re
import sys
import tarfile

required = {"agent/Cargo.lock", "agent/runtime/package-lock.json", "package-lock.json",
            "data-platform/build/libs/flow-data-platform.jar", "agent/target/release/flow-agent"}
packages = {}
seen = set()
digests = {}
with tarfile.open(sys.argv[1], "r|gz") as archive:
    for member in archive:
        name = member.name
        if not name.startswith("kit/"):
            if name == "kit" and member.isdir():
                continue
            raise ValueError("Unexpected archive root")
        name = name[4:]
        if name in seen or any(x in ("", ".", "..") for x in name.split("/")):
            raise ValueError("Duplicate or ambiguous archive path")
        seen.add(name)
        package = re.fullmatch(r"(?:agent/runtime/)?(?:node_modules/(?:@[^/]+/)?[^/]+/)+package[.]json",name)
        if not package and name not in required:
            continue
        if not member.isfile():
            raise ValueError(("Expected regular file",name,member.type,member.linkname))
        stream = archive.extractfile(member)
        if package:
            manifest = json.load(stream)
            packages[name[:-13]] = [manifest["name"], manifest["version"]]
        else:
            sha = hashlib.sha256()
            for chunk in iter(lambda: stream.read(1024*1024), b""):
                sha.update(chunk)
            digests[name] = sha.hexdigest()
if required != set(digests):
    raise ValueError("Missing release inputs")
print(json.dumps({"digests":digests,"packages":packages}))
