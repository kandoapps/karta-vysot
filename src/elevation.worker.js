// Считает высоты по тем же DEM-тайлам, что рисует карта (Mapterhorn, формат Terrarium).
// Работает в отдельном потоке, чтобы пересчёт цветов не тормозил интерфейс.

const TILE_URL = 'https://tiles.mapterhorn.com/{z}/{x}/{y}.webp'
const MAX_CACHE = 48 // декодированных тайлов (по 1 МБ каждый)

const cache = new Map() // ключ -> Promise<Float32Array | null>

function loadTile(z, x, y) {
  const key = `${z}/${x}/${y}`
  if (cache.has(key)) {
    const hit = cache.get(key)
    cache.delete(key)
    cache.set(key, hit) // освежаем место в очереди
    return hit
  }
  const job = (async () => {
    const url = TILE_URL.replace('{z}', z).replace('{x}', x).replace('{y}', y)
    const res = await fetch(url)
    if (!res.ok) return null
    const bmp = await createImageBitmap(await res.blob(), {
      colorSpaceConversion: 'none',
      premultiplyAlpha: 'none',
    })
    const canvas = new OffscreenCanvas(bmp.width, bmp.height)
    const ctx = canvas.getContext('2d', { willReadFrequently: true })
    ctx.drawImage(bmp, 0, 0)
    const { data } = ctx.getImageData(0, 0, bmp.width, bmp.height)
    const out = new Float32Array(bmp.width * bmp.height)
    for (let i = 0; i < out.length; i++) {
      out[i] = data[i * 4] * 256 + data[i * 4 + 1] + data[i * 4 + 2] / 256 - 32768
    }
    out.size = bmp.width
    bmp.close?.()
    return out
  })().catch(() => null)
  cache.set(key, job)
  job.then((v) => {
    if (v === null) cache.delete(key) // ошибку не запоминаем, попробуем ещё раз
  })
  while (cache.size > MAX_CACHE) cache.delete(cache.keys().next().value)
  return job
}

function lngLatToTile(lng, lat, z) {
  const n = 2 ** z
  const sin = Math.sin((Math.max(-85.0511, Math.min(85.0511, lat)) * Math.PI) / 180)
  return {
    x: ((lng + 180) / 360) * n,
    y: (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * n,
    n,
  }
}

function sample(tile, fx, fy) {
  const size = tile.size
  const px = Math.min(size - 1.001, Math.max(0, fx * size - 0.5))
  const py = Math.min(size - 1.001, Math.max(0, fy * size - 0.5))
  const x0 = Math.floor(px)
  const y0 = Math.floor(py)
  const tx = px - x0
  const ty = py - y0
  const a = tile[y0 * size + x0]
  const b = tile[y0 * size + x0 + 1]
  const c = tile[(y0 + 1) * size + x0]
  const d = tile[(y0 + 1) * size + x0 + 1]
  return (a * (1 - tx) + b * tx) * (1 - ty) + (c * (1 - tx) + d * tx) * ty
}

async function elevations(points, z) {
  // сначала собираем нужные тайлы, чтобы грузить их параллельно
  const wanted = new Map()
  const coords = points.map(([lng, lat]) => {
    const t = lngLatToTile(lng, lat, z)
    const tx = Math.min(t.n - 1, Math.max(0, Math.floor(t.x)))
    const ty = Math.min(t.n - 1, Math.max(0, Math.floor(t.y)))
    const key = `${tx}/${ty}`
    if (!wanted.has(key)) wanted.set(key, loadTile(z, tx, ty))
    return { key, fx: t.x - tx, fy: t.y - ty }
  })
  const tiles = new Map()
  await Promise.all(
    [...wanted].map(async ([key, job]) => {
      tiles.set(key, await job)
    }),
  )
  return coords.map(({ key, fx, fy }) => {
    const tile = tiles.get(key)
    return tile ? sample(tile, fx, fy) : null
  })
}

self.onmessage = async ({ data: { id, points, z } }) => {
  try {
    self.postMessage({ id, values: await elevations(points, z) })
  } catch {
    self.postMessage({ id, values: points.map(() => null) })
  }
}
