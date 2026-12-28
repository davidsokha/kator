export const LOCAL_MODEL_IDS = [
  'pp-ocrv6-small',
  'cohere-transcribe-2-nano',
  'whisper-large-v3-turbo',
  'pyannote-campplus',
  'htdemucs',
  'voxpocket-v6.3',
  'voxcpm2',
  'voxpocket-cuda',
  'kokoro-82m',
  'kokoro-voices-en',
  'krama-km',
  'clip-browser',
] as const;

export type LocalModelId = (typeof LOCAL_MODEL_IDS)[number];

export interface LocalModelArtifact {
  readonly relativePath: string;
  readonly bytes: number;
  readonly sha256: string;
}

export interface LocalModelPackage {
  readonly id: LocalModelId;
  readonly capability: string;
  readonly model: string;
  readonly runtime: string;
  readonly description: string;
  readonly artifacts: readonly LocalModelArtifact[];
  /** Sum of artifact bytes; the space needed when copying a package into the model store. */
  readonly totalBytes: number;
  readonly license: string;
  readonly licenseNote?: string;
  readonly distribution: 'cleared' | 'review-required' | 'unresolved';
  readonly acceptance: 'accepted' | 'pending';
  /** Whether a verified local package may be installed in this build. */
  readonly installable: boolean;
  /** Native worker build this package belongs to; must equal its pin in scripts/runtime-pins.mjs. */
  readonly workerVersion?: string;
  /** Bytes transferred when that differs from totalBytes because part of it is compressed. */
  readonly downloadBytes?: number;
}

/**
 * Frozen inventory from docs/research/ai-stack-architecture.md (model discovery closed 2026-12-15).
 * Artifact byte sizes and SHA-256 digests are the contract; totalBytes sums every required artifact
 * (93,655 bytes above the research summary total, which omits PP-OCR's dictionary file).
 */
