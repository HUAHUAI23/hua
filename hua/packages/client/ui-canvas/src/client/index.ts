import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { ClientSessionContext } from '@deepseek-ai/dsh-client-ui-input-trigger/client'
import type {} from '@deepseek-ai/dsh-client-ui-reference/client'
import { StoryReference, storyReferenceRule } from './story-reference.tsx'
import type { AssetView } from '@hua/story-assets/types'
import { MediaObjectIdSchema } from '@hua/contracts'
import { Mirror } from './mirror.ts'
import { arrangeReferences, listMentionDocuments } from './mention-menu.ts'
import { Service, type Context } from '@deepseek-ai/cordis'
import type {} from '@hua/ui-layout/client'
import { generationEn, generationZh, kitEn, kitZh } from '@hua/ui-kit/client'
import type { PromptAbility } from '@hua/ui-settings-models/client'
import { PromptMenu } from './prompt-menu.tsx'
import type {} from '@hua/ui-media/client'
import type {} from '@hua/canvas-yjs/remote'
import type {} from '@hua/documents/remote'
import type {} from '@hua/story-assets/remote'
import type { CanvasId } from '@hua/ids'
import type { DocumentId, DocumentScope } from '@hua/documents/types'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import imageRemote from '@hua/ui-canvas/remote'
import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import {
  CanvasEdgeProvider,
  ContinuationCanvasEdge,
  MediaCanvasEdge,
  ReferenceCanvasEdge,
  canvasEdgeTypes,
  type CanvasEdgeContextValue,
} from './canvas-edges.tsx'
import {
  INPUT_HANDLE_ID,
  OUTPUT_HANDLE_ID,
  collectCanvasGraphViolations,
  countNodeSlotEffectiveItems,
  effectiveNodeOutputCount,
  isCanvasEdgeIncompatible,
  mediaSlotsForNodeType,
  projectCanvasEdgeToFlowEdge,
  resolveModelCapabilities,
  resolveNodeHandles,
  sourceMediaKindOf,
  validateConnectionAttempt,
  type CanvasEdgeKind,
  type CanvasFlowEdge,
  type CanvasFlowEdgeData,
  type ConnectionAttemptInput,
  type ConnectionRejectionReason,
  type ConnectionValidationResult,
  type MediaSlotDescriptor,
  type SlotLabelKey,
  type SlotMediaKind,
} from './connection-policy.ts'
import {
  collectDownstreamRunnablePlan,
  continuationRunOrder,
  continuationSourceOf,
  continuationsOf,
  hasDownstreamRunnableNodes,
  isRunnableCanvasNodeType,
  resolveContinuationPreview,
  type ContinuationPreviewInfo,
  type DownstreamRunnablePlan,
} from './continuation.ts'
import {
  NodeUiRegistry,
  defaultMediaUrlFor,
  type CanvasComposerProps,
  type CanvasMediaVariant,
  type CanvasNodeRuntimeState,
  type CanvasNodeUiProps,
  type CanvasTranslate,
  type HandleSpec,
  type NodeUiDefinition,
  type RunStateSyncStatus,
} from './node-registry.ts'
import {
  CanvasNodeProvider,
  RegisteredNodeView,
  TextNodeCard,
  buildNodeTypes,
  createDefaultNodeUiRegistry,
  textNodeDefinition,
  type CanvasNodeContextValue,
} from './node-renderer.tsx'
import {
  VideoGenerationCard,
  formatVideoDuration,
  resolveVideoMediaId,
  summarizePrompt,
  videoNodeDefinition,
} from './video-node.tsx'
import {
  DocumentRefNodeCard,
  documentRefNodeDefinition,
  isDocumentNotFoundError,
  summarizeDocumentContent,
  type CanvasDocumentBridge,
  type DocumentRefLoadResult,
  type DocumentRefSummary,
} from './document-ref-node.tsx'
import {
  GroupNodeCard,
  groupNodeDefinition,
  summarizeGroupRun,
  type GroupRunSummary,
} from './group-node.tsx'
import {
  applyGroupDragChanges,
  canGroupSelection,
  getGroupDescendantIds,
  isGroupNodeType,
  projectGroupedGraph,
} from './group-layout.ts'
import {
  alignSelectionPositions,
  canAlignSelection,
  resolveAlignableCards,
  type NodeAlignMode,
} from './node-alignment.ts'
import {
  CANVAS_NODE_REFERENCE_SOURCE,
  CANVAS_NODE_USER_TEXT_RULE_ID,
  CanvasNodeReference,
  canvasNodeReferenceRule,
  createCanvasNodeTriggerSource,
  extractCanvasNodeMentions,
  formatCanvasNodeMention,
  normalizeCanvasNodeTitle,
  parseCanvasNodeMention,
  toCanvasNodeReferenceInsert,
  type CanvasNodeMentionMatch,
  type CanvasNodeMentionTarget,
  type CanvasNodeReferenceData,
  type CanvasNodeTriggerSourceOptions,
} from './node-reference.tsx'
import {
  imageModelToParamsUi,
  isFieldValueCompatible,
  parseSelectOptionValue,
  reconcileModelParams,
  resolveEffectiveParamFields,
  resolveFieldValue,
  validateModelParams,
  type ModelParamValidationResult,
} from './model-params.ts'
import { ModelParamsForm, type ModelParamsFormProps } from './model-params-form.tsx'
import { GenerationComposer, localizeGenerationError } from './generation-composer.tsx'
import {
  VersionGallery,
  type VersionGalleryProps,
} from './version-gallery.tsx'
import {
  buildNodeVersionGallery,
  buildVersionViewerRequest,
  formatVersionLabel,
  resolveEffectiveMediaId,
  versionSelectionKey,
  type EffectiveOutputMode,
  type NodeVersionGalleryItem,
  type NodeVersionGalleryModel,
} from './version-gallery-model.ts'
import {
  NodeRunOverlay,
  resolveDisplayRunStatus,
  type DisplayNodeRunStatus,
  type NodeRunOverlayProps,
} from './node-run-overlay.tsx'
import {
  createNodeRuntimeStore,
  isBusyRuntimeState,
  isSettledNodeRunStatus,
  type NodeRuntimeStore,
  type SetRemoteRuntimeOptions,
} from './node-runtime.ts'
import type {
  CanvasFlowActions,
  CanvasFlowRunHandle,
  CanvasGroupRunProgress,
  CanvasNodeRunStateUpdate,
  CanvasNodeRunStatus,
  ConnectCanvasEdgeRequest,
  DisconnectCanvasEdgeRequest,
  GenerationModelOption,
  ModelFrameSelector,
  ModelMediaCapabilities,
  ModelParamField,
  ModelParamJsonValue,
  ModelParamOption,
  ModelParamValue,
  ModelParamsUi,
  RunCanvasDownstreamRequest,
} from '../types.ts'
import type { Images } from './preview-host.ts'
import { Surface, type CanvasGenerationBridge } from './surface.tsx'
import { sameJsonValue, sameSelectedOutput } from './pending-edits.ts'
import type { Actions } from './sync.ts'

export {
  INPUT_HANDLE_ID,
  OUTPUT_HANDLE_ID,
  CanvasEdgeProvider,
  ContinuationCanvasEdge,
  MediaCanvasEdge,
  ReferenceCanvasEdge,
  canvasEdgeTypes,
  collectCanvasGraphViolations,
  countNodeSlotEffectiveItems,
  effectiveNodeOutputCount,
  isCanvasEdgeIncompatible,
  mediaSlotsForNodeType,
  projectCanvasEdgeToFlowEdge,
  resolveModelCapabilities,
  resolveNodeHandles,
  sourceMediaKindOf,
  validateConnectionAttempt,
  collectDownstreamRunnablePlan,
  continuationRunOrder,
  continuationSourceOf,
  continuationsOf,
  hasDownstreamRunnableNodes,
  isRunnableCanvasNodeType,
  resolveContinuationPreview,
  CANVAS_NODE_REFERENCE_SOURCE,
  CANVAS_NODE_USER_TEXT_RULE_ID,
  CanvasNodeReference,
  canvasNodeReferenceRule,
  createCanvasNodeTriggerSource,
  extractCanvasNodeMentions,
  formatCanvasNodeMention,
  normalizeCanvasNodeTitle,
  parseCanvasNodeMention,
  toCanvasNodeReferenceInsert,
  NodeUiRegistry,
  defaultMediaUrlFor,
  CanvasNodeProvider,
  RegisteredNodeView,
  TextNodeCard,
  buildNodeTypes,
  createDefaultNodeUiRegistry,
  textNodeDefinition,
  VideoGenerationCard,
  formatVideoDuration,
  resolveVideoMediaId,
  summarizePrompt,
  videoNodeDefinition,
  GroupNodeCard,
  groupNodeDefinition,
  DocumentRefNodeCard,
  documentRefNodeDefinition,
  isDocumentNotFoundError,
  summarizeDocumentContent,
  summarizeGroupRun,
  applyGroupDragChanges,
  canGroupSelection,
  getGroupDescendantIds,
  isGroupNodeType,
  projectGroupedGraph,
  alignSelectionPositions,
  canAlignSelection,
  resolveAlignableCards,
  type NodeAlignMode,
  ModelParamsForm,
  GenerationComposer,
  localizeGenerationError,
  VersionGallery,
  buildNodeVersionGallery,
  buildVersionViewerRequest,
  formatVersionLabel,
  resolveEffectiveMediaId,
  versionSelectionKey,
  NodeRunOverlay,
  resolveDisplayRunStatus,
  createNodeRuntimeStore,
  isBusyRuntimeState,
  isSettledNodeRunStatus,
  imageModelToParamsUi,
  isFieldValueCompatible,
  parseSelectOptionValue,
  reconcileModelParams,
  resolveEffectiveParamFields,
  resolveFieldValue,
  validateModelParams,
}
export type {
  CanvasEdgeContextValue,
  CanvasEdgeKind,
  CanvasFlowActions,
  CanvasFlowEdge,
  CanvasFlowEdgeData,
  CanvasFlowRunHandle,
  CanvasDocumentBridge,
  CanvasGroupRunProgress,
  CanvasGenerationBridge,
  CanvasComposerProps,
  CanvasMediaVariant,
  CanvasNodeContextValue,
  CanvasNodeMentionMatch,
  CanvasNodeMentionTarget,
  CanvasNodeReferenceData,
  CanvasNodeRunStateUpdate,
  CanvasNodeRunStatus,
  CanvasNodeRuntimeState,
  CanvasNodeTriggerSourceOptions,
  CanvasNodeUiProps,
  CanvasTranslate,
  ConnectCanvasEdgeRequest,
  ConnectionAttemptInput,
  ConnectionRejectionReason,
  ConnectionValidationResult,
  ContinuationPreviewInfo,
  DisconnectCanvasEdgeRequest,
  DisplayNodeRunStatus,
  DocumentRefLoadResult,
  DocumentRefSummary,
  DownstreamRunnablePlan,
  GenerationModelOption,
  GroupRunSummary,
  HandleSpec,
  MediaSlotDescriptor,
  ModelFrameSelector,
  ModelMediaCapabilities,
  ModelParamField,
  ModelParamJsonValue,
  ModelParamOption,
  ModelParamValidationResult,
  ModelParamValue,
  ModelParamsFormProps,
  ModelParamsUi,
  NodeRunOverlayProps,
  NodeRuntimeStore,
  NodeUiDefinition,
  NodeVersionGalleryItem,
  NodeVersionGalleryModel,
  EffectiveOutputMode,
  RunCanvasDownstreamRequest,
  RunStateSyncStatus,
  SlotLabelKey,
  SlotMediaKind,
  VersionGalleryProps,
  SetRemoteRuntimeOptions,
}

