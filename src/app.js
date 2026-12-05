import {
  Map as MLMap,
  Marker,
  NavigationControl,
  AttributionControl,
  setWorkerUrl,
  addProtocol,
} from 'maplibre-gl'
import mapWorkerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url'
import ElevationWorker from './elevation.worker.js?worker'

if (import.meta.env.PROD) setWorkerUrl(mapWorkerUrl)

/* ============================================================
   Источники данных (всё бесплатное, без ключей)
   ============================================================ */

const DEM_TILES = 'https://tiles.mapterhorn.com/{z}/{x}/{y}.webp' // высоты, Terrarium, до z12
const DEM_MAX_ZOOM = 12
const ESRI = 'esri://server.arcgisonline.com/ArcGIS/rest/services' // через свой протокол, см. ниже
const CARTO = (name) => ['a', 'b', 'c', 'd'].map((s) => `https://${s}.basemaps.cartocdn.com/${name}/{z}/{x}/{y}@2x.png`)

const HOME_KEY = 'karta-vysot:home'

/* ---------- снимки Esri без серых заглушек ----------
   Где подробных снимков нет, Esri отдаёт серую картинку «Map data not yet available».
   С blankTile=false он чаще отвечает 404, но в части мест заглушка зашита как обычный снимок.
   Поэтому каждый маленький тайл проверяем: сплошной серый #cccccc по краям — это заглушка,
   её не рисуем, и под ней остаётся снимок Sentinel-2. */

const probeCanvas = new OffscreenCanvas(256, 256)
const probeCtx = probeCanvas.getContext('2d', { willReadFrequently: true })
const EDGE_POINTS = [[6, 6], [128, 6], [249, 6], [6, 128], [249, 128], [6, 249], [128, 249], [249, 249]]

async function isEsriPlaceholder(buf) {
  if (buf.byteLength > 6000) return false // у заглушки ~2,5 КБ, настоящие снимки обычно тяжелее
  try {
    const bmp = await createImageBitmap(new Blob([buf]))
    probeCtx.drawImage(bmp, 0, 0, 256, 256)
    bmp.close?.()
    return EDGE_POINTS.every(([x, y]) => {
      const [r, g, b] = probeCtx.getImageData(x, y, 1, 1).data
      return Math.abs(r - 204) <= 4 && Math.abs(g - 204) <= 4 && Math.abs(b - 204) <= 4
    })
  } catch {
    return false
  }
}

addProtocol('esri', async (params, ctl) => {
  let res
  try {
    res = await fetch(params.url.replace('esri://', 'https://'), { signal: ctl.signal })
  } catch (err) {
    if (err?.name === 'AbortError') throw err
    // свой 404 Esri отдаёт без заголовка CORS, и браузер видит его как сетевую ошибку
    throw new Error(navigator.onLine ? 'esri-missing cors' : 'Failed to fetch')
  }
  if (!res.ok) throw new Error(`esri-missing ${res.status}`)
  const data = await res.arrayBuffer()
  if (await isEsriPlaceholder(data)) throw new Error('esri-missing placeholder')
  return { data }
})

/* ============================================================
   Состояние и элементы
   ============================================================ */

const $ = (id) => document.getElementById(id)
const el = {
  settings: $('settings'),
  settingsBtn: $('settings-btn'),
  settingsClose: $('settings-close'),
  search: $('search'),
  q: $('q'),
  searchGo: $('search-go'),
  searchMsg: $('search-msg'),
  results: $('results'),
  elevBtn: $('elev-btn'),
  elevTitle: $('elev-title'),
  labels: $('labels'),
  locateBtn: $('locate-btn'),
  terrain: $('terrain'),
  exag: $('exag'),
  exagOut: $('exag-out'),
  exagWrap: $('exag-wrap'),
  op: $('op'),
  opOut: $('op-out'),
  homeBtn: $('home-btn'),
  shotBtn: $('shot-btn'),
  legend: $('legend'),
  legendBar: $('legend-bar'),
  legendTicks: $('legend-ticks'),
  banner: $('banner'),
}

const state = {
  base: 'sat', // 'sat' | 'map'
  labels: true,
  terrain: true,
  exag: 1.5,
  op: 0.7,
  palette: 'silk', // 'silk' | 'rainbow'
  elev: false,
  home: null, // { lng, lat, label, elev }
  probe: null, // { lng, lat, elev }
}

const darkQuery = matchMedia('(prefers-color-scheme: dark)')
const mobileQuery = matchMedia('(max-width: 560px)')
const isDark = () => darkQuery.matches

const clamp = (v, a, b) => Math.min(b, Math.max(a, v))
const fmt = (n) => Math.round(n).toLocaleString('ru-RU')
const fmt1 = (n) => n.toLocaleString('ru-RU', { maximumFractionDigits: 1 })
const ease = (t) => (t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2)

/* ============================================================
   Стиль карты
   ============================================================ */


/* ---------- подписи на русском (векторные тайлы OpenFreeMap) ---------- */

const NAME = ['coalesce', ['get', 'name:ru'], ['get', 'name']]
const label = (id, sourceLayer, layout, filter, minzoom = 0, maxzoom = 24) => ({
  id: `label-${id}`,
  type: 'symbol',
  source: 'ofm',
  'source-layer': sourceLayer,
  minzoom,
  maxzoom,
  ...(filter ? { filter } : {}),
  layout: { 'text-field': NAME, 'text-font': ['Noto Sans Regular'], 'text-padding': 4, ...layout },
  paint: { 'text-color': '#fff', 'text-halo-color': '#000', 'text-halo-width': 1.3, 'text-halo-blur': 0.4 },
})
const byZoom = (...pairs) => ['interpolate', ['linear'], ['zoom'], ...pairs]
const placeClass = (...c) => ['in', ['get', 'class'], ['literal', c]]

