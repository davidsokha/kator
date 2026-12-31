import { useI18n } from '../i18n/index.js';
import { CaptionsIcon, FileTextIcon, MicrophoneIcon } from '../ui/icons.js';
import { ToggleButton } from '../ui/primitives.js';
import type { RightPanelTab } from './workspace-store.js';

/** Panels opened from the row above the preview. They show beside it. */
export type ToolPanelId = Extract<RightPanelTab, 'captions' | 'transcript' | 'voice'>;

/** Closing a panel from inside it returns focus to the button that opens it. */
export const toolPanelButtonId = (panel: ToolPanelId) => `kator-panel-button-${panel}`;

const TOOL_PANELS = {
  captions: { labelKey: 'right.tab.captions', Icon: CaptionsIcon },
  transcript: { labelKey: 'right.tab.transcript', Icon: FileTextIcon },
  voice: { labelKey: 'right.tab.voice', Icon: MicrophoneIcon },
} as const;

export interface PanelButtonsProps {
  /** The side panels that can be opened here, in order. */
  readonly panels: readonly ToolPanelId[];
  readonly openPanel: ToolPanelId | null;
  readonly onToggle: (panel: ToolPanelId) => void;
}

export function PanelButtons({ panels, openPanel, onToggle }: PanelButtonsProps) {
  const { t } = useI18n();
  return (
    <div
      className="kator-preview-panel-buttons"
      role="toolbar"
      aria-label={t('preview.panelsAria')}
    >
      {panels.map((panel) => {
        const { labelKey, Icon } = TOOL_PANELS[panel];
        return (
          <ToggleButton
            key={panel}
            id={toolPanelButtonId(panel)}
            variant="ghost"
            size="sm"
            className="kator-btn--icon"
            pressed={openPanel === panel}
            onPressedChange={() => onToggle(panel)}
            aria-label={t(labelKey)}
            title={t(labelKey)}
          >
            <Icon size={16} />
          </ToggleButton>
        );
      })}
    </div>
  );
}
