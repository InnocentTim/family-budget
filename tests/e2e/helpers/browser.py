"""Playwright mobile Chrome (390x844) harness and inspection utilities for E2E tests."""

from __future__ import annotations

import json
import re
import urllib.request
from dataclasses import dataclass, field
from typing import Any

from playwright.sync_api import Browser, BrowserContext, Page, Playwright, expect

from .selectors import by_testid

CHROME_EXECUTABLE = "/usr/bin/google-chrome"
MOBILE_VIEWPORT = {"width": 390, "height": 844}


@dataclass
class PhoneSession:
    """Represents an isolated mobile browser context (Phone A or Phone B)."""

    name: str
    context: BrowserContext
    page: Page
    room_code: str
    role: str
    page_errors: list[str] = field(default_factory=list)
    console_errors: list[str] = field(default_factory=list)
    dialogs: list[tuple[str, str]] = field(default_factory=list)
    offline: bool = False

    def close(self) -> None:
        self.context.close()


def launch_mobile_browser(playwright: Playwright) -> Browser:
    """Launch headless Google Chrome for mobile PWA testing."""
    return playwright.chromium.launch(
        executable_path=CHROME_EXECUTABLE,
        headless=True,
        args=[
            "--no-sandbox",
            "--disable-dev-shm-usage",
            "--disable-gpu",
        ],
    )


def create_phone(
    browser: Browser,
    base_url: str,
    room_code: str,
    *,
    name: str = "phone_a",
    role: str = "partner1",
    rtdb_url: str | None = None,
    query_string: str = "",
    auto_accept_dialogs: bool = False,
) -> PhoneSession:
    """Create an isolated 390x844 mobile Playwright context pointed at the PWA."""
    context = browser.new_context(
        viewport=MOBILE_VIEWPORT,
        is_mobile=True,
        has_touch=True,
        device_scale_factor=2,
        locale="en-US",
    )
    page = context.new_page()
    page.set_default_timeout(12000)

    session = PhoneSession(
        name=name,
        context=context,
        page=page,
        room_code=room_code,
        role=role,
    )

    def _on_pageerror(err: Any) -> None:
        session.page_errors.append(str(err))

    def _on_console(msg: Any) -> None:
        if msg.type == "error":
            text = msg.text
            # Ignore expected network errors when offline or external MQTT brokers unreachable in isolated test env
            if session.offline and ("ERR_INTERNET_DISCONNECTED" in text or "Failed to fetch" in text):
                return
            if "wss://" in text or "broker.emqx.io" in text or "test.mosquitto.org" in text:
                return
            session.console_errors.append(text)

    def _on_dialog(dialog: Any) -> None:
        session.dialogs.append((dialog.type, dialog.message))
        if auto_accept_dialogs:
            dialog.accept()
        else:
            dialog.dismiss()

    page.on("pageerror", _on_pageerror)
    page.on("console", _on_console)
    page.on("dialog", _on_dialog)

    qs = f"?{query_string.lstrip('?')}" if query_string else ""
    target_url = f"{base_url.rstrip('/')}/index.html{qs}#room={room_code}"
    page.goto(target_url, wait_until="domcontentloaded")
    # Wait for app shell to render
    page.wait_for_selector("main, .app-shell, nav, #month-label", timeout=10000)

    if rtdb_url:
        connect_phone_to_rtdb(session, rtdb_url, role=role)

    return session


def open_tab(page: Page, tab_name: str) -> None:
    """Switch to one of the 5 bottom-nav tabs: home, receipts, bills, debt, sync."""
    mapping = {
        "home": "nav-home",
        "receipts": "nav-receipts",
        "bills": "nav-bills",
        "debt": "nav-debt",
        "sync": "nav-sync",
        "settings": "nav-sync",
    }
    testid = mapping[tab_name]
    btn = by_testid(page, testid).first
    expect(btn).to_be_visible()
    btn.click()


def connect_phone_to_rtdb(
    phone: PhoneSession,
    rtdb_url: str,
    *,
    role: str | None = None,
) -> None:
    """Configure partner role and connect the phone to the local mock Firebase RTDB via Sync UI."""
    page = phone.page
    open_tab(page, "sync")

    if role:
        role_select = by_testid(page, "select-this-phone").first
        if role_select.count() > 0 and role_select.is_visible():
            role_select.select_option(role)
            save_profile = by_testid(page, "btn-save-profile").first
            if save_profile.count() > 0 and save_profile.is_visible():
                save_profile.click()

    fb_input = by_testid(page, "input-firebase-url").first
    expect(fb_input).to_be_visible()
    fb_input.fill(rtdb_url)
    by_testid(page, "btn-save-firebase").first.click()

    # Wait for sync status label to report Live
    sync_label = by_testid(page, "sync-status-label").first
    expect(sync_label).to_contain_text(re.compile(r"live", re.IGNORECASE), timeout=10000)
    open_tab(page, "home")


