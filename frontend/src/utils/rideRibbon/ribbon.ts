import type {
  MapSourceDataEvent,
  CustomLayerInterface,
  CustomRenderMethodInput,
  Map as LibreMap,
} from 'maplibre-gl'
import { compileMapProgram } from '../mapProgram'
import { heatRgb } from './heatColor'
import { localMatrix, project, type GlobeProjection, type Scene, type Vertex } from './geometry'

/**
 * Keep the moving tip visible on short rides and cap its trail in close-ups.
 * @param worldLength - Continuous path length in normalized Mercator coordinates.
 * @param zoom - Current map zoom.
 * @returns The fraction of the path covered by the trail.
 */
export function replayTrailFraction(worldLength: number, zoom: number) {
  return Math.min(0.3, 152 / (worldLength * 512 * 2 ** zoom))
}

/**
 * Re-sample terrain once after each batch of visible DEM tiles finishes loading.
 * @param map - Map owning the DEM source.
 * @param onReady - Refresh the displayed heights.
 * @returns Removes both listeners when the view or its map style changes.
 */
export function watchTerrain(map: LibreMap, onReady: () => void) {
  let dirty = false
  function source(event: MapSourceDataEvent) {
    if (event.sourceId === 'terrain-dem' && event.sourceDataType === 'content') dirty = true
  }
  function idle() {
    if (!dirty) return
    dirty = false
    onReady()
  }
  map.on('sourcedata', source)
  map.on('idle', idle)
  return () => {
    map.off('sourcedata', source)
    map.off('idle', idle)
  }
}

