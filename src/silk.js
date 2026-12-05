/* Живой шёлк из дизайн-системы Silk (SilkBackground), в виде модуля.
   Кобальтовая ткань со светом и складками, мягко вздувается под курсором. */

const FRAG = `precision highp float;
uniform vec2 r;uniform float t;uniform vec2 m;uniform float fold;uniform float hov;
uniform vec3 cBase;uniform vec3 cShadow;uniform vec3 cLight;uniform vec2 ld;
float H(vec2 p){float h=0.;
 h+=sin(p.x*1.5+sin(p.y*1.1+t*.28)*2.2+t*.18)*.55;
 h+=sin(p.y*2.2+sin(p.x*1.3-t*.22)*1.6)*.3;
 h+=sin((p.x-p.y)*3.+t*.3+sin(p.y*.7)*1.8)*.12;
 float d=length(p-m*vec2(r.x/r.y,1.)*2.*fold);h+=.22*hov*exp(-d*d*.9);return h;}
void main(){vec2 p=gl_FragCoord.xy/r.y*2.*fold;float e=.004;
 vec3 n=normalize(vec3(H(p-vec2(e,0))-H(p+vec2(e,0)),H(p-vec2(0,e))-H(p+vec2(0,e)),e*3.));
 vec3 L=normalize(vec3(ld,.6));float df=max(dot(n,L),0.);vec3 V=vec3(0,0,1);
 float sp=pow(max(dot(reflect(-L,n),V),0.),40.);float an=pow(max(dot(normalize(L+V),n),0.),6.);
 vec3 c=mix(cShadow,cBase*1.05,clamp(df,0.,1.))+cLight*sp*.75+cBase*an*.25;
 gl_FragColor=vec4(pow(min(c,1.),vec3(.9)),1.);}`

const rgb = (h) => {
  const n = parseInt(h.slice(1), 16)
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255]
}

/** Запускает шёлк на <canvas>. Возвращает { destroy }. */
export function mountSilk(canvas, { fold = 0.6, light = [-0.5, 0.7] } = {}) {
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches
  const g = canvas.getContext('webgl', { antialias: false, powerPreference: 'low-power' })
  if (!g) return { destroy() {} } // без WebGL остаётся сплошной кобальт из CSS

  const sh = (type, src) => {
    const s = g.createShader(type)
    g.shaderSource(s, src)
    g.compileShader(s)
    return s
  }
  const p = g.createProgram()
  g.attachShader(p, sh(g.VERTEX_SHADER, 'attribute vec2 a;void main(){gl_Position=vec4(a,0.,1.);}'))
  g.attachShader(p, sh(g.FRAGMENT_SHADER, FRAG))
  g.linkProgram(p)
  g.useProgram(p)
  g.bindBuffer(g.ARRAY_BUFFER, g.createBuffer())
  g.bufferData(g.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), g.STATIC_DRAW)
  const loc = g.getAttribLocation(p, 'a')
  g.enableVertexAttribArray(loc)
  g.vertexAttribPointer(loc, 2, g.FLOAT, false, 0, 0)
  const U = (n) => g.getUniformLocation(p, n)
  g.uniform3fv(U('cBase'), rgb('#0033e6'))
  g.uniform3fv(U('cShadow'), rgb('#00061a'))
  g.uniform3fv(U('cLight'), rgb('#9db6ff'))
  g.uniform2fv(U('ld'), light)
  g.uniform1f(U('fold'), fold)

  const mouse = { x: 0.5, y: 0.5, tx: 0.5, ty: 0.5, h: 0, th: 0 }
  const host = canvas.parentElement
  const move = (e) => {
    const rc = host.getBoundingClientRect()
    mouse.tx = (e.clientX - rc.left) / rc.width
    mouse.ty = 1 - (e.clientY - rc.top) / rc.height
    mouse.th = 1
  }
  const leave = () => (mouse.th = 0)
  if (!still) {
    host.addEventListener('pointermove', move)
    host.addEventListener('pointerleave', leave)
  }

  let raf = 0
  let dead = false
  let time = 8
  let last = performance.now()

  function draw() {
    // шёлк мягкий, полное разрешение ему не нужно: экономим видеокарту для карты
    const d = Math.min(devicePixelRatio || 1, 1.5)
    const w = Math.max(1, Math.round(canvas.clientWidth * d))
    const h = Math.max(1, Math.round(canvas.clientHeight * d))
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w
      canvas.height = h
      g.viewport(0, 0, w, h)
    }
    mouse.x += (mouse.tx - mouse.x) * 0.06
    mouse.y += (mouse.ty - mouse.y) * 0.06
    mouse.h += (mouse.th - mouse.h) * 0.04
    g.uniform2f(U('r'), w, h)
    g.uniform1f(U('t'), time)
    g.uniform2f(U('m'), mouse.x, mouse.y)
    g.uniform1f(U('hov'), mouse.h)
    g.drawArrays(g.TRIANGLES, 0, 3)
  }

  function frame(now) {
    raf = 0
    if (dead) return
    time += Math.min(0.05, (now - last) / 1000)
    last = now
    draw()
    if (!document.hidden) raf = requestAnimationFrame(frame)
  }

  const onVisible = () => {
    if (!document.hidden && !raf && !dead && !still) {
      last = performance.now()
      raf = requestAnimationFrame(frame)
    }
  }

  if (still) {
    draw()
    addEventListener('resize', draw)
  } else {
    raf = requestAnimationFrame(frame)
    document.addEventListener('visibilitychange', onVisible)
  }

  return {
    destroy() {
      dead = true
      cancelAnimationFrame(raf)
      host.removeEventListener('pointermove', move)
      host.removeEventListener('pointerleave', leave)
      removeEventListener('resize', draw)
      document.removeEventListener('visibilitychange', onVisible)
      g.getExtension('WEBGL_lose_context')?.loseContext() // освобождаем видеокарту для карты
    },
  }
}
