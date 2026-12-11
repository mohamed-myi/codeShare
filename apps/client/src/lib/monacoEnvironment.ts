import { loader } from "@monaco-editor/react";
import * as monaco from "monaco-editor";
import EditorWorker from "monaco-editor/esm/vs/editor/editor.worker?worker";

// Point @monaco-editor/react at the bundled monaco instead of its default CDN
// loader: the production CSP (script-src 'self') blocks cdn.jsdelivr.net, and
// y-monaco must share the same monaco instance as the editor.
self.MonacoEnvironment = {
  getWorker: () => new EditorWorker(),
};

loader.config({ monaco });
