"""Install pinned release binaries for the separate macOS dispatch account."""

import hashlib
import os
from pathlib import Path
import platform
import shutil
import subprocess
import tarfile
import tempfile
import zipfile


BIN = Path("/usr/local/lib/dibs-tools")
JUST = "1.60.0"
BUN = "1.5.0"
# SHA-256 of the upstream GitHub release assets, in Just, Bun order.
DIGESTS = {
    "arm64": ("e106705404a9d8a6309378437503bc32d5e81c60afb194996ea8079f0936debd",
              "f194c2c97c18cf3b1e55b5be86bcc6f31d8fb614e196da266986df44027e6e67"),
    "x86_64": ("b6eb1eac785f2cde6257b5414848e45402151b491ca1fa18db622c7c8554eb77",
               "02fc11bf84ae4fc0ff8b63e744f4e25599a277109e144f65b0e2f491bc9e29d5"),
}


def download(url, archive):
    subprocess.run(["/usr/bin/curl", "-qfsSL", "--proto", "=https", "-o", archive, url], check=True)


def install(directory, machine):
    just_hash, bun_hash = DIGESTS[machine]
    rust = "aarch64" if machine == "arm64" else "x86_64"
    bun = "bun-darwin-" + ("aarch64" if machine == "arm64" else "x64")
    releases = "https://github.com"
    assets = [
        ("just", f"{releases}/casey/just/releases/download/{JUST}/just-{JUST}-{rust}-apple-darwin.tar.gz",
         just_hash, "just"),
        ("bun", f"{releases}/oven-sh/bun/releases/download/bun-v{BUN}/{bun}.zip",
         bun_hash, f"{bun}/bun"),
    ]
    directory.mkdir(exist_ok=True)
    if directory.is_symlink() or directory.stat().st_uid != os.geteuid():
        raise PermissionError(f"Untrusted install directory: {directory}")
    directory.chmod(0o755)
    # Stage both before replacing either. Never follow an old executable symlink.
    with tempfile.TemporaryDirectory(dir=directory) as tmp:
        archive = Path(tmp) / "download"
        for name, url, digest, member in assets:
            download(url, archive)
            if hashlib.sha256(archive.read_bytes()).hexdigest() != digest:
                raise ValueError(f"Checksum mismatch for {url}")
            target = Path(tmp) / name
            with target.open("wb") as out:
                if name == "just":
                    with tarfile.open(archive) as package:
                        shutil.copyfileobj(package.extractfile(member), out)
                else:
                    with zipfile.ZipFile(archive) as package:
                        shutil.copyfileobj(package.open(member), out)
            target.chmod(0o755)
        for name, *_ in assets:
            (Path(tmp) / name).replace(directory / name)


if __name__ == "__main__":
    install(BIN, platform.machine())
