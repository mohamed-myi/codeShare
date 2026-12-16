// 20 ms, 16 kHz mono PCM. Frequency changes are deterministic peer cues.
export function wav(segments: [number, number][]) {
  const samples = segments.reduce((total, [, ms]) => total + ms * 16, 0);
  const b = Buffer.alloc(44 + samples * 2);
  b.write("RIFF");
  b.writeUInt32LE(b.length - 8, 4);
  b.write("WAVEfmt ", 8);
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(1, 22);
  b.writeUInt32LE(16000, 24);
  b.writeUInt32LE(32000, 28);
  b.writeUInt16LE(2, 32);
  b.writeUInt16LE(16, 34);
  b.write("data", 36);
  b.writeUInt32LE(samples * 2, 40);
  let at = 44;
  for (const [hz, ms] of segments)
    for (let i = 0; i < ms * 16; i++, at += 2)
      b.writeInt16LE(Math.round(6000 * Math.sin((2 * Math.PI * hz * i) / 16000)), at);
  return b;
}
export const correction: [number, number][] = [
  [400, 600],
  [800, 600],
  [0, 600],
];
