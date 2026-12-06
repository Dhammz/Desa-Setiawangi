import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

const geojson = {
  type: 'FeatureCollection',
  features: [{
    type: 'Feature',
    properties: { nama_desa: 'Setiawangi', kecamatan: 'Jatiwaras', kabupaten: 'Tasikmalaya' },
    geometry: {
      type: 'Polygon',
      coordinates: [[
        [108.2345, -7.4285], [108.2382, -7.4302], [108.2412, -7.4318],
        [108.2450, -7.4322], [108.2485, -7.4335], [108.2525, -7.4330],
        [108.2562, -7.4322], [108.2588, -7.4348], [108.2602, -7.4310],
        [108.2605, -7.4272], [108.2625, -7.4282], [108.2642, -7.4270],
        [108.2645, -7.4315], [108.2630, -7.4345], [108.2598, -7.4368],
        [108.2585, -7.4402], [108.2578, -7.4438], [108.2562, -7.4465],
        [108.2568, -7.4492], [108.2552, -7.4525], [108.2585, -7.4558],
        [108.2572, -7.4568], [108.2550, -7.4548], [108.2535, -7.4565],
        [108.2520, -7.4550], [108.2505, -7.4542], [108.2495, -7.4520],
        [108.2475, -7.4525], [108.2455, -7.4535], [108.2442, -7.4518],
        [108.2412, -7.4532], [108.2410, -7.4495], [108.2395, -7.4465],
        [108.2398, -7.4425], [108.2382, -7.4395], [108.2368, -7.4362],
        [108.2362, -7.4325], [108.2345, -7.4285]
      ]]
    }
  }]
};

