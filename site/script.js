const portal = document.querySelector('#portal');
const menuButton = document.querySelector('.menu-button');
const nav = document.querySelector('.topbar nav');
const svgNs = 'http://www.w3.org/2000/svg';
const viewModeKey = 'maritime-radar-view-mode';

function setViewMode(mode, persist = true) {
  const selected = mode === 'complete' ? 'complete' : 'command';
  document.body.classList.toggle('command-mode', selected === 'command');
  document.body.classList.toggle('complete-mode', selected === 'complete');
  byId('command-mode-button')?.setAttribute('aria-pressed', String(selected === 'command'));
  byId('complete-mode-button')?.setAttribute('aria-pressed', String(selected === 'complete'));
  const contextDetails = document.querySelector('.context-details');
  if (contextDetails) contextDetails.open = selected === 'complete';
  const sourceDetails = byId('position-source-details');
  if (sourceDetails) sourceDetails.open = selected === 'complete';
  if (persist) {
    try { localStorage.setItem(viewModeKey, selected); } catch { /* preferência local indisponível */ }
  }
}

menuButton?.addEventListener('click', () => nav?.classList.toggle('nav-open'));
nav?.querySelectorAll('a').forEach((link) => link.addEventListener('click', () => nav.classList.remove('nav-open')));

const byId = (id) => document.getElementById(id);
const setText = (id, value) => { const node = byId(id); if (node) node.textContent = value ?? '—'; };
const clear = (node) => { while (node?.firstChild) node.removeChild(node.firstChild); };
const element = (tag, className, text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};

byId('command-mode-button')?.addEventListener('click', () => setViewMode('command'));
byId('complete-mode-button')?.addEventListener('click', () => setViewMode('complete'));
document.addEventListener('click', (event) => {
  const link = event.target.closest('a[href^="#"]');
  if (!link || link.getAttribute('href') === '#') return;
  const target = document.getElementById(link.getAttribute('href').slice(1));
  if (target?.classList.contains('deep-dive') || target?.closest('.deep-dive')) {
    setViewMode('complete');
    if (target.tagName === 'DETAILS') target.open = true;
  }
});

let initialViewMode = 'command';
try { initialViewMode = localStorage.getItem(viewModeKey) || 'command'; } catch { /* usa o padrão */ }
setViewMode(initialViewMode, false);
const svgElement = (tag, attrs = {}) => {
  const node = document.createElementNS(svgNs, tag);
  Object.entries(attrs).forEach(([key, value]) => node.setAttribute(key, value));
  return node;
};

const number = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 0 });
const money = new Intl.NumberFormat('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const dateTime = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' });
const fullDate = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'long', timeZone: 'UTC' });
const shortDate = new Intl.DateTimeFormat('pt-BR', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' });
let positionContext = null;

const toRadians = (value) => value * Math.PI / 180;
const toDegrees = (value) => value * 180 / Math.PI;
const validCoordinate = (latitude, longitude) => Number.isFinite(latitude) && latitude >= -90 && latitude <= 90 && Number.isFinite(longitude) && longitude >= -180 && longitude <= 180;
const mapToCoordinates = (map) => window.radarPriority.eventGeo({map});

function distanceNm(a, b) {
  const radiusNm = 3440.065;
  const dLat = toRadians(b.latitude - a.latitude);
  const dLon = toRadians(b.longitude - a.longitude);
  const lat1 = toRadians(a.latitude);
  const lat2 = toRadians(b.latitude);
  const value = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;
  return radiusNm * 2 * Math.atan2(Math.sqrt(value), Math.sqrt(1 - value));
}

function bearingDegrees(a, b) {
  const lat1 = toRadians(a.latitude);
  const lat2 = toRadians(b.latitude);
  const dLon = toRadians(b.longitude - a.longitude);
  const y = Math.sin(dLon) * Math.cos(lat2);
  const x = Math.cos(lat1) * Math.sin(lat2) - Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLon);
  return (toDegrees(Math.atan2(y, x)) + 360) % 360;
}

function projectPoint(origin, course, distance) {
  const angular = distance / 3440.065;
  const bearing = toRadians(course);
  const lat1 = toRadians(origin.latitude);
  const lon1 = toRadians(origin.longitude);
  const latitude = Math.asin(Math.sin(lat1) * Math.cos(angular) + Math.cos(lat1) * Math.sin(angular) * Math.cos(bearing));
  const longitude = lon1 + Math.atan2(Math.sin(bearing) * Math.sin(angular) * Math.cos(lat1), Math.cos(angular) - Math.sin(lat1) * Math.sin(latitude));
  return { latitude: toDegrees(latitude), longitude: ((toDegrees(longitude) + 540) % 360) - 180 };
}

function positionAgeLabel(dateTime) {
  const minutes = Math.max(0, (Date.now() - Date.parse(dateTime)) / 60000);
  if (minutes < 90) return `${Math.round(minutes)} min atrás`;
  if (minutes < 1440) return `${Math.round(minutes / 60)} h atrás`;
  return `${Math.round(minutes / 1440)} dias atrás`;
}

function coordinatesLabel(point) {
  const formatDdm = (value, degreeDigits, positive, negative) => {
    const absolute = Math.abs(value);
    const degrees = Math.floor(absolute);
    const minutes = ((absolute - degrees) * 60).toFixed(2).replace('.', ',');
    return `${String(degrees).padStart(degreeDigits, '0')}º${minutes.padStart(5, '0')}' ${value >= 0 ? positive : negative}`;
  };
  return `Lat: ${formatDdm(point.latitude, 2, 'N', 'S')}  Long: ${formatDdm(point.longitude, 3, 'E', 'W')}`;
}

function pointTimestamp(point) {
  const iso = Date.parse(point?.dateTime);
  if (Number.isFinite(iso)) return iso;
  const unix = Number(point?.unixTime);
  if (Number.isFinite(unix)) return unix > 1e12 ? unix : unix * 1000;
  return Date.parse(point?.dateTime);
}

function batteryLabel(state) {
  return ({ GOOD: 'Boa', OK: 'Boa', LOW: 'Baixa', CRITICAL: 'Crítica' }[String(state || '').toUpperCase()] || 'Não informada');
}

function relevanceFor(point, level = 'low', date) {
  return window.radarPriority.proximity(positionContext?.current, point, level, date);
}

function distanceBand(distance) {
  if (!Number.isFinite(distance)) return 'Distância indisponível';
  if (distance <= 250) return `Até 250 MN · ≈ ${number.format(distance)} MN`;
  if (distance <= 750) return `Próximo · ≈ ${number.format(distance)} MN`;
  if (distance <= 1500) return `Regional · ≈ ${number.format(distance)} MN`;
  return `Global · ≈ ${number.format(distance)} MN`;
}

