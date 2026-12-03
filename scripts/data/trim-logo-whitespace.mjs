#!/usr/bin/env node
/**
 * Remove baked-in white space from specific vendors' logos.
 *
 *   node scripts/data/trim-logo-whitespace.mjs                       # dry-run (default)
 *   node scripts/data/trim-logo-whitespace.mjs --preview <dir>       # dry-run + write before/after PNGs
 *   node scripts/data/trim-logo-whitespace.mjs --upload-only         # upload cleaned files, repoint nothing
 *   node scripts/data/trim-logo-whitespace.mjs --live                # upload + repoint DB
 *
 * An allowlist, not a sweep: only the vendors in TARGETS are read, and the ones
 * in LEAVE_ALONE are refused even if someone adds them to TARGETS by mistake.
 *
 * Two operations, chosen per target because the two vendors have different problems:
 *   trim         crop the margin matching the corner colour (opaque JPEG with a big
 *                white border, e.g. The Artground). Leaves a small pad.
 *   alpha        background-to-alpha for multi-colour artwork on a flat background
 *                (The Artground on white, Grounded Spaces on cream): per-pixel, so
 *                colours keep their look and the background becomes transparent.
 *                Always redone from the original file.
 *   transparent  turn the white background (and white inside letters) into real
 *                transparency so the card tint shows through like every other logo,
 *                then crop to the artwork. For one-colour logos on white only (Physio
 *                Down Under): it refuses an image that is not one colour on white.
 *
 * Where each target's image lives:
 *   providers.logo_url              (where: 'logo_url')
 *   activities.image_urls / cover   (where: 'activity_images', filename must match `match`)
 *
 * Non-destructive, same pattern as resize-existing-images.mjs: the original stays in
 * storage; a cleaned copy (<name>.clean.webp) is uploaded beside it and the DB row is
 * repointed. Roll back by repointing to the original. Idempotent: .clean.webp is skipped.
 * Reads creds from .env.local.
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import sharp from 'sharp';

const TARGETS = [
  { business: 'Physio Down Under', where: 'logo_url', op: 'transparent' },
  // The vendor also re-uploaded the logo as an activity photo (and it is that activity's cover).
  { business: 'Physio Down Under', where: 'activity_images', match: /PDU_Logo/i, op: 'transparent' },
  { business: 'The Artground', where: 'activity_images', match: /TAG_logo/i, op: 'alpha' },
  // Practical Montessori: JPEG wordmark on white. The same file is also one of the activity's photos and its cover.
  { business: 'Practical Montessori', where: 'logo_url', op: 'alpha' },
  { business: 'Practical Montessori', where: 'activity_images', match: /b9c4da1d/i, op: 'alpha' },
  // Grounded Spaces: PNG wordmark on a flat cream background (not white). Also the activity's cover.
  { business: 'Grounded Spaces', where: 'logo_url', op: 'alpha' },
  { business: 'Grounded Spaces', where: 'activity_images', match: /-2\.png$/i, op: 'alpha' },
  // 2026-11-04: flat-background logos, multi-colour artwork.
  { business: 'Kindermusik', where: 'logo_url', op: 'alpha' },
  { business: 'Inspire Mum & Baby', where: 'logo_url', op: 'alpha' },
  { business: 'Little Blue Chair', where: 'logo_url', op: 'alpha' },
  // The same logos, re-uploaded by the vendors as each activity's cover photo.
  { business: 'Kindermusik', where: 'activity_images', match: /Kindermusik-Logo\.jpg$/i, op: 'alpha' },
  { business: 'Inspire Mum & Baby', where: 'activity_images', match: /photo_6064347505761129293_w\.webp$/i, op: 'alpha' },
  { business: 'Little Blue Chair', where: 'activity_images', match: /60a79774-b409-4486-b1c8-b2a10344878b\.jpe?g$/i, op: 'alpha' },
];
/** Never touched, whatever TARGETS says. */
const LEAVE_ALONE = ['Happy Circle', 'Avoyoga Kids'];

