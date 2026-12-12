import Editor, { type BeforeMount, type OnMount } from "@monaco-editor/react";
import { useCallback, useEffect, useRef, useState } from "react";
import { MonacoBinding } from "y-monaco";
import { subscribeLineHighlight } from "../lib/editorHighlight.ts";
import "../lib/monacoEnvironment.ts";
import { attachRemoteCursors, isPresenceAwareness } from "../lib/remoteCursors.ts";
import { getShortcutLabels } from "../lib/shortcuts.ts";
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

const handleBeforeMount: BeforeMount = (monaco) => {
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
    colors: {
      "editor.background": "#09090B",
      "editor.foreground": "#FAFAFA",
      "editorCursor.foreground": "#FAFAFA",
      "editor.selectionBackground": "rgba(255,255,255,0.12)",
      "editor.lineHighlightBackground": "#0D0D10",
      "editorLineNumber.foreground": "#5C5C63",
      "editorLineNumber.activeForeground": "#8C8C95",
      "editorGutter.background": "#09090B",
      "editorWidget.background": "#0D0D10",
      "editorWidget.border": "rgba(255,255,255,0.06)",
      "input.background": "#0D0D10",
      "input.border": "rgba(255,255,255,0.12)",
      "scrollbar.shadow": "#00000000",
      "editorScrollbar.background": "#09090B00",
    },
  });
};

export function CodeEditor({
  readOnly = false,
  connected = true,
  onRun,
  onSubmit,
}: CodeEditorProps) {
  const { doc, provider } = useYjsContext();
  // Monaco commands are added once on mount, so they call the latest handlers through refs.
  const onRunRef = useRef(onRun);
  const onSubmitRef = useRef(onSubmit);
  onRunRef.current = onRun;
  onSubmitRef.current = onSubmit;
  const [hasFocus, setHasFocus] = useState(false);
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
    const focusListener = editor.onDidFocusEditorText(() => setHasFocus(true));
    const blurListener = editor.onDidBlurEditorText(() => setHasFocus(false));
    return () => {
      runAction.dispose();
      submitAction.dispose();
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
    document.fonts.ready.then(() => {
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
        theme="codeshare-dark"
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
      {/* AC-F4: the key that makes Tab move focus out of the editor, while it has focus. */}
      <div
        aria-live="polite"
        className="pointer-events-none absolute bottom-2 right-3 z-10"
        data-testid="editor-tab-hint"
      >
        {hasFocus && (
          <span className="rounded-sm border border-[var(--color-border-subtle)] bg-[var(--color-bg-elevated)] px-2 py-1 text-xs text-[var(--color-text-tertiary)]">
            Press {getShortcutLabels().tabFocus} to make Tab move focus out of the editor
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
