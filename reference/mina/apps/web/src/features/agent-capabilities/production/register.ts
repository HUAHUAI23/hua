import { registerReviewPreview, registerSessionControl, registerSessionNotice, registerSessionSetup, registerWorkspaceMenu, registerWorkspacePanels } from '../../agent-session/domain/panel-registry'
import { ProductionGenerationControl, productionSetup } from './generation-settings'
import { AssetsPanel } from './panels/AssetsPanel'
import { EditPanel } from './panels/EditPanel'
import { ScriptPanel } from './panels/DocumentPanels'
import { FinalCutPanel } from './panels/MediaPanels'
import { ProductionMenu } from './panels/PanelFrame'
import { ReferencePanel } from './panels/ReferencePanel'
import { ShotsPanel, StoryboardPanel } from './panels/ShotPanels'
import { StylePanel } from './panels/StylePanel'
import { PRODUCTION_PACK } from './production-view'
import { RealPersonNotice } from './real-person'
import { ProductionReviewPreview } from './review-preview'

/**
 * The production pack's panels, by the keys its artifacts name. The session shell knows only
 * the registry; what depends on the studio's data lives here.
 */
registerWorkspacePanels({
  'production.reference': ReferencePanel,
  'production.script': ScriptPanel,
  'production.style': StylePanel,
  'production.assets': AssetsPanel,
  'production.storyboard': StoryboardPanel,
  'production.shots': ShotsPanel,
  'production.edit': EditPanel,
  'production.final': FinalCutPanel,
})
registerWorkspaceMenu(PRODUCTION_PACK, ProductionMenu)
// The generation settings are chosen before the session starts, as a new canvas asks for them, and
// stay in the header after; a shot refused for a real person's face raises its fix above the composer.
registerSessionSetup(PRODUCTION_PACK, productionSetup)
registerSessionControl(PRODUCTION_PACK, ProductionGenerationControl)
registerSessionNotice(PRODUCTION_PACK, RealPersonNotice)
// A review shows what changed (the images of the states an image job touched), not the model's summary.
registerReviewPreview(PRODUCTION_PACK, ProductionReviewPreview)
