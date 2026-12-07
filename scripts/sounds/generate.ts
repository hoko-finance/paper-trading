import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const SR = 44100;

type Buf = Float32Array;

function buf(seconds: number): Buf {
  return new Float32Array(Math.ceil(seconds * SR));
}

type Partial = { ratio: number; gain: number; decay: number };

function strike(
  out: Buf,
  at: number,
  hz: number,
  partials: readonly Partial[],
  level: number,
  attack = 0.002,
): void {
  const start = Math.round(at * SR);
  const atk = Math.max(1, Math.round(attack * SR));
  for (const p of partials) {
    const f = hz * p.ratio;
    if (f >= SR / 2) continue;
    const w = (2 * Math.PI * f) / SR;
    const len = Math.min(out.length - start, Math.round(p.decay * 7 * SR));
    for (let i = 0; i < len; i++) {
      const env = Math.exp(-i / (p.decay * SR)) * (i < atk ? i / atk : 1);
      out[start + i] =
        (out[start + i] ?? 0) + level * p.gain * env * Math.sin(w * i);
    }
  }
}

function fmBell(
  out: Buf,
  at: number,
  hz: number,
  opts: {
    ratio: number;
    index: number;
    decay: number;
    indexDecay: number;
    level: number;
  },
): void {
  const start = Math.round(at * SR);
  const len = Math.min(out.length - start, Math.round(opts.decay * 7 * SR));
  const wc = (2 * Math.PI * hz) / SR;
  const wm = (2 * Math.PI * hz * opts.ratio) / SR;
  const atk = Math.round(0.002 * SR);
  for (let i = 0; i < len; i++) {
    const idx = opts.index * Math.exp(-i / (opts.indexDecay * SR));
    const env = Math.exp(-i / (opts.decay * SR)) * (i < atk ? i / atk : 1);
    out[start + i] =
      (out[start + i] ?? 0) +
      opts.level * env * Math.sin(wc * i + idx * Math.sin(wm * i));
  }
}

function reverb(input: Buf, mix: number, roomScale = 1): Buf {
  const combs = [1116, 1188, 1277, 1356].map((d) => Math.round(d * roomScale));
  const fb = 0.72;
  const damp = 0.35;
  const wet = new Float32Array(input.length);
  for (const d of combs) {
    const line = new Float32Array(d);
    let pos = 0;
    let lp = 0;
    for (let i = 0; i < input.length; i++) {
      const y = line[pos] ?? 0;
      lp = y * (1 - damp) + lp * damp;
      line[pos] = (input[i] ?? 0) + lp * fb;
      wet[i] = (wet[i] ?? 0) + y / combs.length;
      pos = (pos + 1) % d;
    }
  }
  for (const d of [556, 441]) {
    const line = new Float32Array(d);
    let pos = 0;
    for (let i = 0; i < wet.length; i++) {
      const b = line[pos] ?? 0;
      const x = wet[i] ?? 0;
      const y = -x + b;
      line[pos] = x + b * 0.5;
      wet[i] = y;
      pos = (pos + 1) % d;
    }
  }
  const out = new Float32Array(input.length);
  for (let i = 0; i < input.length; i++) {
    out[i] = (input[i] ?? 0) * (1 - mix) + (wet[i] ?? 0) * mix;
  }
  return out;
}

function finish(b: Buf, peakDb: number, fadeMs = 40): Buf {
  let peak = 0;
  for (const v of b) peak = Math.max(peak, Math.abs(v));
  const g = peak > 0 ? 10 ** (peakDb / 20) / peak : 0;
  const fade = Math.round((fadeMs / 1000) * SR);
  for (let i = 0; i < b.length; i++) {
    const tail = b.length - i;
    b[i] = (b[i] ?? 0) * g * (tail < fade ? tail / fade : 1);
  }
  return b;
}

