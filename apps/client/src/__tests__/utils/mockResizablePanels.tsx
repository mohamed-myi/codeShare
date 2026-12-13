// A shared stand-in for react-resizable-panels 4 in client tests. Use it with
// `vi.mock("react-resizable-panels", () => import("./utils/mockResizablePanels.tsx"))`.
// Like version 4, sizes are percent strings ("40%", or "40" without a unit), the handle offers
// `collapse`, `expand`, `resize`, `getSize` and `isCollapsed`, and every size change calls the
// Panel's `onResize`. Unlike the real library, a number is read as a percentage, so a test
// isn't broken by a size format it doesn't check.
import {
  type ComponentPropsWithoutRef,
  type ReactNode,
  type Ref,
  useEffect,
  useImperativeHandle,
  useReducer,
  useRef,
} from "react";

interface PanelSize {
  asPercentage: number;
  inPixels: number;
}

type OnResize = (size: PanelSize, id: string | undefined, prev: PanelSize | undefined) => void;

interface PanelProps {
  children?: ReactNode;
  id?: string;
  defaultSize?: number | string;
  minSize?: number | string;
  collapsedSize?: number | string;
  collapsible?: boolean;
  onResize?: OnResize;
  panelRef?: Ref<unknown>;
}

/** Read by tests: whether each panel (by id) is collapsed, and its size in percent. */
export const mockPanelsState = {
  collapsed: {} as Record<string, boolean>,
  sizes: {} as Record<string, number>,
};

/** Clears the recorded panels in place, so references to the records stay valid. */
export function resetMockResizablePanels(): void {
  for (const key of Object.keys(mockPanelsState.collapsed)) delete mockPanelsState.collapsed[key];
  for (const key of Object.keys(mockPanelsState.sizes)) delete mockPanelsState.sizes[key];
}

function percentOf(value: unknown, fallback: number): number {
  if (typeof value === "number") return value;
  if (typeof value !== "string") return fallback;
  const match = /^\s*(\d+(?:\.\d+)?)\s*%?\s*$/.exec(value);
  return match ? Number(match[1]) : fallback;
}

export function Panel(props: PanelProps) {
  const key = props.id ?? "unknown";
  const [, rerender] = useReducer((n: number) => n + 1, 0);
  const sizeRef = useRef(percentOf(props.defaultSize, 50));
  const savedRef = useRef<number | null>(null);
  const propsRef = useRef(props);
  propsRef.current = props;

  const collapsedPercent = () => percentOf(propsRef.current.collapsedSize, 0);
  const minPercent = () => percentOf(propsRef.current.minSize, 0);
  const isCollapsed = () =>
    propsRef.current.collapsible === true && sizeRef.current <= collapsedPercent();

  const record = () => {
    mockPanelsState.sizes[key] = sizeRef.current;
    mockPanelsState.collapsed[key] = isCollapsed();
  };
  record();

  const apply = (next: number) => {
    const prev = sizeRef.current;
    sizeRef.current = next;
    record();
    rerender();
    propsRef.current.onResize?.({ asPercentage: next, inPixels: next * 10 }, props.id, {
      asPercentage: prev,
      inPixels: prev * 10,
    });
  };

  useImperativeHandle(props.panelRef, () => ({
    isCollapsed,
    collapse: () => {
      if (propsRef.current.collapsible !== true || isCollapsed()) return;
      savedRef.current = sizeRef.current;
      apply(collapsedPercent());
    },
    expand: () => {
      if (!isCollapsed()) return;
      apply(savedRef.current ?? minPercent());
    },
    resize: (size: number | string) => {
      const percent = percentOf(size, sizeRef.current);
      if (propsRef.current.collapsible === true && percent <= collapsedPercent()) {
        apply(collapsedPercent());
        return;
      }
      apply(Math.max(percent, minPercent()));
    },
    getSize: () => ({ asPercentage: sizeRef.current, inPixels: sizeRef.current * 10 }),
  }));

  // The real library reports the first size on mount, with no previous size.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only on mount
  useEffect(() => {
    propsRef.current.onResize?.(
      { asPercentage: sizeRef.current, inPixels: sizeRef.current * 10 },
      props.id,
      undefined,
    );
  }, []);

  return (
    <div data-testid={`panel-${key}`} data-size={String(sizeRef.current)}>
      {props.children}
    </div>
  );
}

export function Group({ children }: { children?: ReactNode }) {
  return <div>{children}</div>;
}

export function Separator({ id, ...props }: ComponentPropsWithoutRef<"div">) {
  return (
    // biome-ignore lint/a11y/useSemanticElements: mirrors the library's focusable separator div
    <div
      role="separator"
      tabIndex={0}
      aria-valuenow={50}
      data-testid={id ?? "resize-handle"}
      id={id}
      {...props}
    />
  );
}

export type PanelImperativeHandle = {
  collapse: () => void;
  expand: () => void;
  getSize: () => PanelSize;
  isCollapsed: () => boolean;
  resize: (size: number | string) => void;
};
