export function prepareBookmarks(features, activeFeatureId, isDetached) {
  return features.map((feature) => {
    const key = `SIMONE_GM_PANEL.Bookmarks.${feature.id}`;
    const translated = game.i18n.localize(key);
    return {
      id: feature.id,
      label: feature.labelKey,
      bookmark: translated === key ? null : translated,
      icon: feature.icon,
      active: feature.id === activeFeatureId,
      detached: isDetached(feature.id),
    };
  });
}