function labelLayers() {
  return [
    label('country', 'place', { 'text-font': ['Noto Sans Bold'], 'text-size': byZoom(1, 11, 5, 17), 'text-max-width': 6, 'text-padding': 14, 'symbol-sort-key': ['coalesce', ['get', 'rank'], 99] }, placeClass('country'), 0, 7),
    label('state', 'place', { 'text-size': byZoom(4, 11, 8, 14), 'text-max-width': 8, 'text-letter-spacing': 0.1 }, placeClass('state'), 5, 8),
    label('city', 'place', { 'text-font': ['Noto Sans Bold'], 'text-size': byZoom(4.5, 11, 7, 14, 11, 19), 'text-max-width': 8, 'symbol-sort-key': ['coalesce', ['get', 'rank'], 99] }, placeClass('city'), 4.5),
    label('town', 'place', { 'text-size': byZoom(6, 12, 11, 15), 'text-max-width': 8, 'symbol-sort-key': ['coalesce', ['get', 'rank'], 99] }, placeClass('town'), 6),
    label('village', 'place', { 'text-size': byZoom(9, 11, 14, 14), 'text-max-width': 8 }, placeClass('village', 'suburb', 'quarter'), 9),
    label('hamlet', 'place', { 'text-size': byZoom(11, 11, 15, 13), 'text-max-width': 8 }, placeClass('hamlet', 'neighbourhood', 'isolated_dwelling'), 11),
    label('water', 'water_name', { 'text-font': ['Noto Sans Italic'], 'text-size': byZoom(4, 11, 10, 14), 'text-max-width': 8 }, null, 4),
    label('road', 'transportation_name', { 'symbol-placement': 'line', 'text-size': byZoom(12, 11, 16, 14), 'text-letter-spacing': 0.02 }, placeClass('motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'minor', 'service'), 12.5),
  ]
}

const LABEL_IDS = labelLayers().map((l) => l.id)

// Снимки без «усилителей»: насыщенность у мозаики Sentinel-2 и так высокая, пустыни уходили в кислотный оранжевый.
const SAT_PAINT = { 'raster-fade-duration': 300, 'raster-resampling': 'linear' }
const EOX_PAINT = { ...SAT_PAINT, 'raster-saturation': -0.18, 'raster-contrast': 0.06, 'raster-brightness-max': 0.96 }

// На плотных экранах (Retina, телефоны) берём тайлы на уровень подробнее, иначе снимок мылится вдвое.
const SHARP = (devicePixelRatio || 1) >= 1.5
const SAT_TILE = SHARP ? 128 : 256
// Глобус целиком — это всего пара десятков тайлов, поэтому для мозаики Sentinel-2 всегда берём подробнее
const EOX_TILE = 128

function buildStyle() {
  return {
    version: 8,
    projection: { type: 'globe' },
    glyphs: 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf',
    sky: {
      // небо и дымка в цветах Silk: кобальтовый блик и холодный белый
      'sky-color': '#9db6ff',
      'sky-horizon-blend': 0.6,
      'horizon-color': '#e6ebfa',
      'horizon-fog-blend': 0.7,
      'fog-color': '#f3f5fc',
      'fog-ground-blend': 0.2,
      'atmosphere-blend': ['interpolate', ['linear'], ['zoom'], 0, 1, 4, 1, 8, 0.35, 11, 0],
    },
    sources: {
      // глобус издалека: NASA Blue Marble — синий океан с рельефом дна, горы с тенью
      marble: {
        type: 'raster',
        tiles: ['https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/BlueMarble_ShadedRelief_Bathymetry/default/GoogleMapsCompatible_Level8/{z}/{y}/{x}.jpeg'],
        tileSize: 128,
        maxzoom: 8,
        attribution: 'Blue Marble © NASA',
      },
      eox: {
        type: 'raster',
        tiles: ['https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless-2021_3857/default/g/{z}/{y}/{x}.jpg'],
        tileSize: EOX_TILE,
        maxzoom: 13,
        attribution: 'Sentinel-2 cloudless © EOX (Copernicus)',
      },
      sat: {
        type: 'raster',
        // blankTile=false: где подробных снимков нет, Esri отвечает 404, а не серой картинкой «Map data not yet available»
        tiles: [`${ESRI}/World_Imagery/MapServer/tile/{z}/{y}/{x}?blankTile=false`],
        tileSize: SAT_TILE,
        maxzoom: 18,
        attribution: 'Снимки © Esri, Maxar, Earthstar Geographics',
      },
      light: {
        type: 'raster',
        tiles: CARTO('rastertiles/voyager_nolabels'),
        tileSize: 256,
        maxzoom: 20,
        attribution: '© OpenStreetMap, © CARTO',
      },
      dark: {
        type: 'raster',
        tiles: CARTO('dark_nolabels'),
        tileSize: 256,
        maxzoom: 20,
        attribution: '© OpenStreetMap, © CARTO',
      },
      ofm: {
        type: 'vector',
        url: 'https://tiles.openfreemap.org/planet',
        attribution: 'Подписи © OpenFreeMap, © OpenMapTiles, данные © OpenStreetMap',
      },
      // отдельный источник для 3D: если делить его с раскраской, MapLibre не рисует раскраску поверх рельефа
      dem3d: { type: 'raster-dem', tiles: [DEM_TILES], tileSize: 512, maxzoom: DEM_MAX_ZOOM, encoding: 'terrarium' },
      dem: {
        type: 'raster-dem',
        tiles: [DEM_TILES],
        tileSize: 512,
        maxzoom: DEM_MAX_ZOOM,
        encoding: 'terrarium',
        attribution: 'Высоты © Mapterhorn',
      },
    },
    layers: [
      { id: 'bg', type: 'background', paint: { 'background-color': '#00061a' } },
      // на дальних планах — чистая мозаика Sentinel-2, ближе — подробные снимки Esri
      // издалека Blue Marble, потом плавно Sentinel-2, вблизи Esri. Sentinel-2 лежит подложкой и вблизи:
      // там, где у Esri нет подробных снимков, видно хотя бы его, а не пустоту
      { id: 'eox', type: 'raster', source: 'eox', minzoom: 3.5, paint: { ...EOX_PAINT, 'raster-opacity': byZoom(3.5, 0, 5, 1) } },
      { id: 'marble', type: 'raster', source: 'marble', maxzoom: 5, paint: { ...SAT_PAINT, 'raster-opacity': byZoom(3.5, 1, 5, 0), 'raster-contrast': 0.08 } },
      { id: 'sat', type: 'raster', source: 'sat', minzoom: 7.5, paint: SAT_PAINT },
      { id: 'light', type: 'raster', source: 'light', layout: { visibility: 'none' }, paint: { 'raster-fade-duration': 250 } },
      { id: 'dark', type: 'raster', source: 'dark', layout: { visibility: 'none' }, paint: { 'raster-fade-duration': 250 } },
      {
        id: 'relief',
        type: 'color-relief',
        source: 'dem',
        layout: { visibility: 'none' },
        paint: { 'color-relief-opacity': 0, 'color-relief-color': reliefExpression(rampStops(0, 100)) },
      },
      {
        id: 'hill',
        type: 'hillshade',
        source: 'dem',
        layout: { visibility: 'none' },
        paint: {
          'hillshade-exaggeration': 0.5,
          'hillshade-illumination-direction': 315,
          'hillshade-illumination-altitude': 40,
          'hillshade-shadow-color': '#00061a',
          'hillshade-highlight-color': '#ffffff',
          'hillshade-accent-color': '#00061a',
        },
      },
      ...labelLayers(),
    ],
  }
}

/* ============================================================
   Раскраска высот
   ============================================================ */

/* Две палитры. «Шёлк» — как ткань Silk: низины в глубокой тени, склоны кобальтовые,
   вершины в белом блике (чем светлее, тем выше). «Радуга» — привычная от синего к красному. */
const PALETTES = {
  silk: {
    land: ['#00061a', '#001a8c', '#0033e6', '#5c80ff', '#9db6ff', '#ffffff'],
    landAboveSea: ['#001a8c', '#0033e6', '#5c80ff', '#9db6ff', '#ffffff'],
    waterDeep: '#000000',
    waterShallow: '#00061a',
  },
  rainbow: {
    land: ['#2f67b5', '#3fa45d', '#e9d54a', '#f08a2c', '#d62f2a'],
    landAboveSea: ['#3fa45d', '#a9cf4f', '#f0d94a', '#f08a2c', '#d62f2a'],
    waterDeep: '#10346b',
    waterShallow: '#4a94d4',
  },
}

/** Опорные точки градиента [высота, цвет] для видимого диапазона min..max. */
function rampStops(min, max) {
  const { land: LAND, landAboveSea: LAND_ABOVE_SEA, waterDeep: WATER_DEEP, waterShallow: WATER_SHALLOW } = PALETTES[state.palette]
  let stops
  if (max <= 0) {
    stops = [
      [min, WATER_DEEP],
      [max, WATER_SHALLOW],
    ]
  } else if (min < 0) {
    // на экране есть море: вода синяя, суша от зелёного к красному
    stops = [
      [min, WATER_DEEP],
      [-0.01, WATER_SHALLOW],
      ...LAND_ABOVE_SEA.map((c, i) => [(max * i) / (LAND_ABOVE_SEA.length - 1), c]),
    ]
    stops[2][0] = 0
  } else {
    stops = LAND.map((c, i) => [min + ((max - min) * i) / (LAND.length - 1), c])
  }
  // MapLibre требует строго возрастающих значений
  for (let i = 1; i < stops.length; i++) {
    if (stops[i][0] <= stops[i - 1][0]) stops[i][0] = stops[i - 1][0] + 0.001
  }
  return stops
}

const reliefExpression = (stops) => ['interpolate', ['linear'], ['elevation'], ...stops.flat()]

/* ============================================================
   Карта
   ============================================================ */

const map = new MLMap({
  container: 'map',
  style: buildStyle(),
  center: [48, 28],
  zoom: 2.1,
  minZoom: 1,
  maxZoom: 18.5,
  maxPitch: 80,
  attributionControl: false,
  // На ретина-экранах сглаживание не видно, а видеокарту нагружает; больше 2× пикселей тоже не нужно.
  // Буфер не сохраняем: скриншот снимается в том же кадре, сразу после map.redraw().
  pixelRatio: Math.min(devicePixelRatio || 1, 2),
  canvasContextAttributes: { antialias: (devicePixelRatio || 1) < 2, preserveDrawingBuffer: false, powerPreference: 'high-performance' },
  refreshExpiredTiles: false,
  fadeDuration: 250,
})

map.addControl(new AttributionControl({ compact: true }), 'bottom-left')
map.addControl(new NavigationControl({ visualizePitch: true, showCompass: true }), 'top-right')

if (import.meta.env.DEV) Object.assign(window, { __map: map, __isEsriPlaceholder: isEsriPlaceholder })

/** Отступы, чтобы центр карты был в свободной от панели части экрана. */
function viewPadding() {
  // низ занят кнопкой и легендой, на телефоне ещё и поиском сверху
  return mobileQuery.matches
    ? { top: 76, left: 0, right: 0, bottom: state.elev ? 190 : 110 }
    : { top: 0, left: 0, right: 0, bottom: state.elev ? 150 : 96 }
}

/* ---------- основа: спутник / схема, подписи ---------- */

function setVisible(id, on) {
  if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', on ? 'visible' : 'none')
}

function applyBase() {
  const sat = state.base === 'sat'
  setVisible('sat', sat)
  setVisible('eox', sat)
  setVisible('marble', sat)
  setVisible('light', !sat && !isDark())
  setVisible('dark', !sat && isDark())
  for (const id of LABEL_IDS) setVisible(id, state.labels)
  const text = sat || isDark() ? '#ffffff' : '#000000'
  const halo = sat ? '#00061a' : isDark() ? '#000000' : '#ffffff'
  for (const id of LABEL_IDS) {
    if (!map.getLayer(id)) continue
    map.setPaintProperty(id, 'text-color', id === 'label-water' ? (sat ? '#9db6ff' : isDark() ? '#5c80ff' : '#0033e6') : text)
    map.setPaintProperty(id, 'text-halo-color', halo)
  }
  applyShading()
}

/* ---------- тень рельефа ---------- */

function applyShading() {
  const strength = state.elev ? 0.45 : state.base === 'sat' ? 0.16 : 0.28
  const show = state.elev || state.terrain
  setVisible('hill', show)
  // На глобусе тень рельефа даёт грязные пятна поверх снимка: в обычном режиме включаем её только вблизи
  if (show) map.setPaintProperty('hill', 'hillshade-exaggeration', state.elev ? strength : byZoom(6, 0, 9, strength))
}

/* ---------- 3D-рельеф ---------- */

function syncTerrain() {
  map.setTerrain(state.terrain ? { source: 'dem3d', exaggeration: state.exag } : null)
}

function applyTerrain(animateCamera) {
  syncTerrain()
  if (animateCamera && map.getZoom() >= 5) {
    if (state.terrain && map.getPitch() < 20) map.easeTo({ pitch: 58, duration: 1200 })
    if (!state.terrain && map.getPitch() > 0) map.easeTo({ pitch: 0, duration: 900 })
  }
  el.exagWrap.hidden = !state.terrain
  applyShading()
}

/* ============================================================
   Высоты: поток-помощник, границы по экрану, легенда
   ============================================================ */

const worker = new ElevationWorker()
let reqId = 0
const pending = new Map()
worker.onmessage = ({ data: { id, values } }) => {
  pending.get(id)?.(values)
  pending.delete(id)
}
const askElevations = (points, z) =>
  new Promise((resolve) => {
    const id = ++reqId
    pending.set(id, resolve)
    worker.postMessage({ id, points, z })
  })

function tileCount(points, z) {
  const n = 2 ** z
  const seen = new Set()
  for (const [lng, lat] of points) {
    const sin = Math.sin((clamp(lat, -85, 85) * Math.PI) / 180)
    const x = Math.floor(((lng + 180) / 360) * n)
    const y = Math.floor((0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * n)
    seen.add(`${clamp(x, 0, n - 1)}/${clamp(y, 0, n - 1)}`)
  }
  return seen.size
}

/** Сетка точек по видимой части экрана (без панели и без неба у горизонта). */
function viewPoints() {
  const canvas = map.getCanvas()
  const w = canvas.clientWidth
  const h = canvas.clientHeight
  const pad = map.getPadding()
  const x0 = pad.left || 0
  const y1 = h - (pad.bottom || 0)
  const y0 = h * 0.06 + h * 0.4 * clamp(map.getPitch() / 80, 0, 1)
  const cols = 34
  const rows = 22
  const points = []
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const x = x0 + ((w - x0) * (c + 0.5)) / cols
      const y = y0 + ((y1 - y0) * (r + 0.5)) / rows
      try {
        const ll = map.unproject([x, y])
        if (Number.isFinite(ll.lng) && Number.isFinite(ll.lat)) {
          const wrapped = ll.wrap()
          points.push([wrapped.lng, wrapped.lat])
        }
      } catch {
        /* точка за краем глобуса */
      }
    }
  }
  return points
}

const scale = { min: 0, max: 100 } // то, что сейчас нарисовано
let statsToken = 0
let scaleToken = 0

/** Считает min/max высот на экране. Возвращает false, если данные не пришли. */
async function updateStats({ instant = false } = {}) {
  if (!state.elev) return true
  const token = ++statsToken
  const points = viewPoints()
  if (points.length < 12) return true
  let z = clamp(Math.round(map.getZoom()), 0, DEM_MAX_ZOOM)
  while (z > 0 && tileCount(points, z) > 12) z--
  const values = (await askElevations(points, z)).filter((v) => v !== null && Number.isFinite(v))
  if (token !== statsToken || !state.elev) return true
  if (values.length < points.length * 0.2) return false

  values.sort((a, b) => a - b)
  let lo = values[Math.floor(values.length * 0.01)]
  let hi = values[Math.min(values.length - 1, Math.ceil(values.length * 0.99) - 1)]
  lo = Math.floor(lo)
  hi = Math.ceil(hi)
  if (hi - lo < 6) {
    // почти плоская местность: не растягиваем шум до всех цветов
    const mid = (hi + lo) / 2
    lo = Math.floor(mid - 3)
    hi = Math.ceil(mid + 3)
  }
  await setScale(lo, hi, instant)
  return true
}

function paintRelief(min, max) {
  map.setPaintProperty('relief', 'color-relief-color', reliefExpression(rampStops(min, max)))
}

async function setScale(min, max, instant) {
  const token = ++scaleToken
  updateLegend(min, max)
  if (instant) {
    scale.min = min
    scale.max = max
    paintRelief(min, max)
    return
  }
  const from = { ...scale }
  const t0 = performance.now()
  await new Promise((resolve) => {
    const step = (now) => {
      if (token !== scaleToken) return resolve()
      const t = ease(Math.min(1, (now - t0) / 450))
      scale.min = from.min + (min - from.min) * t
      scale.max = from.max + (max - from.max) * t
      paintRelief(scale.min, scale.max)
      t < 1 ? requestAnimationFrame(step) : resolve()
    }
    requestAnimationFrame(step)
  })
}

function updateLegend(min, max) {
  const stops = rampStops(min, max)
  const span = max - min
  el.legendBar.style.background = `linear-gradient(to right, ${stops
    .map(([e, c]) => `${c} ${clamp(((e - min) / span) * 100, 0, 100).toFixed(2)}%`)
    .join(', ')})`
  el.legendTicks.replaceChildren(
    ...[0, 0.25, 0.5, 0.75, 1].map((p) => {
      const s = document.createElement('span')
      s.style.left = `${p * 100}%`
      s.textContent = `${fmt(min + span * p)} м`
      return s
    }),
  )
}

let statsTimer = 0
function scheduleStats() {
  if (!state.elev) return
  clearTimeout(statsTimer)
  statsTimer = setTimeout(() => updateStats(), 220)
}

/* ---------- включение / выключение режима «Высоты» ---------- */

let elevBusy = false
async function setElevations(on) {
  if (elevBusy) return
  elevBusy = true
  el.elevBtn.disabled = true
  try {
    if (on) {
      state.elev = true
      const ok = await updateStats({ instant: true })
      if (!ok) {
        state.elev = false
        toast('Не получилось загрузить высоты. Проверь интернет и попробуй ещё раз.', 5000)
        return
      }
      setVisible('relief', true)
      applyShading()
      el.legend.hidden = false
      await fadeRelief(0, state.op)
    } else {
      state.elev = false
      statsToken++
      el.legend.hidden = true
      await fadeRelief(state.op, 0)
      setVisible('relief', false)
      applyShading()
    }
  } finally {
    el.elevBtn.setAttribute('aria-pressed', String(state.elev))
    el.elevTitle.textContent = state.elev ? 'Скрыть высоты' : 'Показать высоты'
    map.easeTo({ padding: viewPadding(), duration: 600 })
    elevBusy = false
    el.elevBtn.disabled = false
  }
}

function fadeRelief(from, to) {
  const t0 = performance.now()
  return new Promise((resolve) => {
    const step = (now) => {
      const t = ease(Math.min(1, (now - t0) / 500))
      map.setPaintProperty('relief', 'color-relief-opacity', from + (to - from) * t)
      t < 1 ? requestAnimationFrame(step) : resolve()
    }
    requestAnimationFrame(step)
  })
}

/* ============================================================
   Сообщения
   ============================================================ */

let toastTimer = 0
function toast(text, ms = 3500) {
  el.banner.textContent = text
  el.banner.hidden = false
  clearTimeout(toastTimer)
  if (ms) toastTimer = setTimeout(() => (el.banner.hidden = true), ms)
}

function hideToast() {
  clearTimeout(toastTimer)
  el.banner.hidden = true
}

addEventListener('offline', () => toast('Нет интернета. Карта покажет только то, что уже загрузилось.', 0))
addEventListener('online', () => {
  toast('Интернет снова есть. Подвинь карту — она подгрузится.', 4000)
  map.triggerRepaint()
})
if (!navigator.onLine) toast('Нет интернета. Карта покажет только то, что уже загрузилось.', 0)

let errorToastAt = 0
map.on('error', (e) => {
  const msg = String(e?.error?.message ?? '')
  if (e?.error?.status === 404 || /404|not found|esri-missing/i.test(msg)) return // у Esri нет снимков такой подробности — это нормально
  if (!/fetch|network|load|failed/i.test(msg)) return
  if (Date.now() - errorToastAt < 15000) return
  errorToastAt = Date.now()
  toast(navigator.onLine ? 'Часть карты пока не загрузилась. Подожди или подвинь карту.' : 'Нет интернета.', 4500)
})

/* ============================================================
   Метки: «Дом» и точка с высотой
   ============================================================ */

const HOUSE_SVG =
  '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 11.5 12 5l8 6.5V19a1 1 0 0 1-1 1h-4v-5h-6v5H5a1 1 0 0 1-1-1z" fill="currentColor"/></svg>'

let homeMarker = null
let probeMarker = null

function setHome(home, { fly = true, zoom, bounds } = {}) {
  state.home = { ...home, elev: null }
  try {
    localStorage.setItem(HOME_KEY, JSON.stringify({ lng: home.lng, lat: home.lat, label: home.label }))
  } catch {
    /* приватный режим — не страшно */
  }
  if (!homeMarker) {
    // MapLibre сам двигает элемент через transform, поэтому поворот делаем у вложенного
    const node = document.createElement('div')
    node.title = 'Дом'
    node.innerHTML = `<div class="home-pin">${HOUSE_SVG}</div>`
    homeMarker = new Marker({ element: node, anchor: 'center', offset: [0, -31] })
  }
  homeMarker.setLngLat([home.lng, home.lat]).addTo(map)
  showSearchMessage('')
  el.homeBtn.hidden = false
  askElevations([[home.lng, home.lat]], DEM_MAX_ZOOM).then(([v]) => {
    if (state.home && state.home.lng === home.lng && state.home.lat === home.lat) {
      state.home.elev = v
      if (state.probe) showProbe(state.probe) // обновить «выше/ниже дома»
    }
  })
  if (fly) flyHome({ zoom, bounds })
}

function flyHome({ zoom = 14.2, bounds } = {}) {
  if (!state.home) return
  stopSpin()
  const padding = viewPadding()
  const common = { pitch: state.terrain ? 58 : 0, bearing: -18, padding, essential: true }
  if (bounds) {
    const cam = map.cameraForBounds(bounds, { padding: { ...padding, top: 60, right: 60, bottom: padding.bottom + 60, left: padding.left + 60 }, maxZoom: 15 })
    if (cam) {
      map.flyTo({ ...common, center: cam.center, zoom: cam.zoom, duration: 5500, curve: 1.6 })
      return
    }
  }
  map.flyTo({ ...common, center: [state.home.lng, state.home.lat], zoom, duration: 5500, curve: 1.6 })
}

function showProbe({ lng, lat, elev }) {
  state.probe = { lng, lat, elev }
  const home = state.home
  let rel = ''
  if (home && home.elev != null && elev != null) {
    const d = elev - home.elev
    rel = Math.abs(d) < 0.5 ? 'на одном уровне с домом' : `на ${fmt(Math.abs(d))} м ${d > 0 ? 'выше' : 'ниже'} дома`
  }
  const node = document.createElement('div')
  node.className = 'probe'
  node.innerHTML = `
    <div class="probe-card sq">
      <b>${elev == null ? '…' : fmt(elev)} <small>м</small></b>
      <span>${elev == null ? 'считаю высоту' : 'над уровнем моря'}</span>
      ${rel ? `<span class="rel">${rel}</span>` : ''}
      <button type="button">Здесь мой дом</button>
    </div>`
  node.querySelector('button').addEventListener('click', (e) => {
    e.stopPropagation()
    removeProbe()
    setHome({ lng, lat, label: 'Выбранная точка' }, { fly: false })
  })
  probeMarker?.remove()
  probeMarker = new Marker({ element: node, anchor: 'center' }).setLngLat([lng, lat]).addTo(map)
}

function removeProbe() {
  probeMarker?.remove()
  probeMarker = null
  state.probe = null
}

map.on('click', async (e) => {
  if (e.originalEvent.target.closest?.('.probe-card, .home-pin')) return
  stopSpin()
  const { lng, lat } = e.lngLat.wrap()
  // сразу показываем точку, высоту подставим, как только посчитается
  showProbe({ lng, lat, elev: null })
  const [elev] = await askElevations([[lng, lat]], DEM_MAX_ZOOM)
  if (state.probe && state.probe.lng === lng && state.probe.lat === lat) {
    showProbe({ lng, lat, elev: elev != null && Number.isFinite(elev) ? elev : null })
  }
})

addEventListener('keydown', (e) => {
  if (e.key === 'Escape') removeProbe()
})

/* ============================================================
   Поиск адреса (Nominatim / OpenStreetMap)
   ============================================================ */

function showSearchMessage(text) {
  el.searchMsg.textContent = text
  el.searchMsg.hidden = !text
}

function clearResults() {
  el.results.hidden = true
  el.results.replaceChildren()
}

async function geocode(query) {
  const params = new URLSearchParams({ q: query, format: 'jsonv2', 'accept-language': 'ru', limit: '5' })
  const ctl = new AbortController()
  const timer = setTimeout(() => ctl.abort(), 12000)
  try {
    const res = await fetch(`https://nominatim.openstreetmap.org/search?${params}`, { signal: ctl.signal })
    if (!res.ok) throw new Error(String(res.status))
    return await res.json()
  } finally {
    clearTimeout(timer)
  }
}

function goToResult(r) {
  const lat = Number(r.lat)
  const lng = Number(r.lon)
  const label = r.display_name
  const bb = r.boundingbox?.map(Number)
  const big = bb && Math.max(Math.abs(bb[1] - bb[0]), Math.abs(bb[3] - bb[2])) > 0.04
  setHome(
    { lng, lat, label },
    { bounds: big ? [[bb[2], bb[0]], [bb[3], bb[1]]] : undefined, zoom: 14.2 },
  )
  el.q.value = label.split(',').slice(0, 3).join(',').trim()
}

/** Ищет адрес и летит к нему. Возвращает true или текст, что пошло не так. */
async function runSearch(query) {
  clearResults()
  if (!navigator.onLine) return 'Нет интернета. Проверь подключение и попробуй снова.'
  try {
    const found = await geocode(query)
    if (!found.length) return 'Такой адрес не нашёлся. Попробуй проще: город, улица, номер дома.'
    stopSpin()
    goToResult(found[0])
    if (found.length > 1) {
      const items = found.slice(1).map((r) => {
        const li = document.createElement('li')
        const b = document.createElement('button')
        b.type = 'button'
        const [first, ...rest] = r.display_name.split(',')
        b.textContent = first.trim()
        const small = document.createElement('small')
        small.textContent = rest.slice(0, 3).join(',').trim()
        b.append(small)
        b.addEventListener('click', () => {
          clearResults()
          goToResult(r)
        })
        li.append(b)
        return li
      })
      const head = document.createElement('li')
      head.className = 'hint'
      head.textContent = 'Если нужно другое место:'
      el.results.replaceChildren(head, ...items)
      el.results.hidden = false
    }
    return true
  } catch (err) {
    return err?.name === 'AbortError' || !navigator.onLine
      ? 'Поиск не отвечает. Проверь интернет и попробуй ещё раз.'
      : 'Не получилось найти адрес. Попробуй ещё раз чуть позже.'
  }
}

el.search.addEventListener('submit', async (e) => {
  e.preventDefault()
  const query = el.q.value.trim()
  showSearchMessage('')
  if (!query) {
    showSearchMessage('Напиши адрес: город, улицу и номер дома.')
    el.q.focus()
    return
  }
  el.q.blur()
  el.searchGo.disabled = true
  el.searchGo.textContent = 'Ищу…'
  const result = await runSearch(query)
  if (result !== true) showSearchMessage(result)
  el.searchGo.disabled = false
  el.searchGo.textContent = 'Найти'
})

/* ---------- «Я сейчас дома»: дом там, где телефон ---------- */

/** Возвращает true или текст, что пошло не так. */
function locateHome() {
  if (!('geolocation' in navigator)) return Promise.resolve('Этот браузер не умеет определять, где ты. Напиши адрес.')
  el.locateBtn.setAttribute('aria-busy', 'true')
  return new Promise((resolve) => {
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => {
        el.locateBtn.removeAttribute('aria-busy')
        stopSpin()
        clearResults()
        setHome({ lng: coords.longitude, lat: coords.latitude, label: 'отмечен по геолокации' }, { zoom: 15 })
        el.q.value = ''
        el.q.placeholder = 'Дом отмечен по геолокации'
        resolve(true)
      },
      (err) => {
        el.locateBtn.removeAttribute('aria-busy')
        resolve(
          err.code === err.PERMISSION_DENIED
            ? 'Нет доступа к геолокации. Разреши его в настройках браузера или напиши адрес.'
            : 'Не получилось определить, где ты. Напиши адрес.',
        )
      },
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 60000 },
    )
  })
}