async function resolveSourcePosition(config, sourceKey, sourceLabel) {
  let points = [];
  const endpoint = config?.endpoint || (sourceKey === 'spot'
    ? 'https://spot-vessel-position.maritimospelomundo.workers.dev/api/positions?days=90&limit=2000'
    : sourceKey === 'vesselApi' ? 'https://abdias-public-portals.maritimospelomundo.workers.dev/api/ais' : null);
  if (endpoint) {
    try {
      const response = await fetch(endpoint, { cache: 'no-store', signal: AbortSignal.timeout(10000) });
      if (response.ok) points = (await response.json()).points || [];
    } catch { /* usa o último snapshot publicado */ }
  }
  points = [...points, ...(config?.history || []), config?.lastKnown].filter(Boolean);
  points = points.filter(p => sourceKey !== 'spot' || ![1788355502000,1788382076000,1788385534000].includes(pointTimestamp(p))).filter(window.radarPriority.validPosition)
    .map((point) => ({ ...point, latitude: Number(point.latitude), longitude: Number(point.longitude), sourceKey, sourceLabel }))
    .filter((point) => Number.isFinite(pointTimestamp(point)) && pointTimestamp(point) <= Date.now())
    .sort((a, b) => pointTimestamp(a) - pointTimestamp(b));
  return { current: points.at(-1) || null, points, isLive: Boolean(endpoint && points.length > 1), mapUrl: config?.mapUrl };
}

async function resolvePosition(spotConfig, marineTrafficConfig, vesselApiConfig) {
  const [vesselApi, marineTraffic, spot, shiptrail] = await Promise.all([
    resolveSourcePosition(vesselApiConfig, 'vesselApi', 'VesselAPI'),
    resolveSourcePosition(marineTrafficConfig, 'marineTraffic', 'MarineTraffic'),
    resolveSourcePosition(spotConfig, 'spot', 'SPOT'),
    resolveSourcePosition({endpoint:'https://abdias-public-portals.maritimospelomundo.workers.dev/api/shiptrail-fixes',lastKnown:positionContext?.sourceStates?.shiptrail?.current}, 'shiptrail','Shiptrail')
  ]);
  const sourceRank = {shiptrail:0,spot: 1, marineTraffic: 2, vesselApi: 3};
  const accuracyRank = point => {
    const value = Number(point.accuracyMeters ?? point.accuracy);
    return Number.isFinite(value) && value >= 0 ? 1000000 - value : 0;
  };
  const points = [...vesselApi.points, ...marineTraffic.points, ...spot.points,...shiptrail.points]
    .sort((a, b) => pointTimestamp(a) - pointTimestamp(b) || accuracyRank(a) - accuracyRank(b) || sourceRank[a.sourceKey] - sourceRank[b.sourceKey])
    .filter((point, index, list) => index === 0 || pointTimestamp(point) !== pointTimestamp(list[index - 1]) || point.latitude !== list[index - 1].latitude || point.longitude !== list[index - 1].longitude || point.sourceKey !== list[index - 1].sourceKey);
  if (!points.length) return null;
  const current = points.at(-1);
  const previous = points.at(-2);
  let course = null;
  let speed = null;
  let projected = null;

  return { current, previous, course, speed, projected, sourceStates: { vesselApi, marineTraffic, spot, shiptrail } };
}

function assertData(data) {
  const required = ['schemaVersion', 'generatedAt', 'status', 'spotPosition', 'marineTrafficPosition', 'dailyWatch', 'market', 'alertGroups', 'strategicPassages', 'reportingSystems', 'psc', 'petrobras', 'bunker', 'briefing', 'sources', 'updatePolicy'];
  const missing = required.filter((key) => data?.[key] === undefined);
  if (missing.length) throw new Error(`Campos ausentes: ${missing.join(', ')}`);
  if (data.schemaVersion !== 5) throw new Error('Versão do esquema de dados incompatível.');
  if (!Array.isArray(data.market.benchmarks) || !Array.isArray(data.alertGroups) || !Array.isArray(data.strategicPassages) || !Array.isArray(data.reportingSystems) || !Array.isArray(data.psc.regimes) || !Array.isArray(data.sources)) throw new Error('Listas de dados inválidas.');
}

function renderDailyWatch(dailyWatch) {
  const horizons = byId('horizon-grid');
  clear(horizons);
  dailyWatch.horizons.forEach((item) => {
    const card = element('article', `horizon-card ${item.level}`);
    const head = element('header');
    head.append(element('small', '', item.label), element('b', '', item.value));
    card.append(head, element('p', '', item.summary));
    horizons.append(card);
  });

  const compact = byId('watch-modules');
  const detail = byId('watch-detail-grid');
  clear(compact);
  clear(detail);
  const statusPriority = { high: 4, live: 3, watch: 2, ready: 1 };
  [...dailyWatch.modules].sort((a, b) => (statusPriority[b.status] || 0) - (statusPriority[a.status] || 0)).forEach((item) => {
    const card = element('a', `watch-card status-${item.status}`);
    card.href = safeUrl(item.source.url);
    card.target = '_blank';
    card.rel = 'noreferrer';
    const copy = element('div');
    copy.append(element('small', '', item.label), element('b', '', item.value), element('p', '', item.summary));
    card.append(element('i', '', item.icon), copy);
    compact.append(card);
  });

  dailyWatch.modules.forEach((item) => {
    const full = element('article');
    const head = element('header');
    const labels = element('div');
    labels.append(element('small', '', item.label), element('h3', '', item.value));
    head.append(element('i', '', item.icon), labels);
    const source = element('a', '', `${item.source.name} ↗`);
    source.href = safeUrl(item.source.url);
    source.target = '_blank';
    source.rel = 'noreferrer';
    full.append(head, element('p', '', item.summary), source);
    detail.append(full);
  });
}

function safeUrl(value) {
  try {
    const url = new URL(value, window.location.origin);
    return ['http:', 'https:'].includes(url.protocol) ? url.href : '#';
  } catch {
    return '#';
  }
}

function confidenceLabel(value) {
  return ({ high: 'Confiança alta', medium: 'Confiança média', low: 'Confiança baixa' })[value] || 'Confiança não informada';
}

function renderHeader(data) {
  const generated = new Date(data.generatedAt);
  const stamp = dateTime.format(generated).replace(',', ' ·');
  const alerts = data.alertGroups.flatMap(({ items }) => items);
  const highCount = alerts.filter(({ level }) => level === 'high' || level === 'critical').length;
  setText('snapshot-status', data.status.snapshotLabel);
  setText('snapshot-time', `${stamp} UTC`);
  setText('radar-market-week', data.market.week);
  setText('pulse-status', data.status.label);
  setText('pulse-alerts', `${highCount} ${highCount === 1 ? 'registro' : 'registros'}`);
  setText('pulse-psc', data.psc.pulseLabel);
  setText('pulse-next-review', data.status.nextReview);
  setText('footer-snapshot', `Snapshot · ${stamp} UTC`);
}