const canvas = document.querySelector('#hero-map-canvas');
const stage = document.querySelector('#hero-map-stage');
const tooltip = document.querySelector('#hero-map-tooltip');
if (canvas && stage && tooltip && geojson.features[0].geometry.type === 'Polygon') {
  const ring = geojson.features[0].geometry.coordinates[0];
  const longitudes = ring.map(([longitude]) => longitude);
  const latitudes = ring.map(([, latitude]) => latitude);
  const bounds = {
    west: Math.min(...longitudes), east: Math.max(...longitudes),
    south: Math.min(...latitudes), north: Math.max(...latitudes)
  };
  const midLatitude = (bounds.south + bounds.north) / 2;
  const mapAspect = ((bounds.east - bounds.west) * Math.cos(THREE.MathUtils.degToRad(midLatitude))) / (bounds.north - bounds.south);
  const toLocal = (longitude, latitude) => ({
    x: ((longitude - bounds.west) / (bounds.east - bounds.west)) * mapAspect - mapAspect / 2,
    y: (latitude - bounds.south) / (bounds.north - bounds.south) - 0.5
  });

  const shape = new THREE.Shape();
  ring.slice(0, -1).forEach(([longitude, latitude], index) => {
    const point = toLocal(longitude, latitude);
    if (index === 0) shape.moveTo(point.x, point.y);
    else shape.lineTo(point.x, point.y);
  });
  shape.closePath();

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(32, 1, 0.1, 60);
  let renderer;
  try {
    renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true, powerPreference: 'high-performance' });
  } catch {
    canvas.hidden = true;
    document.querySelector('#hero-map-fallback')?.removeAttribute('hidden');
  }
  if (renderer) {
  renderer.setClearColor(0x000000, 0);
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.12;

  scene.add(new THREE.HemisphereLight(0xf4f6e7, 0x31422d, 2.1));
  const keyLight = new THREE.DirectionalLight(0xfff0cc, 3.6);
  keyLight.position.set(-2.5, 5, 3.2);
  scene.add(keyLight);
  const fillLight = new THREE.DirectionalLight(0x8cbb99, 1.8);
  fillLight.position.set(3.4, 2.2, -2.8);
  scene.add(fillLight);

  const model = new THREE.Group();
  model.scale.setScalar(2.4);
  model.position.set(0, 0.27, 0);
  scene.add(model);

  const mapDepth = 0.14;
  const mapBaseDepth = 0.055;
  const baseGeometry = new THREE.ExtrudeGeometry(shape, { depth: mapBaseDepth, steps: 1, bevelEnabled: false });
  baseGeometry.scale(1.035, 1.035, 1);
  baseGeometry.rotateX(-Math.PI / 2);
  const base = new THREE.Mesh(baseGeometry, new THREE.MeshStandardMaterial({ color: 0xb18b55, metalness: 0.72, roughness: 0.38 }));
  base.position.y = 0.012;
  base.castShadow = true;
  base.receiveShadow = true;
  model.add(base);

  const sideGeometry = new THREE.ExtrudeGeometry(shape, { depth: mapDepth, steps: 1, bevelEnabled: false });
  sideGeometry.rotateX(-Math.PI / 2);
  const terrain = new THREE.Mesh(sideGeometry, new THREE.MeshStandardMaterial({ color: 0x173b2b, metalness: 0.34, roughness: 0.42 }));
  terrain.position.y = mapBaseDepth;
  terrain.castShadow = true;
  terrain.receiveShadow = true;
  model.add(terrain);

  const textureCanvas = document.createElement('canvas');
  textureCanvas.width = 768;
  textureCanvas.height = Math.round(768 / mapAspect);
  const textureContext = textureCanvas.getContext('2d');
  textureContext.fillStyle = '#a9b49a';
  textureContext.fillRect(0, 0, textureCanvas.width, textureCanvas.height);
  const mapTexture = new THREE.CanvasTexture(textureCanvas);
  mapTexture.colorSpace = THREE.SRGBColorSpace;
  mapTexture.anisotropy = Math.min(renderer.capabilities.getMaxAnisotropy(), 8);

  const topGeometry = new THREE.ShapeGeometry(shape, 2);
  const topUvs = topGeometry.getAttribute('uv');
  for (let index = 0; index < topUvs.count; index += 1) {
    topUvs.setXY(index, (topUvs.getX(index) + mapAspect / 2) / mapAspect, topUvs.getY(index) + 0.5);
  }
  topUvs.needsUpdate = true;
  topGeometry.rotateX(-Math.PI / 2);
  const surface = new THREE.Mesh(topGeometry, new THREE.MeshStandardMaterial({ map: mapTexture, roughness: 0.94, metalness: 0.02, side: THREE.DoubleSide }));
  surface.position.y = mapBaseDepth + mapDepth + 0.002;
  surface.receiveShadow = true;
  model.add(surface);

  const outlinePoints = ring.slice(0, -1).map(([longitude, latitude]) => {
    const point = toLocal(longitude, latitude);
    return new THREE.Vector3(point.x, mapBaseDepth + mapDepth + 0.018, -point.y);
  });
  const outline = new THREE.LineLoop(
    new THREE.BufferGeometry().setFromPoints(outlinePoints),
    new THREE.LineBasicMaterial({ color: 0xffd98b, transparent: true, opacity: 0.98 })
  );
  model.add(outline);
  const glowOutline = new THREE.LineLoop(
    new THREE.BufferGeometry().setFromPoints(outlinePoints.map((point) => point.clone().setY(point.y + 0.01))),
    new THREE.LineBasicMaterial({ color: 0xf2a856, transparent: true, opacity: 0.24 })
  );
  glowOutline.scale.set(1.012, 1, 1.012);
  model.add(glowOutline);

  const locations = [
    { name: 'Pusat Pemukiman', latitude: -7.4508, longitude: 108.2525, color: 0xffe6a6 },
    { name: 'Curug Tonjong', latitude: -7.4318, longitude: 108.2412, color: 0xc1e5b7 }
  ];
  const pinHitTargets = [];
  const pinGroups = [];
  const surfaceHeight = mapBaseDepth + mapDepth + 0.025;
  locations.forEach((location, index) => {
    const point = toLocal(location.longitude, location.latitude);
    const pin = new THREE.Group();
    pin.position.set(point.x, surfaceHeight, -point.y);
    pin.userData.location = location.name;

    const stem = new THREE.Mesh(
      new THREE.CylinderGeometry(0.012, 0.018, 0.13, 10),
      new THREE.MeshStandardMaterial({ color: 0xffd284, metalness: 0.5, roughness: 0.3 })
    );
    stem.position.y = 0.09;
    stem.userData.location = location.name;
    pin.add(stem);
    pinHitTargets.push(stem);

    const head = new THREE.Mesh(
      new THREE.SphereGeometry(0.055, 18, 14),
      new THREE.MeshStandardMaterial({ color: location.color, emissive: location.color, emissiveIntensity: 0.52, roughness: 0.3 })
    );
    head.position.y = 0.17;
    head.userData.location = location.name;
    pin.add(head);
    pinHitTargets.push(head);

    const halo = new THREE.Mesh(
      new THREE.TorusGeometry(index === 0 ? 0.105 : 0.09, 0.009, 5, 28),
      new THREE.MeshBasicMaterial({ color: location.color, transparent: true, opacity: 0.9 })
    );
    halo.rotation.x = Math.PI / 2;
    halo.position.y = 0.025;
    halo.userData.location = location.name;
    pin.add(halo);
    pinHitTargets.push(halo);
    model.add(pin);
    pinGroups.push(pin);
  });

  const controls = new OrbitControls(camera, canvas);
  controls.target.set(0, 0.45, 0);
  controls.enableDamping = true;
  controls.dampingFactor = 0.055;
  controls.enablePan = false;
  controls.minDistance = 3.3;
  controls.maxDistance = 7.5;
  controls.minPolarAngle = 0.18;
  controls.maxPolarAngle = 1.38;
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  controls.autoRotate = !reduceMotion;
  controls.autoRotateSpeed = 0.45;
  camera.position.set(0.15, 3.15, 4.4);
  controls.update();

  const raycaster = new THREE.Raycaster();
  const pointer = new THREE.Vector2();
  let pinnedLocation = '';
  let hoveredLocation = '';
  const setTooltip = (name) => {
    tooltip.textContent = name;
    tooltip.hidden = !name;
  };
  const locationAt = (event) => {
    const rect = canvas.getBoundingClientRect();
    pointer.set(((event.clientX - rect.left) / rect.width) * 2 - 1, -((event.clientY - rect.top) / rect.height) * 2 + 1);
    raycaster.setFromCamera(pointer, camera);
    const hit = raycaster.intersectObjects(pinHitTargets, false)[0];
    return hit?.object.userData.location || '';
  };

  canvas.addEventListener('pointermove', (event) => {
    hoveredLocation = locationAt(event);
    canvas.classList.toggle('is-hotspot', Boolean(hoveredLocation));
    setTooltip(hoveredLocation || pinnedLocation);
  });
  canvas.addEventListener('pointerleave', () => {
    hoveredLocation = '';
    canvas.classList.remove('is-hotspot');
    setTooltip(pinnedLocation);
  });
  canvas.addEventListener('click', (event) => {
    const location = locationAt(event);
    pinnedLocation = pinnedLocation === location ? '' : location;
    setTooltip(location || hoveredLocation);
  });
  canvas.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      pinnedLocation = '';
      setTooltip('');
    }
  });

  const resize = new ResizeObserver(() => {
    const width = Math.max(stage.clientWidth, 1);
    const height = Math.max(stage.clientHeight, 1);
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    render();
  });
  resize.observe(stage);

  const render = () => renderer.render(scene, camera);
  controls.addEventListener('change', render);
  const animate = (time = 0) => {
    model.position.y = 0.27 + Math.sin(time * 0.00085) * 0.055;
    model.rotation.y = Math.sin(time * 0.00028) * 0.09;
    pinGroups.forEach((pin, index) => {
      pin.rotation.y = time * 0.0007 * (index ? -1 : 1);
      pin.position.y = surfaceHeight + Math.sin(time * 0.002 + index * 1.6) * 0.012;
    });
    controls.update();
    render();
  };
  renderer.setAnimationLoop(reduceMotion ? null : animate);
  if (reduceMotion) render();

  const tileZoom = 15;
  const tileSources = [
    document.querySelector('meta[name="map-imagery-tiles"]')?.content || 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
    document.querySelector('meta[name="map-road-tiles"]')?.content || 'https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Transportation/MapServer/tile/{z}/{y}/{x}',
    document.querySelector('meta[name="map-label-tiles"]')?.content || 'https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}'
  ];
  const tileCount = 2 ** tileZoom;
  const tilePoint = (longitude, latitude) => {
    const latitudeRadians = THREE.MathUtils.degToRad(latitude);
    return {
      x: ((longitude + 180) / 360) * tileCount,
      y: ((1 - Math.asinh(Math.tan(latitudeRadians)) / Math.PI) / 2) * tileCount
    };
  };
  const northwest = tilePoint(bounds.west, bounds.north);
  const southeast = tilePoint(bounds.east, bounds.south);
  const tileMinX = Math.floor(northwest.x);
  const tileMaxX = Math.floor(southeast.x);
  const tileMinY = Math.floor(northwest.y);
  const tileMaxY = Math.floor(southeast.y);
  const tileSize = 256;
  const loadTileLayer = async (tileUrlTemplate) => {
    const mosaic = document.createElement('canvas');
    mosaic.width = (tileMaxX - tileMinX + 1) * tileSize;
    mosaic.height = (tileMaxY - tileMinY + 1) * tileSize;
    const mosaicContext = mosaic.getContext('2d');
    const tiles = [];
    for (let tileX = tileMinX; tileX <= tileMaxX; tileX += 1) {
      for (let tileY = tileMinY; tileY <= tileMaxY; tileY += 1) {
        tiles.push(new Promise((resolve) => {
          const image = new Image();
          image.crossOrigin = 'anonymous';
          image.referrerPolicy = 'strict-origin-when-cross-origin';
          image.onload = () => {
            mosaicContext.drawImage(image, (tileX - tileMinX) * tileSize, (tileY - tileMinY) * tileSize, tileSize, tileSize);
            resolve(true);
          };
          image.onerror = () => resolve(false);
          image.src = tileUrlTemplate
            .replace('{z}', String(tileZoom))
            .replace('{x}', String(tileX))
            .replace('{y}', String(tileY));
        }));
      }
    }
    const loaded = await Promise.all(tiles);
    if (!loaded.some(Boolean)) return null;
    const cropped = document.createElement('canvas');
    cropped.width = textureCanvas.width;
    cropped.height = textureCanvas.height;
    const croppedContext = cropped.getContext('2d');
    const sourceX = (northwest.x - tileMinX) * tileSize;
    const sourceY = (northwest.y - tileMinY) * tileSize;
    const sourceWidth = (southeast.x - northwest.x) * tileSize;
    const sourceHeight = (southeast.y - northwest.y) * tileSize;
    croppedContext.drawImage(mosaic, sourceX, sourceY, sourceWidth, sourceHeight, 0, 0, cropped.width, cropped.height);
    return cropped;
  };

  Promise.all(tileSources.map(loadTileLayer)).then(([imagery, roads, labels]) => {
    if (!imagery) return;
    textureContext.clearRect(0, 0, textureCanvas.width, textureCanvas.height);
    textureContext.drawImage(imagery, 0, 0);
    if (roads) {
      textureContext.globalAlpha = 0.9;
      textureContext.drawImage(roads, 0, 0);
    }
    if (labels) {
      textureContext.globalAlpha = 0.92;
      textureContext.drawImage(labels, 0, 0);
    }
    textureContext.globalAlpha = 1;
    mapTexture.needsUpdate = true;
    render();
  });
  }
}
