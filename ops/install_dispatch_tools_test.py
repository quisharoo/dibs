import hashlib
import io
from pathlib import Path
import subprocess
import tarfile
import tempfile
import unittest
from unittest.mock import patch
import zipfile

import dispatch
import install_dispatch_tools as tools


class DispatchTools(unittest.TestCase):
    def test_refuses_a_redirected_install_directory(self):
        with tempfile.TemporaryDirectory() as tmp:
            directory = Path(tmp) / "tools"
            directory.symlink_to(tmp)
            with self.assertRaises(PermissionError):
                tools.install(directory, "arm64")

    def test_worker_prefers_verified_tools_across_upgrades(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            directory = root / "tools"
            brew = root / "brew"
            brew.mkdir()
            for name in ("just", "bun"):
                shadow = brew / name
                shadow.write_text("#!/bin/sh\nexit 1\n")
                shadow.chmod(0o755)
            user = dict(name="worker", home=tmp, work_root=tmp)
            with patch.object(dispatch, "WORKER_USER", user):
                args = dispatch.as_worker_user(["just"], {})
            path = next(a[5:] for a in args if a.startswith("PATH="))
            path = path.replace(str(tools.BIN), str(directory)).replace("/opt/homebrew/bin", str(brew))

            for version in ("first", "upgrade", "broken"):
                script = f"#!/bin/sh\necho {version}\n".encode()
                just = root / f"just-{tools.JUST}-aarch64-apple-darwin.tar.gz"
                bun = root / "bun-darwin-aarch64.zip"
                with tarfile.open(just, "w:gz") as package:
                    entry = tarfile.TarInfo("just")
                    entry.size = len(script)
                    package.addfile(entry, io.BytesIO(script))
                with zipfile.ZipFile(bun, "w") as package:
                    package.writestr("bun-darwin-aarch64/bun", script)
                hashes = [hashlib.sha256(p.read_bytes()).hexdigest() for p in (just, bun)]
                if version == "broken":
                    hashes[1] = "0" * 64

                def fetch(url, archive):
                    archive.write_bytes((root / Path(url).name).read_bytes())

                with patch.object(tools, "download", fetch), patch.dict(tools.DIGESTS, arm64=hashes):
                    if version == "broken":
                        with self.assertRaisesRegex(ValueError, "Checksum mismatch"):
                            tools.install(directory, "arm64")
                    else:
                        tools.install(directory, "arm64")
                for name in ("just", "bun"):
                    result = subprocess.check_output([name, "--version"], env={"PATH": path}, text=True)
                    self.assertEqual(result.strip(), "first" if version == "first" else "upgrade")
                    self.assertEqual((directory / name).stat().st_mode & 0o777, 0o755)