// Each pair shares the same plan position. A vertical triangle strip forms the
// wall. The two edge passes widen the projected crest and foot in CSS pixels.
const vertexShader = `#version 300 es
layout(location=0) in vec4 pos;
layout(location=1) in vec4 tangent;
layout(location=2) in vec4 attr;
layout(location=3) in vec4 outgoing;
uniform bool heat;
uniform mat4 matrix;
uniform mat4 globeMatrix;
uniform vec4 plane;
uniform vec3 origin;
uniform float globeMix;
out float horizon;
vec3 onSphere(vec3 local) {
  vec2 merc=origin.xy+local.xy*origin.z;
  float lon=6.28318530718*(merc.x-.5);
  float lat=6.28318530718*(.5-merc.y);
  return vec3(sin(lon)/cosh(lat),tanh(lat),cos(lon)/cosh(lat))*(1.+local.z/6371008.8);
}
uniform float heightScale;
uniform int tipPair;
uniform vec4 tipPosition;
uniform vec3 trail;
out float trailProgress;
uniform highp int pass;
uniform vec2 viewport;
uniform float edgeWidth;
out float side;
out vec3 tint;
out float light;
flat out vec4 segment;
out vec2 screenPosition;
vec4 projectEdge(vec4 edge, float t, vec3 local, vec3 point) {
  vec3 delta=vec3(edge.xy,mix(edge.z,edge.w,t*heightScale));
  vec4 stepDir=matrix*vec4(delta,0.);
  if(globeMix>0.) {
    stepDir=mix(stepDir,globeMatrix*vec4(onSphere(local+delta)-point,0.),globeMix);
  }
  return stepDir;
}
vec2 direction(vec4 stepDir, vec4 clip) {
  vec2 screen=(stepDir.xy*clip.w-clip.xy*stepDir.w)*viewport;
  return screen/max(length(screen),.000001);
}
void main() {
  int pair=gl_VertexID/2;
  side=heat ? float(gl_VertexID%2)*2.-1. : attr.w;
  // Only the current continuous strip contributes. Interpolate signed distance
  // before clamping so a sparse segment can carry a much shorter trail.
  trailProgress=0.;
  if(heat && pass==2 && pair<=tipPair && pair>=int(trail.x)) {
    float behind=pair==tipPair ? 0. : trail.y-attr.w;
    trailProgress=1.-behind/max(trail.z,.001);
  }
  tint=attr.rgb;
  float t=pass==0?0.0:pass==1?(side+1.0)*0.5:1.0;
  vec4 p=pair==tipPair?tipPosition:pos;
  vec3 local=vec3(p.xy,mix(p.z,p.w,t*heightScale));
  vec4 clip=matrix*vec4(local,1.);
  vec3 point=vec3(0.);
  horizon=1.;
  if(globeMix>0.) {
    point=onSphere(local);
    horizon=dot(plane,vec4(point,1.));
    clip=mix(clip,globeMatrix*vec4(point,1.),globeMix);
  }
  // Project the actual previous point on the globe, including a moving tip.
  vec4 edge=heat ? -projectEdge(pos-p-tangent,t,local,point)
                 : projectEdge(tangent,t,local,point);
  vec2 incoming=direction(edge,clip);
  vec2 dir=incoming;
  float width=edgeWidth;
  segment=vec4(0.);
  if(heat) {
    // Both triangles of a segment end on the same vertex pair. Its incoming
    // edge supplies the true centre line even if a wide strip folds at a bend.
    vec4 prev=clip-edge;
    segment=vec4(prev.xy/prev.w,clip.xy/clip.w)*viewport.xyxy*.5;
    // Bisect the two projected edges. Limit the miter at hairpins and never
    // use the unseen next turn to steer the advancing tip.
    vec2 next=pair==tipPair?incoming:direction(projectEdge(outgoing,t,local,point),clip);
    vec2 sum=incoming+next;
    float len=length(sum);
    dir=len>.05?sum/len:incoming;
    width/=max(.72,len*.5);
  }
  vec2 normal=vec2(-dir.y,dir.x);
  light=.66+.34*abs(normal.y);
  if(pass!=1) {
    clip.xy+=normal*side*width/viewport*clip.w;
    clip.z-=0.00001*clip.w;
  }
  screenPosition=clip.xy*viewport*.5;
  gl_Position=clip;
}`
const fragmentShader = `#version 300 es
precision highp float;
in float side;
in float trailProgress;
in vec3 tint;
in float light;
in float horizon;
flat in vec4 segment;
in vec2 screenPosition;
uniform float edgeWidth;
uniform highp int pass;
uniform bool heat;
uniform float opacity;
uniform float layerAlpha;
out vec4 color;
void main(){
  if(horizon<0.) discard;
  vec3 ink;
  if(heat) {
    ink=tint;
  } else {
    float level=tint.r;
    ink=mix(vec3(.04,.75,.79),vec3(.44,1.,.63),smoothstep(.0,.52,level));
    ink=mix(ink,vec3(1.,.82,.33),smoothstep(.5,.99,level));
  }
  float d=abs(side);
  if(heat && pass!=1){
    vec2 ab=segment.zw-segment.xy;
    vec2 ap=screenPosition*gl_FragCoord.w-segment.xy;
    float u=clamp(dot(ap,ab)/max(dot(ab,ab),.000001),0.,1.);
    d=2.*length(ap-u*ab)/edgeWidth;
  }
  float alpha;
  if(pass==0){
    alpha=.60*exp(-6.*d*d);
    ink=mix(vec3(.0),ink,.64*exp(-160.*d*d));
  }else if(pass==1){
    float t=(side+1.)*.5;
    alpha=.26+.57*t;
    ink*=light*(.36+.72*pow(t,1.4));
  }else{
    float core=1.-smoothstep(.09,.19,d);
    alpha=core+(1.-core)*.52*exp(-6.*d*d);
    ink=mix(ink,vec3(1.),.69*(1.-smoothstep(.0,.145,d)));
  }
  color=vec4(ink*alpha,alpha);
  if(trailProgress>0.) {
    float t=smoothstep(0.,1.,trailProgress);
    float px=d*edgeWidth*.5;
    float radius=.3+2.4*t;
    float core=1.-smoothstep(radius-.45,radius+.45,px);
    float halo=exp(-.22*px*px)*(1.-smoothstep(.7,1.,d));
    vec3 mint=mix(vec3(.10,.98,.72),vec3(1.),t*(1.-smoothstep(0.,radius*.62,px)));
    color=mix(color,vec4(mint,1.),t*(core+.42*halo*(1.-core)));
  }
  // Apply the same opacity to the premultiplied crest and its moving trail.
  color*=opacity*layerAlpha;
}`

