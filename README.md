# Simone GM Panel Core

Core host and public feature registry for the modular Simone GM Panel.

## Requirements

- Simone Homebrew (`simone-homebrew`) must be installed and active.

## Features

- Hosts the GM-only ApplicationV2 panel.
- Provides the versioned feature registry API.
- Persists window position, collapsed state, and active feature.
- Moves the active feature into a movable internal Foundry window or a native browser pop-out. Three compact icon-only controls in the window header (immediately before Foundry's vertical ellipsis) detach inside Foundry, open the native browser window, and reattach every window. Detached tabs remain visible and focus their window. Closing the window docks its feature; Reattach All docks every feature. Internal window geometry is remembered per user/world/feature.
- Shows selected scene tokens below every feature, including when Sounds is disabled.
- Clicking a selected token's icon centers the canvas on it. Selection updates only this footer.

## Installation

Install from the Foundry VTT **Add-on Modules** screen using the manifest URL from the latest GitHub release.

## Compatibility

- Foundry Virtual Tabletop 14
- Version: 1.0.0

## Support

Report reproducible issues through this repository's GitHub Issues page. Include the Foundry version, active system version, enabled GM Panel packages, and relevant console errors.

## License

Copyright ? 2026 Simone Bianco. All rights reserved. See `LICENSE`.
