#!/usr/bin/env python3
"""Gera os ícones da extensão (16, 32, 48 e 128 px) em public/icons/.

Desenho original: fundo azul arredondado com três barras de medidor. Não usa logotipo de
terceiros. Requer Pillow (`pip install pillow`).
"""
from pathlib import Path

from PIL import Image, ImageDraw

SIZES = (16, 32, 48, 128)
OUT = Path(__file__).resolve().parent.parent / "public" / "icons"
SCALE = 8  # desenha grande e reduz, para as bordas ficarem suaves


def draw(size: int) -> Image.Image:
    s = size * SCALE
    img = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    d.rounded_rectangle((0, 0, s - 1, s - 1), radius=int(s * 0.22), fill=(26, 115, 232, 255))

    pad = s * 0.2
    bar_w = (s - 2 * pad) / 5
    base = s - pad
    heights = (0.35, 0.62, 0.48)
    colors = ((255, 255, 255, 255), (255, 255, 255, 255), (255, 255, 255, 255))
    for i, (h, c) in enumerate(zip(heights, colors)):
        x0 = pad + i * bar_w * 2
        top = base - (s - 2 * pad) * h
        d.rounded_rectangle((x0, top, x0 + bar_w, base), radius=bar_w * 0.25, fill=c)
    return img.resize((size, size), Image.LANCZOS)


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    for size in SIZES:
        draw(size).save(OUT / f"icon{size}.png")
        print(f"icon{size}.png")


if __name__ == "__main__":
    main()