/** Depth-tested terrain, wall and luminous ridge share the basemap's camera. */
export class RibbonLayer implements CustomLayerInterface {
  readonly type = 'custom'
  readonly renderingMode = '3d'
  heightScale = 1
  private factor?: number
  private layerAlpha = 1
  private selected = new Set<string>()
  private highlight: readonly [number, number] | null = null
  private cut: { path: Vertex[]; end: number; point: Vertex; fraction: number } | null = null
  private program!: WebGLProgram
  private buffer!: WebGLBuffer
  private vao!: WebGLVertexArrayObject
  private dirty = true
  private map!: LibreMap
  matrix: Float32Array | null = null
  globe?: GlobeProjection

  constructor(
    public scene: Scene,
    private heat: boolean,
    private onFrame?: () => void,
    readonly id = 'trace-ribbon',
  ) {}

  /** Update GPU uniforms without resampling rides, terrain or the vertex buffer. */
  setHeatStyle(factor: number, selectedIds: readonly string[], opacity = 1) {
    if (
      factor === this.factor &&
      opacity === this.layerAlpha &&
      selectedIds.length === this.selected.size &&
      selectedIds.every((id) => this.selected.has(id))
    )
      return
    this.factor = factor
    this.layerAlpha = opacity
    this.selected = new Set(selectedIds)
    this.map.triggerRepaint()
  }

  /** Interpolate just the final vertex pair. All completed strips stay in the static buffer. */
  reveal(trackId: string | null, fraction: number) {
    if (!trackId && !this.cut) return
    this.cut = null
    if (trackId) {
      const paths = this.scene.paths.filter((p) => p[0]!.trackId === trackId)
      if (paths.length) {
        const start = paths[0]![0]!.distanceM
        const last = paths[paths.length - 1]!
        const finish = last[last.length - 1]!.distanceM
        const distanceM = start + (finish - start) * fraction
        const path = paths.find((p) => p[p.length - 1]!.distanceM >= distanceM) ?? last
        let lo = 0,
          hi = path.length - 1
        while (hi - lo > 1) {
          const mid = (lo + hi) >>> 1
          if (path[mid]!.distanceM < distanceM) lo = mid
          else hi = mid
        }
        const a = path[lo]!,
          b = path[hi]!
        const t = (distanceM - a.distanceM) / (b.distanceM - a.distanceM || 1)
        const mix = (from: number, to: number) => from + (to - from) * t
        this.cut = {
          path,
          end: hi,
          fraction,
          point: {
            ...a,
            distanceM,
            x: mix(a.x, b.x),
            y: mix(a.y, b.y),
            ground: mix(a.ground, b.ground),
            top: mix(a.top, b.top),
          },
        }
      }
    }
    this.map.triggerRepaint()
  }

  /** Project the advancing crest with the same camera, terrain and scale as the shader. */
  get tip() {
    if (!this.matrix || !this.cut) return null
    const { x, y, ground, top } = this.cut.point
    const canvas = this.map.getCanvas()
    return project(
      this.matrix,
      { x, y, top: ground + (top - ground) * this.heightScale },
      canvas.clientWidth,
      canvas.clientHeight,
      this.globe,
    )
  }

  private pathEnd(path: Vertex[]) {
    if (this.cut?.path === path) return this.cut.end
    // A single ride can have more strips after a GPS gap.
    if (
      this.cut &&
      path[0]!.trackId === this.cut.point.trackId &&
      path[0]!.distanceM >= this.cut.point.distanceM
    )
      return 0
    return path.length - 1
  }

  /** Match pointer picking to the visible strip, including the interpolated tip. */
  visiblePath(path: Vertex[]) {
    if (this.cut?.path === path) return [...path.slice(0, this.cut.end), this.cut.point]
    return this.pathEnd(path) ? path : []
  }

