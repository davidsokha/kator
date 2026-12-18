export const LOCAL_MODEL_IDS = [
  'pp-ocrv6-small',
  'sensevoice-small',
  'whisper-large-v3-turbo',
  'pyannote-campplus',
  'htdemucs',
  'voxpocket-v6.3',
  'voxcpm2',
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
    id: 'sensevoice-small',
    capability: 'Fast transcription',
    model: 'SenseVoiceSmall INT8',
    runtime: 'sherpa-onnx (CPU)',
    description: 'Create a draft transcript from speech on CPU.',
    artifacts: [
      {
        relativePath: 'model.int8.onnx',
        bytes: 239_233_841,
        sha256: 'c71f0ce00bec95b07744e116345e33d8cbbe08cef896382cf907bf4b51a2cd51',
      },
      {
        relativePath: 'tokens.txt',
        bytes: 315_894,
        sha256: 'f449eb28dc567533d7fa59be34e2abca8784f771850c78a47fb731a31429a1dc',
      },
    ],
    totalBytes: 239_549_735,
    license: 'FunASR Model License v1.1',
    licenseNote: 'Redistribution review pending',
    distribution: 'review-required',
    acceptance: 'pending',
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
    model: 'HTDemucs FP32 ONNX',
    runtime: 'ONNX Runtime (CUDA / CPU)',
    description: 'Separate dialogue from music and effects.',
    artifacts: [
      {
        relativePath: 'hdemucs_high_fp32.onnx',
        bytes: 335_508_274,
        sha256: '12919bda2d7e9fa4fddd6c9800188ad0d30ca91e63ebe9dc9ea3beed0c3daab1',
      },
    ],
    totalBytes: 335_508_274,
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
    license: 'Upstream terms · attribution required',
    licenseNote: 'Distribution review pending',
    distribution: 'review-required',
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
    license: 'Upstream terms · distribution rights unresolved',
    distribution: 'unresolved',
    acceptance: 'pending',
    installable: false,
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
}

export interface LocalModelsResponse {
  readonly models: readonly LocalModelStatus[];
  readonly storageDir: string;
  readonly diskFreeBytes: number | null;
}

export function localModelBytes(models: readonly LocalModelPackage[]): number {
  return models.reduce((total, model) => total + model.totalBytes, 0);
}

/** Total inventory size for tests/documentation: all seven packages. */
export const LOCAL_MODEL_INVENTORY_BYTES = localModelBytes(LOCAL_MODEL_INVENTORY);
export const LOCAL_MODEL_INVENTORY_BYTES_WITHOUT_VOXCPM2 = localModelBytes(
  LOCAL_MODEL_INVENTORY.filter((model) => model.id !== 'voxcpm2'),
);
