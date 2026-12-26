import type { LocalModelPackage } from '@kator/contracts';
import type { DownloadSource } from '../model-download.js';

/** The optional browser that draws generated clips (ADR-GC-01). Never started without its sandbox. */
export const CLIP_BROWSER_ID = 'clip-browser';

/** Re-pin with scripts/pin-clip-browser.mjs, never below 156.0.8078.70. */
export const CLIP_BROWSER_VERSION = '159.0.8154.112';

type Pin = readonly [
  name: string,
  bytes: number,
  sha256: string,
  start: number,
  compressedBytes: number,
];
/** The files Kator needs of each published archive. Translations and hyphenation are left out. */
const ARCHIVES: Readonly<
  Record<'linux64' | 'win64', { readonly archiveBytes: number; readonly files: readonly Pin[] }>
> = {
  linux64: {
    archiveBytes: 131970436,
    files: [
      [
        'chrome-headless-shell',
        216292688,
        'a8b58fe0879807d121e7e969032a896f890492a4a2ca125918cee67bff6665f9',
        401955,
        101420781,
      ],
      [
        'libEGL.so',
        235912,
        'c8297f82dd5d33a86f0a2dd780b6d4e9d0b9a65776b4a9cfee73f176d4e8f332',
        113176451,
        99284,
      ],
      [
        'libGLESv2.so',
        235912,
        '04dcb384c1dd066c61cc37f39842d11109ebf2b320d955cbbe1a77325435f60f',
        113275835,
        99290,
      ],
      [
        'libvk_swiftshader.so',
        4582616,
        '06a23d4e3abf6cc5c56f9508dfdd4fadb2ea678a03939ae04659ef01548e9c1d',
        113375233,
        1978721,
      ],
      [
        'libvulkan.so.1',
        618728,
        'c3860c382c28337175ea13f69fd7a5c94afbe836ea2ad5cfc9ef92d2f3aed7f0',
        115354056,
        259674,
      ],
      [
        'vk_swiftshader_icd.json',
        107,
        'c9eef28b6b984fec220ef0abfecc40b502d46946706e47bfe97707027cb818bd',
        131935536,
        89,
      ],
      [
        'headless_lib_data.pak',
        695165,
        'db03742f8ce27f1cfb705f8ea5bcef94009cee48804770211c19ed67e0866228',
        101826062,
        681368,
      ],
      [
        'headless_lib_strings.pak',
        4845541,
        '66998622d3c0d44067c9df34569c29bbccc84d2738cfa3ea1f324ba71dcf5c8f',
        102507542,
        4687050,
      ],
      [
        'icudtl.dat',
        10686384,
        'eccdb4c815b98d90dba72c85f156ca3ced5a2625923655f50d8702217951d15c',
        108326739,
        4849615,
      ],
      [
        'v8_context_snapshot.bin',
        714024,
        'e14ddd874ac90b2d33fbddf96152099152b9a29e85971db0dbe641c4863bcc61',
        131709674,
        225751,
      ],
      ['ABOUT', 248, '34d078ce3003087a8374e7c6156fda374769b8047d6ddaf419d66414aa48edfb', 93, 170],
      [
        'LICENSE.headless_shell',
        2292265,
        'd0bfa47bb631dadcf3b3003aefdc173685636f23899c369c918ee39d9821b53d',
        373,
        401473,
      ],
    ],
  },
  win64: {
    archiveBytes: 130120919,
    files: [
      [
        'chrome-headless-shell.exe',
        226579456,
        '3447dd83b710b350a045daa0590ad126d1923840b6907d3e19b4965982e20c41',
        221227,
        104062801,
      ],
      [
        'libEGL.dll',
        466432,
        '33c70fbe263180257710d306e2b3938c544d75f8b99c7c71489a2135e2d39595',
        115317903,
        213637,
      ],
      [
        'libGLESv2.dll',
        466432,
        'd80458c5c215ab06ed0d80d88ed0b6f119eabbde4d41fbbce82f16ae10068be1',
        115531611,
        213629,
      ],
      [
        'vk_swiftshader.dll',
        5595136,
        'ba62d427c8c2bcb9e77b08d0f4b10f30ae583d696e61b5d85d521b9f9d3d8700',
        127461436,
        2240237,
      ],
      [
        'vulkan-1.dll',
        940544,
        'ae690b860c37dffd6f8349c69f2dc4126a014967768d5c7122c53d29eb068c88',
        129701913,
        391409,
      ],
      [
        'vk_swiftshader_icd.json',
        106,
        '32d83ff113fef532a9f97e0d2831f8656628ab1c99e9060f0332b1532839afd9',
        129701754,
        89,
      ],
      [
        'headless_lib_data.pak',
        696109,
        '94f3a46f82b23b646f0db90abdc452aa720d1b20c99282aa78f9b21d5e348358',
        104286862,
        682439,
      ],
      [
        'headless_lib_strings.pak',
        4847908,
        '8b31fdf790d9f70b6ca3568ab7247040a322312b6a941cccd97ef45fdc37c1f0',
        104969383,
        4677097,
      ],
      [
        'icudtl.dat',
        10686384,
        'eccdb4c815b98d90dba72c85f156ca3ced5a2625923655f50d8702217951d15c',
        110753507,
        4564328,
      ],
      [
        'v8_context_snapshot.bin',
        714024,
        '5b492c71dffdd54753f800dac948bf0833ad41940809d03ac569268576e350de',
        127261668,
        199692,
      ],
      ['ABOUT', 257, '122b32f3ee3f1e8d65c774f5257fc6cc2127b666148ced0ce2efa3ea57e1d93c', 63, 172],
      [
        'LICENSE.headless_shell',
        2379222,
        '2fb12745d3545346db8cc66adad16ddcbe122a23faa52d8199e6f5b03b813916',
        315,
        220829,
      ],
    ],
  },
};