const en = {
  ...kitEn,
  realPersonMode: 'Real person mode', reviewRetry: 'Enable real person mode and retry',
  reviewHint: 'Register first and last frames and reference images with the provider before generating a video to reduce face-related blocks.',
  reviewMissing: 'Set up media registration on your own video connection first.',
  reviewNotSupported: 'This model cannot register images. Choose a supported video model.',
  reviewConfigure: 'Set up media registration',
  canvasSettings: 'Canvas settings', generationDefaults: 'Generation defaults', promptPackages: 'Prompt packages',
  generationDefaultsHint: 'You and the assistant share these defaults. Changing a parameter selects the current model.',
  defaultImage: 'Image generation', defaultVideo: 'Video generation', followModel: 'Automatic',
  missingDefault: 'This model is unavailable. Choose another model or restore the connection.',
  defaultsError: 'Could not save canvas settings. Please try again.',
  referenceDuration: 'Reference duration',
  referenceDurationRange: 'Reference duration · {range} s. Applies to manually created nodes only. The assistant sets each shot separately.',
  cloud_queued: 'Queued',
  cloud_running: 'Generating',
  cloud_cancel_pending: 'Cancelling',
  cloud_reconciling: 'Checking charges',
  cloud_downloading: 'Retrieving result',
  cloud_expired: 'Result expired',
  cloud_download_failed: 'Retrieval failed',
  cloud_succeeded: 'Saved to library',
  cloud_failed: 'Generation failed',
  cloud_unknown: 'Status unconfirmed',
  cloud_cancelled: 'Cancelled',
  cloudHint_queued: 'Wait for a slot or cancel in the task queue.',
  cloudHint_running: 'Check progress in the task queue.',
  cloudHint_cancel_pending: 'Wait for confirmation before starting again.',
  cloudHint_reconciling: 'Check your transactions before submitting again.',
  cloudHint_downloading: 'Wait for the result to appear in your library.',
  cloudHint_expired: 'Check your local media library for a saved copy.',
  cloudHint_download_failed: 'Retry retrieval without generating or paying again.',
  cloudHint_offline: 'Offline. Reconnect to resume this task.',
  cloudHint_signed_out: 'Signed out. Sign in with the original account to resume.',
  cloudHint_account_mismatch: 'Account changed. Switch back to resume this task.',
  cloudHint_environment_mismatch: 'Reconnect to the original cloud environment to resume.',
  retrieveAgain: 'Retry retrieval',
  newNode: 'New node', addVideo: 'Generate video', addLocalUpload: 'Local upload', addText: 'Text', addGroup: 'Group',
  addImageHint: 'Create images from text or media.', addVideoHint: 'Create video from text or media.',
  mediaWriteFailed: 'Some files could not be added to the canvas. Retry the missing files.',
  mediaUnavailable: 'Media service unavailable. Try again later.',
  mediaFfmpegUnavailable: 'Media service unavailable. For audio or video, check or repair the bundled FFmpeg component.',
  downloadMedia: 'Download', retryDownload: 'Could not read the file type. Retry', importingMedia: 'Importing media…', mediaImportFailed: 'Some files could not be imported. Check the format and size and try again.',
  addAudio: 'Audio', addAudioHint: 'Choose an audio file to use as a reference.',
  addLocalUploadHint: 'Upload an image, video or audio file as a reusable source node.', addTextHint: 'Add a note to the canvas.',
  addGroupHint: 'Keep related nodes together and run them all in connection order. Groups can contain groups.',
  viewHistory: 'View task history', closeHistory: 'Close history', historyTitle: 'Task history', historyMore: 'Load more',
  historyHint: 'Show the latest successful output automatically.', historyFailed: 'Could not load task history.',
  fullscreen: 'View fullscreen', noPreview: 'No media to preview', replaceMedia: 'Replace media',
  saveAsset: 'Save to story assets', savedAsset: 'Saved to story assets', assetHint: 'Save this image for reuse in this canvas or project.',
  saveVoice: 'Save as character voice', newCharacter: 'New character', voiceLabel: 'Voice', primaryVoice: 'Primary voice',
  recordingFailed: 'Could not save the recording. Check the asset and try again.',
  saveVideo: 'Save video clip', videoLabel: 'Video', newAsset: 'New asset',
  videoHint: 'For preview and chat references only.', videoSaveFailed: 'Could not save this video. Check the asset and try again.', assetName: 'Name', assetType: 'Category', assetDescription: 'Description',
  assetCharacter: 'Character', assetScene: 'Scene', assetProp: 'Prop', saveImage: 'Save', savingImage: 'Saving…',
  assetFailed: 'Could not save the image. Check the name and try again.', assetPartial: 'Asset created. Retry to attach the image.',
  fitContents: 'Fit to contents',
  nodeActions: 'Node actions', copyNodes: 'Copy', pasteNodes: 'Paste nodes or media', duplicateNodes: 'Duplicate', downloadNode: 'Download original', detachNode: 'Remove from group', runNodeAction: 'Run node', copiedNodes: 'Nodes copied',
  insertAssetRef: 'Insert @asset', noStoryAssets: 'No story assets in this workspace yet', expandPrompt: 'Expand prompt editor',
  expandText: 'Expand text editor', expandMore: 'Read more', characterCount: '{count} characters',
  copyAll: 'Copy all', copiedText: 'Copied', copyFailed: 'Copy failed. Select the text and copy it manually.',
  annotateImage: 'Annotate', markSelect: 'Select', markPen: 'Pen', markEllipse: 'Ellipse', markBox: 'Box', markArrow: 'Arrow',
  markText: 'Text', markRed: 'Red', markYellow: 'Yellow', markGreen: 'Green', markBlue: 'Blue', markWhite: 'White', markBlack: 'Black',
  markThin: 'Thin', markMedium: 'Medium', markBold: 'Thick', markUndo: 'Undo', markRedo: 'Redo', markDelete: 'Delete',
  markHint: 'Enter to add or select · Arrows to move · Esc to cancel', markContent: 'Annotation text', markCanvas: 'Annotation area',
  markHandoff: 'Ask the assistant to edit', markSave: 'Save version', markRetry: 'Retry handoff',
  markFailed: 'Could not save. Check the original image and try again', markReferenceFailed: 'Version saved. Open the conversation and retry the handoff',
  markLimit: 'Too many strokes or points. Remove a mark or use a shorter stroke',
  markBase: 'Original', markGuide: 'Annotated guide',
  markPrompt: 'Please make the annotated changes. Inspect both images with media_view. Use only the original as the generation input. The annotated image is guidance only. Exclude all annotation lines and text from the result.',
  markNoVision: 'The current model cannot view images. Text instructions are included. Switch to a vision model for visual details.',
  markWarning: 'This image contains annotations. Use it with the marks in downstream tasks?',
  collage: 'Collage', collageCreate: 'Create collage', collagePreview: 'Collage preview', collageLayout: 'Layout',
  collageRow: 'Row', collageColumn: 'Column', collageGrid: 'Grid', collageGap: 'Spacing (px)',
  collageColor: 'Background color', collageTransparent: 'Transparent background', collageShowNames: 'Show names below images',
  collageOrder: 'Drag or use ↑ and ↓ to reorder', collageOriginals: 'A new image will be added beside the originals.',
  collageSkipped: 'Skipped {count} without images', collageMeasuring: 'Measuring images…',
  collageInvalidGap: 'Enter a whole number from 0 to 512.', collageCountLimit: 'Select up to {count} images.',
  collageSizeLimit: 'Limit of {edge} px per side and {pixels} pixels total. Change the layout or select fewer images.',
  collageFailed: 'Check that the originals are available and unchanged, then reopen the collage.',
  collageChanged: 'Sources changed · Rebuild collage',
  cropImage: 'Crop', cropRatio: 'Aspect ratio', cropRatioFree: 'Free', cropRatioOriginal: 'Original',
  cropReset: 'Reset', cropOriginalDimensions: 'Original {width} × {height} px',
  cropSelectionLabel: 'Crop selection ({width} × {height} px)', cropLoadingImage: 'Loading image…',
  cropBelowVideoMin: 'Cropped size ({width} × {height} px) is smaller than {model} minimum input ({minWidth} × {minHeight} px)',
  cropSaveFailed: 'Could not save cropped image. Check local media availability and try again',
  cropKeyboardHint: 'Arrow keys nudge · Shift+Arrow 10 px · Esc cancel',
  confirmCrop: 'Apply crop', croppingImage: 'Cropping…',
  alignNodes: 'Align selected nodes', alignLeft: 'Align left', alignCenterX: 'Align horizontal center', alignRight: 'Align right',
  alignTop: 'Align top', alignCenterY: 'Align vertical center', alignBottom: 'Align bottom',
  distributeX: 'Distribute horizontally', distributeY: 'Distribute vertically',
  deleteNodes: 'Delete', nodesRemoved: 'Nodes deleted', undoRemoval: 'Undo',
  undoImage: 'Undo creation', preview: 'Node preview', temporary: 'Preview drafts are temporary', noModel: 'No image model available.', close: 'Close', image: 'Generate image', upload: 'Upload',
  draftPrompt: 'Describe the image you want', draftAdd: 'Add to canvas',
  composeImage: 'Describe the image you want to create…', composeVideo: 'Describe the scene, movement and camera…',
  resolution: 'Resolution', ratio: 'Aspect ratio', durationSeconds: 'Duration',
  count: 'Image count', automatic: 'Auto', noAdvanced: 'No advanced parameters for this model.',
  noCompatible: 'No compatible models for these inputs.', layerDecomposition: 'Layer decomposition', maxImages: 'Max images',
  textRecognition: 'Text recognition', background: 'Background', optimizePromptMode: 'Prompt optimization',
  outputFormat: 'Output format', watermark: 'Watermark', generateAudio: 'Generate audio',
  returnLastFrame: 'Return last frame', webSearch: 'Web search', cameraFixed: 'Fixed camera',
  serviceTier: 'Service tier', omniReferenceTaskType: 'Video task type', personGeneration: 'Person generation',
  imageSearch: 'Image search', includeThoughts: 'Include thoughts', thinkingLevel: 'Thinking level',
  referenceMode: 'Reference', editMode: 'Edit', extendMode: 'Extend',
  low: 'Low', medium: 'Medium', high: 'High',
  minimal: 'Minimal', allow_adult: 'Adults only', allow_all: 'Allow all',
  dont_allow: 'None', opaque: 'Opaque', transparent: 'Transparent',
  fast: 'Fast', standard: 'Standard', defaultOption: 'Default',
  flex: 'Flex', oneImage: 'Add exactly one input image.', needVideo: 'Add a reference video.',
  incompatiblePersonGeneration: 'Set person generation to Auto in advanced parameters for the current inputs.',
  firstFrameRatio: 'Set the aspect ratio to Auto when using a first frame.',
  audioNeedsVisualReference: 'Add a reference image or video to use reference audio.',
  referenceImageDuration: 'Set the duration to {seconds} seconds to use reference images.',
  needReference: 'Add a reference image, video or audio clip.',

  ambiguousAsset: 'Choose a reference for this shared name', nodeSection: 'Canvas nodes', documentSection: 'Documents', storySection: 'Story assets', assetPicker: 'Assets', noAssets: 'No matching media yet.', assetsFailed: 'Could not load assets. Try again.',
  batchActions: 'Batch actions', runSelected: 'Run selected nodes', reorderMedia: 'Drag to reorder or drag away to remove',
  generate: 'Generate', newerPrompt: 'A new prompt is available.', newerParam: 'New value', keepPrompt: 'Keep mine', viewPrompt: 'Use new version',
  prompt: 'Prompt', model: 'Model', run: 'Run', remove: 'Remove', cancel: 'Cancel',
  invalid: 'Choose a valid PNG, JPEG or WebP image.', submitting: 'Submitting…', cancelling: 'Cancelling…', running: 'Generating…', queued: 'Queued', downloading: 'Preparing result…', cancelled: 'Cancelled', unknown: 'Needs confirmation',
  taskError: 'Generation failed. Check your connection and try again.', succeeded: 'Completed', versions: 'Versions', body: 'Text content',
  size: 'Image size', quality: 'Quality', missing: 'Enter a prompt.',
  add: 'Add text', title: 'Text', fit: 'Fit view', loading: 'Opening canvas…',
  empty: 'Add an image or text node to begin.', offline: 'Canvas disconnected.', retry: 'Reconnect',
  synced: 'Synced', syncing: 'Syncing…', disconnected: 'Offline', unsaved: 'Unsaved',
  miniMap: 'Minimap', zoomPercent: 'Zoom percentage', shortcuts: 'Keyboard shortcuts',
  keyboard_guide_title: "Shortcuts and canvas gestures",
  keyboard_guide_subtitle: "Everything the canvas responds to, grouped by what you are trying to do.",
  keyboard_guide_group_move: "Moving around",
  keyboard_guide_move_pan_scroll: "Pan in any direction",
  keyboard_guide_move_pan_scroll_how: "Scroll / two-finger swipe",
  keyboard_guide_move_pan_drag: "Pan by dragging",
  keyboard_guide_move_pan_drag_how: "Middle- or right-drag",
  keyboard_guide_move_pan_space: "Pan with the left button",
  keyboard_guide_move_pan_space_how: "drag",
  keyboard_guide_move_zoom_scroll: "Zoom",
  keyboard_guide_move_zoom_scroll_how: "scroll / pinch",
  keyboard_guide_move_zoom_in: "Zoom in",
  keyboard_guide_move_zoom_out: "Zoom out",
  keyboard_guide_move_fit: "Fit everything on screen",
  keyboard_guide_move_zoom_exact: "Zoom to an exact percentage",
  keyboard_guide_move_zoom_exact_how: "Click the zoom percentage",
  keyboard_guide_group_select: "Selecting",
  keyboard_guide_select_open: "Open a node's settings",
  keyboard_guide_select_open_how: "Click the node",
  keyboard_guide_select_box: "Select several nodes",
  keyboard_guide_select_box_how: "Left-drag on empty canvas",
  keyboard_guide_select_add_box: "Add more to the selection",
  keyboard_guide_select_add_box_how: "drag a box",
  keyboard_guide_select_add_click: "Add one node to the selection",
  keyboard_guide_select_add_click_how: "click a node",
  keyboard_guide_select_all: "Select all nodes",
  keyboard_guide_select_clear: "Clear the selection",
  keyboard_guide_select_clear_how: "or click empty canvas",
  keyboard_guide_group_edit: "Editing",
  keyboard_guide_edit_undo: "Undo",
  keyboard_guide_edit_redo: "Redo",
  keyboard_guide_edit_delete: "Delete what is selected",
  keyboard_guide_edit_move: "Move a node",
  keyboard_guide_edit_move_how: "Drag it",
  keyboard_guide_edit_connect: "Connect two nodes",
  keyboard_guide_edit_connect_how: "Drag from a node edge",
  keyboard_guide_edit_add: "Add a node",
  keyboard_guide_edit_add_how: "Double-click or right-click empty canvas",
  keyboard_guide_group_chat: "In the chat box",
  keyboard_guide_chat_send: "Send",
  keyboard_guide_chat_newline: "New line without sending",
  keyboard_guide_chat_command: "Open the command menu",
  keyboard_guide_chat_escape: "Close the command menu",
  keyboard_guide_note: "Shortcuts stay out of the way while you are typing: nothing here fires when the focus is in a text field, a menu, or a panel.",
  failed: 'Could not save the change.', zoomIn: 'Zoom in', zoomOut: 'Zoom out',
  agentBadge: 'Agent', agentEditing: 'Assistant editing', planBadge: 'Plan',
  agentCreated: 'Created by Agent', agentModified: 'Modified by Agent',
  planCreated: 'Created by Plan', planModified: 'Modified by Plan',
  sourceConversation: 'Conversation', sourceToolCall: 'Tool call', sourcePlanRun: 'Plan run',
  locateConversation: 'Locate in conversation',
  locatingConversation: 'Locating…',
  locateNotFound: 'Source message missing. The conversation may have been deleted.',
  locateSessionFailed: 'The source conversation may have been deleted or is unavailable.',
  imageEmpty: 'No image output yet', previewFailed: 'Preview unavailable',
  generationFailed: 'Generation failed', contentRejected: 'Content rejected', personRejected: 'Real person detected',
  editRejectedPrompt: 'Revise the prompt or references and try again.',
  editRejectedPerson: 'Replace the reference containing a real person.',
  noModelSelected: 'No model selected', videoEmpty: 'No video output yet',
  videoPromptEmpty: 'No prompt yet', videoFailed: 'Video generation failed',
  videoPosterLoading: 'Loading cover…',
  sendToAgent: 'Send to Agent', mentionThisOnly: 'Mention this node only',
  nodeContextMenu: 'Node actions', selectionActions: 'Selected node actions',
  selectedCount: 'nodes selected',
  referenceFailed: 'Could not insert node reference into the conversation.',
  advancedParams: 'Advanced parameters', selectModel: 'Select a model',
  missingModel: 'Select a model to run.', modelGone: 'Model unavailable', modelUnavailable: 'Model unavailable. Turn its plugin back on, or choose another model.',
  statusPaused: 'Paused',
  ...generationEn,
  noVideoModel: 'No video model available.',
  referenceVideoRequiresHttps: 'This model requires a public HTTPS URL for reference videos. Remove the video or use an image instead.',
  invalidParams: 'Check model parameters before running.',
  sourceOwn: 'My connections', sourceCloud: 'Cloud AI', switchSource: 'Change source', accountSettings: 'Account settings',
  sendsMedia: 'Sends the prompt and selected references.', fetchingPrice: 'Getting estimate…',
  estimatedCost: 'Est. {amount} credits', priceFailed: 'Could not get an estimate.', retryPrice: 'Retry estimate',
  priceMissing: 'No price for this model or configuration. Select another one.',
  sourceFailed: 'Could not load the model source. Check your settings.',
  configureModels: 'Set up models',
  noConnection: 'No available model connection. Configure a connection in settings.',
  unknownRetryWarning: 'Previous run outcome is unconfirmed and may still be billed. Confirm before running again to avoid duplicate charges.',
  confirmUnknownRetry: 'Confirm retry risk',
  syncingRunState: 'Syncing run state…',
  runStateSyncFailed: 'Could not load run state. Retry before running.',
  retrySync: 'Retry',
  recheckConnection: 'Recheck connection',
  versionEmpty: 'No generated versions yet.',
  effectiveAuto: 'Using latest result',
  followLatest: 'Use latest result',
  selectVersion: 'Switch to',
  openInViewer: 'Open in viewer',
  versionSelectFailed: 'Could not switch output version.',
  thumbUnavailable: 'Thumbnail unavailable',
  videoOutput: 'Video',
  imageOutput: 'Image',
  createGroup: 'Group',
  joinGroup: 'Add to group',
  ungroup: 'Ungroup',
  collapseGroup: 'Collapse group',
  expandGroup: 'Expand group',
  groupMembers: 'nodes',
  groupRunnableMembers: 'runnable',
  renameGroup: 'Rename group', groupName: 'Group name', saveName: 'Save',
  renameFailed: 'Could not save. Check the current group name and try again.',
  runGroup: 'Run group',
  cancelGroupRun: 'Cancel run',
  groupRunning: 'Running',
  groupFailed: 'Failed',
  groupMissingInputs: 'Finish these nodes outside the group first: {names}',
  selectionMissingInputs: 'Finish these unselected nodes first: {names}',
  groupRunError: 'Could not start group run.',
  groupCancelError: 'Could not cancel group run.',
  docRefLabel: 'Document',
  docKindScript: 'Script',
  docKindStoryboard: 'Storyboard',
  docKindText: 'Text',
  docRefStale: 'Upstream updated',
  docRefOpen: 'Open document',
  docRefLoading: 'Loading document summary…',
  docRefEmptySummary: 'Empty document',
  docRefUnavailable: 'This content is unavailable.',
  docRefDeletedTitle: 'Document unavailable',
  docRefDeletedHint: 'This document was deleted or moved and can no longer be opened.',
  docRefError: 'Could not load document summary.',
  skipped: 'Skipped',
  skippedDetail: 'Skipped because an upstream node failed.',
  retryRun: 'Retry',
  runStateFailed: 'Failed',
  unknownConfirmTitle: 'Confirm retry',
  unknownConfirmBody: 'The provider may already have accepted this task. Confirm to submit a new retry, which may incur duplicate charges.',
  unknownConfirmAction: 'Confirm and retry',
  upstreamFailed: 'Skipped because an upstream node failed.',
  taskDeadlineExceeded: 'Generation timed out. Try again.',
  mediaUploadTimeout: 'Media upload timed out. Check your connection or try a smaller file.',
  taskDownloadFailed: 'Failed to download the generated result. Try again.',
  taskDownloadRecoveryFailed: 'Could not resume downloading the original result. Generate again from the dock if needed.',
  taskResultExpired: 'The generated result expired before download. Retry to generate again.',
  flowCycleError: 'Canvas contains a dependency cycle.',
  flowNoOutput: 'Generation completed without any output.',
  flowStorageFailed: 'Failed to save the generated result locally.',
  slotInputImages: 'Input image',
  slotFirstFrame: 'First frame',
  slotLastFrame: 'Last frame',
  slotReferenceImages: 'Reference image',
  slotReferenceVideos: 'Reference video',
  slotReferenceAudios: 'Reference audio',
  slotUnsupportedBadge: 'Unsupported',
  edgeMedia: 'Media',
  edgeContinuation: 'Continuation',
  edgeReference: 'Reference',
  disconnectEdge: 'Disconnect edge',
  connectionSelfLoop: 'A node cannot connect to itself.',
  connectionGroupUnsupported: 'Connect a node inside the group instead.',
  connectionSourceNotReady: 'Upload a media file before connecting this node.',
  connectionTypeMismatch: 'This node cannot use that kind of media.',
  connectionSlotLimit: 'Limit reached',
  connectionDuplicate: 'These nodes are already connected.',
  continuationTailFrame: 'Upstream tail frame',
  continuationWaitingUpstream: 'Waiting for upstream tail frame',
  continuationTailFrameUnavailable: 'Tail frame preview unavailable',
  handleInput: 'Input',
  handleOutput: 'Output',
  connectionFramesFull: 'The first and last frames are already set. Switch to references to add more images.',
  connectionFirstFrameTaken: 'This video already has a first frame.',
  connectionSelectOutput: 'The source has several images. Choose one there first.',
  connectionCycle: 'This connection would form a loop.',
  mediaUse: 'Media use',
  videoFramesMode: 'First and last frames',
  videoReferencesMode: 'References',
  swapFrames: 'Swap frames',
  otherMedia: 'Other media · {count}',
  otherMediaHint: 'Not used as a first or last frame',
  useContinuation: 'Continue from it',
  useContinuationHint: 'Open on the last frame of {node}',
  useReferenceVideo: 'Use as reference',
  continuationOf: 'Continues {node}',
  continuationWaiting: 'Waiting for {node}',
  continuationWaitingHint: '{node} is being generated. This video opens on its last frame.',
  numberedVideo: 'Video {number}',
  previousVideo: 'Previous video',
  continuationRunTogether: 'Generate both clips starting with “{node}”',
  continuationNoSource: '{node} has no video yet. This video opens on its last frame.',
  continuationStale: '{node} has a new version. This video still opens on the old one.',
  unsupportedInputImages: 'This model does not accept images. Remove them or choose another model.',
  unsupportedFirstFrame: 'This model does not accept a first frame. Remove it or choose another model.',
  unsupportedLastFrame: 'This model does not accept a last frame. Remove it or choose another model.',
  duplicateReference: 'This image is already attached.',
  referenceBusy: 'Wait for the node to finish, then add the reference again.',
  unsupportedReferenceImages: 'This model does not accept reference images. Remove them or choose another model.',
  unsupportedReferenceVideos: 'This model does not accept reference videos. Remove them or choose another model.',
  unsupportedReferenceAudios: 'This model does not accept reference audio. Remove it or choose another model.',
  unsupportedContinuation: 'This model cannot continue another video. Remove the connection or choose another model.',
  framesWithReferences: 'This model cannot use frames and references together. Remove the other media or switch to references.',
  lastFrameNeedsFirst: 'This model needs a first frame when a last frame is set.',
  tooManyMedia: 'Too many media items for this model. Remove some.',
  uploadUpdated: 'Media updated',
  staleBadge: 'Stale',
  staleUpstreamUpdated: 'Upstream version updated',
  generationService: 'Service', autoService: 'Automatic', noReview: 'Not required', reviewLabel: 'Registration',
  reviewImages: '{count} images', reviewSetup: 'Setup required', serviceChanged: 'Service or inputs changed. Confirm again.',
  nodeEstimate: 'Reference price', nodeCredits: 'credits', nodeUnpriced: 'Estimate unavailable', nodePriceUnknown: 'Price unknown',
  rerunNode: 'Rerun',
  rerunDownstream: 'Rerun downstream',
}
const zh: Record<keyof typeof en, string> = {
  ...kitZh,
  realPersonMode: '真人模式', reviewRetry: '开启真人模式后重试',
  reviewHint: '首尾帧或参考图含人物时，先向厂商备案再生成视频，减少被拦截的情况。',
  reviewMissing: '请先在自备密钥的视频连接中配置素材备案。',
  reviewNotSupported: '当前模型不支持图片备案，请换用支持备案的视频模型。',
  reviewConfigure: '设置素材备案',
  canvasSettings: '画布设置', generationDefaults: '生成默认值', promptPackages: '提示词包',
  generationDefaultsHint: '你和助手共用这张画布的生成默认值。调整参数后会固定使用当前模型。',
  defaultImage: '图片生成', defaultVideo: '视频生成', followModel: '自动选择',
  missingDefault: '所选模型暂不可用，请选择其他模型或恢复连接',
  defaultsError: '画布设置未保存，请重试',
  referenceDuration: '参考时长',
  referenceDurationRange: '参考时长可选 {range} 秒。仅用于手动新建节点，助手按每镜内容决定时长。',
  cloud_queued: '排队中',
  cloud_running: '生成中',
  cloud_cancel_pending: '取消中',
  cloud_reconciling: '核对扣费中',
  cloud_downloading: '取回中',
  cloud_expired: '已过期',
  cloud_download_failed: '取回失败',
  cloud_succeeded: '已入库',
  cloud_failed: '生成失败',
  cloud_unknown: '等待确认',
  cloud_cancelled: '已取消',
  cloudHint_queued: '可等候或在任务列表取消',
  cloudHint_running: '可在任务列表查看进度',
  cloudHint_cancel_pending: '请等候取消确认，再决定是否重新生成',
  cloudHint_reconciling: '请查看额度流水，暂勿重复提交',
  cloudHint_downloading: '请稍候，取回后可在媒体库查看',
  cloudHint_expired: '请检查本地媒体库是否已有副本',
  cloudHint_download_failed: '可重新取回，不重新生成、不另扣费',
  cloudHint_offline: '当前离线，联网后可继续原任务',
  cloudHint_signed_out: '已退出登录，请登录原账号继续',
  cloudHint_account_mismatch: '账号已切换，请切回原账号继续',
  cloudHint_environment_mismatch: '请连接原云端环境继续',
  retrieveAgain: '重新取回',
  newNode: '新建节点', addVideo: '生成视频', addLocalUpload: '本地上传', addText: '文本', addGroup: '组',
  addImageHint: '用提示词或输入媒体生成图像。', addVideoHint: '用提示词或媒体生成视频。',
  mediaWriteFailed: '部分素材未能添加到画布，请重新导入缺失的文件。',
  mediaUnavailable: '媒体服务暂不可用，请稍后重试。',
  mediaFfmpegUnavailable: '媒体服务不可用。导入音视频时，请检查或修复应用自带的 FFmpeg 组件。',
  downloadMedia: '下载', retryDownload: '未能读取原件格式，点击重试', importingMedia: '正在导入素材…', mediaImportFailed: '部分文件导入失败，请检查格式和大小后重试。',
  addAudio: '音频', addAudioHint: '选择本地音频文件作为参考音频。',
  addLocalUploadHint: '上传图片、视频或音频，作为可复用的输入节点。', addTextHint: '在画布上添加备注。',
  addGroupHint: '把相关节点放在一起，可按连线顺序运行整组。组里可以再放组。',
  viewHistory: '查看任务历史', closeHistory: '关闭历史', historyTitle: '任务历史', historyMore: '加载更多',
  historyHint: '自动显示最近一次成功生成的结果', historyFailed: '无法读取任务历史',
  fullscreen: '全屏查看', noPreview: '暂无可预览的媒体', replaceMedia: '替换素材',
  saveAsset: '保存到故事资产', savedAsset: '已保存到故事资产', assetHint: '保存当前图片，供本画布或所属项目复用',
  saveVoice: '存为角色声音', newCharacter: '新建角色', voiceLabel: '声音', primaryVoice: '主声音',
  recordingFailed: '无法保存录音，请检查角色后重试',
  saveVideo: '保存视频片段', videoLabel: '视频', newAsset: '新建资产',
  videoHint: '仅用于预览和对话引用', videoSaveFailed: '无法保存视频，请检查资产后重试', assetName: '名称', assetType: '类别', assetDescription: '描述',
  assetCharacter: '角色', assetScene: '场景', assetProp: '道具', saveImage: '保存', savingImage: '保存中…',
  assetFailed: '无法保存图片，请检查名称后重试', assetPartial: '已创建资产，请重试以添加图片',
  fitContents: '适应内容',
  nodeActions: '节点操作', copyNodes: '复制', pasteNodes: '粘贴节点或素材', duplicateNodes: '创建副本', downloadNode: '下载原文件', detachNode: '移出组', runNodeAction: '运行节点', copiedNodes: '已复制节点',
  insertAssetRef: '插入资产', noStoryAssets: '当前工作区暂无故事资产', expandPrompt: '展开编辑提示词',
  expandText: '展开编辑正文', expandMore: '展开全文', characterCount: '{count} 字',
  copyAll: '复制全文', copiedText: '已复制', copyFailed: '复制失败，请选中文字后手动复制。',
  alignNodes: '对齐所选节点', alignLeft: '左对齐', alignCenterX: '水平居中', alignRight: '右对齐',
  alignTop: '顶对齐', alignCenterY: '垂直居中', alignBottom: '底对齐',
  distributeX: '横向均匀排开', distributeY: '纵向均匀排开',
  annotateImage: '标注', markSelect: '选择', markPen: '画笔', markEllipse: '圆圈', markBox: '方框', markArrow: '箭头',
  markText: '文字', markRed: '红色', markYellow: '黄色', markGreen: '绿色', markBlue: '蓝色', markWhite: '白色', markBlack: '黑色',
  markThin: '细', markMedium: '中', markBold: '粗', markUndo: '撤销', markRedo: '重做', markDelete: '删除',
  markHint: '回车添加或选择 · 方向键移动 · Esc 取消', markContent: '输入标注文字', markCanvas: '图片标注区',
  markHandoff: '交给助手修改', markSave: '保存为新版本', markRetry: '重新交给助手',
  markFailed: '保存失败，请确认原图可用后重试', markReferenceFailed: '版本已保存，未能写入输入框，请打开对话后重试',
  markLimit: '标注过多，请删除部分标注或缩短笔画',
  markBase: '原图', markGuide: '标注图',
  markPrompt: '请按图上的标注修改。请用 media_view 查看两张图，仅将原图作为生图底图，标注图仅作修改说明。成品不要保留标注线条和文字。',
  markNoVision: '当前助手模型不支持看图，已保留文字要求。如需识别图形标注，请切换到支持看图的模型',
  markWarning: '这张图带有标注。要让下游任务使用带标注的图片吗？',
  collage: '拼图', collageCreate: '创建拼图', collagePreview: '拼图预览', collageLayout: '排列方式',
  collageRow: '横排', collageColumn: '竖排', collageGrid: '网格', collageGap: '间距（像素）',
  collageColor: '底色', collageTransparent: '透明背景', collageShowNames: '在图片下方显示名称',
  collageOrder: '拖动或按 ↑ ↓ 调整顺序', collageOriginals: '在原图旁创建新图片，保留所有原图。',
  collageSkipped: '已跳过 {count} 个无图节点', collageMeasuring: '正在读取图片尺寸…',
  collageInvalidGap: '请输入 0 到 512 之间的整数。', collageCountLimit: '一次最多拼 {count} 张图片，请减少选择。',
  collageSizeLimit: '单边不能超过 {edge} 像素，总计不能超过 {pixels} 像素。请更换排列方式或减少图片。',
  collageFailed: '请检查原图是否可用或已更换，然后重新打开拼图。', collageChanged: '来源图已更新，重新拼图',
  cropImage: '裁切', cropRatio: '裁切比例', cropRatioFree: '自由', cropRatioOriginal: '原比例',
  cropReset: '重置', cropOriginalDimensions: '原图 {width} × {height} px',
  cropSelectionLabel: '裁切选框（{width} × {height} px）', cropLoadingImage: '正在加载原图…',
  cropBelowVideoMin: '当前裁切尺寸（{width} × {height} px）小于视频模型 {model} 的最低要求（{minWidth} × {minHeight} px）',
  cropSaveFailed: '未能生成裁切版本，请确认原图仍可用后重试',
  cropKeyboardHint: '方向键微调 · Shift+方向键 10 px · Esc 取消',
  confirmCrop: '确定', croppingImage: '裁切中…',
  deleteNodes: '删除', nodesRemoved: '已删除节点', undoRemoval: '撤销',
  undoImage: '撤销新建', preview: '节点预览', temporary: '预览草稿仅本次有效', noModel: '暂无可用的图片模型。', close: '关闭', image: '生成图片', upload: '上传',
  draftPrompt: '描述你想要的图像', draftAdd: '添加到画布',
  composeImage: '描述你想生成的画面…', composeVideo: '描述画面内容、动作与镜头运动…',
  resolution: '分辨率', ratio: '画面比例', durationSeconds: '时长',
  count: '图片数量', automatic: '自动', noAdvanced: '此模型没有高级参数',
  noCompatible: '没有兼容当前输入的模型', layerDecomposition: '图层拆分', maxImages: '最多图片数',
  textRecognition: '文字识别', background: '背景', optimizePromptMode: '提示词优化',
  outputFormat: '输出格式', watermark: '水印', generateAudio: '生成音频',
  returnLastFrame: '返回尾帧', webSearch: '联网搜索', cameraFixed: '固定镜头',
  serviceTier: '服务等级', omniReferenceTaskType: '视频任务类型', personGeneration: '人物生成',
  imageSearch: '图片搜索', includeThoughts: '包含思考过程', thinkingLevel: '思考强度',
  referenceMode: '参考', editMode: '编辑', extendMode: '延长',
  low: '低', medium: '中', high: '高',
  minimal: '最低', allow_adult: '仅成人', allow_all: '全部允许',
  dont_allow: '不允许', opaque: '不透明', transparent: '透明',
  fast: '快速', standard: '标准', defaultOption: '默认',
  flex: '灵活', oneImage: '请添加一张输入图片', needVideo: '请添加参考视频',
  incompatiblePersonGeneration: '当前素材与人物生成设置不匹配，请在高级参数中将人物生成设为自动',
  firstFrameRatio: '使用首帧时，请将画幅比例设为自动',
  audioNeedsVisualReference: '使用参考音频时，请同时添加参考图或参考视频',
  referenceImageDuration: '使用参考图时，请将时长设为 {seconds} 秒',
  needReference: '请添加参考图、视频或音频',

  ambiguousAsset: '素材重名，请选用以下引用', nodeSection: '画布节点', documentSection: '文档', storySection: '故事资产', assetPicker: '资产', noAssets: '暂无可用素材', assetsFailed: '加载资产失败，请重试',
  batchActions: '批量操作', runSelected: '运行选中节点', reorderMedia: '拖动排序，拖远移除',
  generate: '生成', newerPrompt: '提示词有新版本', newerParam: '有新版本', keepPrompt: '保留我的修改', viewPrompt: '使用新版本',
  prompt: '提示词', model: '模型', run: '运行', remove: '移除', cancel: '取消',
  invalid: '请选择有效的 PNG、JPEG 或 WebP 图片。', submitting: '正在提交…', cancelling: '正在取消…', running: '生成中…', queued: '排队中', downloading: '正在准备结果…', cancelled: '已取消', unknown: '等待确认',
  taskError: '生成失败，请检查模型连接后重试。', succeeded: '已完成', versions: '版本', body: '正文',
  size: '图片尺寸', quality: '质量', missing: '请输入提示词。',
  add: '添加文本', title: '文本', fit: '适应视图', loading: '正在打开画布…',
  empty: '添加生图或文本节点以开始创作。', offline: '画布连接已断开。', retry: '重新连接',
  synced: '已同步', syncing: '同步中…', disconnected: '已离线', unsaved: '未保存',
  miniMap: '小地图', zoomPercent: '缩放百分比', shortcuts: '快捷键说明',
  keyboard_guide_title: "快捷键与画布操作",
  keyboard_guide_subtitle: "画布能响应的全部操作，按你想做的事分组。",
  keyboard_guide_group_move: "移动视图",
  keyboard_guide_move_pan_scroll: "任意方向平移",
  keyboard_guide_move_pan_scroll_how: "滚动 / 双指滑动",
  keyboard_guide_move_pan_drag: "拖拽平移",
  keyboard_guide_move_pan_drag_how: "中键或右键拖动",
  keyboard_guide_move_pan_space: "用左键平移",
  keyboard_guide_move_pan_space_how: "拖动",
  keyboard_guide_move_zoom_scroll: "缩放",
  keyboard_guide_move_zoom_scroll_how: "滚动 / 捏合",
  keyboard_guide_move_zoom_in: "放大",
  keyboard_guide_move_zoom_out: "缩小",
  keyboard_guide_move_fit: "全部内容适应屏幕",
  keyboard_guide_move_zoom_exact: "缩放到精确比例",
  keyboard_guide_move_zoom_exact_how: "点击缩放百分比",
  keyboard_guide_group_select: "选择",
  keyboard_guide_select_open: "打开节点设置",
  keyboard_guide_select_open_how: "点击节点",
  keyboard_guide_select_box: "框选多个节点",
  keyboard_guide_select_box_how: "空白处左键拖框",
  keyboard_guide_select_add_box: "追加框选",
  keyboard_guide_select_add_box_how: "拖框",
  keyboard_guide_select_add_click: "把某个节点加进选区",
  keyboard_guide_select_add_click_how: "点击节点",
  keyboard_guide_select_all: "全选节点",
  keyboard_guide_select_clear: "取消选择",
  keyboard_guide_select_clear_how: "或点击空白处",
  keyboard_guide_group_edit: "编辑",
  keyboard_guide_edit_undo: "撤销",
  keyboard_guide_edit_redo: "重做",
  keyboard_guide_edit_delete: "删除选中的内容",
  keyboard_guide_edit_move: "移动节点",
  keyboard_guide_edit_move_how: "直接拖动",
  keyboard_guide_edit_connect: "连接两个节点",
  keyboard_guide_edit_connect_how: "从边缘拖到另一个节点",
  keyboard_guide_edit_add: "添加节点",
  keyboard_guide_edit_add_how: "双击或右键空白处",
  keyboard_guide_group_chat: "在对话框里",
  keyboard_guide_chat_send: "发送",
  keyboard_guide_chat_newline: "换行不发送",
  keyboard_guide_chat_command: "打开命令菜单",
  keyboard_guide_chat_escape: "关闭命令菜单",
  keyboard_guide_note: "打字时快捷键会让路：焦点在文本框、菜单或面板里时，这里的任何一条都不会触发。",
  failed: '无法保存更改。', zoomIn: '放大', zoomOut: '缩小',
  agentBadge: '助手', agentEditing: '助手正在改', planBadge: '计划',
  agentCreated: '由助手创建', agentModified: '由助手修改',
  planCreated: '由计划创建', planModified: '由计划修改',
  sourceConversation: '对话', sourceToolCall: '工具调用', sourcePlanRun: '计划运行',
  locateConversation: '定位到对话消息',
  locatingConversation: '正在定位…',
  locateNotFound: '找不到来源消息，对话可能已删除。',
  locateSessionFailed: '无法打开来源对话，对话可能已删除或暂时不可用。',
  imageEmpty: '暂无图片输出', previewFailed: '预览不可用',
  generationFailed: '生成失败', contentRejected: '内容审核未通过', personRejected: '参考素材含真人',
  editRejectedPrompt: '请修改提示词或参考素材后重新生成',
  editRejectedPerson: '请替换含真人的参考素材',
  noModelSelected: '未选择模型', videoEmpty: '暂无视频输出',
  videoPromptEmpty: '暂无提示词', videoFailed: '视频生成失败',
  videoPosterLoading: '正在加载封面…',
  sendToAgent: '交给助手', mentionThisOnly: '仅 @ 引用此节点',
  nodeContextMenu: '节点操作', selectionActions: '选中节点操作',
  selectedCount: '个已选节点',
  referenceFailed: '无法将节点引用插入对话输入框。',
  advancedParams: '高级参数', selectModel: '请选择模型',
  missingModel: '请先选择模型。', modelGone: '模型不可用', modelUnavailable: '模型不可用。请重新启用插件，或更换模型。',
  statusPaused: '已暂停',
  ...generationZh,
  noVideoModel: '暂无可用的视频模型。',
  referenceVideoRequiresHttps: '此模型的参考视频仅支持公网 HTTPS 地址，请移除参考视频或改用图片',
  invalidParams: '请先补全或修正模型参数。',
  sourceOwn: '我的连接', sourceCloud: '云端 AI', switchSource: '切换来源', accountSettings: '账号设置',
  sendsMedia: '将发送提示词和所选参考素材', fetchingPrice: '正在估价…',
  estimatedCost: '预计 {amount} 额度', priceFailed: '暂时无法获取报价', retryPrice: '重新估价',
  priceMissing: '该模型或规格暂无价格，请更换后重试',
  sourceFailed: '无法读取模型来源，请检查设置',
  configureModels: '去设置模型',
  noConnection: '暂无可用模型连接，请先在设置中配置连接。',
  unknownRetryWarning: '上次运行结果未确认，可能已产生费用。再次运行存在重复收费风险，请先确认后再重试。',
  confirmUnknownRetry: '确认重试风险',
  syncingRunState: '正在同步运行状态…',
  runStateSyncFailed: '无法加载运行状态，请重试后再运行。',
  retrySync: '重试',
  recheckConnection: '重新检查连接',
  versionEmpty: '暂无生成版本。',
  effectiveAuto: '正在使用最新结果',
  followLatest: '使用最新结果',
  selectVersion: '切换到',
  openInViewer: '打开查看器',
  versionSelectFailed: '无法切换版本，请重试。',
  thumbUnavailable: '缩略图不可用',
  videoOutput: '视频',
  imageOutput: '图片',
  createGroup: '成组',
  joinGroup: '加入分组',
  ungroup: '解组',
  collapseGroup: '折叠分组',
  expandGroup: '展开分组',
  groupMembers: '个节点',
  groupRunnableMembers: '个可执行',
  renameGroup: '重命名分组', groupName: '分组名称', saveName: '保存',
  renameFailed: '保存失败，请核对当前分组名称后重试',
  runGroup: '运行本组',
  cancelGroupRun: '取消运行',
  groupRunning: '运行中',
  groupFailed: '运行失败',
  groupMissingInputs: '请先完成组外节点：{names}',
  selectionMissingInputs: '请先完成未选中的节点：{names}',
  groupRunError: '无法运行本组。',
  groupCancelError: '无法取消本组运行。',
  docRefLabel: '文档引用',
  docKindScript: '剧本',
  docKindStoryboard: '分镜',
  docKindText: '文本',
  docRefStale: '上游已更新',
  docRefOpen: '打开文档',
  docRefLoading: '正在加载文档摘要…',
  docRefEmptySummary: '暂无正文内容',
  docRefUnavailable: '此内容已不可用',
  docRefDeletedTitle: '关联文档已删除',
  docRefDeletedHint: '该文档已不存在或已被移除，无法继续打开。',
  docRefError: '无法加载文档摘要。',
  skipped: '因上游失败跳过',
  skippedDetail: '上游节点失败，已跳过此节点。',
  retryRun: '重试',
  runStateFailed: '失败',
  unknownConfirmTitle: '确认重试',
  unknownConfirmBody: '厂商可能已接受任务，确认后才会重试。再次运行可能产生重复费用。',
  unknownConfirmAction: '确认并重试',
  upstreamFailed: '上游节点失败，无法继续执行。',
  taskDeadlineExceeded: '生成超时，请重试。',
  mediaUploadTimeout: '素材上传超时，请检查网络或减小文件后重试。',
  taskDownloadFailed: '结果下载失败，请重试。',
  taskDownloadRecoveryFailed: '无法恢复原结果下载，如需重新生成请在属性面板发起。',
  taskResultExpired: '生成结果已过期，请重新运行。',
  flowCycleError: '画布连线存在循环依赖。',
  flowNoOutput: '生成未返回有效输出。',
  flowStorageFailed: '保存生成结果失败。',
  slotInputImages: '输入图',
  slotFirstFrame: '首帧',
  slotLastFrame: '尾帧',
  slotReferenceImages: '参考图',
  slotReferenceVideos: '参考视频',
  slotReferenceAudios: '参考音频',
  slotUnsupportedBadge: '不兼容',
  edgeMedia: '媒体',
  edgeContinuation: '接续',
  edgeReference: '引用',
  disconnectEdge: '断开连线',
  connectionSelfLoop: '不能将节点连接到自身。',
  connectionGroupUnsupported: '请连到分组里的节点。',
  connectionSourceNotReady: '请先上传媒体文件后再连线。',
  connectionTypeMismatch: '这个节点用不了这类素材。',
  connectionSlotLimit: '数量已达上限',
  connectionDuplicate: '这两个节点已经连过了。',
  continuationTailFrame: '上游尾帧',
  continuationWaitingUpstream: '等待上游生成尾帧',
  continuationTailFrameUnavailable: '尾帧预览不可用',
  handleInput: '输入',
  handleOutput: '输出',
  connectionFramesFull: '首帧和尾帧都有图了。要加更多图，请切到「参考」。',
  connectionFirstFrameTaken: '这条视频已经有首帧了。',
  connectionSelectOutput: '来源里有多张图，请先在来源节点选定一张。',
  connectionCycle: '这样连会形成循环。',
  mediaUse: '素材用途',
  videoFramesMode: '首尾帧',
  videoReferencesMode: '参考',
  swapFrames: '交换首尾帧',
  otherMedia: '其他素材 · {count}',
  otherMediaHint: '没有用作首帧或尾帧的素材',
  useContinuation: '改为接续',
  useContinuationHint: '从 {node} 的尾帧接着拍',
  useReferenceVideo: '改为参考视频',
  continuationOf: '接 {node}',
  continuationWaiting: '等 {node}',
  continuationWaitingHint: '{node} 正在生成，这条视频从它的尾帧接着拍',
  numberedVideo: '视频 {number}',
  previousVideo: '上一段视频',
  continuationRunTogether: '连同「{node}」一起生成',
  continuationNoSource: '{node} 还没有视频，这一镜要从它的尾帧接着拍',
  continuationStale: '{node} 已换了版本，这条视频接的还是旧版本的尾帧',
  unsupportedInputImages: '当前模型用不了图片。请移除图片或换一个模型。',
  unsupportedFirstFrame: '当前模型用不了首帧。请移除首帧或换一个模型。',
  unsupportedLastFrame: '当前模型用不了尾帧。请移除尾帧或换一个模型。',
  duplicateReference: '已使用这张参考图',
  referenceBusy: '请等节点完成后再添加参考图',
  unsupportedReferenceImages: '当前模型用不了参考图。请移除参考图或换一个模型。',
  unsupportedReferenceVideos: '当前模型用不了参考视频。请移除参考视频或换一个模型。',
  unsupportedReferenceAudios: '当前模型用不了参考音频。请移除参考音频或换一个模型。',
  unsupportedContinuation: '当前模型不能接着上一段拍。请断开连线或换一个模型。',
  framesWithReferences: '当前模型不能同时用首尾帧和参考素材。请移除其他素材，或切到「参考」。',
  lastFrameNeedsFirst: '当前模型用尾帧时还需要首帧。',
  tooManyMedia: '素材超过当前模型的数量上限，请移除一些。',
  uploadUpdated: '素材已更新',
  staleBadge: '已过期',
  staleUpstreamUpdated: '上游版本已更新',
  generationService: '服务', autoService: '自动分流', noReview: '无需备案', reviewLabel: '备案',
  reviewImages: '{count} 张图片', reviewSetup: '待配置', serviceChanged: '服务或输入已变化，请重新确认。',
  nodeEstimate: '参考价', nodeCredits: '额度', nodeUnpriced: '暂无估价', nodePriceUnknown: '价格未知',
  rerunNode: '重新运行',
  rerunDownstream: '从此处向下重跑',
}

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap { huaFlow: keyof typeof en }
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    canvasNodeUi: CanvasNodeUiService
  }
  interface Events {
    /**
     * Reveal an existing story asset in its owning canvas.
     * @mode emit
     * @param target - Verified scope, asset and stable reference key.
     */
    'hua/assets/navigate'(target: { scope: AssetView['scope']; assetId: AssetView['id']; ref: string }): void
    /**
     * Resolve a document node in its owning canvas or work.
     * @mode bail
     * @param target - Document and originating canvas.
     * @returns Whether the owner was opened.
     */
    'hua/documents/navigate'(target: { readonly documentId: DocumentId; readonly canvasId?: CanvasId }): Promise<boolean> | undefined
    /**
     * Notify client subscribers that a document was saved or restored in the editor.
     * @mode emit
     * @param payload - Updated document id and new version number.
     */
    'hua/documents/client-updated'(payload: { readonly documentId: DocumentId; readonly version: number }): void
  }
}