  /** Emphasize a range of elevation samples using the existing triangle strips. */
  setHighlight(range: readonly [number, number] | null) {
    if (range === this.highlight) return
    this.highlight = range
    this.map.triggerRepaint()
  }

  update(scene: Scene, heat: boolean) {
    // Picking must wait for the new origin and projection to reach the screen together.
    this.matrix = null
    const paused = this.scene === scene ? this.cut : null
    this.scene = scene
    this.cut = null
    if (paused) this.reveal(paused.point.trackId!, paused.fraction)
    this.heat = heat
    this.dirty = true
    this.map.triggerRepaint()
  }

  onAdd(map: LibreMap, gl: WebGL2RenderingContext) {
    this.map = map
    this.program = compileMapProgram(gl, vertexShader, fragmentShader)
    const vao = gl.createVertexArray()
    const buffer = gl.createBuffer()
    if (!vao || !buffer) throw new Error('GL buffer allocation')
    this.vao = vao
    this.buffer = buffer
    this.dirty = true
  }

  private upload(gl: WebGL2RenderingContext) {
    const stride = this.heat ? 16 : 12
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer)
    for (let i = 0; i < stride / 4; i++) {
      gl.enableVertexAttribArray(i)
      gl.vertexAttribPointer(i, 4, gl.FLOAT, false, stride * 4, i * 16)
    }
    if (!this.heat) gl.disableVertexAttribArray(3)
    const data = new Float32Array(
      this.scene.paths.reduce((n, path) => n + path.length * 2 * stride, 0),
    )
    let offset = 0
    for (const path of this.scene.paths) {
      const last = path.length - 1
      const closed = last > 1 && path[0]!.x === path[last]!.x && path[0]!.y === path[last]!.y
      // Elevation keeps its longer lighting tangent. Heat needs the immediate
      // neighbours to join the edges in screen space, including a closed loop.
      const windowM = this.scene.span * 0.013
      let left = 0
      let right = 0
      path.forEach((p, i) => {
        if (this.heat) {
          left = i > 0 ? i - 1 : closed ? last - 1 : 0
          right = i < last ? i + 1 : closed ? 1 : last
        } else {
          while (left + 1 < i && p.distanceM - path[left + 1]!.distanceM >= windowM) left++
          while (right < last && path[right]!.distanceM - p.distanceM < windowM) right++
        }
        const a = path[left]!
        const b = path[right]!
        const end = this.heat && left !== i ? p : b
        const start = right === i ? a : p
        // Heat colors interpolate along the strip. Elevation keeps its original shader ramp.
        const tint = this.heat ? heatRgb(p.level) : null
        for (let side = -1; side <= 1; side += 2) {
          data[offset++] = p.x
          data[offset++] = p.y
          data[offset++] = p.ground
          data[offset++] = p.top
          data[offset++] = end.x - a.x
          data[offset++] = end.y - a.y
          data[offset++] = end.ground - a.ground
          data[offset++] = end.top - a.top
          data[offset++] = tint ? tint[0] / 255 : p.level
          data[offset++] = tint ? tint[1] / 255 : 0
          data[offset++] = tint ? tint[2] / 255 : 0
          // Paired heat vertices get their side from gl_VertexID. Keep metres local
          // to the strip so float precision is independent of previous rides.
          data[offset++] = this.heat ? p.distanceM - path[0]!.distanceM : side
          if (this.heat) {
            data[offset++] = b.x - start.x
            data[offset++] = b.y - start.y
            data[offset++] = b.ground - start.ground
            data[offset++] = b.top - start.top
          }
        }
      })
    }
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW)
    this.dirty = false
  }

  render(gl: WebGL2RenderingContext, options: CustomRenderMethodInput) {
    const loc = (key: string) => gl.getUniformLocation(this.program, key)
    gl.useProgram(this.program)
    gl.bindVertexArray(this.vao)
    if (this.dirty) this.upload(gl)
    const data = options.defaultProjectionData
    const { origin } = this.scene
    this.globe = data.projectionTransition > 0 ? { origin, data } : undefined
    this.matrix = localMatrix(this.globe ? data.fallbackMatrix : data.mainMatrix, origin)
    gl.uniform1f(loc('globeMix'), this.globe ? data.projectionTransition : 0)
    if (this.globe) {
      gl.uniformMatrix4fv(loc('globeMatrix'), false, new Float32Array(data.mainMatrix))
      gl.uniform4fv(loc('plane'), new Float32Array(data.clippingPlane))
      gl.uniform3f(loc('origin'), origin.x, origin.y, origin.scale)
    }
    // Narrow the glow over dense networks. Keep the original width on individual rides.
    let edgeWidth = 20
    if (this.factor !== undefined) {
      const zoom = this.map.getZoom()
      edgeWidth = Math.min(20, Math.max(8, 8 + (zoom - 8) * 3))
      const pixels = this.scene.span * this.scene.origin.scale * 512 * 2 ** zoom
      const maxHeight = 16 + 2 * edgeWidth
      const detail = Math.min(1, Math.max(0, (zoom - 8) / 4))
      const scale = 0.85 + 0.15 * detail * detail * (3 - 2 * detail)
      this.heightScale = this.factor * scale * Math.min(1, maxHeight / (pixels * 0.154))
    }
    gl.uniform1f(loc('edgeWidth'), edgeWidth)
    gl.uniform1f(loc('heightScale'), this.heightScale)
    gl.uniformMatrix4fv(loc('matrix'), false, this.matrix)
    const canvas = this.map.getCanvas()
    gl.uniform2f(loc('viewport'), canvas.clientWidth, canvas.clientHeight)
    gl.uniform1i(loc('heat'), Number(this.heat))
    gl.disable(gl.CULL_FACE)
    gl.enable(gl.DEPTH_TEST)
    gl.depthFunc(gl.LEQUAL)
    gl.enable(gl.BLEND)
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
    let tipPair = -1
    if (this.cut) {
      const { point, path, end } = this.cut
      tipPair = end
      for (const strip of this.scene.paths) {
        if (strip === path) break
        tipPair += strip.length
      }
      gl.uniform4f(loc('tipPosition'), point.x, point.y, point.ground, point.top)
      const first = path[0]!.distanceM
      const length = path[path.length - 1]!.distanceM - first
      const tail = length * replayTrailFraction(length * origin.scale, this.map.getZoom())
      gl.uniform3f(loc('trail'), tipPair - end, point.distanceM - first, tail)
    }
    gl.uniform1i(loc('tipPair'), tipPair)
    const opacity = loc('opacity')
    gl.uniform1f(loc('layerAlpha'), this.layerAlpha)
    for (const pass of [0, 1, 2]) {
      gl.uniform1i(loc('pass'), pass)
      let start = 0
      const draw = (from: number, to: number, dimmed: boolean) => {
        if (from >= to) return
        gl.uniform1f(opacity, dimmed ? 0.16 : 1)
        gl.depthMask(pass === 1 && !dimmed)
        gl.drawArrays(gl.TRIANGLE_STRIP, start + from * 2, (to - from + 1) * 2)
      }
      for (const path of this.scene.paths) {
        const first = path[0]!
        const end = this.pathEnd(path)
        if (this.highlight && first.sourceIndex !== undefined) {
          // A strip has consecutive sample indices, even when earlier strips ended at gaps.
          // Share the boundary pair between adjacent draws to keep the surface continuous.
          const from = Math.min(end, Math.max(0, this.highlight[0] - first.sourceIndex))
          const to = Math.min(end, Math.max(0, this.highlight[1] - first.sourceIndex))
          draw(0, from, true)
          draw(from, to, false)
          draw(to, end, true)
        } else draw(0, end, this.selected.size > 0 && !this.selected.has(first.trackId!))
        start += path.length * 2
      }
    }
    gl.depthMask(true)
    gl.bindVertexArray(null)
    this.onFrame?.()
  }

  onRemove(_map: LibreMap, gl: WebGL2RenderingContext) {
    gl.deleteBuffer(this.buffer)
    gl.deleteVertexArray(this.vao)
    gl.deleteProgram(this.program)
  }
}