function wav(b: Buf): Uint8Array {
  const data = new DataView(new ArrayBuffer(44 + b.length * 2));
  const str = (o: number, s: string) => {
    for (let i = 0; i < s.length; i++) data.setUint8(o + i, s.charCodeAt(i));
  };
  str(0, 'RIFF');
  data.setUint32(4, 36 + b.length * 2, true);
  str(8, 'WAVE');
  str(12, 'fmt ');
  data.setUint32(16, 16, true);
  data.setUint16(20, 1, true);
  data.setUint16(22, 1, true);
  data.setUint32(24, SR, true);
  data.setUint32(28, SR * 2, true);
  data.setUint16(32, 2, true);
  data.setUint16(34, 16, true);
  str(36, 'data');
  data.setUint32(40, b.length * 2, true);
  for (let i = 0; i < b.length; i++) {
    const s = Math.max(-1, Math.min(1, b[i] ?? 0));
    data.setInt16(44 + i * 2, Math.round(s * 32767), true);
  }
  return new Uint8Array(data.buffer);
}

const MARIMBA: readonly Partial[] = [
  { ratio: 1, gain: 1, decay: 0.09 },
  { ratio: 3.98, gain: 0.32, decay: 0.035 },
  { ratio: 9.85, gain: 0.08, decay: 0.012 },
];

const GLASS: readonly Partial[] = [
  { ratio: 1, gain: 1, decay: 0.16 },
  { ratio: 2.76, gain: 0.18, decay: 0.07 },
  { ratio: 5.4, gain: 0.06, decay: 0.03 },
];

const KALIMBA: readonly Partial[] = [
  { ratio: 1, gain: 1, decay: 0.12 },
  { ratio: 5.92, gain: 0.25, decay: 0.018 },
  { ratio: 2.0, gain: 0.08, decay: 0.05 },
];

const VIBES: readonly Partial[] = [
  { ratio: 1, gain: 1, decay: 0.38 },
  { ratio: 3.99, gain: 0.22, decay: 0.12 },
  { ratio: 9.9, gain: 0.05, decay: 0.04 },
];

const NOTE = (midi: number) => 440 * 2 ** ((midi - 69) / 12);

export type Candidate = {
  id: string;
  kind: 'fill' | 'alert';
  title: string;
  description: string;
  render: () => Buf;
};

export const CANDIDATES: readonly Candidate[] = [
  {
    id: 'fill-a',
    kind: 'fill',
    title: 'Fill A · Marimba double-tap',
    description:
      'Two quick wooden marimba notes rising a fourth (G5 → C6): soft, short, a "done" nod.',
    render: () => {
      const b = buf(0.38);
      strike(b, 0, NOTE(79), MARIMBA, 0.8);
      strike(b, 0.075, NOTE(84), MARIMBA, 1);
      return finish(reverb(b, 0.14), -5);
    },
  },
  {
    id: 'fill-b',
    kind: 'fill',
    title: 'Fill B · Glass tick',
    description:
      'A single clear glass/celesta tap on E6 with a light shimmer: the most minimal, barely-there option.',
    render: () => {
      const b = buf(0.4);
      strike(b, 0, NOTE(88), GLASS, 1, 0.001);
      return finish(reverb(b, 0.18), -6);
    },
  },
  {
    id: 'fill-c',
    kind: 'fill',
    title: 'Fill C · Kalimba chord pluck',
    description:
      'Kalimba plucking a major third (C6 + E6, 25 ms apart): warm and round, a bit more "musical".',
    render: () => {
      const b = buf(0.4);
      strike(b, 0, NOTE(84), KALIMBA, 0.9);
      strike(b, 0.025, NOTE(88), KALIMBA, 0.75);
      return finish(reverb(b, 0.15), -5);
    },
  },
  {
    id: 'alert-a',
    kind: 'alert',
    title: 'Alert A · Rising bell triad',
    description:
      'Three FM bell strikes climbing C6 → E6 → G6, then ringing out: clearly "something happened", still friendly.',
    render: () => {
      const b = buf(1.1);
      const bell = { ratio: 1.4, index: 2.2, decay: 0.28, indexDecay: 0.08 };
      fmBell(b, 0, NOTE(84), { ...bell, level: 0.7 });
      fmBell(b, 0.13, NOTE(88), { ...bell, level: 0.8 });
      fmBell(b, 0.26, NOTE(91), { ...bell, decay: 0.4, level: 1 });
      return finish(reverb(b, 0.22), -3, 80);
    },
  },
  {
    id: 'alert-b',
    kind: 'alert',
    title: 'Alert B · Double ding',
    description:
      'A bright desk-bell strike on A6, repeated once (0.35 s apart): the classic "ding-ding", hard to miss.',
    render: () => {
      const b = buf(1.0);
      const bell = {
        ratio: 3.5,
        index: 1.6,
        decay: 0.22,
        indexDecay: 0.05,
      };
      fmBell(b, 0, NOTE(93), { ...bell, level: 1 });
      fmBell(b, 0.35, NOTE(93), { ...bell, decay: 0.3, level: 1 });
      return finish(reverb(b, 0.2), -3, 80);
    },
  },
  {
    id: 'alert-c',
    kind: 'alert',
    title: 'Alert C · Vibraphone arpeggio',
    description:
      'Vibraphone up-and-back arpeggio (E5 G5 B5 E6) with a slow tremolo: warmer and more melodic, longest of the three.',
    render: () => {
      const b = buf(1.15);
      const notes = [76, 79, 83, 88];
      notes.forEach((m, i) => {
        strike(b, i * 0.1, NOTE(m), VIBES, 0.6 + i * 0.12);
      });
      for (let i = 0; i < b.length; i++) {
        b[i] =
          (b[i] ?? 0) *
          (1 - 0.18 * (0.5 - 0.5 * Math.cos((2 * Math.PI * 6 * i) / SR)));
      }
      return finish(reverb(b, 0.2), -3, 80);
    },
  },
];

