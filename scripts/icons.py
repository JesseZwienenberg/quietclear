"""Draws the app icon: a noisy trace that settles into clean bars. pip install cairocffi"""
import cairocffi as c, math, random
def icon(n, pad, out):
    s = c.ImageSurface(c.FORMAT_ARGB32, n, n); g = c.Context(s); g.scale(n / 100, n / 100)
    g.set_source_rgb(.078, .094, .114); g.paint(); random.seed(4)
    g.translate(50, 50); k = 1 - pad; g.scale(k, k); g.translate(-50, -50); g.set_line_cap(c.LINE_CAP_ROUND)
    for i in range(6): g.set_source_rgb(.467, .51, .557); h = 5 + 9 * random.random(); g.set_line_width(2.6); x = 13 + i * 5.2; g.move_to(x, 50 - h); g.line_to(x, 50 + h); g.stroke()
    for x, h in ((48, 15), (58, 31), (68, 21), (78, 35), (88, 13)): g.set_source_rgb(.949, .714, .427); g.set_line_width(5.6); g.move_to(x, 50 - h); g.line_to(x, 50 + h); g.stroke()
    s.write_to_png(out)
for n, p, o in ((180, .12, "icon-180"), (192, .1, "icon-192"), (512, .1, "icon-512"), (512, .3, "icon-512-mask")): icon(n, p, f"public/icons/{o}.png")
