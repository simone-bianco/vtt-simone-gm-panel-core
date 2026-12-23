import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { loadVmModule } from "./helpers/vm-loader.mjs";

const qaDir = dirname(fileURLToPath(import.meta.url));
const coreRoot = resolve(qaDir, "..");
const { namespace: headerControls } = await loadVmModule(resolve(coreRoot, "scripts/ui/gm-panel-header-controls.js"));

class FakeElement {
  constructor() {
    this.listeners = new Map();
    this.hidden = false;
    this.classList = { toggle() {} };
    this.footer = { outerHTML: "" };
  }

  addEventListener(name, callback) {
    const list = this.listeners.get(name) ?? [];
    list.push(callback);
    this.listeners.set(name, list);
  }

  removeEventListener(name, callback) {
    const list = this.listeners.get(name) ?? [];
    this.listeners.set(name, list.filter((entry) => entry !== callback));
  }

  listenerCount(name) {
    return (this.listeners.get(name) ?? []).length;
  }

  closest() { return null; }
  contains(element) { return element !== null; }
  querySelector(selector) { return selector === "[data-selected-tokens]" ? this.footer : null; }
  getBoundingClientRect() { return { top: 10, left: 20, width: 400, height: 300 }; }
}

class FakeSurface {
  constructor(options, observations) {
    this.options = options;
    this.observations = observations;
    this.window = {};
    this.element = new FakeElement();
    this.rendered = false;
    this.renderCalls = 0;
    this.popoutCalls = 0;
    this.detachCalls = 0;
    this.attachCalls = 0;
    this.focusCalls = 0;
    this.closeCalls = [];
    this.cleanup = null;
  }

  async render(options = {}) {
    this.renderCalls += 1;
    const cleanup = this.cleanup;
    if (typeof cleanup === "function") { await cleanup(); this.cleanup = null; }
    const context = await this.options.prepare(options);
    this.rendered = true;
    const next = await this.options.bind(this.element, context, options);
    if (typeof next === "function") this.cleanup = next;
    if (this.observations.failRenderFor === this.options.id) throw new Error("Surface render failed");
    return this;
  }

  requestNativePopout() {
    this.popoutCalls += 1;
    if (this.observations.blockPopout) return Promise.resolve(this);
    this.window.windowId = this.options.id;
    return Promise.resolve(this);
  }

  detachWindow() {
    this.detachCalls += 1;
    throw new Error("The host must use requestNativePopout()");
  }

  async attachWindow() {
    this.attachCalls += 1;
    delete this.window.windowId;
    return this;
  }

  async close(options = {}) {
    this.closeCalls.push(options);
    if (this.observations.failClose.has(this.options.id)) throw new Error("Surface close failed");
    if (typeof this.cleanup === "function") {
      const cleanup = this.cleanup;
      await cleanup();
      this.cleanup = null;
    }
    this.rendered = false;
    this.element = null;
    if (options.panelTransfer !== true) this.options.onClosed();
    return this;
  }

  bringToFront() { this.focusCalls += 1; }
}

function featureDescriptor(id, order, observations) {
  return {
    apiVersion: 1,
    id,
    labelKey: `${id.toUpperCase()}.Title`,
    icon: `fa-solid fa-${id}`,
    order,
    template: `${id}.hbs`,
    async prepareContext(host) {
      observations.events.push(`context:${id}:${host.activeFeatureId}`);
      const gate = observations.prepareGates[id];
      if (gate) {
        delete observations.prepareGates[id];
        await gate;
      }
      return { id };
    },
    async activate(services) {
      observations.events.push(`activate:${id}`);
      observations.services[id] = services;
    },
    async deactivate() { observations.events.push(`deactivate:${id}`); },
    async bind(element, services) {
      observations.events.push(`bind:${id}:${services.activeFeatureId}`);
      observations.binds[id] = (observations.binds[id] ?? 0) + 1;
      return async () => { if (observations.failCleanup.has(id)) throw Error("Feature cleanup failed"); observations.events.push(`unbind:${id}`); };
    },
  };
}

