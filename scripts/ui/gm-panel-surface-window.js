/** Host-owned detached surfaces for the Simone GM Panel.
 *
 * Each feature that leaves the panel owns exactly one shared panel window. The
 * panel host keeps ownership of activation, binding and refresh routing; this
 * module only serializes all surface transitions and keeps the id -> window map.
 * Native Foundry detach state is authoritative: a blocked popup keeps the
 * internal surface instead of rolling the transition back.
 */
import { CORE_MODULE_ID, MODULE_ID } from "../constants.js";
import { debug, error } from "../debug.js";
import { FEATURE_PARTS } from "./gm-panel-parts.js";
import { bindSelectedTokenActions } from "./gm-panel-selected-tokens.js";

const selectedTokensTemplate = "modules/simone-gm-panel/templates/selected-tokens-footer.hbs";

export class GmPanelSurfaceWindows {
  #host;
  #windows = new Map();
  #tail = Promise.resolve();
  #closing = false;

  constructor(host) {
    if (!host) throw new Error("GM Panel surfaces require the panel host");
    this.#host = host;
  }

  get size() {
    return this.#windows.size;
  }

  get featureIds() {
    return [...this.#windows.keys()];
  }

  has(featureId) {
    return typeof featureId === "string" && this.#windows.has(featureId);
  }

  async detach(featureId, mode = "internal") {
    if (!["internal", "external"].includes(mode)) return;
    await this.#enqueue(featureId, () => this.#detachNow(featureId, mode, { restoring: false }));
  }

  async restoreMany(featureIds) {
    const ids = Array.isArray(featureIds)
      ? featureIds.filter((id) => typeof id === "string" && id)
      : [];
    if (!ids.length) return;
    await this.#enqueue("restore", async () => {
      for (const id of ids) {
        if (this.#closing) return;
        await this.#detachNow(id, "internal", { restoring: true });
      }
    });
  }

  async reattach(featureId) {
    await this.#enqueue(featureId, () => this.#reattachNow(featureId, { persist: true }));
  }

  async reattachAll() {
    await this.#enqueue("all", async () => {
      const closedIds = [];
      for (const id of this.featureIds) {
        if (await this.#reattachNow(id, { persist: false, restore: false })) closedIds.push(id);
      }
      if (closedIds.length) {
        await this.#host.setFeaturesDetached?.(closedIds, false);
        if (!this.#closing && this.#host.rendered) await this.#host.restoreFeature(closedIds.at(-1));
      }
    });
  }

  async refresh(featureId) {
    await this.#enqueue(featureId, () => this.#refreshNow(featureId));
  }