function renderMarket(data) {
  const cards = byId('market-cards');
  clear(cards);
  const compact = byId('market-compact');
  clear(compact);
  data.benchmarks.forEach((item, index) => {
    const card = element('article', 'market-card');
    const top = element('div', 'card-topline');
    top.append(element('span', '', String(index + 1).padStart(2, '0')), element('i', '', '◈'));
    const value = element('strong', '', `$ ${number.format(item.value)}`);
    value.append(element('small', '', '/dia'));
    const trend = element('div', 'mini-trend');
    trend.append(element('span', '', data.history.weeks[0]));
    const bar = element('i');
    bar.style.width = `${Math.max(0, Math.min(100, item.trendWidth))}%`;
    trend.append(bar, element('span', '', data.week));
    const footer = element('footer');
    footer.append(element('span', 'confidence', confidenceLabel(item.confidence)), element('span', '', data.sourceLabel));
    card.append(top, element('h3', '', item.segment), element('p', '', item.route), value, trend, footer);
    cards.append(card);

    const compactCard = element('article');
    compactCard.append(element('small', '', item.segment), element('b', '', `$ ${number.format(item.value)}`));
    compact.append(compactCard);
  });

  const spot = data.spotSignal;
  const highlight = element('article', 'market-card highlight-card');
  const top = element('div', 'card-topline');
  top.append(element('span', '', 'SPOT SIGNAL'), element('i', '', '≈'));
  const spotValue = element('strong', '', spot.valueLabel);
  const footer = element('footer');
  footer.append(element('span', 'confidence', spot.confidenceLabel), element('span', '', spot.sourceLabel));
  highlight.append(top, element('h3', '', spot.segment), element('p', '', spot.label), spotValue, element('p', 'highlight-copy', spot.summary), footer);
  cards.append(highlight);
  const spotCompact = element('article');
  spotCompact.append(element('small', '', 'SPOT VLCC'), element('b', '', spot.valueLabel.replace('US$', '$')));
  compact.append(spotCompact);

  setText('index-week', data.week);
  const indices = byId('market-indices');
  clear(indices);
  data.indices.forEach((item) => {
    const change = item.previous ? ((item.value - item.previous) / item.previous) * 100 : 0;
    const wrap = element('div');
    wrap.append(element('small', '', item.name), element('b', '', number.format(item.value)), element('span', change >= 0 ? 'positive' : 'negative', `${change >= 0 ? '↗' : '↘'} ${money.format(Math.abs(change))}%`));
    indices.append(wrap);
  });
  renderChart(data.history);
}

function renderChart(history) {
  const svg = byId('market-chart');
  const legend = byId('chart-legend');
  clear(svg);
  clear(legend);
  const values = history.series.flatMap((series) => series.values);
  const minValue = Math.floor(Math.min(...values) / 10) * 10;
  const maxValue = Math.ceil(Math.max(...values) / 10) * 10;
  const y = (value) => 220 - ((value - minValue) / Math.max(1, maxValue - minValue)) * 180;
  const x = (index) => 50 + (index * 625) / Math.max(1, history.weeks.length - 1);
  for (let i = 0; i < 4; i += 1) {
    const yPos = 40 + i * 60;
    svg.append(svgElement('line', { class: 'grid', x1: 45, y1: yPos, x2: 680, y2: yPos }));
    const label = svgElement('text', { x: 8, y: yPos + 5 });
    label.textContent = number.format(maxValue - (i * (maxValue - minValue)) / 3);
    svg.append(label);
  }
  history.series.forEach((series) => {
    const points = series.values.map((value, index) => `${x(index)},${y(value)}`).join(' ');
    svg.append(svgElement('polyline', { class: series.className, points }));
    legend.append(element('span', `l-${series.className}`, series.name));
  });
  [0, history.weeks.length - 1].forEach((index) => {
    const label = svgElement('text', { x: index === 0 ? 45 : 650, y: 242 });
    label.textContent = history.weeks[index];
    svg.append(label);
  });
}

function renderAlerts(groups) {
  const labels = { critical: 'Crítico', high: 'Alto', medium: 'Moderado', low: 'Baixo' };
  const dotClasses = { critical: 'dot-red', high: 'dot-orange', medium: 'dot-amber', low: 'dot-green' };
  const list = byId('risk-list');
  const points = byId('risk-map-points');
  const filters = byId('alert-filters');
  const rail = byId('risk-rail');
  const globalSituation = byId('global-situation');
  clear(list);
  clear(points);
  clear(filters);
  clear(rail);
  clear(globalSituation);

  const allButton = element('button', 'active', 'Todos');
  allButton.dataset.alertGroup = 'all';
  filters.append(allButton);
  const orderedGroups = groups.map((group) => ({ ...group, items: [...group.items].sort((a, b) => {
    const aGeo = a.geo || mapToCoordinates(a.map);
    const bGeo = b.geo || mapToCoordinates(b.map);
    return relevanceFor(bGeo, b.level, b.date).score - relevanceFor(aGeo, a.level, a.date).score;
  }) })).sort((a, b) => relevanceFor(b.items[0]?.geo || mapToCoordinates(b.items[0]?.map), b.items[0]?.level, b.items[0]?.date).score - relevanceFor(a.items[0]?.geo || mapToCoordinates(a.items[0]?.map), a.items[0]?.level, a.items[0]?.date).score);
  orderedGroups.forEach((group) => {
    const button = element('button', '', `${group.icon} ${group.shortTitle}`);
    button.dataset.alertGroup = group.id;
    filters.append(button);
    const section = element('section', 'alert-group');
    section.dataset.alertGroupPanel = group.id;
    const heading = element('header');
    const titleWrap = element('div');
    titleWrap.append(element('span', 'group-icon', group.icon), element('h3', '', group.title));
    heading.append(titleWrap, element('small', '', `${group.items.length} últimos registros`));
    const description = element('p', 'group-description', group.description);
    section.append(heading, description);

    group.items.forEach((alert, index) => {
      const details = element('details', 'alert-item');
      details.id = `alert-${alert.id}`;
      details.dataset.group = group.id;
      const summary = element('summary');
      const meta = element('span', 'alert-meta');
      const pill = element('span', `risk-pill risk-${alert.level}`);
      pill.append(element('i', dotClasses[alert.level]), document.createTextNode(labels[alert.level] || alert.level));
      const alertGeo = alert.geo || mapToCoordinates(alert.map);
      const relevance = relevanceFor(alertGeo, alert.level);
      meta.append(pill, element('time', '', shortDate.format(new Date(`${alert.date}T00:00:00Z`))), element('small', '', alert.region), element('small', 'distance-label', distanceBand(relevance.distance)));
      const copy = element('span', 'alert-summary-copy');
      copy.append(element('b', '', alert.headline), element('span', '', alert.summary));
      summary.append(meta, copy, element('i', 'expand-mark', '+'));
      const body = element('div', 'alert-detail');
      body.append(element('p', '', alert.details), element('strong', '', `Ação do comandante: ${alert.action}`));
      const source = element('a', '', `${alert.source.name} ↗`);
      source.href = safeUrl(alert.source.url);
      source.target = '_blank';
      source.rel = 'noreferrer';
      body.append(source);
      details.append(summary, body);
      section.append(details);

      const point = element('button', `map-point ${alert.level}`);
      point.type = 'button';
      point.style.left = `${alert.map.x}%`;
      point.style.top = `${alert.map.y}%`;
      point.setAttribute('aria-label', `${group.title}: ${alert.headline}`);
      point.title = `${alert.region} — ${alert.headline}`;
      point.dataset.target = details.id;
      point.dataset.group = group.id;
      point.append(element('i'), element('b', '', index === 0 ? alert.map.label : ''));
      point.addEventListener('click', () => {
        filterGroups(group.id);
        details.open = true;
        details.scrollIntoView({ behavior: 'smooth', block: 'center' });
        details.classList.add('map-selected');
        window.setTimeout(() => details.classList.remove('map-selected'), 1800);
      });
      points.append(point);
    });
    list.append(section);

    const severe = group.items.filter(({ level }) => level === 'critical' || level === 'high').length;
    const railItem = element('a');
    railItem.href = `#alerts-detail`;
    railItem.append(element('small', '', `${group.icon} ${group.shortTitle}`));
    const railValue = element('b', '', `${group.items.length}`);
    if (severe) railValue.append(element('em', '', `${severe} ↑`));
    railItem.append(railValue);
    rail.append(railItem);

    const priority = [...group.items].sort((a, b) => {
      const rank = { critical: 4, high: 3, medium: 2, low: 1 };
      return (rank[b.level] - rank[a.level]) || b.date.localeCompare(a.date);
    })[0];
    if (priority) {
      const globalItem = element('a', `global-alert risk-${priority.level}`);
      globalItem.href = `#alert-${priority.id}`;
      globalItem.append(element('small', '', `${group.icon} ${group.shortTitle}`));
      const copy = element('div');
      copy.append(element('b', '', priority.headline), element('span', '', priority.region));
      globalItem.append(copy, element('time', '', shortDate.format(new Date(`${priority.date}T00:00:00Z`))));
      globalSituation.append(globalItem);
    }
  });
  const filterGroups = (id) => {
    filters.querySelectorAll('button').forEach((button) => button.classList.toggle('active', button.dataset.alertGroup === id));
    list.querySelectorAll('[data-alert-group-panel]').forEach((panel) => panel.hidden = id !== 'all' && panel.dataset.alertGroupPanel !== id);
    points.querySelectorAll('.map-point').forEach((point) => point.hidden = id !== 'all' && point.dataset.group !== id);
  };
  filters.querySelectorAll('button').forEach((button) => button.addEventListener('click', () => filterGroups(button.dataset.alertGroup)));
  const total = orderedGroups.reduce((sum, group) => sum + group.items.length, 0);
  setText('risk-map-scale', `◎ ${total} registros em ${orderedGroups.length} grupos`);
}

