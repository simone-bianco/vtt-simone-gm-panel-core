# Changelog

## Unreleased

- Features can move into a dedicated internal Foundry window or a native external browser window. The active feature is detached, popped out or reattached through three compact icon-only header controls placed immediately before Foundry's vertical ellipsis; the navigation only marks and focuses detached tabs. A blocked popup keeps the feature in an internal window.
- Detached surfaces keep feature activation, binding and refresh ownership in the panel host and expose the selected-token footer without rebinding.
- A render binds the feature whose context it prepared, so a selection made during async feature preparation can never bind the wrong feature's DOM.
- Detached surfaces are released only after a close is confirmed: a rejected close keeps ownership and aborts the panel close instead of orphaning a live surface or deactivating its feature.
- Background docked refreshes no longer raise or focus the panel; only the initial open and explicit feature selection do.
- Core owns the selected-token footer for every feature, including core-only use.
- Selection-only renders preserve the active feature's inputs and bindings.
- Host services now include live selectedTokens and panToToken for consumers.

## 1.0.0 - 2026-07-23

- Initial modular release.
- Foundry VTT 14 compatibility.
