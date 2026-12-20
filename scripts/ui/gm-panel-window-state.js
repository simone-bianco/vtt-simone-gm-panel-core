import { HEADER_COLLAPSED_HEIGHT } from "../constants.js";
import { setPanelState } from "../settings.js";
import { sanitizePosition } from "./gm-panel-position.js";

export function getDockedPosition(state, featureId, collapsed) {
  const sizes = state.featureSizes ?? {};
  const size = Object.hasOwn(sizes, featureId) ? sizes[featureId] : null;
  const position = sanitizePosition({ ...state, ...size });
  if (collapsed) position.height = HEADER_COLLAPSED_HEIGHT;
  return position;
}

export class GmPanelWindowState {
  #state;
  #pending = Promise.resolve();

  constructor(state) {
    this.#state = state;
  }

  position(featureId, collapsed) {
    return getDockedPosition(this.#state, featureId, collapsed);
  }

  capture(rect, featureId, collapsed) {
    if (!rect) return;
    const { left, top, width, height } = rect;
    const featureSizes = this.#state.featureSizes ?? {};
    const size = !collapsed && featureId && width > 0 && height > 0
      ? { [featureId]: { width, height } }
      : {};
    this.#state = { ...this.#state, left, top, featureSizes: { ...featureSizes, ...size } };
  }

  persist(activeFeatureId, collapsed) {
    const state = { ...this.#state, activeFeatureId, collapsed };
    const write = this.#pending.then(() => setPanelState(state));
    this.#pending = write.catch(() => {});
    return write;
  }
}
