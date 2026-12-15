import Editor, { type BeforeMount, type OnMount } from "@monaco-editor/react";
import { useCallback, useEffect, useRef, useState } from "react";
import { MonacoBinding } from "y-monaco";
import { useTheme } from "../hooks/useTheme.ts";
import { subscribeLineHighlight } from "../lib/editorHighlight.ts";
import "../lib/monacoEnvironment.ts";
import { attachRemoteCursors, isPresenceAwareness } from "../lib/remoteCursors.ts";
import { getShortcutLabels, isMacPlatform } from "../lib/shortcuts.ts";
import { useYjsContext } from "../providers/YjsProvider.tsx";

interface CodeEditorProps {
  readOnly?: boolean;
  connected?: boolean;
  /** Cmd/Ctrl+Enter inside the editor (AC-F38). */
  onRun?: () => void;
  /** Cmd/Ctrl+Shift+Enter inside the editor (AC-F38). */
  onSubmit?: () => void;
}

declare global {
  interface Window {
    __codeshareEditor?: {
      getValue(): string;
      setValue(value: string): void;
    };
  }
}

/** Alpha for strong lines and the selection: the strength of `--color-border-strong` (0.12). */
const STRONG_ALPHA = "1F";
/** Alpha for subtle lines: the strength of `--color-border-subtle` (0.06). */
const SUBTLE_ALPHA = "0F";

/**
 * Monaco reads theme colors as hex only and draws red for anything else (AC-L31, AC-XE4).
 * It can't read CSS variables either, so these values mirror the tokens in `index.css`.
 * The translucent colors come from the theme's text color plus an alpha, so a theme with a
 * different text color gets a matching selection and borders.
 */
function withTranslucentColors(colors: Record<string, string>): Record<string, string> {
  const text = colors["editor.foreground"];
  if (text === undefined) throw new Error("An editor theme needs editor.foreground");
  return {
    ...colors,
    "editor.selectionBackground": `${text}${STRONG_ALPHA}`,
    "editorWidget.border": `${text}${SUBTLE_ALPHA}`,
    "input.border": `${text}${STRONG_ALPHA}`,
  };
}

/** The colors of `codeshare-dark`. Exported for the theme color tests. */
export const CODESHARE_DARK_COLORS: Readonly<Record<string, string>> = withTranslucentColors({
  "editor.background": "#09090B",
  "editor.foreground": "#FAFAFA",
  "editorCursor.foreground": "#FAFAFA",
  "editor.lineHighlightBackground": "#0D0D10",
  "editorLineNumber.foreground": "#5C5C63",
  "editorLineNumber.activeForeground": "#8C8C95",
  "editorGutter.background": "#09090B",
  "editorWidget.background": "#0D0D10",
  "input.background": "#0D0D10",
  "scrollbar.shadow": "#00000000",
  "editorScrollbar.background": "#09090B00",
});

export const CODESHARE_LIGHT_COLORS: Readonly<Record<string, string>> = withTranslucentColors({
  "editor.background": "#FFFFFF",
  "editor.foreground": "#18181B",
  "editorCursor.foreground": "#18181B",
  "editor.lineHighlightBackground": "#FAFAFA",
  "editorLineNumber.foreground": "#8A8A93",
  "editorLineNumber.activeForeground": "#52525B",
  "editorGutter.background": "#FFFFFF",
  "editorWidget.background": "#FAFAFA",
  "input.background": "#FAFAFA",
  "scrollbar.shadow": "#00000000",
  "editorScrollbar.background": "#FFFFFF00",
});

/** The editor font, as `document.fonts.load` takes it. */
const EDITOR_FONT = "13px 'JetBrains Mono'";

/** Resolves once the hosted editor font has loaded, or failed to load. */
function waitForEditorFont(): Promise<unknown> {
  const fonts = document.fonts as Partial<FontFaceSet> | undefined;
  const loading =
    typeof fonts?.load === "function" ? fonts.load(EDITOR_FONT) : (fonts?.ready ?? undefined);
  return Promise.resolve(loading).catch(() => undefined);
}

