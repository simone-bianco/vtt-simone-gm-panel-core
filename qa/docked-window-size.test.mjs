import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { loadVmModule } from "./helpers/vm-loader.mjs";

const source = (path) => fileURLToPath(new URL(`../scripts/${path}`, import.meta.url));

test("the docked shell restores each feature's dimensions across selection, collapse and reopen", async () => {
  let state = { top: 80, left: 80, width: 420, height: 320, collapsed: false, activeFeatureId: "luck" };
  class Element {
    classList = { toggle() {} };
    addEventListener() {}
    removeEventListener() {}
    querySelector() { return null; }
    contains() { return false; }
  }
  class ApplicationV2 {
    constructor() {
      this.rendered = true;
      this.element = new Element();
      this.frame = new Element();
      this.frame.getBoundingClientRect = () => this.position;
      this.content = new Element();
    }
    async _prepareContext() { return {}; }
    async _onRender() {}
    setPosition(position) { this.position = { ...this.position, ...position }; }
    bringToFront() {}
    async render(options = {}) {
      const context = await this._prepareContext(options);
      await this._onRender(context, options);
      return this;
    }
  }
  const { namespace } = await loadVmModule(source("ui/gm-panel-app.js"), {
    globals: {
      HTMLElement: Element,
      Hooks: { on: () => 1, off() {} },
      game: {
        user: { isGM: true },
        i18n: { localize: (key) => key, format: (key) => key },
        modules: { get: () => null },
      },
      foundry: {
        applications: {
          api: { ApplicationV2, HandlebarsApplicationMixin: (Base) => class extends Base {} },
          handlebars: { renderTemplate: async () => "" },
        },
        utils: { debounce: (callback) => callback },
      },
      __read: () => state,
      __write: (value) => { state = value; },
    },
    stubs: {
      [source("debug.js")]: "export const debug=()=>{}, warn=()=>{}, error=()=>{}, isDebugEnabled=()=>false;",
      [source("settings.js")]: "export const getPanelState=()=>__read(), setPanelState=async(value)=>__write(value);",
      [source("ui/gm-panel-app-dom.js")]: "export const getFrameElement=app=>app.frame, getContentElement=app=>app.content, getHeaderElement=()=>null;",
      [source("ui/gm-panel-selected-tokens.js")]: "export const bindSelectedTokenActions=()=>()=>{}; export class GmPanelSelectedTokens { activate(){} bind(){} collect(){return [];} }",
    },
  });
  const features = new Map(["luck", "days"].map((id) => [id, {
    id, order: 0, labelKey: id, template: id, prepareContext: () => ({}), activate() {}, bind() {},
  }]));
  const registry = {
    getFeatures: () => [...features.values()],
    getFeature: (id) => features.get(id),
    freeze() {},
  };
  const dimensions = (app) => [app.position.width, app.position.height];
  const app = new namespace.SimoneGmPanelApp({ registry });
  await app.render();
  app.setPosition({ width: 510, height: 495 });
  await app.selectFeature("days");
  app.setPosition({ width: 620, height: 580 });
  await app.selectFeature("luck");
  assert.deepEqual(dimensions(app), [510, 495]);
  await app.toggleCollapsed();
  await app.selectFeature("days");
  await app.toggleCollapsed();
  assert.deepEqual(dimensions(app), [620, 580]);
  const reopened = new namespace.SimoneGmPanelApp({ registry });
  await reopened.render();
  assert.deepEqual(dimensions(reopened), [620, 580]);
  await reopened.selectFeature("luck");
  assert.deepEqual(dimensions(reopened), [510, 495]);
});
