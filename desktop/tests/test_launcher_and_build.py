"""Exercise desktop startup, packaging and Electron with isolated process and registry doubles."""

import hashlib
import importlib.metadata
import importlib.util
import io
import json
import os
import shutil
import stat
import subprocess
import sys
import threading
import zipfile
from contextlib import chdir, nullcontext
from pathlib import Path
from types import SimpleNamespace
from unittest import TestCase
from unittest.mock import ANY, Mock, call, patch

import pytest

DESKTOP = Path(__file__).resolve().parents[1]


def _load(name):
    spec = importlib.util.spec_from_file_location(f"desktop_{name}", DESKTOP / f"{name}.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


launcher = _load("launcher")
build = _load("build")


class TestDesktop(TestCase):
    """Exercise file-backed launcher and build operations in a temporary directory."""

    @pytest.fixture(autouse=True)
    def _workspace(self, tmp_path):
        self.root = tmp_path

    def test_loopback_requires_http_hostname_and_port_without_credentials(self):
        """Check the full authority, including malformed ports and non-string values."""
        for raw in (
            "http://127.0.0.1:1",
            "http://127.0.0.1:80",
            "http://localhost:80/path",
            "http://localhost:65535/path?key=value",
        ):
            self.assertTrue(launcher.is_strict_loopback_http_url(raw), raw)
        for raw in (
            None,
            8888,
            "http://localhost",
            "http://localhost:0",
            "http://localhost:080",
            "http://localhost:65536",
            "http://localhost:abc",
            "http://[broken",
            "http://127.0.0.1:8800@example.org:8000",
            "http://user@localhost:8000",
            "http://:pass@127.0.0.1:8000",
            "https://localhost:8000",
            "http://localhost.example.org:8000",
        ):
            self.assertFalse(launcher.is_strict_loopback_http_url(raw), raw)

    def test_port_validation_and_search_limit(self):
        """Keep the last six ports searchable without binding an invalid port."""
        self.assertEqual(launcher.parse_preferred_port(None), launcher.DEFAULT_PORT)
        self.assertEqual(launcher.parse_preferred_port(None, 9080), 9080)
        for port in (1, 65535):
            self.assertEqual(launcher.parse_preferred_port(str(port)), port)
        for raw in ("-1", "0", "65536", "1.5", "abc"):
            with pytest.raises(RuntimeError, match="VELOTRACE_PORT"):
                launcher.parse_preferred_port(raw)
        with patch.object(launcher.socket, "socket") as socket:
            bind = socket.return_value.__enter__.return_value.bind
            bind.side_effect = OSError("in use")
            with pytest.raises(RuntimeError, match="65530-65535"):
                launcher.pick_port(65530)
            self.assertEqual(bind.call_args_list, [call((launcher.HOST, port)) for port in range(65530, 65536)])

    def test_migration_fingerprint_tracks_relative_paths_and_code_only(self):
        """Ignore cache files, absolute roots, mtimes and directory enumeration order."""
        versions = self.root / "versions"
        nested = versions / "nested"
        nested.mkdir(parents=True)
        migration = nested / "002.py"
        migration.write_text("b")
        (versions / "001.py").write_text("a")
        digest = launcher.migrations_fingerprint(versions)
        self.assertRegex(digest, "^[0-9a-f]{64}$")
        (versions / "ignored.pyc").write_bytes(b"modified")
        self.assertEqual(launcher.migrations_fingerprint(shutil.copytree(versions, self.root / "copy")), digest)
        migration.write_text("c")
        self.assertNotEqual(launcher.migrations_fingerprint(versions), digest)
        migration.write_text("b")
        migration.rename(versions / "002.py")
        self.assertNotEqual(launcher.migrations_fingerprint(versions), digest)

    def test_fingerprint_includes_all_startup_migrations(self):
        """Detect an independent change in any one of the three migration trees."""
        alembic = self.root / "alembic" / "versions"
        data = self.root / "migrations"
        jasil = self.root / "jasil" / "migrations"
        sources = (alembic, data, jasil)
        for directory in sources:
            directory.mkdir(parents=True)
            (directory / "001.py").write_text("initial")
        spec = SimpleNamespace(submodule_search_locations=[str(jasil)])
        with (
            patch.object(launcher, "BACKEND_APP", self.root),
            patch.object(importlib.util, "find_spec", return_value=spec),
        ):
            original = launcher.migrations_fingerprint()
            self.assertEqual(original, launcher.migrations_fingerprint(alembic, data, jasil))
            for directory in sources:
                path = directory / "001.py"
                path.write_text("changed")
                self.assertNotEqual(launcher.migrations_fingerprint(), original, directory)
                path.write_text("initial")

    def test_fingerprint_uses_jasil_version_when_sources_unavailable(self):
        """Keep tracking substrate upgrades in a package without readable migration sources."""
        with (
            patch.object(launcher, "BACKEND_APP", self.root),
            patch.object(importlib.util, "find_spec", return_value=None),
            patch.object(importlib.metadata, "version", side_effect=["1.0", "1.1"]),
        ):
            self.assertNotEqual(launcher.migrations_fingerprint(), launcher.migrations_fingerprint())

    def test_only_executable_migrations_block_startup_record(self):
        """Ignore historical migration IDs with no registered handler."""
        db = object()
        database = SimpleNamespace(SessionLocal=lambda: nullcontext(db))
        pending = [SimpleNamespace(id=1)]
        crud = SimpleNamespace(get_migrations_not_executed=Mock(return_value=pending))
        utils = SimpleNamespace(_SYNC_MIGRATIONS={16: object()})
        modules = {
            "core": SimpleNamespace(database=database),
            "core.database": database,
            "migrations": SimpleNamespace(crud=crud, utils=utils),
            "migrations.crud": crud,
            "migrations.utils": utils,
        }
        with patch.dict(sys.modules, modules):
            self.assertTrue(launcher.data_migrations_complete())
            crud.get_migrations_not_executed.assert_called_once_with(db)
            pending.append(SimpleNamespace(id=16))
            self.assertFalse(launcher.data_migrations_complete())

    def test_backup_when_migrations_change_even_at_same_version(self):
        """Back up a closed existing cluster once per change, including a legacy state upgrade."""
        pgdata = self.root / "pgdata"
        pgdata.mkdir()
        state = self.root / "launcher-state.json"
        version = "1.0.0"
        launcher.record_started_version(self.root, version)
        self.assertEqual(json.loads(state.read_text()), {"version": version})
        launcher.backup_before_upgrade(self.root, pgdata, version, migrations_digest="new")
        self.assertFalse((self.root / "backups").exists())
        (pgdata / "PG_VERSION").write_text("18")
        for old, new, count in ((None, None, 0), (None, "new", 1), ("old", "old", 0), ("old", "new", 1)):
            launcher.record_started_version(self.root, version, migrations_digest=old)
            expected = {"version": version, "migrations": old} if old else {"version": version}
            launcher.backup_before_upgrade(self.root, pgdata, version, migrations_digest=new)
            self.assertEqual(json.loads(state.read_text()), expected)
            copies = list((self.root / "backups").glob("pgdata-1.0.0-*/PG_VERSION"))
            self.assertEqual(len(copies), count)
            for copy in copies:
                self.assertEqual(copy.read_text(), "18")
                shutil.rmtree(copy.parent)

    def test_interrupted_upgrade_retries_preserve_the_pristine_cluster(self):
        """Keep the pre-upgrade snapshot across retries, even when the target build changes."""
        pgdata = self.root / "pgdata"
        pgdata.mkdir()
        (pgdata / "PG_VERSION").write_text("18")
        (pgdata / "rows").write_text("original")
        launcher.record_started_version(self.root, "1.0", migrations_digest="old")
        backups = self.root / "backups"
        marker = backups / ".pending-upgrade.json"
        os.utime(pgdata, (1, 1))
        previous = [backups / f"pgdata-old-{i}" for i in range(launcher.BACKUPS_KEPT)]
        for stamp, directory in enumerate(previous, start=2):
            directory.mkdir(parents=True)
            os.utime(directory, (stamp, stamp))

        with patch.object(launcher.time, "time", return_value=1_800_000_000):
            launcher.backup_before_upgrade(self.root, pgdata, "2.0", migrations_digest="new")
        original = backups / json.loads(marker.read_text())["backup"]
        self.assertEqual(original.stat().st_mtime, 1_800_000_000)
        for attempt, (version, digest) in enumerate(
            (("2.0", "new"), ("2.0", "edited"), ("2.1", "edited"), ("2.2", "latest"))
        ):
            (pgdata / "rows").write_text(f"partial migration {attempt}")
            launcher.backup_before_upgrade(self.root, pgdata, version, migrations_digest=digest)
            self.assertEqual(set(backups.glob("pgdata-*")), {original, *previous[1:]})
        self.assertEqual((original / "rows").read_text(), "original")
        state = self.root / "launcher-state.json"
        baseline = state.stat()
        self.assertEqual(
            json.loads(marker.read_text()),
            {
                "from_version": "1.0",
                "from_migrations": "old",
                "state_mtime_ns": baseline.st_mtime_ns,
                "state_ino": baseline.st_ino,
                "to_version": "2.0",
                "to_migrations": "new",
                "backup": original.name,
                "served": False,
            },
        )
        self.assertEqual(json.loads(state.read_text()), {"version": "1.0", "migrations": "old"})
        launcher.mark_pending_upgrade_served(self.root, "2.2", migrations_digest="latest")
        served = json.loads(marker.read_text())
        self.assertIs(served["served"], True)
        self.assertEqual((served["to_version"], served["to_migrations"]), ("2.2", "latest"))
        self.assertEqual(served["backup"], original.name)
        self.assertEqual((served["state_mtime_ns"], served["state_ino"]), (baseline.st_mtime_ns, baseline.st_ino))
        launcher.record_started_version(self.root, "2.2", migrations_digest="latest")
        self.assertEqual(json.loads(state.read_text()), {"version": "2.2", "migrations": "latest"})
        self.assertFalse(marker.exists())

    def test_legacy_restart_republishing_the_same_state_protects_new_rides_once(self):
        """Recognize an in-place rewrite within one clock tick and an atomic replacement with the same mtime."""
        pgdata = self.root / "pgdata"
        pgdata.mkdir()
        (pgdata / "PG_VERSION").write_text("18")
        (pgdata / "rides").write_text("original")
        state = self.root / "launcher-state.json"
        contents = b'{"version": "A"}'
        state.write_bytes(contents)
        tick = 1_800_000_000_000_000_000
        os.utime(state, ns=(tick, tick))
        backups = self.root / "backups"
        marker = backups / ".pending-upgrade.json"
        with patch.object(launcher.time, "time_ns", return_value=tick):
            launcher.backup_before_upgrade(self.root, pgdata, "B")
        (original,) = backups.glob("pgdata-A-*")
        self.assertEqual(state.stat().st_mtime_ns, tick - 1_000_000_000)
        self.assertEqual(state.read_bytes(), contents)

        for operation in ("rewrite", "replace"):
            if operation == "rewrite":
                state.write_bytes(contents)
                os.utime(state, ns=(tick, tick))
            else:
                replacement = state.with_suffix(".tmp")
                replacement.write_bytes(contents)
                stamp = state.stat().st_mtime_ns
                os.utime(replacement, ns=(stamp, stamp))
                replacement.replace(state)
            (pgdata / "rides").write_text(operation)
            before = set(backups.glob("pgdata-A-*"))
            with patch.object(launcher.time, "time_ns", return_value=tick):
                launcher.backup_before_upgrade(self.root, pgdata, "B")
            (latest,) = set(backups.glob("pgdata-A-*")) - before
            self.assertEqual((latest / "rides").read_text(), operation)
            self.assertEqual((original / "rides").read_text(), "original")
            self.assertEqual(state.read_bytes(), contents)
            pending = json.loads(marker.read_text())
            self.assertEqual(pending["backup"], original.name)
            self.assertIs(pending["served"], False)
            self.assertEqual(pending["state_mtime_ns"], state.stat().st_mtime_ns)
            self.assertEqual(pending["state_ino"], state.stat().st_ino)
            (pgdata / "rides").write_text("partial migration")
            launcher.backup_before_upgrade(self.root, pgdata, "B")
            self.assertEqual(set(backups.glob("pgdata-*")), before | {latest})

    def test_served_pending_upgrade_backs_up_new_rides_only_before_a_different_build(self):
        """A pending data migration can outlive multiple builds that accepted new rides."""
        pgdata = self.root / "pgdata"
        pgdata.mkdir()
        (pgdata / "PG_VERSION").write_text("18")
        (pgdata / "rides").write_text("original")
        launcher.record_started_version(self.root, "A", migrations_digest="mA")
        state = self.root / "launcher-state.json"
        backups = self.root / "backups"
        marker = backups / ".pending-upgrade.json"
        launcher.backup_before_upgrade(self.root, pgdata, "B", migrations_digest="mB")
        original = backups / json.loads(marker.read_text())["backup"]
        os.utime(original, (1, 1))
        for i in range(launcher.BACKUPS_KEPT - 1):
            (backups / f"pgdata-old-{i}").mkdir()

        for current, digest, target, new_digest in (("B", "mB", "C", "mB"), ("C", "mB", "C", "mC")):
            launcher.mark_pending_upgrade_served(self.root, current, migrations_digest=digest)
            (pgdata / "rides").write_text(f"imported during {current}")
            before = set(backups.glob("pgdata-*"))
            launcher.backup_before_upgrade(self.root, pgdata, current, migrations_digest=digest)
            self.assertEqual(set(backups.glob("pgdata-*")), before)
            self.assertIs(json.loads(marker.read_text())["served"], True)

            with patch.object(launcher.time, "time", return_value=2):
                launcher.backup_before_upgrade(self.root, pgdata, target, migrations_digest=new_digest)
            after = set(backups.glob("pgdata-*"))
            self.assertEqual(len(after), launcher.BACKUPS_KEPT)
            (snapshot,) = after - before
            self.assertTrue(snapshot.name.startswith(f"pgdata-{current}-"))
            self.assertEqual((snapshot / "rides").read_text(), f"imported during {current}")
            self.assertEqual((original / "rides").read_text(), "original")
            self.assertEqual(
                json.loads(marker.read_text()),
                {
                    "from_version": "A",
                    "from_migrations": "mA",
                    "state_mtime_ns": state.stat().st_mtime_ns,
                    "state_ino": state.stat().st_ino,
                    "to_version": target,
                    "to_migrations": new_digest,
                    "backup": original.name,
                    "served": False,
                },
            )
            self.assertEqual(json.loads(state.read_text()), {"version": "A", "migrations": "mA"})

    def test_first_served_build_backs_up_rides_once_before_version_or_digest_changes(self):
        """Protect rides imported before the first fully migrated startup, including across a failed upgrade."""
        for target, digest in (("2.0.0", "original"), ("1.0.0", "changed")):
            root = self.root / target
            pgdata = root / "pgdata"
            pgdata.mkdir(parents=True)
            (pgdata / "PG_VERSION").write_text("18")
            backups = root / "backups"
            marker = backups / ".pending-upgrade.json"
            launcher.mark_pending_upgrade_served(root, "1.0.0", migrations_digest="original")
            (pgdata / "rides").write_text("first import")

            launcher.backup_before_upgrade(root, pgdata, "1.0.0", migrations_digest="original")
            self.assertEqual(list(backups.glob("pgdata-*")), [])
            launcher.backup_before_upgrade(root, pgdata, target, migrations_digest=digest)
            (snapshot,) = backups.glob("pgdata-1.0.0-*")
            self.assertEqual(
                json.loads(marker.read_text()),
                {
                    "from_version": None,
                    "from_migrations": None,
                    "state_mtime_ns": None,
                    "state_ino": None,
                    "to_version": target,
                    "to_migrations": digest,
                    "backup": snapshot.name,
                    "served": False,
                },
            )
            (pgdata / "rides").write_text("partial migration")
            launcher.backup_before_upgrade(root, pgdata, target, migrations_digest=digest)
            self.assertEqual(list(backups.glob("pgdata-*")), [snapshot])
            self.assertEqual((snapshot / "rides").read_text(), "first import")
            self.assertFalse((root / "launcher-state.json").exists())

    def test_served_build_without_completed_migrations_outlives_a_deleted_snapshot(self):
        """Keep recognizing the served build even if the user removed the first snapshot."""
        pgdata = self.root / "pgdata"
        pgdata.mkdir()
        (pgdata / "PG_VERSION").write_text("18")
        backups = self.root / "backups"
        marker = backups / ".pending-upgrade.json"
        launcher.mark_pending_upgrade_served(self.root, "A")
        launcher.backup_before_upgrade(self.root, pgdata, "B")
        launcher.mark_pending_upgrade_served(self.root, "B")
        (pgdata / "rides").write_text("imported during B")
        shutil.rmtree(backups / json.loads(marker.read_text())["backup"])
        launcher.backup_before_upgrade(self.root, pgdata, "B")
        self.assertEqual(list(backups.glob("pgdata-*")), [])

        launcher.backup_before_upgrade(self.root, pgdata, "C")
        (snapshot,) = backups.glob("pgdata-B-*")
        self.assertEqual((snapshot / "rides").read_text(), "imported during B")
        pending = json.loads(marker.read_text())
        self.assertEqual(pending["backup"], snapshot.name)
        self.assertEqual(pending["to_version"], "C")
        self.assertIs(pending["served"], False)
        self.assertFalse((self.root / "launcher-state.json").exists())

    def test_backup_free_marker_requires_a_valid_served_version(self):
        """Only an explicitly served build with a safe version can stand in for the first snapshot."""
        marker = self.root / ".pending-upgrade.json"
        for served, version in ((False, "1.0"), (1, "1.0"), (True, ""), (True, ".."), (True, "../1.0")):
            marker.write_text(json.dumps({"backup": None, "served": served, "to_version": version}))
            self.assertIsNone(launcher._read_pending_upgrade(marker))
        marker.write_text('{"backup": null, "served": true, "to_version": "1.0"}')
        self.assertEqual(launcher._read_pending_upgrade(marker), json.loads(marker.read_text()))

    def test_pending_backup_requires_matching_source_and_existing_cluster(self):
        """A different source or an incomplete backup requires a new snapshot."""
        pgdata = self.root / "pgdata"
        pgdata.mkdir()
        (pgdata / "PG_VERSION").write_text("18")
        launcher.record_started_version(self.root, "1.0")
        backups = self.root / "backups"
        marker = backups / ".pending-upgrade.json"
        os.utime(pgdata, (1, 1))
        for i in range(launcher.BACKUPS_KEPT):
            (backups / f"pgdata-old-{i}").mkdir(parents=True)

        def snapshot(digest):
            launcher.backup_before_upgrade(self.root, pgdata, "1.0", migrations_digest=digest)
            current = backups / json.loads(marker.read_text())["backup"]
            self.assertEqual(len(list(backups.glob("pgdata-*"))), launcher.BACKUPS_KEPT)
            self.assertTrue((current / "PG_VERSION").is_file())
            return current

        first = snapshot("first")
        os.utime(first, (1, 1))
        (self.root / "launcher-state.json").write_text('{"version": "1.0", "migrations": "changed"}')
        second = snapshot("second")
        self.assertNotEqual(first, second)
        self.assertTrue((first / "PG_VERSION").is_file())
        (second / "PG_VERSION").unlink()
        third = snapshot("second")
        self.assertNotEqual(third, second)
        invalid = json.loads(marker.read_text())
        invalid["served"] = True
        del invalid["to_version"]
        marker.write_text(json.dumps(invalid))
        self.assertNotEqual(snapshot("third"), third)

    def test_logs_remain_private_and_redacted_across_rotation(self):
        """Redact tokens even when no ticket appears in the same message."""
        path = self.root / "launcher.log"
        path.touch(mode=0o644)
        stream = launcher._RotatingLogStream(path, max_bytes=60)
        try:
            stream.write("/onboarding?ToKeN=first&next=value\n")
            stream.write("/ws?ticket=second&TOKEN=third&next=value\n")
        finally:
            stream.close()
        previous = path.with_suffix(".log.1")
        self.assertEqual(previous.read_text(), "/onboarding?ToKeN=[REDACTED]&next=value\n")
        self.assertEqual(path.read_text(), "/ws?ticket=[REDACTED]&TOKEN=[REDACTED]&next=value\n")
        if os.name != "nt":
            for log in (path, previous):
                self.assertEqual(stat.S_IMODE(log.stat().st_mode), 0o600)

    def test_postgres_stop_is_idempotent(self):
        """Only stop a cluster the launcher started and handle a failing stop once."""
        pg = launcher.Postgres(self.root, "", self.root / "logs")
        pg.pgdata.mkdir()
        (pg.pgdata / "PG_VERSION").write_text("18")
        with patch.object(pg, "_run") as run, patch.object(launcher, "pick_port", return_value=54329):
            pg.stop()
            run.assert_not_called()
            pg.start()
            run.side_effect = subprocess.TimeoutExpired("pg_ctl", 60)
            pg.stop()
            pg.stop()
            self.assertEqual([c.args[-1] for c in run.call_args_list], ["status", "start", "stop"])

    def test_failed_postgres_start_only_stops_a_new_running_cluster(self):
        """Never claim an existing postmaster or stop a cluster that did not start."""
        pg = launcher.Postgres(self.root, "", self.root / "logs")
        pg.pgdata.mkdir()
        pid = pg.pgdata / "postmaster.pid"
        for error in (subprocess.CalledProcessError(1, "pg_ctl"), subprocess.TimeoutExpired("pg_ctl", 120)):
            for before, was_running, after, owns_cluster in (
                (None, False, None, False),
                (None, False, 202, True),
                (101, False, 202, True),  # Stale pid file, slow crash recovery.
                (101, True, 101, False),  # A foreign postmaster is still alive.
                (101, True, 202, True),
            ):
                pid.unlink(missing_ok=True)
                if before is not None:
                    pid.write_text(f"{before}\n{pg.pgdata}\n")

                def fail_start(*args, after=after, error=error):
                    if after is not None:
                        pid.write_text(f"{after}\n{pg.pgdata}\n")
                    raise error

                with (
                    self.subTest(error=error, before=before, was_running=was_running, after=after),
                    patch.object(launcher, "pick_port", return_value=54329),
                    patch.object(pg, "_run", side_effect=fail_start),
                    patch.object(pg, "is_running", side_effect=[was_running, after is not None]),
                    patch.object(pg, "_stop_cluster") as stop,
                ):
                    with pytest.raises(type(error)):
                        pg.start()
                    pg.stop()
                    self.assertEqual(stop.call_count, int(owns_cluster))

    def test_postgres_commands_keep_the_same_binary_after_chdir(self):
        """Resolve relative tool overrides before switching to the API working directory."""
        with patch.dict(os.environ, {"VELOTRACE_PG_DIR": "postgres"}), chdir(self.root):
            pg = launcher.Postgres(self.root, "", self.root / "logs")
        pg.pgdata.mkdir()
        (pg.pgdata / "PG_VERSION").write_text("18")
        executable = self.root / "postgres" / "bin" / f"pg_ctl{launcher.EXE}"
        with patch.object(subprocess, "run") as run, patch.object(launcher, "pick_port", return_value=54329):
            pg.start()
            run.return_value.returncode = 3
            self.assertFalse(pg.is_running())
            pg.stop()
        for invocation, action in zip(run.call_args_list, ["status", "start", "status", "stop"], strict=True):
            options = invocation.kwargs
            self.assertEqual(options["args"][:3], [str(executable), "-D", str(pg.pgdata)])
            self.assertEqual(options["args"][-1], action)
            self.assertEqual(options["check"], action != "status")
            self.assertFalse(options.get("shell"))

    def test_build_commands_and_downloads(self):
        """Resolve build tools, capture uv output, and reject local file URLs."""
        with patch.object(subprocess, "run", return_value=subprocess.CompletedProcess([], 0, "deps")) as run:
            self.assertEqual(build.run(sys.executable, "--version", capture_output=True), "deps")
            self.assertEqual(run.call_args.kwargs["args"], [sys.executable, "--version"])
            configure = self.root / "configure"
            with patch.object(shutil, "which", return_value=str(configure)) as which:
                build.run("./configure", "--disable-lzlib", cwd=self.root)
            which.assert_called_once_with(str(configure), path=None)
            self.assertEqual(run.call_args.kwargs["cwd"], self.root)
            self.assertEqual(run.call_args.kwargs["args"], [str(configure), "--disable-lzlib"])
            self.assertFalse(run.call_args.kwargs.get("shell"))
        with pytest.raises(ValueError, match="HTTPS"):
            build.download("file:///local")

    def test_postgres_archives_are_verified_before_unpacking(self):
        """Reject corrupt data before invoking ZIP parsing on any supported target."""
        for platform, arch, package in (
            ("darwin", "arm64", "darwin-arm64v8"),
            ("darwin", "x64", "darwin-amd64"),
            ("win32", "x64", "windows-amd64"),
        ):
            with (
                patch.object(build.sys, "platform", platform),
                patch.object(build, "arch", return_value=arch),
                patch.object(build, "download", return_value=b"invalid") as download,
                patch.object(zipfile, "ZipFile") as unzip,
            ):
                with pytest.raises(SystemExit, match="PostgreSQL bundle archive checksum mismatch"):
                    build.fetch_postgres(self.root)
                download.assert_called_once_with(build.PG_URL.format(plat=package, v="18.7.0"))
                unzip.assert_not_called()
                self.assertRegex(build.PG_SHA256[package], "^[0-9a-f]{64}$")
        data = b"verified"
        with (
            patch.object(build.sys, "platform", "darwin"),
            patch.object(build, "arch", return_value="arm64"),
            patch.dict(build.PG_SHA256, {"darwin-arm64v8": hashlib.sha256(data).hexdigest()}),
            patch.object(build, "download", return_value=data),
            patch.object(zipfile, "ZipFile", side_effect=zipfile.BadZipFile) as unzip,
            pytest.raises(zipfile.BadZipFile),
        ):
            build.fetch_postgres(self.root)
        self.assertEqual(unzip.call_args.args[0].read(), data)


class TestStartup(TestCase):
    """Run the launcher end to end with simulated PostgreSQL, Uvicorn and onboarding."""

    @pytest.fixture(autouse=True)
    def _startup(self, monkeypatch, tmp_path):
        monkeypatch.syspath_prepend(str(launcher.BACKEND_APP))
        import core.instance_registry as registry

        self.root = tmp_path
        self.instances = tmp_path / "instances"
        monkeypatch.setenv("VELO_REGISTRY_DIR", str(self.instances))
        self.stop = threading.Event()
        self.registry = Mock(wraps=registry)
        self.registry.read_instance.return_value = None
        self.pg = Mock(pgdata=tmp_path / "pgdata", port=54321, bin=tmp_path / "bin")
        self.server = Mock(started=True, should_exit=False)
        self.worker = Mock()
        self.worker.is_alive.return_value = False
        onboarding = Mock()
        onboarding.issue_onboarding_token_if_needed.return_value = None
        modules = {"core": SimpleNamespace(instance_registry=self.registry), "core.instance_registry": self.registry}
        modules["modules"] = SimpleNamespace(
            auth=SimpleNamespace(onboarding=SimpleNamespace(scheduled_jobs=onboarding))
        )
        modules["modules.auth.onboarding.scheduled_jobs"] = onboarding
        modules["main"] = SimpleNamespace(app=object())
        modules["uvicorn"] = Mock(Server=Mock(return_value=self.server))
        for name, module in modules.items():
            monkeypatch.setitem(sys.modules, name, module)
        monkeypatch.setattr(launcher, "threading", Mock(Event=lambda: self.stop, Thread=Mock(return_value=self.worker)))
        monkeypatch.setattr(launcher, "os", Mock(wraps=os, environ={"VELOTRACE_PORT": "8081"}, chdir=Mock()))
        monkeypatch.setattr(launcher, "Postgres", Mock(return_value=self.pg))
        monkeypatch.setattr(launcher, "resolve_data_dir", lambda: tmp_path)
        monkeypatch.setattr(launcher, "app_version", lambda: "1.0.0")
        monkeypatch.setattr(launcher, "data_migrations_complete", Mock(return_value=True))
        monkeypatch.setattr(launcher, "webbrowser", Mock())
        monkeypatch.setattr(launcher, "pick_port", lambda port: port)
        for name in (
            "install_signal_handlers",
            "stop_on_stdin_eof",
            "announce_ready",
            "configure_libmagic",
            "redirect_output",
            "backup_before_upgrade",
            "record_started_version",
            "launcher_setting",
            "system_language",
            "system_timezone",
        ):
            monkeypatch.setattr(launcher, name, Mock(return_value=None))
        monkeypatch.setattr(launcher, "local_identity", lambda: ("Rider", "rider"))
        monkeypatch.setattr(
            launcher,
            "load_or_create_secrets",
            Mock(return_value=dict.fromkeys(("DB_PASSWORD", "SECRET_KEY", "FERNET_KEY"), "")),
        )

    def test_handover_uses_running_instance_metadata_or_legacy_defaults(self):
        """Use the active data root even if the new shell has a different configuration."""
        url = "http://localhost:8079"
        live = self.root / "live"
        for directory, port, expected_dir, expected_port in (
            (str(live), 54321, live, 54321),
            (None, None, self.root, None),
            ("   ", True, self.root, None),
            (123, -1, self.root, None),
            (None, "54321", self.root, None),
        ):
            self.registry.read_instance.return_value = {"url": url, "data_dir": directory, "pg_port": port}
            self.assertEqual(launcher.main(["--shell"]), 0)
            launcher.announce_ready.assert_called_with(
                sys.stdout, url, expected_dir, pg_port=expected_port, pg_bin=launcher.pg_bin_dir()
            )
        self.pg.start.assert_not_called()

    def _hold_lock(self, path):
        path.parent.mkdir(parents=True, exist_ok=True)
        handle = self.enterContext(path.open("a+b"))
        self.assertTrue(launcher._try_launcher_lock(handle.fileno()))
        return handle

    def _assert_cluster_untouched(self):
        launcher.load_or_create_secrets.assert_not_called()
        launcher.backup_before_upgrade.assert_not_called()
        self.pg.stop_stale.assert_not_called()
        self.pg.start.assert_not_called()
        self.pg.stop.assert_not_called()

    def test_handover_precedes_creating_the_configured_data_directory(self):
        """An unusable local data path must not prevent either kind of registry handover."""
        invalid = self.root / "regular-file"
        invalid.touch()
        live = self.root / "primary"
        url = "http://localhost:8181"
        self.registry.read_instance.return_value = {"url": url, "data_dir": str(live), "pg_port": 54321}
        with patch.object(launcher, "resolve_data_dir", return_value=invalid):
            self.assertEqual(launcher.main(["--shell"]), 0)
            self._hold_lock(self.instances / "velotrace.lock")
            self.assertEqual(launcher.main(["--shell"]), 0)
        self.assertEqual(
            launcher.announce_ready.call_args_list,
            [call(sys.stdout, url, live, pg_port=54321, pg_bin=launcher.pg_bin_dir())] * 2,
        )
        self._assert_cluster_untouched()

    def test_crashed_registry_entry_is_removed_before_database_start(self):
        """A reused HTTP port must never revive the previous launcher's metadata."""
        self.instances.mkdir()
        record = self.instances / "velotrace.json"
        record.write_text('{"url":"http://127.0.0.1:8081","data_dir":"old","pg_port":54329}')
        self.pg.stop_stale.side_effect = lambda: self.assertFalse(record.exists())
        self.worker.start.side_effect = lambda: self.assertFalse(record.exists())
        launcher.announce_ready.side_effect = lambda *_args, **_kwargs: self.stop.set()
        self.assertEqual(launcher.main(["--shell"]), 0)
        launcher.announce_ready.assert_called_once()

    def test_registry_lock_waits_for_primary_in_another_data_directory(self):
        """A second launcher waits for publication before touching its own directory lock."""
        self._hold_lock(self.instances / "velotrace.lock")
        live = self.root / "other"
        url = "http://localhost:8181"
        self.registry.read_instance.side_effect = [
            None,
            {"url": url, "pid": 123},  # The core record is visible before its desktop fields.
            {"url": url, "data_dir": str(live), "pg_port": 54444},
        ]
        with patch.object(self.stop, "wait", return_value=False):
            self.assertEqual(launcher.main(["--shell"]), 0)
        launcher.announce_ready.assert_called_once_with(
            sys.stdout, url, live, pg_port=54444, pg_bin=launcher.pg_bin_dir()
        )
        self.assertFalse((self.root / "launcher.lock").exists())
        self._assert_cluster_untouched()

    def test_registry_and_data_locks_share_one_deadline(self):
        """Time spent waiting for a registry owner also counts against the data lock timeout."""
        primary = self._hold_lock(self.instances / "velotrace.lock")
        self._hold_lock(self.root / "launcher.lock")
        with (
            patch.object(launcher.time, "monotonic", side_effect=[0, 59.875, 60]),
            patch.object(self.stop, "wait", side_effect=lambda _timeout: primary.close()) as wait,
            pytest.raises(RuntimeError, match=r"launcher\.lock"),
        ):
            launcher.main([])
        wait.assert_called_once_with(0.125)
        self._assert_cluster_untouched()

    def test_registry_lock_timeout_without_handover(self):
        """Never start a second cluster when a different primary is still starting."""
        self._hold_lock(self.instances / "velotrace.lock")
        with patch.object(launcher, "LOCK_WAIT_TIMEOUT", 0.0), pytest.raises(RuntimeError, match=r"velotrace\.lock"):
            launcher.main([])
        self._assert_cluster_untouched()

    def test_shell_reports_lock_timeouts_before_log_redirection(self):
        """Identify the blocking lock on the shell's original stdout."""
        for path in (self.instances / "velotrace.lock", self.root / "launcher.lock"):
            stdout = io.StringIO()
            with (
                self._hold_lock(path),
                patch.object(launcher, "LOCK_WAIT_TIMEOUT", 0.0),
                patch.object(sys, "stdout", stdout),
                pytest.raises(RuntimeError, match=path.name),
            ):
                launcher.main(["--shell"])
            self.assertEqual(
                json.loads(stdout.getvalue()), {"event": "error", "message": f"Timed out waiting for {path}"}
            )
            self.assertTrue(stdout.getvalue().endswith("\n"))
        launcher.redirect_output.assert_not_called()
        self._assert_cluster_untouched()

    def test_shell_reports_one_redacted_startup_error(self):
        """An error before registry setup is flushed as a single JSON line."""
        stdout = Mock()
        error = OSError("offline\n/path?ticket=abc&Token=def")
        with (
            patch.object(sys, "stdout", stdout),
            patch.object(launcher, "resolve_data_dir", side_effect=error),
            pytest.raises(OSError, match="offline"),
        ):
            launcher.main(["--shell"])
        stdout.write.assert_called_once_with(
            json.dumps({"event": "error", "message": "offline\n/path?ticket=[REDACTED]&Token=[REDACTED]"}) + "\n"
        )
        stdout.flush.assert_called_once_with()

    def test_shell_does_not_announce_startup_errors_after_ready(self):
        """An error stopping an already announced backend is a runtime failure."""
        launcher.announce_ready.side_effect = lambda *_args, **_kwargs: self.stop.set()
        self.pg.stop.side_effect = RuntimeError("shutdown failed")
        stdout = io.StringIO()
        with patch.object(sys, "stdout", stdout), pytest.raises(RuntimeError, match="shutdown failed"):
            launcher.main(["--shell"])
        launcher.announce_ready.assert_called_once()
        self.assertNotIn('"event": "error"', stdout.getvalue())

    def test_locked_launcher_waits_for_matching_registry_entry(self):
        """Pass the primary's ready message to the shell without touching PostgreSQL."""
        self._hold_lock(self.root / "launcher.lock")
        url = "http://localhost:80"
        self.registry.read_instance.side_effect = [
            None,
            {"url": url, "data_dir": str(self.root / "other")},
            {"url": "http://localhost:80@example.org:80"},
            {"url": url, "data_dir": str(self.root / "nested" / ".."), "pg_port": 54329},
        ]
        with patch.object(self.stop, "wait", return_value=False):
            self.assertEqual(launcher.main(["--shell"]), 0)
        launcher.announce_ready.assert_called_once_with(
            sys.stdout, url, self.root, pg_port=54329, pg_bin=launcher.pg_bin_dir()
        )
        self._assert_cluster_untouched()

    def test_locked_launcher_times_out_without_touching_cluster(self):
        """Refuse to run while the owner of this data directory has not registered."""
        self._hold_lock(self.root / "launcher.lock")
        with patch.object(launcher, "LOCK_WAIT_TIMEOUT", 0.0), pytest.raises(RuntimeError, match=r"launcher\.lock"):
            launcher.main([])
        launcher.webbrowser.open.assert_not_called()
        self._assert_cluster_untouched()

    def test_locked_launcher_opens_registered_legacy_url(self):
        """Hand over to a registered instance that does not publish its data directory."""
        url = "http://127.0.0.1:8081"
        for path in (self.root / "launcher.lock", self.instances / "velotrace.lock"):
            with self._hold_lock(path), patch.object(self.stop, "wait", return_value=False):
                self.registry.read_instance.side_effect = [None, {"url": url}]
                self.assertEqual(launcher.main([]), 0)
        self.assertEqual(launcher.webbrowser.open.call_args_list, [call(url), call(url)])
        self._assert_cluster_untouched()

    def test_stop_while_waiting_for_lock(self):
        """Stop on request without disturbing the primary launcher."""
        self._hold_lock(self.root / "launcher.lock")
        with patch.object(self.stop, "wait", side_effect=lambda _timeout: self.stop.set()):
            self.assertEqual(launcher.main([]), 0)
        self._assert_cluster_untouched()

    def test_stop_during_postgres_start(self):
        """Install handlers before starting the database and honor a pending termination."""

        def terminate():
            launcher.install_signal_handlers.assert_called_once_with(self.stop)
            self.stop.set()

        self.pg.start.side_effect = terminate
        self.assertEqual(launcher.main([]), 0)
        launcher.webbrowser.open.assert_not_called()
        self.pg.stop.assert_called_once_with()
        self.registry.write_instance.assert_not_called()

    def test_shell_eof_during_migrations(self):
        """Shut down the worker and PostgreSQL before recording migrations or sending ready."""
        self.server.started = False
        self.worker.start.side_effect = self.stop.set
        self.assertEqual(launcher.main(["--shell"]), 0)
        launcher.stop_on_stdin_eof.assert_called_once_with(sys.stdin, self.stop)
        self.assertTrue(self.server.should_exit)
        self.worker.join.assert_called_once()
        self.pg.stop.assert_called_once_with()
        self.registry.write_instance.assert_not_called()
        launcher.record_started_version.assert_not_called()
        launcher.announce_ready.assert_not_called()

    def test_slow_startup_migration_finishes_before_database_shutdown(self):
        """Model a 45-second migration that outlasts the normal worker shutdown budget."""
        self.server.started = False
        self.worker.start.side_effect = self.stop.set
        self.worker.is_alive.return_value = True

        def join(timeout):
            self.assertTrue(self.server.should_exit)
            self.pg.stop.assert_not_called()
            launcher.record_started_version.assert_not_called()
            if timeout >= 45:
                self.server.started = True
                self.worker.is_alive.return_value = False

        self.worker.join.side_effect = join
        self.pg.stop.side_effect = lambda: launcher.record_started_version.assert_called_once_with(
            self.root, "1.0.0", migrations_digest="digest"
        )
        with patch.object(launcher, "migrations_fingerprint", return_value="digest"):
            self.assertEqual(launcher.main(["--shell"]), 0)
        self.worker.join.assert_called_once_with(timeout=300.0)
        self.assertFalse(self.worker.is_alive())
        self.pg.stop.assert_called_once_with()
        self.registry.write_instance.assert_not_called()
        launcher.announce_ready.assert_not_called()

    def test_first_launch_records_served_build_before_announcing_ready_with_pending_migrations(self):
        """Make the first served version recoverable even without a previous launcher state or backup."""
        marker = self.root / "backups" / ".pending-upgrade.json"
        launcher.data_migrations_complete.return_value = False

        def ready(*_args, **_kwargs):
            self.assertEqual(
                json.loads(marker.read_text()),
                {
                    "from_version": None,
                    "from_migrations": None,
                    "state_mtime_ns": None,
                    "state_ino": None,
                    "to_version": "1.0.0",
                    "to_migrations": "digest",
                    "backup": None,
                    "served": True,
                },
            )
            self.stop.set()

        launcher.announce_ready.side_effect = ready
        with (
            patch.object(launcher, "migrations_fingerprint", return_value="digest"),
            patch.object(launcher, "mark_pending_upgrade_served", wraps=launcher.mark_pending_upgrade_served) as served,
        ):
            self.assertEqual(launcher.main(["--shell"]), 0)
        served.assert_called_once_with(self.root, "1.0.0", migrations_digest="digest")
        launcher.announce_ready.assert_called_once()
        launcher.record_started_version.assert_not_called()
        self.assertFalse((self.root / "launcher-state.json").exists())

    def test_pending_data_migrations_preserve_upgrade_protection(self):
        """A running API can still have migrations awaiting a retry."""
        marker = self.root / "backups" / ".pending-upgrade.json"
        marker.parent.mkdir()
        marker.write_text('{"backup": "pgdata-A-original", "served": false}')
        launcher.data_migrations_complete.return_value = False

        def ready(*_args, **_kwargs):
            self.assertEqual(
                json.loads(marker.read_text()),
                {"backup": "pgdata-A-original", "served": True, "to_version": "1.0.0", "to_migrations": "digest"},
            )
            self.stop.set()

        launcher.announce_ready.side_effect = ready
        with patch.object(launcher, "migrations_fingerprint", return_value="digest"):
            self.assertEqual(launcher.main(["--shell"]), 0)
        launcher.announce_ready.assert_called_once()
        launcher.data_migrations_complete.assert_called_once_with()
        launcher.record_started_version.assert_not_called()

    def test_pending_data_migrations_during_interrupted_startup(self):
        """Check migrations even when the worker finishes starting during shutdown."""
        marker = self.root / "backups" / ".pending-upgrade.json"
        marker.parent.mkdir()
        marker.write_text('{"backup": "pgdata-A-original", "served": false}')
        self.server.started = False
        self.worker.start.side_effect = self.stop.set
        self.worker.join.side_effect = lambda timeout: setattr(self.server, "started", True)
        launcher.data_migrations_complete.return_value = False
        self.assertEqual(launcher.main(["--shell"]), 0)
        launcher.data_migrations_complete.assert_called_once_with()
        launcher.record_started_version.assert_not_called()
        launcher.announce_ready.assert_not_called()
        self.assertIs(json.loads(marker.read_text())["served"], False)
        self.pg.stop.assert_called_once_with()

    def test_unreadable_migration_status_preserves_upgrade_protection(self):
        """A failed status query leaves the snapshot protected without stopping the API."""
        launcher.data_migrations_complete.side_effect = RuntimeError("status unavailable")
        launcher.announce_ready.side_effect = lambda *_args, **_kwargs: self.stop.set()
        with patch.object(launcher, "_log") as log, patch.object(launcher, "migrations_fingerprint", return_value="m1"):
            self.assertEqual(launcher.main(["--shell"]), 0)
        self.assertIn("status unavailable", str(log.call_args_list))
        launcher.announce_ready.assert_called_once()
        launcher.record_started_version.assert_not_called()
        pending = launcher._read_pending_upgrade(self.root / "backups" / ".pending-upgrade.json")
        self.assertIs(pending["served"], True)
        self.assertEqual((pending["to_version"], pending["to_migrations"]), ("1.0.0", "m1"))

    def test_hung_worker_still_stops_database_and_reports_failure(self):
        """Report an error when the API worker survives either shutdown timeout."""
        self.worker.start.side_effect = self.stop.set
        self.worker.is_alive.return_value = True
        for started, timeout in ((False, 300.0), (True, 30.0)):
            self.stop.clear()
            self.worker.join.reset_mock()
            self.pg.stop.reset_mock()
            self.server.started = started
            with pytest.raises(RuntimeError, match="VeloTrace API worker did not stop before database shutdown"):
                launcher.main(["--shell"])
            self.worker.join.assert_called_once_with(timeout=timeout)
            self.pg.stop.assert_called_once_with()

    def test_late_stop_before_ready(self):
        """A stop concurrent with API readiness still suppresses registration and handover."""
        self.worker.start.side_effect = self.stop.set
        self.assertEqual(launcher.main([]), 0)
        launcher.webbrowser.open.assert_not_called()
        self.registry.write_instance.assert_not_called()
        launcher.record_started_version.assert_called_once_with(self.root, "1.0.0", migrations_digest=ANY)
        self.assertTrue(self.server.should_exit)
        self.pg.stop.assert_called_once_with()

    def test_failed_registry_update_stops_the_api_and_database(self):
        """Clean up every acquired resource when writing the extended registry fails."""
        launcher.os.replace.side_effect = OSError("read-only registry")
        with pytest.raises(OSError, match="read-only registry"):
            launcher.main(["--shell"])
        self.assertEqual(set(self.instances.iterdir()), {self.instances / "velotrace.lock"})
        launcher.announce_ready.assert_not_called()
        self.registry.remove_instance.assert_called_once_with("velotrace")
        self.assertTrue(self.server.should_exit)
        self.worker.join.assert_called_once()
        self.pg.stop.assert_called_once_with()

    def test_relative_registry_keeps_publication_beside_the_lock_after_chdir(self):
        """Keep the same registry for locking, publication and cleanup when the API changes directory."""
        api = self.root / "api"
        api.mkdir()
        launcher.os.chdir.side_effect = lambda _path: os.chdir(api)
        launcher.announce_ready.side_effect = lambda *_args, **_kwargs: self.stop.set()
        with (
            chdir(self.root),
            patch.dict(os.environ, {"VELO_REGISTRY_DIR": "instances", "VELOTRACE_PORT": "8081"}),
            patch.object(launcher.os, "environ", os.environ),
        ):
            self.assertEqual(launcher.main(["--shell"]), 0)
            self.assertEqual(launcher.os.replace.call_args.args[1].resolve(), self.instances / "velotrace.json")
        self.assertEqual(set(self.instances.iterdir()), {self.instances / "velotrace.lock"})
        self.assertFalse((api / "instances").exists())

    def test_ready_writes_private_metadata_and_tracks_migrations(self):
        """Ignore unsafe handovers and publish this launcher's complete record."""
        self.registry.read_instance.return_value = {"url": "http://localhost:8081@example.org:8081"}
        self.instances.mkdir()
        path = self.instances / "velotrace.json"
        path.write_text('{"pid": 1, "url": "http://localhost:8099", "foreign": true}')
        locks = [self.instances / "velotrace.lock", self.root / "launcher.lock"]
        record = {}

        def ready(*_args, **_kwargs):
            record.update(json.loads(path.read_text()))
            if os.name != "nt":
                self.assertEqual(stat.S_IMODE(path.stat().st_mode), 0o600)
            self.stop.set()

        def check_locks():
            for lock in locks:
                with lock.open("a+b") as contender:
                    self.assertFalse(launcher._try_launcher_lock(contender.fileno()))

        launcher.announce_ready.side_effect = ready
        self.pg.start.side_effect = check_locks
        self.pg.stop.side_effect = check_locks
        with patch.object(launcher, "migrations_fingerprint", return_value="digest"):
            self.assertEqual(launcher.main(["--shell"]), 0)
        self.registry.write_instance.assert_called_once_with(
            "velotrace",
            url="http://127.0.0.1:8081",
            health_url="http://127.0.0.1:8081/api/v1/desktop/status",
            version="1.0.0",
            started_at=ANY,
        )
        launcher.os.replace.assert_called_once_with(ANY, path)
        self.assertEqual(Path(launcher.os.replace.call_args.args[0]).parent, path.parent)
        self.assertEqual(
            record,
            {
                "format": "velo.instance",
                "format_version": 1,
                "app": "velotrace",
                "version": "1.0.0",
                "url": "http://127.0.0.1:8081",
                "health_url": "http://127.0.0.1:8081/api/v1/desktop/status",
                "pid": os.getpid(),
                "started_at": ANY,
                "data_dir": str(self.root),
                "pg_port": self.pg.port,
            },
        )
        self.assertFalse(path.exists())
        for lock in locks:
            self._hold_lock(lock)
        launcher.backup_before_upgrade.assert_called_once_with(
            self.root, self.pg.pgdata, "1.0.0", migrations_digest="digest"
        )
        launcher.record_started_version.assert_called_once_with(self.root, "1.0.0", migrations_digest="digest")
        self.registry.remove_instance.assert_called_once_with("velotrace")
        self.pg.stop.assert_called_once_with()
        self.assertTrue(self.server.should_exit)


def test_electron_shell():
    """Run the real shell with inert Electron, process and filesystem substitutes in Node."""
    script = r"""
const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const { PassThrough } = require('node:stream')
const { runInNewContext } = require('node:vm')
const source = require('node:fs').readFileSync('main.js', 'utf8')
const windows = [], opened = [], exits = [], delays = [], errors = []
let child
const app = Object.assign(new EventEmitter(), {
  setPath() {}, getPath: () => '.', getLocale: () => 'en', requestSingleInstanceLock: () => false,
  quit() {}, exit: code => exits.push(code),
})
class BrowserWindow extends EventEmitter {
  static getAllWindows() { return windows }
  constructor(options) {
    super()
    this.options = options
    this.webContents = Object.assign(new EventEmitter(), { setWindowOpenHandler() {} })
    windows.push(this)
  }
  loadURL(url) { this.url = url }
  isDestroyed() { return false }
  destroy() { this.emit('closed') }
}
const peer = { format: 'velo.instance', format_version: 1, app: 'velocut', url: 'http://localhost:9020' }
const shell = {
  async openExternal(url) {
    opened.push(url)
    if (url.startsWith('velocut:')) throw new Error('not installed')
  },
}
const modules = {
  electron: { app, BrowserWindow, nativeTheme: {}, dialog: { showErrorBox: (_, error) => errors.push(error) }, shell },
  'node:fs': { readFileSync: () => JSON.stringify(peer) },
  'node:child_process': { spawn() {
    child = Object.assign(new EventEmitter(), {
      exitCode: null, signalCode: null, stderr: new PassThrough(), stdout: new PassThrough(), stdin: { end() {} },
    })
    return child
  } },
}
const methods = '({startBackend, createWindow, createSplashWindow, parseLoopbackHttpUrl, appLinkFor, openVelocutPath})'
const createShell = () => runInNewContext(source + '\n;' + methods, {
  URL, process: {platform: process.platform, env: process.env, resourcesPath: '.', stderr: process.stderr},
  __dirname: '.', require: name => modules[name] || require(name),
  setTimeout: (_, delay) => delays.push(delay),
})
async function test() {
  const api = createShell()
  api.createSplashWindow()
  assert.equal(windows[0].options.webPreferences.preload, undefined)
  const csp = `http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"`
  assert.ok(decodeURIComponent(windows[0].url).includes(csp))
  const send = message => child.stdout.write(JSON.stringify(message) + '\n')
  const announce = url => send({event:'ready', url})
  const invalid = [null, 'http://localhost:9020@external.example:9020', 'http://user@localhost:9020',
    'http://127.0.0.1:9020@localhost:9020', 'https://localhost:9020', 'http://localhost',
    'http://127.0.0.1', 'http://localhost/path', 'http://localhost:080', 'http://localhost:0',
    'http://localhost:65536', 'http://localhost:80@localhost:80', 'http://example.org:80', 'malformed']
  assert.equal(api.parseLoopbackHttpUrl('http://127.0.0.1:80').port, '')
  assert.equal(api.parseLoopbackHttpUrl('http://localhost:80/home').pathname, '/home')
  for (const url of invalid) {
    assert.equal(api.parseLoopbackHttpUrl(url), null, String(url))
    api.startBackend()
    announce(url)
    assert.equal(exits.pop(), 1, String(url))
  }
  const ready = api.startBackend()
  announce('http://127.0.0.1:8080/onboarding?token=x')
  assert.equal((await ready).url, 'http://127.0.0.1:8080/onboarding?token=x')
  send({event: 'error', message: 'too late'})
  assert.deepEqual(exits, [])
  api.createWindow()
  const win = windows[1]
  assert.ok(win.options.webPreferences.preload.endsWith('preload.js'))
  for (const event of ['will-navigate', 'will-redirect']) {
    function blocked(url) {
      let prevented = false
      win.webContents.emit(event, {preventDefault() { prevented = true }}, url)
      return prevented
    }
    assert.equal(blocked('http://127.0.0.1:8080/home'), false)
    assert.equal(blocked('bad url'), true)
    assert.equal(blocked('file:///local'), true)
    assert.equal(blocked('https://outside.example/'), true)
    assert.deepEqual(opened.splice(0), ['https://outside.example/'])
  }
  const target = new URL('http://127.0.0.1:9020/film')
  const link = 'velocut://open?path=%2Ffilm'
  assert.equal(api.appLinkFor(target), link)
  assert.equal(await api.openVelocutPath('/film'), true)
  assert.deepEqual(opened.splice(0), [link, 'http://localhost:9020/film'])
  const defaultPortTarget = new URL('http://127.0.0.1:80/film')
  peer.url = 'http://localhost:80'
  assert.equal(api.appLinkFor(defaultPortTarget), link)
  assert.equal(api.appLinkFor(target), null)
  assert.equal(api.appLinkFor(new URL('http://user@localhost:80/film')), null)
  assert.equal(api.appLinkFor(new URL('https://localhost/film')), null)
  assert.equal(api.appLinkFor(new URL('http://example.org:80/film')), null)
  for (const url of invalid) {
    peer.url = url
    assert.equal(api.appLinkFor(defaultPortTarget), null)
    assert.equal(api.appLinkFor(target), null)
    assert.equal(await api.openVelocutPath('/film'), false)
    assert.deepEqual(opened.splice(0), [link])
  }
  app.emit('before-quit', {preventDefault() {}})
  assert.deepEqual(delays.splice(0), [60_000])
  app.removeAllListeners('before-quit')
  createShell().startBackend()
  app.emit('before-quit', {preventDefault() {}})
  assert.deepEqual(delays.splice(0), [370_000])

  app.isPackaged = true
  errors.length = 0
  createShell().startBackend()
  child.stderr.write('unrelated stderr')
  send({event: 'error', message: 'Timed out waiting for velotrace.lock ?ticket=abc&TOKEN=def'})
  assert.match(errors[0], /velotrace\.lock \?ticket=\[REDACTED\]&TOKEN=\[REDACTED\]/)
  child.emit('exit', 1)
  child.emit('close', 1)
  assert.deepEqual(exits.splice(0), [1])
  assert.equal(errors.length, 1)
  assert.doesNotMatch(errors.pop(), /unrelated stderr|abc|def\b/)

  createShell().startBackend()
  child.stderr.write('old text' + 'x'.repeat(10_000) + '?tick')
  child.stderr.write('et=secret' + 'y'.repeat(5000))
  child.emit('exit', 1)
  child.stderr.write('sensitive&token=split')
  child.stderr.write('value\nPermission denied: launcher.lock')
  child.emit('close', 1)
  assert.deepEqual(exits.splice(0), [1])
  assert.equal(errors.length, 1)
  assert.match(errors[0], /Permission denied: launcher\.lock/)
  assert.match(errors[0], /ticket=\[REDACTED\]&token=\[REDACTED\]/)
  assert.doesNotMatch(errors[0], /old text|secret|yyyy|sensitive|split|value/)
  assert.ok(errors[0].length < 2400)
}
test().then(() => process.stdout.write('ok')).catch(error => {console.error(error); process.exitCode = 1})
"""
    node = shutil.which("node")
    if not node:
        pytest.fail("Node is required to test the Electron desktop shell")
    options = {"args": [node, "-"], "cwd": DESKTOP / "electron", "input": script, "text": True}
    result = subprocess.run(**options, check=False, capture_output=True, timeout=15)
    if result.returncode or result.stdout != "ok":
        pytest.fail(f"Electron shell test did not finish: {result.stderr}")