/** Pixels within this RGB distance of the corner colour count as margin. */
const TRIM_THRESHOLD = 12;
/** Breathing room kept around the mark, as a fraction of its longest edge. */
const PAD_FRACTION = 0.04;

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const env = Object.fromEntries(
  readFileSync(join(ROOT, '.env.local'), 'utf8')
    .split('\n')
    .filter((l) => l && !l.startsWith('#') && l.includes('='))
    .map((l) => {
      const i = l.indexOf('=');
      return [l.slice(0, i).trim(), l.slice(i + 1).trim()];
    })
);
const SB = env.NEXT_PUBLIC_SUPABASE_URL;
const KEY = env.SUPABASE_SERVICE_ROLE_KEY;
if (!SB || !KEY) throw new Error('Missing SUPABASE creds in .env.local');

const LIVE = process.argv.includes('--live');
/** Upload the cleaned files but repoint nothing, so they can be previewed first. */
const UPLOAD_ONLY = process.argv.includes('--upload-only');
const previewIdx = process.argv.indexOf('--preview');
const PREVIEW_DIR = previewIdx > -1 ? process.argv[previewIdx + 1] : null;
if (PREVIEW_DIR) mkdirSync(PREVIEW_DIR, { recursive: true });

const H = { apikey: KEY, Authorization: `Bearer ${KEY}` };
const BUCKET = 'activity-images';
const PUBLIC_PREFIX = `${SB}/storage/v1/object/public/${BUCKET}/`;

const norm = (s) => (s || '').trim().toLowerCase();
const leaveSet = new Set(LEAVE_ALONE.map(norm));
for (const t of TARGETS) {
  if (leaveSet.has(norm(t.business))) throw new Error(`"${t.business}" is in both TARGETS and LEAVE_ALONE`);
}

async function rest(path, opts = {}) {
  const r = await fetch(`${SB}/rest/v1/${path}`, {
    ...opts,
    headers: { ...H, 'Content-Type': 'application/json', ...(opts.headers || {}) },
  });
  const text = await r.text();
  const body = text ? JSON.parse(text) : null;
  if (!r.ok) throw new Error(`${r.status} ${path}: ${JSON.stringify(body).slice(0, 300)}`);
  return body;
}

/** Margin colour = the top-left pixel. Returns [r,g,b,a]. */
async function cornerColour(buf) {
  const px = await sharp(buf).ensureAlpha().extract({ left: 0, top: 0, width: 1, height: 1 }).raw().toBuffer();
  return [px[0], px[1], px[2], px[3]];
}

/**
 * Turn the white background (including white inside letters) into transparency
 * for a single-colour logo on white. Each pixel is P = a*F + (1-a)*white, so
 * alpha = (255-P)/(255-F) and the colour becomes F: edges stay smooth, no halo.
 * Only valid for one-colour artwork, so it measures how many pixels do not fit
 * that model and refuses past a small fraction rather than mangling a logo.
 */
