#!/usr/bin/env node
// Prints the pins of apps/server/src/clips/clip-browser.ts for downloaded chrome-headless-shell zips.
// Usage: node scripts/pin-clip-browser.mjs <linux64|win64> <chrome-headless-shell-*.zip>
// Zips are listed at
// https://googlechromelabs.github.io/chrome-for-testing/known-good-versions-with-downloads.json
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { inflateRawSync } from 'node:zlib';

const FILES = {
  linux64: [
    'chrome-headless-shell',
    'libEGL.so',
    'libGLESv2.so',
    'libvk_swiftshader.so',
    'libvulkan.so.1',
  ],
  win64: [
    'chrome-headless-shell.exe',
    'libEGL.dll',
    'libGLESv2.dll',
    'vk_swiftshader.dll',
    'vulkan-1.dll',
  ],
};
const SHARED = [
  'vk_swiftshader_icd.json',
  'headless_lib_data.pak',
  'headless_lib_strings.pak',
  'icudtl.dat',
  'v8_context_snapshot.bin',
  'ABOUT',
  'LICENSE.headless_shell',
];

const [platform, file] = process.argv.slice(2);
if (!FILES[platform] || !file) {
  console.error('usage: pin-clip-browser.mjs <linux64|win64> <zip>');
  process.exit(2);
}
const zip = fs.readFileSync(file);
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

const end = zip.lastIndexOf(Buffer.from('PK\x05\x06', 'latin1'));
let at = zip.readUInt32LE(end + 16);
const entries = new Map();
for (let left = zip.readUInt16LE(end + 10); left > 0; left -= 1) {
  if (zip.readUInt32LE(at) !== 0x02014b50) throw new Error('Not a plain zip archive');
  const nameLength = zip.readUInt16LE(at + 28);
  const local = zip.readUInt32LE(at + 42);
  entries.set(zip.toString('utf8', at + 46, at + 46 + nameLength), {
    method: zip.readUInt16LE(at + 10),
    compressedBytes: zip.readUInt32LE(at + 20),
    bytes: zip.readUInt32LE(at + 24),
    start: local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28),
  });
  at += 46 + nameLength + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
}

const files = [...FILES[platform], ...SHARED].map((name) => {
  const entry = entries.get(`chrome-headless-shell-${platform}/${name}`);
  if (!entry || entry.method !== 8) throw new Error(`${name} is missing or not deflated`);
  const { start, compressedBytes, bytes } = entry;
  const content = inflateRawSync(zip.subarray(start, start + compressedBytes));
  if (content.length !== bytes) throw new Error(`${name} has an unexpected size`);
  return { name, bytes, sha256: sha256(content), start, compressedBytes };
});
console.log(
  JSON.stringify({ archiveBytes: zip.length, archiveSha256: sha256(zip), files }, null, 2),
);
