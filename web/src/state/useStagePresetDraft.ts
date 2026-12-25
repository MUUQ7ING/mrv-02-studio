import { useMemo, useState } from 'react';
import type { SongItem } from '../types/studio';
import { getEffectiveClips, transferClipToken } from '../utils/time';
import { stageSelection, type FxSelection } from './fxPreset';

export type StagePresetDraft = { transition?: string; visual?: string };
export type StagePresetKind = keyof StagePresetDraft;

export interface StageEdit {
  selection: FxSelection;
  kind: StagePresetKind;
  value: string;
}

export interface StagePresetController {
  draft: StagePresetDraft;
  onDraftChange: (kind: StagePresetKind, value?: string) => void;
}

export function useStagePresetDraft(selection: FxSelection | null) {
  const [edits, setEdits] = useState<StageEdit[]>([]);
  const matches = (edit: StageEdit, kind: StagePresetKind) => edit.kind === kind
    && edit.selection.song === selection?.song
    && (kind === 'transition' || edit.selection.clip === selection?.clip);
  const transition = edits.find(edit => matches(edit, 'transition'))?.value;
  const visual = edits.find(edit => matches(edit, 'visual'))?.value;
  const draft = useMemo(() => ({ transition, visual }), [transition, visual]);
  const controller: StagePresetController = {
    draft,
    onDraftChange: (kind, value) => {
      if (!selection) return;
      setEdits(current => {
        const remaining = current.filter(edit => !matches(edit, kind));
        return value === undefined ? remaining : [...remaining, {
          selection: kind === 'transition' ? { song: selection.song, clip: null } : selection,
          kind, value,
        }];
      });
    },
  };
  return { ...controller, edits, clearSaved: (saved: StageEdit[]) => setEdits(current => current.filter(edit => !saved.includes(edit))) };
}

export function applyStagePreset(song: SongItem, clipIndex: number, draft: StagePresetDraft | null): SongItem {
  let next = draft?.transition === undefined ? song : { ...song, transition_style: draft.transition };
  const value = draft?.visual;
  if (value === undefined) return next;
  const clips = next.clips ?? [];
  if (clips.length <= 1) {
    const current = getEffectiveClips(next)[0];
    const preset = stageSelection(current?.visual_effect ?? next.visual_effect,
      current?.visual_modifiers ?? next.visual_modifiers);
    next = { ...next, ...preset, visual_effect: value };
    if (clips[0]) {
      next.clips = [transferClipToken(clips[0], { ...clips[0], visual_effect: undefined, visual_modifiers: undefined })];
    }
    return next;
  }
  return {
    ...next,
    clips: clips.map((clip, index) => {
      if (index !== clipIndex) return clip;
      if (value === 'inherit') return transferClipToken(clip, { ...clip, visual_effect: undefined });
      const selection = stageSelection(clip.visual_effect ?? '', clip.visual_modifiers ?? song.visual_modifiers);
      return transferClipToken(clip, {
        ...clip, visual_effect: value,
        ...(clip.visual_effect && selection.visual_modifiers.length ? { visual_modifiers: selection.visual_modifiers } : {}),
      });
    }),
  };
}
