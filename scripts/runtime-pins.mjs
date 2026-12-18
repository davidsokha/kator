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
    onnxruntime: {
      version: '1.32.0',
      archiveName: 'onnxruntime-win-x64-1.32.0.zip',
      url: 'https://github.com/microsoft/onnxruntime/releases/download/v1.32.0/onnxruntime-win-x64-1.32.0.zip',
      sha256: 'aaa1d04fcf86bd31e84b90bc0cbde80e632bd0720dcc5d8ba05c4fe45c09d127',
    },
    sherpaOnnx: {
      version: '2.0.4',
      archiveName: 'sherpa-onnx-v2.0.4-win-x64-shared-MT-Release-no-tts-lib.tar.bz2',
      url: 'https://github.com/k2-fsa/sherpa-onnx/releases/download/v2.0.4/sherpa-onnx-v2.0.4-win-x64-shared-MT-Release-no-tts-lib.tar.bz2',
      sha256: 'cb82aa455d4058ab68b64ba0db79f35aabc407c93b679608116555ea1b6a18ae',
    },
    ocrWorker: {
      version: '0.1.0',
      crateDir: 'tools/benchmarks/ocr/ppocrv6-rs',
      toolchain: '1.100.0',
      binaryName: 'kator-ppocrv6-worker.exe',
    },
    speechWorker: {
      version: '0.1.0',
      crateDir: 'tools/benchmarks/speech/kator-speech-rs',
      toolchain: '1.100.0',
      binaryName: 'kator-speech-worker.exe',
    },
    voxpocketRuntime: {
      // 0.2.0: portable CPU rebuild by scripts/build-voxpocket-runtime.mjs (AVX2 baseline instead
      // of the research machine's native CPU flags and SM86-only CUDA build).
      version: '0.2.0-e5b8953',
      upstreamRepo: 'https://github.com/bluryar/VoxCPM.cpp',
      upstreamCommit: 'e5b89534e379c79b923c9969b79c3858d140bedb',
      patchRelativePath: 'tools/benchmarks/voxpocket/windows.patch',
      // Same as docs/research/voxpocket-khmer/model-manifest.json runtime.patch.sha256.
      patchSha256: 'ebc6cdd35aae9e79b6ec8c769ee3b3fd588510734ae55c828a17ff768be57dea',
      binaryName: 'voxcpm_tts.exe',
      // Upstream fetches this without a hash; we download it, verify it and hand CMake the copy.
      // Digest from the research manifest's runtime.json_tarball.
      jsonTarball: {
        archiveName: 'nlohmann-json-v3.11.3.tar.xz',
        url: 'https://github.com/nlohmann/json/releases/download/v3.11.3/json.tar.xz',
        sha256: 'd6c65aca6b1ed68e7a182f4757257b107ae403032760ed6ef121c9d55e81757d',
      },
      // Build tools at the versions the research recorded; digests from Kitware's SHA-256 file
      // and GitHub's release asset digest.
      buildTools: {
        cmake: {
          version: '3.31.10',
          archiveName: 'cmake-3.31.10-windows-x86_64.zip',
          url: 'https://github.com/Kitware/CMake/releases/download/v3.31.10/cmake-3.31.10-windows-x86_64.zip',
          sha256: '13d1a463d7130df5339baedd63d8ae990aaf385062b2f42f372796143ae94086',
        },
        ninja: {
          version: '1.13.2',
          archiveName: 'ninja-1.13.2-win.zip',
          url: 'https://github.com/ninja-build/ninja/releases/download/v1.13.2/ninja-win.zip',
          sha256: '07fc8261b42b20e71d1720b39068c2e14ffcee6396b76fb7a795fb460b78dc65',
        },
      },
      licenseFiles: [
        ['tools/benchmarks/voxpocket/LICENSE.Apache-2.0', 'VOXPOCKET-LICENSE.Apache-2.0'],
        ['tools/benchmarks/voxpocket/NOTICE', 'VOXPOCKET-NOTICE'],
      ],
    },
    providerSandbox: {
      version: '0.1.0',
      crateDir: 'tools/windows-provider-sandbox',
      toolchain: '1.100.0',
      binaryName: 'kator-provider-sandbox.exe',
    },
  },
};