el.locateBtn.addEventListener('click', async () => {
  showSearchMessage('')
  const result = await locateHome()
  if (result !== true) showSearchMessage(result)
})

/* ============================================================
   Панель и настройки
   ============================================================ */

function setSettings(open) {
  el.settings.hidden = !open
  el.settingsBtn.setAttribute('aria-expanded', String(open))
}

el.settingsBtn.addEventListener('click', () => setSettings(el.settings.hidden))
el.settingsClose.addEventListener('click', () => setSettings(false))
map.on('mousedown', () => { setSettings(false); clearResults() })
map.on('touchstart', () => { setSettings(false); clearResults() })
addEventListener('keydown', (e) => e.key === 'Escape' && setSettings(false))

el.elevBtn.addEventListener('click', () => {
  stopSpin()
  setElevations(!state.elev)
})

document.querySelectorAll('.seg').forEach((seg) => {
  const buttons = seg.querySelectorAll('button')
  buttons.forEach((b) =>
    b.addEventListener('click', () => {
      buttons.forEach((x) => x.setAttribute('aria-checked', String(x === b)))
      if (seg.dataset.key === 'base') {
        state.base = b.dataset.value
        applyBase()
      } else {
        state.palette = b.dataset.value
        paintRelief(scale.min, scale.max)
        updateLegend(scale.min, scale.max)
      }
    }),
  )
})

