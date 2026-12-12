# Canvas video input modes

Video nodes keep their media in the existing `mediaSlots` collection. Uploaded files,
library assets and connected node outputs share stable item IDs. Storage slots and
edge `targetSlot` values locate retained items; they do not override an explicit
video input mode.

`config.videoInput` records the mode (`frames` or `references`), the selected frame
item IDs and the ordered image IDs. Changing mode does not move, duplicate or
delete retained media or connections. Image counts do not choose the mode.

The existing media toolbar contains direct mode buttons. Reference categories stay
in that same row. Frame mode shows the supported frame positions; other retained
media are available in a collapsed section. A single reference image is valid.
New connections fill free frame positions in frame mode and otherwise remain
retained; in reference mode they join the reference collection. Source output
selectors stay independent from target roles and display indexes.

The shared contract helpers in `modules/media/video-input` derive effective
inputs, filter unsupported media types without deleting them, and validate input
counts. They never silently truncate an over-limit reference list. The editor and
cost estimate use these effective inputs. Form-assistant edits merge visible
changes into the retained collection instead of replacing hidden media.

Before creating a run, the API materializes effective inputs and their matching
edges into a separate run snapshot, then derives scheduling dependencies from
that snapshot. Unused inputs do not schedule upstream generation or require an
upstream result. Running tasks are unaffected by subsequent canvas edits.

Documents without `videoInput` keep their existing input semantics. Their binding
is initialized on explicit mode changes or new media attachment. Both client and
server collaboration serializers persist the binding. Mode and frame edits use
the normal discrete Yjs transaction and undo boundaries.

Regression coverage includes mixed-source sorting, a single reference image,
frame replacement, mode round trips, inactive dependencies, capability changes,
run snapshots, collaboration serialization, undo/redo and browser interactions.