async function fixture() {
  const observations = {
    events: [], createCalls: [], windows: [], binds: {}, services: {},
    blockPopout: false, notifications: [], focusCalls: 0,
    prepareGates: {}, failClose: new Set(), failCleanup: new Set(), failRenderFor: null,
  };
  const rootElement = new FakeElement();
  const headerElement = new FakeElement();
  const contentElement = new FakeElement();
  const frameElement = new FakeElement();
  const persisted = [];
  let storedState = { top: 10, left: 20, width: 400, height: 300, collapsed: false, activeFeatureId: "luck", detachedFeatureIds: [] };

  class ApplicationV2 {
    constructor() {
      this.element = rootElement;
      this.rendered = true;
      this.renderCalls = 0;
      this.position = {};
    }
    async _prepareContext() { return {}; }
    async _onRender() {}
    async _preClose() {}
    _getHeaderControls() { return [{ action: "close" }, { action: "other" }]; }
    bringToFront() { observations.focusCalls += 1; }
    async render(options = {}) { this.renderCalls += 1; const context = await this._prepareContext(options); await this._onRender(context, options); return this; }
    async close(options = {}) { await this._preClose(options); this.rendered = false; return this; }
    setPosition(position) { this.position = position; return position; }
    getPosition() { return this.position; }
  }

  const createFeatureWindow = (options) => {
    observations.createCalls.push(options);
    const window = new FakeSurface(options, observations);
    observations.windows.push(window);
    return window;
  };

  const { namespace: registryNs } = await loadVmModule(resolve(coreRoot, "scripts/feature-registry.js"));
  const { namespace: appNs } = await loadVmModule(resolve(coreRoot, "scripts/ui/gm-panel-app.js"), {
    globals: {
      game: {
        user: { isGM: true },
        i18n: { localize: (key) => key, format: (key) => key },
        modules: { get: (id) => (id === "simone-homebrew" ? { api: { panelWorkspace: { createFeatureWindow } } } : undefined) },
      },
      Hooks: { on: (_name, callback) => callback, off() {} },
      foundry: {
        applications: {
          api: { ApplicationV2, HandlebarsApplicationMixin: (Base) => class extends Base {} },
          handlebars: { renderTemplate: async (template) => `<${template}>` },
        },
        utils: { debounce: (fn) => fn },
      },
      HTMLElement: FakeElement,
      Element: FakeElement,
      ui: { notifications: { error: (message) => observations.notifications.push(message) } },
      __getState: () => structuredClone(storedState),
      __setState: async (state) => {
        storedState = structuredClone(state);
        persisted.push(structuredClone(state));
      },
      __root: rootElement,
      __header: headerElement,
      __content: contentElement,
      __frame: frameElement,
    },
    stubs: {
      [resolve(coreRoot, "scripts/debug.js")]: "export const debug=()=>{}; export const warn=()=>{}; export const error=()=>{}; export const isDebugEnabled=()=>false;",
      [resolve(coreRoot, "scripts/settings.js")]: "export const getPanelState=()=>globalThis.__getState(); export const setPanelState=(x)=>globalThis.__setState(x);",
      [resolve(coreRoot, "scripts/ui/gm-panel-position.js")]: "export const sanitizePosition=(x)=>x;",
      [resolve(coreRoot, "scripts/ui/gm-panel-app-dom.js")]: "export const getContentElement=()=>globalThis.__content; export const getFrameElement=()=>globalThis.__frame; export const getHeaderElement=()=>globalThis.__header;",
    },
  });

  const registry = new registryNs.FeatureRegistry();
  registry.registerFeature(featureDescriptor("soundboards", 20, observations));
  registry.registerFeature(featureDescriptor("luck", 10, observations));
  const app = new appNs.SimoneGmPanelApp({ registry });
  const initialContext = await app._prepareContext({});
  await app._onRender(initialContext, {});

  return { app, observations, registry, rootElement, persisted, AppClass: appNs.SimoneGmPanelApp };
}

