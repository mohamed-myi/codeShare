import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import {
  type NoticeAction,
  NoticeCard,
  type NoticeKind,
  NoticeStack,
} from "../components/NoticeStack.tsx";

export interface NotifyInput {
  kind: NoticeKind;
  text: string;
  action?: NoticeAction;
  /** A sticky notice stays until it's dismissed. */
  isSticky?: boolean;
}

export type Notify = (input: NotifyInput) => void;

interface ShownNotice extends NotifyInput {
  id: number;
}

interface NoticeContextValue {
  notify: Notify;
  alertTarget: HTMLElement | null;
  politeTarget: HTMLElement | null;
  /** Counts a state-bound error notice while it is rendered. Returns the cleanup. */
  registerBoundAlert: () => () => void;
}

const NOTICE_TIMEOUT_MS = 6_000;
const ERROR_NOTICE_TIMEOUT_MS = 10_000;

const NoticeContext = createContext<NoticeContextValue | null>(null);

const noopNotify: Notify = () => {};

export function NoticeProvider({ children }: { children: ReactNode }) {
  const [notices, setNotices] = useState<ShownNotice[]>([]);
  const [alertTarget, setAlertTarget] = useState<HTMLDivElement | null>(null);
  const [politeTarget, setPoliteTarget] = useState<HTMLDivElement | null>(null);
  const [boundAlertCount, setBoundAlertCount] = useState(0);
  const nextId = useRef(0);
  const timers = useRef(new Map<number, ReturnType<typeof setTimeout>>());

  const dismiss = useCallback((id: number) => {
    const timer = timers.current.get(id);
    if (timer) clearTimeout(timer);
    timers.current.delete(id);
    setNotices((current) => current.filter((notice) => notice.id !== id));
  }, []);

  const notify = useCallback<Notify>(
    (input) => {
      nextId.current += 1;
      const id = nextId.current;
      setNotices((current) => [...current, { ...input, id }]);
      if (!input.isSticky) {
        const timeout = input.kind === "error" ? ERROR_NOTICE_TIMEOUT_MS : NOTICE_TIMEOUT_MS;
        timers.current.set(
          id,
          setTimeout(() => dismiss(id), timeout),
        );
      }
    },
    [dismiss],
  );

  const registerBoundAlert = useCallback(() => {
    setBoundAlertCount((count) => count + 1);
    return () => setBoundAlertCount((count) => count - 1);
  }, []);

  useEffect(() => {
    const pending = timers.current;
    return () => {
      for (const timer of pending.values()) clearTimeout(timer);
      pending.clear();
    };
  }, []);

  const value = useMemo(
    () => ({ notify, alertTarget, politeTarget, registerBoundAlert }),
    [notify, alertTarget, politeTarget, registerBoundAlert],
  );

  const renderNotice = (notice: ShownNotice) => (
    <NoticeCard
      key={notice.id}
      kind={notice.kind}
      text={notice.text}
      action={notice.action}
      onDismiss={notice.isSticky ? () => dismiss(notice.id) : undefined}
    />
  );

  const alertNotices = notices.filter((notice) => notice.kind === "error");

  return (
    <NoticeContext value={value}>
      {children}
      <NoticeStack
        alertRef={setAlertTarget}
        politeRef={setPoliteTarget}
        alerts={alertNotices.map(renderNotice)}
        hasAlerts={alertNotices.length > 0 || boundAlertCount > 0}
        polite={notices.filter((notice) => notice.kind !== "error").map(renderNotice)}
      />
    </NoticeContext>
  );
}

/** Shows a notice that fires once. Outside a NoticeProvider it does nothing. */
export function useNotify(): Notify {
  return useContext(NoticeContext)?.notify ?? noopNotify;
}

interface NoticeProps {
  kind: NoticeKind;
  text: string;
  action?: NoticeAction;
  onDismiss?: () => void;
  testId?: string;
}

/**
 * A notice that shows for as long as it's rendered, so it follows room state.
 * Outside a NoticeProvider it renders in place.
 */
export function Notice(props: NoticeProps) {
  const context = useContext(NoticeContext);
  const registerBoundAlert = context?.registerBoundAlert;
  const isError = props.kind === "error";
  useLayoutEffect(() => {
    if (!isError || !registerBoundAlert) return;
    return registerBoundAlert();
  }, [isError, registerBoundAlert]);
  const card = <NoticeCard {...props} />;
  if (!context) return card;
  const target = props.kind === "error" ? context.alertTarget : context.politeTarget;
  return target ? createPortal(card, target) : null;
}
