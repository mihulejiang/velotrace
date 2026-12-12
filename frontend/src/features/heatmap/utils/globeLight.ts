import type { CustomLayerInterface, Map as LibreMap } from 'maplibre-gl'
import type { BasemapId } from '@/features/activities/utils/map3d'
import { compileMapProgram } from '@/utils/mapProgram'

// Unproject the screen triangle into MapLibre's unit-sphere space. This keeps the
// terminator aligned with the limb even when the side sheet offsets the camera.
const vertex = `#version 300 es
uniform mat4 globe;
out vec3 origin;
out vec3 ray;
out vec3 sun;
void main() {
  vec2 uv = vec2(gl_VertexID == 1 ? 3. : -1., gl_VertexID == 2 ? 3. : -1.);
  gl_Position = vec4(uv,0.,1.);
  mat4 inv = inverse(globe);
  vec4 a = inv * vec4(uv,-1.,1.);
  vec4 b = inv * vec4(uv,0.,1.);
  origin = a.xyz / a.w;
  ray = b.xyz / b.w - origin;
  vec3 right = normalize(inv[0].xyz);
  vec3 up = normalize(inv[1].xyz);
  sun = normalize(-.72*right + .54*up + .52*cross(right,up));
}`

const fragment = `#version 300 es
precision highp float;
in vec3 origin;
in vec3 ray;
in vec3 sun;
uniform float opacity;
uniform float shadow;
out vec4 color;
void main() {
  vec3 dir = normalize(ray);
  float t = -dot(origin,dir);
  vec3 closest = origin + dir*t;
  float d = dot(closest,closest);
  if (d > 1.) {
    float halo = .19 * exp(-11.*(d-1.));
    float star = fract(52.982 * fract(dot(gl_FragCoord.xy,vec2(.06711056,.00583715))));
    color = vec4(vec3(.14,.46,.92)*halo + .52*smoothstep(.9992,1.,star),1.) * opacity;
    color.a = halo * opacity;
  } else {
    vec3 normal = closest - dir * sqrt(1.-d);
    float shade = 1.-smoothstep(-.26,.64,dot(normal,sun));
    color = vec4(.014,.035,.09,1.) * (shadow*shade*opacity);
  }
}`

/** Directional light under the tracks. No extra imagery requests or per-frame animation. */
export function globeLight(map: LibreMap, theme: () => BasemapId): CustomLayerInterface {
  let program: WebGLProgram | undefined
  return {
    id: 'globe-light',
    type: 'custom',
    onRemove(_, gl) {
      if (program) gl.deleteProgram(program)
      program = undefined
    },
    render(gl, { defaultProjectionData: data }) {
      if (data.projectionTransition !== 1 || map.getZoom() >= 4.5) return
      program ??= compileMapProgram(gl, vertex, fragment)
      gl.useProgram(program)
      gl.bindVertexArray(null)
      gl.uniformMatrix4fv(
        gl.getUniformLocation(program, 'globe'),
        false,
        new Float32Array(data.mainMatrix),
      )
      const id = theme()
      gl.uniform1f(
        gl.getUniformLocation(program, 'shadow'),
        id === 'satellite' ? 0.86 : id === 'dark' ? 0.38 : 0.48,
      )
      gl.uniform1f(gl.getUniformLocation(program, 'opacity'), Math.min(1, 4.5 - map.getZoom()))
      gl.drawArrays(gl.TRIANGLES, 0, 3)
    },
  }
}
