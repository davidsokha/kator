import type { WorkspaceDraft } from './clip-draft.js';
import type { EditPlan, PlannedEdit } from './edit-planning.js';
import { KeyframeControls, type KeyframeTools } from './KeyframeControls.js';
import { LookSection } from './LookSections.js';
import type { SubmitEditOptions } from './optimistic-edit.js';
import { PositionSection } from './PictureSections.js';
import { ShapeSection } from './ShapeSection.js';
import type { TimelineClipView, WorkspaceProjectView } from './workspace-store.js';

/** Place, movement, mask, opacity and blending of a title, with the controls that pictures have. */
export function TitleSections({
  project,
  clip,
  disabled,
  onDraft,
  onSubmitEdit,
  keyframeTools,
}: {
  readonly project: WorkspaceProjectView;
  /** As it is at the playhead. */
  readonly clip: TimelineClipView;
  readonly disabled: boolean;
  readonly onDraft: (draft: WorkspaceDraft | null) => void;
  readonly onSubmitEdit: (plan: PlannedEdit, options?: SubmitEditOptions) => Promise<unknown>;
  readonly keyframeTools?: KeyframeTools | undefined;
}) {
  const onSend = (plan: EditPlan) => {
    if (plan.ok) void onSubmitEdit(plan);
    onDraft(null);
  };
  const common = { project, clip, disabled, onSend };
  return (
    <>
      <PositionSection {...common} onDraft={onDraft} keyframeTools={keyframeTools} />
      <ShapeSection
        {...common}
        onCommitText={(plan) => onSubmitEdit(plan, { waitForCommit: true })}
        onDraft={onDraft}
        keyframeTools={keyframeTools}
      />
      <LookSection
        part="appearance"
        project={keyframeTools?.saved ?? project}
        clip={clip}
        disabled={disabled}
        onSend={onSend}
        onDraft={onDraft}
      >
        <KeyframeControls {...common} group="opacity" tools={keyframeTools} />
      </LookSection>
    </>
  );
}
