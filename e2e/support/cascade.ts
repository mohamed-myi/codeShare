export function wav(id = "correction") {
  const samples = 16000 * (id === "quiet" ? 68 : 12);
  const bytes = Buffer.alloc(44 + samples * 2);
  bytes.write("RIFF");
  bytes.writeUInt32LE(bytes.length - 8, 4);
  bytes.write("WAVEfmt ", 8);
  bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20);
  bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(16000, 24);
  bytes.writeUInt32LE(32000, 28);
  bytes.writeUInt16LE(2, 32);
  bytes.writeUInt16LE(16, 34);
  bytes.write("data", 36);
  bytes.writeUInt32LE(samples * 2, 40);
  const windows =
    id === "quiet"
      ? [
          [0, 1.5],
          [62.5, 63.5],
        ]
      : id === "pause"
        ? [
            [0, 0.45],
            [3.45, 3.7],
          ]
        : id === "interrupt" || id === "acknowledge"
          ? [
              [0, 1.5],
              [2.1, 2.25],
            ]
          : [[0, 1.5]];
  for (const [start, end] of windows)
    for (let i = Math.round(start * 16000); i < Math.round(end * 16000); i++)
      bytes.writeInt16LE(Math.round(7000 * Math.sin((i * Math.PI) / 40)), 44 + i * 2);
  return bytes;
}
