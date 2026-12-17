import * as THREE from 'three';

// Pasada de render reutilizable: no depende de controles, DOM ni del visor.
// El perfil y los uniforms los proporciona el cliente.
export function createOutlineMaterial(color, thicknessUniform, resolution, skinned, profile = null, vertexGreen = false, faceMaskGreen = false, siteOutline = false) {
  const mat = new THREE.MeshBasicMaterial({
    color: new THREE.Color(color),
    side: THREE.BackSide,
    toneMapped: false,
    fog: false,
  });

  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uOutlineThickness = thicknessUniform;
    shader.uniforms.uOutlineResolution = { value: resolution };
    shader.uniforms.uOutlinePartWidth = { value: profile?.width ? profile.width / 0.12 : 1 };
    if (profile?.minScreenHeight) shader.uniforms.uMouthFar = mat.userData.mouthFarUniform;
    shader.vertexShader =
      'uniform float uOutlineThickness;\n' +
      'uniform vec2 uOutlineResolution;\n' +
      'uniform float uOutlinePartWidth;\n' +
      (vertexGreen ? 'attribute vec3 color;\n' : '') +
      (faceMaskGreen ? 'attribute float outlineMaskGreen;\n' : '') +
      (siteOutline ? 'attribute vec3 outlineNormalSite;\n' : '') +
      (profile?.minScreenHeight && !faceMaskGreen ? 'varying vec3 vOutlineLocalPosition;\n' : '') +
      (skinned ? '#define OUTLINE_SKINNED\n' : '') +
      shader.vertexShader;
    if (siteOutline) shader.vertexShader = shader.vertexShader.replace(
      '#include <beginnormal_vertex>', 'vec3 objectNormal = outlineNormalSite;',
    );
    shader.vertexShader = shader.vertexShader.replace(
      '#include <project_vertex>',
      /* glsl */ `
        ${profile?.minScreenHeight && !faceMaskGreen ? 'vOutlineLocalPosition = transformed;' : ''}
        vec4 mvPosition = vec4( transformed, 1.0 );
        #ifdef USE_BATCHING
          mvPosition = batchingMatrix * mvPosition;
        #endif
        #ifdef USE_INSTANCING
          mvPosition = instanceMatrix * mvPosition;
        #endif
        mvPosition = modelViewMatrix * mvPosition;
        ${siteOutline ? /* glsl */ `
          // Aproximación de encore.moe: normal de UV1 en espacio de vista,
          // ancho verde por vértice y desplazamiento dependiente de profundidad.
          vec3 siteNormal = transformedNormal;
          #ifdef FLIP_SIDED
            siteNormal = -siteNormal;
          #endif
          mvPosition.xyz += normalize( siteNormal ) * outlineMaskGreen
            * uOutlinePartWidth * 0.12 * ( uOutlineThickness / 3.2 )
            * 0.04 * clamp( -mvPosition.z, 0.3, 6.0 );
        ` : ''}
        gl_Position = projectionMatrix * mvPosition;

        #ifdef OUTLINE_SKINNED
          vec3 outlineNormal = transformedNormal;
          #ifdef FLIP_SIDED
            outlineNormal = -outlineNormal;
          #endif
        #else
          vec3 outlineNormal = normalize( normalMatrix * normal );
        #endif

        vec2 outlineDir = ( projectionMatrix * vec4( normalize( outlineNormal ), 0.0 ) ).xy;
        float outlineLen = length( outlineDir );
        if ( ${siteOutline ? 'false' : 'true'} && outlineLen > 1e-5 && uOutlineThickness > 0.0 ) {
          vec2 outlineAspect = vec2( uOutlineResolution.y / max( uOutlineResolution.x, 1.0 ), 1.0 );
          gl_Position.xy += ( outlineDir / outlineLen ) * outlineAspect
            * uOutlineThickness * uOutlinePartWidth
            ${vertexGreen ? '* mix( 0.35, 1.0, clamp( color.g, 0.0, 1.0 ) )' : ''}
            ${faceMaskGreen ? '* clamp( outlineMaskGreen, 0.0, 1.0 )' : ''}
            * ( 2.0 / max( uOutlineResolution.y, 1.0 ) ) * gl_Position.w;
        }
      `,
    );
    if (profile?.minScreenHeight && !faceMaskGreen) {
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\nuniform float uMouthFar;\nvarying vec3 vOutlineLocalPosition;')
        .replace('#include <opaque_fragment>', /* glsl */ `
          if ( uMouthFar > 0.5 && abs( vOutlineLocalPosition.x ) < 0.045
            && vOutlineLocalPosition.y > 1.34 && vOutlineLocalPosition.y < 1.38 ) discard;
          #include <opaque_fragment>
        `);
    }
  };

  if (profile?.minScreenHeight) mat.userData.mouthFarUniform = { value: 0 };
  mat.customProgramCacheKey = () => 'wuwa-warfarin-outline' + (skinned ? ':skin' : '') + (vertexGreen ? ':vertex-green' : '') + (faceMaskGreen ? ':face-green' : '') + (siteOutline ? ':site-view-normal' : '') + (profile?.minScreenHeight && !faceMaskGreen ? ':mouth-lod' : '');
  return mat;
}