el.labels.addEventListener('change', () => {
  state.labels = el.labels.checked
  applyBase()
})

el.terrain.addEventListener('change', () => {
  state.terrain = el.terrain.checked
  applyTerrain(true)
})

const paintSlider = (input) => {
  const p = ((input.value - input.min) / (input.max - input.min)) * 100
  input.style.setProperty('--p', `${p}%`)
}

el.exag.addEventListener('input', () => {
  state.exag = Number(el.exag.value)
  el.exagOut.textContent = `×${fmt1(state.exag)}`
  paintSlider(el.exag)
  syncTerrain()
})

el.op.addEventListener('input', () => {
  state.op = Number(el.op.value) / 100
  el.opOut.textContent = `${el.op.value}%`
  paintSlider(el.op)
  if (state.elev && !elevBusy) map.setPaintProperty('relief', 'color-relief-opacity', state.op)
})

el.homeBtn.addEventListener('click', () => flyHome())

paintSlider(el.exag)
paintSlider(el.op)

/* ============================================================
   Скриншот: карта + легенда + адрес + дата
   ============================================================ */


const SHOT_INK = '#000000'
const SHOT_SOFT = '#2a2f45'
const DISPLAY = (w, px) => `${w} ${px}px Unbounded, system-ui, sans-serif`
const TEXT = (w, px) => `${w} ${px}px Onest, system-ui, sans-serif`

