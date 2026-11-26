# Continuous component file canvas

Open **Components**, choose a component and select **Open file map**. The canvas includes every component file matching the active filters and every direct external neighbor admitted by those filters. Bands group physical Core and Cust files by ownership and artifact type. The header reports the complete file and link counts.

Use the wheel or scrollbars to move, **Jump to band** to reach an artifact type, and **Find next** to locate a filename, path or component anywhere in the current scope. The zoom controls change card size. **Canvas settings → Band width** controls how many columns fit before wrapping. With the canvas focused, use the arrow keys, Home or End to move and Enter to select.

Select a card to inspect its physical file, open its object map, or follow a direct relationship. Right-pointing counts represent outgoing typed links and left-pointing counts represent incoming typed links. Each solid arrow connects two mounted endpoints. Dashed arrow stubs group links continuing outside the drawing window. The **Direct relationships** list identifies each peer, its direction, relationship type and number of indexed references.

**Focus linked files** brings the selected file and its context together. **Highlight in place** preserves the surrounding files. Choose incoming, outgoing or both directions and either direct links or the full chain in **Canvas settings**. A full chain walks upstream and downstream independently within the current file scope. **Clear** or Escape releases the selection. Color and strength are saved on the device and also apply to selections in native Floorplan maps.

**File filters** accepts a component file name or path, source layer or Cust-touched scope, file types, relationship types and external neighbors. Use **Paged map** for the native card layout, file walks, Ask and offline export. The paged map's **Continuous canvas** button reopens the full scope.

The browser holds lightweight metadata and directed, typed link counts for the selected component. It mounts cards and arrows near the viewport and resolves file details through the local workbench. Scroll cost depends on the visible cards and their links. Loading a component and traversing a full chain also depend on the total number of files and links in scope.
