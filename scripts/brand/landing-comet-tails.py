"""Make the images for the landing page's comet (src/components/landing/comet-streak.tsx).

The tails are simulated, not painted. Dust grains leave the head on its sunny side and sunlight
pushes each one back by its size b, so it sits x = u*t + L*b*t^2 away from the sun and lags the
orbit by about b*t^3: that alone gives the fan, the thin bands and a slight curve. The gas tail
is many fine strands folded in to one straight axis, sharing the same kinks. Both tails lie
along the same line, straight back from the head.

Render the rock first (see landing-comet-rock.py), then:

  python3 scripts/brand/landing-comet-tails.py <dir with rock.png>

Needs numpy, scipy and Pillow. Writes src/components/landing/comet/{dust,gas,haze,rock}.webp, prints where
each sits from the head (rem at full size, for the component) and fails if the set, which is what
a visitor downloads, is over budget.
"""

import os
import sys

import numpy as np
from PIL import Image
from scipy.ndimage import gaussian_filter, map_coordinates

OUT = os.path.join("src", "components", "landing", "comet")
BUDGET_KB = 125
SC = 1.6  # image pixels per CSS pixel
W, H = 1160, 480  # the scene, in CSS pixels
HEAD = np.array([1010, 240])
AWAY = np.array([-1.0, 0.0])  # away from the sun; the page tilts everything together (--tilt)
SIDE = np.array([AWAY[1], -AWAY[0]])  # the side the dust lags to
GOLD = [(0, "#dc9a48"), (0.25, "#e6ae62"), (0.55, "#f4d093"), (0.85, "#ffeecb"), (1, "#fffaf0")]
ICE = [(0, "#5a93e6"), (0.3, "#74b0f2"), (0.7, "#a8d6fb"), (1, "#eaf7ff")]


def field(rng, n, s):
    """Smooth looping noise, about unit size."""
    f = gaussian_filter(rng.standard_normal((n, n)), s, mode="wrap")
    return f / f.std()


def look(f, x, y, period):
    n = f.shape[0]
    return map_coordinates(f, [(y / period * n) % n, (x / period * n) % n], order=1, mode="wrap")


def splat(x, y, w):
    """Add up grains given as (away from the sun, to the side) from the head."""
    px = HEAD[0] + AWAY[0] * x + SIDE[0] * y
    py = HEAD[1] + AWAY[1] * x + SIDE[1] * y
    iw, ih = int(W * SC), int(H * SC)
    i, j = (px * SC).astype(np.int64), (py * SC).astype(np.int64)
    ok = (i >= 0) & (i < iw) & (j >= 0) & (j < ih)
    return np.bincount(j[ok] * iw + i[ok], w[ok], iw * ih).reshape(ih, iw)


def blur(a, s):
    return gaussian_filter(a, s * SC)


def from_head():
    y, x = np.mgrid[0 : int(H * SC), 0 : int(W * SC)] / SC
    return x - HEAD[0], y - HEAD[1]


def dust():
    length, stand, lag, n, k, bmin = 780, 4, 0.05, 7_000_000, -0.25, 0.05
    rng = np.random.default_rng(1)
    a = 2 * length
    b = (bmin**-k + rng.random(n) * (1 - bmin**-k)) ** (-1 / k)
    t = rng.random(n)
    c = rng.random(n) ** 0.8
    around = rng.random(n) * 2 * np.pi
    speed = np.sqrt(2 * a * stand) * np.sqrt(b) * np.abs(rng.normal(0.62, 0.30, n))
    w = np.ones(n)
    m = n // 25
    # Short bursts of slow grains: each draws one thin band.
    for i, (when, spread, gain) in enumerate(
        [(0.40, 0.012, 3), (0.52, 0.012, 3.4), (0.63, 0.012, 3.6), (0.76, 0.014, 3.4), (0.9, 0.014, 3)]
    ):
        q = slice(i * m, (i + 1) * m)
        t[q] = np.clip(rng.normal(when, spread, m), 0.02, 1)
        speed[q] *= 0.10
        b[q] = 0.06 + 0.94 * rng.random(m)
        w[q] = gain * 0.15 * (1 - b[q]) ** 1.1
    x = -speed * c * t + a * b * t * t / 2
    y = speed * np.sqrt(1 - c * c) * np.cos(around) * t + lag * a * b * t**3 / 3
    for period, amp in ((900, 1.0), (420, 0.4)):
        ripple = np.clip(np.hypot(x, y) / length, 0, 1) ** 1.2 * 14 * amp
        y = y + ripple * look(field(rng, 256, 14), x * 0.3, y, period)
    grains = splat(x, y, w)
    # The blur grows with distance, as fine dust spreads out.
    q = np.clip(np.hypot(*from_head()) / 420, 0, 1)
    near, mid, far = blur(grains, 1.4), blur(grains, 2.95), blur(grains, 4.5)
    return np.where(q < 0.5, near + (mid - near) * q * 2, mid + (far - mid) * (q * 2 - 1))


