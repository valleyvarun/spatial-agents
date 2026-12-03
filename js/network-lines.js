// The network diagram's live connection lines, drawn with WebGL: there are too many to redraw on the 2D canvas on every heartbeat.

// Vertex shader: places a line's end on the canvas, looks up the color step of the node the line leaves from, and puts brighter lines nearer to the viewer.
const VERTEX = `#version 300 es
in vec2 position;
in float node;
uniform vec2 scale;
uniform sampler2D steps;
uniform vec3 low;
uniform vec3 high;
out vec3 color;
void main() {
  float shade = texelFetch(steps, ivec2(int(node), 0), 0).r;
  color = mix(low, high, shade);
  gl_Position = vec4(position * scale + vec2(-1.0, 1.0), (1.0 - 2.0 * shade) * 0.999, 1.0);
}`;
// Fragment shader: the whole line has its node's color.
const FRAGMENT = `#version 300 es
precision mediump float;
in vec3 color;
out vec4 pixel;
void main() {
  pixel = vec4(color, 1.0);
}`;

export class LiveLines {
  // Sets up WebGL on the canvas; `low` and `high` are the colors (red, green and blue, each 0 to 255) of the lowest and the highest color step.
  constructor(canvas, low, high) {
    this.canvas = canvas;
    this.count = 0;
    const gl = canvas?.getContext('webgl2', { antialias: true, depth: true, stencil: false }) ?? null;
    this.gl = gl;
    if (!gl) return;
    // Compile the two shaders into one program.
    const program = gl.createProgram();
    for (const [type, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]]) {
      const shader = gl.createShader(type);
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      gl.attachShader(program, shader);
    }
    gl.linkProgram(program);
    gl.useProgram(program);
    gl.uniform3fv(gl.getUniformLocation(program, 'low'), low.map((channel) => channel / 255));
    gl.uniform3fv(gl.getUniformLocation(program, 'high'), high.map((channel) => channel / 255));
    this.scale = gl.getUniformLocation(program, 'scale');
    // Every line end is three numbers: its x and y, and the number of the node the line leaves from.
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    const position = gl.getAttribLocation(program, 'position');
    const node = gl.getAttribLocation(program, 'node');
    gl.enableVertexAttribArray(position);
    gl.enableVertexAttribArray(node);
    gl.vertexAttribPointer(position, 2, gl.FLOAT, false, 12, 0);
    gl.vertexAttribPointer(node, 1, gl.FLOAT, false, 12, 8);
    // The color steps reach the shader as a one-row texture with one value per node.
    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    // Where lines cross, the nearest (brightest) one shows; the hidden ones cost the graphics card almost nothing.
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LESS);
    gl.clearColor(0, 0, 0, 0);
  }

  // True when WebGL is available and the lines can be drawn.
  get ready() {
    return Boolean(this.gl) && !this.gl.isContextLost();
  }

  // Take over the lines of a new layout: from every node of a layer to every node of the next one, on a canvas of the given size in pixels.
  setLines(layers, width, height, ratio) {
    if (!this.ready) return;
    const gl = this.gl;
    this.canvas.width = width;
    this.canvas.height = height;
    gl.viewport(0, 0, width, height);
    gl.uniform2f(this.scale, 2 * ratio / width, -2 * ratio / height);
    const ends = [];
    let node = 0;
    for (let i = 0; i < layers.length - 1; i += 1) {
      for (const source of layers[i]) {
        for (const target of layers[i + 1]) ends.push(source.x, source.y, node, target.x, target.y, node);
        node += 1;
      }
    }
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(ends), gl.STATIC_DRAW);
    this.count = ends.length / 3;
  }

  // Draw every line in the color of its node's step (one step from 0 to 255 per node, in the order of the layout).
  draw(steps) {
    if (!this.ready) return;
    const gl = this.gl;
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, steps.length, 1, 0, gl.RED, gl.UNSIGNED_BYTE, steps);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.drawArrays(gl.LINES, 0, this.count);
  }

  // Remove the lines again.
  clear() {
    if (!this.ready) return;
    this.gl.clear(this.gl.COLOR_BUFFER_BIT | this.gl.DEPTH_BUFFER_BIT);
  }
}