export const LOCAL_MODEL_INVENTORY: readonly LocalModelPackage[] = [
  {
    id: 'pp-ocrv6-small',
    capability: 'Subtitle recognition',
    model: 'PP-OCRv6 Small',
    runtime: 'ONNX Runtime (CPU)',
    description: 'Read subtitles burned into a video.',
    artifacts: [
      {
        relativePath: 'v6_small_det/inference.onnx',
        bytes: 9_880_512,
        sha256: 'd73e0058b7a8086bbd57f3d10b8bcd4ff95363f67e06e2762b5e814fe9c9410e',
      },
      {
        relativePath: 'v6_small_rec/inference.onnx',
        bytes: 21_159_378,
        sha256: '5435fd747c9e0efe15a96d0b378d5bd157e9492ed8fd80edf08f30d02fa24634',
      },
      {
        relativePath: 'v6_small_rec/dict.txt',
        bytes: 93_655,
        sha256: '769e7fa79bb297b5f18d8dbd149e364a45bc61f2b3f574e5ea836f0b261c23a6',
      },
    ],
    totalBytes: 31_133_545,
    license: 'Apache-2.0',
    distribution: 'cleared',
    acceptance: 'accepted',
    installable: true,
  },
  {
    id: 'cohere-transcribe-2-nano',
    capability: 'Fast transcription',
    model: 'Cohere Transcribe 2 Nano Q8_0',
    runtime: 'CrispASR (Vulkan or CPU)',
    description: 'Fast 14-language speech transcription with native word timestamps.',
    artifacts: [
      {
        relativePath: 'cohere-transcribe-2-nano-q8_0.gguf',
        bytes: 504_498_240,
        sha256: '190d17c4cc5eb57cea55d4b8dae41ec1c033c6f7e8a7bd1efcd526d0cc4e9037',
      },
    ],
    totalBytes: 504_498_240,
    license: 'Apache-2.0',
    distribution: 'cleared',
    acceptance: 'accepted',
    installable: true,
  },
  {
    id: 'whisper-large-v3-turbo',
    capability: 'Accurate transcription',
    model: 'Whisper Large v3 Turbo Q5_0',
    runtime: 'whisper.cpp (Vulkan or CPU)',
    description: 'Transcribe speech with a larger multilingual model.',
    artifacts: [
      {
        relativePath: 'ggml-large-v3-turbo-q5_0.bin',
        bytes: 574_041_195,
        sha256: '394221709cd5ad1f40c46e6031ca61bce88931e6e088c188294c6d5a55ffa7e2',
      },
    ],
    totalBytes: 574_041_195,
    license: 'MIT',
    distribution: 'cleared',
    acceptance: 'accepted',
    installable: true,
  },
  {
    id: 'pyannote-campplus',
    capability: 'Speaker identification',
    model: 'Pyannote 3 INT8 + 3D-Speaker CAM++',
    runtime: 'sherpa-onnx (CPU)',
    description: 'Group dialogue by anonymous speaker.',
    artifacts: [
      {
        relativePath: 'pyannote-segmentation-3-0/model.int8.onnx',
        bytes: 1_540_506,
        sha256: 'd582f4b4c6b48205de7e0643c57df0df5615a3c176189be3fc461e9d18827b5d',
      },
      {
        relativePath: '3dspeaker_speech_campplus_sv_zh-cn_16k-common.onnx',
        bytes: 28_281_139,
        sha256: 'e6af4d4c444f3dab01d991bb9b7d5af98eb979e329f6c8880a19d5553561ed25',
      },
    ],
    totalBytes: 29_821_645,
    license: 'MIT + Apache-2.0',
    distribution: 'cleared',
    acceptance: 'accepted',
    installable: true,
  },
  {
    id: 'htdemucs',
    capability: 'Dialogue separation',
    model: 'HTDemucs FT Vocals ONNX',
    runtime: 'ONNX Runtime (CUDA / CPU)',
    description: 'Separate dialogue from music and effects.',
    artifacts: [
      {
        relativePath: 'htdemucs_ft_vocals.onnx',
        bytes: 316_446_953,
        sha256: '8c5d5e2da1f27050240bb80236673307ee3b40d4b064066d9350f4d64bfd544d',
      },
    ],
    totalBytes: 316_446_953,
    license: 'MIT',
    distribution: 'cleared',
    acceptance: 'accepted',
    installable: true,
  },
  {
    id: 'voxpocket-v6.3',
    capability: 'Khmer voice',
    model: 'VoxPocket v6.3 Q8_0',
    runtime: 'VoxCPM.cpp',
    description: 'Generate Khmer dialogue speech.',
    artifacts: [
      {
        relativePath: 'voxpocket-v6.3-Q8_0.gguf',
        bytes: 1_031_444_192,
        sha256: '8592cfd0cb43fdd4de38d3e48a6f2865018a74e2ec90f79e0e6083ef7a7bfb70',
      },
    ],
    totalBytes: 1_031_444_192,
    license: 'Apache-2.0',
    licenseNote: 'VoxPocket, Ing Muyleang',
    distribution: 'cleared',
    acceptance: 'pending',
    installable: true,
  },
  {
    id: 'voxcpm2',
    capability: 'Advanced Khmer voice',
    model: 'VoxCPM2 Q8_0',
    runtime: 'VoxCPM.cpp',
    description: 'Generate higher-quality Khmer dialogue speech.',
    artifacts: [
      {
        relativePath: 'voxcpm2-Q8_0.gguf',
        bytes: 2_637_762_784,
        sha256: '20bd0220d9be0240ca7f723baf458e16ce8756c8012a7f19ae8f615d1a36c3e3',
      },
    ],
    totalBytes: 2_637_762_784,
    license: 'Apache-2.0',
    licenseNote: 'OpenBMB · Q8_0 conversion by Kator',
    distribution: 'cleared',
    acceptance: 'pending',
    installable: true,
  },
  {
    // Optional native worker, not a model. The digests tie it to this build of Kator: a worker from
    // another version never counts as installed. Re-pin with scripts/export-cuda-voice-package.mjs.
    id: 'voxpocket-cuda',
    capability: 'NVIDIA acceleration',
    model: 'CUDA voice worker',
    runtime: 'VoxCPM.cpp (CUDA)',
    description: 'Generate Khmer voice faster on a supported NVIDIA GPU.',
    artifacts: [
      {
        relativePath: 'voxcpm_tts.exe',
        bytes: 127_300_608,
        sha256: 'b21dff55b23a37633a86444a39d3426f22ba4d64c7288ddc8f8e57610635c539',
      },
      {
        relativePath: 'cublas64_13.dll',
        bytes: 51_572_848,
        sha256: '537d278122e2621d7202653cf873a9b8b872fac37122cb9d36246ded33c53e03',
      },
      {
        relativePath: 'cublasLt64_13.dll',
        bytes: 455_684_208,
        sha256: 'b37233a1e3516a41d27dcea49595fd1cbaff979b65c80da69935cb59d0d23f5b',
      },
      {
        relativePath: 'msvcp140.dll',
        bytes: 557_728,
        sha256: '0f885b509a685d2bbfa652fed26b5fb31d88fbdab0a978c641d1c7b8aa460aa9',
      },
      {
        relativePath: 'vcomp140.dll',
        bytes: 193_152,
        sha256: '55aba23cdcd6484fbb06f4155b8ca75adfce7a881f10afd0c49457165e677164',
      },
      {
        relativePath: 'vcruntime140.dll',
        bytes: 124_544,
        sha256: 'd5e4d9a3e835fa679450145d6a7d94e36573a509317111904d9b3712c30d9066',
      },
      {
        relativePath: 'vcruntime140_1.dll',
        bytes: 49_792,
        sha256: '1f2d41c4aa5db0bc33ebf7b66d72943a817d7ce6cbe880502a9403823633093f',
      },
      {
        relativePath: 'NVIDIA-CUDA-LICENSE.txt',
        bytes: 69_793,
        sha256: 'd56aa7762df57edd1a478cc47d85f804db40ed135b8270f4341c4a98a0796e90',
      },
      {
        relativePath: 'VOXPOCKET-LICENSE.Apache-2.0',
        bytes: 11_553,
        sha256: '63f4f816029901170eae63a648f5110ceb5f620fabe269513a8a2bbb64fa873f',
      },
      {
        relativePath: 'VOXPOCKET-NOTICE',
        bytes: 512,
        sha256: '6d9be1da96f73423973a8cce842b22bbd87bec0ab84c03b95c3c1b0de9ddc4b5',
      },
      {
        relativePath: 'GGML-LICENSE.txt',
        bytes: 1099,
        sha256: 'bcd8ec749126d45cb06737d0690295d73df4b6e7e194205bcf91190368f27285',
      },
      {
        relativePath: 'NLOHMANN-JSON-LICENSE.MIT.txt',
        bytes: 1076,
        sha256: '86b998c792894ccb911a1cb7994f7a9652894e7a094c0b5e45be2f553f45cf14',
      },
      {
        relativePath: 'MINIAUDIO-LICENSE.txt',
        bytes: 2723,
        sha256: '45a3cb1ba59ed7a41aca247414c000e4e569167ac4c5a67dd97636d8285d16ce',
      },
    ],
    totalBytes: 635_569_636,
    downloadBytes: 516_179_355,
    license: 'Apache-2.0 · NVIDIA CUDA EULA',
    distribution: 'cleared',
    acceptance: 'pending',
    installable: true,
    workerVersion: '0.3.2-e5b8953',
  },
  {
    id: 'kokoro-82m',
    capability: 'English voice',
    model: 'Kokoro-82M Q8_0',
    runtime: 'CrispASR (Vulkan or CPU)',
    description: 'Generate natural English narration offline.',
    artifacts: [
      {
        relativePath: 'kokoro-82m-q8_0.gguf',
        bytes: 141_322_336,
        sha256: '3c8b60064b287a10abd35396a59c9981675c618db8bc91bd290db63f55eb492d',
      },
      {
        relativePath: 'kokoro-voice-af_heart.gguf',
        bytes: 522_784,
        sha256: '14463a5a5204a16a382b2da87b4b0206fcda225b44b7c4627999eb527f49c018',
      },
    ],
    totalBytes: 141_845_120,
    license: 'Apache-2.0',
    distribution: 'cleared',
    acceptance: 'accepted',
    installable: true,
  },
  {
    id: 'kokoro-voices-en',
    capability: 'More English voices',
    model: 'Kokoro English voices',
    runtime: 'CrispASR (Vulkan or CPU)',
    description: 'Adds 27 English voices to Kokoro-82M.',
    artifacts: [
      {
        relativePath: 'kokoro-voice-af_bella.gguf',
        bytes: 522_560,
        sha256: '63d24d0e5d91cb6cf3bca294a3b8c0b4428aa54ac9b5de42e5ba07f6bd110ea8',
      },
      {
        relativePath: 'kokoro-voice-af_nicole.gguf',
        bytes: 522_560,
        sha256: '04bee67dd22b1eb687e50187c6851db96b6a1ebeee96daf5ec9448427a1bce42',
      },
      {
        relativePath: 'kokoro-voice-af_aoede.gguf',
        bytes: 522_560,
        sha256: 'e8af69ae5eb4a05f55ed4a5916deacc11a694bf9792a7d68948cf7a50b2831a6',
      },
      {
        relativePath: 'kokoro-voice-af_kore.gguf',
        bytes: 522_560,
        sha256: 'bfedbada16a3541f13679988e5a82c20e35d65fb09a967aaf57b23d25e97fc52',
      },
      {
        relativePath: 'kokoro-voice-af_sarah.gguf',
        bytes: 522_560,
        sha256: '43cedb17753fd8fae61a1583a81b93a2bf360ccc48c69b9ea2f1a09aa647f0bc',
      },
      {
        relativePath: 'kokoro-voice-af_alloy.gguf',
        bytes: 522_560,
        sha256: '6201a548c5cb29862687089a204704b317e77966281c670f4a327379a85014c6',
      },
      {
        relativePath: 'kokoro-voice-af_nova.gguf',
        bytes: 522_560,
        sha256: 'bad32b526d3b4ece8b38dc901bbfcfbfa8f54aa03990042bc5054967f7028501',
      },
      {
        relativePath: 'kokoro-voice-af_sky.gguf',
        bytes: 522_560,
        sha256: '6e4938f82892154eb2793644cb679c8198be863009c0e2e19b529a65af0ad9e3',
      },
      {
        relativePath: 'kokoro-voice-af_jessica.gguf',
        bytes: 522_560,
        sha256: '58001aae46df272fde02bb25766c61271f7b9523d3e95635ac33d5ef5a4e1837',
      },
      {
        relativePath: 'kokoro-voice-af_river.gguf',
        bytes: 522_560,
        sha256: '4728ac1a68ba61bb7385b213c67a6f0914b5713dfb3c8146d698a593ab61e4c9',
      },
      {
        relativePath: 'kokoro-voice-am_fenrir.gguf',
        bytes: 522_560,
        sha256: '3983d48599b5e219f581ea4fbc186d9181101d282cd2715d521775ba8a6ba882',
      },
      {
        relativePath: 'kokoro-voice-am_michael.gguf',
        bytes: 522_560,
        sha256: 'a2b71b49dd6320a2e235f8dfd176b197a2f76d5b32c1e3222efb08f117e78335',
      },
      {
        relativePath: 'kokoro-voice-am_puck.gguf',
        bytes: 522_560,
        sha256: 'e72ebb9c3599dbff4c3cfa83e5b28708641dbe3e2619bdc0282d8c314437b3ff',
      },
      {
        relativePath: 'kokoro-voice-am_echo.gguf',
        bytes: 522_560,
        sha256: 'cf8b334c10d2ded6e45f224bf5d9e1ac49b066a288ec374beaa4283dd80c408b',
      },
      {
        relativePath: 'kokoro-voice-am_eric.gguf',
        bytes: 522_560,
        sha256: '27c1d63ca2e811439aa14c3c2d93d53bacdf5f2df0a4bb88aaf9fbff7eb3a52f',
      },
      {
        relativePath: 'kokoro-voice-am_liam.gguf',
        bytes: 522_560,
        sha256: '1dd91a0788afc92cbc822fed6d6ca0e318d96a286312a2167468d805dc73819f',
      },
      {
        relativePath: 'kokoro-voice-am_onyx.gguf',
        bytes: 522_560,
        sha256: 'dd905c10ca5ba4463081e9d0744e1d8a267877a1f143b7cec57baa225e82708c',
      },
      {
        relativePath: 'kokoro-voice-am_santa.gguf',
        bytes: 522_560,
        sha256: '8fe64822d3e2a47b6b9dd122f3b901557d709e12cf11c2624524131433798417',
      },
      {
        relativePath: 'kokoro-voice-am_adam.gguf',
        bytes: 522_560,
        sha256: '4cad76e54f38f2ba97811caa97ed220feb7f0973b0fbfe719e0a8b8ca2561634',
      },
      {
        relativePath: 'kokoro-voice-bf_emma.gguf',
        bytes: 522_560,
        sha256: '78d519c9bfd34b5e15475169d0757cc77a8a3053d05dce65d3fcb77bf6743448',
      },
      {
        relativePath: 'kokoro-voice-bf_isabella.gguf',
        bytes: 522_560,
        sha256: 'aa896efd783a4d5533c9ddb13ab6464a214ccd7a487b30d5e254e0b5b271d035',
      },
      {
        relativePath: 'kokoro-voice-bf_alice.gguf',
        bytes: 522_560,
        sha256: '3aafb603c8c20830e5d3b22588eeffec2a95a2e1899fb3cd768067cd16e93e24',
      },
      {
        relativePath: 'kokoro-voice-bf_lily.gguf',
        bytes: 522_560,
        sha256: '63c2085d71741cc39a0f7044c56f81aa5979e58447003d37c685d9ff1835ae03',
      },
      {
        relativePath: 'kokoro-voice-bm_fable.gguf',
        bytes: 522_560,
        sha256: '5d870c3b12412cd5139797966ed17913180f523b79c4bc6c3afed1c5b97ec0c1',
      },
      {
        relativePath: 'kokoro-voice-bm_george.gguf',
        bytes: 522_560,
        sha256: 'c72650919593bfeef032b898dfb53ebd192b70ae91081f81697469e6f8914718',
      },
      {
        relativePath: 'kokoro-voice-bm_lewis.gguf',
        bytes: 522_560,
        sha256: '01b151df68b16e8d9bee3ea497b13d9f0fc8ee14c69a3a95e49515837c6cf3c9',
      },
      {
        relativePath: 'kokoro-voice-bm_daniel.gguf',
        bytes: 522_560,
        sha256: '4fdd111e8668ea12f1b5a8f91a217b1e69b877e1f87da88c79d86216154d490b',
      },
    ],
    totalBytes: 14_109_120,
    license: 'Apache-2.0',
    distribution: 'cleared',
    acceptance: 'pending',
    installable: true,
  },
];