const handleBeforeMount: BeforeMount = (monaco) => {
  monaco.editor.defineTheme("codeshare-light", {
    base: "vs",
    inherit: true,
    rules: [
      { token: "keyword", foreground: "7A4F0E" },
      { token: "string", foreground: "2F6B4F" },
      { token: "function", foreground: "1F5A96" },
      { token: "comment", foreground: "6E6E78", fontStyle: "italic" },
      { token: "number", foreground: "8A4B1F" },
      { token: "operator", foreground: "52525B" },
      { token: "type", foreground: "1F5A96" },
      { token: "variable", foreground: "18181B" },
    ],
    colors: { ...CODESHARE_LIGHT_COLORS },
  });
  monaco.editor.defineTheme("codeshare-dark", {
    base: "vs-dark",
    inherit: true,
    rules: [
      { token: "keyword", foreground: "E0D3B8" },
      { token: "string", foreground: "B9D7C8" },
      { token: "function", foreground: "C5D7EB" },
      { token: "comment", foreground: "6A6A72", fontStyle: "italic" },
      { token: "number", foreground: "D8C4B1" },
      { token: "operator", foreground: "AEAFB5" },
      { token: "type", foreground: "C5D7EB" },
      { token: "variable", foreground: "FAFAFA" },
    ],
    colors: { ...CODESHARE_DARK_COLORS },
  });
};

