import {
  type ExecutionResult,
  type VoiceContext,
  voiceContext,
  voicePolicy,
  voiceSignal,
} from "@codeshare/shared";
import type { Doc } from "yjs";
import type { VoiceDriver } from "./driver.ts";
import { prepareReplay } from "./replay.ts";
import type { Mark } from "./trials.ts";

interface Setup {
  replay?: File;
  driver: VoiceDriver;
  doc: Doc;
  problem: { title: string; description: string };
  onChange: (view: TrialView) => void;
}
export interface TrialView {
  status: "Connecting" | "Listening" | "Muted" | "Stopped" | "Failed";
  caption: string;
  marks: Mark[];
  revision: number;
}

export class Trial {
  private readonly abort = new AbortController();
  private readonly started = performance.now();
  private stream?: MediaStream;
  private timer?: ReturnType<typeof setTimeout>;
  private ready = false;
  private runRevision?: number;
  private current: VoiceContext;
  private readonly options: Setup;
  private view: TrialView = { status: "Connecting", caption: "", marks: [], revision: 0 };

  constructor(options: Setup) {
    this.options = options;
    const { title, description } = options.problem;
    this.current = {
      title,
      description,
      revision: 0,
      explanation: 0,
      code: options.doc.getText("monaco").toString(),
      run: null,
    };
  }

  async start() {
    const { driver, doc, replay } = this.options;
    this.mark("start");
    doc.getText("monaco").observe(this.edit);
    this.timer = setTimeout(this.fail, 20000);
    try {
      const playback =
        driver.needsMic && replay ? await prepareReplay(replay, this.abort.signal) : undefined;
      if (driver.needsMic) {
        const stream =
          playback?.stream ??
          (await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true } }));
        if (this.abort.signal.aborted) {
          for (const track of stream.getTracks()) track.stop();
          return;
        }
        this.stream = stream;
        for (const track of stream.getAudioTracks()) track.addEventListener("ended", this.fail);
      }
      const initial = voiceContext.parse(this.current);
      await driver.open({
        initial,
        policy: voicePolicy,
        signal: this.abort.signal,
        stream: this.stream ?? null,
        emit: this.receive,
      });
      if (this.abort.signal.aborted) return;
      clearTimeout(this.timer);
      playback?.play();
      this.ready = true;
      if (this.runRevision !== undefined) driver.running?.(true);
      this.view.status = "Listening";
      this.refresh();
    } catch {
      this.fail();
    }
  }

  private edit = () => {
    const code = this.options.doc.getText("monaco").toString();
    this.current = { ...this.current, code, revision: this.current.revision + 1, run: null };
    this.view.revision = this.current.revision;
    this.mark("edit");
    this.refresh();
  };

  running(active: boolean, result: ExecutionResult | null) {
    if (this.abort.signal.aborted) return;
    if (this.ready) this.options.driver.running?.(active);
    if (active) {
      this.runRevision = this.current.revision;
      return;
    }
    const revision = this.runRevision;
    this.runRevision = undefined;
    if (revision === undefined || result?.type !== "run") return;
    if (revision !== this.current.revision) {
      this.mark("discarded");
      return;
    }
    this.current = { ...this.current, run: { passed: result.passed, total: result.total } };
    this.mark("run");
    this.refresh();
  }

  private receive = (raw: unknown) => {
    if (this.abort.signal.aborted) return;
    const parsed = voiceSignal.safeParse(raw);
    if (!parsed.success || parsed.data.kind === "fault") {
      this.fail();
      return;
    }
    const e = parsed.data;
    if (e.kind === "caption") {
      this.view.caption = e.text;
      if (e.speaker === "candidate") {
        this.current = { ...this.current, explanation: this.current.explanation + 1 };
        this.mark("candidateCaption");
        this.refresh();
      } else this.notify();
      return;
    }
    this.mark(e.kind, e.kind === "usage" ? e.usd : undefined);
  };

  private refresh() {
    if (!this.ready) return;
    try {
      this.options.driver.update(voiceContext.parse(this.current));
      this.notify();
    } catch {
      this.fail();
    }
  }

  mute() {
    if (!this.ready) return;
    const muted = this.view.status !== "Muted";
    this.view.status = muted ? "Muted" : "Listening";
    for (const track of this.stream?.getAudioTracks() ?? []) track.enabled = !muted;
    try {
      this.options.driver.mute(muted);
      this.notify();
    } catch {
      this.fail();
    }
  }

  interrupt() {
    if (!this.ready) return;
    this.mark("interrupt");
    try {
      this.options.driver.interrupt();
    } catch {
      this.fail();
    }
  }

  private mark(kind: Mark["kind"], usd?: number) {
    const event = { kind, ms: Math.round(performance.now() - this.started), usd };
    this.view.marks = [...this.view.marks, event];
    this.notify();
  }

  private notify() {
    this.options.onChange({ ...this.view });
  }
  private fail = () => this.stop("Failed");

  stop(status: "Failed" | "Stopped" = "Stopped") {
    if (this.abort.signal.aborted) return;
    this.ready = false;
    this.abort.abort();
    clearTimeout(this.timer);
    this.options.doc.getText("monaco").unobserve(this.edit);
    for (const track of this.stream?.getTracks() ?? []) {
      track.removeEventListener("ended", this.fail);
      track.stop();
    }
    this.view.status = status;
    try {
      this.options.driver.close();
    } catch {
      this.view.status = "Failed";
    }
    this.view.caption = "";
    this.mark(this.view.status === "Failed" ? "fault" : "stop");
  }
}