async function whiteToTransparent(buf, corner) {
  if (corner[3] === 0) throw new Error('corner is already transparent, nothing to do');
  if (corner[0] < 240 || corner[1] < 240 || corner[2] < 240) throw new Error('background is not white, refusing');
  const { data, info } = await sharp(buf).rotate().ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const { width: w, height: h } = info;
  // Foreground colour F = most common clearly-non-white colour (16 levels/channel).
  const counts = new Map();
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] < 255) continue;
    if (255 * 3 - (data[i] + data[i + 1] + data[i + 2]) < 150) continue;
    const k = `${data[i] >> 4},${data[i + 1] >> 4},${data[i + 2] >> 4}`;
    counts.set(k, (counts.get(k) || 0) + 1);
  }
  const top = [...counts.entries()].sort((x, y) => y[1] - x[1])[0];
  if (!top) throw new Error('no foreground colour found');
  const [kr, kg, kb] = top[0].split(',').map(Number);
  // Refine F as the mean of pixels in that bucket.
  let sr = 0, sg = 0, sb = 0, n = 0;
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] < 255 || data[i] >> 4 !== kr || data[i + 1] >> 4 !== kg || data[i + 2] >> 4 !== kb) continue;
    sr += data[i]; sg += data[i + 1]; sb += data[i + 2]; n++;
  }
  const F = [sr / n, sg / n, sb / n];
  const ch = F.indexOf(Math.min(...F)); // channel furthest from white = best signal
  const span = 255 - F[ch];
  let off = 0;
  for (let i = 0; i < data.length; i += 4) {
    const a = Math.min(1, Math.max(0, (255 - data[i + ch]) / span));
    // Check the other two channels agree with the one-colour model.
    for (let c = 0; c < 3; c++) {
      const expect = 255 - a * (255 - F[c]);
      if (Math.abs(expect - data[i + c]) > 40) { off++; break; }
    }
    data[i] = Math.round(F[0]); data[i + 1] = Math.round(F[1]); data[i + 2] = Math.round(F[2]);
    data[i + 3] = a < 0.03 ? 0 : Math.round(a * 255);
  }
  const offFraction = off / (w * h);
  if (offFraction > 0.02) throw new Error(`${(offFraction * 100).toFixed(1)}% of pixels are not one-colour-on-white; refusing`);
  return { data, w, h, F: F.map(Math.round), offFraction };
}

/**
 * Background-to-alpha for multi-colour artwork on a flat background (The Artground
 * on white, Grounded Spaces on cream). The background colour B is the corner pixel.
 * Per pixel, pick the smallest alpha that lets the colour composite back to the
 * original over B (GIMP "colour to alpha"): per channel the distance from B,
 * normalised by how far that channel can go, alpha = the largest of the three, and
 * colour = B + (p - B) / alpha. B itself becomes fully transparent (including B
 * inside the artwork); mid-tones keep their look over B and blend over any tint.
 * For pure white this is exactly alpha = max(255-p)/255.
 * Refuses an image whose four corners disagree: that is not a flat background.
 */
async function colourToAlpha(buf, corner) {
  if (corner[3] === 0) throw new Error('corner is already transparent, nothing to do');
  const { data, info } = await sharp(buf).rotate().ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const { width: w, height: h } = info;
  const at = (x, y) => (y * w + x) * 4;
  for (const [x, y] of [[w - 1, 0], [0, h - 1], [w - 1, h - 1]]) {
    const i = at(x, y);
    const d = Math.abs(data[i] - corner[0]) + Math.abs(data[i + 1] - corner[1]) + Math.abs(data[i + 2] - corner[2]);
    if (d > 30) throw new Error('corners disagree, background is not flat; refusing');
  }
  const B = [data[0], data[1], data[2]];
  let cleared = 0;
  for (let i = 0; i < data.length; i += 4) {
    let a = 0;
    for (let c = 0; c < 3; c++) {
      const p = data[i + c];
      const room = p < B[c] ? B[c] : 255 - B[c];
      const t = room > 0 ? Math.abs(p - B[c]) / room : 0;
      if (t > a) a = t;
    }
    // JPEG noise: treat near-background as background.
    if (a < 0.06) { data[i + 3] = 0; cleared++; continue; }
    for (let c = 0; c < 3; c++) {
      data[i + c] = Math.round(Math.min(255, Math.max(0, B[c] + (data[i + c] - B[c]) / a)));
    }
    data[i + 3] = Math.round(a * 255);
  }
  return { data, w, h, clearedFraction: cleared / (w * h), B };
}

/** Bounding box of pixels with alpha above a small floor. */
function alphaBounds(data, w, h) {
  let minX = w, minY = h, maxX = -1, maxY = -1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (data[(y * w + x) * 4 + 3] > 8) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < 0) throw new Error('image is entirely transparent after cleaning');
  return { left: minX, top: minY, width: maxX - minX + 1, height: maxY - minY + 1 };
}