function renderPsc(psc) {
  const start = shortDate.format(new Date(`${psc.start}T00:00:00Z`)).toUpperCase();
  const end = shortDate.format(new Date(`${psc.end}T00:00:00Z`)).toUpperCase();
  setText('psc-window', `${start} — ${end}`);
  setText('psc-window-detail', `${start} — ${end}`);
  setText('psc-status', psc.statusLabel);
  setText('psc-mous', psc.mous.join(' + '));
  setText('psc-campaign', psc.campaign);
  setText('psc-description', psc.description);
  setText('psc-note', psc.note);
  const link = byId('psc-link');
  link.href = safeUrl(psc.questionnaireUrl);
  const readiness = byId('psc-readiness');
  clear(readiness);
  psc.readiness.forEach((item) => readiness.append(element('li', '', `✓ ${item}`)));

  const regimes = byId('psc-regime-grid');
  clear(regimes);
  const statusLabels = { active: 'CIC ATIVA', announced: 'ANUNCIADA', unconfirmed: 'NÃO LOCALIZADA', national: 'REGIME NACIONAL' };
  const counts = psc.regimes.reduce((acc, item) => { acc[item.status] = (acc[item.status] || 0) + 1; return acc; }, {});
  const summary = byId('psc-summary');
  clear(summary);
  [
    ['Cobertura', `${psc.regimes.length} regimes`, '9 MoUs + USCG'],
    ['Confirmadas', `${counts.active || 0} ativas`, 'publicação oficial localizada'],
    ['Anunciadas', `${counts.announced || 0}`, 'aguardando detalhes completos'],
    ['Sem confirmação', `${counts.unconfirmed || 0}`, 'não presumir campanha']
  ].forEach(([label, value, note]) => {
    const card = element('article');
    card.append(element('small', '', label), element('b', '', value), element('span', '', note));
    summary.append(card);
  });
  psc.regimes.forEach((item) => {
    const card = element('article', `psc-regime status-${item.status}`);
    const head = element('header');
    const title = element('div');
    title.append(element('small', '', item.region), element('h3', '', item.name));
    head.append(title, element('b', 'status-badge', statusLabels[item.status] || item.status));
    const tanker = element('div', 'tanker-impact');
    tanker.append(element('small', '', 'IMPACTO NO PETROLEIRO'), element('p', '', item.tankerFocus));
    const source = element('a', '', `${item.source.name} ↗`);
    source.href = safeUrl(item.source.url);
    source.target = '_blank';
    source.rel = 'noreferrer';
    card.append(head, element('strong', '', item.campaign), element('p', 'campaign-window', item.window), tanker, source);
    regimes.append(card);
  });
}