async function flush() {
  await new Promise(setImmediate);
  await new Promise(setImmediate);
}

test("detach moves one managed surface and the panel falls back to a docked tab", async () => {
  const { app, observations, rootElement } = await fixture();
  assert.equal(observations.createCalls.length, 0);

  await app.detachFeature("luck");
  assert.equal(observations.createCalls.length, 1);
  const created = observations.createCalls[0];
  assert.ok(created.classes.includes("simone-gm-panel-app"), "surface root must match core selectors");
  assert.ok(created.classes.includes("simone-panel-feature-window") === false);
  assert.equal(created.id, "simone-gm-panel-feature-luck");
  assert.equal(observations.windows[0].detachCalls, 0, "internal detach does not open a browser window");
  assert.equal(app.isFeatureDetached("luck"), true);

  const context = await app._prepareContext({});
  assert.equal(context.activeFeatureId, "soundboards", "detaching the active tab must fall back");
  assert.equal(context.tabs.find((tab) => tab.id === "luck").detached, true);
  assert.equal(context.hasDetached, true);
  assert.equal(context.canDetach, true);

  await app._onRender(context, {});
  assert.equal(observations.binds.luck, 2, "a detached feature is never rebound into the panel");
  assert.equal(rootElement.listenerCount("click"), 2, "the panel keeps one navigation and one footer listener");
  assert.equal(observations.services.luck.activeFeatureId, "luck");

  await app.detachFeature("soundboards");
  const allDetached = await app._prepareContext({});
  assert.equal(allDetached.activeFeatureId, null);
  assert.equal(allDetached.hasFeatures, false);
  assert.equal(allDetached.canDetach, false);
  assert.equal(allDetached.emptyState, "SIMONE_GM_PANEL.Detached.Empty");
});

test("detached surfaces bind once with owning services and one token footer listener", async () => {
  const { app, observations } = await fixture();
  await app.detachFeature("luck");

  const surface = observations.windows[0];
  assert.equal(observations.binds.luck, 2, "main bind plus exactly one surface bind");
  assert.ok(observations.events.includes("bind:luck:luck"), "surface bind receives its own feature id");
  assert.equal(observations.services.luck.activeFeatureId, "luck", "gates open for a detached owner");
  assert.equal(surface.element.listenerCount("click"), 1);
  assert.equal(observations.createCalls[0].parts.content.template, "modules/simone-gm-panel/templates/feature-content.hbs");
  assert.equal(observations.createCalls[0].parts.selectedTokens.template, "modules/simone-gm-panel/templates/selected-tokens-footer.hbs");

  const panelRenders = app.renderCalls;
  const surfaceRenders = surface.renderCalls;
  await observations.services.luck.requestRender();
  assert.equal(surface.renderCalls, surfaceRenders + 1, "feature renders route to the detached surface");
  assert.equal(app.renderCalls, panelRenders, "detached renders must not re-render the panel");
});

test("native surface close reattaches the feature and activates its tab", async () => {
  const { app, observations } = await fixture();
  await app.detachFeature("luck");
  const surface = observations.windows[0];

  await surface.close();
  await flush();

  assert.equal(app.isFeatureDetached("luck"), false);
  const context = await app._prepareContext({});
  assert.equal(context.activeFeatureId, "luck");
  assert.equal(context.hasDetached, false);
});

