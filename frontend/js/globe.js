// Photoreal Earth: real day/night terminator from the current sun position,
// city lights on the night side, ocean glint, a drifting satellite cloud layer
// and an atmosphere that glows on the sunlit limb.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { D, latLonToVec3, subsolarPoint } from './weather.js';

const R = 2;
const TEX = 'assets/textures/';
const UP = new THREE.Vector3(0, 1, 0);
const easeInOut = t => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

const VERT = /* glsl */`
varying vec2 vUv; varying vec3 vN; varying vec3 vW;
void main() {
  vUv = uv;
  vN = normalize(mat3(modelMatrix) * normal);
  vec4 w = modelMatrix * vec4(position, 1.0);
  vW = w.xyz;
  gl_Position = projectionMatrix * viewMatrix * w;
}`;

const EARTH_FRAG = /* glsl */`
uniform sampler2D uDay, uNight, uSpec, uClouds;
uniform vec3 uSun, uAtmo;
uniform float uCloudShift;
varying vec2 vUv; varying vec3 vN; varying vec3 vW;
void main() {
  vec3 n = normalize(vN), v = normalize(cameraPosition - vW);
  float ndl = dot(n, uSun);
  float day = smoothstep(-0.12, 0.22, ndl);
  vec4 ct = texture2D(uClouds, vUv + vec2(uCloudShift, 0.0));
  float cloud = ct.r * ct.a;
  float spec = texture2D(uSpec, vUv).r;
  vec3 h = normalize(uSun + v);
  float nh = max(dot(n, h), 0.0);
  float glint = (pow(nh, 220.0) * 0.35 + pow(nh, 18.0) * 0.06) * spec * (1.0 - cloud);   // subtle ocean sheen
  vec3 lit = texture2D(uDay, vUv).rgb * (max(ndl, 0.0) * 1.3 + 0.025) * (1.0 - cloud * 0.5);
  vec3 night = texture2D(uNight, vUv).rgb * vec3(1.0, 0.78, 0.5) * 2.4 * (1.0 - cloud * 0.85);
  vec3 col = mix(night, lit, day) + glint * vec3(1.0, 0.93, 0.8) * day;
  float fres = pow(1.0 - max(dot(n, v), 0.0), 2.6);
  col += uAtmo * fres * (0.06 + 0.9 * smoothstep(-0.3, 0.6, ndl));
  col += vec3(1.0, 0.42, 0.12) * smoothstep(0.22, 0.0, abs(ndl)) * 0.06 * (1.0 - cloud);
  gl_FragColor = vec4(col, 1.0);
}`;

const CLOUD_FRAG = /* glsl */`
uniform sampler2D uClouds; uniform vec3 uSun; uniform float uCloudShift;
varying vec2 vUv; varying vec3 vN; varying vec3 vW;
void main() {
  vec3 n = normalize(vN);
  vec4 ct = texture2D(uClouds, vUv + vec2(uCloudShift, 0.0));
  float c = ct.r * ct.a;
  float ndl = dot(n, uSun);
  float lit = smoothstep(-0.15, 0.35, ndl);
  vec3 col = mix(vec3(0.015, 0.02, 0.035), vec3(1.05), lit);
  col = mix(col, vec3(1.0, 0.55, 0.3), smoothstep(0.3, 0.0, abs(ndl)) * 0.45 * lit);
  gl_FragColor = vec4(col, c * (0.2 + 0.8 * lit));
}`;

const ATMO_FRAG = /* glsl */`
uniform vec3 uColor, uSun; uniform float uBoost;
varying vec2 vUv; varying vec3 vN; varying vec3 vW;
void main() {
  vec3 n = normalize(vN), v = normalize(cameraPosition - vW);
  float i = pow(clamp(-dot(n, v), 0.0, 1.0), 2.2) * 1.9 * uBoost;
  float s = dot(n, uSun);
  vec3 col = mix(vec3(1.0, 0.5, 0.25), uColor, smoothstep(-0.1, 0.45, s));
  i *= 0.12 + 0.88 * smoothstep(-0.45, 0.35, s);
  gl_FragColor = vec4(col * i, i);
}`;

function radialTexture(stops, size = 256) {
  const c = document.createElement('canvas'); c.width = c.height = size;
  const g = c.getContext('2d'), gr = g.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  stops.forEach(([o, col]) => gr.addColorStop(o, col));
  g.fillStyle = gr; g.fillRect(0, 0, size, size);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
}

