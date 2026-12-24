// Face picking owns the clicks in the 3D view. When what it picks for goes away (undo, delete, another program editing the document)
// the clicks must reach the view again, and a face picked on a shape that has since changed is no longer that face.

import { useEffect } from 'react';
import { useStore } from '@ui/store';
import { useStudyPickStore } from '@ui/store/studyPickStore';

export function useReleaseOrphanedPick(): void {
  const analysisId = useStudyPickStore((s) => s.analysisId);
  const partIds = useStudyPickStore((s) => s.partIds);
  const parts = useStore((s) => (analysisId === null ? undefined : s.document.analysis?.cases[analysisId]?.parts));
  const orphaned = analysisId !== null && (parts === undefined || partIds.some((id) => !Object.hasOwn(parts, id)));
  useEffect(() => {
    if (orphaned) useStudyPickStore.getState().stop();
  }, [orphaned]);

  useEffect(() => {
    if (analysisId === null) return;
    return useStore.subscribe((state, previous) => {
      const { faces, keepFaces } = useStudyPickStore.getState();
      const isSame = (id: string): boolean => state.document.entities[id] === previous.document.entities[id];
      if (state.document !== previous.document && faces.some((face) => !isSame(face.entityId))) keepFaces((face) => isSame(face.entityId));
    });
  }, [analysisId]);
}