test("rapid repeated transitions stay serialized with one mount per feature", async () => {
  const { app, observations } = await fixture();

  await Promise.all([app.detachFeature("luck"), app.detachFeature("luck"), app.detachFeature("luck")]);
  assert.equal(observations.createCalls.length, 1, "one window per feature");
  assert.ok(observations.windows[0].focusCalls >= 1, "repeat detach focuses the existing window");

  await Promise.all([app.reattachFeature("luck"), app.reattachFeature("luck")]);
  assert.equal(app.isFeatureDetached("luck"), false);
  assert.equal(observations.windows[0].attachCalls, 0, "reattach closes the native surface directly");

  await Promise.all([
    app.detachFeature("luck"),
    app.reattachFeature("luck"),
    app.detachFeature("luck"),
  ]);
  assert.equal(observations.createCalls.length, 3, "each serialized detach mounts one window");
  assert.equal(app.isFeatureDetached("luck"), true);
});

test("a blocked popup keeps the internal surface and never rolls back", async () => {
  const { app, observations } = await fixture();
  observations.blockPopout = true;

  await app.detachFeature("luck", "external");

  const surface = observations.windows[0];
  assert.equal(app.isFeatureDetached("luck"), true);
  assert.equal(surface.rendered, true);
  assert.equal(surface.popoutCalls, 1, "the shared native popout is requested");
  assert.equal(surface.detachCalls, 0, "the host never drives the native detach directly");
  assert.equal(surface.window.windowId, undefined);
  assert.equal(observations.notifications.length, 0, "Foundry owns the popup notification");

  const surfaceRenders = surface.renderCalls;
  await observations.services.luck.requestRender();
  assert.equal(surface.renderCalls, surfaceRenders + 1, "internal surface stays usable");
});

test("panel close closes surfaces before deactivating features and suppresses reattach", async () => {
  const { app, observations } = await fixture();
  await app.detachFeature("luck");
  await app.detachFeature("soundboards");
  const [luckSurface, soundsSurface] = observations.windows;

  const rendersBeforeClose = app.renderCalls;
  await app.close();
  await flush();

  assert.deepEqual({ ...luckSurface.closeCalls[0] }, { panelTransfer: true, animate: false });
  assert.deepEqual({ ...soundsSurface.closeCalls[0] }, { panelTransfer: true, animate: false });
  assert.equal(app.isFeatureDetached("luck"), false);
  assert.equal(app.renderCalls, rendersBeforeClose, "closing must not reattach or re-render");
  const closeIndex = observations.events.indexOf("unbind:soundboards");
  const deactivateIndex = observations.events.indexOf("deactivate:soundboards");
  assert.ok(closeIndex === -1 || closeIndex < deactivateIndex, "surface cleanup precedes deactivation");
  assert.ok(observations.events.includes("deactivate:luck"));
});

test("refresh and selection updates target only their owning surface", async () => {
  const { app, observations } = await fixture();
  await app.detachFeature("luck");
  const surface = observations.windows[0];

  const surfaceRenders = surface.renderCalls;
  await app.refreshDetachedFeature("luck");
  assert.equal(surface.renderCalls, surfaceRenders + 1);
  await app.refreshDetachedSurfaces();
  assert.equal(surface.renderCalls, surfaceRenders + 2);

  const binds = observations.binds.luck;
  const panelRenders = app.renderCalls;
  await app.refreshSelection();
  assert.equal(app.renderCalls, panelRenders + 1, "panel selection render keeps its existing part contract");
  assert.equal(observations.binds.luck, binds, "selection refresh must not rebind the feature");
  assert.ok(surface.element.footer.outerHTML.includes("selected-tokens-footer.hbs"));
});

test("navigation clicks focus detached tabs and expose the header actions", async () => {
  const { app, observations, rootElement } = await fixture();
  await app.detachFeature("luck");
  await app._prepareContext({});
  const click = rootElement.listeners.get("click")[0];

  let prevented = 0;
  const preventDefault = () => { prevented += 1; };
  const tab = Object.assign(new FakeElement(), { dataset: { featureId: "luck" } });
  tab.closest = (selector) => (selector === "[data-feature-id]" ? tab : null);
  click({ target: tab, preventDefault });
  assert.equal(prevented, 1);
  assert.ok(observations.windows[0].focusCalls >= 1, "detached tab click focuses instead of selecting");

  const rendersBeforeAction = app.renderCalls;
  const action = Object.assign(new FakeElement(), { dataset: { panelAction: "reattach-all" } });
  action.closest = (selector) => (selector === "[data-panel-action]" ? action : null);
  click({ target: action, preventDefault });
  await flush();
  assert.equal(app.isFeatureDetached("luck"), false);
  assert.ok(app.renderCalls > rendersBeforeAction);
});