function renderPassages(passages) {
  const grid = byId('passage-grid');
  clear(grid);
  const risks = { critical: 'CRÍTICO', high: 'ALTO', medium: 'ATENÇÃO', low: 'ESTÁVEL' };
  const passageGeo = {
    magellan: { latitude: -52.7, longitude: -70.9 }, 'cape-horn': { latitude: -56.0, longitude: -67.3 },
    sunda: { latitude: -5.9, longitude: 105.9 }, malacca: { latitude: 4.0, longitude: 99.5 }, singapore: { latitude: 1.2, longitude: 103.8 },
    suez: { latitude: 30.3, longitude: 32.5 }, hormuz: { latitude: 26.6, longitude: 56.3 }, gibraltar: { latitude: 35.9, longitude: -5.6 },
    'bab-el-mandeb': { latitude: 12.6, longitude: 43.4 }, panama: { latitude: 9.1, longitude: -79.7 }
  };
  const ordered = [...passages].sort((a, b) => relevanceFor(passageGeo[b.id], b.risk).score - relevanceFor(passageGeo[a.id], a.risk).score);
  ordered.forEach((item, index) => {
    const details = element('details', `passage-card risk-${item.risk}`);
    details.id = `passage-${item.id}`;
    if (index < 2) details.open = true;
    const summary = element('summary');
    const title = element('div', 'passage-title');
    const relevance = relevanceFor(passageGeo[item.id], item.risk);
    title.append(element('small', '', item.region), element('h3', '', item.name), element('span', 'distance-label', distanceBand(relevance.distance)));
    const pulse = element('div', 'passage-pulse');
    pulse.append(element('span', 'status-badge', risks[item.risk]), element('b', '', item.trafficLabel), element('small', '', item.trafficTrend));
    summary.append(title, pulse, element('i', 'expand-mark', '+'));
    const body = element('div', 'passage-body');
    const metric = element('div', 'passage-metric');
    metric.append(element('small', '', 'BASE DO TRÁFEGO'), element('p', '', item.trafficBasis));
    const market = element('div');
    market.append(element('small', '', 'GEOECONOMIA / MERCADO'), element('p', '', item.market));
    const geopolitics = element('div');
    geopolitics.append(element('small', '', 'GEOPOLÍTICA / SEGURANÇA'), element('p', '', item.geopolitics));
    const authority = element('div');
    authority.append(element('small', '', 'AUTORIDADE / REPORTE'), element('p', '', `${item.authority} · ${item.reporting}`));
    const focus = element('ul');
    item.masterFocus.forEach((note) => focus.append(element('li', '', note)));
    const source = element('a', '', `${item.source.name} ↗`);
    source.href = safeUrl(item.source.url);
    source.target = '_blank';
    source.rel = 'noreferrer';
    body.append(metric, market, geopolitics, authority, element('small', 'focus-label', 'MASTER FOCUS'), focus, source);
    details.append(summary, body);
    grid.append(details);
  });
}

function signedPercent(value) {
  const numeric = Number(value) || 0;
  return `${numeric > 0 ? '+' : ''}${money.format(numeric)}%`;
}


function renderReporting(systems) {
  const grid = byId('reporting-grid');
  const summary = byId('reporting-summary');
  clear(grid);
  clear(summary);
  const labels = { mandatory: 'OBRIGATÓRIO', voluntary: 'VOLUNTÁRIO', conditional: 'CONDICIONAL' };
  const counts = systems.reduce((acc, item) => { acc[item.type] = (acc[item.type] || 0) + 1; return acc; }, {});
  [['mandatory', 'Obrigatórios'], ['voluntary', 'Voluntários'], ['conditional', 'Condicionais']].forEach(([key, label]) => {
    const card = element('article', `type-${key}`);
    card.append(element('b', '', String(counts[key] || 0)), element('span', '', label));
    summary.append(card);
  });
  systems.forEach((item) => {
    const card = element('article', `report-card type-${item.type}`);
    const head = element('header');
    const title = element('div');
    title.append(element('small', '', item.region), element('h3', '', item.name));
    head.append(title, element('b', 'status-badge', labels[item.type]));
    const rows = element('dl');
    [['Aplica-se', item.appliesTo], ['Quando', item.when], ['Reporte', item.report], ['Autoridade', item.authority]].forEach(([term, value]) => {
      rows.append(element('dt', '', term), element('dd', '', value));
    });
    const source = element('a', '', `${item.source.name} ↗`);
    source.href = safeUrl(item.source.url);
    source.target = '_blank';
    source.rel = 'noreferrer';
    card.append(head, rows, source);
    grid.append(card);
  });
}

function renderPetrobras(data) {
  setText('energy-period', data.periodLabel);
  setText('energy-headline', data.headline);
  setText('energy-summary', data.summary);
  const compact = byId('energy-compact');
  clear(compact);
  const compactItems = [
    data.metrics[0],
    data.metrics[1],
    { label: 'Navios cabotagem', value: data.fleetPlan.metrics.find(({ label }) => label.includes('navios'))?.value || '—' },
    { label: 'PETR4', value: `${data.markets.find(({ ticker }) => ticker === 'PETR4')?.currencySymbol || 'R$'} ${money.format(data.markets.find(({ ticker }) => ticker === 'PETR4')?.price || 0)}` },
    { label: 'PBR', value: `${data.markets.find(({ ticker }) => ticker === 'PBR')?.currencySymbol || 'US$'} ${money.format(data.markets.find(({ ticker }) => ticker === 'PBR')?.price || 0)}` }
  ];
  compactItems.forEach((item) => {
    const card = element('article');
    card.append(element('small', '', item.label), element('b', '', item.value));
    compact.append(card);
  });
  const metrics = byId('energy-metrics');
  clear(metrics);
  data.metrics.forEach((item) => { const wrap = element('div'); wrap.append(element('small', '', item.label), element('b', '', item.value)); metrics.append(wrap); });
  setText('fleet-title', data.fleetPlan.title);
  setText('fleet-summary', data.fleetPlan.summary);
  const fleet = byId('fleet-numbers');
  clear(fleet);
  data.fleetPlan.metrics.forEach((item) => { const wrap = element('div'); wrap.append(element('b', '', item.value), element('span', '', item.label)); fleet.append(wrap); });

  const stocks = byId('stock-grid');
  clear(stocks);
  data.markets.forEach((item) => {
    const card = element('a', 'stock-tile');
    card.href = safeUrl(item.sourceUrl);
    card.target = '_blank';
    card.rel = 'noreferrer';
    const top = element('div');
    top.append(element('b', '', item.ticker), element('small', '', item.market));
    const trend = element('span', item.changePercent >= 0 ? 'positive' : 'negative', `${item.changePercent >= 0 ? '↗' : '↘'} ${money.format(Math.abs(item.changePercent))}%`);
    card.append(top, element('strong', '', `${item.currencySymbol} ${money.format(item.price)}`), trend, element('small', '', `${item.trend} · ${item.capturedAtLabel}`));
    stocks.append(card);
  });

  const operations = byId('operations-grid');
  clear(operations);
  data.operations.forEach((item) => {
    const card = element('article');
    card.append(element('small', '', item.label), element('b', '', item.value), element('span', '', item.comparison));
    operations.append(card);
  });

  const routes = byId('energy-routes');
  clear(routes);
  data.routes.forEach((item) => {
    const details = element('details');
    const summary = element('summary');
    summary.append(element('span', '', `${item.origin} → ${item.destination}`), element('b', '', item.cargo), element('i', 'expand-mark', '+'));
    const body = element('div');
    body.append(element('p', '', item.summary), element('strong', '', item.operationalNote));
    details.append(summary, body);
    routes.append(details);
  });

  const basins = byId('basin-grid');
  clear(basins);
  data.basins.forEach((item) => {
    const details = element('details');
    const summary = element('summary');
    summary.append(element('span', '', item.name), element('small', '', item.status), element('i', 'expand-mark', '+'));
    const body = element('div');
    body.append(element('p', '', item.summary), element('strong', '', item.maritimeImpact));
    details.append(summary, body);
    basins.append(details);
  });

  const developments = byId('energy-developments');
  clear(developments);
  data.developments.forEach((item) => {
    const details = element('details');
    const summary = element('summary');
    summary.append(element('time', '', shortDate.format(new Date(`${item.date}T00:00:00Z`))), element('span', '', item.title), element('i', 'expand-mark', '+'));
    const body = element('div');
    body.append(element('p', '', item.summary), element('strong', '', `Impacto marítimo: ${item.maritimeImpact}`));
    const link = element('a', '', `${item.source.name} ↗`);
    link.href = safeUrl(item.source.url);
    link.target = '_blank';
    link.rel = 'noreferrer';
    body.append(link);
    details.append(summary, body);
    developments.append(details);
  });
}

