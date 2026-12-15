import { describe, expect, it, vi } from 'vitest'

import { compileMapProgram } from '@/utils/mapProgram'

function mapContext() {
  const program = {}
  const vertex = { type: 'vertex' }
  const fragment = { type: 'fragment' }
  const gl = {
    VERTEX_SHADER: 1,
    FRAGMENT_SHADER: 2,
    COMPILE_STATUS: 3,
    LINK_STATUS: 4,
    createProgram: () => program,
    createShader: vi.fn<WebGL2RenderingContext['createShader']>((type) =>
      type === 1 ? vertex : fragment,
    ),
    shaderSource: () => {},
    compileShader: () => {},
    getShaderParameter: vi.fn<() => boolean>(() => true),
    getShaderInfoLog: () => 'compilation failed',
    attachShader: () => {},
    linkProgram: () => {},
    getProgramParameter: vi.fn<() => boolean>(() => true),
    getProgramInfoLog: () => 'link failed',
    deleteShader: vi.fn<WebGL2RenderingContext['deleteShader']>(),
    deleteProgram: vi.fn<WebGL2RenderingContext['deleteProgram']>(),
  }
  const compile = () => compileMapProgram(gl as unknown as WebGL2RenderingContext, 'vs', 'fs')
  return { gl, program, vertex, fragment, compile }
}

describe('compileMapProgram', () => {
  it('deletes only the shaders on success', () => {
    const { gl, program, vertex, fragment, compile } = mapContext()
    expect(compile()).toBe(program)
    expect(gl.deleteShader.mock.calls).toEqual([[vertex], [fragment]])
    expect(gl.deleteProgram).not.toHaveBeenCalled()
  })

  it('cleans up the first shader and program if allocation of the second fails', () => {
    const { gl, program, vertex, compile } = mapContext()
    gl.createShader.mockReturnValueOnce(vertex).mockReturnValueOnce(null)
    expect(compile).toThrow('GL shader allocation')
    expect(gl.deleteShader).toHaveBeenCalledExactlyOnceWith(vertex)
    expect(gl.deleteProgram).toHaveBeenCalledExactlyOnceWith(program)
  })

  it.each(['compilation', 'link'])('frees both shaders and the program on %s failure', (step) => {
    const { gl, program, vertex, fragment, compile } = mapContext()
    if (step === 'compilation')
      gl.getShaderParameter.mockReturnValueOnce(true).mockReturnValueOnce(false)
    else gl.getProgramParameter.mockReturnValueOnce(false)
    expect(compile).toThrow(step + ' failed')
    expect(gl.deleteShader.mock.calls).toEqual([[vertex], [fragment]])
    expect(gl.deleteProgram).toHaveBeenCalledExactlyOnceWith(program)
  })
})