function wrapLines(ctx, text, maxWidth, maxLines) {
  const words = text.split(/\s+/)
  const lines = []
  let line = ''
  for (const w of words) {
    const test = line ? `${line} ${w}` : w
    if (ctx.measureText(test).width > maxWidth && line) {
      lines.push(line)
      line = w
    } else {
      line = test
    }
  }
  if (line) lines.push(line)
  if (lines.length > maxLines) {
    lines.length = maxLines
    lines[maxLines - 1] = lines[maxLines - 1].replace(/\s*\S*$/, '') + '…'
  }
  return lines
}

function drawChip(ctx, text, cx, cy, s) {
  ctx.font = TEXT(500, 15 * s)
  const w = ctx.measureText(text).width + 24 * s
  const h = 30 * s
  ctx.fillStyle = '#ffffff'
  ctx.beginPath()
  ctx.roundRect(cx - w / 2, cy - h / 2, w, h, h / 2)
  ctx.fill()
  ctx.fillStyle = SHOT_INK
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillText(text, cx, cy + s)
}

/** Снимает кадр карты. Буфер WebGL не сохраняется, поэтому рисуем и копируем в одном и том же такте. */
function grabMap() {
  map.redraw()
  const src = map.getCanvas()
  const copy = document.createElement('canvas')
  copy.width = src.width
  copy.height = src.height
  copy.getContext('2d').drawImage(src, 0, 0)
  return copy
}

