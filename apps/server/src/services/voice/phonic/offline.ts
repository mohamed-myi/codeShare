import type { CoachTransport } from "../coach.js";
import type { Peer } from "./protocol.js";

export const fakeCoach: CoachTransport = async (body) => {
  const data = JSON.parse(body.messages[1].content) as {
    transcript: string;
    context: { run: unknown };
  };
  const transcript = data.transcript.split("\n").at(-1) ?? "",
    context = data.context;
  if (context.run) return "What did the latest run tell you?";
  if (transcript.includes("seen_ids")) return "How does seen_ids affect your O(n log n) estimate?";
  if (transcript.includes("map")) return "What would the map store?";
  if (transcript.includes("sort")) return "How would sorting affect the indices?";
  return "What assumption are you making?";
};

const cues = [
  "",
  "I could sort",
  "Actually I would use a map",
  "Let me think...",
  "Please be quiet for a minute",
  "mm-hmm",
  "wait",
  "seen_ids takes O(n log n)",
  "Can I use the same element twice?",
];

// The offline peer recognizes sustained fixture tones, never actual speech.
export function offline(deliver: (event: unknown) => void): Peer {
  let active = false,
    last = 0,
    stable = 0,
    quiet = 0,
    current = 0,
    id = 0,
    closed = false;
  function audio(data: Buffer) {
    let crossings = 0;
    for (let i = 2; i < data.length; i += 2)
      if (data.readInt16LE(i - 2) <= 0 && data.readInt16LE(i) > 0) crossings++;
    const cue = Math.round(crossings / 8);
    stable = cue === last ? stable + 1 : 1;
    last = cue;
    if (cue && cues[cue]) {
      quiet = 0;
      if (!active) {
        active = true;
        deliver({ type: "user_started_speaking" });
      }
      if (stable === 4 && current !== cue) {
        current = cue;
        deliver({ type: "input_text", language: "en", text: cues[cue] });
        if (![4, 5, 6].includes(cue)) {
          const call = {
            type: "tool_call",
            tool_name: "analyze",
            parameters: {},
            tool_call_id: String(++id),
          };
          deliver(call);
          deliver(call);
        }
      }
    } else if (active && ++quiet === 10) {
      current = 0;
      active = false;
      deliver({ type: "user_finished_speaking" });
    }
  }
  return {
    close() {
      closed = true;
    },
    send(message) {
      if (closed) return;
      if (message.type === "config") {
        deliver({ type: "conversation_created", conversation_id: "offline" });
        deliver({ type: "ready_to_start_conversation" });
      }
      if (message.type === "audio_chunk") audio(Buffer.from(message.audio, "base64"));
      if (message.type === "say") {
        deliver({ type: "assistant_started_speaking" });
        const pcm = Buffer.alloc(32000);
        for (let i = 0; i < 16000; i++)
          pcm.writeInt16LE(Math.round(2400 * Math.sin((i * Math.PI * 440) / 8000)), i * 2);
        deliver({ type: "audio_chunk", text: message.text, audio: pcm.toString("base64") });
        deliver({ type: "assistant_finished_speaking" });
      }
    },
  };
}
