// Reisevær's map style: OpenFreeMap's clean "Positron" vector style, recoloured – warm sand land, soft blue sea,
// sage forests, white roads with a quiet casing and muted labels – so the route and the weather stand out.
// © OpenFreeMap, OpenMapTiles, OpenStreetMap contributors.
(() => {
  'use strict';
  const C = {
    land: '#f5f2eb', residential: '#ede8df', park: '#e1ecd6', wood: '#dbe8d0', ice: '#fbfdfe',
    water: '#a8d5ea', waterway: '#9ccde4', waterLabel: '#4d8fb1',
    road: '#ffffff', roadCasing: '#e3dccd', motorway: '#fff4d6', motorwayCasing: '#efd9a3', path: '#e2dbcd',
    rail: '#d6d0c4', building: '#e6e0d5', boundary: '#b7a7cc', airport: '#ebe6dc',
    text: '#47525c', textMuted: '#7b858e', halo: 'rgba(255,255,255,0.92)', city: '#2d3640',
  };
  const paint = (layer, props) => { layer.paint = { ...(layer.paint || {}), ...props }; };
  // Labels in the page's language: Sverige/Sweden, Østersjøen/Baltic Sea – one name, never two scripts stacked.
  // Street names stay as they are written locally.
  const nameField = (lang, layerId) => (layerId.startsWith('highway-name')
    ? ['coalesce', ['get', 'name:latin'], ['get', 'name']]
    : lang === 'nb'
      ? ['coalesce', ['get', 'name:nb'], ['get', 'name:no'], ['get', 'name:latin'], ['get', 'name']]
      : ['coalesce', ['get', 'name:en'], ['get', 'name_en'], ['get', 'name:latin'], ['get', 'name']]);
  const isNameLabel = (l) => l.type === 'symbol' && JSON.stringify(l.layout?.['text-field'] ?? '').includes('name');
  function setLanguage(glMap, lang) {
    for (const l of glMap.getStyle().layers) if (isNameLabel(l)) glMap.setLayoutProperty(l.id, 'text-field', nameField(lang, l.id));
  }
  function restyle(style, lang = 'en') {
    for (const l of style.layers) if (isNameLabel(l)) l.layout['text-field'] = nameField(lang, l.id);
    for (const l of style.layers) {
      const id = l.id;
      if (l.type === 'background') paint(l, { 'background-color': C.land });
      else if (id === 'water') paint(l, { 'fill-color': C.water });
      else if (id === 'waterway') paint(l, { 'line-color': C.waterway });
      else if (id === 'park') paint(l, { 'fill-color': C.park, 'fill-opacity': 0.9 });
      else if (id === 'landcover_wood') paint(l, { 'fill-color': C.wood, 'fill-opacity': 0.75 });
      else if (id.startsWith('landcover_ice') || id === 'landcover_glacier') paint(l, { 'fill-color': C.ice });
      else if (id === 'landuse_residential') paint(l, { 'fill-color': C.residential });
      else if (id === 'building') paint(l, { 'fill-color': C.building });
      else if (id.startsWith('aeroway')) l.type === 'fill' ? paint(l, { 'fill-color': C.airport }) : paint(l, { 'line-color': '#e2dccf' });
      else if (id.includes('motorway') && id.includes('casing')) paint(l, { 'line-color': C.motorwayCasing });
      else if (id.includes('motorway') && l.type === 'line') paint(l, { 'line-color': C.motorway });
      else if (id.includes('casing') && l.type === 'line') paint(l, { 'line-color': C.roadCasing });
      else if (id.startsWith('highway_path')) paint(l, { 'line-color': C.path });
      else if (id.startsWith('highway') && l.type === 'line') paint(l, { 'line-color': C.road });
      else if (id.startsWith('railway')) paint(l, { 'line-color': C.rail });
      else if (id.startsWith('boundary')) paint(l, { 'line-color': C.boundary });
      else if (l.type === 'symbol') {
        const water = id.startsWith('water');
        const big = /label_(city|country|state)/.test(id);
        paint(l, { 'text-color': water ? C.waterLabel : big ? C.city : id.startsWith('highway') ? C.textMuted : C.text, 'text-halo-color': C.halo, 'text-halo-width': 1.4 });
      }
    }
    return style;
  }
  window.ReisevaerMapStyle = {
    url: 'https://tiles.openfreemap.org/styles/positron',
    restyle,
    setLanguage,
    attribution: '<a href="https://openfreemap.org/" target="_blank" rel="noopener">OpenFreeMap</a> © <a href="https://www.openmaptiles.org/" target="_blank" rel="noopener">OpenMapTiles</a> © <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> · <a href="https://www.met.no/" target="_blank" rel="noopener">MET Norway</a>',
  };
})();
