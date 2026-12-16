export function validReplay(file: File) {
  return file.size > 0 && file.size <= 12 * 1024 * 1024 && /\.wav$/i.test(file.name);
}

export async function prepareReplay(file: File, signal: AbortSignal) {
  if (!validReplay(file)) throw new TypeError("Invalid replay");
  const context = new AudioContext();
  signal.addEventListener(
    "abort",
    () => {
      void context.close();
    },
    { once: true },
  );
  await context.resume();
  const bytes = await file.arrayBuffer();
  const header = new TextDecoder().decode(bytes.slice(0, 12));
  if (!header.startsWith("RIFF") || !header.endsWith("WAVE")) throw new TypeError("Invalid WAV");
  const buffer = await context.decodeAudioData(bytes);
  signal.throwIfAborted();
  if (buffer.duration <= 0 || buffer.duration > 120) throw new RangeError("Replay duration");
  const source = context.createBufferSource();
  source.buffer = buffer;
  const destination = context.createMediaStreamDestination();
  source.connect(destination);
  return { stream: destination.stream, play: () => source.start() };
}