def gas():
    length, rays, spread, n, w0 = 900, 44, 17, 2_400_000, 4.0
    rng = np.random.default_rng(2)
    ray = rng.integers(0, rays, n)
    angle = rng.normal(0, 1, rays) * 0.55
    bright = rng.gamma(1.4, 1, rays) + 0.15
    reach = 0.45 + 0.55 * rng.random(rays)
    x = rng.random(n) ** 1.15 * length
    q = x / length
    kinks, own = field(rng, 512, 14), field(rng, 512, 20)
    shared = look(kinks, x, np.zeros(n), 760) * 4 * q**1.25
    y = angle[ray] * (w0 + spread * q**0.85) + shared + look(own, x, ray * 37.0, 620) * 3.5 * q
    y = y + rng.normal(0, 1, n) * (0.45 + 2.6 * q)
    knots = np.clip(0.62 + 0.5 * look(field(rng, 512, 9), x, ray * 11.0, 520), 0.08, 2)
    w = bright[ray] * knots * np.exp(-q / (0.42 * reach[ray]))
    strands = splat(x, y, w * np.clip(1 - q, 0, 1) ** 0.6 * np.clip(x / 10, 0, 1))
    y = rng.normal(0, 1, n) * (w0 * 0.8 + spread * 0.55 * q**0.8) + shared
    haze = splat(x, y, np.exp(-q / 0.3) * np.clip(1 - q, 0, 1))
    return blur(strands, 0.55) + blur(haze, 6) * 0.5


def glow(r0, p):
    dx, dy = from_head()
    along = dx * AWAY[0] + dy * AWAY[1]
    across = -dx * AWAY[1] + dy * AWAY[0]
    along = np.where(along > 0, along * 0.75, along * 1.25)
    return (1 + (along**2 + across**2) / r0**2) ** (-p / 2)


def curve(a, ref, g):
    """Telescope-style stretch: keeps the bright head and the faint far end both visible."""
    return np.arcsinh(g * a / ref) / np.arcsinh(g * 6)


def paint(name, a, stops, opacity, quality=80, scale=1.0):
    """Brightness to colour (faint to bright) and opacity, cropped to what shows."""
    a = np.clip(a, 0, 1)
    at = [s[0] for s in stops]
    colour = np.array([[int(s[1][i : i + 2], 16) for i in (1, 3, 5)] for s in stops], float)
    rgb = np.dstack([np.interp(a, at, colour[:, i]) for i in range(3)])
    # A little noise keeps the slow fades from banding.
    noise = np.random.default_rng(0).uniform(-0.8, 0.8, a.shape) * (a > 0.004)
    alpha = np.clip(a * opacity * 255 + noise, 0, 255)
    yy, xx = np.where(alpha > 2.2)
    x0, x1 = max(0, xx.min() - 4), min(a.shape[1], xx.max() + 4)
    y0, y1 = max(0, yy.min() - 4), min(a.shape[0], yy.max() + 4)
    im = Image.fromarray(np.dstack([rgb, alpha])[y0:y1, x0:x1].round().astype("uint8"), "RGBA")
    if scale < 1:
        im = im.resize((round(im.width * scale), round(im.height * scale)), Image.LANCZOS)
    im.save(os.path.join(OUT, f"{name}.webp"), quality=quality, alpha_quality=80, method=6)
    left, top = x0 / SC - HEAD[0], y0 / SC - HEAD[1]
    box = [round(v / 16, 2) for v in (left, top, (x1 - x0) / SC, (y1 - y0) / SC)]
    print(f"{name}: left {box[0]} top {box[1]} width {box[2]} height {box[3]}")


if __name__ == "__main__":
    os.makedirs(OUT, exist_ok=True)
    paint("dust", curve(dust(), 34, 7) * 0.9, GOLD, 0.9, quality=70, scale=0.5)
    paint("gas", curve(gas(), 9, 1.2) * 0.74, ICE, 0.85, quality=68)
    paint("haze", np.clip(glow(9, 2.0) * 0.5 + glow(34, 2.8) * 0.34 - 0.012, 0, 1), GOLD, 0.62)
    rock = Image.open(os.path.join(sys.argv[1], "rock.png")).resize((150, 150), Image.LANCZOS)
    rock.save(os.path.join(OUT, "rock.webp"), quality=84, alpha_quality=80, method=6)
    kb = sum(os.path.getsize(os.path.join(OUT, f)) for f in os.listdir(OUT)) / 1024
    print(f"{kb:.0f} KB")
    if kb > BUDGET_KB:
        sys.exit(f"over the {BUDGET_KB} KB budget")
