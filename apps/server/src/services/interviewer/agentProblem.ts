import type { Problem } from "@codeshare/shared";
import { roomCodeLogFields } from "../../lib/logger.js";
import { armedSession } from "./agentSession.js";
import type { InterviewerAgent } from "./InterviewerAgent.js";
import { isInterviewOver } from "./interviewerRoom.js";

/** Follows the room's problem: greets on a new one, reloads a restored one without a greeting. */
export class ProblemFlow {
  // The problem the last arm tried, so a failed arm isn't retried until the problem changes.
  private armedFor: string | null;
  private needsReload: boolean;

  constructor(private readonly agent: InterviewerAgent) {
    this.armedFor = agent.session.armedProblemId;
    this.needsReload = this.armedFor !== null;
  }

  /** True when the session has the room's problem and the tick can check triggers. */
  isReady(): boolean {
    return this.agent.room.problemId === this.armedFor && this.agent.problem !== null;
  }

  async catchUp(): Promise<void> {
    if (this.agent.room.problemId !== this.armedFor && !this.keepsArmedProblem()) {
      await this.arm();
    } else if (this.needsReload) {
      await this.reload();
    }
  }

  /**
   * After the end of an interview the session stays on its armed problem, so a pick after a
   * failed scorecard doesn't greet, and a retried End scores the problem it was on.
   */
  private keepsArmedProblem(): boolean {
    return this.armedFor !== null && isInterviewOver(this.agent.room);
  }

  private async arm(): Promise<void> {
    const { agent } = this;
    const problemId = agent.room.problemId;
    this.armedFor = problemId;
    agent.problem = null;
    this.needsReload = false;
    if (!problemId) {
      return;
    }
    const loaded = await this.load(problemId);
    // The room's problem may have switched again while findProblem was in
    // flight; abandon this arm and let the next tick handle the newer one.
    if (!loaded || agent.destroyed || !(await agent.refreshRoom())) {
      return;
    }
    if (agent.room.problemId !== problemId || this.armedFor !== problemId) {
      return;
    }
    agent.problem = loaded;
    agent.session = armedSession(agent.session, problemId, agent.now());
    agent.touch();
    agent.doc.detach();
    agent.doc.attachIfNeeded();

    // The opener is deterministic: no LLM call needed to say hello.
    await agent.speak(
      {
        text: `Hi, I'll be your interviewer for "${loaded.title}". Before you write any code, walk me through your approach -- what's your plan?`,
        trigger: "session_start",
      },
      { withState: true },
    );
  }

  private async reload(): Promise<void> {
    const { agent } = this;
    const problemId = this.armedFor;
    if (!problemId) {
      this.needsReload = false;
      return;
    }
    const loaded = await this.load(problemId);
    if (!loaded || agent.destroyed || this.armedFor !== problemId) {
      return;
    }
    agent.problem = loaded;
    this.needsReload = false;
    agent.doc.attachIfNeeded();
  }

  private async load(problemId: string): Promise<Problem | null> {
    try {
      return await this.agent.deps.findProblem(problemId);
    } catch (error) {
      this.agent.deps.logger.error(
        {
          event: "interviewer_problem_load_failed",
          err: error,
          ...roomCodeLogFields(this.agent.roomCode),
        },
        "Interviewer could not load the selected problem",
      );
      return null;
    }
  }
}
