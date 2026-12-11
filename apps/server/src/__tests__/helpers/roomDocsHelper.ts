import * as Y from "yjs";
import type { RoomDocs } from "../../ws/roomDocs.js";

/** RoomDocs over docs a test keeps itself; a room without one reads as empty. */
export function roomDocsFrom(getDoc: (roomCode: string) => Y.Doc | undefined): RoomDocs {
  const docFor = (roomCode: string) => getDoc(roomCode) ?? new Y.Doc();
  return {
    loadDoc: async (roomCode) => docFor(roomCode),
    retainDoc: async (roomCode) => ({ doc: docFor(roomCode), release: () => undefined }),
    replaceText: async (roomCode, text) => {
      const doc = getDoc(roomCode);
      if (!doc) return;
      const ytext = doc.getText("monaco");
      doc.transact(() => {
        ytext.delete(0, ytext.length);
        if (text) ytext.insert(0, text);
      });
    },
  };
}