export type LocalModelState = 'not-installed' | 'installed' | 'invalid' | 'unmanaged';

export interface LocalModelStatus {
  readonly package: LocalModelPackage;
  readonly state: LocalModelState;
  /** True only when Kator's own ownership marker is present in the folder. */
  readonly owned: boolean;
  /** Null until installed; between 0 and totalBytes if files are incomplete. */
  readonly installedBytes: number | null;
  readonly installedAt: string | null;
  /** Where the package lives (or would live) inside the model store. */
  readonly directory: string;
  /** Plain-language problem when state is invalid, otherwise null. */
  readonly problem: string | null;
  /** Whether this build can download the package itself; otherwise it installs from a folder. */
  readonly downloadable?: boolean;
  /** Why this computer cannot install the package; absent when it can. */
  readonly unavailable?: LocalModelUnavailable;
  /** Free space a download needs now, including what the downloads before it still need. */
  readonly requiredFreeBytes?: number;
  /** Present while a download or its verification runs. Bytes are measured, never estimated. */
  readonly activity?: LocalModelActivity | undefined;
  /** Why the last download ended without an installation. Kept until the next action or restart. */
  readonly downloadError?: string;
}

/**
 * windows: Windows only; runtime: needs the installed app's voice runtime; gpu: no supported NVIDIA
 * GPU; included: the app already has it; windows-app: needs a worker only the Windows app ships.
 */
export type LocalModelUnavailable = 'windows' | 'runtime' | 'gpu' | 'included' | 'windows-app';

export interface LocalModelActivity {
  /**
   * queued: waiting for the downloads before it; downloading: bytes arriving (resumed bytes
   * included); verifying: checking file digests.
   */
  readonly phase: 'queued' | 'downloading' | 'verifying';
  readonly receivedBytes: number;
  readonly totalBytes: number;
}

export interface LocalModelsResponse {
  readonly models: readonly LocalModelStatus[];
  readonly storageDir: string;
  readonly diskFreeBytes: number | null;
}

export function localModelBytes(models: readonly LocalModelPackage[]): number {
  return models.reduce((total, model) => total + model.totalBytes, 0);
}

/** Total inventory size for tests/documentation: every package. */
export const LOCAL_MODEL_INVENTORY_BYTES = localModelBytes(LOCAL_MODEL_INVENTORY);
export const LOCAL_MODEL_INVENTORY_BYTES_WITHOUT_VOXCPM2 = localModelBytes(
  LOCAL_MODEL_INVENTORY.filter((model) => model.id !== 'voxcpm2'),
);
