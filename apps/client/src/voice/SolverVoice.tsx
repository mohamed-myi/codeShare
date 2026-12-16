import { useRoom } from "../hooks/useRoom.ts";
import { useSocket } from "../hooks/useSocket.ts";
import { useYjsContext } from "../providers/YjsProvider.tsx";
import { drivers } from "./driver.ts";
import { VoiceLab } from "./VoiceLab.tsx";

export function SolverVoice() {
  const { socket } = useSocket();
  const { state } = useRoom();
  const { doc } = useYjsContext();
  if (
    !doc ||
    !state.currentProblem ||
    state.mode !== "collaboration" ||
    state.users.length !== 1 ||
    state.users[0]?.id !== state.currentUserId ||
    state.isEditorResetPending ||
    state.interviewerEnabled ||
    state.roomClosed
  )
    return null;
  return (
    <VoiceLab
      key={doc.guid + state.problemId}
      doc={doc}
      drivers={drivers}
      socket={socket}
      problemId={state.problemId}
      problem={state.currentProblem}
      running={state.executionInProgress}
      result={state.executionResult}
    />
  );
}
