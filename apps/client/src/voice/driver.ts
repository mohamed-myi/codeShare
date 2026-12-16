import { type VoiceContext, type VoiceId, voiceIds, type voicePolicy } from "@codeshare/shared";

export interface VoiceInput {
  stream: MediaStream | null;
  signal: AbortSignal;
  initial: VoiceContext;
  policy: typeof voicePolicy;
  emit: (event: unknown) => void;
}

export interface VoiceDriver {
  readonly id: VoiceId;
  readonly label: string;
  readonly needsMic: boolean;
  open: (input: VoiceInput) => Promise<void>;
  update: (next: VoiceContext) => void;
  mute: (muted: boolean) => void;
  interrupt: () => void;
  close: () => void;
}
export type Factory = (setup?: {
  socket: import("socket.io-client").Socket | null;
  problemId: string | null;
  scenario: string;
  live: boolean;
}) => VoiceDriver;

export const mock: Factory = () => {
  let emit: VoiceInput["emit"] | undefined;
  return {
    id: "mock",
    label: "Local simulation",
    needsMic: false,
    async open(input) {
      emit = input.emit;
      emit({ kind: "caption", speaker: "agent", text: "What approach would you try first?" });
    },
    update(next) {
      if (next.run)
        emit?.({ kind: "caption", speaker: "agent", text: "What did the latest run tell you?" });
    },
    interrupt() {
      emit?.({ kind: "silenced" });
    },
    mute() {},
    close() {
      emit = undefined;
    },
  };
};

// A provider branch contributes one factory without editing a shared registry.
const plugins = import.meta.glob<Factory>("./providers/*/driver.ts", {
  eager: true,
  import: "default",
});
export const drivers = [mock, ...Object.values(plugins)];
export const labels: Record<VoiceId, string> = {
  mock: "Local simulation",
  "gpt-live": "GPT-Live 1.1",
  phonic: "Phonic 1.1",
  cascade: "Streaming cascade",
};
export { voiceIds };