  async refreshAll() {
    await this.#enqueue("all", async () => {
      for (const id of this.featureIds) await this.#refreshNow(id);
    });
  }

  focus(featureId) {
    const surface = this.#windows.get(featureId);
    if (!surface) return;
    if (typeof surface.bringToFront === "function") surface.bringToFront();
  }

  resume() { this.#closing = false; }

  /** Close the host after in-flight transitions. Never wait for the queue from
   * inside the native close hook, which would deadlock its semaphore. */
  closeHost(close) {
    this.#closing = true;
    const next = this.#tail.then(close);
    this.#tail = next.catch(() => {});
    return next;
  }

  /** Close every surface without notifying the host: the panel is going away.
   * Ownership is retained until a close is confirmed, so a rejected close can
   * never leave an orphan surface behind. Returns false while any surface is
   * still live; the host must then abort instead of deactivating live features. */
  async closeAll() {
    this.#closing = true;
    let confirmed = true;
    for (const [featureId, surface] of [...this.#windows]) {
      try {
        await surface.close({ panelTransfer: true, animate: false });
      } catch (cause) {
        error(`GM Panel surface failed to close: ${featureId}`, cause);
      }
      if (surface.rendered || surface.element?.isConnected) {
        confirmed = false;
        continue;
      }
      if (this.#windows.get(featureId) === surface) this.#windows.delete(featureId);
    }
    return confirmed;
  }

  /** Update token footers without re-binding feature surfaces or stealing focus. */
  async refreshSelection() {
    const selectedTokens = await this.#host.getSelectedTokens();
    for (const surface of this.#windows.values()) {
      if (!surface?.rendered) continue;
      await this.#updateSelectionFooter(surface, selectedTokens);
    }
  }

  #enqueue(featureId, task) {
    if (typeof featureId !== "string" || !featureId) return Promise.resolve();
    if (this.#closing) return Promise.resolve();
    const next = this.#tail.then(() => {
      if (!this.#closing) return task();
    }).catch((cause) => {
      error(`GM Panel surface transition failed: ${featureId}`, cause);
    });
    this.#tail = next;
    return next;
  }

  async #detachNow(featureId, mode, { restoring = false } = {}) {
    const existing = this.#windows.get(featureId);
    if (existing) {
      if (mode === "external" && !existing.window?.windowId) await this.#popout(existing, featureId);
      if (!restoring) {
        await this.#host.setFeatureDetached?.(featureId, true);
        this.focus(featureId);
      }
      return;
    }

    const feature = this.#host.getFeature(featureId);
    if (!feature) return;

    const createFeatureWindow = this.#createWindowFactory();
    if (!createFeatureWindow) {
      if (!restoring) this.#host.notifyDetachUnavailable();
      return;
    }

    let surface;
    try {
      surface = createFeatureWindow({
        id: `${MODULE_ID}-feature-${feature.id}`,
        title: feature.labelKey,
        icon: feature.icon,
        classes: ["simone-gm-panel-app"],
        contentClasses: ["sgmp-window-content"],
        parts: FEATURE_PARTS,
        prepare: () => this.#prepareSurface(feature),
        bind: (root, context, options) => this.#bindSurface(feature, root, context, options),
        onClosed: () => this.#onWindowClosed(feature.id, surface),
      });
    } catch (cause) {
      error(`GM Panel surface unavailable: ${feature.id}`, cause);
      if (!restoring) this.#host.notifyDetachUnavailable();
      return;
    }
    this.#windows.set(feature.id, surface);

    try {
      // The host releases its binding before the detached owner binds.
      if (!this.#host.rendered) throw new Error("GM Panel host not rendered");
      await this.#host.render();
      if (this.#closing || this.#windows.get(feature.id) !== surface) throw new Error("GM Panel transfer cancelled");
      await surface.render({ force: true });
      if (!surface.rendered || this.#closing || this.#windows.get(feature.id) !== surface) throw new Error("GM Panel surface unavailable");
      if (!restoring) await this.#host.setFeatureDetached?.(feature.id, true);
      if (mode === "external") await this.#popout(surface, feature.id);
    } catch (cause) {
      error(`GM Panel surface failed to render: ${feature.id}`, cause);
      let released = false;
      try {
        await surface.close({panelTransfer: true, animate: false});
        released = !surface.rendered && !surface.element?.isConnected;
      } catch (closeError) {
        released = !surface.rendered && !surface.element?.isConnected;
        error("GM Panel failed surface cleanup", closeError);
      }
      if (released) {
        if (this.#windows.get(feature.id) === surface) this.#windows.delete(feature.id);
        if (!this.#closing && this.#host.rendered) await this.#host.restoreFeature(feature.id);
      } else {
        // Fail closed: a still-live surface remains the single owner of the
        // feature so rollback can never bind the same feature twice.
        if (!this.#windows.has(feature.id)) this.#windows.set(feature.id, surface);
        error(`GM Panel surface rollback blocked: ${feature.id} still live`);
      }
    }
  }

  async #popout(surface, featureId) {
    // The shared surface owns the native async transition: it coalesces pending
    // requests, waits for the real detach, and resolves internal when blocked.
    try { await surface.requestNativePopout(); }
    catch (cause) { debug(`GM Panel surface kept internal: ${featureId}`, cause); }
  }

  async #reattachNow(featureId, { persist = false, restore = true } = {}) {
    const surface = this.#windows.get(featureId);
    if (!surface) return false;
    // Keep ownership through cleanup so concurrent host refresh cannot bind the same feature.
    // Native close removes the surface from its popup; do not move it first.
    try {
      await surface.close({ panelTransfer: true, animate: false });
    } catch (cause) {
      error(`GM Panel surface failed to reattach: ${featureId}`, cause);
    }
    if (surface.rendered || surface.element?.isConnected) return false;
    if (this.#windows.get(featureId) === surface) this.#windows.delete(featureId);
    if (persist && !this.#closing) await this.#host.setFeatureDetached?.(featureId, false);
    if (restore && !this.#closing && this.#host.rendered) await this.#host.restoreFeature(featureId);
    return true;
  }

  async #refreshNow(featureId) {
    const surface = this.#windows.get(featureId);
    if (!surface?.rendered) return;
    try {
      await surface.render();
      if (!surface.rendered) await this.#reattachNow(featureId, { persist: false });
    } catch (cause) {
      error(`GM Panel surface refresh failed: ${featureId}`, cause);
      await this.#reattachNow(featureId, { persist: false });
    }
  }

  #onWindowClosed(featureId, surface) {
    if (this.#windows.get(featureId) !== surface) return;
    this.#windows.delete(featureId);
    // The shared window notifies synchronously after close: never await here.
    queueMicrotask(() => {
      void this.#enqueue(featureId, () => this.#reattachAfterClose(featureId));
    });
  }

  async #reattachAfterClose(featureId) {
    if (this.#windows.has(featureId)) return;
    if (this.#closing) return;
    try {
      await this.#host.setFeatureDetached?.(featureId, false);
      if (!this.#host.rendered) return;
      await this.#host.restoreFeature(featureId);
    } catch (cause) {
      error(`GM Panel surface reattach failed: ${featureId}`, cause);
    }
  }

  async #prepareSurface(feature) {
    const view = await this.#host.prepareFeatureView(feature);
    return {
      hasFeatures: true,
      featureHtml: view.featureHtml,
      footerHtml: view.footerHtml,
      selectedTokens: await this.#host.getSelectedTokens(),
    };
  }

  async #bindSurface(feature, root) {
    const cleanups = [bindSelectedTokenActions(root, {
      panToToken: (uuid) => this.#host.panToToken(uuid),
    })];
    try {
      const cleanup = await feature.bind(root, this.#host.getSurfaceServices(feature.id));
      if (typeof cleanup === "function") cleanups.push(cleanup);
    } catch (cause) {
      for (const run of cleanups.reverse()) await run();
      throw cause;
    }
    return async () => {
      // Retry only the cleanup that failed, not callbacks already completed.
      while (cleanups.length) {
        await cleanups.at(-1)();
        cleanups.pop();
      }
    };
  }

  async #updateSelectionFooter(surface, selectedTokens) {
    const element = surface?.element;
    if (typeof element?.querySelector !== "function") return;
    const footer = element.querySelector("[data-selected-tokens]");
    if (!footer) return;
    const { renderTemplate } = foundry.applications.handlebars;
    footer.outerHTML = await renderTemplate(selectedTokensTemplate, { selectedTokens });
  }

  #createWindowFactory() {
    const workspace = globalThis.game?.modules?.get?.(CORE_MODULE_ID)?.api?.panelWorkspace;
    const createFeatureWindow = workspace?.createFeatureWindow;
    return typeof createFeatureWindow === "function" ? createFeatureWindow : null;
  }
}