test("navigation template marks detached tabs without lateral detach controls", async () => {
  const source = await readFile(resolve(coreRoot, "templates/tab-navigation.hbs"), "utf8");
  assert.ok(source.includes("sgmp-tab-detached"));
  assert.ok(source.includes("sgmp-tab-badge"));
  assert.ok(!source.includes("sgmp-panel-actions"));
  assert.ok(!source.includes("data-panel-action"));
  assert.ok(!source.includes("<button"));

  const foundryRoot = findFoundryRoot(coreRoot);
  if (!foundryRoot) return;
  const require = createRequire(join(foundryRoot, "package.json"));
  const handlebars = require("handlebars").create();
  const translations = JSON.parse(await readFile(resolve(coreRoot, "languages/en.json"), "utf8")).SIMONE_GM_PANEL;
  handlebars.registerHelper("localize", (key) => key.split(".").slice(1).reduce((value, part) => value[part], translations));
  const template = handlebars.compile(source);
  const html = template({
    tabs: [
      { id: "luck", label: "SIMONE_GM_PANEL.Title", icon: "fa-solid fa-dice", active: false, detached: true },
      { id: "soundboards", label: "SIMONE_GM_PANEL.Title", icon: "fa-solid fa-music", active: true, detached: false },
    ],
  });
  assert.equal((html.match(/sgmp-tab-detached/g) ?? []).length, 1);
  assert.ok(!html.includes("data-panel-action"));
  assert.ok(!html.includes("panel-workspace-header"));
  assert.ok(!html.includes("<button"));
});

test("header controls render three icon-only actions before the native ellipsis", () => {
  const labels = {
    label: "Panel windows",
    detachActive: "Detach inside Foundry",
    popoutActive: "Open in a browser window",
    reattachAll: "Bring detached features back into the panel",
  };
  const html = headerControls.headerControlsHtml(labels);
  assert.equal((html.match(/class="panel-workspace-header-controls"/g) ?? []).length, 1);
  assert.equal((html.match(/class="header-control panel-workspace-header-button"/g) ?? []).length, 3);
  assert.ok(html.includes('class="header-control panel-workspace-header-button"'), "native header-control class keeps the window drag handler away from the buttons");
  assert.ok(html.includes('role="group" aria-label="Panel windows"'));

  const actions = [...html.matchAll(/data-panel-action="([^"]+)"/g)].map((match) => match[1]);
  assert.deepEqual(actions, ["detach-active", "popout-active", "reattach-all"]);
  const icons = [...html.matchAll(/<i class="fa-solid ([^"]+)" inert><\/i>/g)].map((match) => match[1]);
  assert.deepEqual(icons, ["fa-clone", "fa-arrow-up-right-from-square", "fa-right-to-bracket"]);
  for (const label of [labels.detachActive, labels.popoutActive, labels.reattachAll]) {
    assert.ok(html.includes(`title="${label}"`));
    assert.ok(html.includes(`aria-label="${label}"`));
  }
  assert.doesNotMatch(html, /<span|control-label|sgmp-panel-action/);

  const escaped = headerControls.headerControlsHtml({ label: '"><script>' });
  assert.ok(escaped.includes('aria-label="&quot;&gt;&lt;script&gt;"'));
  assert.ok(!escaped.includes("<script>"));
});

