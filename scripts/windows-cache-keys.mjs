import { createHash } from 'node:crypto';
import { RUNTIME_TARGETS } from './runtime-pins.mjs';

// Hash each resolved pin separately so editing one section of runtime-pins
// doesn't evict unrelated builds. Both speech builders use the same Vulkan SDK.
const {
  whisperRuntime,
  voxpocketRuntime,
  ocrWorker,
  speechWorker,
  separationWorker: _separationWorker,
  providerSandbox,
  ...tools
} = RUNTIME_TARGETS['win32-x64'];
for (const [name, inputs] of Object.entries({
  whisper: whisperRuntime,
  voxpocket: [voxpocketRuntime, whisperRuntime.vulkanBuildTools],
  ocr: ocrWorker,
  tools,
})) {
  console.log(name + '=' + createHash('sha256').update(JSON.stringify(inputs)).digest('hex'));
}