function renderBunker(items) {
  const grid = byId('bunker-grid');
  const compact = byId('bunker-compact');
  clear(grid);
  clear(compact);
  items.forEach((item) => {
    const card = element('article');
    const info = element('div');
    info.append(element('small', '', item.code), element('h3', '', item.port));
    card.append(element('i', 'icon', '◆'), info, element('b', '', `$${money.format(item.vlsfo)}`), element('span', item.change >= 0 ? 'negative' : 'positive', `${item.change >= 0 ? '+' : '−'}${money.format(Math.abs(item.change))}`));
    grid.append(card);
    const price = element('span');
    price.append(document.createTextNode(item.code), element('b', '', `$${number.format(item.vlsfo)}`));
    compact.append(price);
  });
}

function renderBriefing(briefing) {
  setText('brief-date', fullDate.format(new Date(`${briefing.date}T00:00:00Z`)));
  setText('brief-caution', briefing.caution);
  const grid = byId('brief-compact');
  clear(grid);
  briefing.items.forEach((item) => {
    const card = element('article');
    card.append(element('small', '', item.category), element('h3', '', item.title), element('p', '', item.summary));
    grid.append(card);
  });
}

function renderSources(sources) {
  const table = byId('source-table');
  table.querySelectorAll('a').forEach((item) => item.remove());
  sources.forEach((source) => {
    const link = element('a');
    link.href = safeUrl(source.url);
    link.target = '_blank';
    link.rel = 'noreferrer';
    link.append(element('b', '', source.name), element('span', '', source.scope), element('i', '', source.typeLabel), element('b', '', '↗'));
    table.append(link);
  });
}

function render(data) {
  renderHeader(data);
  renderDailyWatch(data.dailyWatch);
  renderMarket(data.market);
  renderAlerts(data.alertGroups);
  renderPassages(data.strategicPassages);
  renderReporting(data.reportingSystems);
  renderPsc(data.psc);
  renderPetrobras(data.petrobras);
  renderBunker(data.bunker);
  renderBriefing(data.briefing);
  renderSources(data.sources);
  setText('update-policy', data.updatePolicy);
}

function renderPositionPriority(data) {
  const grid = byId('local-priority-grid');
  clear(grid);
  if (!positionContext) {
    setText('position-priority-title', 'Posição indisponível');
    setText('local-priority-note', 'O panorama global permanece disponível');
    setText('position-source-summary', 'Nenhuma posição válida recebida');
    return;
  }
  const { current, course, speed, projected, sourceStates } = positionContext;
  setText('position-priority-title', data.spotPosition?.vesselName || 'Meu navio');
  setText('position-source-label', `POSIÇÃO MAIS RECENTE · ${current.sourceLabel.toUpperCase()}`);
  setText('spot-position-time', `${dateTime.format(new Date(pointTimestamp(current)))} UTC · ${positionAgeLabel(current.dateTime)}`);
  setText('spot-position-coordinates', coordinatesLabel(current));
  setText('spot-position-projection', 'Última posição observada');
  const stale = Date.now() - pointTimestamp(current) > 86400000;
  const warning = byId('position-age-warning');
  warning.hidden = !stale;
  warning.textContent = stale ? 'Posição com mais de 24 h. Prioridades calculadas a partir do último ponto disponível.' : '';
  setText('position-source-summary', `Fonte ativa: ${current.sourceLabel} · ${positionAgeLabel(current.dateTime)}`);
  const mapLink = byId('spot-map-link');
  mapLink.href = safeUrl('https://shiptrail.io/vessel/710032990-abdias-nascimento');
  mapLink.textContent = 'Abrir Shiptrail ↗';
  setText('local-priority-note', `Base: ${current.sourceLabel} · faixa de distância → gravidade → atualidade. Distâncias aproximadas às áreas dos eventos.`);

  const renderSource = (key, state) => {
    const prefix = key === 'shiptrail' ? 'shiptrail' : key === 'spot' ? 'spot' : key === 'vesselApi' ? 'vesselapi' : 'marine';
    const card = byId(`${prefix}-source-card`);
    const isCurrent = current.sourceKey === key;
    card?.classList.toggle('is-current', isCurrent);
    setText(`${prefix}-source-status`, state.current ? (isCurrent ? 'Mais recente' : 'Disponível') : 'Aguardando');
    setText(`${prefix}-source-coordinates`, state.current ? coordinatesLabel(state.current) : 'Nenhuma posição recebida');
    setText(`${prefix}-source-time`, state.current ? `${dateTime.format(new Date(pointTimestamp(state.current)))} UTC · ${positionAgeLabel(state.current.dateTime)}` : 'Aguardando o primeiro registro válido');
  };
  renderSource('shiptrail', sourceStates.shiptrail);
  renderSource('vesselApi', sourceStates.vesselApi);
  renderSource('marineTraffic', sourceStates.marineTraffic);
  renderSource('spot', sourceStates.spot);
  setText('spot-source-battery', `Bateria: ${batteryLabel(sourceStates.spot.current?.batteryState)}`);
  setText('marine-source-event', sourceStates.marineTraffic.current?.eventType || sourceStates.marineTraffic.current?.messageType || 'Posição / chegada / saída');

  const alertCandidates = data.alertGroups.flatMap((group) => group.items.map((item) => ({
    type: group.shortTitle,
    icon: group.icon,
    id: item.id,
    title: item.headline,
    region: item.region,
    date: item.date,
    action: item.action,
    level: item.level,
    href: `#alert-${item.id}`,
    ...relevanceFor(item.geo || mapToCoordinates(item.map), item.level, item.date)
  })));
  const candidates = alertCandidates.sort((a, b) => b.score - a.score).slice(0, 5);
  candidates.forEach((item, index) => {
    const card = element('a', `local-priority-card risk-${item.level}`);
    card.href = item.href;
    card.append(element('span', 'local-rank', String(index + 1).padStart(2, '0')));
    const copy = element('div');
    copy.append(element('small', '', `${item.icon} ${item.type}`), element('b', '', item.title), element('span', '', `${item.region} · ${item.date}`), element('p', 'local-action', item.action));
    card.append(copy, element('em', '', distanceBand(item.distance)));
    grid.append(card);
  });


}

