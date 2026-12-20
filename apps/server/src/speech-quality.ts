const digits = ['សូន្យ', 'មួយ', 'ពីរ', 'បី', 'បួន', 'ប្រាំ', 'ប្រាំមួយ', 'ប្រាំពីរ', 'ប្រាំបី', 'ប្រាំបួន'];
const tens = ['', 'ដប់', 'ម្ភៃ', 'សាមសិប', 'សែសិប', 'ហាសិប', 'ហុកសិប', 'ចិតសិប', 'ប៉ែតសិប', 'កៅសិប'];
function cardinal(n: number): string {
  for (const [base, unit] of [
    [1000000, 'លាន'],
    [100000, 'សែន'],
    [10000, 'ម៉ឺន'],
    [1000, 'ពាន់'],
    [100, 'រយ'],
  ] as const) {
    if (n >= base)
      return cardinal(Math.floor(n / base)) + unit + (n % base ? cardinal(n % base) : '');
  }
  return n < 10 ? digits[n]! : tens[Math.floor(n / 10)]! + (n % 10 ? digits[n % 10] : '');
}

export function prepareSpeech(text: string): string[] {
  const normalized = text
    .replace(/\u200b/g, ' ')
    .replace(/[០-៩]/g, (d) => String(d.charCodeAt(0) - 0x17e0))
    .replace(/(?<=\d),(?=\d{3}(?:\D|$))/g, '')
    .replace(/\d+(?:\.\d+)?/g, (token) => {
      const [whole = '', fraction] = token.split('.');
      const spell = (s: string) => Array.from(s, (d) => digits[Number(d)]).join(' ');
      return (
        (whole.length > 9 || whole.startsWith('0') ? spell(whole) : cardinal(Number(whole))) +
        (fraction ? 'ក្បៀស' + spell(fraction) : '')
      );
    });
  const chunks: string[] = [];
  const segmenter = new Intl.Segmenter('km', { granularity: 'word' });
  for (const sentence of normalized.split(/(?<=[។៕!?！？])|\n+/u)) {
    let remaining = sentence.trim();
    while (remaining.length > 135) {
      const boundaries = Array.from(segmenter.segment(remaining), (s) => s.index).filter(
        (i) => i >= 55 && i <= 120,
      );
      const split =
        boundaries.filter((i) => /[\s,;៖]/u.test(remaining[i - 1]!)).pop() ?? boundaries.pop();
      if (!split) break;
      chunks.push(remaining.slice(0, split).trim());
      remaining = remaining.slice(split).trim();
    }
    if (remaining) chunks.push(remaining);
  }
  return chunks;
}

export interface Take {
  samples: Int16Array;
  rate: number;
  score: number;
  issue: string | null;
}