export function CodeEditor({
  readOnly = false,
  connected = true,
  onRun,
  onSubmit,
}: CodeEditorProps) {
  const { theme } = useTheme();
  const { doc, provider } = useYjsContext();
  // Monaco commands are added once on mount, so they call the latest handlers through refs.
  const onRunRef = useRef(onRun);
  const onSubmitRef = useRef(onSubmit);
  onRunRef.current = onRun;
  onSubmitRef.current = onSubmit;
  const [hasFocus, setHasFocus] = useState(false);
  // AC-L32: whether Tab moves focus out of the editor. Monaco exposes no state for its own
  // toggle, so the editor's action on the same key owns it.
  const [tabMovesFocus, setTabMovesFocus] = useState(false);
  const tabMovesFocusRef = useRef(false);
  const editorRef = useRef<Parameters<OnMount>[0] | null>(null);
  const monacoRef = useRef<Parameters<OnMount>[1] | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [mounted, setMounted] = useState(false);

  const handleMount: OnMount = (editor, monaco) => {
    editorRef.current = editor;
    monacoRef.current = monaco;
    window.__codeshareEditor = {
      getValue: () => editor.getValue(),
      setValue: (value: string) => editor.setValue(value),
    };
    setMounted(true);
  };

  const containerRefCallback = useCallback((node: HTMLDivElement | null) => {
    containerRef.current = node;
  }, []);

  useEffect(() => {
    if (!doc || !editorRef.current || !mounted) return;

    const ytext = doc.getText("monaco");
    const model = editorRef.current.getModel();
    if (!model) return;
    const binding = new MonacoBinding(
      ytext,
      model,
      new Set([editorRef.current]),
      provider?.awareness,
    );

    return () => {
      binding.destroy();
    };
  }, [doc, provider, mounted]);

  // AC-F38 and AC-F4: Run and Submit keys inside the editor, and focus for the Tab hint.
  useEffect(() => {
    const editor = editorRef.current;
    const monaco = monacoRef.current;
    if (!editor || !monaco || !mounted) return;
    // Monaco binds these keys to "insert line" and stops them at the editor, so the page
    // shortcut never sees them. These actions take them over. Unlike addCommand, addAction
    // returns a disposable, so a remount doesn't stack another binding.
    const runAction = editor.addAction({
      id: "codeshare.run",
      label: "Run code",
      keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter],
      run: () => onRunRef.current?.(),
    });
    const submitAction = editor.addAction({
      id: "codeshare.submit",
      label: "Submit code",
      keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyMod.Shift | monaco.KeyCode.Enter],
      run: () => onSubmitRef.current?.(),
    });
    // AC-L32: on Monaco's own Tab focus key, so this action wins over the built-in toggle.
    const tabModeAction = editor.addAction({
      id: "codeshare.toggleTabFocus",
      label: "Toggle Tab key moves focus",
      keybindings: [
        isMacPlatform()
          ? monaco.KeyMod.WinCtrl | monaco.KeyMod.Shift | monaco.KeyCode.KeyM
          : monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyM,
      ],
      run: () => {
        const next = !tabMovesFocusRef.current;
        tabMovesFocusRef.current = next;
        editor.updateOptions({ tabFocusMode: next });
        setTabMovesFocus(next);
      },
    });
    const focusListener = editor.onDidFocusEditorText(() => setHasFocus(true));
    const blurListener = editor.onDidBlurEditorText(() => setHasFocus(false));
    return () => {
      runAction.dispose();
      submitAction.dispose();
      tabModeAction.dispose();
      focusListener.dispose();
      blurListener.dispose();
    };
  }, [mounted]);

  // Remote cursors, selections and names (AC-F1).
  useEffect(() => {
    const editor = editorRef.current;
    const monaco = monacoRef.current;
    const awareness = provider?.awareness;
    if (!doc || !editor || !monaco || !mounted || !isPresenceAwareness(awareness)) return;
    return attachRemoteCursors(editor, monaco, awareness, doc.getText("monaco"), doc);
  }, [doc, provider, mounted]);

  useEffect(() => {
    return () => {
      delete window.__codeshareEditor;
    };
  }, []);

  useEffect(() => {
    if (!mounted || !monacoRef.current) return;
    // Measure the hosted editor font, not the fallback shown while it loads.
    void waitForEditorFont().then(() => {
      monacoRef.current?.editor.remeasureFonts();
    });
  }, [mounted]);

  // AI interviewer line references: flash a temporary highlight on the line
  // the interviewer's message points at, then fade it out.
  useEffect(() => {
    if (!mounted) return;

    let clearTimer: number | undefined;
    let activeDecorations: string[] = [];

    const unsubscribe = subscribeLineHighlight((line) => {
      const editor = editorRef.current;
      const monaco = monacoRef.current;
      if (!editor || !monaco) return;
      const model = editor.getModel();
      if (!model || line < 1 || line > model.getLineCount()) return;

      editor.revealLineInCenterIfOutsideViewport(line);
      activeDecorations = editor.deltaDecorations(activeDecorations, [
        {
          range: new monaco.Range(line, 1, line, 1),
          options: {
            isWholeLine: true,
            className: "interviewer-line-highlight",
          },
        },
      ]);

      if (clearTimer !== undefined) window.clearTimeout(clearTimer);
      clearTimer = window.setTimeout(() => {
        activeDecorations = editorRef.current?.deltaDecorations(activeDecorations, []) ?? [];
      }, 2_500);
    });

    return () => {
      if (clearTimer !== undefined) window.clearTimeout(clearTimer);
      unsubscribe();
    };
  }, [mounted]);

  useEffect(() => {
    const container = containerRef.current;
    const editor = editorRef.current;
    if (!container || !editor) return;

    const observer = new ResizeObserver(() => {
      editor.layout();
    });
    observer.observe(container);

    return () => {
      observer.disconnect();
    };
  }, []);

  return (
    <div ref={containerRefCallback} className="relative h-full w-full" data-testid="code-editor">
      <Editor
        height="100%"
        language="python"
        theme={theme === "light" ? "codeshare-light" : "codeshare-dark"}
        beforeMount={handleBeforeMount}
        onMount={handleMount}
        options={{
          minimap: { enabled: false },
          fontSize: 13,
          fontFamily: "'JetBrains Mono', monospace",
          tabSize: 4,
          readOnly: readOnly || !doc,
          padding: { top: 20, bottom: 20 },
          cursorBlinking: "smooth",
          smoothScrolling: true,
          lineNumbers: "on",
          glyphMargin: false,
          folding: false,
          renderLineHighlight: "line",
          overviewRulerBorder: false,
          hideCursorInOverviewRuler: true,
          scrollbar: {
            verticalScrollbarSize: 6,
            horizontalScrollbarSize: 6,
          },
        }}
      />
      {/* AC-F4 and AC-L32: the Tab mode key and the current mode, while the editor has focus.
          AC-L36: at the top right below 768 px, clear of the phone notice stack. */}
      <div
        aria-live="polite"
        className="pointer-events-none absolute right-3 top-2 z-10 md:top-auto md:bottom-2"
        data-testid="editor-tab-hint"
      >
        {hasFocus && (
          <span className="rounded-sm border border-[var(--color-border-subtle)] bg-[var(--color-bg-elevated)] px-2 py-1 text-xs text-[var(--color-text-tertiary)]">
            {tabMovesFocus
              ? `Tab moves focus. Press ${getShortcutLabels().tabFocus} to make Tab indent.`
              : `Press ${getShortcutLabels().tabFocus} to make Tab move focus out of the editor`}
          </span>
        )}
      </div>
      {!connected && (
        <div
          className="absolute inset-0 flex items-center justify-center bg-[var(--color-bg-primary)]/60"
          data-testid="editor-reconnecting-overlay"
        >
          <span className="rounded-sm border border-[var(--color-border-subtle)] bg-[var(--color-bg-elevated)] px-3 py-1.5 text-xs text-[var(--color-warning-text)]">
            Reconnecting...
          </span>
        </div>
      )}
    </div>
  );
}
