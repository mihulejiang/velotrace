"""Build the VeloTrace desktop package for the platform this runs on.

macOS: ``build/desktop/VeloTrace-<version>-macos-<arch>.dmg``.
Windows: ``build/desktop/VeloTrace-<version>-windows-x64-setup.exe`` (Inno Setup, per-user install, no admin).

The app is an Electron shell (``desktop/electron``, packaged with @electron/packager) that shows VeloTrace in its own
window. Its ``resources/velotrace`` folder carries its own Python (python-build-standalone via uv), the backend's locked
dependencies, the built frontend, a private PostgreSQL (zonky embedded-postgres-binaries) and libmagic. Nothing is
installed system-wide.

Usage::

    python3 desktop/build.py [--skip-frontend]

Needs ``uv`` and ``npm`` on PATH (npm also installs Electron for the shell). macOS also needs the Xcode command line
tools: libmagic is compiled from its official source for macOS 14, nothing is installed system-wide. Windows needs Inno
Setup's ``iscc`` and ``LIBMAGIC_DIR`` pointing at an MSYS2 ``mingw64`` prefix with the ``mingw-w64-x86_64-file`` package
(``bin/libmagic-1.dll`` and ``share/misc/magic.mgc``).
"""

from __future__ import annotations

import argparse
import hashlib
import io
import os
import platform
import plistlib
import shutil
import subprocess
import sys
import tarfile
import tomllib
import urllib.request
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "build" / "desktop"
PYTHON_VERSION = "3.13"
PG_VERSION = "18.7.0"
PG_SHA256 = {
    "darwin-arm64v8": "42b3812af4fd991ba3b06378590069b082a5912c77ee35b54b25800fcfc52af1",
    "darwin-amd64": "b30057b89dcf6d9c45b22d1f9acddd1a0c8999193d00e7fad8058b6863c6620b",
    "windows-amd64": "789d0261833f6c1fc9ea9e0a882ba5ef5d49366144516a44ed6fd7461d08c3f8",
}
PG_URL = (
    "https://repo1.maven.org/maven2/io/zonky/test/postgres/embedded-postgres-binaries-{plat}/{v}/"
    "embedded-postgres-binaries-{plat}-{v}.jar"
)
# The backend pins its uv version; set UV="uvx --from uv==<version> uv" when the uv on PATH differs.
LIBMAGIC_VERSION = "5.48"
LIBMAGIC_URL = "https://astron.com/pub/file/file-{v}.tar.gz"
LIBMAGIC_SHA256 = "ed14656883b23a364b4057c05595d93252da9bc473d30106519519d0da141283"
UV = os.environ.get("UV", "uv").split()
IS_MAC = sys.platform == "darwin"
IS_WIN = os.name == "nt"


def _log(message: str) -> None:
    sys.stdout.write(message + "\n")
    sys.stdout.flush()


def run(
    *cmd: str | Path, cwd: Path | None = None, env: dict[str, str] | None = None, capture_output: bool = False
) -> str:
    """Run a build tool directly and optionally capture its text output."""
    args = [str(c) for c in cmd]
    _log("+ " + " ".join(args))
    program = args[0]
    if cwd and os.path.dirname(program):
        program = str((cwd / program).absolute())
    executable = shutil.which(program, path=env.get("PATH") if env else None)
    if executable is None:
        raise FileNotFoundError(f"Missing build tool: {program}")
    options = {"args": [executable, *args[1:]], "cwd": cwd, "env": env, "capture_output": capture_output}
    return subprocess.run(**options, text=True, check=True).stdout or ""


def download(url: str, attempts: int = 3) -> bytes:
    """Fetch a build input over HTTPS; large downloads through proxies drop now and then, so retry a few times."""
    if not url.startswith("https://"):
        raise ValueError("Build downloads require HTTPS")
    opener = urllib.request.build_opener()
    for attempt in range(1, attempts + 1):
        _log(f"+ download {url} (attempt {attempt})")
        try:
            with opener.open(url, timeout=300) as resp:
                return resp.read()
        except OSError:
            if attempt == attempts:
                raise
    raise AssertionError("unreachable")


def arch() -> str:
    """Return the target architecture name used by Electron."""
    machine = platform.machine().lower()
    return "arm64" if machine in ("arm64", "aarch64") else "x64"


