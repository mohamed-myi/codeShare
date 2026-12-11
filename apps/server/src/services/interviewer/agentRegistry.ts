import { InterviewerAgent, type InterviewerAgentDeps } from "./InterviewerAgent.js";

const agents = new Map<string, InterviewerAgent>();

export function getOrCreateAgent(roomCode: string, deps: InterviewerAgentDeps): InterviewerAgent {
  const existing = agents.get(roomCode);
  if (existing) {
    return existing;
  }
  const agent = new InterviewerAgent(deps);
  agents.set(roomCode, agent);
  agent.start();
  return agent;
}

export function findAgent(roomCode: string): InterviewerAgent | undefined {
  return agents.get(roomCode);
}

export function destroyAgent(roomCode: string): void {
  const agent = agents.get(roomCode);
  if (!agent) {
    return;
  }
  agent.destroy();
  agents.delete(roomCode);
}

export function destroyAllAgents(): void {
  for (const roomCode of Array.from(agents.keys())) {
    destroyAgent(roomCode);
  }
}
