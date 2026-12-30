// textures from https://github.com/mrdoob/three.js/tree/dev/examples/textures/planets
import earthUrl from './earth.jpg'
import cloudsUrl from './cloud.png'

export function globe(c: HTMLCanvasElement, pin: HTMLDivElement, onError: () => void) {
  let lon = -28,
    lat = 23,
    draw: () => void = () => {},
    dispose: () => void = () => {},
    closed = false
  const motion = matchMedia('(prefers-reduced-motion: reduce)')
  let drag: number[] | null = null
  let raf = 0,
    R = Math.PI / 180
  function go(x: number, y: number, name: string) {
    cancelAnimationFrame(raf)
    pin.style.opacity = '0'
    drag = null
    const a = lon,
      b = lat,
      dx = ((x - a + 900) % 360) - 180,
      start = performance.now(),
      duration = motion.matches ? 0 : 700 + Math.abs(dx) * 4
    function step(t: number) {
      let f = duration ? Math.max(0, Math.min(1, (t - start) / duration)) : 1,
        u = f * f * f * (10 + f * (6 * f - 15))
      lon = a + dx * u
      lat = b + (y - b) * u
      draw()
      if (f < 1) raf = requestAnimationFrame(step)
      else {
        lon = x
        pin.querySelector('span')!.textContent = name
        pin.style.opacity = '1'
      }
    }
    step(start)
  }
  c.onpointerdown = (e) => {
    if (!e.isPrimary) return
    cancelAnimationFrame(raf)
    pin.style.opacity = '0'
    drag = [e.clientX, e.clientY, lon, lat]
    c.setPointerCapture(e.pointerId)
  }
  c.onpointermove = (e) => {
    if (!drag) return
    lon = (drag[2] - ((e.clientX - drag[0]) * 155) / c.clientWidth) % 360
    lat = Math.max(-80, Math.min(80, drag[3] + ((e.clientY - drag[1]) * 145) / c.clientWidth))
    cancelAnimationFrame(raf)
    raf = requestAnimationFrame(draw)
  }
  c.onpointerup = c.onpointercancel = c.onlostpointercapture = () => (drag = null)
  function load(url: string) {
    let i = new Image()
    i.src = url
    return i.decode().then(() => i)
  }

  let observer: ResizeObserver | undefined
  async function init() {
    const [earth, cloud] = await Promise.all([load(earthUrl), load(cloudsUrl)])
    if (closed) return
    let tex = document.createElement('canvas')
    tex.width = 2048
    tex.height = 1024
    let ctx = tex.getContext('2d')!
    ctx.drawImage(earth, 0, 0)
    ctx.globalAlpha = 0.63
    ctx.filter = 'blur(1.2px)'
    ctx.drawImage(cloud, 0, 0, 2048, 1024)
    const gl = c.getContext('webgl', { antialias: false, alpha: true, premultipliedAlpha: false })
    if (gl) {
      let prog = gl.createProgram()!
      const shader = (type: number, src: string) => {
        let s = gl.createShader(type)!
        gl.shaderSource(s, src)
        gl.compileShader(s)
        if (!gl.getShaderParameter(s, gl.COMPILE_STATUS))
          throw Error(gl.getShaderInfoLog(s) ?? 'shader')
        gl.attachShader(prog, s)
        gl.deleteShader(s)
      }
      shader(
        gl.VERTEX_SHADER,
        'attribute vec2 a; varying vec2 v;void main(){gl_Position=vec4(a,0.,1.);v=a/.815;}',
      )
      shader(
        gl.FRAGMENT_SHADER,
        `precision highp float;
varying vec2 v; uniform sampler2D globe;uniform vec3 rot;uniform float edge;
void main(){
float r=length(v);
if(r>1.0){gl_FragColor=vec4(.27,.58,1.,.75*exp(-94.*(r-1.)));return;}
float z=sqrt(max(0.,1.-r*r));
vec3 n=vec3(v,z);
float y=v.y*rot.y+z*rot.z;
float f=z*rot.y-v.y*rot.z;
vec2 uv=vec2(.5+(atan(v.x,f)+rot.x)*.15915494,.5-asin(clamp(y,-1.,1.))*.31830989);
vec3 col=texture2D(globe,uv).rgb;
float sun=dot(n,normalize(vec3(-.63,.52,.58)));
float lit=smoothstep(-.2,.35,sun);
col=pow(col,vec3(1.14,1.03,.92))*vec3(1.1,1.19,1.32)*(.075+lit*(.53+.67*max(sun,0.)));
col+=vec3(.09,.37,.87)*pow(1.-z,2.7)*(.32+lit)+vec3(.42,.73,1.)*smoothstep(1.-edge,1.,r)*(.25+lit);
gl_FragColor=vec4(col,1.);}`,
      )
      gl.linkProgram(prog)
      if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw Error('globe link')
      gl.useProgram(prog)
      const buffer = gl.createBuffer()
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer)
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW)
      let attr = gl.getAttribLocation(prog, 'a')
      gl.enableVertexAttribArray(attr)
      gl.vertexAttribPointer(attr, 2, gl.FLOAT, false, 0, 0)
      const texture = gl.createTexture()
      gl.bindTexture(gl.TEXTURE_2D, texture)
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, tex)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
      gl.generateMipmap(gl.TEXTURE_2D)
      let rot = gl.getUniformLocation(prog, 'rot'),
        edge = gl.getUniformLocation(prog, 'edge')
      dispose = () => {
        gl.deleteTexture(texture)
        gl.deleteBuffer(buffer)
        gl.deleteProgram(prog)
      }
      draw = () => {
        gl.viewport(0, 0, c.width, c.height)
        gl.uniform3f(rot, lon * R, Math.cos(lat * R), Math.sin(lat * R))
        gl.uniform1f(edge, 3 / c.width)
        gl.drawArrays(gl.TRIANGLES, 0, 3)
      }
    } else {
      let ct = c.getContext('2d')!,
        src = ctx.getImageData(0, 0, 2048, 1024).data
      draw = () => {
        let w = c.width,
          buf = ct.createImageData(w, w),
          o = buf.data,
          co = Math.cos(lat * R),
          si = Math.sin(lat * R)
        for (let j = 0; j < w; j++)
          for (let i = 0; i < w; i++) {
            let x = (i / w - 0.5) / 0.4075,
              y = (0.5 - j / w) / 0.4075,
              z = 1 - x * x - y * y
            if (z <= 0) continue
            z = Math.sqrt(z)
            let u = 1024 + ((Math.atan2(x, z * co - y * si) + lon * R) * 1024) / Math.PI,
              v = 512 - (Math.asin(y * co + z * si) * 1024) / Math.PI
            let k = 4 * ((u & 2047) + 2048 * (v | 0)),
              p = 4 * (i + j * w),
              sun = -0.63 * x + 0.52 * y + 0.58 * z,
              lit = Math.min(1, Math.max(0, (sun + 0.2) * 2)),
              rim = (1 - z) ** 3
            for (let h = 0; h < 3; h++)
              o[p + h] = src[k + h] * (0.08 + lit * (0.55 + 0.7 * sun)) + rim * (30 + h * 80)
            o[p + 3] = 255
          }
        ct.putImageData(buf, 0, 0)
      }
    }
    function resize() {
      let n = Math.min(gl ? 1250 : 420, Math.round(c.clientWidth * Math.min(2, devicePixelRatio)))
      if (c.width !== n) c.width = c.height = n
      draw()
    }

    observer = new ResizeObserver(resize)
    observer.observe(c)
    resize()
  }
  const start = () =>
    init().catch(() => {
      if (!closed) onError()
    })
  function lost(e: Event) {
    e.preventDefault()
    draw = () => {}
    observer?.disconnect()
  }
  c.addEventListener('webglcontextlost', lost)
  c.addEventListener('webglcontextrestored', start)
  start()
  return {
    go,
    destroy() {
      closed = true
      cancelAnimationFrame(raf)
      observer?.disconnect()
      dispose()
      c.onpointermove =
        c.onpointerdown =
        c.onpointerup =
        c.onpointercancel =
        c.onlostpointercapture =
          null
      c.removeEventListener('webglcontextlost', lost)
      c.removeEventListener('webglcontextrestored', start)
    },
  }
}
