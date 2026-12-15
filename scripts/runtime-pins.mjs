/**
 * Pinned runtime tool archives for the experimental Windows x64 desktop runtime (ADR-D01).
 * Checksums were read from the official release metadata on 2026-12-16. Update this file with
 * reviewed pins only; downloaded archives are verified before extraction and are never committed.
 */
export const RUNTIME_TARGETS = {
  'win32-x64': {
    node: {
      version: '22.23.2',
      archiveName: 'node-v22.23.2-win-x64.zip',
      url: 'https://nodejs.org/dist/v22.23.2/node-v22.23.2-win-x64.zip',
      sha256: '1177b4137ba5adaa56354ae40f1080c7450e8ae09cecb47da459d1c52ac99f97',
    },
    git: {
      version: '2.56.1.2',
      archiveName: 'MinGit-2.56.1.2-64-bit.zip',
      url: 'https://github.com/git-for-windows/git/releases/download/v2.56.1.windows.2/MinGit-2.56.1.2-64-bit.zip',
      sha256: 'e9a9cad9be796c049d2bf709aadb728d85615011675b8e0c67548bda66f30d28',
    },
    ffmpeg: {
      version: '9.1-36-g6a99270c64',
      archiveName: 'ffmpeg-n9.1-36-g6a99270c64-win64-gpl-shared-9.1.zip',
      url: 'https://github.com/FFmpeg-Builds/FFmpeg-Builds/releases/download/autobuild-2026-12-15-12-47/ffmpeg-n9.1-36-g6a99270c64-win64-gpl-shared-9.1.zip',
      sha256: '171a3a20c782dcb47131bd6c3b09398bae2ca4bbed8bc8a68bab425ea197869c',
    },
  },
};
