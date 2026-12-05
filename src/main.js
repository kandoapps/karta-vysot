/* Точка входа: сразу рисуем первый экран на шёлке, а тяжёлую карту (MapLibre) грузим параллельно. */
import './style.css'
import { mountSilk } from './silk.js'

const HOME_KEY = 'karta-vysot:home'

let hasHome = false
try {
  hasHome = !!JSON.parse(localStorage.getItem(HOME_KEY) ?? 'null')
} catch {
  /* приватный режим */
}

const app = import('./app.js')

const intro = document.getElementById('intro')
const msg = document.getElementById('intro-msg')
let silk = null

if (!hasHome) {
  intro.hidden = false
  silk = mountSilk(document.getElementById('silk'))
  app.then((m) => m.holdIntro())
}

function say(text) {
  msg.textContent = text
  msg.hidden = !text
}

function leave() {
  intro.classList.add('leaving')
  setTimeout(() => {
    intro.hidden = true
    silk?.destroy()
    silk = null
  }, 750)
}

document.getElementById('intro-search').addEventListener('submit', async (e) => {
  e.preventDefault()
  const input = document.getElementById('intro-q')
  const query = input.value.trim()
  if (!query) {
    say('Напиши адрес: город, улицу и номер дома.')
    input.focus()
    return
  }
  say('Ищу…')
  const m = await app
  const result = await m.searchAddress(query)
  if (result === true) {
    say('')
    leave()
  } else {
    say(result)
  }
})

document.getElementById('intro-locate').addEventListener('click', async () => {
  say('Определяю, где ты…')
  const m = await app
  const result = await m.locateHome()
  if (result === true) {
    say('')
    leave()
  } else {
    say(result)
  }
})

document.getElementById('intro-skip').addEventListener('click', async () => {
  const m = await app
  leave()
  m.releaseIntro()
})

app.catch(() => say('Карта не загрузилась. Проверь интернет и обнови страницу.'))
