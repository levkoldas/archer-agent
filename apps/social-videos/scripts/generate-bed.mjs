import { writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const SAMPLE_RATE = 44100;

function clamp(value) {
  return Math.max(-1, Math.min(1, value));
}

function env(index, attack, hold, release) {
  if (index < 0) return 0;
  if (index < attack) return index / attack;
  if (index < attack + hold) return 1;
  if (index < attack + hold + release) return 1 - (index - attack - hold) / release;
  return 0;
}

function sine(index, hz, phase = 0) {
  return Math.sin((2 * Math.PI * hz * index) / SAMPLE_RATE + phase);
}

function writeWav(path, left, right) {
  const total = left.length;
  const dataSize = total * 4;
  const buffer = Buffer.alloc(44 + dataSize);
  buffer.write("RIFF", 0);
  buffer.writeUInt32LE(36 + dataSize, 4);
  buffer.write("WAVE", 8);
  buffer.write("fmt ", 12);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(2, 22);
  buffer.writeUInt32LE(SAMPLE_RATE, 24);
  buffer.writeUInt32LE(SAMPLE_RATE * 4, 28);
  buffer.writeUInt16LE(4, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write("data", 36);
  buffer.writeUInt32LE(dataSize, 40);
  let offset = 44;
  for (let i = 0; i < total; i += 1) {
    buffer.writeInt16LE(Math.round(clamp(left[i]) * 32767), offset);
    buffer.writeInt16LE(Math.round(clamp(right[i]) * 32767), offset + 2);
    offset += 4;
  }
  writeFileSync(path, buffer);
  console.log(`Wrote ${path} (${(dataSize / 1_000_000).toFixed(1)} MB)`);
}

function render({ name, duration, bpm, mix }) {
  const total = SAMPLE_RATE * duration;
  const beat = (60 / bpm) * SAMPLE_RATE;
  const left = new Float64Array(total);
  const right = new Float64Array(total);
  for (let i = 0; i < total; i += 1) {
    const t = i / SAMPLE_RATE;
    const fadeIn = Math.min(1, t / 1.2);
    const fadeOut = t > duration - 1.8 ? Math.max(0, (duration - t) / 1.8) : 1;
    const sample = mix(i, t, beat) * fadeIn * fadeOut;
    const spread = 0.14 * sine(i, 0.09);
    left[i] = sample * (1 - spread);
    right[i] = sample * (1 + spread);
  }
  return { name, left, right };
}

const beds = [
  render({
    name: "pulse",
    duration: 22,
    bpm: 92,
    mix(i, t, beat) {
      const beatPos = i % beat;
      const notes = [110, 130.81, 164.81, 196, 220];
      const kickEnv = env(beatPos, SAMPLE_RATE * 0.004, SAMPLE_RATE * 0.02, SAMPLE_RATE * 0.18);
      const bass = sine(i, 46 + kickEnv * 8) * kickEnv * 0.4 + sine(i, 55) * 0.07;
      const pad = (sine(i, 110.2) + sine(i, 164.4) * 0.6 + sine(i, 220.8) * 0.35) * 0.09;
      const eighth = beat / 2;
      const note = notes[Math.floor(i / eighth) % notes.length];
      const arp = sine(i, note) * env(i % eighth, SAMPLE_RATE * 0.006, SAMPLE_RATE * 0.04, SAMPLE_RATE * 0.16) * 0.08;
      const hat = (Math.random() * 2 - 1) * env((i % (beat / 2)) - beat / 4, SAMPLE_RATE * 0.001, SAMPLE_RATE * 0.004, SAMPLE_RATE * 0.03) * 0.03;
      return (bass + pad + arp + hat) * 0.74;
    },
  }),
  render({
    name: "drive",
    duration: 22,
    bpm: 118,
    mix(i, t, beat) {
      const beatPos = i % beat;
      const notes = [146.83, 174.61, 196, 220, 261.63, 293.66];
      const kickEnv = env(beatPos, SAMPLE_RATE * 0.003, SAMPLE_RATE * 0.015, SAMPLE_RATE * 0.12);
      const bass = sine(i, 49 + kickEnv * 12) * kickEnv * 0.48 + sine(i, 98) * kickEnv * 0.12;
      const snare = (Math.random() * 2 - 1) * env((i % (beat * 2)) - beat, SAMPLE_RATE * 0.002, SAMPLE_RATE * 0.01, SAMPLE_RATE * 0.08) * 0.09;
      const sixteenth = beat / 4;
      const note = notes[Math.floor(i / sixteenth) % notes.length];
      const arp = sine(i, note) * env(i % sixteenth, SAMPLE_RATE * 0.003, SAMPLE_RATE * 0.02, SAMPLE_RATE * 0.07) * 0.1;
      const hat = (Math.random() * 2 - 1) * env(i % (beat / 4), SAMPLE_RATE * 0.001, SAMPLE_RATE * 0.003, SAMPLE_RATE * 0.02) * 0.045;
      const stab = sine(i, 196) * env(i % (beat * 4), SAMPLE_RATE * 0.008, SAMPLE_RATE * 0.05, SAMPLE_RATE * 0.22) * 0.07;
      return (bass + snare + arp + hat + stab) * 0.7;
    },
  }),
  render({
    name: "glow",
    duration: 22,
    bpm: 72,
    mix(i, t, beat) {
      const pad =
        (sine(i, 130.81, 0.2) + sine(i, 196, 1.1) * 0.8 + sine(i, 261.63, 2.2) * 0.5 + sine(i, 392, 0.4) * 0.18) *
        (0.13 + 0.05 * Math.sin(t * 0.28));
      const bellNotes = [523.25, 659.25, 783.99, 880];
      const bar = beat * 4;
      const bell = sine(i, bellNotes[Math.floor(i / bar) % bellNotes.length]) * env(i % bar, SAMPLE_RATE * 0.01, SAMPLE_RATE * 0.2, SAMPLE_RATE * 1.4) * 0.07;
      const drift = sine(i, 55) * 0.05 * (0.6 + 0.4 * Math.sin(t * 0.15));
      return (pad + bell + drift) * 0.78;
    },
  }),
  render({
    name: "swell",
    duration: 55,
    bpm: 80,
    mix(i, t, beat) {
      const rise = Math.min(1, t / 18);
      const fifths = [65.41, 98, 130.81, 196];
      const chord = fifths.reduce((sum, hz, idx) => sum + sine(i, hz, idx) * (0.08 + 0.04 * idx), 0) * (0.12 + 0.16 * rise);
      const kickEnv = env(i % (beat * 2), SAMPLE_RATE * 0.006, SAMPLE_RATE * 0.03, SAMPLE_RATE * 0.35);
      const bass = sine(i, 41) * kickEnv * 0.28 * rise;
      const lead = sine(i, 220 + 8 * Math.sin(t * 0.2)) * env(i % (beat * 8), SAMPLE_RATE * 0.04, SAMPLE_RATE * 0.6, SAMPLE_RATE * 2.2) * 0.09 * rise;
      const air = sine(i, 880) * sine(i, 0.05) * 0.025;
      return (chord + bass + lead + air) * 0.8;
    },
  }),
];

const outDir = join(dirname(fileURLToPath(import.meta.url)), "../public/audio");
mkdirSync(outDir, { recursive: true });
for (const bed of beds) {
  writeWav(join(outDir, `archer-${bed.name}.wav`), bed.left, bed.right);
}
