# Neritium logo

A sheared N: a parallelogram leaning 18.8°, cut once from the top edge and once
from the bottom so the two cuts become the letter's counters. Flat edges, miter
joins, no curves, no gradients, no outline.

Open `preview.html` for the sheet: before/after, weights, sizes, construction and
lockup.

## Files

| File | Use it for |
| --- | --- |
| `image.svg` | the mark — single path, `fill: currentColor`, 1024 viewBox |
| `image-white.svg` | the same path in `#FFFFFF`, no background, for dark grounds |
| `preview.html` | the spec sheet, with the weight variants inlined |
| `image.png` | the previous render, kept as the reference the outline came from |
| `logo.jpg` | the 2048 px render of the previous, bulkier cut |

## Geometry

- Canvas 1024 × 1024, ink box x 52.9–971.1, y 169–855 (914.2 × 686).
- Shear 0.340 per unit of height, i.e. 18.8° from vertical. Unsheared body:
  685 × 686.
- Both stems 165 wide (24.1% of the body), the diagonal band 165 measured
  horizontally (≈ 147 perpendicular). One weight throughout.
- Counters open to the edges: upper right from u 330–520 along the top edge,
  lower left from u 165–520 along the bottom edge.
- Every coordinate is in the shipped path — nothing here is rounded off a grid,
  so a redraw should match the path, not the numbers.

## Weights

`image.svg` is the regular cut (stem 165, 67% ink). The other two live in
`preview.html` as `<use>` targets:

| Cut | Stem | Ink | Path |
| --- | --- | --- | --- |
| light | 140 | 58% | `m-light` |
| regular | 165 | 67% | `m` — ship this |
| bold | 182 | 72% | `m-bold` |

## Rules

- On paper: `#400D01`. On the maroon ground: `#E4E1EE`. Accent: `#D56528`.
  Never a mid grey — one colour, or the mark reads as a smudge.
- Do not re-slant it. The shear is what makes the stems parallel to the box.
- Do not round the joins. The corners are the letter.
- Below 16 px the counters close; use the regular cut and nothing thinner.
- Clear space: 169 units above and below, 53 at the sides — the ink box is
  already inset that far, so the file's own canvas is the clear space.

## Why it is lighter than the reference

The reference cut 83 and 114 wide and only 95 deep, twice, which left 97% of the
box solid — at small sizes that is a brick with two scratches. Opening the cuts
to the edges drops the ink to 67% without moving a single control point of the
outline, so the mark keeps its footprint, its lean and its corners, and only
loses weight.

## Where it ships

The mark is the app's everywhere, always without a background of its own:

| Asset | Form |
| --- | --- |
| `src/assets/logo.svg` | 64-unit grid, `#FFFFFF`, transparent — sidebar, login, about, human-check badge |
| `src/assets/branding/logo-<accent>.svg` | same path, filled with the accent colour, transparent |
| `src/assets/login-mark.svg` | the same path as a 5% watermark behind the login panel |
| `android/…/drawable/ic_icon_<accent>_foreground.xml` | 108 dp vector, ink 69 dp wide, filled |
| `public/icon.png`, `build/icon.png`, `build/icons/*`, `build/icon.ico` | 0D0D10 tile, mark at 80%, transparent corners |
| `public/icon-maskable.png` | full-bleed tile, mark at 60%, for Android's mask |
| `android/…/mipmap-*/ic_launcher{,_round}.png` | 48–192 px, square and round |
| `ios/…/AppIcon-1024.png` | opaque 25262D tile, the OS applies the mask |

The 64-unit export is the master path scaled so the ink is 56 units wide:
`M18.22 11.08 L38.35 11.08 L42.33 33.48 L49.94 11.08 L60 11.08 L45.78 52.92
L35.71 52.92 L28.29 11.08 L14.06 52.92 L4 52.92Z`.
