export const HEADER_CONTROLS_CLASS = "panel-workspace-header-controls";
export const HEADER_BUTTON_CLASS = "panel-workspace-header-button";
export const HEADER_CONTROLS_SELECTOR = `button[data-action="toggleControls"]`;

const ACTIONS = Object.freeze([
  ["detach-active", "fa-clone", "detachActive"],
  ["popout-active", "fa-arrow-up-right-from-square", "popoutActive"],
  ["reattach-all", "fa-right-to-bracket", "reattachAll"],
]);

const ESCAPES = Object.freeze({
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
});

function escapeAttribute(value) {
  return String(value ?? "").replace(/[&<>"']/g, (character) => ESCAPES[character]);
}

function buttonMarkup(action, icon, label) {
  const text = escapeAttribute(label);
  return `<button type="button" class="header-control ${HEADER_BUTTON_CLASS}" data-panel-action="${action}" `
    + `title="${text}" aria-label="${text}"><i class="fa-solid ${icon}" inert></i></button>`;
}

/**
 * Header controls shared by panel windows. They render directly in the window
 * header, immediately before the native vertical-ellipsis control.
 * @param {{label?: string, detachActive?: string, popoutActive?: string, reattachAll?: string}} labels
 * @returns {string}
 */
export function headerControlsHtml(labels = {}) {
  const buttons = ACTIONS
    .map(([action, icon, key]) => buttonMarkup(action, icon, labels[key]))
    .join("");
  return `<div class="${HEADER_CONTROLS_CLASS}" role="group" aria-label="${escapeAttribute(labels.label)}">${buttons}</div>`;
}

/**
 * A detach action is available only while a docked feature is active; reattach
 * is available only while at least one feature is detached.
 * @param {{canDetach?: boolean, hasDetached?: boolean}} state
 * @returns {Record<string, boolean>}
 */
export function headerControlDisabledState({ canDetach = false, hasDetached = false } = {}) {
  return {
    "detach-active": canDetach !== true,
    "popout-active": canDetach !== true,
    "reattach-all": hasDetached !== true,
  };
}

/**
 * Apply the current detach state to already mounted header buttons.
 * @param {{querySelectorAll?: Function}|null} root
 * @param {{canDetach?: boolean, hasDetached?: boolean}} state
 */
export function syncHeaderControls(root, state = {}) {
  const buttons = typeof root?.querySelectorAll === "function"
    ? root.querySelectorAll("[data-panel-action]")
    : [];
  const disabled = headerControlDisabledState(state);
  for (const button of buttons) {
    const action = button?.dataset?.panelAction;
    if (!Object.hasOwn(disabled, action)) continue;
    button.disabled = disabled[action];
  }
}

/**
 * Insert the panel header controls before the native vertical ellipsis.
 * @param {{querySelector?: Function}|null} frame
 * @param {object} labels
 * @returns {boolean} whether the frame exposed the native anchor
 */
export function insertHeaderControls(frame, labels) {
  const anchor = typeof frame?.querySelector === "function"
    ? frame.querySelector(HEADER_CONTROLS_SELECTOR)
    : null;
  if (typeof anchor?.insertAdjacentHTML !== "function") return false;
  anchor.insertAdjacentHTML("beforebegin", headerControlsHtml(labels));
  return true;
}