test("header controls are inserted immediately before the native ellipsis anchor", () => {
  const inserted = [];
  const selectors = [];
  const anchor = { insertAdjacentHTML: (position, html) => inserted.push({ position, html }) };
  const frame = { querySelector: (selector) => { selectors.push(selector); return anchor; } };

  assert.equal(headerControls.insertHeaderControls(frame, { label: "Panel windows" }), true);
  assert.deepEqual(selectors, ['button[data-action="toggleControls"]']);
  assert.equal(inserted[0].position, "beforebegin");
  assert.ok(inserted[0].html.includes("panel-workspace-header-controls"));
  assert.equal(headerControls.insertHeaderControls({ querySelector: () => null }, {}), false);
  assert.equal(headerControls.insertHeaderControls(null, {}), false);
});

test("header control disabled state follows the current detach availability", () => {
  assert.deepEqual({ ...headerControls.headerControlDisabledState({ canDetach: true, hasDetached: true }) }, {
    "detach-active": false,
    "popout-active": false,
    "reattach-all": false,
  });
  assert.deepEqual({ ...headerControls.headerControlDisabledState({ canDetach: false, hasDetached: false }) }, {
    "detach-active": true,
    "popout-active": true,
    "reattach-all": true,
  });
  assert.deepEqual({ ...headerControls.headerControlDisabledState() }, {
    "detach-active": true,
    "popout-active": true,
    "reattach-all": true,
  });

  const buttons = ["detach-active", "popout-active", "reattach-all"]
    .map((action) => ({ dataset: { panelAction: action }, disabled: false }));
  const root = { querySelectorAll: (selector) => (selector === "[data-panel-action]" ? buttons : []) };
  headerControls.syncHeaderControls(root, { canDetach: false, hasDetached: true });
  assert.deepEqual(buttons.map((button) => button.disabled), [true, true, false]);
  headerControls.syncHeaderControls(root, { canDetach: true, hasDetached: false });
  assert.deepEqual(buttons.map((button) => button.disabled), [false, false, true]);
  assert.doesNotThrow(() => headerControls.syncHeaderControls(null, { canDetach: true }));
});