def version() -> str:
    """Read the version shared by the app and installer."""
    with (ROOT / "backend" / "pyproject.toml").open("rb") as fh:
        return str(tomllib.load(fh)["project"]["version"])


def build_frontend() -> None:
    """Build the desktop distribution of the web app."""
    env = {**os.environ, "VELOTRACE_DESKTOP": "1"}
    npm = "npm.cmd" if IS_WIN else "npm"
    run(npm, "ci", "--no-audit", "--no-fund", cwd=ROOT / "frontend", env=env)
    run(npm, "run", "build-only", cwd=ROOT / "frontend", env=env)


def stage_python(dest: Path) -> Path:
    """Copy a relocatable CPython into ``dest`` and return its interpreter."""
    download = OUT / "python-download"
    run(*UV, "python", "install", PYTHON_VERSION, "--install-dir", download, "--no-bin")
    exe_name = "python.exe" if IS_WIN else "bin/python3"
    candidates = sorted(
        p for p in download.glob("cpython-*") if (p / exe_name).exists() and "freethreaded" not in p.name
    )
    if not candidates:
        raise SystemExit(f"uv did not install a CPython {PYTHON_VERSION} into {download}")
    shutil.copytree(candidates[-1], dest, symlinks=True)
    # The copy is private to this package, so packages go straight into it rather than into a venv.
    for marker in dest.glob("**/EXTERNALLY-MANAGED"):
        marker.unlink()
    return dest / exe_name


def install_dependencies(python: Path) -> None:
    """Install locked production dependencies into the private Python runtime."""
    requirements = OUT / "requirements.txt"
    exported = run(
        *UV,
        "export",
        "--frozen",
        "--no-dev",
        "--no-hashes",
        "--no-emit-project",
        cwd=ROOT / "backend",
        capture_output=True,
    )
    requirements.write_text(exported, encoding="utf-8")
    run(*UV, "pip", "install", "--python", python, "--no-cache", "-r", requirements)


def copy_app(app: Path, app_version: str) -> None:
    """Stage app sources and assets without runtime data."""
    ignored_names = frozenset({"__pycache__", ".mypy_cache", ".pytest_cache", ".ruff_cache", ".DS_Store"})
    ignore = shutil.ignore_patterns("__pycache__", "*.pyc", ".mypy_cache", ".pytest_cache", ".ruff_cache", ".DS_Store")
    source_app = ROOT / "backend" / "app"

    def ignore_runtime(directory: str, names: list[str]) -> set[str]:
        # The source checkout's own runtime data, logs and local tool caches stay behind.
        skipped = {n for n in names if n in ignored_names or n.endswith(".pyc")}
        if Path(directory) == source_app:
            skipped |= {"data", "logs"} & set(names)
        return skipped

    shutil.copytree(source_app, app / "backend" / "app", ignore=ignore_runtime)
    shutil.copy2(ROOT / "backend" / "pyproject.toml", app / "backend" / "pyproject.toml")
    shutil.copytree(ROOT / "frontend" / "dist", app / "frontend" / "dist", ignore=ignore)
    (app / "desktop").mkdir(parents=True, exist_ok=True)
    shutil.copy2(ROOT / "desktop" / "launcher.py", app / "desktop" / "launcher.py")
    shutil.copy2(ROOT / "desktop" / "icon.png", app / "desktop" / "icon.png")
    (app / "desktop" / "VERSION").write_text(app_version + "\n", encoding="utf-8")
    shutil.copy2(ROOT / "LICENSE", app / "LICENSE")


def fetch_postgres(vendor: Path) -> None:
    """Verify and unpack the pinned PostgreSQL bundle for the target platform."""
    plat = {
        ("darwin", "arm64"): "darwin-arm64v8",
        ("darwin", "x64"): "darwin-amd64",
        ("win32", "x64"): "windows-amd64",
    }[(sys.platform, arch())]
    url = PG_URL.format(plat=plat, v=PG_VERSION)
    data = download(url)
    if hashlib.sha256(data).hexdigest() != PG_SHA256[plat]:
        raise SystemExit("PostgreSQL bundle archive checksum mismatch")
    target = vendor / "pgsql"
    with zipfile.ZipFile(io.BytesIO(data)) as jar:
        txz = next(n for n in jar.namelist() if n.endswith(".txz"))
        target.mkdir(parents=True)
        with tarfile.open(fileobj=io.BytesIO(jar.read(txz)), mode="r:xz") as tar:
            tar.extractall(target, filter="data")
    for tool in ("initdb", "pg_ctl", "postgres"):
        exe = target / "bin" / (tool + (".exe" if IS_WIN else ""))
        if not exe.exists():
            raise SystemExit(f"PostgreSQL bundle lacks {exe.name}")
        if not IS_WIN:
            exe.chmod(0o755)


