import {
  HEADER_COLLAPSED_HEIGHT,
  MODULE_ID,
  MODULE_TITLE_KEY,
} from "../constants.js";
import { debug, error, isDebugEnabled, warn } from "../debug.js";
import { getPanelState, setPanelState } from "../settings.js";
import { sanitizePosition } from "./gm-panel-position.js";
import { getContentElement, getFrameElement, getHeaderElement } from "./gm-panel-app-dom.js";
import { insertHeaderControls, syncHeaderControls } from "./gm-panel-header-controls.js";
import { FEATURE_PARTS } from "./gm-panel-parts.js";
import { GmPanelSelectedTokens } from "./gm-panel-selected-tokens.js";
import { GmPanelSurfaceWindows } from "./gm-panel-surface-window.js";

const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;
const renderTemplate = foundry.applications.handlebars.renderTemplate;
const isSelectionRender = (options) => options.parts?.length === 1 && options.parts[0] === "selectedTokens";

function closestFrom(target, selector) {
  return typeof target?.closest === "function" ? target.closest(selector) : null;
}

export class SimoneGmPanelApp extends HandlebarsApplicationMixin(ApplicationV2) {
  static get DEFAULT_OPTIONS() {
    return {
      id: MODULE_ID,
      classes: ["simone-gm-panel-app"],
      window: {
        frame: true,
        title: MODULE_TITLE_KEY,
        icon: "fa-solid fa-user-shield",
        minimizable: false,
        positioned: true,
        resizable: true,
        contentClasses: ["sgmp-window-content"],
      },
      position: sanitizePosition(getPanelState()),
    };
  }

  static PARTS = {
    navigation: {
      template: "modules/simone-gm-panel/templates/tab-navigation.hbs",
    },
    ...FEATURE_PARTS,
  };

  #registry;
  #surfaces;
  #activeFeatureId = null;
  #collapsed = false;
  #activatedFeatureIds = new Set();
  #featureCleanups = new Map();
  #boundFeatureCleanup = null;
  #focusPending = true;
  #navigationCleanup = null;
  #headerCleanup = null;
  #selectedTokens = new GmPanelSelectedTokens(this);
  #persistStateDebounced = foundry.utils.debounce(() => void this.#persistState(), 250);

  constructor({ registry, ...options } = {}) {
    super(options);
    if (!registry) throw new Error("Simone GM Panel requires a feature registry");
    this.#registry = registry;
    this.#surfaces = new GmPanelSurfaceWindows(this);
    const state = getPanelState();
    this.#activeFeatureId = state.activeFeatureId;
    this.#collapsed = state.collapsed === true;
  }

  get title() {
    return game.i18n.localize(MODULE_TITLE_KEY);
  }

  get hasDetachedSurfaces() {
    return this.#surfaces.size > 0;
  }

  getFeature(featureId) {
    return this.#registry.getFeature(featureId);
  }

  isFeatureDetached(featureId) {
    const normalized = typeof featureId === "string" ? featureId.trim() : "";
    return this.#surfaces.has(normalized);
  }

  getSelectedTokens() {
    return this.#selectedTokens.collect();
  }

  panToToken(uuid) {
    return this.#selectedTokens.panToToken(uuid);
  }

  getSurfaceServices(featureId) {
    return this.#createHostServices(featureId);
  }