def assert_no_horizontal_overflow(page: Page) -> None:
    """Assert the mobile viewport has zero unwanted horizontal overflow."""
    dims = page.evaluate(
        "() => ({ scrollWidth: document.documentElement.scrollWidth, innerWidth: window.innerWidth })"
    )
    assert dims["scrollWidth"] <= dims["innerWidth"] + 1, (
        f"Horizontal overflow detected: scrollWidth={dims['scrollWidth']} > innerWidth={dims['innerWidth']}"
    )


def assert_no_runtime_errors(phone: PhoneSession) -> None:
    """Fail if any uncaught pageerror occurred during the test."""
    assert not phone.page_errors, f"Uncaught page errors on {phone.name}: {phone.page_errors}"


def read_local_storage(page: Page) -> dict[str, str]:
    """Read all localStorage key-value pairs from the page."""
    return page.evaluate(
        """() => {
            const out = {};
            for (let i = 0; i < localStorage.length; i++) {
                const k = localStorage.key(i);
                out[k] = localStorage.getItem(k);
            }
            return out;
        }"""
    )


def read_app_state(page: Page, room_code: str) -> dict[str, Any] | None:
    """Read and JSON-parse fb_state_<roomCode> from localStorage."""
    raw = page.evaluate("(k) => localStorage.getItem(k)", f"fb_state_{room_code}")
    if not raw:
        return None
    return json.loads(raw)


def inspect_indexeddb_media(page: Page) -> dict[str, list[dict[str, Any]]]:
    """Inspect IndexedDB database `fb_media_v1` and return metadata for all stored blobs."""
    return page.evaluate(
        """async () => {
            if (typeof indexedDB.databases === 'function') {
                const dbs = await indexedDB.databases();
                if (!dbs.some(d => d && d.name === 'fb_media_v1')) {
                    return {};
                }
            }
            return await new Promise((resolve, reject) => {
                const req = indexedDB.open('fb_media_v1');
                req.onerror = () => reject(new Error('Failed to open fb_media_v1'));
                req.onsuccess = () => {
                    const db = req.result;
                    const storeNames = Array.from(db.objectStoreNames);
                    if (storeNames.length === 0) {
                        db.close();
                        resolve({});
                        return;
                    }
                    const tx = db.transaction(storeNames, 'readonly');
                    const result = {};
                    let pending = storeNames.length;
                    for (const name of storeNames) {
                        result[name] = [];
                        const store = tx.objectStore(name);
                        const cursorReq = store.openCursor();
                        cursorReq.onsuccess = (ev) => {
                            const cursor = ev.target.result;
                            if (cursor) {
                                const val = cursor.value;
                                const isBlob = val instanceof Blob;
                                const blob = isBlob ? val : (val && val.blob instanceof Blob ? val.blob : null);
                                result[name].push({
                                    key: String(cursor.key),
                                    size: blob ? blob.size : (val && typeof val.size === 'number' ? val.size : 0),
                                    type: blob ? blob.type : (val && val.type ? val.type : typeof val),
                                });
                                cursor.continue();
                            } else {
                                pending -= 1;
                                if (pending === 0) {
                                    db.close();
                                    resolve(result);
                                }
                            }
                        };
                        cursorReq.onerror = () => {
                            db.close();
                            reject(new Error('Cursor failed on ' + name));
                        };
                    }
                };
            });
        }"""
    )


def parse_money(text: str) -> float:
    """Extract the first signed decimal monetary number from rendered UI text."""
    cleaned = text.replace("\u00a0", " ").strip()
    m = re.search(r"-?\d{1,3}(?:,\d{3})*(?:\.\d+)?|-?\d+(?:\.\d+)?", cleaned)
    if not m:
        raise ValueError(f"Could not parse monetary amount from: {text!r}")
    return float(m.group(0).replace(",", ""))


def fetch_json(url: str) -> Any:
    """Perform a simple local HTTP GET and parse JSON (for mock RTDB inspection endpoints)."""
    with urllib.request.urlopen(url, timeout=5) as resp:
        return json.loads(resp.read().decode("utf-8"))
