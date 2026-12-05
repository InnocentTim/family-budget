"""Pytest configuration and shared fixtures for Family Budget PWA E2E tests.

Works seamlessly in two modes:
1. Orchestrated via `node tests/e2e/run.mjs` (reads E2E_BASE_URL, E2E_RTDB_URL, E2E_REPO_ROOT).
2. Standalone via `python3 -m pytest tests/e2e/` (auto-starts ephemeral static & mock RTDB servers).
"""

from __future__ import annotations

import json
import os
import secrets
import subprocess
import tempfile
from pathlib import Path
from typing import Iterator

import pytest
from playwright.sync_api import Browser, sync_playwright

from tests.e2e.fixtures.generate_images import generate_all
from tests.e2e.helpers.browser import PhoneSession, create_phone, launch_mobile_browser

REPO_ROOT = Path(__file__).resolve().parents[2]
E2E_DIR = Path(__file__).resolve().parent


def _spawn_node_server(script_path: Path, args: list[str] | None = None) -> tuple[subprocess.Popen, str]:
    cmd = ["node", str(script_path), *(args or [])]
    proc = subprocess.Popen(
        cmd,
        cwd=str(REPO_ROOT),
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )
    assert proc.stdout is not None
    line = proc.stdout.readline().strip()
    if not line:
        stderr_out = proc.stderr.read() if proc.stderr else ""
        proc.terminate()
        raise RuntimeError(f"Server {script_path.name} failed to start: {stderr_out}")
    info = json.loads(line)
    return proc, info["url"]


@pytest.fixture(scope="session")
def repo_root() -> Path:
    env_root = os.environ.get("E2E_REPO_ROOT")
    return Path(env_root) if env_root else REPO_ROOT


@pytest.fixture(scope="session")
def base_url(repo_root: Path) -> Iterator[str]:
    env_url = os.environ.get("E2E_BASE_URL")
    if env_url:
        yield env_url
        return
    proc, url = _spawn_node_server(E2E_DIR / "helpers" / "static_server.mjs", [str(repo_root)])
    try:
        yield url
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            proc.kill()


@pytest.fixture(scope="session")
def rtdb_url() -> Iterator[str]:
    env_url = os.environ.get("E2E_RTDB_URL")
    if env_url:
        yield env_url
        return
    proc, url = _spawn_node_server(E2E_DIR / "helpers" / "mock_rtdb_server.mjs")
    try:
        yield url
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            proc.kill()


@pytest.fixture(scope="session")
def receipt_images() -> Iterator[dict[str, str]]:
    with tempfile.TemporaryDirectory(prefix="fb_e2e_imgs_") as tmp:
        yield generate_all(tmp)


@pytest.fixture(scope="session")
def curacao_receipts() -> list[dict]:
    corpus_path = E2E_DIR / "fixtures" / "curacao_receipts.json"
    data = json.loads(corpus_path.read_text(encoding="utf-8"))
    return data["receipts"]


@pytest.fixture(scope="session")
def browser() -> Iterator[Browser]:
    with sync_playwright() as pw:
        br = launch_mobile_browser(pw)
        try:
            yield br
        finally:
            br.close()


@pytest.fixture
def room_code() -> str:
    alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
    p1 = "".join(secrets.choice(alphabet) for _ in range(4))
    p2 = "".join(secrets.choice(alphabet) for _ in range(4))
    return f"FAM-{p1}-{p2}"


@pytest.fixture
def phone_a(browser: Browser, base_url: str, room_code: str) -> Iterator[PhoneSession]:
    phone = create_phone(browser, base_url, room_code, name="phone_a", role="partner1")
    try:
        yield phone
    finally:
        phone.close()


@pytest.fixture
def phone_b(browser: Browser, base_url: str, room_code: str) -> Iterator[PhoneSession]:
    phone = create_phone(browser, base_url, room_code, name="phone_b", role="partner2")
    try:
        yield phone
    finally:
        phone.close()