function clipPlatform(platform: NodeJS.Platform, arch: string): keyof typeof ARCHIVES | null {
  if (arch !== 'x64') return null;
  return platform === 'win32' ? 'win64' : platform === 'linux' ? 'linux64' : null;
}

export const clipBrowserBinary = (platform: NodeJS.Platform = process.platform) =>
  platform === 'win32' ? 'chrome-headless-shell.exe' : 'chrome-headless-shell';

/** The package for this computer, or null where Kator has no browser to offer. */
export function clipBrowserPackage(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): LocalModelPackage | null {
  const key = clipPlatform(platform, arch);
  if (!key) return null;
  const { files } = ARCHIVES[key];
  return {
    id: CLIP_BROWSER_ID,
    capability: 'Generated clips',
    model: `Chrome Headless Shell ${CLIP_BROWSER_VERSION}`,
    runtime: 'Chrome sandbox, offline',
    description: 'Draw clips that an agent writes.',
    artifacts: files.map(([relativePath, bytes, sha256]) => ({ relativePath, bytes, sha256 })),
    totalBytes: files.reduce((sum, file) => sum + file[1], 0),
    downloadBytes: files.reduce((sum, file) => sum + file[4], 0),
    license: 'Google Chrome Terms of Service',
    licenseNote: 'Downloaded from Google. Kator does not distribute it.',
    distribution: 'cleared',
    acceptance: 'accepted',
    installable: true,
  };
}

export function clipBrowserSources(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): Readonly<Record<string, DownloadSource>> {
  const key = clipPlatform(platform, arch);
  if (!key) return {};
  const { archiveBytes, files } = ARCHIVES[key];
  const archive = `https://storage.googleapis.com/chrome-for-testing-public/${CLIP_BROWSER_VERSION}/${key}/chrome-headless-shell-${key}.zip`;
  return Object.fromEntries(
    files.map(([name, , , start, compressedBytes]) => [
      name,
      { archive, archiveBytes, start, compressedBytes },
    ]),
  );
}