def fetch_libmagic(vendor: Path) -> None:
    """Stage libmagic and its database for the current platform."""
    target = vendor / "libmagic"
    if IS_MAC:
        # Built from the official source for macOS 14 (LSMinimumSystemVersion): Homebrew only ships a bottle for the
        # newest macOS, whose dylib would refuse to load on older systems. Optional compressors stay off so the
        # library links against nothing but the system.
        data = download(LIBMAGIC_URL.format(v=LIBMAGIC_VERSION))
        if hashlib.sha256(data).hexdigest() != LIBMAGIC_SHA256:
            raise SystemExit("libmagic source archive checksum mismatch")
        build_dir = OUT / "libmagic-src"
        shutil.rmtree(build_dir, ignore_errors=True)
        with tarfile.open(fileobj=io.BytesIO(data), mode="r:gz") as tar:
            tar.extractall(build_dir, filter="data")
        src = build_dir / f"file-{LIBMAGIC_VERSION}"
        prefix = build_dir / "prefix"
        env = {**os.environ, "MACOSX_DEPLOYMENT_TARGET": "14.0", "CFLAGS": "-O2 -mmacosx-version-min=14.0"}
        configure = [
            "./configure",
            f"--prefix={prefix}",
            "--disable-dependency-tracking",
            "--disable-silent-rules",
            "--disable-bzlib",
            "--disable-xzlib",
            "--disable-zstdlib",
            "--disable-lzlib",
            "--disable-lrziplib",
        ]
        run(*configure, cwd=src, env=env)
        run("make", f"-j{os.cpu_count() or 2}", cwd=src, env=env)
        run("make", "install", cwd=src, env=env)
        run("install_name_tool", "-id", "@rpath/libmagic.1.dylib", prefix / "lib" / "libmagic.1.dylib")
        shutil.copytree(
            prefix / "lib", target / "lib", symlinks=True, ignore=shutil.ignore_patterns("*.a", "*.la", "pkgconfig")
        )
        shutil.copytree(prefix / "share" / "misc", target / "share" / "misc")
        return
    source = Path(os.environ.get("LIBMAGIC_DIR") or "")
    if not (source / "bin" / "libmagic-1.dll").is_file():
        raise SystemExit("Set LIBMAGIC_DIR to an MSYS2 mingw64 prefix with the mingw-w64-x86_64-file package")
    (target / "bin").mkdir(parents=True)
    # libmagic and the compression libraries it links against.
    for pattern in (
        "libmagic-1.dll",
        "libgnurx-0.dll",
        "zlib1.dll",
        "libbz2-1.dll",
        "liblzma-5.dll",
        "libzstd.dll",
        "libwinpthread-1.dll",
        "libgcc_s_seh-1.dll",
    ):
        for dll in (source / "bin").glob(pattern):
            shutil.copy2(dll, target / "bin" / dll.name)
    shutil.copytree(source / "share" / "misc", target / "share" / "misc")


def make_icons(python: Path) -> Path:
    """Render the app icon (.icns on macOS, .ico on Windows) from ``desktop/icon.png`` with the bundled Pillow."""
    logo = ROOT / "desktop" / "icon.png"
    script = (
        "import sys; from PIL import Image\n"
        "img = Image.open(sys.argv[1]).convert('RGBA')\n"
        "side = max(img.size); canvas = Image.new('RGBA', (side, side), (0, 0, 0, 0))\n"
        "canvas.paste(img, ((side - img.width) // 2, (side - img.height) // 2))\n"
        "canvas.resize((1024, 1024)).save(sys.argv[2])\n"
    )
    target = OUT / ("velotrace.ico" if IS_WIN else "velotrace.icns")
    run(python, "-c", script, logo, target)
    return target


