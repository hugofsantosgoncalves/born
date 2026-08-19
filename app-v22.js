(() => {
  'use strict';

  const BATTERY_KWH = 58;
  const ROUTER = 'https://router.project-osrm.org/route/v1/driving/';
  const APP_VERSION = '22.0.0-rota-completa';
  const STORAGE_KEY = 'borntrip-final-settings-v22';

  const points = {
    aboboda: { name: 'Abóboda', lat: 38.72663, lon: -9.33198, type: 'home' },
    cacem: { name: 'Cacém · paragem (IC19)', lat: 38.76778, lon: -9.29944, type: 'stop' },
    aljustrelNS: { name: 'Aljustrel A2 · Lisboa→Algarve', lat: 37.92501, lon: -8.24306, type: 'charger', provider: 'Galp HPC', app: 'miio' },
    aljustrelSN: { name: 'Aljustrel A2 · Algarve→Lisboa', lat: 37.923307, lon: -8.242138, type: 'charger', provider: 'Galp HPC', app: 'miio' },
    almodovarNS: { name: 'Almodôvar A2 · Lisboa→Algarve', lat: 37.53595, lon: -8.18175, type: 'charger', provider: 'IONITY · 6 CCS', app: 'miio' },
    almodovarSN: { name: 'Almodôvar A2 · Algarve→Lisboa', lat: 37.536329, lon: -8.182924, type: 'charger', provider: 'IONITY · 6 CCS', app: 'miio' },
    castro: { name: 'Castro Marim', lat: 37.21667, lon: -7.45, type: 'charger', provider: 'Rede pública', app: 'miio' },
    puerto: { name: 'Puerto Isla Canela', lat: 37.18694, lon: -7.34028, type: 'charger', provider: 'Endesa · 3 postos até 50 kW', app: 'endesa' },
    melia: { name: 'Meliá Isla Canela', lat: 37.1862, lon: -7.3360, type: 'hotel' }
  };

  const tripDefs = {
    ida: {
      label: 'Abóboda → Cacém → Isla Canela',
      start: points.aboboda,
      end: points.melia,
      // O Cacém é a única passagem rodoviária obrigatória. A partir daí o router
      // escolhe o percurso mais rápido; os carregadores só entram se a energia exigir.
      via: [points.cacem],
      stopKeys: ['cacem'],
      fallbackKm: 345,
      fallbackLine: [points.aboboda, points.cacem, points.aljustrelNS, points.almodovarNS, points.castro, points.melia],
      chargerKeys: ['aljustrelNS', 'almodovarNS', 'castro', 'puerto']
    },
    volta: {
      label: 'Isla Canela → Abóboda',
      start: points.melia,
      end: points.aboboda,
      via: [],
      stopKeys: [],
      fallbackKm: 330,
      fallbackLine: [points.melia, points.puerto, points.castro, points.almodovarSN, points.aljustrelSN, points.aboboda],
      chargerKeys: ['puerto', 'castro', 'almodovarSN', 'aljustrelSN']
    }
  };

  const state = {
    trip: 'ida',
    routeCoords: [],
    routeCumKm: [],
    routeKm: 330,
    routeDurationSec: null,
    routeLive: false,
    current: null,
    gpsWatchId: null,
    anchorProgressKm: 0,
    anchorBattery: 100,
    manualUnavailable: new Set(),
    map: null,
    routeLayer: null,
    userMarker: null,
    pointMarkers: new Map(),
    lastGpsAccuracy: null,
    nextCharge: null,
    navigationActive: false,
    voiceEnabled: true,
    navTargetKey: null,
    navRouteCoords: [],
    navRouteCumKm: [],
    navRouteKm: 0,
    navRouteDurationSec: null,
    navSteps: [],
    navLastFetchAt: 0,
    navLastFrom: null,
    navLoading: false,
    navRequestToken: 0,
    spokenStepKey: null,
    turnMarker: null,
    navRouteLayer: null,
    mapFollow: false,
    lastHeading: null,
    lastSpeed: null,
    displayPosition: null,
    snappedToRoad: false,
    mapFullscreen: false,
    lastFollowAt: 0,
    cameraBearing: 0,
    previousGpsRaw: null,
    gpsHeartbeatId: null,
    lastGpsFixAt: 0,
    lastGpsTimestamp: 0,
    gpsFixCount: 0,
    motionRafId: null,
    lastMotionFrameAt: 0,
    derivedSpeed: 0,
    wakeLock: null,
    gpsStarting: false,
    gpsLastRawText: '',
    gpsLastMoveMeters: 0,
    gpsStaleTimerId: null,
    autoNavStarted: false,
    lastRerouteAt: 0,
    offRouteThresholdKm: 0.07,
    rerouteCooldownMs: 5000,
    viewMode: 'road',
    routeConnectorLayer: null,
    routeCasingLayer: null,
    rejoinDistanceKm: 0,
    routeRoadMarkers: [],
    overlayRafId: null,
    cacemDone: false
  };

  const $ = (id) => document.getElementById(id);
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const rad = (d) => d * Math.PI / 180;

  function haversine(a, b) {
    const R = 6371;
    const dLat = rad(b.lat - a.lat);
    const dLon = rad(b.lon - a.lon);
    const s = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(s));
  }

  function bearingBetween(a, b) {
    if (!a || !b) return null;
    const dLon = rad(b.lon - a.lon);
    const y = Math.sin(dLon) * Math.cos(rad(b.lat));
    const x = Math.cos(rad(a.lat)) * Math.sin(rad(b.lat)) - Math.sin(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.cos(dLon);
    const deg = (Math.atan2(y, x) * 180 / Math.PI + 360) % 360;
    return Number.isFinite(deg) ? deg : null;
  }

  function smoothBearing(current, target, alpha = 0.34) {
    if (!Number.isFinite(target)) return Number.isFinite(current) ? current : 0;
    if (!Number.isFinite(current)) return target;
    const diff = ((target - current + 540) % 360) - 180;
    return (current + diff * alpha + 360) % 360;
  }

  function setGpsLiveHud(stateName, detail = '', tone = 'warn') {
    const hud = $('gpsLiveHud');
    if (!hud) return;
    hud.className = `gps-live-hud ${tone}`;
    const strong = hud.querySelector('strong');
    if (strong) strong.textContent = stateName;
    const span = $('gpsLiveDetail');
    if (span) span.textContent = detail;
  }

  function clearGpsStaleTimer() {
    if (state.gpsStaleTimerId != null) clearInterval(state.gpsStaleTimerId);
    state.gpsStaleTimerId = null;
  }

  function startGpsStaleMonitor() {
    clearGpsStaleTimer();
    state.gpsStaleTimerId = setInterval(() => {
      if (state.gpsWatchId == null && !state.gpsStarting) return;
      const age = state.lastGpsFixAt ? Math.round((Date.now() - state.lastGpsFixAt) / 1000) : null;
      if (!state.lastGpsFixAt) {
        setGpsLiveHud('GPS: À ESPERA DE POSIÇÃO', 'Ainda não chegou nenhum fix real do iPhone.', 'warn');
      } else if (age > 10) {
        setGpsLiveHud('GPS: SEM ATUALIZAÇÃO', `Último fix há ${age}s. Verifique Localização precisa no iPhone.`, 'danger');
      }
    }, 1500);
  }

  function getConsumption() { return clamp(Number($('consumption').value) || 20.5, 12, 35); }
  function getReserve() { return clamp(Number($('reserve').value) || 15, 5, 40); }
  function getTarget() { return clamp(Number($('chargeTarget').value) || 90, 50, 100); }
  function percentForKm(km) { return km * getConsumption() / BATTERY_KWH; }
  function batteryAtProgress(progressKm) {
    const delta = Math.max(0, progressKm - state.anchorProgressKm);
    return clamp(state.anchorBattery - percentForKm(delta), 0, 100);
  }
  function formatKm(km) {
    if (!Number.isFinite(km)) return '—';
    return km < 10 ? `${km.toFixed(1)} km` : `${Math.round(km)} km`;
  }
  function formatDuration(sec) {
    if (!Number.isFinite(sec) || sec < 0) return '—';
    const m = Math.max(0, Math.round(sec / 60));
    const h = Math.floor(m / 60);
    const mm = m % 60;
    return h ? `${h} h ${String(mm).padStart(2, '0')} min` : `${m} min`;
  }

  function loadSettings() {
    try {
      const s = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
      if (s.consumption) $('consumption').value = s.consumption;
      if (s.reserve) $('reserve').value = s.reserve;
      if (s.target) $('chargeTarget').value = s.target;
      if (s.startBattery) $('startBattery').value = s.startBattery;
      if (s.trip === 'volta') state.trip = 'volta';
      state.cacemDone = !!s.cacemDone;
    } catch (_) {}
  }

  function saveSettings() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({
        consumption: getConsumption(),
        reserve: getReserve(),
        target: getTarget(),
        startBattery: clamp(Number($('startBattery').value) || 100, 1, 100),
        trip: state.trip,
        cacemDone: !!state.cacemDone
      }));
    } catch (_) {}
  }

  function markerElement(symbol, cls = '') {
    const el = document.createElement('div');
    el.className = `map-pin ${cls}`.trim();
    el.textContent = symbol;
    return el;
  }

  function makeMarker(point, symbol, cls = '', popupHtml = '') {
    if (!window.maplibregl || !state.map) return null;
    const el = markerElement(symbol, cls);
    const marker = new maplibregl.Marker({ element: el, anchor: 'center', rotationAlignment: 'viewport', pitchAlignment: 'viewport' })
      .setLngLat([point.lon, point.lat]);
    if (popupHtml) marker.setPopup(new maplibregl.Popup({ offset: 22 }).setHTML(popupHtml));
    marker.addTo(state.map);
    marker._btElement = el;
    return marker;
  }

  function lineFeature(coords) {
    return {
      type: 'Feature',
      geometry: { type: 'LineString', coordinates: coords.map(p => [p.lon, p.lat]) },
      properties: {}
    };
  }

  function routeOverlaySlice() {
    // Estrada: perna ativa (Cacém/carregador/destino).
    // Trajeto: viagem completa restante até ao destino final.
    const coords = state.viewMode === 'route'
      ? remainingJourneyCoords()
      : state.navRouteCoords;
    if (!coords?.length) return { route: [], connector: [] };
    const pos = state.current || coords[0];
    const pr = projectPositionOnRoute(coords, pos);
    if (!pr) return { route: coords.slice(0, 80), connector: [] };

    const speed = Number.isFinite(state.lastSpeed) ? state.lastSpeed : 0;
    const aheadKm = state.viewMode === 'route' ? 500 : (speed >= 20 ? 12 : speed >= 8 ? 8 : 5);
    const route = [pr.pos];
    let travelled = 0;
    let prev = pr.pos;
    for (let i = Math.max(0, pr.idx + 1); i < coords.length; i++) {
      const cur = coords[i];
      const seg = haversine(prev, cur);
      travelled += seg;
      route.push(cur);
      prev = cur;
      if (travelled >= aheadKm) break;
    }
    const connector = state.current && pr.distanceKm > 0.006 ? [state.current, pr.pos] : [];
    return { route, connector };
  }

  function svgPathForGeoPoints(points) {
    if (!state.map || !points?.length) return '';
    const projected = [];
    for (const p of points) {
      if (!Number.isFinite(p?.lon) || !Number.isFinite(p?.lat)) continue;
      const q = state.map.project([p.lon, p.lat]);
      if (!q || !Number.isFinite(q.x) || !Number.isFinite(q.y)) continue;
      projected.push(q);
    }
    if (projected.length < 2) return '';
    return projected.map((q, i) => `${i ? 'L' : 'M'} ${q.x.toFixed(1)} ${q.y.toFixed(1)}`).join(' ');
  }

  function updateNavigationRouteOverlay() {
    const svg = $('navRouteOverlay');
    const main = $('navRouteOverlayMain');
    const casing = $('navRouteOverlayCasing');
    const connector = $('navRouteOverlayConnector');
    const viewport = document.querySelector('.map-viewport');
    const hasOverlayRoute = state.viewMode === 'route' ? state.routeCoords.length : state.navRouteCoords.length;
    if (!svg || !main || !casing || !connector || !viewport || !state.map || !state.navigationActive || !hasOverlayRoute) {
      svg?.classList.add('hidden');
      return;
    }

    const w = Math.max(1, viewport.clientWidth);
    const h = Math.max(1, viewport.clientHeight);
    svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
    const slice = routeOverlaySlice();
    const routeD = svgPathForGeoPoints(slice.route);
    const connectorD = svgPathForGeoPoints(slice.connector);
    if (!routeD) {
      svg.classList.add('hidden');
      return;
    }
    casing.setAttribute('d', routeD);
    main.setAttribute('d', routeD);
    connector.setAttribute('d', connectorD || '');
    svg.classList.remove('hidden');
  }

  function scheduleNavigationRouteOverlay() {
    if (state.overlayRafId != null) return;
    state.overlayRafId = requestAnimationFrame(() => {
      state.overlayRafId = null;
      updateNavigationRouteOverlay();
    });
  }

  function makeLineLayer(id, coords, color, width, opacity) {
    if (!state.map || !coords?.length || !state.map.isStyleLoaded()) return null;
    const sourceId = `${id}-source`;
    if (state.map.getLayer(id)) state.map.removeLayer(id);
    if (state.map.getSource(sourceId)) state.map.removeSource(sourceId);
    state.map.addSource(sourceId, { type: 'geojson', data: lineFeature(coords) });
    state.map.addLayer({
      id,
      type: 'line',
      source: sourceId,
      layout: { 'line-join': 'round', 'line-cap': 'round' },
      paint: { 'line-color': color, 'line-width': width, 'line-opacity': opacity }
    });
    return {
      remove() {
        if (!state.map) return;
        try { if (state.map.getLayer(id)) state.map.removeLayer(id); } catch (_) {}
        try { if (state.map.getSource(sourceId)) state.map.removeSource(sourceId); } catch (_) {}
      }
    };
  }

  function initMap() {
    if (!window.maplibregl) {
      $('map').classList.add('hidden');
      $('mapFallback').classList.remove('hidden');
      return;
    }
    state.map = new maplibregl.Map({
      container: 'map',
      style: {
        version: 8,
        sources: {
          osm: {
            type: 'raster',
            tiles: ['https://tile.openstreetmap.org/{z}/{x}/{y}.png'],
            tileSize: 256,
            minzoom: 0,
            maxzoom: 19,
            attribution: '© OpenStreetMap contributors'
          }
        },
        layers: [{ id: 'osm', type: 'raster', source: 'osm' }]
      },
      center: [-8.3, 38.0],
      zoom: 7,
      bearing: 0,
      pitch: 0,
      maxZoom: 19,
      attributionControl: true
    });
    state.map.addControl(new maplibregl.NavigationControl({ showCompass: true, showZoom: true, visualizePitch: true }), 'top-left');
    state.map.on('load', () => {
      renderPointMarkers();
      if (state.routeCoords.length) drawRoute();
      if (state.navigationActive && state.navRouteCoords.length) drawGuidanceRoute();
    });
    state.map.on('render', scheduleNavigationRouteOverlay);
    state.map.on('resize', scheduleNavigationRouteOverlay);
    state.map.on('dragstart', () => {
      if (state.current && !state.navigationActive) {
        state.mapFollow = false;
        if ($('btnCenter')) $('btnCenter').textContent = '🎯 Retomar navegação';
      }
    });
  }

  function liveMapZoom() {
    // MODO ESTRADA: mostra apenas a zona imediata onde o carro circula.
    // Em vez de enquadrar a viagem inteira, aproxima ao nível de rua.
    const speed = Number.isFinite(state.lastSpeed) ? state.lastSpeed : 0;
    if (speed >= 22) return 16.85;  // autoestrada
    if (speed >= 10) return 17.25;  // estrada rápida
    if (speed >= 3) return 17.70;   // urbano
    return 18.00;                   // parado / baixa velocidade
  }

  function pointAheadOnRoute(coords, idx, distanceKm) {
    if (!coords?.length) return null;
    let travelled = 0;
    let prev = coords[Math.max(0, Math.min(coords.length - 1, idx))];
    for (let i = idx + 1; i < coords.length; i++) {
      const cur = coords[i];
      travelled += haversine(prev, cur);
      if (travelled >= distanceKm) return cur;
      prev = cur;
    }
    return coords[coords.length - 1];
  }

  function roadViewCenter(snapped) {
    const coords = routeForRoadSnap();
    if (!coords?.length || !snapped) return snapped?.pos || state.current;
    const speed = Number.isFinite(state.lastSpeed) ? state.lastSpeed : 0;
    // Centro ligeiramente à frente do carro: o utilizador vê mais estrada pela frente, como num navegador.
    const aheadKm = speed >= 22 ? 0.18 : speed >= 10 ? 0.13 : speed >= 3 ? 0.08 : 0.04;
    return pointAheadFromProjection(coords, snapped.pos, snapped.idx || 0, aheadKm) || snapped.pos;
  }

  function currentRoadLabel() {
    if (!state.navSteps?.length || !state.navRouteCoords?.length) return 'Estrada atual';
    const pos = state.current || state.navRouteCoords[0];
    const progress = navProgressFor(pos);
    let current = state.navSteps[0];
    for (const step of state.navSteps) {
      if (step.progressKm <= progress + 0.03) current = step;
      else break;
    }
    return current?.name || current?.ref || 'Estrada atual';
  }

  function updateRoadHud() {
    const hud = $('roadHud');
    const name = $('roadHudName');
    if (!hud || !name) return;
    const active = (state.gpsWatchId != null || state.navigationActive) && state.viewMode === 'road' && !state.navigationActive;
    hud.classList.toggle('hidden', !active);
    name.textContent = currentRoadLabel();
    updateDriveHud();
  }

  function routeForRoadSnap() {
    if (state.navigationActive && state.navRouteCoords.length) return state.navRouteCoords;
    return state.routeCoords;
  }

  function snapPositionToRoad(pos, accuracyMeters = null) {
    const coords = routeForRoadSnap();
    if (!pos || !coords?.length) return { pos, snapped: false, distanceKm: Infinity, idx: 0, t: 0 };
    const projected = projectPositionOnRoute(coords, pos);
    const accuracyKm = Number.isFinite(accuracyMeters) ? accuracyMeters / 1000 : 0.04;
    const toleranceKm = clamp(Math.max(0.10, accuracyKm * 2.5), 0.10, 0.60);
    if (projected.distanceKm <= toleranceKm) return { ...projected, snapped: true };
    return { pos: { ...pos }, snapped: false, distanceKm: projected.distanceKm, idx: projected.idx, t: projected.t };
  }

  function projectPointToSegment(pos, a, b) {
    const lat0 = rad((pos.lat + a.lat + b.lat) / 3);
    const kx = 111.320 * Math.cos(lat0);
    const ky = 110.574;
    const px = pos.lon * kx, py = pos.lat * ky;
    const ax = a.lon * kx, ay = a.lat * ky;
    const bx = b.lon * kx, by = b.lat * ky;
    const dx = bx - ax, dy = by - ay;
    const denom = dx * dx + dy * dy;
    const t = denom > 0 ? clamp(((px - ax) * dx + (py - ay) * dy) / denom, 0, 1) : 0;
    const x = ax + t * dx, y = ay + t * dy;
    const projected = { lat: y / ky, lon: x / kx };
    return { pos: projected, t, distanceKm: haversine(pos, projected) };
  }

  function projectPositionOnRoute(coords, pos) {
    if (!coords?.length || !pos) return { pos, idx: 0, t: 0, distanceKm: Infinity };
    if (coords.length === 1) return { pos: coords[0], idx: 0, t: 0, distanceKm: haversine(pos, coords[0]) };
    const near = nearestIndexIn(coords, pos);
    const lo = Math.max(0, near - 24);
    const hi = Math.min(coords.length - 2, near + 24);
    let best = null;
    for (let i = lo; i <= hi; i++) {
      const pr = projectPointToSegment(pos, coords[i], coords[i + 1]);
      if (!best || pr.distanceKm < best.distanceKm) best = { ...pr, idx: i };
    }
    return best || { pos, idx: near, t: 0, distanceKm: Infinity };
  }

  function pointAheadFromProjection(coords, projected, idx, distanceKm) {
    if (!coords?.length || !projected) return projected;
    let travelled = 0;
    let prev = projected;
    for (let i = Math.max(0, idx + 1); i < coords.length; i++) {
      const cur = coords[i];
      const seg = haversine(prev, cur);
      if (travelled + seg >= distanceKm && seg > 0) {
        const f = (distanceKm - travelled) / seg;
        return { lat: prev.lat + (cur.lat - prev.lat) * f, lon: prev.lon + (cur.lon - prev.lon) * f };
      }
      travelled += seg;
      prev = cur;
    }
    return coords[coords.length - 1];
  }

  function routeHeadingAt(coords, idx) {
    if (!coords?.length) return null;
    const a = coords[Math.max(0, Math.min(coords.length - 1, idx))];
    const b = coords[Math.max(0, Math.min(coords.length - 1, idx + 8))];
    if (!a || !b || (a.lat === b.lat && a.lon === b.lon)) return null;
    const y = Math.sin(rad(b.lon - a.lon)) * Math.cos(rad(b.lat));
    const x = Math.cos(rad(a.lat)) * Math.sin(rad(b.lat)) - Math.sin(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.cos(rad(b.lon - a.lon));
    return (Math.atan2(y, x) * 180 / Math.PI + 360) % 360;
  }

  function followCurrentPosition(animate = true, positionOverride = null) {
    const sourcePosition = positionOverride || state.current;
    if (!state.map || !sourcePosition) return;
    if (state.viewMode === 'route') {
      updateRouteConnector();
      return;
    }
    state.mapFollow = true;

    // IMPORTANTE: a câmara usa a coordenada GPS real. A projeção na rota serve
    // apenas para cálculos e para obter um rumo de recurso quando o GPS não o fornece.
    state.displayPosition = { ...sourcePosition };
    const coords = routeForRoadSnap();
    const projected = coords?.length ? projectPositionOnRoute(coords, sourcePosition) : null;
    state.snappedToRoad = !!(projected && projected.distanceKm <= 0.03);

    const routeHeading = projected && projected.distanceKm < 0.20 ? routeHeadingAt(coords, projected.idx) : null;
    const gpsHeading = Number.isFinite(state.lastHeading) ? state.lastHeading : null;
    const speed = Number.isFinite(state.lastSpeed) ? state.lastSpeed : 0;
    // A baixa velocidade o rumo do GPS é instável. Num navegador interessa sobretudo
    // manter a estrada calculada a subir no ecrã, por isso damos prioridade ao rumo da rota.
    const preferRouteHeading = state.navigationActive && Number.isFinite(routeHeading) && speed < 5;
    const targetBearing = preferRouteHeading ? routeHeading : (Number.isFinite(gpsHeading) ? gpsHeading : routeHeading);
    state.cameraBearing = smoothBearing(state.cameraBearing, targetBearing, animate ? 0.42 : 1);

    const zoom = liveMapZoom();
    const pitch = state.navigationActive || state.mapFullscreen ? 58 : 42;
    const headingForLead = Number.isFinite(state.cameraBearing) ? state.cameraBearing : 0;
    const leadKm = speed >= 22 ? 0.22 : speed >= 10 ? 0.15 : speed >= 3 ? 0.095 : 0.06;
    // Se já está junto ao percurso, a câmara acompanha o eixo da estrada. O marcador
    // continua a representar a coordenada GPS real, mas o trajeto fica sempre à frente.
    const cameraAnchor = state.navigationActive && projected && projected.distanceKm < 0.12 ? projected.pos : sourcePosition;
    const center = destinationPoint(cameraAnchor, headingForLead, leadKm) || cameraAnchor;
    const now = Date.now();
    const canAnimate = animate && (now - state.lastFollowAt > 120);
    state.lastFollowAt = now;

    const camera = {
      center: [center.lon, center.lat],
      zoom,
      bearing: Number.isFinite(state.cameraBearing) ? state.cameraBearing : 0,
      pitch,
      duration: canAnimate ? 260 : 0,
      essential: true
    };
    if (canAnimate) state.map.easeTo(camera);
    else state.map.jumpTo(camera);
    scheduleNavigationRouteOverlay();

    if ($('btnCenter')) $('btnCenter').textContent = '🛣 Estrada';
    updateRoadHud();
    updateDriveHud();
  }

  function updateDriveHud() {
    const hud = $('driveHud');
    const bottom = $('navBottomHud');
    const active = state.gpsWatchId != null || state.navigationActive || state.mapFullscreen;
    const roadNav = active && state.navigationActive && state.viewMode === 'road';
    document.body.classList.toggle('bt-nav-road', roadNav);
    document.body.classList.toggle('bt-nav-route', active && state.viewMode === 'route');
    if (hud) hud.classList.toggle('hidden', !active || roadNav);
    if (bottom) bottom.classList.toggle('hidden', !roadNav);
    if (!active || !state.routeKm) return;

    const progress = currentProgress();
    const nowBattery = batteryAtProgress(progress);
    const remaining = Math.max(0, state.routeKm - progress);
    if ($('driveBattery')) $('driveBattery').textContent = `${Math.round(nowBattery)}%`;
    if ($('driveKm')) $('driveKm').textContent = formatKm(remaining);
    const turnText = $('navDistanceToTurn')?.textContent || '—';
    if ($('driveTurn')) $('driveTurn').textContent = turnText === 'Ative o GPS e inicie a navegação' ? '—' : turnText;

    if (bottom) {
      const navRemaining = state.navigationActive && state.navRouteKm ? Math.max(0, state.navRouteKm - navProgressFor(state.current || state.navRouteCoords[0])) : remaining;
      const navSec = state.navigationActive && state.navRouteDurationSec && state.navRouteKm
        ? state.navRouteDurationSec * (navRemaining / Math.max(0.1, state.navRouteKm))
        : 0;
      if ($('navBottomEta')) $('navBottomEta').textContent = navSec ? formatDuration(navSec) : 'A navegar';
      if ($('navBottomMeta')) $('navBottomMeta').textContent = `${formatKm(navRemaining)} · ${navigationTarget()?.name || 'destino'}`;
      if ($('navBottomBattery')) $('navBottomBattery').textContent = `Bateria ${Math.round(nowBattery)}%`;
    }
  }

  function applyMapFullscreen(active) {
    const card = document.querySelector('.map-card');
    if (!card) return;
    state.mapFullscreen = active;
    card.classList.toggle('map-fullscreen', active);
    document.body.classList.toggle('map-fullscreen-open', active);
    if ($('btnFullscreen')) $('btnFullscreen').textContent = active ? '✕ Sair do ecrã inteiro' : '⛶ Ecrã inteiro';
    $('btnExitFullscreenOverlay')?.classList.toggle('hidden', !active);
    $('btnExitFullscreenBottom')?.classList.toggle('hidden', !active);

    // O motor do mapa precisa recalcular o tamanho depois de a caixa mudar.
    setTimeout(() => {
      state.map?.resize();
      if (state.viewMode === 'route') showRouteOverview(false);
      else if (state.current) followCurrentPosition(false);
      else enterRoadViewBeforeFix();
    }, 60);
  }

  async function toggleMapFullscreen() {
    const card = document.querySelector('.map-card');
    if (!card) return;

    if (state.mapFullscreen) {
      applyMapFullscreen(false);
      return;
    }

    // v19: usa apenas fullscreen CSS. No Safari/iPhone a Fullscreen API pode
    // deixar o estado visual e o estado do browser dessincronizados, escondendo
    // o único botão de saída. O modo CSS mantém sempre os controlos acessíveis.
    try { history.pushState({ bornTripMapFullscreen: true }, '', location.href); } catch (_) {}
    applyMapFullscreen(true);
  }

  function enterRoadViewBeforeFix() {
    if (!state.map) return;
    const start = tripDefs[state.trip].start;
    state.map.jumpTo({ center: [start.lon, start.lat], zoom: 17.1, bearing: 0, pitch: 35 });
    if ($('btnCenter')) $('btnCenter').textContent = '🛣 Estrada';
    updateRoadHud();
  }

  function activePointKeys() {
    const def = tripDefs[state.trip];
    return [
      state.trip === 'ida' ? 'aboboda' : 'melia',
      ...(def.stopKeys || []),
      ...def.chargerKeys,
      state.trip === 'ida' ? 'melia' : 'aboboda'
    ];
  }

  function renderPointMarkers() {
    if (!state.map) return;
    for (const marker of state.pointMarkers.values()) marker.remove();
    state.pointMarkers.clear();
    if (!state.map.isStyleLoaded()) return;
    [...new Set(activePointKeys())].forEach((key) => {
      const p = points[key];
      const unavailable = state.manualUnavailable.has(key);
      const symbol = p.type === 'charger' ? '⚡' : p.type === 'hotel' ? '🏨' : p.type === 'stop' ? '📍' : '🏠';
      const cls = `${p.type === 'hotel' ? 'hotel' : ''} ${unavailable ? 'off' : ''}`.trim();
      const marker = makeMarker(
        p,
        symbol,
        cls,
        `<strong>${p.name}</strong>${p.provider ? `<br>${p.provider}` : ''}${unavailable ? '<br>⚠️ Marcado indisponível' : ''}`
      );
      if (marker) state.pointMarkers.set(key, marker);
    });
  }

  function fallbackRoute() {
    const def = tripDefs[state.trip];
    state.routeCoords = def.fallbackLine.map(p => ({ lat: p.lat, lon: p.lon }));
    buildCumulative();
    const lineKm = state.routeCumKm[state.routeCumKm.length - 1] || 1;
    const scale = def.fallbackKm / lineKm;
    state.routeCumKm = state.routeCumKm.map(x => x * scale);
    state.routeKm = def.fallbackKm;
    state.routeDurationSec = def.fallbackKm / 90 * 3600;
    state.routeLive = false;
    drawRoute();
    $('routeSource').textContent = state.trip === 'ida' ? 'Rota aproximada: Abóboda → Cacém → IC19 → A2/A22.' : 'Rota aproximada de segurança pela A2/A22.';
    updateAll();
  }

  async function loadRoute() {
    const def = tripDefs[state.trip];
    $('routeSource').textContent = state.trip === 'ida' ? 'Rota: a calcular Abóboda → Cacém → IC19 → A2/A22…' : 'Rota: a obter percurso rodoviário A2/A22…';
    const routePoints = [def.start, ...def.via, def.end];
    const coords = routePoints.map(p => `${p.lon},${p.lat}`).join(';');
    const url = `${ROUTER}${coords}?overview=full&geometries=geojson&steps=false&alternatives=true`;
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 10000);
      const res = await fetch(url, { signal: ctrl.signal });
      clearTimeout(timer);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      const route = (data.routes || []).filter(r => r?.geometry?.coordinates?.length).sort((a,b) => a.duration - b.duration)[0];
      if (data.code !== 'Ok' || !route?.geometry?.coordinates?.length) throw new Error('Sem rota');
      state.routeCoords = route.geometry.coordinates.map(([lon, lat]) => ({ lat, lon }));
      state.routeKm = route.distance / 1000;
      state.routeDurationSec = route.duration;
      state.routeLive = true;
      buildCumulative();
      drawRoute();
      $('routeSource').textContent = state.trip === 'ida' ? `Viagem completa via Cacém/IC19 → A2 → A22 → Isla Canela: ${state.routeKm.toFixed(1)} km · melhor alternativa por duração.` : `Percurso A2/A22: ${state.routeKm.toFixed(1)} km · melhor alternativa por duração.`;
      updateAll();
    } catch (err) {
      console.warn('Rota online indisponível:', err);
      fallbackRoute();
    }
  }

  function buildCumulative() {
    state.routeCumKm = [0];
    for (let i = 1; i < state.routeCoords.length; i++) {
      state.routeCumKm[i] = state.routeCumKm[i - 1] + haversine(state.routeCoords[i - 1], state.routeCoords[i]);
    }
  }

  function drawRoute() {
    if (!state.map || !state.routeCoords.length || !state.map.isStyleLoaded()) return;
    if (state.routeLayer) state.routeLayer.remove();
    state.routeLayer = makeLineLayer('bt-main-route', state.routeCoords, '#7d8794', 4, 0.34);
    fitRoute();
  }

  function fitRoute() {
    if (!state.map || !state.routeCoords.length || !state.map.isStyleLoaded()) return;
    if (state.gpsWatchId != null || state.navigationActive) {
      if (state.current) followCurrentPosition(false);
      else enterRoadViewBeforeFix();
      return;
    }
    const bounds = new maplibregl.LngLatBounds();
    state.routeCoords.forEach(p => bounds.extend([p.lon, p.lat]));
    state.map.fitBounds(bounds, { padding: 28, maxZoom: 10, duration: 0, bearing: 0, pitch: 0 });
  }

  function nearestRouteIndex(pos) {
    if (!state.routeCoords.length) return 0;
    let best = 0, bestD = Infinity;
    const n = state.routeCoords.length;
    const stride = n > 3500 ? 5 : n > 1800 ? 3 : n > 800 ? 2 : 1;
    for (let i = 0; i < n; i += stride) {
      const d = haversine(pos, state.routeCoords[i]);
      if (d < bestD) { bestD = d; best = i; }
    }
    const lo = Math.max(0, best - stride * 4);
    const hi = Math.min(n - 1, best + stride * 4);
    for (let i = lo; i <= hi; i++) {
      const d = haversine(pos, state.routeCoords[i]);
      if (d < bestD) { bestD = d; best = i; }
    }
    return best;
  }

  function routeProgressFor(pos) {
    if (!state.routeCoords.length || !pos) return 0;
    const pr = projectPositionOnRoute(state.routeCoords, pos);
    const base = state.routeCumKm[pr.idx] || 0;
    return clamp(base + haversine(state.routeCoords[pr.idx], pr.pos), 0, state.routeKm);
  }

  function pointRouteProgress(p) {
    if (!state.routeCoords.length || !p) return null;
    const pr = projectPositionOnRoute(state.routeCoords, p);
    return (state.routeCumKm[pr.idx] || 0) + haversine(state.routeCoords[pr.idx], pr.pos);
  }

  function currentProgress() {
    return state.current ? clamp(routeProgressFor(state.current), 0, state.routeKm) : 0;
  }

  function estimateAtPoint(p, nowProgress, nowBattery) {
    const pProg = pointRouteProgress(p);
    if (pProg == null) return null;
    const aheadKm = pProg - nowProgress;
    return { progress: pProg, aheadKm, battery: clamp(nowBattery - percentForKm(Math.max(0, aheadKm)), 0, 100) };
  }

  function findNextCharge(nowProgress, nowBattery) {
    const def = tripDefs[state.trip];
    const reserve = getReserve();
    const arrivalBattery = clamp(nowBattery - percentForKm(Math.max(0, state.routeKm - nowProgress)), 0, 100);
    const candidates = def.chargerKeys
      .filter(k => !state.manualUnavailable.has(k))
      .map(k => ({ key: k, point: points[k], info: estimateAtPoint(points[k], nowProgress, nowBattery) }))
      .filter(x => x.info && x.info.aheadKm > 1)
      .sort((a, b) => a.info.aheadKm - b.info.aheadKm);

    if (arrivalBattery >= reserve) {
      return { direct: true, arrivalBattery };
    }

    const preferred = candidates.find(c => c.info.battery >= reserve);
    if (preferred) return { ...preferred, optional: false, risky: false };

    const emergency = candidates.find(c => c.info.battery >= 5);
    if (emergency) return { ...emergency, optional: false, risky: true };

    return candidates[0] ? { ...candidates[0], optional: false, risky: true } : null;
  }

  function setGpsStatus(text, level) {
    const el = $('gpsPill');
    el.textContent = text;
    el.className = `pill ${level}`;
  }

  function updateSafety(arrivalBattery, next) {
    const reserve = getReserve();
    const el = $('safetyBanner');
    el.className = 'status-banner';

    if (next?.direct) {
      el.classList.add(arrivalBattery >= reserve + 10 ? 'ok' : 'warn');
      el.textContent = arrivalBattery >= reserve + 10
        ? `🟢 Pode seguir direto. Chegada prevista com ${Math.round(arrivalBattery)}%.`
        : `🟠 Pode chegar direto, mas apenas com cerca de ${Math.round(arrivalBattery)}% de margem.`;
      return;
    }

    if (next && !next.risky) {
      el.classList.add('warn');
      el.textContent = `🟠 Pare em ${next.point.name}. Bateria prevista à chegada: ${Math.round(next.info.battery)}%.`;
      return;
    }

    el.classList.add('danger');
    el.textContent = '🔴 Margem baixa. Confirme a bateria real e carregue no primeiro posto alcançável.';
  }

  function updateAll() {
    if (!state.routeKm) return;
    const progress = currentProgress();
    const nowBattery = batteryAtProgress(progress);
    const remaining = Math.max(0, state.routeKm - progress);
    const arrivalBattery = clamp(nowBattery - percentForKm(remaining), 0, 100);
    const next = findNextCharge(progress, nowBattery);
    state.nextCharge = next;

    $('batteryNow').textContent = `${Math.round(nowBattery)}%`;
    $('batterySource').textContent = state.current ? 'estimativa pelo GPS' : 'estimativa desde a partida';
    $('kmLeft').textContent = formatKm(remaining);
    const remainingSec = state.routeDurationSec
      ? state.routeDurationSec * (remaining / Math.max(1, state.routeKm))
      : remaining / 90 * 3600;
    $('etaLeft').textContent = `≈ ${formatDuration(remainingSec)}`;
    $('batteryArrival').textContent = `${Math.round(arrivalBattery)}%`;

    const reserve = getReserve();
    $('arrivalStatus').textContent = arrivalBattery >= reserve + 8 ? 'boa margem' : arrivalBattery >= reserve ? 'margem mínima' : 'carga necessária';

    if (next?.direct) {
      $('nextChargeName').textContent = 'Sem paragem obrigatória';
      $('nextChargeKm').textContent = '—';
      $('nextChargeBattery').textContent = '—';
      $('nextChargeBadge').className = 'pill ok';
      $('nextChargeBadge').textContent = 'Direto';
      $('nextChargeSub').textContent = `A previsão permite chegar acima da reserva de ${reserve}%.`;
      $('btnChargeUnavailable').disabled = true;
      $('btnCharged').disabled = true;
      $('btnOpenChargeApp').disabled = true;
      $('btnChargeUnavailable').dataset.key = '';
    } else if (next) {
      $('nextChargeName').textContent = next.point.name;
      $('nextChargeKm').textContent = formatKm(Math.max(0, next.info.aheadKm));
      $('nextChargeBattery').textContent = `${Math.round(next.info.battery)}%`;
      $('nextChargeBadge').className = `pill ${next.risky ? 'danger' : 'warn'}`;
      $('nextChargeBadge').textContent = next.risky ? 'Urgente' : 'Recomendado';
      $('nextChargeSub').textContent = `Alvo de carga configurado: ${getTarget()}%.`;
      $('btnChargeUnavailable').disabled = false;
      $('btnCharged').disabled = false;
      $('btnOpenChargeApp').disabled = false;
      $('btnChargeUnavailable').dataset.key = next.key;
    } else {
      $('nextChargeName').textContent = 'Sem posto disponível no plano';
      $('nextChargeKm').textContent = '—';
      $('nextChargeBattery').textContent = '—';
      $('nextChargeBadge').className = 'pill danger';
      $('nextChargeBadge').textContent = 'Atenção';
      $('nextChargeSub').textContent = 'Reative um posto ou use a navegação para procurar alternativa.';
      $('btnChargeUnavailable').disabled = true;
      $('btnCharged').disabled = true;
      $('btnOpenChargeApp').disabled = true;
    }

    $('realBattery').value = String(Math.round(nowBattery));
    $('chargedBattery').value = String(getTarget());
    updateSafety(arrivalBattery, next);
    renderChargerList(progress, nowBattery);
    updateNavigationUi();
    updateDriveHud();
    maybeRefreshGuidance();
  }

  function renderChargerList(progress, nowBattery) {
    const list = $('chargerList');
    const def = tripDefs[state.trip];
    list.innerHTML = '';
    def.chargerKeys.forEach(key => {
      const p = points[key];
      const info = estimateAtPoint(p, progress, nowBattery);
      const unavailable = state.manualUnavailable.has(key);
      const row = document.createElement('div');
      row.className = 'charger-row';
      let prediction = 'fora do percurso';
      if (info) prediction = info.aheadKm > 1 ? `${formatKm(info.aheadKm)} · ~${Math.round(info.battery)}%` : 'já ultrapassado';
      row.innerHTML = `
        <div><strong>${p.name}</strong><small>${p.provider || ''} · ${p.app === 'endesa' ? 'Endesa' : 'miio'}</small></div>
        <div class="prediction"><strong>${prediction}</strong><small>${unavailable ? '⚠️ indisponível' : 'pronto como opção'}</small></div>
        <button type="button" data-toggle-charger="${key}">${unavailable ? 'Reativar' : 'Indisponível'}</button>`;
      list.appendChild(row);
    });
    list.querySelectorAll('[data-toggle-charger]').forEach(btn => {
      btn.addEventListener('click', () => toggleCharger(btn.dataset.toggleCharger));
    });
  }

  function toggleCharger(key) {
    if (!key) return;
    if (state.manualUnavailable.has(key)) state.manualUnavailable.delete(key);
    else state.manualUnavailable.add(key);
    renderPointMarkers();
    updateAll();
  }

  function destinationPoint(start, bearingDeg, distanceKm) {
    if (!start || !Number.isFinite(bearingDeg) || !Number.isFinite(distanceKm)) return start;
    const R = 6371;
    const delta = Math.max(0, distanceKm) / R;
    const theta = rad(bearingDeg);
    const phi1 = rad(start.lat);
    const lambda1 = rad(start.lon);
    const sinPhi2 = Math.sin(phi1) * Math.cos(delta) + Math.cos(phi1) * Math.sin(delta) * Math.cos(theta);
    const phi2 = Math.asin(clamp(sinPhi2, -1, 1));
    const y = Math.sin(theta) * Math.sin(delta) * Math.cos(phi1);
    const x = Math.cos(delta) - Math.sin(phi1) * Math.sin(phi2);
    const lambda2 = lambda1 + Math.atan2(y, x);
    return { lat: phi2 * 180 / Math.PI, lon: ((lambda2 * 180 / Math.PI + 540) % 360) - 180 };
  }

  function predictedMotionPosition() {
    if (!state.current) return null;
    const speed = Number.isFinite(state.lastSpeed) ? Math.max(0, state.lastSpeed) : 0;
    const ageSec = Math.max(0, (Date.now() - state.lastGpsFixAt) / 1000);

    // A posição VISUAL parte sempre do GPS real. Não a cola à rota.
    if (speed < 0.8 || ageSec > 4.5) return { ...state.current };

    const coords = routeForRoadSnap();
    const projected = coords?.length ? projectPositionOnRoute(coords, state.current) : null;
    const routeHeading = projected && projected.distanceKm < 0.20 ? routeHeadingAt(coords, projected.idx) : null;
    const heading = Number.isFinite(state.lastHeading) ? state.lastHeading : routeHeading;
    if (!Number.isFinite(heading)) return { ...state.current };

    // Interpola apenas alguns segundos entre fixes, a partir da coordenada GPS real.
    const predictKm = Math.min(0.16, speed * Math.min(ageSec, 4.5) / 1000);
    return destinationPoint(state.current, heading, predictKm);
  }

  function updateMovingMarker(pos) {
    if (!pos || !state.map || !state.map.isStyleLoaded()) return;
    state.displayPosition = pos;
    if (!state.userMarker) state.userMarker = makeMarker(pos, '▲', 'user');
    else state.userMarker.setLngLat([pos.lon, pos.lat]);
  }

  function motionFrame(ts) {
    state.motionRafId = requestAnimationFrame(motionFrame);
    if (state.gpsWatchId == null || !state.mapFollow || !state.current || !state.map || !state.map.isStyleLoaded()) return;
    if (ts - state.lastMotionFrameAt < 90) return;
    state.lastMotionFrameAt = ts;

    const visual = predictedMotionPosition();
    if (!visual) return;
    updateMovingMarker(visual);
    followCurrentPosition(false, visual);
  }

  function startMotionLoop() {
    if (state.motionRafId != null) return;
    state.lastMotionFrameAt = 0;
    state.motionRafId = requestAnimationFrame(motionFrame);
  }

  function stopMotionLoop() {
    if (state.motionRafId != null) cancelAnimationFrame(state.motionRafId);
    state.motionRafId = null;
    state.lastMotionFrameAt = 0;
  }

  async function requestWakeLock() {
    if (!('wakeLock' in navigator) || state.wakeLock) return;
    try { state.wakeLock = await navigator.wakeLock.request('screen'); }
    catch (_) { state.wakeLock = null; }
  }

  async function releaseWakeLock() {
    try { await state.wakeLock?.release(); } catch (_) {}
    state.wakeLock = null;
  }

  function clearGpsHeartbeat() {
    if (state.gpsHeartbeatId != null) {
      clearInterval(state.gpsHeartbeatId);
      state.gpsHeartbeatId = null;
    }
  }

  function requestFreshGps() {
    if (state.gpsWatchId == null || !navigator.geolocation) return;
    navigator.geolocation.getCurrentPosition(onGps, onGpsPulseError, {
      enableHighAccuracy: true,
      maximumAge: 0,
      timeout: 8000
    });
  }

  function onGpsPulseError(err) {
    // O watchPosition continua ativo; este pedido extra serve apenas de reforço.
    if (Date.now() - state.lastGpsFixAt > 12000) onGpsError(err);
  }

  function startGpsHeartbeat() {
    clearGpsHeartbeat();
    requestFreshGps();
    state.gpsHeartbeatId = setInterval(() => {
      if (Date.now() - state.lastGpsFixAt > 6500) requestFreshGps();
    }, 7000);
  }

  function stopGps() {
    if (state.gpsWatchId != null) navigator.geolocation.clearWatch(state.gpsWatchId);
    state.gpsWatchId = null;
    state.gpsStarting = false;
    clearGpsHeartbeat();
    clearGpsStaleTimer();
    stopMotionLoop();
    releaseWakeLock();
    state.current = null;
    state.mapFollow = false;
    state.userMarker?.remove();
    state.userMarker = null;
    state.previousGpsRaw = null;
    state.lastGpsFixAt = 0;
    state.lastGpsTimestamp = 0;
    state.gpsFixCount = 0;
    state.derivedSpeed = 0;
    state.lastSpeed = 0;
    state.lastHeading = null;
    state.cameraBearing = 0;
    state.autoNavStarted = false;
    $('btnGps').textContent = '📍 Ativar GPS';
    if ($('btnCenter')) $('btnCenter').textContent = '🛣 Estrada';
    setGpsStatus('GPS desligado', 'neutral');
    setGpsLiveHud('GPS: desligado', 'Ative o GPS para obter a posição real.', 'warn');
    updateAll();
    updateDriveHud();
    fitRoute();
  }

  function beginGpsWatch() {
    if (state.gpsWatchId != null) navigator.geolocation.clearWatch(state.gpsWatchId);
    state.gpsWatchId = navigator.geolocation.watchPosition(onGps, onGpsError, {
      enableHighAccuracy: true,
      maximumAge: 1000,
      timeout: 15000
    });
    state.gpsStarting = false;
    $('btnGps').textContent = '⏹ Parar GPS';
    startGpsHeartbeat();
    startMotionLoop();
    startGpsStaleMonitor();
    requestWakeLock();
  }

  function startGps() {
    if (!navigator.geolocation) {
      setGpsStatus('GPS não suportado', 'danger');
      setGpsLiveHud('GPS INDISPONÍVEL', 'Este navegador não disponibiliza geolocalização.', 'danger');
      return;
    }

    if (state.gpsWatchId != null || state.gpsStarting) {
      stopGps();
      return;
    }

    state.gpsStarting = true;
    state.mapFollow = true;
    $('btnGps').textContent = '… A obter GPS';
    if ($('btnCenter')) $('btnCenter').textContent = '🛣 Estrada';
    setGpsStatus('A pedir posição ao iPhone…', 'warn');
    setGpsLiveHud('GPS: A PEDIR POSIÇÃO', 'A aplicação ainda não recebeu coordenadas reais.', 'warn');
    startGpsStaleMonitor();
    requestWakeLock();

    // Primeiro exige UM fix real. Só depois declara o GPS ativo e inicia watchPosition.
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        onGps(pos);
        beginGpsWatch();
      },
      (err) => {
        state.gpsStarting = false;
        onGpsError(err);
        $('btnGps').textContent = '📍 Tentar GPS novamente';
      },
      { enableHighAccuracy: true, maximumAge: 0, timeout: 20000 }
    );
  }

  function updateCacemStopFromGps() {
    if (state.trip !== 'ida' || state.cacemDone || !state.current) return false;
    // O utilizador indicou apenas "Cacém", não uma morada. Usa-se uma geofence
    // larga o suficiente para considerar a paragem atingida dentro da cidade.
    const dKm = haversine(state.current, points.cacem);
    if (dKm > 1.4) return false;
    state.cacemDone = true;
    saveSettings();
    renderPointMarkers();
    state.navTargetKey = null;
    state.navLastFetchAt = 0;
    state.navLastFrom = null;
    $('navFeedback').textContent = '📍 Cacém atingido. A continuar pelo melhor trajeto para sul, via IC19.';
    if (state.navigationActive && !state.navLoading) {
      setTimeout(() => loadGuidance(true), 60);
    }
    return true;
  }

  function onGps(pos) {
    const c = pos.coords;
    if (!Number.isFinite(c.latitude) || !Number.isFinite(c.longitude)) return;
    const raw = { lat: c.latitude, lon: c.longitude };
    const fixTs = Number(pos.timestamp) || Date.now();
    const previous = state.previousGpsRaw;
    let derivedHeading = null;
    let derivedSpeed = null;
    if (previous) {
      const dKm = haversine(previous, raw);
      const dtSec = Math.max(0.1, (fixTs - (previous.ts || fixTs)) / 1000);
      if (dKm >= 0.0015) derivedHeading = bearingBetween(previous, raw);
      if (dtSec <= 20) derivedSpeed = (dKm * 1000) / dtSec;
    }

    state.current = raw;
    state.lastGpsAccuracy = c.accuracy;
    state.lastGpsFixAt = Date.now();
    state.lastGpsTimestamp = Math.max(state.lastGpsTimestamp || 0, fixTs);
    state.gpsFixCount += 1;
    state.previousGpsRaw = { ...raw, ts: fixTs };

    const sensorSpeed = Number.isFinite(c.speed) && c.speed >= 0 ? c.speed : null;
    if (Number.isFinite(sensorSpeed)) state.lastSpeed = sensorSpeed;
    else if (Number.isFinite(derivedSpeed) && derivedSpeed < 70) state.lastSpeed = derivedSpeed;
    else state.lastSpeed = 0;
    state.derivedSpeed = Number.isFinite(derivedSpeed) ? derivedSpeed : 0;

    const sensorHeading = Number.isFinite(c.heading) && state.lastSpeed > 1.2 ? c.heading : null;
    if (Number.isFinite(sensorHeading)) state.lastHeading = sensorHeading;
    else if (Number.isFinite(derivedHeading) && state.lastSpeed > 0.8) state.lastHeading = derivedHeading;

    const kmh = Math.round((Number.isFinite(state.lastSpeed) ? state.lastSpeed : 0) * 3.6);
    const movedMeters = previous ? Math.round(haversine(previous, raw) * 1000) : 0;
    state.gpsLastMoveMeters = movedMeters;
    const movingText = kmh >= 3 ? `${kmh} km/h` : (movedMeters >= 2 ? `moveu ${movedMeters} m` : 'parado');
    const coordText = `${raw.lat.toFixed(5)}, ${raw.lon.toFixed(5)}`;
    state.gpsLastRawText = coordText;
    setGpsStatus(`GPS vivo · fix ${state.gpsFixCount} · ${movingText} · ±${Math.round(c.accuracy)} m`, c.accuracy <= 40 ? 'ok' : 'warn');
    setGpsLiveHud('✓ POSIÇÃO RECEBIDA', `fix ${state.gpsFixCount} · ${coordText} · ${movingText} · ±${Math.round(c.accuracy)} m`, c.accuracy <= 40 ? 'ok' : 'warn');

    if (state.map && state.map.isStyleLoaded()) {
      // A posição visual é SEMPRE a coordenada recebida do GPS. Não a prende à rota.
      state.displayPosition = { ...state.current };
      const projected = routeForRoadSnap()?.length ? projectPositionOnRoute(routeForRoadSnap(), state.current) : null;
      state.snappedToRoad = !!(projected && projected.distanceKm <= 0.03);
      updateMovingMarker(state.current);
      const el = state.userMarker?._btElement;
      if (el) el.setAttribute('title', `GPS real · fix ${state.gpsFixCount} · direção para cima`);
      if (state.gpsWatchId != null || state.navigationActive || state.mapFollow) {
        state.mapFollow = true;
        followCurrentPosition(true, state.current);
        startMotionLoop();
      }
    }
    updateRoadHud();
    updateAll();
    updateCacemStopFromGps();
    // Tal como um navegador: ao obter a primeira posição real, cria imediatamente
    // uma rota desde onde está até ao próximo ponto útil (carregador ou destino).
    startAutomaticNavigationFromGps();
    updateRouteConnector();
  }

  function onGpsError(err) {
    let msg = 'Erro de GPS';
    if (err.code === 1) msg = 'Localização não autorizada';
    if (err.code === 2) msg = 'Localização indisponível';
    if (err.code === 3) msg = 'GPS sem resposta';
    setGpsStatus(msg, 'danger');
    const detail = err.code === 1 ? 'No iPhone: Definições › Privacidade e Segurança › Serviços de Localização. Autorize o navegador e ative Localização precisa.' : (err.message || 'Não foi possível obter coordenadas do dispositivo.');
    setGpsLiveHud(`GPS: ${msg.toUpperCase()}`, detail, 'danger');
  }

  function syncBattery(value = null, messagePrefix = 'Bateria sincronizada') {
    const val = clamp(Number(value ?? $('realBattery').value) || 0, 1, 100);
    const progress = currentProgress();
    state.anchorBattery = val;
    state.anchorProgressKm = progress;
    $('realBattery').value = String(Math.round(val));
    $('syncFeedback').textContent = `${messagePrefix}: ${Math.round(val)}%.`;
    updateAll();
  }

  function openChargeDialog() {
    if (!state.nextCharge || state.nextCharge.direct) return;
    $('chargedBattery').value = String(getTarget());
    if (typeof $('chargeDialog').showModal === 'function') $('chargeDialog').showModal();
    else {
      const val = window.prompt('Bateria após a carga (%)', String(getTarget()));
      if (val != null) confirmCharge(Number(val));
    }
  }

  function confirmCharge(value = null) {
    const val = clamp(Number(value ?? $('chargedBattery').value) || getTarget(), 1, 100);
    syncBattery(val, 'Carga confirmada');
    $('chargeFeedback').textContent = `Novo ponto de referência: ${Math.round(val)}%. As previsões foram recalculadas.`;
    if ($('chargeDialog').open) $('chargeDialog').close();
  }

  function switchTrip(trip) {
    state.viewMode = 'road';
    if (state.gpsWatchId != null) {
      navigator.geolocation.clearWatch(state.gpsWatchId);
      state.gpsWatchId = null;
      clearGpsHeartbeat();
      stopMotionLoop();
      releaseWakeLock();
    }
    state.trip = trip;
    if (trip === 'ida') state.cacemDone = false;
    state.navigationActive = false;
    state.mapFollow = state.gpsWatchId != null;
    state.navRouteCoords = [];
    state.navRouteCumKm = [];
    state.navSteps = [];
    state.navTargetKey = null;
    state.spokenStepKey = null;
    if (state.navRouteLayer) { state.navRouteLayer.remove(); state.navRouteLayer = null; }
    if (state.routeCasingLayer) { state.routeCasingLayer.remove(); state.routeCasingLayer = null; }
    if (state.routeConnectorLayer) { state.routeConnectorLayer.remove(); state.routeConnectorLayer = null; }
    clearTurnMarker();
    clearRouteRoadMarkers();
    if ('speechSynthesis' in window) window.speechSynthesis.cancel();
    $('btnNavMode').textContent = '▶ Iniciar navegação';
    $('btnCenter')?.classList.add('active');
    $('btnRouteView')?.classList.remove('active');
    $('turnHud')?.classList.add('hidden');
    $('routeModeHud')?.classList.add('hidden');
    $('rejoinHud')?.classList.add('hidden');
    state.current = null;
    state.mapFollow = false;
    state.previousGpsRaw = null;
    state.lastHeading = null;
    state.cameraBearing = 0;
    state.userMarker?.remove();
    state.userMarker = null;
    state.anchorBattery = clamp(Number($('startBattery').value) || 100, 1, 100);
    state.anchorProgressKm = 0;
    state.manualUnavailable.clear();
    $('syncFeedback').textContent = '';
    $('chargeFeedback').textContent = '';
    $('btnGps').textContent = '📍 Ativar GPS';
    $('btnIda').classList.toggle('active', trip === 'ida');
    $('btnVolta').classList.toggle('active', trip === 'volta');
    setGpsStatus('GPS desligado', 'neutral');
    saveSettings();
    renderPointMarkers();
    fallbackRoute();
    loadRoute();
  }

  function resetTrip() {
    state.viewMode = 'road';
    if (state.trip === 'ida') state.cacemDone = false;
    state.navigationActive = false;
    state.navRouteCoords = [];
    state.navRouteCumKm = [];
    state.navSteps = [];
    state.navTargetKey = null;
    state.spokenStepKey = null;
    if (state.navRouteLayer) { state.navRouteLayer.remove(); state.navRouteLayer = null; }
    if (state.routeCasingLayer) { state.routeCasingLayer.remove(); state.routeCasingLayer = null; }
    if (state.routeConnectorLayer) { state.routeConnectorLayer.remove(); state.routeConnectorLayer = null; }
    clearTurnMarker();
    clearRouteRoadMarkers();
    if ('speechSynthesis' in window) window.speechSynthesis.cancel();
    $('btnNavMode').textContent = '▶ Iniciar navegação';
    $('btnCenter')?.classList.add('active');
    $('btnRouteView')?.classList.remove('active');
    $('turnHud')?.classList.add('hidden');
    $('routeModeHud')?.classList.add('hidden');
    $('rejoinHud')?.classList.add('hidden');
    state.current = null;
    state.autoNavStarted = false;
    state.anchorBattery = clamp(Number($('startBattery').value) || 100, 1, 100);
    state.anchorProgressKm = 0;
    state.manualUnavailable.clear();
    state.userMarker?.remove();
    state.userMarker = null;
    $('realBattery').value = String(Math.round(state.anchorBattery));
    $('syncFeedback').textContent = '';
    $('chargeFeedback').textContent = '';
    renderPointMarkers();
    saveSettings();
    updateAll();
  }

  function centerMap() {
    setViewMode('road', true);
  }

  function routeView() {
    setViewMode('route', true);
  }

  function destinationKey() {
    return state.trip === 'ida' ? 'melia' : 'aboboda';
  }

  function navigationTargetKey() {
    // Na ida, Cacém é uma paragem obrigatória antes de qualquer carregador/destino.
    // Depois de entrar na zona do Cacém, o planeamento energético volta a comandar.
    if (state.trip === 'ida' && !state.cacemDone) return 'cacem';
    if (state.nextCharge && !state.nextCharge.direct && state.nextCharge.key) return state.nextCharge.key;
    return destinationKey();
  }

  function navigationTarget() {
    return points[navigationTargetKey()];
  }

  function openExternalMaps() {
    const p = navigationTarget();
    if (!p) return;
    const dest = `${p.lat},${p.lon}`;
    const ua = navigator.userAgent || '';
    const isApple = /iPhone|iPad|Macintosh/i.test(ua);
    const url = isApple
      ? `https://maps.apple.com/?daddr=${encodeURIComponent(dest)}&dirflg=d`
      : `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(dest)}&travelmode=driving`;
    window.open(url, '_blank', 'noopener');
  }

  function openWaze() {
    const p = navigationTarget();
    if (!p) return;
    const url = `https://waze.com/ul?ll=${encodeURIComponent(`${p.lat},${p.lon}`)}&navigate=yes&utm_source=BornTrip`;
    window.open(url, '_blank', 'noopener');
  }

  function nearestIndexIn(coords, pos) {
    if (!coords?.length) return 0;
    let best = 0, bestD = Infinity;
    const stride = coords.length > 3000 ? 5 : coords.length > 1500 ? 3 : coords.length > 700 ? 2 : 1;
    for (let i = 0; i < coords.length; i += stride) {
      const d = haversine(pos, coords[i]);
      if (d < bestD) { bestD = d; best = i; }
    }
    const lo = Math.max(0, best - stride * 5);
    const hi = Math.min(coords.length - 1, best + stride * 5);
    for (let i = lo; i <= hi; i++) {
      const d = haversine(pos, coords[i]);
      if (d < bestD) { bestD = d; best = i; }
    }
    return best;
  }

  function buildCumFor(coords) {
    const cum = [0];
    for (let i = 1; i < coords.length; i++) cum[i] = cum[i - 1] + haversine(coords[i - 1], coords[i]);
    return cum;
  }

  function navProgressFor(pos) {
    if (!state.navRouteCoords.length) return 0;
    const idx = nearestIndexIn(state.navRouteCoords, pos);
    return state.navRouteCumKm[idx] || 0;
  }

  function roadSuffix(step) {
    const road = (step.name || '').trim();
    const ref = (step.ref || '').trim();
    if (road && ref && !road.includes(ref)) return ` para ${road} (${ref})`;
    if (road) return ` para ${road}`;
    if (ref) return ` para ${ref}`;
    return '';
  }

  function turnPhrase(modifier) {
    const map = {
      'uturn': 'Faça inversão de marcha',
      'sharp right': 'Vire acentuadamente à direita',
      'right': 'Vire à direita',
      'slight right': 'Mantenha-se ligeiramente à direita',
      'straight': 'Siga em frente',
      'slight left': 'Mantenha-se ligeiramente à esquerda',
      'left': 'Vire à esquerda',
      'sharp left': 'Vire acentuadamente à esquerda'
    };
    return map[modifier] || 'Continue';
  }

  function instructionForStep(step) {
    if (!step) return 'Continue';
    const m = step.maneuver || {};
    const suffix = roadSuffix(step);
    const exit = m.exit ? ` e saia na ${m.exit}.ª saída` : '';
    switch (m.type) {
      case 'depart': return `Inicie a viagem${suffix}`;
      case 'arrive': return 'Chegou ao destino';
      case 'merge': return `${turnPhrase(m.modifier).replace('Vire', 'Entre')}${suffix}`;
      case 'on ramp': return `Entre na via de acesso${m.modifier?.includes('left') ? ' à esquerda' : m.modifier?.includes('right') ? ' à direita' : ''}${suffix}`;
      case 'off ramp': return `Saia pela saída${m.modifier?.includes('left') ? ' à esquerda' : m.modifier?.includes('right') ? ' à direita' : ''}${suffix}`;
      case 'fork': return `Na bifurcação, ${m.modifier?.includes('left') ? 'mantenha-se à esquerda' : 'mantenha-se à direita'}${suffix}`;
      case 'end of road': return `${turnPhrase(m.modifier)}${suffix}`;
      case 'roundabout':
      case 'rotary':
      case 'roundabout turn': return `Entre na rotunda${exit}${suffix}`;
      case 'exit rotary': return `Saia da rotunda${suffix}`;
      case 'new name': return `Continue${suffix}`;
      case 'continue': return `${turnPhrase(m.modifier)}${suffix}`;
      case 'turn': return `${turnPhrase(m.modifier)}${suffix}`;
      default: return `Continue${suffix}`;
    }
  }

  function iconForStep(step) {
    const m = step?.maneuver || {};
    if (m.type === 'arrive') return '🏁';
    if (m.type === 'roundabout' || m.type === 'rotary' || m.type === 'roundabout turn') return '⟳';
    const mod = m.modifier || '';
    if (mod.includes('left')) return '↰';
    if (mod.includes('right')) return '↱';
    if (mod === 'uturn') return '↶';
    return '↑';
  }

  function parseGuidanceSteps(route) {
    const all = [];
    for (const leg of route.legs || []) {
      for (const step of leg.steps || []) {
        const loc = step.maneuver?.location;
        if (!loc || loc.length < 2) continue;
        const pos = { lon: loc[0], lat: loc[1] };
        const idx = nearestIndexIn(state.navRouteCoords, pos);
        all.push({
          ...step,
          progressKm: state.navRouteCumKm[idx] || 0,
          instruction: instructionForStep(step),
          icon: iconForStep(step)
        });
      }
    }
    return all;
  }

  function clearTurnMarker() {
    if (state.turnMarker) {
      state.turnMarker.remove();
      state.turnMarker = null;
    }
  }


  function clearRouteRoadMarkers() {
    for (const m of state.routeRoadMarkers || []) {
      try { m.remove(); } catch (_) {}
    }
    state.routeRoadMarkers = [];
  }

  function addRouteRoadLabel(step, order = 0) {
    if (!state.map || !step?.maneuver?.location) return;
    const name = (step.name || step.ref || '').trim();
    if (!name) return;
    const loc = step.maneuver.location;
    const el = document.createElement('div');
    el.className = `route-road-label route-road-label-${Math.min(order, 2)}`;
    el.textContent = name;
    const marker = new maplibregl.Marker({ element: el, anchor: 'bottom', rotationAlignment: 'viewport', pitchAlignment: 'viewport' })
      .setLngLat([loc[0], loc[1]])
      .addTo(state.map);
    state.routeRoadMarkers.push(marker);
  }

  function updateRouteRoadLabels(stepIndex) {
    clearRouteRoadMarkers();
    if (!state.navigationActive || state.viewMode !== 'road' || !state.navSteps?.length) return;
    const seen = new Set();
    for (let i = stepIndex; i < Math.min(state.navSteps.length, stepIndex + 5); i++) {
      const step = state.navSteps[i];
      const name = (step?.name || step?.ref || '').trim();
      if (!name || seen.has(name)) continue;
      seen.add(name);
      addRouteRoadLabel(step, seen.size - 1);
      if (seen.size >= 3) break;
    }
  }

  function drawGuidanceRoute() {
    if (!state.map || !state.navRouteCoords.length || !state.map.isStyleLoaded()) return;
    if (state.navRouteLayer) state.navRouteLayer.remove();
    if (state.routeCasingLayer) state.routeCasingLayer.remove();
    if (state.routeConnectorLayer) state.routeConnectorLayer.remove();

    // Contraste forte como navegador: uma base clara larga e a rota azul por cima.
    state.routeCasingLayer = makeLineLayer('bt-nav-route-casing', state.navRouteCoords, '#ffffff', 22, 1.0);
    state.navRouteLayer = makeLineLayer('bt-nav-route', state.navRouteCoords, '#5b08a8', 15, 1.0);
    try { if (state.map.getLayer('bt-nav-route-casing')) state.map.moveLayer('bt-nav-route-casing'); } catch (_) {}
    try { if (state.map.getLayer('bt-nav-route')) state.map.moveLayer('bt-nav-route'); } catch (_) {}
    updateRouteConnector();
    scheduleNavigationRouteOverlay();
  }

  function updateRouteConnector() {
    if (state.routeConnectorLayer) { state.routeConnectorLayer.remove(); state.routeConnectorLayer = null; }
    state.rejoinDistanceKm = 0;
    const hud = $('rejoinHud');
    if (!state.current || !state.navRouteCoords.length) { hud?.classList.add('hidden'); return; }

    const projected = projectPositionOnRoute(state.navRouteCoords, state.current);
    if (!projected) { hud?.classList.add('hidden'); return; }
    const joinPoint = projected.pos;
    const d = projected.distanceKm;
    state.rejoinDistanceKm = d;
    // Liga visualmente a posição real ao ponto mais próximo da rota atual. Assim,
    // ao avançar pela rota, o HUD não aponta erradamente para o antigo ponto de partida.
    if (d > 0.018) {
      state.routeConnectorLayer = makeLineLayer('bt-route-connector', [state.current, joinPoint], '#f59e0b', 5, 0.92);
      if (hud) {
        hud.classList.remove('hidden');
        $('rejoinText').textContent = d < 0.12 ? 'Entre no trajeto' : 'Dirija-se para o trajeto';
        $('rejoinDetail').textContent = d < 1 ? `${Math.round(d * 1000)} m até à rota roxa` : `${d.toFixed(1)} km até à rota roxa`;
      }
    } else {
      hud?.classList.add('hidden');
    }
  }

  function setViewMode(mode, userAction = true) {
    state.viewMode = mode === 'route' ? 'route' : 'road';
    $('btnCenter')?.classList.toggle('active', state.viewMode === 'road');
    $('btnRouteView')?.classList.toggle('active', state.viewMode === 'route');
    $('turnHud')?.classList.toggle('hidden', state.viewMode !== 'road' || !state.navigationActive);
    $('routeModeHud')?.classList.toggle('hidden', state.viewMode !== 'route');
    document.body.classList.toggle('bt-nav-road', state.navigationActive && state.viewMode === 'road');
    document.body.classList.toggle('bt-nav-route', state.navigationActive && state.viewMode === 'route');
    if (state.viewMode === 'route') {
      state.mapFollow = false;
      clearRouteRoadMarkers();
      showRouteOverview(true);
    } else {
      state.mapFollow = true;
      if (state.current) followCurrentPosition(userAction);
      else enterRoadViewBeforeFix();
      if (state.navigationActive) updateNavigationUi();
    }
    updateRoadHud();
    updateNavigationUi();
  }

  function routeWindowAroundCurrent(coords) {
    if (!coords?.length) return [];
    const pos = state.current || coords[0];
    const pr = projectPositionOnRoute(coords, pos);
    const idx = pr?.idx || 0;
    const speed = Number.isFinite(state.lastSpeed) ? state.lastSpeed : 0;
    // Em Trajeto mostramos toda a perna ativa (Cacém, carregador ou destino) quando
    // tem uma dimensão normal de viagem. Assim a linha não termina artificialmente
    // em Porto Salvo ou poucos quilómetros à frente.
    if (state.viewMode === 'route') {
      const total = buildCumFor(coords).at(-1) || 0;
      if (total <= 220) return coords.slice();
    }
    const behindKm = 0.35;
    const aheadKm = speed >= 18 ? 18 : speed >= 8 ? 12 : 8;

    let lo = idx;
    let acc = 0;
    for (let i = idx; i > 0; i--) {
      acc += haversine(coords[i], coords[i - 1]);
      lo = i - 1;
      if (acc >= behindKm) break;
    }
    let hi = idx + 1;
    acc = 0;
    for (let i = idx; i < coords.length - 1; i++) {
      acc += haversine(coords[i], coords[i + 1]);
      hi = i + 1;
      if (acc >= aheadKm) break;
    }
    return coords.slice(Math.max(0, lo), Math.min(coords.length, hi + 1));
  }

  function remainingJourneyCoords() {
    // No modo Trajeto queremos SEMPRE a viagem restante completa até ao destino,
    // não apenas a perna de navegação atual (ex.: até ao Cacém).
    const coords = state.routeCoords || [];
    if (!coords.length) return [];
    const pos = state.current || coords[0];
    const pr = projectPositionOnRoute(coords, pos);
    if (!pr) return coords.slice();
    const out = [pr.pos];
    for (let i = Math.max(0, pr.idx + 1); i < coords.length; i++) out.push(coords[i]);
    return out;
  }

  function journeyStageText() {
    if (state.trip !== 'ida') return 'A2 → Abóboda';
    if (!state.cacemDone) return 'Cacém → IC19 → A2 → A22 → Isla Canela';
    if (state.nextCharge && !state.nextCharge.direct && state.nextCharge.point) {
      return `${state.nextCharge.point.name} → A2/A22 → Isla Canela`;
    }
    return 'A2 → A22 → Isla Canela';
  }

  function showRouteOverview(animate = true) {
    if (!state.map) return;
    // Trajeto = viagem completa restante. Estrada = perna ativa de navegação.
    const coords = state.viewMode === 'route'
      ? remainingJourneyCoords()
      : (state.navRouteCoords.length ? state.navRouteCoords : state.routeCoords);
    const target = state.viewMode === 'route' ? tripDefs[state.trip].end : navigationTarget();
    const windowCoords = state.viewMode === 'route' ? coords : routeWindowAroundCurrent(coords);
    const pts = [];
    if (state.current) pts.push(state.current);
    if (windowCoords?.length) pts.push(...windowCoords);
    if (!pts.length && target) pts.push(target);
    if (!pts.length) return;

    // Proteção contra qualquer coordenada anómala: o modo Trajeto nunca pode saltar
    // para outro país por causa de um ponto inválido no percurso.
    const anchor = state.current || windowCoords[0] || target;
    const safePts = pts.filter(p => Number.isFinite(p?.lon) && Number.isFinite(p?.lat) &&
      Math.abs(p.lat) <= 90 && Math.abs(p.lon) <= 180 && (!anchor || haversine(anchor, p) < 520));
    if (!safePts.length) return;

    let minLon = Infinity, minLat = Infinity, maxLon = -Infinity, maxLat = -Infinity;
    for (const p of safePts) {
      minLon = Math.min(minLon, p.lon); maxLon = Math.max(maxLon, p.lon);
      minLat = Math.min(minLat, p.lat); maxLat = Math.max(maxLat, p.lat);
    }
    if (!Number.isFinite(minLon)) return;
    state.map.fitBounds([[minLon, minLat], [maxLon, maxLat]], {
      padding: state.mapFullscreen ? { top: 95, right: 32, bottom: 100, left: 32 } : 38,
      maxZoom: 15.8,
      duration: animate ? 380 : 0,
      bearing: 0,
      pitch: 0,
      essential: true
    });
    const targetName = state.viewMode === 'route'
      ? (state.trip === 'ida' ? 'Isla Canela · viagem completa' : 'Abóboda · viagem completa')
      : (target?.name || 'Destino');
    $('routeModeTarget').textContent = targetName;
    const visibleKm = windowCoords.length > 1 ? buildCumFor(windowCoords).at(-1) : 0;
    $('routeModeMeta').textContent = visibleKm > 0
      ? `${formatKm(visibleKm)} restantes · ${journeyStageText()}`
      : 'Rota restante desde a sua posição';
  }

  async function loadGuidance(force = false) {
    if (!state.navigationActive || state.navLoading) return;
    const targetKey = navigationTargetKey();
    const target = points[targetKey];
    const from = state.current || tripDefs[state.trip].start;
    if (!target) return;

    const now = Date.now();
    const moved = state.navLastFrom ? haversine(from, state.navLastFrom) : Infinity;
    const targetChanged = state.navTargetKey !== targetKey;
    // Em navegação normal não volta a pedir rota a cada fix. Um desvio chama esta função com force=true.
    if (!force && !targetChanged && now - state.navLastFetchAt < 30000 && moved < 0.35) return;

    state.navLoading = true;
    state.navTargetKey = targetKey;
    const token = ++state.navRequestToken;
    $('navStateBadge').className = 'pill warn';
    $('navStateBadge').textContent = 'A calcular';
    $('navFeedback').textContent = `A calcular percurso para ${target.name}…`;

    const coords = `${from.lon},${from.lat};${target.lon},${target.lat}`;
    const url = `${ROUTER}${coords}?overview=full&geometries=geojson&steps=true&alternatives=true`;
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 10000);
      const res = await fetch(url, { signal: ctrl.signal });
      clearTimeout(timer);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      const route = (data.routes || []).filter(r => r?.geometry?.coordinates?.length).sort((a,b) => a.duration - b.duration)[0];
      if (data.code !== 'Ok' || !route?.geometry?.coordinates?.length) throw new Error('Sem percurso');
      if (token !== state.navRequestToken) return;

      state.navRouteCoords = route.geometry.coordinates.map(([lon, lat]) => ({ lat, lon }));
      state.navRouteCumKm = buildCumFor(state.navRouteCoords);
      state.navRouteKm = route.distance / 1000;
      state.navRouteDurationSec = route.duration;
      state.navSteps = parseGuidanceSteps(route);
      state.navLastFetchAt = Date.now();
      state.navLastFrom = { ...from };
      state.spokenStepKey = null;
      drawGuidanceRoute();
      $('navFeedback').textContent = targetKey === 'cacem' ? 'Rota ativa para a paragem no Cacém. Depois, segue pela IC19 para sul.' : (force ? 'Rota recalculada a partir da sua posição atual.' : 'Navegação passo a passo ativa.');
      updateNavigationUi();
      if (state.viewMode === 'route') showRouteOverview(false);
      else if (state.current) followCurrentPosition(false);
    } catch (err) {
      console.warn('Navegação passo a passo indisponível:', err);
      $('navStateBadge').className = 'pill danger';
      $('navStateBadge').textContent = 'Sem rota';
      $('navInstruction').textContent = 'Não foi possível obter instruções';
      $('navRoad').textContent = 'Use “Abrir Waze” para continuar a navegação.';
      $('navFeedback').textContent = 'A navegação interna precisa de internet. A gestão de bateria continua ativa.';
    } finally {
      state.navLoading = false;
    }
  }

  function speakInstruction(text, key) {
    if (!state.voiceEnabled || !state.navigationActive || !('speechSynthesis' in window) || !text) return;
    if (state.spokenStepKey === key) return;
    state.spokenStepKey = key;
    try {
      window.speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(text);
      u.lang = 'pt-PT';
      u.rate = 1.02;
      const voices = window.speechSynthesis.getVoices?.() || [];
      const pt = voices.find(v => /^pt-PT/i.test(v.lang)) || voices.find(v => /^pt/i.test(v.lang));
      if (pt) u.voice = pt;
      window.speechSynthesis.speak(u);
    } catch (_) {}
  }

  function updateNavigationUi() {
    const target = navigationTarget();
    $('navTarget').textContent = target?.name || '—';
    if ($('routeModeTarget')) $('routeModeTarget').textContent = target?.name || '—';

    if (!state.navigationActive) {
      $('navStateBadge').className = 'pill neutral';
      $('navStateBadge').textContent = 'Parada';
      $('navDistanceToTurn').textContent = 'Ative o GPS e inicie a navegação';
      $('navInstruction').textContent = 'Pronto para navegar';
      $('navRoad').textContent = 'O BornTrip escolherá o próximo carregador necessário ou o destino.';
      $('navRemaining').textContent = '—';
      $('navEta').textContent = '—';
      $('navFollowing').textContent = 'A instrução seguinte aparecerá aqui.';
      $('navTurnIcon').textContent = '⬆️';
      clearTurnMarker();
      $('turnHud')?.classList.add('hidden');
      $('navBottomHud')?.classList.add('hidden');
      document.body.classList.remove('bt-nav-road','bt-nav-route');
      $('navRouteOverlay')?.classList.add('hidden');
      return;
    }

    if (!state.navRouteCoords.length || !state.navSteps.length) {
      $('navStateBadge').className = 'pill warn';
      $('navStateBadge').textContent = state.navLoading ? 'A calcular' : 'A iniciar';
      return;
    }

    const pos = state.current || state.navRouteCoords[0];
    const progress = navProgressFor(pos);
    const remaining = Math.max(0, state.navRouteKm - progress);
    const remainingSec = state.navRouteDurationSec * (remaining / Math.max(0.1, state.navRouteKm));
    $('navRemaining').textContent = formatKm(remaining);
    $('navEta').textContent = formatDuration(remainingSec);
    $('navStateBadge').className = 'pill ok';
    $('navStateBadge').textContent = 'Ativa';

    let idx = state.navSteps.findIndex((step, i) => i > 0 && step.progressKm >= progress + 0.025 && step.maneuver?.type !== 'depart');
    if (idx < 0) idx = state.navSteps.length - 1;
    const step = state.navSteps[idx];
    const next = state.navSteps[idx + 1];
    updateRouteRoadLabels(idx);
    const distKm = Math.max(0, step.progressKm - progress);
    const distText = distKm < 1 ? `${Math.max(10, Math.round(distKm * 1000 / 10) * 10)} m` : `${distKm.toFixed(1)} km`;

    $('navDistanceToTurn').textContent = step.maneuver?.type === 'arrive' ? 'Destino' : `Em ${distText}`;
    $('navInstruction').textContent = step.instruction;
    $('navRoad').textContent = step.name || step.ref || (target ? `Rumo a ${target.name}` : '');
    $('navTurnIcon').textContent = step.icon;
    if ($('turnHudIcon')) $('turnHudIcon').textContent = step.icon;
    if ($('turnHudDistance')) $('turnHudDistance').textContent = step.maneuver?.type === 'arrive' ? 'DESTINO' : distText;
    if ($('turnHudRoad')) $('turnHudRoad').textContent = step.name || step.ref || step.instruction || (target ? `Rumo a ${target.name}` : '');
    if ($('turnHudInstruction')) $('turnHudInstruction').textContent = step.name || step.ref ? step.instruction : (target ? `Rumo a ${target.name}` : 'Continue no trajeto');
    if ($('nextTurnHudIcon')) $('nextTurnHudIcon').textContent = next && next.maneuver?.type !== 'arrive' ? next.icon : '◎';
    if ($('nextTurnHudText')) $('nextTurnHudText').textContent = next && next.maneuver?.type !== 'arrive' ? next.instruction : (next ? 'chegada ao destino' : 'continue no trajeto');
    $('turnHud')?.classList.toggle('hidden', state.viewMode !== 'road');
    if ($('routeModeMeta')) $('routeModeMeta').textContent = `${formatKm(remaining)} · ${formatDuration(remainingSec)} · desde a sua posição`;
    updateRouteConnector();
    scheduleNavigationRouteOverlay();
    updateRoadHud();
    $('navFollowing').textContent = next && next.maneuver?.type !== 'arrive'
      ? `Depois: ${next.instruction}`
      : next ? 'Depois: chegada ao destino.' : 'Continue até ao destino.';

    clearTurnMarker();
    const loc = step.maneuver?.location;
    if (state.map && loc && step.maneuver?.type !== 'arrive') {
      state.turnMarker = makeMarker({ lat: loc[1], lon: loc[0] }, step.icon, 'turn');
    }

    const key = `${state.navTargetKey}:${idx}:${Math.round(step.progressKm * 10)}`;
    if (distKm <= 0.75 && step.maneuver?.type !== 'arrive') speakInstruction(`${step.instruction}. Em ${distText}.`, key);
    if (step.maneuver?.type === 'arrive' && remaining < 0.15) speakInstruction('Chegou ao destino.', key);
  }

  function startAutomaticNavigationFromGps() {
    if (!state.current || state.navigationActive || state.autoNavStarted) return;
    state.autoNavStarted = true;
    state.navigationActive = true;
    state.mapFollow = true;
    $('btnNavMode').textContent = '⏹ Parar navegação';
    if ($('btnCenter')) $('btnCenter').textContent = '🛣 Estrada';
    $('navStateBadge').className = 'pill warn';
    $('navStateBadge').textContent = 'A recalcular';
    $('navFeedback').classList.add('route-recalc');
    $('navFeedback').textContent = 'A recalcular a rota desde a sua posição atual…';
    state.lastRerouteAt = Date.now();
    loadGuidance(true).finally(() => {
      $('navFeedback').classList.remove('route-recalc');
      if (state.current) followCurrentPosition(true);
    });
  }

  async function toggleNavigation() {
    if (!state.navigationActive) {
      state.navigationActive = true;
      state.mapFollow = true;
      $('btnNavMode').textContent = '⏹ Parar navegação';
      if ($('btnCenter')) $('btnCenter').textContent = '🛣 Estrada';
      $('navFeedback').textContent = state.current ? 'A iniciar navegação…' : 'Pode iniciar já; ative o GPS para acompanhamento em tempo real.';
      await loadGuidance(true);
      if (state.current) followCurrentPosition(false);
      else enterRoadViewBeforeFix();
      return;
    }
    state.navigationActive = false;
    state.mapFollow = state.gpsWatchId != null;
    state.navRouteCoords = [];
    state.navRouteCumKm = [];
    state.navSteps = [];
    state.navTargetKey = null;
    state.spokenStepKey = null;
    if ('speechSynthesis' in window) window.speechSynthesis.cancel();
    if (state.navRouteLayer) { state.navRouteLayer.remove(); state.navRouteLayer = null; }
    if (state.routeCasingLayer) { state.routeCasingLayer.remove(); state.routeCasingLayer = null; }
    if (state.routeConnectorLayer) { state.routeConnectorLayer.remove(); state.routeConnectorLayer = null; }
    $('navRouteOverlay')?.classList.add('hidden');
    clearTurnMarker();
    clearRouteRoadMarkers();
    $('btnNavMode').textContent = '▶ Iniciar navegação';
    $('navFeedback').textContent = '';
    updateNavigationUi();
    updateRoadHud();
  }

  function toggleVoice() {
    state.voiceEnabled = !state.voiceEnabled;
    $('btnVoice').textContent = state.voiceEnabled ? '🔊 Voz ligada' : '🔇 Voz desligada';
    state.spokenStepKey = null;
    if (!state.voiceEnabled && 'speechSynthesis' in window) window.speechSynthesis.cancel();
    if (state.voiceEnabled) speakInstruction('Navegação por voz ativada.', `voice-${Date.now()}`);
  }

  function maybeRefreshGuidance() {
    if (!state.navigationActive || !state.current) return;

    const targetChanged = state.navTargetKey !== navigationTargetKey();
    if (targetChanged) {
      if (!state.navLoading) {
        state.lastRerouteAt = Date.now();
        $('navFeedback').classList.add('route-recalc');
        $('navFeedback').textContent = 'Destino de navegação alterado: a recalcular rota…';
        loadGuidance(true).finally(() => $('navFeedback').classList.remove('route-recalc'));
      }
      return;
    }

    if (!state.navRouteCoords.length) {
      if (!state.navLoading) loadGuidance(true);
      return;
    }

    const idx = nearestIndexIn(state.navRouteCoords, state.current);
    const offRouteKm = haversine(state.current, state.navRouteCoords[idx]);
    const now = Date.now();

    // Limiar dinâmico: com GPS preciso reage cedo (~40-45 m); com sinal fraco
    // aumenta a tolerância para não recalcular por ruído de localização.
    const accuracyKm = Number.isFinite(state.lastGpsAccuracy) ? state.lastGpsAccuracy / 1000 : 0.02;
    const rerouteThresholdKm = Math.max(0.04, Math.min(0.09, accuracyKm * 2.1));
    updateRouteConnector();
    if (offRouteKm > rerouteThresholdKm &&
        now - state.lastRerouteAt >= state.rerouteCooldownMs &&
        !state.navLoading) {
      state.lastRerouteAt = now;
      $('navStateBadge').className = 'pill warn';
      $('navStateBadge').textContent = 'A recalcular';
      $('navFeedback').classList.add('route-recalc');
      $('navFeedback').textContent = `Saiu do percurso (${Math.round(offRouteKm * 1000)} m). A calcular novo trajeto desde aqui…`;
      loadGuidance(true).finally(() => $('navFeedback').classList.remove('route-recalc'));
      return;
    }

    loadGuidance(false);
  }

  function openChargeApp() {
    const next = state.nextCharge;
    if (!next || next.direct) return;
    const url = next.point.app === 'endesa'
      ? 'https://www.endesa.com/en/electric-mobility'
      : 'https://www.miio.com/';
    window.open(url, '_blank', 'noopener');
  }

  function bind() {
    $('btnIda').addEventListener('click', () => switchTrip('ida'));
    $('btnVolta').addEventListener('click', () => switchTrip('volta'));
    $('btnGps').addEventListener('click', startGps);
    $('btnCenter').addEventListener('click', centerMap);
    $('btnRouteView').addEventListener('click', routeView);
    $('btnFullscreen').addEventListener('click', toggleMapFullscreen);
    $('btnWazeMap').addEventListener('click', openWaze);
    $('btnRecenterOverlay')?.addEventListener('click', () => setViewMode('road', true));
    $('btnOverviewOverlay')?.addEventListener('click', () => setViewMode('route', true));
    $('btnExitFullscreenOverlay')?.addEventListener('click', () => { if (state.mapFullscreen) toggleMapFullscreen(); else setViewMode('road', true); });
    $('btnExitFullscreenBottom')?.addEventListener('click', () => { if (state.mapFullscreen) toggleMapFullscreen(); });
    $('btnBackToRoadOverlay')?.addEventListener('click', () => setViewMode('road', true));
    $('btnNavMode').addEventListener('click', toggleNavigation);
    $('btnVoice').addEventListener('click', toggleVoice);
    $('btnWaze').addEventListener('click', openWaze);
    $('btnSyncBattery').addEventListener('click', () => syncBattery());
    $('btnCharged').addEventListener('click', openChargeDialog);
    $('btnConfirmCharge').addEventListener('click', () => confirmCharge());
    $('btnChargeUnavailable').addEventListener('click', () => toggleCharger($('btnChargeUnavailable').dataset.key));
    $('btnOpenChargeApp').addEventListener('click', openChargeApp);
    $('btnReset').addEventListener('click', resetTrip);

    ['consumption', 'reserve', 'chargeTarget'].forEach(id => {
      $(id).addEventListener('input', () => { saveSettings(); updateAll(); });
    });
    $('startBattery').addEventListener('change', () => {
      const val = clamp(Number($('startBattery').value) || 100, 1, 100);
      if (!state.current && state.anchorProgressKm === 0) {
        state.anchorBattery = val;
        $('realBattery').value = String(Math.round(val));
      }
      saveSettings();
      updateAll();
    });
  }

  function fatalInitError(err) {
    console.error('BornTrip init:', err);
    const banner = $('safetyBanner');
    if (banner) {
      banner.className = 'status-banner danger';
      banner.textContent = 'Não foi possível iniciar totalmente a aplicação. Atualize a página.';
    }
  }

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && state.gpsWatchId != null) { requestFreshGps(); requestWakeLock(); startMotionLoop(); startGpsStaleMonitor(); }
  });
  window.addEventListener('pageshow', () => {
    if (state.gpsWatchId != null) requestFreshGps();
  });
  window.addEventListener('popstate', () => {
    if (state.mapFullscreen) applyMapFullscreen(false);
  });

  document.addEventListener('fullscreenchange', () => {
    if (!document.fullscreenElement && state.mapFullscreen) applyMapFullscreen(false);
  });
  document.addEventListener('webkitfullscreenchange', () => {
    if (!document.webkitFullscreenElement && state.mapFullscreen) applyMapFullscreen(false);
  });

  async function init() {
    loadSettings();
    bind();
    $('btnIda').classList.toggle('active', state.trip === 'ida');
    $('btnVolta').classList.toggle('active', state.trip === 'volta');
    state.anchorBattery = clamp(Number($('startBattery').value) || 100, 1, 100);
    $('realBattery').value = String(Math.round(state.anchorBattery));

    // Primeiro apresenta imediatamente os cálculos, sem depender do mapa ou do router online.
    fallbackRoute();
    updateNavigationUi();
    const routePromise = loadRoute();

    // O mapa é carregado de forma redundante; se falhar, a app continua funcional.
    if (window.BT_MAPLIBRE_READY) await window.BT_MAPLIBRE_READY;
    initMap();
    if (state.map) {
      renderPointMarkers();
      drawRoute();
    }

    await routePromise;
    updateNavigationUi();

    // v14: sem service worker durante a estabilização do GPS. Remove versões antigas
    // para impedir que o iPhone continue a executar JavaScript antigo em cache.
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.getRegistrations().then(regs => Promise.all(regs.map(r => r.unregister()))).catch(() => {});
    }
    if ('caches' in window) {
      caches.keys().then(keys => Promise.all(keys.filter(k => k.startsWith('borntrip-')).map(k => caches.delete(k)))).catch(() => {});
    }
    console.info(`BornTrip ${APP_VERSION}`);
  }

  window.addEventListener('DOMContentLoaded', () => {
    init().catch(fatalInitError);
  });
})();