async function clean(buf, op) {
  const meta = await sharp(buf).metadata();
  const corner = await cornerColour(buf);
  let cropped, pad, background, note = '';

  if (op === 'transparent' || op === 'alpha') {
    if (corner[3] === 0) throw new Error('corner is already transparent, nothing to do');
    let data, w, h;
    if (op === 'alpha') {
      const r = await colourToAlpha(buf, corner);
      ({ data, w, h } = r);
      note = `background rgb(${r.B.join(',')}) to alpha, ${(r.clearedFraction * 100).toFixed(0)}% of pixels now transparent`;
    } else {
      const r = await whiteToTransparent(buf, corner);
      ({ data, w, h } = r);
      note = `one-colour logo rgb(${r.F.join(',')}), ${(r.offFraction * 100).toFixed(2)}% pixels off-model`;
    }
    const box = alphaBounds(data, w, h);
    cropped = await sharp(data, { raw: { width: w, height: h, channels: 4 } }).extract(box).png().toBuffer();
    pad = Math.round(Math.max(box.width, box.height) * PAD_FRACTION);
    background = { r: 0, g: 0, b: 0, alpha: 0 };
    var after = `${box.width + 2 * pad}x${box.height + 2 * pad}`;
  } else {
    const { data, info } = await sharp(buf)
      .rotate()
      .trim({ background: { r: corner[0], g: corner[1], b: corner[2], alpha: corner[3] / 255 }, threshold: TRIM_THRESHOLD })
      .toBuffer({ resolveWithObject: true });
    if (info.width < 8 || info.height < 8) throw new Error(`trim left ${info.width}x${info.height}, refusing`);
    cropped = data;
    pad = Math.round(Math.max(info.width, info.height) * PAD_FRACTION);
    background = { r: corner[0], g: corner[1], b: corner[2], alpha: corner[3] / 255 };
    var after = `${info.width + 2 * pad}x${info.height + 2 * pad}`;
  }

  const out = await sharp(cropped)
    .extend({ top: pad, bottom: pad, left: pad, right: pad, background })
    .webp({ lossless: true })
    .toBuffer();
  return { out, before: `${meta.width}x${meta.height}`, after, note };
}

const slug = (s) => s.replace(/[^a-z0-9]+/gi, '_');
const cache = new Map(); // original url -> { newUrl, ... } so a shared image is processed once