/** Client service exposing the shared NodeUiRegistry so built-in and B7 plugins can register nodes via ctx.effect(). */
export class CanvasNodeUiService extends Service {
  readonly registry: NodeUiRegistry

  constructor(ctx: Context) {
    super(ctx, 'canvasNodeUi')
    this.registry = createDefaultNodeUiRegistry()
  }

  /** Register a node UI definition and return its disposer. */
  register(definition: NodeUiDefinition): () => void {
    return this.registry.register(definition)
  }
}

export const inject = ['slots', 'locale', 'remote', 'remote.canvas']

function unwrap<T>(result: RemoteResult<T>): T {
  if (!result.ok) {
    const raw: { readonly message: string; readonly code?: string } = result.error
    if (raw instanceof Error) throw raw
    const err = new Error(raw.message)
    if (typeof raw.code === 'string') {
      Object.assign(err, { code: raw.code })
    }
    throw err
  }
  return result.value
}

function cloneJsonValue(value: unknown): ModelParamJsonValue | undefined {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined
  if (Array.isArray(value)) {
    const items: ModelParamJsonValue[] = []
    for (const item of value) {
      const cloned = cloneJsonValue(item)
      if (cloned === undefined) return undefined
      items.push(cloned)
    }
    return items
  }
  if (typeof value === 'object') {
    const record: Record<string, ModelParamJsonValue> = {}
    for (const [key, entry] of Object.entries(value)) {
      if (entry === undefined) continue
      const cloned = cloneJsonValue(entry)
      if (cloned === undefined) return undefined
      record[key] = cloned
    }
    return record
  }
  return undefined
}