test("the panel mounts header controls and CSS keeps the shared 24px geometry", async () => {
  const appSource = await readFile(resolve(coreRoot, "scripts/ui/gm-panel-app.js"), "utf8");
  assert.match(appSource, /async _renderFrame\(options\)/);
  assert.match(appSource, /insertHeaderControls\(frame, this\.#headerControlLabels\(\)\)/);
  assert.match(appSource, /this\.#syncHeaderControls\(this\.element\)/);
  assert.match(appSource, /canDetach: Boolean\(active\) && !this\.#surfaces\.has\(active\.id\)/);
  assert.match(appSource, /hasDetached: this\.#surfaces\.size > 0/);

  const css = await readFile(resolve(coreRoot, "styles/module-base.css"), "utf8");
  assert.match(css, /\.panel-workspace-header-controls\s*\{[^}]*gap:\s*2px;/);
  assert.match(css, /\.panel-workspace-header-button\s*\{[^}]*width:\s*24px;[^}]*height:\s*24px;/);
  assert.match(css, /\.panel-workspace-header-button\s*\{[^}]*color:\s*inherit;[^}]*background:\s*transparent;/);
  assert.doesNotMatch(css, /sgmp-panel-action/);
});

function findFoundryRoot(start) {
  let directory = start;
  for (let depth = 0; depth < 6; depth += 1) {
    const candidate = join(directory, "foundryvtt");
    if (existsSync(join(candidate, "package.json"))) return candidate;
    directory = dirname(directory);
  }
  return null;
}

test("host cleanup precedes the detached binding and pop-out promotes the same surface", async () => {
  const {app, observations} = await fixture();
  await app.detachFeature("luck", "internal");
  const events = observations.events;
  assert.ok(events.indexOf("unbind:luck") < events.lastIndexOf("bind:luck:luck"));
  assert.equal(observations.windows[0].popoutCalls, 0);
  await app.detachFeature("luck", "external");
  assert.equal(observations.windows.length, 1);
  assert.equal(observations.windows[0].popoutCalls, 1);
  assert.equal(observations.windows[0].detachCalls, 0);
  await app.reattachFeature("luck");
  assert.equal(observations.windows[0].attachCalls, 0);
  assert.equal(app.isFeatureDetached("luck"), false);
});
test("closing the host during concurrent detach requests drains all owned surfaces", async () => {
  const {app, observations} = await fixture();
  const first = app.detachFeature("luck");
  const second = app.detachFeature("soundboards");
  await Promise.all([first, second, app.close()]);
  assert.equal(app.hasDetachedSurfaces, false);
  assert.equal(observations.windows.every(surface => !surface.rendered), true);
  assert.equal(app.rendered, false);
});

test("detach only uses the shared native surface, not a parallel popup runtime", async () => {
  const files = ["scripts/ui/gm-panel-app.js", "scripts/ui/gm-panel-surface-window.js"];
  const source = (await Promise.all(files.map(file => readFile(resolve(coreRoot, file), "utf8")))).join("\n");
  assert.match(source, /panelWorkspace/);
  assert.match(source, /requestNativePopout\(/);
  assert.doesNotMatch(source, /\.detachWindow\(/);
  assert.doesNotMatch(source, /\bwindow\.open\(|\bpostMessage\(|<iframe|\bApplicationV1\b/);
});

test("a gated prepare binds its own feature, never the newer selection", async () => {
  const { app, observations } = await fixture();
  const events = observations.events;
  let release;
  observations.prepareGates.luck = new Promise((resolve) => { release = resolve; });

  const preparing = app._prepareContext({});
  while (observations.prepareGates.luck) await Promise.resolve();
  assert.ok(events.at(-1).startsWith("context:luck"), "Luck prepare is grounded");

  // User selects another feature while the prepared context is still pending.
  await app.selectFeature("soundboards");
  assert.equal(observations.binds.soundboards, 1, "the newer selection binds after its own prepare");

  release();
  const context = await preparing;
  assert.equal(context.preparedFeatureId, "luck");
  await app._onRender(context, {});

  assert.equal(events.includes("bind:soundboards:luck"), false, "no cross-feature binding");
  assert.equal(events.includes("bind:soundboards:soundboards"), true);
  assert.equal(observations.binds.luck, 1, "superseded markup remains inert until the next render");
});

test("a rejected surface close keeps ownership and aborts the host close", async () => {
  const { app, observations } = await fixture();
  await app.detachFeature("luck");
  observations.failClose.add("simone-gm-panel-feature-luck");

  await assert.rejects(app._preClose({}), /detached surface is still open/);
  assert.equal(app.isFeatureDetached("luck"), true, "ownership is retained until the close is confirmed");
  assert.equal(observations.windows[0].rendered, true, "the live surface is not orphaned");
  assert.equal(observations.events.includes("deactivate:luck"), false, "live features stay active");
  assert.ok(observations.notifications.some((message) => message.includes("CloseBlocked")));

  observations.failClose.clear();
  await app.close();
  assert.equal(app.isFeatureDetached("luck"), false);
  assert.equal(app.rendered, false, "the panel closes after recovery");
  assert.equal(observations.events.includes("deactivate:luck"), true);
});

test("a failed rollback keeps the live surface instead of rebinding the host", async () => {
  const { app, observations } = await fixture();
  observations.failRenderFor = "simone-gm-panel-feature-luck";
  observations.failClose.add("simone-gm-panel-feature-luck");

  await app.detachFeature("luck");

  assert.equal(app.isFeatureDetached("luck"), true, "the live surface remains the single owner");
  assert.equal(observations.windows[0].rendered, true);
  assert.equal(observations.binds.luck, 2, "the host never rebinds the feature into the panel");
});

test("background refresh never steals focus while explicit selection does", async () => {
  const { app, observations } = await fixture();
  assert.equal(observations.focusCalls, 1, "the initial render focuses once");

  await app.detachFeature("luck");
  assert.equal(observations.focusCalls, 1, "detaching re-renders the host without focus");

  await observations.services.soundboards.requestRender();
  assert.equal(observations.focusCalls, 1, "docked background refresh must not focus");

  await app.refreshSelection();
  assert.equal(observations.focusCalls, 1, "selection refresh must not focus");

  await app.selectFeature("soundboards");
  assert.equal(observations.focusCalls, 2, "explicit selection raises the panel");
});

test("host cleanup rejection prevents detaching and the original cleanup can be retried", async () => {
  const {app, observations} = await fixture();
  observations.failCleanup.add("luck");
  await app.detachFeature("luck");
  assert.equal(app.isFeatureDetached("luck"), false);
  assert.equal(observations.binds.luck, 1);
  observations.failCleanup.clear();
  await app.detachFeature("luck");
  assert.equal(app.isFeatureDetached("luck"), true);
  assert.equal(observations.binds.luck, 2);
});
test("resolved close without teardown must not return ownership to the GM host", async () => {
  const {app, observations} = await fixture();await app.detachFeature("luck");
  const surface=observations.windows[0];const close=surface.close.bind(surface);
  surface.close=async()=>surface;
  await app.reattachFeature("luck");assert.equal(app.isFeatureDetached("luck"),true);
  await app.close();assert.equal(app.rendered,true);assert.equal(app.isFeatureDetached("luck"),true);
  surface.close=close;await app.close();assert.equal(app.rendered,false);assert.equal(app.isFeatureDetached("luck"),false);
});

test("detached features persist across host close and reload as internal surfaces until user reattaches", async () => {
  const { app, observations, registry, persisted, AppClass } = await fixture();
  await app.detachFeature("luck", "external");
  assert.deepEqual(persisted.at(-1).detachedFeatureIds, ["luck"]);
  assert.equal(observations.windows[0].popoutCalls, 1);

  // Closing the host (or refreshing) keeps detachedFeatureIds intact.
  await app.close();
  assert.equal(app.isFeatureDetached("luck"), false);
  assert.deepEqual(persisted.at(-1).detachedFeatureIds, ["luck"]);

  // Fresh app instance simulates page reload.
  const reopened = new AppClass({ registry });
  await reopened.render({ force: true });
  await reopened.restoreDetachedFeatures();
  await flush();

  assert.equal(reopened.isFeatureDetached("luck"), true);
  assert.equal(observations.windows.at(-1).popoutCalls, 0, "reload restores internally to avoid popup blockers");

  // User closing the window via native X removes it from persisted state.
  await observations.windows.at(-1).close();
  await flush();
  assert.equal(reopened.isFeatureDetached("luck"), false);
  assert.deepEqual(persisted.at(-1).detachedFeatureIds, []);

  // Reattach all clears every detached feature in the first persisted write.
  await reopened.detachFeature("luck");
  await reopened.detachFeature("soundboards");
  const writesBeforeReattachAll = persisted.length;
  await reopened.reattachAllFeatures();
  const reattachWrites = persisted.slice(writesBeforeReattachAll);
  assert.ok(reattachWrites.length >= 1);
  assert.deepEqual(reattachWrites[0].detachedFeatureIds, []);
  assert.ok(reattachWrites.every((entry) => entry.detachedFeatureIds.length === 0));
});

test("failed detach does not persist a detached feature id", async () => {
  const { app, observations, persisted } = await fixture();
  observations.failRenderFor = "simone-gm-panel-feature-luck";
  await app.detachFeature("luck");
  assert.equal(app.isFeatureDetached("luck"), false);
  assert.equal(persisted.some((state) => state.detachedFeatureIds?.includes("luck")), false);
});