export class Globe {
  constructor(renderer, dom) {
    this.scene = new THREE.Scene();
    this.scene.background = radialTexture([[0, '#0b1a36'], [0.55, '#050a18'], [1, '#02040a']], 1024);
    this.camera = new THREE.PerspectiveCamera(42, 1, 0.005, 600);
    this.home = new THREE.Vector3(0, 0.6, 7.6);
    this.camera.position.copy(this.home);
    this.controls = new OrbitControls(this.camera, dom);
    Object.assign(this.controls, { enableDamping: true, dampingFactor: 0.06, enablePan: false,
      minDistance: 3.2, maxDistance: 16, rotateSpeed: 0.5, zoomSpeed: 0.7 });

    this.group = new THREE.Group(); this.scene.add(this.group);
    this.sunLocal = new THREE.Vector3(1, 0, 0);
    this.sunWorld = new THREE.Vector3(1, 0, 0);
    this.accent = new THREE.Color('#7cf0d0'); this.accentTarget = this.accent.clone();
    this.focused = false; this.flight = null; this.scan = 0; this.scanTarget = 0; this.sunClock = 0;

    this._stars(); this._earth(renderer); this._atmosphere(); this._sun(); this._pin(); this._rings();
    this._updateSun();
    // start with the sunlit side mostly facing us, terminator on the right
    const s = subsolarPoint(new Date());
    this.group.rotation.set(0.32, Math.PI / 2 - (s.lon + 180) * D + 0.9, 0);
  }

  _stars() {
    const n = 5000, pos = new Float32Array(n * 3), col = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      const v = new THREE.Vector3().randomDirection().multiplyScalar(80 + Math.random() * 90);
      pos.set([v.x, v.y, v.z], i * 3);
      const c = new THREE.Color().setHSL(0.55 + Math.random() * 0.15, 0.4, 0.6 + Math.random() * 0.4);
      const b = Math.random() < 0.04 ? 2.5 : 1; col.set([c.r * b, c.g * b, c.b * b], i * 3);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    this.scene.add(new THREE.Points(g, new THREE.PointsMaterial({ size: 0.32, vertexColors: true, transparent: true, opacity: 0.9, depthWrite: false })));
  }

  _earth(renderer) {
    const L = new THREE.TextureLoader();
    const aniso = Math.min(8, renderer.capabilities.getMaxAnisotropy());
    const tex = (f, srgb) => { const t = L.load(TEX + f); if (srgb) t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = aniso; return t; };
    const clouds = tex('earth_clouds_2048.png'); clouds.wrapS = THREE.RepeatWrapping;
    this.uniforms = {
      uDay: { value: tex('earth_day_4096.jpg', true) }, uNight: { value: tex('earth_night_2048.png', true) },
      uSpec: { value: tex('earth_specular_2048.jpg') }, uClouds: { value: clouds },
      uSun: { value: this.sunWorld }, uCloudShift: { value: 0 }, uAtmo: { value: new THREE.Color(0x4fb4ff) },
    };
    this.earth = new THREE.Mesh(new THREE.SphereGeometry(R, 160, 160),
      new THREE.ShaderMaterial({ uniforms: this.uniforms, vertexShader: VERT, fragmentShader: EARTH_FRAG }));
    this.cloudShell = new THREE.Mesh(new THREE.SphereGeometry(R * 1.012, 160, 160),
      new THREE.ShaderMaterial({ uniforms: this.uniforms, vertexShader: VERT, fragmentShader: CLOUD_FRAG, transparent: true, depthWrite: false }));
    this.group.add(this.earth, this.cloudShell);
  }

  _atmosphere() {
    this.atmoUniforms = { uColor: { value: new THREE.Color(0x4fb4ff) }, uSun: { value: this.sunWorld }, uBoost: { value: 1 } };
    this.atmo = new THREE.Mesh(new THREE.SphereGeometry(R * 1.2, 128, 128), new THREE.ShaderMaterial({
      uniforms: this.atmoUniforms, vertexShader: VERT, fragmentShader: ATMO_FRAG,
      side: THREE.BackSide, blending: THREE.AdditiveBlending, transparent: true, depthWrite: false,
    }));
    this.scene.add(this.atmo);
  }

  _sun() {
    this.sunGlow = new THREE.Sprite(new THREE.SpriteMaterial({
      map: radialTexture([[0, 'rgba(255,255,250,1)'], [0.08, 'rgba(255,240,210,.9)'], [0.3, 'rgba(255,190,110,.18)'], [1, 'rgba(255,160,80,0)']]),
      color: new THREE.Color(2.2, 2.1, 1.9), blending: THREE.AdditiveBlending, transparent: true, depthWrite: false,
    }));
    this.sunGlow.scale.setScalar(16);
    this.scene.add(this.sunGlow);
  }