def package_electron(resources: Path, icon: Path, app_version: str) -> Path:
    """Package the Electron shell, move ``resources`` into it as ``velotrace``; return the packaged folder."""
    shell = ROOT / "desktop" / "electron"
    npm, npx = ("npm.cmd", "npx.cmd") if IS_WIN else ("npm", "npx")
    run(npm, "ci", "--no-audit", "--no-fund", cwd=shell)
    target = "win32" if IS_WIN else "darwin"
    # --protocol writes the velotrace:// app link scheme into Info.plist; velotrace.iss registers it on Windows.
    mac_only = (
        []
        if IS_WIN
        else ["--app-bundle-id=io.github.velotrace.desktop", "--protocol=velotrace", "--protocol-name=VeloTrace"]
    )
    run(
        npx,
        "--no-install",
        "electron-packager",
        shell,
        "VeloTrace",
        f"--platform={target}",
        f"--arch={arch()}",
        f"--app-version={app_version}",
        *mac_only,
        f"--icon={icon}",
        "--asar",
        f"--out={OUT / 'packager'}",
        "--overwrite",
        cwd=shell,
    )
    app_dir = OUT / "packager" / f"VeloTrace-{target}-{arch()}"
    # Moved rather than passed as --extra-resource: packager copies with fs.cp, which rewrites the relative symlinks in
    # the Python and libmagic trees to absolute paths into this build folder.
    resources_dir = app_dir / "resources" if IS_WIN else app_dir / "VeloTrace.app" / "Contents" / "Resources"
    shutil.move(resources, resources_dir / "velotrace")
    return app_dir


_UNUSED_MAC_PRIVACY_KEYS = (
    "NSCameraUsageDescription",
    "NSMicrophoneUsageDescription",
    "NSAudioCaptureUsageDescription",
    "NSBluetoothAlwaysUsageDescription",
    "NSBluetoothPeripheralUsageDescription",
)


def package_mac(app_dir: Path, app_version: str) -> Path:
    """Sign the macOS application and create its disk image."""
    bundle = app_dir / "VeloTrace.app"
    plist_path = bundle / "Contents" / "Info.plist"
    with plist_path.open("rb") as fh:
        plist = plistlib.load(fh)
    # The bundled libmagic is built for macOS 14, above Electron's own minimum.
    plist["LSMinimumSystemVersion"] = "14.0"
    plist["LSApplicationCategoryType"] = "public.app-category.sports"
    for key in _UNUSED_MAC_PRIVACY_KEYS:
        plist.pop(key, None)
    with plist_path.open("wb") as fh:
        plistlib.dump(plist, fh)
    run("codesign", "--force", "--deep", "--sign", "-", bundle)  # ad-hoc: arm64 code must carry a signature
    run("codesign", "--verify", "--deep", "--strict", bundle)
    dmg = OUT / f"VeloTrace-{app_version}-macos-{arch()}.dmg"
    run("hdiutil", "create", "-volname", "VeloTrace", "-srcfolder", bundle, "-ov", "-format", "UDZO", dmg)
    return dmg


def package_windows(app_dir: Path, icon: Path, app_version: str) -> Path:
    """Create the Windows installer using Inno Setup."""
    run(
        "iscc",
        f"/DAppVersion={app_version}",
        f"/DAppDir={app_dir}",
        f"/DIconFile={icon}",
        f"/DOutputDir={OUT}",
        ROOT / "desktop" / "velotrace.iss",
    )
    return OUT / f"VeloTrace-{app_version}-windows-x64-setup.exe"


def main() -> int:
    """Build and package the desktop application for this machine."""
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument(
        "--skip-frontend", action="store_true", help="reuse frontend/dist (built with VELOTRACE_DESKTOP=1)"
    )
    args = parser.parse_args()
    if not (IS_MAC or IS_WIN):
        raise SystemExit("The desktop package is built on macOS or Windows")

    app_version = version()
    shutil.rmtree(OUT, ignore_errors=True)
    OUT.mkdir(parents=True)
    if not args.skip_frontend:
        build_frontend()
    resources = OUT / "stage" / "velotrace"
    python = stage_python(resources / "python")
    install_dependencies(python)
    copy_app(resources / "app", app_version)
    vendor = resources / "app" / "desktop" / "vendor"
    fetch_postgres(vendor)
    fetch_libmagic(vendor)
    icon = make_icons(python)
    app_dir = package_electron(resources, icon, app_version)
    artifact = package_mac(app_dir, app_version) if IS_MAC else package_windows(app_dir, icon, app_version)
    _log(f"Built {artifact}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