async function takeScreenshot() {
  el.shotBtn.disabled = true
  try {
    if (!map.areTilesLoaded()) {
      toast('Жду, пока карта прорисуется…', 0)
      await Promise.race([new Promise((r) => map.once('idle', r)), new Promise((r) => setTimeout(r, 8000))])
      hideToast()
    }
    await Promise.all([document.fonts.load(DISPLAY(700, 20)), document.fonts.load(TEXT(400, 16)), document.fonts.load(TEXT(500, 16))])

    const shot = grabMap()
    const src = map.getCanvas()
    const dpr = src.width / src.clientWidth
    const s = clamp(src.clientWidth / 900, 0.8, 1.1) * dpr // масштаб подписей
    const mapW = shot.width
    const mapH = shot.height

    const withLegend = state.elev
    const bandH = Math.round((withLegend ? 196 : 112) * s)
    const out = document.createElement('canvas')
    out.width = mapW
    out.height = mapH + bandH
    const ctx = out.getContext('2d')
    ctx.drawImage(shot, 0, 0)

    // метки поверх карты
    const place = (lng, lat) => {
      const p = map.project([lng, lat])
      return [p.x * dpr, p.y * dpr]
    }
    if (state.home) {
      const [x, y] = place(state.home.lng, state.home.lat)
      if (x > 0 && x < mapW && y > 0 && y < mapH) {
        ctx.fillStyle = '#0033e6'
        ctx.strokeStyle = '#ffffff'
        ctx.lineWidth = 3 * s
        ctx.beginPath()
        ctx.arc(x, y, 12 * s, 0, Math.PI * 2)
        ctx.fill()
        ctx.stroke()
        drawChip(ctx, 'Дом', x, y - 32 * s, s)
      }
    }
    if (state.probe && state.probe.elev != null) {
      const [x, y] = place(state.probe.lng, state.probe.lat)
      if (x > 0 && x < mapW && y > 0 && y < mapH) {
        ctx.fillStyle = '#ffffff'
        ctx.strokeStyle = '#0033e6'
        ctx.lineWidth = 5 * s
        ctx.beginPath()
        ctx.arc(x, y, 8 * s, 0, Math.PI * 2)
        ctx.fill()
        ctx.stroke()
        drawChip(ctx, `${fmt(state.probe.elev)} м`, x, y - 30 * s, s)
      }
    }

    // нижняя полоса в цветах Silk: белое поле, чёрный текст, заголовок Unbounded
    const by = mapH
    const px = 28 * s
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(0, by, mapW, bandH)
    ctx.textBaseline = 'alphabetic'

    ctx.fillStyle = SHOT_INK
    ctx.textAlign = 'left'
    ctx.font = DISPLAY(700, 26 * s)
    ctx.fillText(state.elev ? 'Карта высот' : 'Карта', px, by + 44 * s)

    const date = new Date().toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric' })
    ctx.font = TEXT(400, 15 * s)
    ctx.fillStyle = SHOT_SOFT
    ctx.textAlign = 'right'
    ctx.fillText(date, mapW - px, by + 42 * s)

    ctx.textAlign = 'left'
    ctx.fillStyle = SHOT_INK
    const where = state.home?.label ? state.home.label : 'адрес не указан'
    wrapLines(ctx, `Дом: ${where}`, mapW - px * 2, 2).forEach((l, i) => ctx.fillText(l, px, by + (74 + i * 21) * s))

    if (withLegend) {
      const lx = px
      const lw = mapW - px * 2
      const ly = by + 136 * s
      ctx.fillStyle = SHOT_SOFT
      ctx.font = TEXT(400, 13 * s)
      ctx.fillText('Высота над уровнем моря, цвета подобраны под этот вид карты', lx, ly - 12 * s)
      const grad = ctx.createLinearGradient(lx, 0, lx + lw, 0)
      const span = scale.max - scale.min || 1
      for (const [e2, c] of rampStops(scale.min, scale.max)) grad.addColorStop(clamp((e2 - scale.min) / span, 0, 1), c)
      ctx.fillStyle = grad
      ctx.beginPath()
      ctx.roundRect(lx, ly, lw, 12 * s, 6 * s)
      ctx.fill()
      ctx.fillStyle = SHOT_INK
      ctx.font = DISPLAY(500, 13 * s)
      ;[...el.legendTicks.children].forEach((t, i, all) => {
        ctx.textAlign = i === 0 ? 'left' : i === all.length - 1 ? 'right' : 'center'
        ctx.fillText(t.textContent, lx + (lw * i) / (all.length - 1), ly + 34 * s)
      })
    }

    const blob = await new Promise((resolve) => out.toBlob(resolve, 'image/png'))
    if (!blob) throw new Error('empty')
    const stamp = new Date().toISOString().slice(0, 10)
    const file = new File([blob], `karta-vysot-${stamp}.png`, { type: 'image/png' })

    if (matchMedia('(pointer: coarse)').matches && navigator.canShare?.({ files: [file] })) {
      try {
        await navigator.share({ files: [file], title: 'Карта высот' })
        return
      } catch (err) {
        if (err?.name === 'AbortError') return
      }
    }
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = file.name
    document.body.append(a)
    a.click()
    a.remove()
    setTimeout(() => URL.revokeObjectURL(url), 10000)
    toast('Картинка сохранена в «Загрузки»', 3500)
  } catch {
    toast('Не получилось сохранить картинку. Попробуй ещё раз.', 4500)
  } finally {
    el.shotBtn.disabled = false
  }
}

