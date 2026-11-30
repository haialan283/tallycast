// Colour science helpers for KV palette extraction and team colour suggestions (browser + Node, no DOM needed except loadPixels).
export const hexToRgb = (h) => [1, 3, 5].map((k) => parseInt(h.slice(k, k + 2), 16));
export const rgbToHex = (c) => '#' + c.map((v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0')).join('');
export function luminance(hex) {
  const [r, g, b] = hexToRgb(hex).map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
export const contrast = (a, b) => { const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
export function rgbToHsl([r, g, b]) {
  r /= 255; g /= 255; b /= 255; const mx = Math.max(r, g, b), mn = Math.min(r, g, b); let h = 0, s = 0; const l = (mx + mn) / 2;
  if (mx !== mn) { const d = mx - mn; s = l > 0.5 ? d / (2 - mx - mn) : d / (mx + mn);
    h = mx === r ? (g - b) / d + (g < b ? 6 : 0) : mx === g ? (b - r) / d + 2 : (r - g) / d + 4; h *= 60; }
  return [h, s, l];
}
export function hslToHex(h, s, l) {
  const k = (n) => (n + h / 30) % 12, a = s * Math.min(l, 1 - l);
  const f = (n) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  return rgbToHex([f(0) * 255, f(8) * 255, f(4) * 255]);
}
const hueDist = (a, b) => { const d = Math.abs(a - b) % 360; return d > 180 ? 360 - d : d; };

// k-means on RGB pixels -> clusters [{hex, share}] sorted by share
export function kmeans(pixels, k = 8, iters = 12) {
  if (!pixels.length) return [];
  // farthest-point initialisation on a sample: small vivid areas (logos, streaks) get their own cluster
  const sample = pixels.length > 3000 ? Array.from({ length: 3000 }, (_, i) => pixels[Math.floor(i * pixels.length / 3000)]) : pixels;
  const d2 = (p, c) => (p[0] - c[0]) ** 2 + (p[1] - c[1]) ** 2 + (p[2] - c[2]) ** 2;
  let cents = [sample[0].slice()];
  while (cents.length < k) { let best = sample[0], bd = -1; for (const p of sample) { const d = Math.min(...cents.map((c) => d2(p, c))); if (d > bd) { bd = d; best = p; } } if (bd <= 0) break; cents.push(best.slice()); }
  let assign = new Array(pixels.length).fill(0);
  for (let it = 0; it < iters; it++) {
    const sums = cents.map(() => [0, 0, 0, 0]);
    pixels.forEach((p, i) => {
      let best = 0, bd = Infinity;
      cents.forEach((c, j) => { const d = (p[0] - c[0]) ** 2 + (p[1] - c[1]) ** 2 + (p[2] - c[2]) ** 2; if (d < bd) { bd = d; best = j; } });
      assign[i] = best; const s = sums[best]; s[0] += p[0]; s[1] += p[1]; s[2] += p[2]; s[3]++;
    });
    cents = cents.map((c, j) => (sums[j][3] ? [sums[j][0] / sums[j][3], sums[j][1] / sums[j][3], sums[j][2] / sums[j][3]] : c));
  }
  const counts = cents.map(() => 0); assign.forEach((j) => counts[j]++);
  return cents.map((c, j) => ({ hex: rgbToHex(c), share: counts[j] / pixels.length })).filter((c) => c.share > 0.004).sort((a, b) => b.share - a.share);
}

// clusters -> KV roles
export function paletteToKv(clusters) {
  if (!clusters.length) return null;
  const info = clusters.map((c) => { const [h, s, l] = rgbToHsl(hexToRgb(c.hex)); return { ...c, h, s, l, lum: luminance(c.hex) }; });
  const darkish = info.filter((c) => c.lum < 0.3);
  const bg = (darkish.length && darkish.reduce((a, b) => (b.share > a.share ? b : a))) || info[0];
  const text = luminance(bg.hex) < 0.4 ? '#ffffff' : '#111318';
  const bgColoured = bg.s > 0.25;
  const awayFromBg = (c) => !bgColoured || hueDist(c.h, bg.h) >= 40;
  const vivid = info.filter((c) => c !== bg && c.s > 0.35 && contrast(c.hex, bg.hex) >= 1.8 && awayFromBg(c)).sort((a, b) => b.s * Math.sqrt(b.share) - a.s * Math.sqrt(a.share));
  const primary = vivid[0]?.hex || hslToHex((bg.h + 180) % 360, 0.85, 0.55);
  const pH = rgbToHsl(hexToRgb(primary))[0];
  const accent = vivid.find((c) => hueDist(c.h, pH) >= 60)?.hex || hslToHex((pH + 150) % 360, 0.85, 0.6);
  const mix = (a, b, t) => rgbToHex(hexToRgb(a).map((v, i) => v + (hexToRgb(b)[i] - v) * t));
  const rgbD = (x, y) => Math.hypot(...hexToRgb(x).map((v, i) => v - hexToRgb(y)[i]));
  const series = [primary, accent];
  for (const c of vivid) if (series.every((h) => rgbD(h, c.hex) > 60)) series.push(c.hex); // skip near-duplicates
  for (const h of suggestDistinct(8, bg.hex, series)) if (series.length < 8) series.push(h);
  return { bg: bg.hex, text, primary, accent, muted: mix(text, bg.hex, 0.4), series: series.slice(0, 8), swatches: info.map((c) => ({ hex: c.hex, share: c.share })) };
}

// n colours that are far apart in hue, avoid the background hue, and keep contrast >= 3 against the background
export function suggestDistinct(n, bgHex, keep = []) {
  const [bgH, bgS] = rgbToHsl(hexToRgb(bgHex));
  const out = [...keep];
  const dark = luminance(bgHex) < 0.4;
  const candidates = [];
  for (let h = 0; h < 360; h += 7.5) {
    if (bgS > 0.25 && hueDist(h, bgH) < 35) continue; // would blend into a coloured background
    let l = dark ? 0.55 : 0.42, hex = hslToHex(h, 0.88, l), guard = 0;
    while (contrast(hex, bgHex) < 3 && guard++ < 12) { l += dark ? 0.03 : -0.03; hex = hslToHex(h, 0.88, l); }
    candidates.push({ h, hex });
  }
  while (out.length < n && candidates.length) {
    // pick the candidate whose nearest already-chosen hue is farthest (max-min spacing)
    let best = null, bestD = -1;
    for (const c of candidates) {
      const d = out.length ? Math.min(...out.map((o) => hueDist(c.h, rgbToHsl(hexToRgb(o))[0]))) : 360 - hueDist(c.h, 30);
      if (d > bestD) { bestD = d; best = c; }
    }
    out.push(best.hex); candidates.splice(candidates.indexOf(best), 1);
  }
  return out.slice(keep.length);
}

// Browser: image url -> sampled opaque pixels
export async function loadPixels(url, size = 96) {
  const img = new Image(); img.src = url;
  await Promise.race([img.decode(), new Promise((_, no) => setTimeout(() => no(new Error('Ảnh tải quá lâu')), 5000))]);
  const c = document.createElement('canvas'); const r = Math.min(1, size / Math.max(img.naturalWidth, img.naturalHeight));
  c.width = Math.max(1, Math.round(img.naturalWidth * r)); c.height = Math.max(1, Math.round(img.naturalHeight * r));
  const x = c.getContext('2d'); x.drawImage(img, 0, 0, c.width, c.height);
  const d = x.getImageData(0, 0, c.width, c.height).data; const px = [];
  for (let i = 0; i < d.length; i += 4) if (d[i + 3] >= 128) px.push([d[i], d[i + 1], d[i + 2]]);
  return px;
}