// VoxPocket emits mono signed PCM16. Skip optional metadata chunks.
export function inspectSpeech(wav: Buffer, rate: number, characters: number): Take {
  let offset = 12;
  while (offset + 8 <= wav.length && wav.toString('ascii', offset, offset + 4) !== 'data') {
    const size = wav.readUInt32LE(offset + 4);
    offset += 8 + size + (size % 2);
  }
  const length = wav.readUInt32LE(offset + 4);
  if (length % 2 || offset + 8 + length > wav.length) throw new Error('Invalid PCM');
  const samples = new Int16Array(wav.buffer, wav.byteOffset + offset + 8, length / 2);
  let power = 0,
    clipped = 0,
    peak = 0;
  for (const x of samples) {
    power += x * x;
    peak = Math.max(peak, Math.abs(x));
    if (Math.abs(x) >= 32760) clipped++;
  }
  const rms = Math.sqrt(power / samples.length);
  // Track narrow tones that stay at the same pitch across many successive 50 ms windows.
  const frame = Math.round(rate / 20);
  let last = 0,
    run = 0,
    longest = 0;
  const blocks = new Set<number>();
  let repeats = 0;
  for (let i = 0; i + frame <= samples.length; i += frame) {
    let energy = 0,
      diff = 0,
      crossings = 0,
      hash = 0;
    for (let j = i + 1; j < i + frame; j++) {
      const a = samples[j]!,
        b = samples[j - 1]!;
      energy += a * a;
      diff += (a - b) ** 2;
      if (a > 0 && b <= 0) crossings++;
      hash = (Math.imul(hash, 31) + a) | 0;
    }
    if (energy < frame * 80 ** 2) {
      run = 0;
      continue;
    }
    if (blocks.has(hash)) repeats++;
    blocks.add(hash);
    const hz = crossings * 20;
    const tonal =
      hz >= 650 && Math.abs((Math.sqrt(diff / energy) * rate) / (2 * Math.PI) - hz) < hz * 0.1;
    run = tonal ? (Math.abs(last - hz) <= 60 ? run + 1 : 1) : 0;
    longest = Math.max(longest, run);
    last = hz;
  }
  const seconds = samples.length / rate;
  const issue =
    rms < 65 || seconds < 0.18
      ? 'silent'
      : clipped > samples.length * 0.001
        ? 'clipped'
        : longest >= 8
          ? 'tone'
          : repeats >= 8 || seconds > Math.max(8, characters * 0.4)
            ? 'repetition'
            : null;
  let first = 0,
    end = samples.length;
  while (first < end && Math.abs(samples[first]!) < 160) first++;
  while (end > first && Math.abs(samples[end - 1]!) < 160) end--;
  const trimmed = samples.subarray(
    Math.max(0, first - Math.round(rate * 0.045)),
    Math.min(samples.length, end + Math.round(rate * 0.065)),
  );
  return {
    samples: trimmed,
    rate,
    issue,
    score:
      Math.abs(20 * Math.log10(Math.max(1, rms) / 32768) + 21) +
      longest +
      repeats +
      clipped +
      peak / 32768,
  };
}

export function joinSpeech(takes: Take[]): Buffer {
  const rate = takes[0]!.rate;
  const pause = Math.round(rate * 0.12);
  const count = takes.reduce((n, t) => n + t.samples.length, 0) + pause * (takes.length - 1);
  if (count * 2 + 44 > 64 * 1024 * 1024) throw new Error('Output too large');
  const wav = Buffer.alloc(44 + count * 2);
  wav.write('RIFF');
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(rate, 24);
  wav.writeUInt32LE(rate * 2, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(count * 2, 40);
  let offset = 44;
  for (const { samples, rate: r } of takes) {
    if (r !== rate) throw new Error('Inconsistent sample rate');
    let sum = 0,
      peak = 1;
    for (const x of samples) {
      sum += x * x;
      peak = Math.max(peak, Math.abs(x));
    }
    const gain = Math.min(3, 2920 / Math.sqrt(sum / samples.length), 29200 / peak);
    for (let j = 0; j < samples.length; j++) {
      const fade = Math.min(1, j / (rate * 0.004), (samples.length - 1 - j) / (rate * 0.008));
      wav.writeInt16LE(Math.round(samples[j]! * fade * gain), offset);
      offset += 2;
    }
    offset += pause * 2;
  }
  return wav;
}

// Compact only long, near-silent gaps. Retain both edges and crossfade the cut.
export function compactPauses(take: Take): Take {
  const { samples, rate } = take;
  const out = new Int16Array(samples.length);
  let written = 0,
    start = 0;
  const keep = Math.round(rate * 0.16),
    fade = Math.round(rate * 0.005);
  for (let i = 0; i <= samples.length; i++) {
    if (i < samples.length && Math.abs(samples[i]!) < 100) continue;
    if (i - start > rate * 0.48) {
      out.set(samples.subarray(start, start + keep), written);
      written += keep;
      for (let j = 0; j < fade; j++)
        out[written - fade + j] = Math.round(
          out[written - fade + j]! * (1 - j / fade) + (samples[i - keep + j]! * j) / fade,
        );
      out.set(samples.subarray(i - keep + fade, i), written);
      written += keep - fade;
    } else {
      out.set(samples.subarray(start, i), written);
      written += i - start;
    }
    if (i < samples.length) out[written++] = samples[i]!;
    start = i + 1;
  }
  return { ...take, samples: out.subarray(0, written) };
}