  async prepareFeatureView(feature) {
    const featureContext = await feature.prepareContext(this.#createHostContext(feature.id));
    const normalizedContext = featureContext && typeof featureContext === "object"
      ? { ...featureContext }
      : {};
    normalizedContext.tab = {
      id: feature.id,
      group: "primary",
      active: true,
      cssClass: "active",
      label: feature.labelKey,
    };
    return {
      featureHtml: await renderTemplate(feature.template, normalizedContext),
      footerHtml: feature.footerTemplate
        ? await renderTemplate(feature.footerTemplate, normalizedContext)
        : "",
    };
  }

  notifyDetachUnavailable() {
    ui.notifications?.error(game.i18n.localize("SIMONE_GM_PANEL.Notifications.MissingCore"));
  }

  async detachFeature(featureId, mode = "internal") {
    const normalized = typeof featureId === "string" ? featureId.trim() : "";
    if (!normalized || !this.#registry.getFeature(normalized)) return this;
    await this.#surfaces.detach(normalized, mode);
    return this;
  }

  async reattachFeature(featureId) {
    const normalized = typeof featureId === "string" ? featureId.trim() : "";
    if (!normalized || !this.#registry.getFeature(normalized)) return this;
    await this.#surfaces.reattach(normalized);
    return this;
  }

  async reattachAllFeatures() {
    await this.#surfaces.reattachAll();
    return this;
  }

  async focusDetachedFeature(featureId) {
    const normalized = typeof featureId === "string" ? featureId.trim() : "";
    this.#surfaces.focus(normalized);
    return this;
  }

  async refreshDetachedFeature(featureId) {
    const normalized = typeof featureId === "string" ? featureId.trim() : "";
    await this.#surfaces.refresh(normalized);
    return this;
  }

  async refreshDetachedSurfaces() {
    await this.#surfaces.refreshAll();
    return this;
  }

  async refreshSelection() {
    await this.#surfaces.refreshSelection();
    if (this.rendered) await this.render({ parts: ["selectedTokens"] });
  }

  _getHeaderControls() {
    return super._getHeaderControls().filter((control) => !["close", "minimize"].includes(control.action));
  }

  async _renderFrame(options) {
    const frame = await super._renderFrame(options);
    insertHeaderControls(frame, this.#headerControlLabels());
    this.#syncHeaderControls(frame);
    return frame;
  }

  async _prepareContext(options) {
    if (isSelectionRender(options)) return { selectedTokens: this.#selectedTokens.collect() };
    if (options.isFirstRender) this.#surfaces.resume();
    await this.#cleanupBoundFeature();
    this.#registry.freeze();
    this.#normalizeActiveFeature();
    await this.#activateFeatures();

    const context = await super._prepareContext(options);
    const features = this.#registry.getFeatures();
    const dockedFeatures = features.filter((feature) => !this.#surfaces.has(feature.id));
    const active = this.#registry.getFeature(this.#activeFeatureId);

    context.tabs = features.map((feature) => ({
      id: feature.id,
      label: feature.labelKey,
      icon: feature.icon,
      active: feature.id === this.#activeFeatureId,
      detached: this.#surfaces.has(feature.id),
    }));
    context.activeFeatureId = this.#activeFeatureId;
    context.hasFeatures = dockedFeatures.length > 0;
    context.hasDetached = this.#surfaces.size > 0;
    context.canDetach = Boolean(active) && !this.#surfaces.has(active.id);
    context.emptyState = game.i18n.localize(
      features.length > 0 && dockedFeatures.length === 0
        ? "SIMONE_GM_PANEL.Detached.Empty"
        : "SIMONE_GM_PANEL.EmptyState",
    );
    context.featureHtml = "";
    context.footerHtml = "";

    if (active && dockedFeatures.includes(active)) {
      // Freeze the identity of the content being prepared: async feature
      // preparation must never bind whichever tab happens to be active later.
      context.preparedFeatureId = active.id;
      const view = await this.prepareFeatureView(active);
      context.featureHtml = view.featureHtml;
      context.footerHtml = view.footerHtml;
    } else {
      context.preparedFeatureId = null;
    }

    context.selectedTokens = this.#selectedTokens.collect();
    context.isCollapsed = this.#collapsed;
    return context;
  }

  async _onRender(context, options) {
    await super._onRender(context, options);
    if (isSelectionRender(options)) return;
    this.#detachCoreListeners();
    this.#attachCoreListeners();
    this.#selectedTokens.activate();
    if (this.element instanceof HTMLElement) this.#selectedTokens.bind(this.element);
    this.#applyCollapsedState();
    this.#syncHeaderControls(this.element);

    // Bind the feature whose context produced this DOM, never a newer active id.
    const preparedId = typeof context?.preparedFeatureId === "string" ? context.preparedFeatureId : null;
    const prepared = preparedId ? this.#registry.getFeature(preparedId) : null;
    if (prepared && prepared.id === this.#activeFeatureId && !this.#surfaces.has(prepared.id) && this.element instanceof HTMLElement) {
      const cleanup = await prepared.bind(this.element, this.#createHostServices(prepared.id));
      if (typeof cleanup === "function") this.#boundFeatureCleanup = cleanup;
    }

    if (this.#focusPending) {
      this.#focusPending = false;
      this.bringToFront();
    }
    debug("Panel rendered", { activeFeatureId: this.#activeFeatureId, collapsed: this.#collapsed });
  }

  async close(options = {}) {
    try {
      return await this.#surfaces.closeHost(() => super.close(options));
    } catch (cause) {
      // A failed surface close aborts the host close; stay usable for a retry.
      this.#surfaces.resume();
      debug("GM Panel close aborted", cause);
      return this;
    }
  }

  async _preClose(options) {
    const confirmed = await this.#surfaces.closeAll();
    if (!confirmed) {
      this.#surfaces.resume();
      ui.notifications?.error(game.i18n.localize("SIMONE_GM_PANEL.Notifications.CloseBlocked"));
      throw new Error("GM Panel close aborted: a detached surface is still open");
    }
    await this.#cleanupBoundFeature();
    this.#selectedTokens.deactivate();
    this.#detachCoreListeners();

    const features = this.#registry.getFeatures().slice().reverse();
    for (const feature of features) {
      if (!this.#activatedFeatureIds.has(feature.id)) continue;
      try {
        await feature.deactivate();
      } catch (cause) {
        error(`Feature deactivate failed: ${feature.id}`, cause);
      }
      await this.#runFeatureCleanups(feature.id);
    }
    this.#activatedFeatureIds.clear();

    await this.#persistState();
    return super._preClose(options);
  }

  setPosition(position) {
    const next = super.setPosition(position);
    this.#persistStateDebounced();
    return next;
  }

  async restoreFeature(featureId) {
    if (!this.rendered || this.#surfaces.has(featureId)) return this;
    this.#activeFeatureId = featureId;
    await this.#persistState();
    // A restored tab is content recovery, never an explicit focus request.
    await this.render();
    return this;
  }

  /** Explicit user/open request: the next render may raise the host window. */
  focusOnNextRender() {
    this.#focusPending = true;
    return this;
  }

  async selectFeature(featureId) {
    const normalized = typeof featureId === "string" ? featureId.trim() : "";
    if (!normalized || !this.#registry.getFeature(normalized)) {
      throw new Error(`Unknown GM Panel feature: ${String(featureId)}`);
    }
    if (this.#surfaces.has(normalized)) {
      this.#surfaces.focus(normalized);
      return this;
    }
    this.#focusPending = true;
    if (normalized === this.#activeFeatureId) return this.render();
    this.#activeFeatureId = normalized;
    await this.#persistState();
    await this.render({ force: !this.rendered });
    return this;
  }

  async toggleCollapsed() {
    this.#collapsed = !this.#collapsed;
    this.#applyCollapsedState();
    await this.#persistState();
  }

  #normalizeActiveFeature() {
    const features = this.#registry.getFeatures();
    const docked = features.filter((feature) => !this.#surfaces.has(feature.id));
    if (this.#activeFeatureId && docked.some((feature) => feature.id === this.#activeFeatureId)) return;
    this.#activeFeatureId = docked[0]?.id ?? null;
  }

  async #activateFeatures() {
    for (const feature of this.#registry.getFeatures()) {
      if (this.#activatedFeatureIds.has(feature.id)) continue;
      await feature.activate(this.#createHostServices(feature.id));
      this.#activatedFeatureIds.add(feature.id);
    }
  }

  #createHostContext(featureId = this.#activeFeatureId) {
    return {
      isGM: game.user?.isGM === true,
      activeFeatureId: this.#surfaces.has(featureId) ? featureId : this.#activeFeatureId,
      i18n: {
        localize: (key) => game.i18n.localize(key),
        format: (key, data) => game.i18n.format(key, data),
      },
      logger: this.#loggerFacade(),
    };
  }

  #createHostServices(featureId) {
    const services = {
      requestRender: () => this.#requestFeatureRender(featureId),
      panToToken: (uuid) => this.#selectedTokens.panToToken(uuid),
      registerCleanup: (cleanup) => {
        if (typeof cleanup !== "function") return;
        const list = this.#featureCleanups.get(featureId) ?? [];
        list.push(cleanup);
        this.#featureCleanups.set(featureId, list);
      },
      isGM: game.user?.isGM === true,
      i18n: this.#createHostContext().i18n,
      logger: this.#loggerFacade(),
    };
    Object.defineProperty(services, "activeFeatureId", {
      enumerable: true,
      get: () => (this.#surfaces.has(featureId) ? featureId : this.#activeFeatureId),
    });
    Object.defineProperty(services, "selectedTokens", {
      enumerable: true,
      get: () => this.#selectedTokens.collect(),
    });
    return Object.freeze(services);
  }

  #requestFeatureRender(featureId) {
    if (this.#surfaces.has(featureId)) return this.#surfaces.refresh(featureId);
    if (this.#activeFeatureId === featureId && this.rendered) return this.render();
  }

  #loggerFacade() {
    return Object.freeze({ debug, warn, error, isDebugEnabled });
  }

  #headerControlLabels() {
    return {
      label: game.i18n.localize("SIMONE_GM_PANEL.Actions.Label"),
      detachActive: game.i18n.localize("SIMONE_GM_PANEL.Actions.DetachActive"),
      popoutActive: game.i18n.localize("SIMONE_GM_PANEL.Actions.PopoutActive"),
      reattachAll: game.i18n.localize("SIMONE_GM_PANEL.Actions.ReattachAll"),
    };
  }

  #syncHeaderControls(root) {
    const active = this.#registry.getFeature(this.#activeFeatureId);
    syncHeaderControls(root, {
      canDetach: Boolean(active) && !this.#surfaces.has(active.id),
      hasDetached: this.#surfaces.size > 0,
    });
  }

  #attachCoreListeners() {
    const element = this.element;
    if (!(element instanceof HTMLElement)) return;

    const onNavigationClick = (event) => {
      const panelAction = closestFrom(event.target, "[data-panel-action]");
      if (panelAction) {
        event.preventDefault();
        const action = panelAction.dataset.panelAction;
        if (["detach-active", "popout-active"].includes(action) && this.#activeFeatureId) {
          void this.#surfaces.detach(this.#activeFeatureId, action === "popout-active" ? "external" : "internal");
        } else if (action === "reattach-all") {
          void this.#surfaces.reattachAll();
        }
        return;
      }

      const tab = closestFrom(event.target, "[data-feature-id]");
      if (!tab) return;
      event.preventDefault();
      const featureId = tab.dataset?.featureId;
      if (typeof featureId !== "string" || !featureId) return;
      if (this.#surfaces.has(featureId)) {
        this.#surfaces.focus(featureId);
        return;
      }
      void this.selectFeature(featureId);
    };
    element.addEventListener("click", onNavigationClick);
    this.#navigationCleanup = () => element.removeEventListener("click", onNavigationClick);

    const header = getHeaderElement(this);
    if (header instanceof HTMLElement) {
      header.title = game.i18n.localize("SIMONE_GM_PANEL.Header.CollapseHint");
      const onHeaderDoubleClick = (event) => {
        const target = event.target;
        if (!(target instanceof HTMLElement)) return;
        if (target.closest("button, a, input, select, textarea, [data-action]")) return;
        void this.toggleCollapsed();
      };
      header.addEventListener("dblclick", onHeaderDoubleClick);
      this.#headerCleanup = () => header.removeEventListener("dblclick", onHeaderDoubleClick);
    }
  }

  #detachCoreListeners() {
    this.#navigationCleanup?.();
    this.#headerCleanup?.();
    this.#navigationCleanup = null;
    this.#headerCleanup = null;
  }

  async #cleanupBoundFeature() {
    const cleanup = this.#boundFeatureCleanup;
    if (typeof cleanup === "function") {
      await cleanup();
      if (this.#boundFeatureCleanup === cleanup) this.#boundFeatureCleanup = null;
    }
  }

  async #runFeatureCleanups(featureId) {
    const cleanups = this.#featureCleanups.get(featureId) ?? [];
    this.#featureCleanups.delete(featureId);
    for (const cleanup of cleanups.reverse()) await cleanup();
  }

  #applyCollapsedState() {
    const frame = getFrameElement(this);
    const content = getContentElement(this);
    if (!(frame instanceof HTMLElement) || !(content instanceof HTMLElement)) return;

    frame.classList.toggle("sgmp-collapsed", this.#collapsed);
    content.hidden = this.#collapsed;
    if (this.#collapsed) {
      const current = this.getPosition() ?? getPanelState();
      super.setPosition({
        left: current.left,
        top: current.top,
        width: current.width,
        height: HEADER_COLLAPSED_HEIGHT,
      });
      return;
    }

    super.setPosition(sanitizePosition(getPanelState()));
  }

  getPosition() {
    const frame = getFrameElement(this);
    if (!(frame instanceof HTMLElement)) return null;
    const rect = frame.getBoundingClientRect();
    return { top: rect.top, left: rect.left, width: rect.width, height: rect.height };
  }

  async #persistState() {
    const position = this.getPosition();
    if (!position) return;
    const previous = getPanelState();
    await setPanelState({
      top: position.top,
      left: position.left,
      width: position.width,
      height: this.#collapsed ? previous.height : position.height,
      collapsed: this.#collapsed,
      activeFeatureId: this.#activeFeatureId,
    });
  }
}
