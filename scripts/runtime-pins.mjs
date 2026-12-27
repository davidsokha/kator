/**
 * Pinned runtime tool archives for the experimental Windows x64 desktop runtime (ADR-D01).
 * Checksums were read from the official release metadata on 2026-12-16;
 * Node.js and FFmpeg were updated on 2026-12-21. Update this file with
 * reviewed pins only; downloaded archives are verified before extraction and are never committed.
 */
export const RUNTIME_TARGETS = {
  'win32-x64': {
    node: {
      version: '22.24.0',
      archiveName: 'node-v22.24.0-win-x64.zip',
      url: 'https://nodejs.org/dist/v22.24.0/node-v22.24.0-win-x64.zip',
      sha256: '4263b6f719b291ceec663d4416100e745429f3981e76eb97d362409e635e3366',
    },
    git: {
      version: '2.56.1.2',
      archiveName: 'MinGit-2.56.1.2-64-bit.zip',
      url: 'https://github.com/git-for-windows/git/releases/download/v2.56.1.windows.2/MinGit-2.56.1.2-64-bit.zip',
      sha256: 'e9a9cad9be796c049d2bf709aadb728d85615011675b8e0c67548bda66f30d28',
    },
    ffmpeg: {
      // FFmpeg-Builds deletes daily builds after about two weeks and keeps only month-end ones.
      // Move this pin to the next month-end build once it exists, or the download stops working.
      version: '9.1-55-g7b14643730',
      archiveName: 'ffmpeg-n9.1-55-g7b14643730-win64-gpl-shared-9.1.zip',
      url: 'https://github.com/FFmpeg-Builds/FFmpeg-Builds/releases/download/autobuild-2026-12-20-12-53/ffmpeg-n9.1-55-g7b14643730-win64-gpl-shared-9.1.zip',
      sha256: '3a24035f2498b7d63214c87873420d7d221f1139d2a0e0a317351f8b22c63cbf',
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
    separationWorker: {
      version: '0.1.0',
      crateDir: 'tools/benchmarks/separation/htdemucs-rs',
      toolchain: '1.100.0',
      binaryName: 'kator-htdemucs-worker.exe',
    },
    kramaWorker: {
      // Native Krama Khmer ASR (Silero VAD + Krama INT8 CTC); loads the shared ONNX Runtime.
      version: '0.1.0',
      crateDir: 'tools/benchmarks/khmer-asr/krama-rs',
      toolchain: '1.100.0',
      binaryName: 'kator-krama-worker.exe',
    },
    voxpocketRuntime: {
      // 0.2.0: portable CPU rebuild by scripts/build-voxpocket-runtime.mjs (AVX2 baseline instead
      // of the research machine's native CPU flags and SM86-only CUDA build).
      version: '0.3.2-e5b8953',
      upstreamRepo: 'https://github.com/bluryar/VoxCPM.cpp',
      upstreamCommit: 'e5b89534e379c79b923c9969b79c3858d140bedb',
      patchRelativePath: 'scripts/voxpocket-worker.patch',
      // Windows compatibility plus private persistent pipe protocol, request reset, and prompt AudioVAE cache.
      patchSha256: '36667ac0d70123e72b4313ddafc3db20ce3b7431138fe9fa930647b30f1fb34c',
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
    whisperRuntime: {
      // whisper.cpp release b5907, the version the ASR research measured, built by
      // scripts/build-whisper-runtime.mjs as a portable CPU build and a Vulkan build
      // (docs/research/gpu-backends/). The Vulkan build loads the GPU driver's vulkan-1.dll at
      // run time; no Vulkan loader or GPU library is bundled.
      version: '0.1.0-b5907',
      upstreamRepo: 'https://github.com/ggml-org/whisper.cpp',
      upstreamTag: 'b5907',
      upstreamCommit: '5eaee0cc9024eb9e9a99469199920c8b7f5cb9ec',
      binaryName: 'whisper-cli.exe',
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
      // Build-time only (shader compiler, headers, import library); none of these files ship.
      // conda-forge packages, digests from the channel's repodata as recorded by the research
      // environment. shaderc 2026.x cannot compile this ggml's Vulkan shaders; 2025.5 can.
      vulkanBuildTools: [
        {
          name: 'shaderc',
          version: '2025.5',
          license: 'Apache-2.0',
          archiveName: 'shaderc-2025.5-h8fa7867_1.conda',
          url: 'https://conda.anaconda.org/conda-forge/win-64/shaderc-2025.5-h8fa7867_1.conda',
          sha256: 'b2f6e199df47ca314294ad393818d6b499fd544703abcede0f19007b8f8f10e4',
        },
        {
          name: 'glslang',
          version: '16.7.0',
          license: 'BSD-3-Clause',
          archiveName: 'glslang-16.7.0-h5b93b02_0.conda',
          url: 'https://conda.anaconda.org/conda-forge/win-64/glslang-16.7.0-h5b93b02_0.conda',
          sha256: '5be8a5af521957839c0fac2b9c2382d64ea6b8ff92935a29065d97b74b35a503',
        },
        {
          name: 'spirv-tools',
          version: '2026.5',
          license: 'Apache-2.0',
          archiveName: 'spirv-tools-2026.5-ha52be66_0.conda',
          url: 'https://conda.anaconda.org/conda-forge/win-64/spirv-tools-2026.5-ha52be66_0.conda',
          sha256: '720b222d90cb8948ad4a3820b31245995881b50e3949ae38c05e47486b32f14a',
        },
        {
          name: 'spirv-headers',
          version: '1.4.370.0',
          license: 'BSD-3-Clause',
          archiveName: 'spirv-headers-1.4.370.0-hebfdc57_0.conda',
          url: 'https://conda.anaconda.org/conda-forge/noarch/spirv-headers-1.4.370.0-hebfdc57_0.conda',
          sha256: '5b12b95f0dc6c1654f5104d62e10c7401d28f00a5d0ccd8694df7473930449c8',
        },
        {
          name: 'libvulkan-headers',
          version: '1.4.370.0',
          license: 'Apache-2.0 OR MIT',
          archiveName: 'libvulkan-headers-1.4.370.0-h18f690b_0.conda',
          url: 'https://conda.anaconda.org/conda-forge/win-64/libvulkan-headers-1.4.370.0-h18f690b_0.conda',
          sha256: '4ebc6adfe2b00c611128b06569e4414e1ef97da3e9eb79d80d02916029b787ce',
        },
        {
          name: 'libvulkan-loader',
          version: '1.4.370.0',
          license: 'Apache-2.0',
          archiveName: 'libvulkan-loader-1.4.370.0-h18f690b_0.conda',
          url: 'https://conda.anaconda.org/conda-forge/win-64/libvulkan-loader-1.4.370.0-h18f690b_0.conda',
          sha256: '503da8e6434bdc0a421fef40a343cf776ad53713089a4d3c9f95a875730ce9bf',
        },
      ],
    },
    crispasrRuntime: {
      // CrispASR v0.8.61 (MIT) C++/ggml runtime for Cohere Transcribe 2 Nano Q8_0 (cohere_v2)
      // with native 10 ms word/character timestamps on CPU and Vulkan.
      version: '0.8.61',
      upstreamRepo: 'https://github.com/CrispStrobe/CrispASR',
      upstreamTag: 'v0.8.61',
      license: 'MIT',
      binaryName: 'crispasr.exe',
      cpu: {
        archiveName: 'crispasr-windows-x86_64-cpu.zip',
        url: 'https://github.com/CrispStrobe/CrispASR/releases/download/v0.8.61/crispasr-windows-x86_64-cpu.zip',
        sha256: '35dcb2920a5b0f8f2f9c4f70245baa3ba02b3ad67658e6415273898bb9ae7dee',
      },
      vulkan: {
        archiveName: 'crispasr-windows-x86_64-vulkan.zip',
        url: 'https://github.com/CrispStrobe/CrispASR/releases/download/v0.8.61/crispasr-windows-x86_64-vulkan.zip',
        sha256: '528de6bcf1c98691a7c6900ab2599c194725b62613b77429ea534b43b70a8071',
      },
    },
    providerSandbox: {
      version: '0.1.0',
      crateDir: 'tools/windows-provider-sandbox',
      toolchain: '1.100.0',
      binaryName: 'kator-provider-sandbox.exe',
    },
  },
};