async function encodeMp3(wavPath: string, mp3Path: string): Promise<void> {
  const proc = Bun.spawn(
    [
      'lame',
      '--quiet',
      '--noreplaygain',
      '-m',
      'm',
      '-b',
      '96',
      wavPath,
      mp3Path,
    ],
    { stdout: 'inherit', stderr: 'inherit' },
  );
  if ((await proc.exited) !== 0) throw new Error(`lame failed on ${wavPath}`);
}

const CHOSEN: Readonly<Record<'fill' | 'alert', string>> = {
  fill: 'fill-a',
  alert: 'alert-a',
};

const PUBLIC_SOUNDS = join(import.meta.dir, '../../apps/web/public/sounds');

async function render(
  dir: string,
  jobs: readonly { name: string; candidate: Candidate }[],
): Promise<void> {
  mkdirSync(dir, { recursive: true });
  const tmp = mkdtempSync(join(tmpdir(), 'hoko-sounds-'));
  try {
    for (const { name, candidate } of jobs) {
      const pcm = candidate.render();
      const wavPath = join(tmp, `${name}.wav`);
      writeFileSync(wavPath, wav(pcm));
      await encodeMp3(wavPath, join(dir, `${name}.mp3`));
      console.log(`${name}  ${(pcm.length / SR).toFixed(2)}s`);
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

function candidate(id: string): Candidate {
  const c = CANDIDATES.find((x) => x.id === id);
  if (!c) throw new Error(`unknown candidate ${id}`);
  return c;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const i = args.indexOf('--candidates');
  if (i >= 0) {
    const outDir = args[i + 1];
    if (!outDir) throw new Error('--candidates needs a directory');
    await render(
      outDir,
      CANDIDATES.map((c) => ({ name: c.id, candidate: c })),
    );
    return;
  }
  const finals = Object.entries(CHOSEN).map(([name, id]) => ({
    name,
    candidate: candidate(id),
  }));
  if (!args.includes('--check')) {
    await render(PUBLIC_SOUNDS, finals);
    return;
  }
  const tmp = mkdtempSync(join(tmpdir(), 'hoko-sounds-check-'));
  try {
    await render(tmp, finals);
    const stale = finals
      .map((f) => `${f.name}.mp3`)
      .filter((file) => {
        const a = readFileSync(join(tmp, file));
        const b = readFileSync(join(PUBLIC_SOUNDS, file));
        return !a.equals(b);
      });
    if (stale.length > 0) {
      console.error(`out of date: ${stale.join(', ')} (run sounds:gen)`);
      process.exit(1);
    }
    console.log('sounds up to date');
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

if (import.meta.main) await main();
