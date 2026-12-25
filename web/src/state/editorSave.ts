import { createContext, useContext } from 'react';

export const EditorSaveContext = createContext({
  hasDrafts: false,
  flush: () => {},
  save: (_options?: { silent?: boolean; successMessage?: string }) => Promise.resolve(false),
  canUndo: false,
  canRedo: false,
  undo: () => {},
  redo: () => {},
});

export function useEditorSave() {
  return useContext(EditorSaveContext);
}