el.shotBtn.addEventListener('click', takeScreenshot)

/* ============================================================
   Вращение глобуса в начале
   ============================================================ */

let spinning = false
let introOpen = false
let loaded = false

function spin() {
  if (!spinning) return
  const c = map.getCenter()
  map.easeTo({ center: [c.lng + 25, c.lat], duration: 5000, easing: (t) => t, padding: viewPadding() })
}
function startSpin() {
  if (spinning || state.home || matchMedia('(prefers-reduced-motion: reduce)').matches) return
  spinning = true
  spin()
}
function stopSpin() {
  if (!spinning) return
  spinning = false
  map.stop()
}
map.on('moveend', () => {
  if (spinning) spin()
})
for (const type of ['mousedown', 'touchstart', 'wheel']) {
  map.getCanvas().addEventListener(type, stopSpin, { passive: true })
}

/* ============================================================
   Связь с первым экраном (main.js)
   ============================================================ */

/** Первый экран на шёлке открыт: глобус не крутим, чтобы не нагружать видеокарту зря. */
export function holdIntro() {
  introOpen = true
  stopSpin()
}

/** Первый экран закрыт без адреса: показываем крутящийся глобус. */
export function releaseIntro() {
  introOpen = false
  if (loaded) startSpin()
}

/** Поиск с первого экрана. Возвращает true или текст ошибки. */
export async function searchAddress(query) {
  const result = await runSearch(query)
  if (result === true) introOpen = false
  return result
}

export { locateHome }

/* ============================================================
   Запуск
   ============================================================ */

map.on('moveend', scheduleStats)

darkQuery.addEventListener('change', applyBase)
mobileQuery.addEventListener('change', () => map.easeTo({ padding: viewPadding(), duration: 300 }))
addEventListener('resize', () => scheduleStats())

map.on('load', () => {
  loaded = true
  // подпись источников свёрнута в «i», пока на неё не нажмут
  const attr = document.querySelector('.maplibregl-ctrl-attrib')
  attr?.classList.remove('maplibregl-compact-show')
  attr?.removeAttribute('open')
  applyBase()
  applyTerrain(false)
  map.setPadding(viewPadding())

  let saved = null
  try {
    saved = JSON.parse(localStorage.getItem(HOME_KEY) ?? 'null')
  } catch {
    /* ничего */
  }
  if (state.home) return // дом уже выбран с первого экрана, пока карта грузилась
  if (saved && Number.isFinite(saved.lng) && Number.isFinite(saved.lat)) {
    el.q.value = (saved.label ?? '').split(',').slice(0, 3).join(',').trim()
    setTimeout(() => setHome(saved, { fly: true }), 600)
  } else if (!introOpen) {
    startSpin()
  }
})