async function loadRadar() {
  const message = byId('data-message');
  try {
    const response = await fetch('data/latest.json', { cache: 'no-store' });
    if (!response.ok) throw new Error(`Falha HTTP ${response.status}`);
    const data = await response.json();
    assertData(data);
    positionContext = await resolvePosition(data.spotPosition, data.marineTrafficPosition, data.vesselApiPosition);
    const oceanPanel = document.getElementById('passage-ocean');
    if(oceanPanel&&!oceanPanel.dataset.connected){
      oceanPanel.dataset.connected='1';
      import('./ocean-panel.mjs?v=operation2').then(ui=>{
        ui.mount(oceanPanel,'https://abdias-corredor.gps-seafarer.chatgpt.site/api/passage');
      }).catch(()=>{delete oceanPanel.dataset.connected;oceanPanel.textContent='Correntes indisponíveis'});
    }
    renderPositionPriority(data);
    render(data);
    window.maritimeCommandSummary = window.buildCommandSummary(data, positionContext?.current);
    renderCommandSummary(window.maritimeCommandSummary);
    renderIndiaNavigation(data);
    window.dispatchEvent(new CustomEvent('maritime-command-summary-ready', { detail: window.maritimeCommandSummary }));
    message.hidden = true;
    portal.setAttribute('aria-busy', 'false');
  } catch (error) {
    portal.setAttribute('aria-busy', 'false');
    message.classList.add('data-error');
    message.textContent = 'Não foi possível carregar a atualização do radar. Os dados não serão exibidos até que a fonte seja validada.';
    setText('snapshot-status', 'Dados indisponíveis');
    setText('snapshot-time', error.message);
  }
}

loadRadar();
setInterval(loadRadar, 5 * 60 * 1000);

function renderCommandSummary(summary) {
  const add = (id, label, title, text, href) => {
    const card = element(href ? 'a' : 'article', 'summary-item');
    if (href) card.href = href;
    card.append(element('small', '', label), element('b', '', title), element('p', '', text));
    byId(id).append(card);
  };
  ['commander-summary', 'critical-summary', 'passage-summary', 'psc-active-summary', 'energy-operational-summary', 'fuel-summary'].forEach(id => clear(byId(id)));
  summary.commanderBrief.items.forEach(i => add('commander-summary', i.category, i.title, i.summary));
  summary.criticalAlerts.filter(i => !summary.nearbyAlerts.slice(0,3).some(n => n.id === i.id)).slice(0,2).forEach(i => add('critical-summary', `${i.level === 'critical' ? 'CRÍTICO' : 'ALTO'} · ${i.date} · ${distanceBand(i.distanceNm ?? Infinity)}`, i.headline, i.action, `#alert-${i.id}`));
  if (!summary.criticalAlerts.length) add('critical-summary', 'SNAPSHOT', 'Sem alertas altos ou críticos', 'Consulte todos os alertas no modo Completo.', '#alerts-detail');
  if (summary.criticalAlerts.length) add('critical-summary', 'COBERTURA GLOBAL', `${summary.criticalAlerts.length} alertas altos / críticos no radar`, 'Abrir a lista completa com ações e fontes.', '#alerts-detail');
  summary.passageRisks.slice(0,2).forEach(i => add('passage-summary', `${i.risk === 'critical' ? 'CRÍTICO' : 'ALTO'} · ${distanceBand(i.distanceNm ?? Infinity)}`, `${i.name} · tráfego: ${i.trafficLabel}`, i.action, `#passage-${i.id}`));
  if (!summary.passageRisks.length) add('passage-summary', 'PASSAGENS', 'Sem riscos altos ou críticos no snapshot', 'Verificar condições da viagem.', '#passages-detail');
  if (summary.passageRisks.length > 2) add('passage-summary', 'PASSAGENS', `Mais ${summary.passageRisks.length - 2} riscos altos / críticos`, 'Ver todas as passagens.', '#passages-detail');
  const campaigns = new Map();
  summary.activePsc.forEach(i => { const key = `${i.campaign} · ${i.window}`; if (!campaigns.has(key)) campaigns.set(key, []); campaigns.get(key).push(i); });
  campaigns.forEach((items, key) => add('psc-active-summary', 'PSC · CAMPANHA ATIVA', key, `${items.map(i => i.name).join(' · ')}. ${items[0].tankerFocus}`, '#psc-detail'));
  if (!campaigns.size) add('psc-active-summary', 'PSC', 'Nenhuma campanha ativa confirmada', 'Consultar regimes e anúncios.', '#psc-detail');
  summary.energyOperations.forEach(i => add('energy-operational-summary', i.date, i.title, i.action, '#petrobras-detail'));
  add('energy-operational-summary', 'TRANSPETRO', summary.transpetro.title, summary.transpetro.operationalImpact, '#petrobras-detail');

  add('fuel-summary', 'VLSFO · US$/t · INDICATIVO', summary.bunker.items.map(i => `${i.code} $${number.format(i.vlsfo)}`).join(' · '), `${summary.bunker.sourceLabel}. ${summary.bunker.note}`, '#bunker-detail');
  const market = byId('market-compact');
  market.append(element('small', 'market-provenance', `${summary.tankerMarket.sourceLabel} · referências, não fixtures`));
}


