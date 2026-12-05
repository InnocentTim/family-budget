#!/usr/bin/env python3
"""Deterministic synthetic receipt image generator (zero PII) for E2E tests.

Generates:
- normal_receipt.png / normal_receipt.jpg (800x1200 crisp synthetic grocery receipt)
- pagatinu_receipt.jpg (720x1000 synthetic prepaid electricity receipt)
- oversized_receipt.jpg (2400x3200 high-entropy textured photo guaranteed > 1.2 MB)
"""

from __future__ import annotations

import argparse
import json
import os
import random
import sys
import tempfile
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont


def _load_font(size: int):
    candidates = [
        "/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf",
        "/usr/share/fonts/truetype/liberation/LiberationMono-Regular.ttf",
        "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
    ]
    for path in candidates:
        if os.path.exists(path):
            try:
                return ImageFont.truetype(path, size=size)
            except OSError:
                pass
    return ImageFont.load_default()


def _draw_receipt(width: int, height: int, lines: list[str], bg=(252, 251, 247)) -> Image.Image:
    img = Image.new("RGB", (width, height), color=bg)
    draw = ImageDraw.Draw(img)
    font_header = _load_font(34)
    font_body = _load_font(26)

    draw.rectangle([28, 28, width - 28, height - 28], outline=(210, 205, 195), width=2)
    y = 64
    for idx, line in enumerate(lines):
        font = font_header if idx == 0 else font_body
        draw.text((64, y), line, fill=(24, 24, 24), font=font)
        y += 54 if idx == 0 else 44
    return img


def generate_normal_receipts(out_dir: Path) -> tuple[Path, Path]:
    lines = [
        "MANGUSA HYPERMARKET",
        "Willemstad, Curacao",
        "Date: 2026-12-04",
        "--------------------------------",
        "Melk Halfvol 1L           6.50",
        "Brood Volkoren            4.25",
        "Kipfilet                 24.75",
        "Groente Mix              18.00",
        "Fruit Assorti            11.00",
        "--------------------------------",
        "OB 6%                     3.65",
        "TOTAAL XCG               64.50",
        "CASH                    100.00",
        "CHANGE                   35.50",
        "Thank you / Danki!",
    ]
    img = _draw_receipt(800, 1200, lines)
    png_path = out_dir / "normal_receipt.png"
    jpg_path = out_dir / "normal_receipt.jpg"
    img.save(png_path, format="PNG")
    img.save(jpg_path, format="JPEG", quality=88)
    return png_path, jpg_path


def generate_pagatinu_receipt(out_dir: Path) -> Path:
    lines = [
        "PAGATINU / AQUALECTRA",
        "Prepaid Electricity Top-Up",
        "Date: 2026-12-05",
        "--------------------------------",
        "Meter: 0412-0000-0000",
        "Units: 215.0 kWh",
        "TOTAL XCG               150.00",
        "Token: 1111-2222-3333-4444",
    ]
    img = _draw_receipt(720, 1000, lines)
    jpg_path = out_dir / "pagatinu_receipt.jpg"
    img.save(jpg_path, format="JPEG", quality=88)
    return jpg_path


def generate_oversized_receipt(out_dir: Path) -> Path:
    """Create a deterministic 2400x3200 textured JPEG strictly > 1.2 MB."""
    width, height = 2400, 3200
    rng = random.Random(20261204)

    # Generate a 600x800 high-entropy noise tile and tile/mutate it across 2400x3200
    # so JPEG compression cannot collapse it below 1.2 MB while staying fast (<0.5s).
    tile_w, tile_h = 600, 800
    tile_bytes = bytearray(rng.getrandbits(8) for _ in range(tile_w * tile_h * 3))
    # Keep pixels bright-ish like textured paper with fine camera grain
    for i in range(len(tile_bytes)):
        tile_bytes[i] = 150 + (tile_bytes[i] % 105)
    tile = Image.frombytes("RGB", (tile_w, tile_h), bytes(tile_bytes))

    img = Image.new("RGB", (width, height))
    for gy in range(0, height, tile_h):
        for gx in range(0, width, tile_w):
            # Vary orientation per tile so blocks aren't identical
            variant = tile
            if (gx // tile_w) % 2 == 1:
                variant = variant.transpose(Image.Transpose.FLIP_LEFT_RIGHT)
            if (gy // tile_h) % 2 == 1:
                variant = variant.transpose(Image.Transpose.FLIP_TOP_BOTTOM)
            img.paste(variant, (gx, gy))

    draw = ImageDraw.Draw(img)
    font = _load_font(68)
    draw.rectangle([160, 140, width - 160, 1100], fill=(246, 244, 238), outline=(40, 40, 40), width=4)
    header_lines = [
        "CENTRUM SUPERMARKET",
        "Date: 2026-12-04",
        "Groceries Bundle       95.00",
        "TOTAAL XCG             95.00",
    ]
    y = 220
    for line in header_lines:
        draw.text((220, y), line, fill=(20, 20, 20), font=font)
        y += 140

    jpg_path = out_dir / "oversized_receipt.jpg"
    img.save(jpg_path, format="JPEG", quality=96, subsampling=0)
    return jpg_path


def generate_all(out_dir: str | Path) -> dict[str, str]:
    target = Path(out_dir)
    target.mkdir(parents=True, exist_ok=True)
    normal_png, normal_jpg = generate_normal_receipts(target)
    pagatinu_jpg = generate_pagatinu_receipt(target)
    oversized_jpg = generate_oversized_receipt(target)
    return {
        "normal_png": str(normal_png),
        "normal_jpg": str(normal_jpg),
        "pagatinu_jpg": str(pagatinu_jpg),
        "oversized_jpg": str(oversized_jpg),
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="Generate synthetic Curacao receipt images for E2E tests.")
    parser.add_argument("--output", type=str, help="Directory to write generated images into.")
    parser.add_argument("--verify", action="store_true", help="Generate into temp dir and assert sizes/dimensions.")
    args = parser.parse_args()

    if args.verify:
        with tempfile.TemporaryDirectory(prefix="fb_e2e_img_verify_") as tmp:
            paths = generate_all(tmp)
            sizes = {k: os.path.getsize(v) for k, v in paths.items()}
            with Image.open(paths["oversized_jpg"]) as im:
                oversized_dims = im.size
            if sizes["oversized_jpg"] <= 1_200_000:
                sys.stderr.write(
                    f"FAIL: oversized_receipt.jpg is {sizes['oversized_jpg']} bytes (expected > 1200000)\n"
                )
                return 1
            if sizes["normal_png"] <= 1000 or sizes["normal_jpg"] <= 1000 or sizes["pagatinu_jpg"] <= 1000:
                sys.stderr.write(f"FAIL: normal/pagatinu receipt images unexpectedly small: {sizes}\n")
                return 1
            print(json.dumps({"ok": True, "sizes": sizes, "oversized_dims": list(oversized_dims)}))
            return 0

    out_dir = args.output or tempfile.mkdtemp(prefix="fb_e2e_imgs_")
    paths = generate_all(out_dir)
    print(json.dumps(paths))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
