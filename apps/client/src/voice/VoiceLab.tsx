import type { ExecutionResult } from "@codeshare/shared";
import { useEffect, useRef, useState } from "react";
import type { Doc } from "yjs";
import { useSocket } from "../hooks/useSocket.ts";
import { labels, type VoiceDriver, voiceIds } from "./driver.ts";
import { validReplay } from "./replay.ts";
import { Trial, type TrialView } from "./session.ts";
import { scenarios, summarize } from "./trials.ts";

export interface LabOptions {
  socket: import("socket.io-client").Socket | null;
  live: boolean;
  scenario: string;
}
interface Props {
  doc: Doc;
  drivers: ((lab?: LabOptions) => VoiceDriver)[];
  problem: { title: string; description: string };
  result: ExecutionResult | null;
  running: boolean;
}

export function VoiceLab({ doc, drivers, problem, result, running }: Props) {
  const { socket } = useSocket();
  const [live, setLive] = useState(false);
  const [options] = useState(() =>
    drivers.map((create) => {
      const { id, needsMic } = create();
      return { id, needsMic, create };
    }),
  );
  const [id, setId] = useState<string>("mock");
  const [replay, setReplay] = useState<File>();
  const invalid = replay && !validReplay(replay);
  const audio = options.find((o) => o.id === id)?.needsMic;
  const [scenario, setScenario] = useState<string>("correction");
  const [view, setView] = useState<TrialView>();
  const session = useRef<Trial | null>(null);
  useEffect(
    () => () => {
      session.current?.stop();
    },
    [],
  );
  useEffect(() => {
    session.current?.running(running, result);
  }, [running, result]);
  const status = view?.status ?? "Ready";
  const active = status === "Listening" || status === "Muted";
  const busy = active || status === "Connecting";
  const start = () => {
    const driver = options.find((o) => o.id === id)?.create({ socket, live, scenario });
    if (!driver || busy || invalid) return;
    const trial = new Trial({ driver, doc, problem, replay, onChange: setView });
    session.current = trial;
    void trial.start();
  };
  const report = view && {
    version: 1,
    input: audio ? (replay ? "wav" : "mic") : "simulation",
    provider: id,
    ...(id === "gpt-live" ? { mode: live ? "live" : "offline" } : {}),
    scenario,
    marks: view.marks,
    metrics: summarize(view.marks),
  };
  const playing =
    active &&
    view?.marks.findLast((m) => m.kind === "sound" || m.kind === "silenced")?.kind === "sound";
  const button = "rounded border border-current px-2 py-1 disabled:opacity-50";
  return (
    <section
      aria-label="Voice comparison"
      className="border-b border-[var(--color-border-subtle)] bg-[var(--color-bg-secondary)] px-4 py-2 text-sm"
    >
      <div className="flex flex-wrap items-center gap-2">
        <strong>Voice lab</strong>
        <select
          className={button}
          aria-label="Voice architecture"
          disabled={busy}
          value={id}
          onChange={(e) => {
            setView(undefined);
            setReplay(undefined);
            setLive(false);
            setId(e.target.value);
          }}
        >
          {voiceIds.map((key) => (
            <option key={key} value={key} disabled={!options.some((o) => o.id === key)}>
              {labels[key]}
            </option>
          ))}
        </select>
        <select
          className={button}
          aria-label="Scenario"
          disabled={busy}
          value={scenario}
          onChange={(e) => {
            setView(undefined);
            setScenario(e.target.value);
          }}
        >
          {scenarios.map((s) => (
            <option key={s.id}>{s.id}</option>
          ))}
        </select>
        {id === "gpt-live" && (
          <label>
            <input
              type="checkbox"
              checked={live}
              disabled={busy}
              onChange={(e) => {
                setView(undefined);
                setLive(e.target.checked);
              }}
            />{" "}
            Enable live OpenAI session
          </label>
        )}
        {audio && (
          <label>
            Replay WAV{" "}
            <input
              aria-label="Replay WAV"
              disabled={busy}
              type="file"
              accept=".wav"
              onChange={(e) => {
                setView(undefined);
                setReplay(e.target.files?.[0]);
              }}
            />
          </label>
        )}
        {invalid && <span role="alert">Choose a nonempty WAV up to 12 MiB.</span>}
        {!busy ? (
          <button type="button" disabled={!!invalid} className={button} onClick={start}>
            Start voice trial
          </button>
        ) : (
          <>
            <button
              type="button"
              className={button}
              disabled={!active}
              onClick={() => session.current?.mute()}
            >
              {status === "Muted" ? "Unmute" : "Mute"}
            </button>
            <button
              type="button"
              className={button}
              disabled={!active}
              onClick={() => session.current?.interrupt()}
            >
              Interrupt
            </button>
            <button type="button" className={button} onClick={() => session.current?.stop()}>
              Stop
            </button>
          </>
        )}
        <span role="status">{status}</span>
        {report && (
          <span>
            Revision {view?.revision} ·{" "}
            {id === "gpt-live" ? (
              <>
                Sounds {report.marks.filter((m) => m.kind === "sound").length} ·{" "}
                {playing ? "Playing" : "Output idle"} · Answer timing unavailable ·{" "}
              </>
            ) : (
              <>{report.metrics.answerMs.length} answers · </>
            )}
            {report.metrics.earlyStarts} early starts
          </span>
        )}
        {report && !busy && (
          <a
            className="underline"
            download={`${id}-${scenario}.json`}
            href={`data:application/json;charset=utf-8,${encodeURIComponent(JSON.stringify(report))}`}
          >
            Export timings
          </a>
        )}
      </div>
      <p className="mt-1">
        {id === "gpt-live"
          ? live
            ? "Live. OpenAI GPT-Live receives your microphone or WAV audio and relays audio and transcripts to the room server. The server sends your code, transcript and public problem to OpenAI for analysis. "
            : "Offline simulation. Audio stays in this browser. Synthetic transcript, code and public problem go to the room server only. Replies are test tones. "
          : !audio
            ? "Text simulation, microphone off. "
            : replay
              ? "Starting shares the recording (up to 2 minutes), code and public problem. Microphone off. "
              : "Starting shares your microphone, code and public problem with the selected provider. "}
        {scenarios.find((s) => s.id === scenario)?.cue}
      </p>
      {view?.caption && <p className="max-h-16 overflow-auto break-words">{view.caption}</p>}
      {status === "Failed" && (
        <p role="alert">
          Voice trial stopped. Check microphone access and provider availability, then retry.
        </p>
      )}
    </section>
  );
}
