/**
 * SobelOutlinePass - Detección de bordes por profundidad + normales (post-proceso)
 * Detecta bordes internos (cara, dedos, costuras) sin inflar la malla.
 * Basado en el patrón estándar de three.js OutlinePass pero con umbrales
 * ajustados para bordes internos y opción de solo normales.
 */

import * as THREE from 'three';
import { Pass, FullScreenQuad } from './Pass.js';
import { CopyShader } from '../shaders/CopyShader.js';

const SobelOutlineShader = {
  name: 'SobelOutlineShader',

  uniforms: {
    tDiffuse: { value: null },
    tDepth: { value: null },
    tNormal: { value: null },
    resolution: { value: new THREE.Vector2(1, 1) },
    depthResolution: { value: new THREE.Vector2(1, 1) },
    normalResolution: { value: new THREE.Vector2(1, 1) },
    edgeStrength: { value: 3.0 },
    edgeGlow: { value: 0.0 },
    edgeThickness: { value: 1.0 },
    pulsePeriod: { value: 0 },
    useNormalMap: { value: 1 },
    useDepthMap: { value: 1 },
    normalThreshold: { value: 0.1 },
    depthThreshold: { value: 0.01 },
    visibleEdgeColor: { value: new THREE.Color(0x000000) },
    hiddenEdgeColor: { value: new THREE.Color(0x000000) },
  },

  vertexShader: /* glsl */`
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,

  fragmentShader: /* glsl */`
    varying vec2 vUv;
    uniform sampler2D tDiffuse;
    uniform sampler2D tDepth;
    uniform sampler2D tNormal;
    uniform vec2 resolution;
    uniform vec2 depthResolution;
    uniform vec2 normalResolution;
    uniform float edgeStrength;
    uniform float edgeGlow;
    uniform float edgeThickness;
    uniform float pulsePeriod;
    uniform int useNormalMap;
    uniform int useDepthMap;
    uniform float normalThreshold;
    uniform float depthThreshold;
    uniform vec3 visibleEdgeColor;
    uniform vec3 hiddenEdgeColor;

    #include <packing>

    float readDepth(sampler2D depthMap, vec2 uv) {
      #if defined(USE_LOGDEPTHBUF_EXT)
        float depth = texture2D(depthMap, uv).r;
        return depth;
      #else
        vec4 rgba = texture2D(depthMap, uv);
        float depth = unpackRGBAToDepth(rgba);
        return depth;
      #endif
    }

    vec3 readNormal(sampler2D normalMap, vec2 uv) {
      vec3 normal = texture2D(normalMap, uv).rgb;
      return normal * 2.0 - 1.0; // unpack from [0,1] to [-1,1]
    }

    float edgeFactor(vec2 uv) {
      // pixelSize para la resolución de salida (diffuse)
      vec2 pixelSize = vec2(1.0) / resolution;
      // pixelSize para depth/normal (resolución del render target)
      vec2 depthPixelSize = vec2(1.0) / depthResolution;
      vec2 normalPixelSize = vec2(1.0) / normalResolution;
      float factor = 0.0;

      // Sobel kernel para normales
      if (useNormalMap == 1) {
        mat3 n0 = mat3(
          length(readNormal(tNormal, uv + normalPixelSize * vec2(-1, -1))),
          length(readNormal(tNormal, uv + normalPixelSize * vec2(0, -1))),
          length(readNormal(tNormal, uv + normalPixelSize * vec2(1, -1))),
          length(readNormal(tNormal, uv + normalPixelSize * vec2(-1, 0))),
          length(readNormal(tNormal, uv + normalPixelSize * vec2(0, 0))),
          length(readNormal(tNormal, uv + normalPixelSize * vec2(1, 0))),
          length(readNormal(tNormal, uv + normalPixelSize * vec2(-1, 1))),
          length(readNormal(tNormal, uv + normalPixelSize * vec2(0, 1))),
          length(readNormal(tNormal, uv + normalPixelSize * vec2(1, 1)))
        );

        float gx = n0[2][0] + 2.0 * n0[2][1] + n0[2][2] - n0[0][0] - 2.0 * n0[0][1] - n0[0][2];
        float gy = n0[0][2] + 2.0 * n0[1][2] + n0[2][2] - n0[0][0] - 2.0 * n0[1][0] - n0[2][0];
        factor += length(vec2(gx, gy)) * normalThreshold;
      }

      // Sobel kernel para profundidad
      if (useDepthMap == 1) {
        float d00 = readDepth(tDepth, uv + depthPixelSize * vec2(-1, -1));
        float d01 = readDepth(tDepth, uv + depthPixelSize * vec2(0, -1));
        float d02 = readDepth(tDepth, uv + depthPixelSize * vec2(1, -1));
        float d10 = readDepth(tDepth, uv + depthPixelSize * vec2(-1, 0));
        float d11 = readDepth(tDepth, uv + depthPixelSize * vec2(0, 0));
        float d12 = readDepth(tDepth, uv + depthPixelSize * vec2(1, 0));
        float d20 = readDepth(tDepth, uv + depthPixelSize * vec2(-1, 1));
        float d21 = readDepth(tDepth, uv + depthPixelSize * vec2(0, 1));
        float d22 = readDepth(tDepth, uv + depthPixelSize * vec2(1, 1));

        float gx = d02 + 2.0 * d12 + d22 - d00 - 2.0 * d10 - d20;
        float gy = d20 + 2.0 * d21 + d22 - d00 - 2.0 * d01 - d02;
        factor += length(vec2(gx, gy)) * depthThreshold;
      }

      return factor;
    }

    void main() {
      vec4 color = texture2D(tDiffuse, vUv);
      float edge = edgeFactor(vUv);

      // Pulso opcional
      if (pulsePeriod > 0.0) {
        edge *= 1.0 + 0.5 * sin(pulsePeriod * 0.001);
      }

      // Grosor: dilatar el borde muestreando vecinos
      if (edgeThickness > 1.0) {
        vec2 pixelSize = vec2(1.0) / resolution;
        float maxEdge = edge;
        for (int x = -2; x <= 2; x++) {
          for (int y = -2; y <= 2; y++) {
            if (x == 0 && y == 0) continue;
            vec2 offset = pixelSize * vec2(float(x), float(y)) * (edgeThickness - 1.0) * 0.5;
            float e = edgeFactor(vUv + offset);
            maxEdge = max(maxEdge, e);
          }
        }
        edge = maxEdge;
      }

      edge = pow(edge, edgeStrength);
      vec3 edgeColor = mix(hiddenEdgeColor, visibleEdgeColor, step(0.5, edge));
      vec3 result = mix(color.rgb, edgeColor, edge * (1.0 + edgeGlow));

      gl_FragColor = vec4(result, color.a);
    }
  `
};

class SobelOutlinePass extends Pass {
  constructor(resolution, scene, camera, selectedObjects = []) {
    super();
    this.scene = scene;
    this.camera = camera;
    this.selectedObjects = selectedObjects;
    this.resolutionScale = 1; // bordes nítidos en pantalla y en la captura

    const w = Math.round(resolution.x * this.resolutionScale);
    const h = Math.round(resolution.y * this.resolutionScale);

    this.renderTarget = new THREE.WebGLRenderTarget(w, h, {
      type: THREE.HalfFloatType,
      minFilter: THREE.LinearFilter,
      maxFilter: THREE.LinearFilter,
    });
    this.depthRenderTarget = new THREE.WebGLRenderTarget(w, h, {
      type: THREE.HalfFloatType,
      minFilter: THREE.NearestFilter,
      maxFilter: THREE.NearestFilter,
    });
    this.normalRenderTarget = new THREE.WebGLRenderTarget(w, h, {
      type: THREE.HalfFloatType,
      minFilter: THREE.NearestFilter,
      maxFilter: THREE.NearestFilter,
    });

    this.material = new THREE.ShaderMaterial({
      name: 'SobelOutlineShader',
      uniforms: THREE.UniformsUtils.clone(SobelOutlineShader.uniforms),
      vertexShader: SobelOutlineShader.vertexShader,
      fragmentShader: SobelOutlineShader.fragmentShader,
    });

    this.fsQuad = new FullScreenQuad(this.material);
    this.needsSwap = true;

    this.edgeStrength = 3.0;
    this.edgeGlow = 0.0;
    this.edgeThickness = 1.0;
    this.pulsePeriod = 0;
    this.useNormalMap = true;
    this.useDepthMap = true;
    this.normalThreshold = 0.1;
    this.depthThreshold = 0.01;
    this.visibleEdgeColor = new THREE.Color(0x000000);
    this.hiddenEdgeColor = new THREE.Color(0x000000);

    this.depthMaterial = new THREE.MeshDepthMaterial({
      depthPacking: THREE.RGBADepthPacking,
      skinning: true,
      morphTargets: true,
      morphNormals: true,
    });

    this.normalMaterial = new THREE.MeshNormalMaterial({
      skinning: true,
      morphTargets: true,
      morphNormals: true,
    });
  }

  setSize(width, height) {
    const w = Math.round(width * this.resolutionScale);
    const h = Math.round(height * this.resolutionScale);
    this.renderTarget.setSize(w, h);
    this.depthRenderTarget.setSize(w, h);
    this.normalRenderTarget.setSize(w, h);
    this.material.uniforms.resolution.value.set(width, height); // resolución de salida (diffuse)
    this.material.uniforms.depthResolution.value.set(w, h);
    this.material.uniforms.normalResolution.value.set(w, h);
  }

  setResolutionScale(scale) {
    this.resolutionScale = Math.max(0.25, Math.min(1.0, scale));
    // Recrear targets si cambia la escala
    if (this.renderTarget) {
      this.setSize(
        Math.round(this.renderTarget.width / this.resolutionScale),
        Math.round(this.renderTarget.height / this.resolutionScale)
      );
    }
  }

  render(renderer, writeBuffer, readBuffer, deltaTime, maskActive) {
    const oldAutoClear = renderer.autoClear;
    renderer.autoClear = true;

    // 1. Render profundidad (media resolución)
    renderer.setRenderTarget(this.depthRenderTarget);
    renderer.clear();
    const oldOverride = this.scene.overrideMaterial;
    this.scene.overrideMaterial = this.depthMaterial;
    renderer.render(this.scene, this.camera);
    this.scene.overrideMaterial = oldOverride;

    // 2. Render normales (media resolución)
    renderer.setRenderTarget(this.normalRenderTarget);
    renderer.clear();
    this.scene.overrideMaterial = this.normalMaterial;
    renderer.render(this.scene, this.camera);
    this.scene.overrideMaterial = oldOverride;

    // 3. Render escena normal al writeBuffer (resolución completa - ya lo hace el composer)
    // El composer ya renderizó la escena al writeBuffer en el RenderPass anterior
    // Solo hacemos el pass de sobel aquí

    // 4. Pass de outline (sobel) a media resolución
    this.material.uniforms.tDiffuse.value = writeBuffer.texture;
    this.material.uniforms.tDepth.value = this.depthRenderTarget.texture;
    this.material.uniforms.tNormal.value = this.normalRenderTarget.texture;
    this.material.uniforms.resolution.value.set(writeBuffer.width, writeBuffer.height);
    this.material.uniforms.depthResolution.value.set(this.depthRenderTarget.width, this.depthRenderTarget.height);
    this.material.uniforms.normalResolution.value.set(this.normalRenderTarget.width, this.normalRenderTarget.height);
    this.material.uniforms.edgeStrength.value = this.edgeStrength;
    this.material.uniforms.edgeGlow.value = this.edgeGlow;
    this.material.uniforms.edgeThickness.value = this.edgeThickness;
    this.material.uniforms.pulsePeriod.value = this.pulsePeriod;
    this.material.uniforms.useNormalMap.value = this.useNormalMap ? 1 : 0;
    this.material.uniforms.useDepthMap.value = this.useDepthMap ? 1 : 0;
    this.material.uniforms.normalThreshold.value = this.normalThreshold;
    this.material.uniforms.depthThreshold.value = this.depthThreshold;
    this.material.uniforms.visibleEdgeColor.value.copy(this.visibleEdgeColor);
    this.material.uniforms.hiddenEdgeColor.value.copy(this.hiddenEdgeColor);

    // Render sobel a media resolución en un target temporal
    renderer.setRenderTarget(this.renderTarget);
    if (this.clear) renderer.clear();
    this.fsQuad.render(renderer);

    // 5. Upscale y combinar con la escena original
    // Copiar la escena original y mezclar con el outline upscaled
    this.material.uniforms.tDiffuse.value = writeBuffer.texture;
    this.material.uniforms.tDepth.value = this.renderTarget.texture; // usar el resultado del sobel
    this.material.uniforms.tNormal.value = this.normalRenderTarget.texture; // no usado en upscale
    
    // Shader de combinación simple: scene + outline
    renderer.setRenderTarget(writeBuffer);
    this.fsQuad.render(renderer);

    renderer.autoClear = oldAutoClear;
  }

  dispose() {
    this.renderTarget.dispose();
    this.depthRenderTarget.dispose();
    this.normalRenderTarget.dispose();
    this.material.dispose();
    this.fsQuad.dispose();
    this.depthMaterial.dispose();
    this.normalMaterial.dispose();
  }
}

// Export si es módulo
if (typeof module !== 'undefined') {
  module.exports = { SobelOutlinePass, SobelOutlineShader };
}
export { SobelOutlinePass, SobelOutlineShader };
