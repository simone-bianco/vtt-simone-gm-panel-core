import { HEADER_COLLAPSED_HEIGHT } from "../constants.js";
import { setPanelState } from "../settings.js";
import { sanitizePosition } from "./gm-panel-position.js";

function normalizeDetachedFeatureIds(value) {
  if (!Array.isArray(value)) return [];
  const seen = new Set();
  const result = [];
  for (const entry of value) {
    if (typeof entry !== "string" || !/^[\w-]+$/u.test(entry)) continue;
    if (entry === "__proto__" || entry === "constructor" || entry === "prototype") continue;
    if (seen.has(entry)) continue;
    seen.add(entry);
    result.push(entry);
  }
  return result;
}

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

  get detachedFeatureIds() {
    return normalizeDetachedFeatureIds(this.#state.detachedFeatureIds);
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

  setFeaturesDetached(featureIds, detached) {
    const ids = normalizeDetachedFeatureIds(featureIds);
    if (!ids.length) return false;
    const current = this.detachedFeatureIds;
    const next = detached
      ? [...current, ...ids.filter((id) => !current.includes(id))]
      : current.filter((id) => !ids.includes(id));
    if (next.length === current.length && next.every((id, index) => id === current[index])) return false;
    this.#state = { ...this.#state, detachedFeatureIds: next };
    return true;
  }

  persist(activeFeatureId, collapsed) {
    const state = { ...this.#state, activeFeatureId, collapsed };
    const write = this.#pending.then(() => setPanelState(state));
    this.#pending = write.catch(() => {});
    return write;
  }
}