async function cleanUrl(url, op, label) {
  if (cache.has(url)) return cache.get(url);
  const suffix = op === 'alpha' ? '.alpha.webp' : '.clean.webp';
  if (url.endsWith(suffix)) { console.log(`SKIP   ${label}: already cleaned`); return null; }
  // 'alpha' is redone from the untouched original, not from an earlier trimmed copy.
  let srcUrl = url;
  if (op === 'alpha' && url.endsWith('.clean.webp')) {
    const base = url.replace(/\.clean\.webp$/, '');
    srcUrl = null;
    for (const ext of ['.jpg', '.jpeg', '.png']) {
      if ((await fetch(base + ext, { method: 'HEAD' })).ok) { srcUrl = base + ext; break; }
    }
    if (!srcUrl) throw new Error(`original for ${url} not found`);
  }
  if (!url.startsWith(PUBLIC_PREFIX)) { console.log(`SKIP   ${label}: not in our storage (${url})`); return null; }
  const res = await fetch(srcUrl);
  if (!res.ok) throw new Error(`GET ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  const { out, before, after, note } = await clean(buf, op);
  const path = decodeURIComponent(srcUrl.slice(PUBLIC_PREFIX.length));
  const newPath = path.replace(/\.[^./]+$/, '') + suffix;
  const newUrl = PUBLIC_PREFIX + newPath.split('/').map(encodeURIComponent).join('/');
  console.log(`${op.toUpperCase().padEnd(6)} ${label}: ${before} -> ${after}${note ? ` (${note})` : ''}`);
  console.log(`         ${path}\n      -> ${newPath}`);
  if (PREVIEW_DIR) {
    const name = slug(`${label}_${path.split('/').pop()}`);
    // flatten onto magenta so any remaining/new transparency is obvious
    writeFileSync(join(PREVIEW_DIR, `${name}.before.png`), await sharp(buf).flatten({ background: '#ff00ff' }).png().toBuffer());
    writeFileSync(join(PREVIEW_DIR, `${name}.after.png`), await sharp(out).flatten({ background: '#ff00ff' }).png().toBuffer());
    writeFileSync(join(PREVIEW_DIR, `${name}.after.alpha.png`), await sharp(out).png().toBuffer());
  }
  if (LIVE || UPLOAD_ONLY) {
    const up = await fetch(`${SB}/storage/v1/object/${BUCKET}/${newPath.split('/').map(encodeURIComponent).join('/')}`, {
      method: 'POST',
      headers: { ...H, 'Content-Type': 'image/webp', 'x-upsert': 'true', 'cache-control': 'max-age=31536000' },
      body: out,
    });
    if (!up.ok) throw new Error(`upload ${up.status} ${await up.text()}`);
  }
  cache.set(url, newUrl);
  return newUrl;
}

console.log(LIVE ? 'LIVE run' : UPLOAD_ONLY ? 'UPLOAD ONLY (new files uploaded, no DB writes)' : 'DRY RUN (no uploads, no DB writes) — pass --live to apply');
console.log(`target: ${SB}\n`);

const providers = await rest('providers?select=id,business_name,logo_url&limit=100000');
const byName = new Map();
for (const p of providers) {
  const k = norm(p.business_name);
  if (!byName.has(k)) byName.set(k, []);
  byName.get(k).push(p);
}
for (const n of leaveSet) console.log(`LEAVE ALONE  ${n}: ${(byName.get(n) || []).length} provider row(s), untouched`);
console.log('');

let changed = 0;
for (const t of TARGETS) {
  const found = byName.get(norm(t.business)) || [];
  if (found.length === 0) console.warn(`NOT FOUND ${t.business}: no provider with that business_name`);
  for (const p of found) {
    try {
      if (t.where === 'logo_url') {
        if (!p.logo_url) { console.log(`SKIP   ${p.business_name}: no logo_url`); continue; }
        const newUrl = await cleanUrl(p.logo_url, t.op, p.business_name);
        if (!newUrl) continue;
        if (LIVE) await rest(`providers?id=eq.${p.id}`, { method: 'PATCH', body: JSON.stringify({ logo_url: newUrl }), headers: { Prefer: 'return=minimal' } });
        changed++;
      } else {
        const acts = await rest(`activities?select=id,title,image_urls,cover_image_url&provider_id=eq.${p.id}`);
        for (const a of acts) {
          const urls = a.image_urls || [];
          const patch = {};
          const next = [];
          let hit = false;
          for (const u of urls) {
            if (!t.match.test(u)) { next.push(u); continue; }
            const nu = await cleanUrl(u, t.op, `${p.business_name} / ${a.title}`);
            next.push(nu || u);
            if (nu) hit = true;
          }
          if (hit) patch.image_urls = next;
          if (a.cover_image_url && cache.get(a.cover_image_url)) patch.cover_image_url = cache.get(a.cover_image_url);
          if (Object.keys(patch).length) {
            console.log(`         repoint activity "${a.title}": ${Object.keys(patch).join(', ')}`);
            if (LIVE) await rest(`activities?id=eq.${a.id}`, { method: 'PATCH', body: JSON.stringify(patch), headers: { Prefer: 'return=minimal' } });
            changed++;
          }
        }
      }
    } catch (e) {
      console.warn(`FAILED ${p.business_name}: ${e.message}`);
    }
  }
}
console.log(`\n${LIVE ? 'updated' : 'would update'} ${changed} row(s)`);