  _pin() {
    this.pin = new THREE.Group(); this.pin.visible = false; this.group.add(this.pin);
    this.pinMat = new THREE.MeshBasicMaterial({ color: this.accent.clone().multiplyScalar(2.5) });
    const beam = new THREE.Mesh(new THREE.CylinderGeometry(0.004, 0.012, 0.32, 12, 1, true),
      new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.6, blending: THREE.AdditiveBlending, depthWrite: false }));
    beam.position.y = 0.16;
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.022, 20, 20), this.pinMat); head.position.y = 0.33;
    this.ring = new THREE.Mesh(new THREE.RingGeometry(0.03, 0.04, 64),
      new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, side: THREE.DoubleSide, depthWrite: false, blending: THREE.AdditiveBlending }));
    this.ring.rotation.x = -Math.PI / 2; this.ring.position.y = 0.004;
    this.pinHead = head; this.beam = beam;
    this.pin.add(beam, head, this.ring);
  }

  _rings() {
    this.scanMat = new THREE.MeshBasicMaterial({ color: 0x7cf0d0, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false });
    this.scanA = new THREE.Mesh(new THREE.TorusGeometry(R * 1.3, 0.006, 8, 256), this.scanMat);
    this.scanB = new THREE.Mesh(new THREE.TorusGeometry(R * 1.4, 0.003, 8, 256), this.scanMat);
    this.scene.add(this.scanA, this.scanB);
  }

  _updateSun() {
    const s = subsolarPoint(new Date());
    this.sunLocal.copy(latLonToVec3(s.lat, s.lon, 1)).normalize();
  }

  setScanning(on) { this.scanTarget = on ? 1 : 0; }
  setAccent(hex) { this.accentTarget.set(hex); }

  /** Distance at which the whole globe fits the free space on screen (set by the page layout). */
  setFitDistance(dist) {
    const wasHome = this.camera.position.distanceTo(this.home) < 1e-3;
    this.home.setLength(dist);
    if (wasHome || !this.flight) this.camera.position.setLength(dist);
  }

  /** Turn the planet so the city faces the viewer, gently re-centring the camera. */
  flyTo(lat, lon) {
    const th = (lon + 180) * D;
    const ty = Math.PI / 2 - th, tx = lat * D;
    const cur = this.group.rotation;
    const dy = (((ty - cur.y) % (2 * Math.PI)) + 3 * Math.PI) % (2 * Math.PI) - Math.PI;
    this.pin.position.copy(latLonToVec3(lat, lon, R));
    this.pin.quaternion.setFromUnitVectors(UP, this.pin.position.clone().normalize());
    this.pin.visible = true; this.focused = true; this.controls.enabled = false;
    const dur = 1.6 + Math.min(1.2, Math.abs(dy) / Math.PI);   // farther turns take a little longer
    return new Promise(done => {
      this.flight = { t: 0, dur, fx: cur.x, fy: cur.y, tx, ty: cur.y + dy,
        cam: this.camera.position.clone(), tgt: this.controls.target.clone(), done };
    });
  }

  update(dt, t) {
    this.sunClock -= dt;
    if (this.sunClock <= 0) { this._updateSun(); this.sunClock = 10; }

    const f = this.flight;
    if (f) {
      f.t += dt;
      const e = easeInOut(Math.min(1, f.t / f.dur));
      this.group.rotation.x = f.fx + (f.tx - f.fx) * e;
      this.group.rotation.y = f.fy + (f.ty - f.fy) * e;
      this.camera.position.lerpVectors(f.cam, this.home, e);       // back to the framed view, city in the middle
      this.controls.target.lerpVectors(f.tgt, new THREE.Vector3(), e);
      this.camera.lookAt(this.controls.target);
      if (f.t >= f.dur) { this.flight = null; this.controls.enabled = true; f.done(); }
    } else {
      if (!this.focused) {
        this.group.rotation.y += dt * 0.035;
        this.group.rotation.x += (0.32 - this.group.rotation.x) * Math.min(1, dt * 0.5);
      }
      this.controls.update();
    }

    this.group.updateMatrixWorld();
    this.sunWorld.copy(this.sunLocal).applyQuaternion(this.group.quaternion);
    this.sunGlow.position.copy(this.camera.position).addScaledVector(this.sunWorld, 300);  // "at infinity": hidden whenever Earth is in front
    this.sunGlow.scale.setScalar(60);
    this.uniforms.uCloudShift.value += dt * 0.0012;

    const k = 1 - Math.pow(0.1, dt);
    this.accent.lerp(this.accentTarget, k);
    this.scan += (this.scanTarget - this.scan) * k;
    this.scanMat.color.copy(this.accent);
    this.scanMat.opacity = this.scan * 0.6;
    this.scanA.rotation.set(Math.PI / 2 + Math.sin(t * 0.9) * 0.5, t * 0.8, 0);
    this.scanB.rotation.set(Math.PI / 2 - Math.sin(t * 0.7) * 0.6, -t * 0.6, 0.4);
    this.atmoUniforms.uBoost.value = 1 + this.scan * (0.3 + Math.sin(t * 5) * 0.2);

    if (this.pin.visible) {
      this.pinMat.color.copy(this.accent).multiplyScalar(2.5);
      this.ring.material.color.copy(this.accent).multiplyScalar(2);
      this.beam.material.color.copy(this.accent);
      const ph = (t * 0.7) % 1; this.ring.scale.setScalar(1 + ph * 5); this.ring.material.opacity = 1 - ph;
      this.pinHead.position.y = 0.33 + Math.sin(t * 3) * 0.008;
    }
  }
}