function cloneJsonParams(raw: Readonly<Record<string, unknown>>): Record<string, ModelParamJsonValue> {
  const params: Record<string, ModelParamJsonValue> = {}
  for (const [key, value] of Object.entries(raw)) {
    const cloned = cloneJsonValue(value)
    if (cloned !== undefined) params[key] = cloned
  }
  return params
}

/** Mount image commands and the shared node UI registry; the surface registers once the canvas, asset and document remotes are mounted by their owning plugins. */
export async function apply(ctx: Context) {
  ctx.plugin(CanvasNodeUiService)
  const dispose = await ctx.remote.$mount(imageRemote)
  ctx.inject(['remote.canvasImages', 'remote.storyAssets', 'remote.documents', 'canvasNodeUi'], register)
  return dispose
}

function register(ctx: Context) {
  const images: Images = {
    models: () => ctx.remote.canvasImages.models().then(unwrap),
    run: request => ctx.remote.canvasImages.run(request).then(unwrap),
    read: target => ctx.remote.canvasImages.read(target).then(unwrap),
  }
  ctx.effect(() => ctx.locale.register('huaFlow', { en, zh }), 'canvas dictionaries')
  const openPrompt = (ability: PromptAbility) => { ctx.emit('hua/prompts/open', ability) }
  ctx.inject(['layout', 'slots'], scope => {
    scope.slots.inject('conversation.input.left', () => scope.slots.register({
      name: 'conversation.input.left',
      id: 'hua-canvas-prompts',
      order: 15,
      locale: 'settings.huaModels',
      inject: () => ({ panel: scope.layout.panelInfo, openPrompt }),
    }, PromptMenu))
  })
  const reset = new Set<() => void>()
  const assetListeners = new Set<() => void>()
  ctx.on('hua/story-assets/changed', () => {
    for (const refresh of assetListeners) refresh()
  })
  const docUpdatedListeners = new Set<(documentId?: DocumentId) => void>()
  ctx.on('connection/reset', () => {
    for (const refresh of assetListeners) refresh()
    for (const listener of reset) listener()
    for (const listener of docUpdatedListeners) listener(undefined)
  })
  ctx.on('hua/documents/client-updated', ({ documentId }) => {
    for (const listener of docUpdatedListeners) listener(documentId)
  })
  const edits = new Map<string, string>()
  const editingListeners = new Set<(ids: Iterable<string>) => void>()
  ctx.on('hua/canvas/agent-edit', ({ key, nodeId }) => {
    if (nodeId) edits.set(key, nodeId)
    else edits.delete(key)
    for (const listener of editingListeners) listener(edits.values())
  })
  const actions: Actions = {
    drafts: new Map(),
    onAgentEdits(listener) {
      editingListeners.add(listener)
      listener(edits.values())
      return () => { editingListeners.delete(listener) }
    },
    changed: id => { ctx.emit('hua/canvas/changed', id) },
    snapshot: (canvasId, vector) => ctx.remote.canvas.snapshot({ canvasId }, vector),
    follow: (canvasId, seq, signal) => ctx.remote.canvas.follow({ canvasId }, seq, signal),
    edit: (canvasId, edit) => typeof edit === 'string'
      ? ctx.remote.canvas[edit]({ canvasId })
      : ctx.remote.canvas.edit({ canvasId }, edit),
    onReset: listener => {
      reset.add(listener)
      return () => { reset.delete(listener) }
    },
    locateConversation: async target => {
      const handled = ctx.bail('hua/canvas/locate-conversation', target)
      if (handled) return await handled
      if (typeof document !== 'undefined') {
        const selectors: string[] = []
        const escape = (value: string) => (
          typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
            ? CSS.escape(value)
            : value.replace(/["\\]/g, '\\$&')
        )
        if (target.callId) {
          const escaped = escape(target.callId)
          selectors.push(
            `[data-call-id="${escaped}"]`,
            `[data-chat-call-id="${escaped}"]`,
            `[data-chat-anchor-key="call:${escaped}"]`,
            `[title="${escaped}"]`,
          )
        }
        if (target.planRunId) {
          const escaped = escape(target.planRunId)
          selectors.push(
            `[data-plan-card="${escaped}"]`,
            `[data-plan-run-id="${escaped}"]`,
            `[data-run-id="${escaped}"]`,
            `[title="${escaped}"]`,
          )
        }
        if (selectors.length) {
          const element = document.querySelector(selectors.join(', '))
          if (element instanceof HTMLElement) {
            if (typeof element.scrollIntoView === 'function') {
              element.scrollIntoView({ behavior: 'smooth', block: 'center' })
            }
            return { ok: true }
          }
        }
      }
      return { ok: false, reason: 'not-found' }
    },
    openMedia: request => {
      const media = ctx.get('huaMedia')
      if (media) {
        media.open(request)
        return true
      }
      ctx.emit('hua/media/open', request)
      return false
    },
    referenceNodes: async request => {
      const handled = ctx.bail('hua/canvas/reference-nodes', request)
      if (handled) return await handled
      return { ok: false, reason: 'no-handler' }
    },
  }
  const findCanvas = async (sessionId: ClientSessionContext['sessionId']) => {
    const { items, currentProjectId } = await ctx.remote.canvas.list(sessionId).then(unwrap)
    const selected = ctx.bail('hua/canvas/selected-target', sessionId)
    const draft = ctx.bail('hua/canvas/draft-target', sessionId)
    const canvas = selected ? items.find(item => item.id === selected)
      : items.find(item => item.sessionId === sessionId || (!item.sessionId && item.id === draft))
    return { canvas, projectId: canvas?.projectId ?? currentProjectId }
  }
  const listTargetAssets = ({ canvas, projectId }: Awaited<ReturnType<typeof findCanvas>>) => {
    const scope = projectId ? { kind: 'project' as const, id: projectId }
      : canvas && { kind: 'canvas' as const, id: canvas.id }
    return scope ? ctx.remote.storyAssets.list(scope, undefined).then(unwrap) : Promise.resolve([])
  }
  const pendingLists = new Map<ClientSessionContext['sessionId'], Promise<readonly AssetView[]>>()
  async function lookup(sessionId: ClientSessionContext['sessionId'], key: string) {
    let pending = pendingLists.get(sessionId)
    if (!pending) {
      pending = findCanvas(sessionId).then(listTargetAssets)
        .finally(() => { pendingLists.delete(sessionId) })
      pendingLists.set(sessionId, pending)
    }
    return pending.then(list => list.find(item => item.refKey === key), () => undefined)
  }
  function open(asset: AssetView) {
    ctx.emit('hua/assets/navigate', { assetId: asset.id, scope: asset.scope, ref: asset.refKey })
  }
  const lookups = new WeakMap<AbortSignal, ReturnType<typeof findCanvas>>()
  function boundCanvas(sessionId: ClientSessionContext['sessionId'], signal: AbortSignal) {
    const current = lookups.get(signal)
    if (current) return current
    const lookup = findCanvas(sessionId)
    lookups.set(signal, lookup)
    return lookup
  }
  ctx.inject(['referenceCandidates'], scope => {
    scope.effect(() => scope.referenceCandidates.register(async (rows, session, workspace, query) => {
      const result = await ctx.remote.canvas.list(undefined)
      const bound = result.ok && (ctx.bail('hua/canvas/draft-target', session.sessionId) !== undefined
        || result.value.items.some(item => item.sessionId === session.sessionId))
      return arrangeReferences(rows, workspace, query, bound, result.ok ? result.value.desktopProfileDir : undefined)
    }), 'ui-canvas: session and file suggestions')
  })
  ctx.inject(['inputTriggers'], scope => {
    const t = ctx.locale.bind('huaFlow')
    scope.effect(
      () => scope.inputTriggers.registerSource(createCanvasNodeTriggerSource({
        async candidates(session, { query, signal, quoted, drilled }) {
          if (quoted || drilled) return []
          const { canvas } = await boundCanvas(session.sessionId, signal)
          if (!canvas || signal.aborted) return []
          const mirror = new Mirror()
          try {
            const snapshot = await ctx.remote.canvas.snapshot({ canvasId: canvas.id }, mirror.vector()).then(unwrap)
            signal.throwIfAborted()
            return mirror.receive(snapshot, true).nodes.flatMap(({ data }) => {
              const insert = toCanvasNodeReferenceInsert(data)
              return insert.label.toLowerCase().includes(query.toLowerCase())
                ? [{ name: insert.label, section: t('nodeSection'), value: insert.ref }] : []
            })
          } finally {
            mirror.dispose()
          }
        },
      })),
      'ui-canvas: @ canvas node reference source',
    )
    scope.effect(() => scope.inputTriggers.registerSource({
      name: 'canvasImage', trigger: '@', order: -15, showGroupTitle: false,
      candidates: () => Promise.resolve([]),
      onPick: () => undefined,
      openReference(_session, { ref }) {
        const id = MediaObjectIdSchema.safeParse(/\(media:([^)]*)\)$/u.exec(ref)?.[1])
        if (!id.success) return false
        return actions.openMedia?.({ source: 'canvas', items: [{ mediaId: id.data, title: ref.slice(2, ref.indexOf(']')), kind: 'image' }], index: 0 }) ?? false
      },
      codec: { clipboardText: ref => ref, serialize: ref => Promise.resolve(ref) },
    }), 'ui-canvas: annotated image references')
    scope.effect(() => scope.inputTriggers.registerSource({
      name: 'canvasDocument',
      trigger: '@',
      order: -10,
      showGroupTitle: false,
      async candidates(session, { query, signal, quoted, drilled }) {
        if (quoted || drilled) return []
        const { canvas, projectId } = await boundCanvas(session.sessionId, signal)
        if (signal.aborted) return []
        const list = (scope: DocumentScope) => ctx.remote.documents.list(scope, undefined).then(unwrap)
        const docs = projectId
          ? (await list({ kind: 'project', id: projectId })).filter(doc => doc.title.toLowerCase().includes(query.toLowerCase()))
          : canvas ? await listMentionDocuments(canvas, query, list) : []
        return docs.map(doc => ({
          name: doc.title, section: t('documentSection'), value: '@[' + doc.title.replace(/[\r\n[\]]/g, ' ') + '](document:' + doc.id + ')',
        }))
      },
      onPick({ candidate }) {
        const ref = candidate.value
        if (ref) return { insert: { source: 'canvasDocument', label: candidate.name, ref, clipboardText: ref } }
      },
      codec: { clipboardText: ref => ref, serialize: ref => Promise.resolve(ref) },
    }), 'ui-canvas: @ documents')
    scope.effect(() => scope.inputTriggers.registerSource({
      name: 'storyMedia',
      trigger: '@',
      order: -30,
      showGroupTitle: false,
      async candidates(session, { query, signal, quoted, drilled }) {
        if (quoted || drilled) return []
        const target = await boundCanvas(session.sessionId, signal)
        if (signal.aborted) return []
        const assets = await listTargetAssets(target)
        const rank = { character: 0, scene: 1, prop: 2 }
        const ordered = [...assets].sort((a, b) => rank[a.type] - rank[b.type])
        const matches = ordered.filter(item => item.voiceMediaId || item.videoCount > 0)
        const details = await Promise.all(matches.map(item => ctx.remote.storyAssets.get(item.id).then(unwrap)))
        const entries = ordered.map(asset => ({
          name: asset.name, section: t('storySection'), value: '@' + asset.refKey,
        }))
        return entries.concat(details.flatMap(asset => {
          function reference(mediaId: string, kind: string) {
            const name = asset.name + ' · ' + kind
            const label = name.replace(/[\r\n[\]]/g, ' ')
            return { name, section: t('storySection'), value: '@[' + label + '](asset:' + asset.refKey + ',media:' + mediaId + ')' }
          }
          return [
            ...asset.voices.map((id, i) => reference(id, i === 0 ? t('primaryVoice') : t('voiceLabel') + ' ' + String(i + 1))),
            ...asset.videos.map((video, i) => reference(video.mediaId, t('videoLabel') + ' ' + String(i + 1))),
          ]
        })).filter(item => item.name.toLowerCase().includes(query.toLowerCase()))
      },
      onPick({ candidate }) {
        const ref = candidate.value
        if (!ref) return
        return { insert: { source: 'storyMedia', label: candidate.name, ref, clipboardText: ref } }
      },
      openReference(session, { ref }) {
        const key = ref.startsWith('@[') ? /\(asset:([^,]+),/.exec(ref)?.[1] : ref.slice(1)
        if (!key) return false
        void lookup(session.sessionId, key).then(asset => { if (asset) open(asset) })
        return true
      },
      codec: { clipboardText: ref => ref, serialize: ref => Promise.resolve(ref) },
    }), 'ui-canvas: @ story asset recordings')
  })
  ctx.inject(['uiConversation', 'slots'], scope => {
    scope.effect(
      () => scope.uiConversation.userText.register(canvasNodeReferenceRule),
      'ui-canvas: userText canvasNode rule',
    )
    scope.slots.inject('conversation.user.text.node', () => scope.slots.register({
      name: 'conversation.user.text.node',
      key: CANVAS_NODE_USER_TEXT_RULE_ID,
      priority: 100,
    }, CanvasNodeReference))
    scope.effect(() => scope.uiConversation.userText.register(storyReferenceRule), 'ui-canvas: story references')
    scope.slots.inject('conversation.user.text.node', () => scope.slots.register({
      name: 'conversation.user.text.node', key: 'storyMedia', priority: 100,
      inject: () => ({ lookup, open }),
    }, StoryReference))
  })
  const listPromptAssets: NonNullable<CanvasGenerationBridge['listPromptAssets']> = async canvasId => {
    const canvas = (await ctx.remote.canvas.list(undefined).then(unwrap)).items.find(item => item.id === canvasId)
    if (!canvas) throw new Error('HUA_CANVAS_NOT_FOUND')
    return listTargetAssets({ canvas, projectId: canvas.projectId })
  }
  const generation: CanvasGenerationBridge = {
    onAssetsChanged(refresh) {
      assetListeners.add(refresh)
      return () => { assetListeners.delete(refresh) }
    },
    listPromptAssets,
    listAssetImages: async canvasId => {
      const assets = await listPromptAssets(canvasId)
      const details = await Promise.all(assets.map(asset => ctx.remote.storyAssets.get(asset.id).then(unwrap)))
      return details.flatMap(asset => asset.images.map(image => ({
        title: image.caption || asset.name, id: image.mediaId, annotated: !!image.annotated,
      })))
    },
    models: () => ctx.remote.canvasImages.generationModels().then(unwrap),
    async quoteNode(canvasId, nodeId, signal, predecessors) {
      if (predecessors) return ctx.remote.canvasImages.quoteNode({ canvasId, nodeId, predecessors }, signal).then(unwrap)
      const { amount, expiresAt, confirmation } = unwrap(await ctx.remote.canvasImages.estimateNode({ canvasId, nodeId }, signal))
      if (!expiresAt || !confirmation) throw new Error('HUA_GEN_CONNECTION_MISSING')
      return { amount, expiresAt, confirmation }
    },
    reconcileParams: (model, params) => ctx.remote.canvasImages.reconcileParams({
      model,
      params: cloneJsonParams(params),
    }).then(unwrap),
    validateParams: (model, params) => ctx.remote.canvasImages.validateParams({
      model,
      params: cloneJsonParams(params),
    }).then(unwrap),
    updateNode: (canvasId, nodeId, data, previousData) => {
      if (data.nodeType === 'text') {
        const prev = previousData?.nodeType === 'text' ? previousData : undefined
        return ctx.remote.canvasImages.updateNode({
          canvasId,
          nodeId,
          nodeType: 'text',
          ...(!prev || data.title !== prev.title ? { title: data.title } : {}),
          ...(!prev || data.text !== prev.text ? { text: data.text } : {}),
        }).then(unwrap)
      }
      if (data.nodeType !== 'video_generation' && data.nodeType !== 'image_generation') {
        return Promise.reject(new Error(`Unsupported node edit type: ${data.nodeType}`))
      }
      const prev = previousData?.nodeType === data.nodeType ? previousData : undefined
      return ctx.remote.canvasImages.updateNode({
        canvasId,
        nodeId,
        nodeType: data.nodeType,
        ...(!prev || data.title !== prev.title ? { title: data.title } : {}),
        ...(!prev || data.prompt !== prev.prompt ? { prompt: data.prompt } : {}),
        ...(!prev || data.model !== prev.model ? { model: data.model ?? null } : {}),
        ...(!prev || (data.params !== prev.params && !sameJsonValue(data.params, prev.params))
          ? { params: cloneJsonParams(data.params) }
          : {}),
        ...(!prev || !sameJsonValue(data.mediaSlots, prev.mediaSlots) ? { mediaSlots: data.mediaSlots } : {}),
        ...(!prev || !sameSelectedOutput(data.mediaView.selected, prev.mediaView.selected)
          ? { selectedOutput: data.mediaView.selected ?? null }
          : {}),
      }).then(unwrap)
    },
    assets: {
      list: listPromptAssets,
      async saveRecording(canvasId, mediaId, target, name, type, kind) {
        if (target) {
          const input = { mediaId, action: 'bind' } as const
          if (kind === 'video') await ctx.remote.storyAssets.changeVideo(target, input).then(unwrap)
          else await ctx.remote.storyAssets.changeVoice(target, input).then(unwrap)
          return
        }
        const canvas = (await ctx.remote.canvas.list(undefined).then(unwrap)).items.find(item => item.id === canvasId)
        if (!canvas) throw new Error('HUA_CANVAS_NOT_FOUND')
        await ctx.remote.storyAssets.upsert(
          canvas.projectId ? { kind: 'project', id: canvas.projectId } : { kind: 'canvas', id: canvasId },
          { type, name, createOnly: true, ...(kind === 'video' ? { videoMediaId: mediaId } : { voiceMediaId: mediaId }) },
        ).then(unwrap)
      },
      async create(canvasId, type, name, description) {
        const canvas = (await ctx.remote.canvas.list(undefined).then(unwrap)).items.find(item => item.id === canvasId)
        if (!canvas) throw new Error('HUA_CANVAS_NOT_FOUND')
        const asset = await ctx.remote.storyAssets.upsert(
          canvas.projectId ? { kind: 'project', id: canvas.projectId } : { kind: 'canvas', id: canvasId },
          { name, type, createOnly: true, ...(description && { description }) },
        ).then(unwrap)
        return asset.defaultVariantId
      },
      async attach(variantId, mediaId) {
        await ctx.remote.storyAssets.addImage(variantId, { mediaId, isPrimary: true }).then(unwrap)
      },
    },
    nodeHistory: (canvasId, nodeId) => ctx.remote.canvasImages.nodeHistory({ canvasId, nodeId }).then(unwrap),
    selectUpload: async (canvasId, nodeId, selectedUpload) => {
      unwrap(await ctx.remote.canvasImages.replaceUpload({ canvasId, nodeId, selectedUpload }))
    },
    replaceUpload: (canvasId, nodeId, media) => ctx.remote.canvasImages.replaceUpload({ canvasId, nodeId, media }).then(unwrap),
    collageImages: request => ctx.remote.canvasImages.collageImages(request).then(unwrap),
    collageSources: request => ctx.remote.canvasImages.collageSources(request).then(unwrap),
    cropImage: request => ctx.remote.canvasImages.cropImage(request).then(unwrap),
    annotateImage: request => ctx.remote.canvasImages.annotateImage(request).then(unwrap),
    groupNodes: (canvasId, nodeIds) => ctx.remote.canvasImages.groupNodes({ canvasId, nodeIds }).then(unwrap),
    ungroupNode: (canvasId, groupId) => ctx.remote.canvasImages.ungroupNode({ canvasId, groupId }).then(unwrap),
    connectEdge: (canvasId, edge) => ctx.remote.canvasImages.connectEdge({ canvasId, edge }).then(unwrap),
    changeVideoInput: (canvasId, nodeId, change) => ctx.remote.canvasImages.changeVideoInput({ canvasId, nodeId, change }).then(unwrap),
    disconnectEdge: (canvasId, edgeId) => ctx.remote.canvasImages.disconnectEdge({ canvasId, edgeId }).then(unwrap),
    estimateNode: async (canvasId, nodeId, signal, serviceId) => {
      const estimate = await ctx.remote.canvasImages.estimateNode({ canvasId, nodeId, ...(serviceId && { serviceId }) }, signal).then(unwrap)
      const sessionId = ctx.get('uiWorkspace')?.mainSession.getSnapshot()
      if (!sessionId || serviceId || !estimate.confirmation) return estimate
      const direct = await ctx.get('permissionMenuGroup')?.(sessionId).read() === 'hua-generate-direct'
      return { ...estimate, direct }
    },
    runNode: (canvasId, nodeId, reviewRetry, confirmation) => ctx.remote.canvasImages.runNode({ canvasId, nodeId, ...(confirmation && { confirmation }), ...(reviewRetry && { reviewRetry }) }).then(unwrap),
    runDownstream: (canvasId, nodeId, until, confirmation) => ctx.remote.canvasImages.runDownstream({
      canvasId, nodeId, ...(confirmation && { confirmation }), ...(until !== undefined ? { until } : {}),
    }).then(unwrap),
    runGroup: (canvasId, groupId, memberIds) => ctx.remote.canvasImages.runGroup({ canvasId, groupId, ...(memberIds ? { memberIds } : {}) }).then(unwrap),
    retryNodeDownload: (canvasId, nodeId, runId) => ctx.remote.canvasImages.retryDownload({
      canvasId,
      nodeId,
      ...(runId !== undefined ? { runId } : {}),
    }).then(unwrap),
    retryNodeSave: (canvasId, nodeId, runId) => ctx.remote.canvasImages.retrySave({
      canvasId,
      nodeId,
      ...(runId !== undefined ? { runId } : {}),
    }).then(unwrap),
    cancelRun: runId => ctx.remote.canvasImages.cancelRun({ runId }).then(unwrap),
    selectOutput: (canvasId, nodeId, selected) => ctx.remote.canvasImages.selectOutput({ canvasId, nodeId, selected }).then(unwrap),
    nodeRunStates: canvasId => ctx.remote.canvasImages.nodeRunStates({ canvasId }).then(unwrap),
    followRuns: async function* (canvasId, signal) {
      const stream = ctx.remote.canvasImages.followRuns({ canvasId }, signal)
      for await (const update of stream) {
        yield update
      }
    },
  }
  const documents: CanvasDocumentBridge = {
    readSummary: async documentId => {
      try {
        const content = unwrap(await ctx.remote.documents.read(documentId, undefined))
        let stale = false
        let staleCount = 0
        try {
          const staleness = unwrap(await ctx.remote.documents.staleness(documentId))
          stale = staleness.stale
          staleCount = staleness.changes.length
        } catch (stalenessError) {
          if (isDocumentNotFoundError(stalenessError)) return { status: 'deleted' }
        }
        return {
          status: 'ready',
          summary: {
            documentId: content.documentId,
            title: content.document.title,
            kind: content.document.kind,
            currentVersion: content.document.currentVersion,
            content: content.content,
            stale,
            staleCount,
          },
        }
      } catch (error) {
        if (isDocumentNotFoundError(error)) return { status: 'deleted' }
        return {
          status: 'error',
          ...(error instanceof Error ? { message: error.message } : {}),
        }
      }
    },
    openDocument: async target => await ctx.bail('hua/documents/navigate', target) ?? false,
    subscribeUpdated: listener => {
      docUpdatedListeners.add(listener)
      return () => { docUpdatedListeners.delete(listener) }
    },
  }
  const registry = ctx.canvasNodeUi.registry
  ctx.slots.inject('hua.canvas.surface', () => ctx.slots.register({
    name: 'hua.canvas.surface', locale: 'huaFlow',
    children: {
      'hua.canvas.prompts': { kind: 'single', scope: 'root' },
    },
    inject: () => ({ actions, images, registry, generation, documents, billing: ctx.get('huaModelBilling') }),
  }, Surface))
}