/* India regional reference. Public official sources only; no internal email data. */
const indiaPorts = [
 ['Vadinar',22.45,69.71],['Sikka',22.43,69.82],['Kandla / Deendayal',23.00,70.22],
 ['Mundra',22.74,69.70],['Mumbai',18.93,72.84],['JNPT / Nhava Sheva',18.95,72.95],
 ['Mormugao / Goa',15.41,73.80],['New Mangalore',12.92,74.81],['Kochi / Cochin',9.97,76.26],
 ['Tuticorin / Thoothukudi',8.75,78.20],['Chennai',13.10,80.30],['Ennore / Kamarajar',13.25,80.33],
 ['Kattupalli',13.31,80.34],['Krishnapatnam',14.25,80.13],['Visakhapatnam',17.69,83.30],
 ['Paradip',20.26,86.68],['Dhamra',20.79,86.96],['Haldia',22.02,88.09],
 ['Kolkata',22.54,88.31],['Port Blair',11.67,92.75]
];
function indiaVoyageState(data, current, manual = '', now = Date.now()) {
 const raw = data.voyage?.destination ?? data.destination ?? data.marineTrafficPosition?.destination ?? data.marineTrafficPosition?.lastKnown?.destination;
 const text = typeof raw === 'string' ? raw : [raw?.name,raw?.country,raw?.countryCode,raw?.unlocode].filter(Boolean).join(' ');
 const normalized = text.normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase();
 const matched = indiaPorts.find(p => p[0].toLowerCase().split(' / ').some(n => normalized.includes(n)));
 const manualPort = indiaPorts.find(p => p[0] === manual);
 const confirmed = Boolean(manualPort || matched || /\b(india|in[a-z]{3})\b/i.test(normalized));
 const port = manualPort || matched;
 const valid = current && typeof current.latitude === 'number' && typeof current.longitude === 'number' && validCoordinate(current.latitude,current.longitude);
 const age = current ? now - pointTimestamp(current) : Infinity;
 const fresh = valid && Number.isFinite(age) && age >= 0 && age <= 86400000;
 const distance = valid && port ? distanceNm(current,{latitude:port[1],longitude:port[2]}) : Infinity;
 return { confirmed, port, distance, fresh, active:confirmed && fresh && distance <= 1500, close:confirmed && fresh && distance <= 500 };
}
function renderIndiaNavigation(data) {
 let section = byId('navigation-areas-detail');
 if (!section) {
  section = element('section','deep-dive'); section.id='navigation-areas-detail';
  const heading=element('div','section-heading');
  heading.append(element('p','','ÁREAS DE NAVEGAÇÃO'),element('h2','','Oceano Índico · Índia'));
  const details=element('details','passage-card'); details.id='india-navigation';
  details.append(element('summary','','Índia · navegação, trânsito e preparação para portos'));
  const body=element('div','passage-body');
  body.append(element('p','','Referência revista em 23/10/2026. Regras costeiras também podem alcançar trânsito sem escala; não limitar sua aplicação automaticamente a 12 MN.'));
  const label=element('label','','Viagem para a Índia: ');
  const select=element('select'); select.id='india-destination'; select.setAttribute('aria-label','Destino da viagem para a Índia');
  const auto=element('option','','Automático · destino informado ao Radar'); auto.value='';select.append(auto);
  indiaPorts.forEach(p=>{const option=element('option','',p[0]);option.value=p[0];select.append(option);});
  try {select.value=localStorage.getItem('radar-india-destination')||'';} catch {}
  select.addEventListener('change',()=>{try {localStorage.setItem('radar-india-destination',select.value);}catch{} renderIndiaNavigation(window.indiaRadarData);});
  label.append(select);body.append(label,element('p','coverage-note','A seleção manual fica neste navegador. Automático usa somente o destino explícito da viagem; nunca porto anterior, rumo ou proximidade isolada. Alterar para Automático ao encerrar a viagem.'));
  const status=element('p');status.id='india-context-status';body.append(status);
  const groups=[
   ['Entrada, trânsito e documentos','Confirmar com agente/armador o enquadramento nas Coastal Waters Rules 2026, seguro e segurança financeira aplicáveis, certificado de classe IACS/RO e limiar de idade por tipo de navio. Não aplicar automaticamente o limiar de petroleiro de produtos a um petroleiro de óleo cru. Para escala, confirmar os documentos e prazo de pré-chegada; preparar envio com pelo menos 48 h conforme instruções portuárias.'],
   ['Salvamento e resposta à poluição','A Circular DGMA 69/2026 prevê transição até 01/04/2027 para requisitos adicionais de classe e contratos de salvamento/resposta à poluição dos navios abrangidos. Confirmar elegibilidade da viagem à transição, prestadores aprovados e contratos com o armador/agente. Após o prazo, exigir nova verificação de cumprimento e de eventuais alterações oficiais.'],
   ['Comunicações por satélite · declaração e custódia','Aplicar DGS Order 02/2026 e 09/2023: declarar todos os portáteis do navio e da tripulação no PANS, com marca, modelo e IMEI/ESN. Equipamento pessoal fora do GMDSS não pode ser usado nas águas costeiras indianas; recolher sob custódia do Comandante e apresentar para lacração quando aplicável. Thuraya continua proibido. Iridium GMDSS/RMSS aprovado é permitido para socorro e segurança, sob as condições da norma. Não desligar indiscriminadamente equipamentos obrigatórios de segurança; confirmar licenças e autorizações.'],
   ['Plásticos descartáveis · navio de bandeira estrangeira','Preparar lista específica e plano de implementação a bordo (SIP), verificar itens abrangidos e exceções da Ordem 05/2019, adendo e FAQ revisão 3. Itens proibidos podem permanecer armazenados nos locais identificados, sem uso durante a permanência em local/porto indiano. Preparar segregação antes da entrada e registrar data, hora, posição e local de guarda conforme procedimento e orientação do agente. A FAQ oficial esclarece que instalações portuárias indianas podem receber esses resíduos: confirmar disponibilidade e recibo; não reproduzir a proibição geral de entrega do e-mail antigo.'],
   ['Evidências para a chegada','Reunir confirmações do agente, seguros, classe e contratos aplicáveis; PANS e protocolo; inventário/custódia dos satcom pessoais; briefing da tripulação; SIP e registros de resíduos. Em Vadinar, confirmar separadamente os requisitos atuais de amarração/pull-back e reduções de manifold na aceitação do terminal.']
  ];
  groups.forEach(([title,copy])=>{const group=element('div');group.append(element('h3','',title),element('p','',copy));body.append(group);});
  const sources=[
   ['DGMA · Circular 69/2026','https://www.dgma.gov.in/download/1791979885_6acf716d1314e_dgma-circular-no-69-of-2026-coastal-entry-rules-2026-6-mnths-extension-for-compliance.pdf'],
   ['DGS · Satcom Order 02/2026','https://dgma.gov.in/download/1773294531_69b253c339144_dgs-order-02-of-2026.pdf'],
   ['DGS · Plásticos FAQ revisão 3','https://dgshipping.gov.in/WriteReadData/News/202006290504475495235FAQ_29062020.pdf']
  ];
  sources.forEach(([name,url])=>{const p=element('p');const a=element('a','',name+' ↗');a.href=url;a.target='_blank';a.rel='noreferrer';p.append(a);body.append(p);});
  body.append(element('p','coverage-note','O limiar de 1.500 MN é critério de apresentação do painel, não limite jurídico. Distância geodésica aproximada ao porto selecionado, não distância navegável/rota. Para trânsito sem destino indiano, consultar este grupo durante o planejamento.'));
  details.append(body);section.append(heading,details);byId('passages-detail').after(section);
 }
 window.indiaRadarData=data;
 const state=indiaVoyageState(data,positionContext?.current,byId('india-destination').value);
 setText('india-context-status',!state.confirmed?'Destino indiano não informado ao Radar: referência disponível sem aviso no resumo.':!state.port?'Destino Índia reconhecido; identificar o porto para calcular distância.':!state.fresh?'Posição ausente ou com mais de 24 h: destaque automático suspenso.':state.port[0]+' · aproximadamente '+number.format(state.distance)+' MN · '+(state.active?'preparação regional ativa':'sem destaque; fora de 1.500 MN'));
 byId('india-voyage-notice')?.remove();
 if(state.active){
  const notice=element('a','summary-item');notice.id='india-voyage-notice';notice.href='#india-navigation';
  notice.append(element('small','','ÍNDIA · '+number.format(state.distance)+' MN'),element('b','',state.close?'Preparação de chegada · revisar evidências':'Próximo destino · requisitos da Índia'),element('p','','Conferir PANS/satcom, plásticos, documentos e contratos aplicáveis. Abrir orientações regionais.'));
  byId('passage-summary').append(notice);
 }
}
