#!/usr/bin/env python3
"""Minimal D-Bus KWallet5/KWallet6 test keyring for headless Linux development.

Only intended to run inside an isolated `dbus-run-session` launched by
`hua/scripts/with-dev-keyring.sh`. Provides the subset of `org.kde.KWallet`
used by Chromium/Electron `safeStorage` (`os_crypt`) so Linux dev machines
without a desktop Secret Service / libsecret can exercise real `safeStorage`
encryption without weakening production code.
"""

from __future__ import annotations

import argparse
import json
import os
import signal
import sys
from pathlib import Path

import dbus
import dbus.mainloop.glib
import dbus.service
from gi.repository import GLib

KWALLET_IFACE = "org.kde.KWallet"
WALLET_NAME = "kdewallet"


class WalletStore:
    """In-memory wallet entries with optional mode-0600 persistence for dev restarts."""

    def __init__(self, store_path: Path | None) -> None:
        self._path = store_path
        self._folders: dict[str, dict[str, str]] = {}
        self._load()

    def _load(self) -> None:
        if self._path is None or not self._path.exists():
            return
        try:
            raw = json.loads(self._path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return
        if isinstance(raw, dict):
            for folder, entries in raw.items():
                if isinstance(folder, str) and isinstance(entries, dict):
                    self._folders[folder] = {
                        k: v for k, v in entries.items()
                        if isinstance(k, str) and isinstance(v, str)
                    }

    def _save(self) -> None:
        if self._path is None:
            return
        self._path.parent.mkdir(parents=True, exist_ok=True)
        tmp_path = self._path.with_suffix(".tmp")
        fd = os.open(tmp_path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as handle:
                json.dump(self._folders, handle)
            os.replace(tmp_path, self._path)
            os.chmod(self._path, 0o600)
        except Exception:
            if tmp_path.exists():
                tmp_path.unlink(missing_ok=True)
            raise

    def has_folder(self, folder: str) -> bool:
        return folder in self._folders

    def create_folder(self, folder: str) -> bool:
        if folder not in self._folders:
            self._folders[folder] = {}
            self._save()
        return True

    def has_entry(self, folder: str, key: str) -> bool:
        return key in self._folders.get(folder, {})

    def read_password(self, folder: str, key: str) -> str:
        return self._folders.get(folder, {}).get(key, "")

    def write_password(self, folder: str, key: str, value: str) -> int:
        self._folders.setdefault(folder, {})[key] = value
        self._save()
        return 0

    def remove_entry(self, folder: str, key: str) -> int:
        entries = self._folders.get(folder)
        if entries is not None and key in entries:
            del entries[key]
            self._save()
        return 0


class DevKWalletService(dbus.service.Object):
    """Implements the `org.kde.KWallet` D-Bus interface for Chromium `os_crypt`."""

    def __init__(self, bus: dbus.Bus, object_path: str, store: WalletStore) -> None:
        super().__init__(bus, object_path)
        self._store = store
        self._next_handle = 1
        self._handles: set[int] = set()

    @dbus.service.method(KWALLET_IFACE, in_signature="", out_signature="b")
    def isEnabled(self) -> bool:
        return True

    @dbus.service.method(KWALLET_IFACE, in_signature="", out_signature="s")
    def networkWallet(self) -> str:
        return WALLET_NAME

    @dbus.service.method(KWALLET_IFACE, in_signature="", out_signature="s")
    def localWallet(self) -> str:
        return WALLET_NAME

    @dbus.service.method(KWALLET_IFACE, in_signature="sxs", out_signature="i")
    def open(self, wallet: str, wid: int, appid: str) -> int:
        del wallet, wid, appid
        handle = self._next_handle
        self._next_handle += 1
        self._handles.add(handle)
        return handle

    @dbus.service.method(KWALLET_IFACE, in_signature="ibs", out_signature="i")
    def close(self, handle: int, force: bool, appid: str) -> int:
        del force, appid
        self._handles.discard(int(handle))
        return 0

    @dbus.service.method(KWALLET_IFACE, in_signature="iss", out_signature="b")
    def hasFolder(self, handle: int, folder: str, appid: str) -> bool:
        del handle, appid
        return self._store.has_folder(str(folder))

    @dbus.service.method(KWALLET_IFACE, in_signature="iss", out_signature="b")
    def createFolder(self, handle: int, folder: str, appid: str) -> bool:
        del handle, appid
        return self._store.create_folder(str(folder))

    @dbus.service.method(KWALLET_IFACE, in_signature="isss", out_signature="b")
    def hasEntry(self, handle: int, folder: str, key: str, appid: str) -> bool:
        del handle, appid
        return self._store.has_entry(str(folder), str(key))

    @dbus.service.method(KWALLET_IFACE, in_signature="isss", out_signature="i")
    def entryType(self, handle: int, folder: str, key: str, appid: str) -> int:
        del handle, appid
        # KDE KWallet::EntryType: 0 = Unknown, 1 = Password.
        return 1 if self._store.has_entry(str(folder), str(key)) else 0

    @dbus.service.method(KWALLET_IFACE, in_signature="isss", out_signature="s")
    def readPassword(self, handle: int, folder: str, key: str, appid: str) -> str:
        del handle, appid
        return self._store.read_password(str(folder), str(key))

    @dbus.service.method(KWALLET_IFACE, in_signature="issss", out_signature="i")
    def writePassword(
        self, handle: int, folder: str, key: str, value: str, appid: str
    ) -> int:
        del handle, appid
        return self._store.write_password(str(folder), str(key), str(value))

    @dbus.service.method(KWALLET_IFACE, in_signature="isss", out_signature="i")
    def removeEntry(self, handle: int, folder: str, key: str, appid: str) -> int:
        del handle, appid
        return self._store.remove_entry(str(folder), str(key))


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Run a dev-only D-Bus KWallet5/6 service for headless Linux safeStorage."
    )
    parser.add_argument(
        "--store",
        type=Path,
        default=None,
        help="Optional mode-0600 JSON path to persist the dev wallet key across restarts.",
    )
    parser.add_argument(
        "--ready-file",
        type=Path,
        default=None,
        help="Optional file to create once bus names are acquired.",
    )
    args = parser.parse_args()

    dbus.mainloop.glib.DBusGMainLoop(set_as_default=True)
    bus = dbus.SessionBus()
    store = WalletStore(args.store)

    _name5 = dbus.service.BusName("org.kde.kwalletd5", bus)
    _service5 = DevKWalletService(bus, "/modules/kwalletd5", store)
    _name6 = dbus.service.BusName("org.kde.kwalletd6", bus)
    _service6 = DevKWalletService(bus, "/modules/kwalletd6", store)

    if args.ready_file is not None:
        args.ready_file.write_text("ready\n", encoding="utf-8")

    loop = GLib.MainLoop()

    def _stop(*_args: object) -> None:
        loop.quit()

    signal.signal(signal.SIGTERM, _stop)
    signal.signal(signal.SIGINT, _stop)
    loop.run()
    return 0


if __name__ == "__main__":
    sys.exit(main())
