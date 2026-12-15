/** Compile a WebGL 2 map layer program, surfacing shader and link failures. */
export function compileMapProgram(
  gl: WebGL2RenderingContext,
  vertexShader: string,
  fragmentShader: string,
) {
  const program = gl.createProgram()
  if (!program) throw new Error('GL program allocation')
  const shaders: WebGLShader[] = []
  try {
    for (const [type, src] of [
      [gl.VERTEX_SHADER, vertexShader],
      [gl.FRAGMENT_SHADER, fragmentShader],
    ] as const) {
      const shader = gl.createShader(type)
      if (!shader) throw new Error('GL shader allocation')
      shaders.push(shader)
      gl.shaderSource(shader, src)
      gl.compileShader(shader)
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS))
        throw new Error(gl.getShaderInfoLog(shader) ?? 'GL compilation')
      gl.attachShader(program, shader)
    }
    gl.linkProgram(program)
    if (!gl.getProgramParameter(program, gl.LINK_STATUS))
      throw new Error(gl.getProgramInfoLog(program) ?? 'GL link')
    return program
  } catch (error) {
    gl.deleteProgram(program)
    throw error
  } finally {
    for (const shader of shaders) gl.deleteShader(shader)
  }
}
