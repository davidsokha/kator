import { startTransition, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { applyDraft, type WorkspaceDraft } from './clip-draft.js';
import type { ClipEditHandlers } from './PreviewTransform.js';
import type { WorkspaceProjectView } from './workspace-store.js';

/** How often the rest of the editor, such as the Inspector's numbers, follows a drag. */
const FOLLOW_MS = 100;

/**
 * Keeps a drag on the preview inside the preview. Only the preview redraws on each move; the rest
 * of the editor follows a few times a second, at low priority, and at once on release.
 */
export function usePreviewDragDraft(
  project: WorkspaceProjectView | null,
  editing: ClipEditHandlers | undefined,
): {
  readonly project: WorkspaceProjectView | null;
  readonly editing: ClipEditHandlers | undefined;
} {
  const [draft, setDraft] = useState<WorkspaceDraft | null>(null);
  const followRef = useRef<{ timer: ReturnType<typeof setTimeout>; run: () => void } | null>(null);

  const wrapped = useMemo<ClipEditHandlers | undefined>(() => {
    if (!editing) return undefined;
    const follow = (run: () => void) => {
      if (followRef.current) {
        followRef.current.run = run;
        return;
      }
      const next = {
        run,
        timer: setTimeout(() => {
          followRef.current = null;
          startTransition(next.run);
        }, FOLLOW_MS),
      };
      followRef.current = next;
    };
    const end = () => {
      if (followRef.current) clearTimeout(followRef.current.timer);
      followRef.current = null;
      setDraft(null);
    };
    return {
      onDraftFraming: (clipId, framing) => {
        setDraft({ kind: 'clip', clipId, framing });
        follow(() => editing.onDraftFraming(clipId, framing));
      },
      onDraftMasks: (clipId, masks) => {
        setDraft({ kind: 'clip', clipId, masks });
        follow(() => editing.onDraftMasks(clipId, masks));
      },
      onDraftShape: (clipId, shape) => {
        setDraft({ kind: 'clip', clipId, shape });
        follow(() => editing.onDraftShape(clipId, shape));
      },
      onCommitShape: (clipId, shape) => {
        end();
        editing.onCommitShape(clipId, shape);
      },
      onCommitFraming: (clipId, framing) => {
        end();
        editing.onCommitFraming(clipId, framing);
      },
      onCommitMasks: (clipId, masks) => {
        end();
        editing.onCommitMasks(clipId, masks);
      },
      onCancel: () => {
        end();
        editing.onCancel();
      },
    };
  }, [editing]);

  // Not when the revision changes: that is often an earlier drag being confirmed, and the picture
  // would jump away from the pointer. Letting go sends the whole framing in any case.
  const enabled = editing !== undefined;
  useLayoutEffect(() => setDraft(null), [project?.projectId, enabled]);
  useEffect(
    () => () => {
      if (followRef.current) clearTimeout(followRef.current.timer);
    },
    [],
  );

  const shown = useMemo(() => applyDraft(project, draft), [project, draft]);
  return { project: shown, editing: wrapped };
}
