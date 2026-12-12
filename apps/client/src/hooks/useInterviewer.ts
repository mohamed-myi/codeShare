import { SocketEvents } from "@codeshare/shared";
import { useCallback } from "react";
import { useRoom } from "./useRoom.ts";
import { useSocket } from "./useSocket.ts";

export function useInterviewer() {
  const { socket } = useSocket();
  const { state, dispatch } = useRoom();

  const toggleInterviewer = useCallback(
    (enabled: boolean) => {
      socket?.emit(SocketEvents.INTERVIEWER_TOGGLE, { enabled });
    },
    [socket],
  );

  const sendMessage = useCallback(
    (text: string) => {
      const trimmed = text.trim();
      if (!trimmed) {
        return;
      }
      socket?.emit(SocketEvents.INTERVIEWER_USER_MESSAGE, { text: trimmed });
    },
    [socket],
  );

  const endInterview = useCallback(() => {
    socket?.emit(SocketEvents.INTERVIEWER_END);
  }, [socket]);

  const markRead = useCallback(() => {
    dispatch({ type: "INTERVIEWER_MARK_READ" });
  }, [dispatch]);

  const dismissScorecard = useCallback(() => {
    dispatch({ type: "SCORECARD_DISMISS" });
  }, [dispatch]);

  const viewScorecard = useCallback(() => {
    dispatch({ type: "SCORECARD_VIEW" });
  }, [dispatch]);

  return {
    enabled: state.interviewerEnabled,
    phase: state.interviewerPhase,
    transcript: state.interviewerTranscript,
    unread: state.interviewerUnread,
    error: state.interviewerError,
    scorecard: state.scorecard,
    hasScorecard: state.latestScorecard !== null,
    scorecardPending: state.scorecardPending,
    toggleInterviewer,
    sendMessage,
    endInterview,
    markRead,
    dismissScorecard,
    viewScorecard,
  };
}
