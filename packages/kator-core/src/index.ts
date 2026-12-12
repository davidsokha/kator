export {
  CoreValidationError,
  addRationalTime,
  assertHalfOpenInterval,
  assertWithinSourceBounds,
  compareRationalTime,
  convertRationalTime,
  createRationalTime,
  formatMediaFragmentSeconds,
  intervalsAdjacent,
  intervalsOverlap,
  rationalTimeToSeconds,
  secondsToRationalTime,
  subtractRationalTime,
  type RationalRoundingMode,
} from './timing.js';

export {
  computeCompositionDuration,
  parseFilmComposition,
  reconstructRationalSeconds,
  serializeFilmComposition,
  type ParsedClip,
  type ParsedFilmDocument,
  type ParsedTrack,
  type TimebaseSpec,
} from './film.js';

export {
  STAGE_SIDE_MAX,
  STAGE_SIDE_MIN,
  toStageSide,
  canonicalJson,
  validateAndCompileEditBatch,
  validateEditCommand,
  validateEditRequest,
  type CompiledEditResult,
} from './commands.js';

export { invertEditCommands } from './inverse.js';

export {
  compileAndLintRoughCut,
  lintRoughCutComposition,
  type AssembleRoughCutPlan,
  type RoughCutAssemblyResult,
  type RoughCutMode,
  type RoughCutOverlayPlan,
  type RoughCutRepairSummary,
  type RoughCutSegmentPlan,
} from './rough-cut.js';

export {
  buildProposalComparison,
  type ProposalClipSummary,
  type ProposalComparison,
  type ProposalLockConflict,
  type ProposalMovedClip,
  type ProposalOverrideChange,
  type ProposalTemplateChange,
  type ProposalTrackChange,
  type ProposalTrimmedClip,
} from './proposal-diff.js';

export { inferTrackKind, inferMediaKind, SUPPORTED_MEDIA } from './media-kind.js';

export { TEMPLATE_FONT } from './template-font.js';
export {
  DEFAULT_CALLOUT_ANCHOR,
  TEMPLATE_ANCHORS,
  TEMPLATE_DURATION_ATTR,
  TEMPLATE_FADE_SECONDS,
  TEMPLATE_MIN_STAGE_SIDE,
  TEMPLATE_RENDERER_VERSION,
  layoutTemplate,
  measureTemplateText,
  normalizeTemplateProps,
  parseTemplateShot,
  renderTemplateShot,
  resolveTemplateDurationSeconds,
  templateDurationSeconds,
  templateFadeSeconds,
  templateFontCovers,
  templateOpacity,
  type TemplateAnchor,
  type TemplateBox,
  type TemplateLayout,
  type TemplateProps,
  type TemplateShot,
  type TemplateTextLine,
} from './templates.js';
