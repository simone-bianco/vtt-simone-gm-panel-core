import { error } from "../debug.js";

/** Delegate token-chip focus clicks for one rendered surface root. */
export function bindSelectedTokenActions(root, { panToToken }) {
  if (typeof root?.addEventListener !== "function") return () => {};
  const click = (event) => {
    const target = event?.target;
    const button = typeof target?.closest === "function" ? target.closest('[data-action="pan-to-token"]') : null;
    if (!button || (typeof root.contains === "function" && !root.contains(button))) return;
    event.preventDefault();
    void panToToken(button.dataset.tokenUuid);
  };
  root.addEventListener("click", click);
  return () => root.removeEventListener("click", click);
}

export class GmPanelSelectedTokens {
  #app;
  #hooks = [];
  #timer = null;
  #cleanup = null;
  #tearingDown = false;

  constructor(app) { this.#app = app; }

  collect() {
    if (this.#tearingDown || !globalThis.canvas?.ready || !canvas.scene) return [];
    const seen = new Set();
    return (canvas.tokens?.controlled ?? []).flatMap((token) => {
      const document = token.document;
      if (!document?.uuid || document.parent?.id !== canvas.scene.id
        || !canvas.scene.tokens.has(document.id) || seen.has(document.uuid)) return [];
      seen.add(document.uuid);
      return [{
        uuid: document.uuid, name: document.name ?? token.actor?.name ?? "",
        img: document.texture?.src || token.actor?.img || "icons/svg/mystery-man.svg",
      }];
    });
  }

  activate() {
    if (this.#hooks.length) return;
    this.#tearingDown = false;
    const on = (name, fn) => this.#hooks.push([name, Hooks.on(name, fn)]);
    on("controlToken", () => this.#scheduleRefresh());
    on("canvasTearDown", () => { this.#tearingDown = true; this.#scheduleRefresh(); });
    on("canvasReady", () => { this.#tearingDown = false; this.#scheduleRefresh(); });
    for (const name of ["updateToken", "deleteToken"]) {
      on(name, (token) => {
        if (token.parent?.id === canvas.scene?.id) this.#scheduleRefresh();
      });
    }
  }

  bind(element) {
    this.#cleanup?.();
    this.#cleanup = bindSelectedTokenActions(element, {
      panToToken: (uuid) => this.panToToken(uuid),
    });
  }

  deactivate() {
    for (const [name, id] of this.#hooks.splice(0)) Hooks.off(name, id);
    clearTimeout(this.#timer);
    this.#timer = null;
    this.#cleanup?.();
    this.#cleanup = null;
  }

  async panToToken(uuid) {
    if (!this.#hooks.length || !canvas.ready || typeof uuid !== "string" || !uuid.trim()) return;
    try {
      const token = await foundry.utils.fromUuid(uuid.trim());
      if (!this.#hooks.length || !canvas.ready) return;
      if (token?.parent?.id !== canvas.scene?.id || !token.object) {
        ui.notifications?.warn(game.i18n.localize("SIMONE_GM_PANEL.Notifications.TokenNotFound"));
        return;
      }
      await canvas.animatePan({ ...token.object.center, duration: 350 });
    } catch (cause) {
      error("Failed to pan to token", { uuid, error: cause });
    }
  }

  #scheduleRefresh() {
    if (this.#timer !== null) return;
    if (!this.#isVisible()) return;
    this.#timer = setTimeout(() => {
      this.#timer = null;
      if (!this.#hooks.length || !this.#isVisible()) return;
      const refresh = this.#app.refreshSelection();
      void Promise.resolve(refresh)
        .catch((cause) => error("Failed to refresh selected tokens", cause));
    }, 0);
  }

  #isVisible() {
    return this.#app.rendered === true || this.#app.hasDetachedSurfaces === true;
  }
}
