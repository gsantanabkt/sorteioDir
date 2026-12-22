const $ = id => document.getElementById(id);
const state = { people: [], draws: [], wins: {}, total: 0 };
const peopleDialog = $('people-dialog');
const resultDialog = $('celebration');
const resetDialog = $('reset-dialog');
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
const dateFormat = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short' });
const wheelTurns = 20;
const wheelAcceleration = 450;
const wheelCruise = 4_800;
const wheelBraking = 7_250;
let busy = false;
let resetting = false;
let loaded = false;
let historyRevision = 0;
let requestId;
let rotation = 0;
let wheelAudio;
let editing;
let selectedPhoto;
let photoJob = 0;
let confettiFrame;

function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', 'icon');
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS(svg.namespaceURI, 'use');
  use.setAttribute('href', `#${name}`);
  svg.append(use);
  return svg;
}

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function avatar(person, preview) {
  const frame = element('span', 'avatar');
  frame.setAttribute('aria-hidden', 'true');
  const initials = person?.name.trim().split(/\s+/).filter(Boolean).slice(0, 2).map(part => [...part][0]).join('');
  frame.append(initials ? initials.toLocaleUpperCase('pt-BR') : icon('user'));
  const src = preview === undefined && person?.hasPhoto
    ? `/api/people/${person.id}/photo?v=${encodeURIComponent(person.version)}`
    : preview;
  if (src) {
    const image = element('img');
    image.alt = '';
    image.addEventListener('error', () => image.remove(), { once: true });
    image.src = src;
    frame.append(image);
  }
  return frame;
}

function empty(target, symbol, title, detail) {
  const content = element('div', 'empty');
  content.append(icon(symbol), element('strong', '', title));
  if (detail) content.append(element('span', '', detail));
  target.replaceChildren(content);
}

async function api(path, method = 'GET', data) {
  const options = { method, cache: 'no-store' };
  if (data) {
    options.headers = { 'Content-Type': 'application/json' };
    options.body = JSON.stringify(data);
  }
  const response = await fetch(path, options);
  const result = await response.json();
  if (!response.ok) throw new Error(result.error ?? 'Não foi possível concluir a operação.');
  return result;
}

function announce(message = '') {
  $('notice').textContent = message;
  $('notice').hidden = !message;
}

function renderWheel(people) {
  const canvas = $('wheel');
  const context = canvas.getContext('2d');
  const radius = canvas.width / 2;
  const count = people.length || 8;
  const arc = Math.PI * 2 / count;
  const colors = people.length
    ? ['#703ac0', '#206f83', '#a23e65', '#815224', '#3d52a7', '#267856', '#954c9d', '#3d638e']
    : ['#6d37ad', '#43266e', '#9b6bd1', '#512d83', '#7844b8', '#3b245f'];
  context.clearRect(0, 0, canvas.width, canvas.height);
  context.save();
  context.translate(radius, radius);
  const origin = -Math.PI / 2 - arc / 2;
  for (let index = 0; index < count; index++) {
    const angle = origin + index * arc;
    context.beginPath();
    context.moveTo(0, 0);
    context.arc(0, 0, radius, angle, angle + arc);
    context.closePath();
    context.fillStyle = colors[index % colors.length];
    context.fill();
    context.strokeStyle = '#eadbff99';
    context.lineWidth = 3;
    context.stroke();
    if (!people.length) continue;
    context.save();
    const center = angle + arc / 2;
    const leftSide = Math.cos(center) < -0.001;
    context.rotate(center + (leftSide ? Math.PI : 0));
    const fontSize = Math.max(11, Math.min(54, Math.floor(1250 / count)));
    context.font = `700 ${fontSize}px "Segoe UI", system-ui, sans-serif`;
    context.textAlign = leftSide ? 'start' : 'end';
    context.textBaseline = 'middle';
    context.fillStyle = '#ffffff';
    context.shadowColor = '#281641';
    context.shadowBlur = 6;
    let name = people[index].name;
    const labelWidth = radius * 0.61;
    if (context.measureText(name).width > labelWidth) {
      const letters = [...name];
      while (letters.length && context.measureText(`${letters.join('')}…`).width > labelWidth) letters.pop();
      name = `${letters.join('')}…`;
    }
    context.fillText(name, (leftSide ? -1 : 1) * (radius - 76), 0);
    context.restore();
  }
  const light = context.createRadialGradient(0, 0, 16, 0, 0, radius);
  light.addColorStop(0, '#1d0e35a0');
  light.addColorStop(.42, '#1d0e3500');
  light.addColorStop(.83, '#ffffff00');
  light.addColorStop(1, '#1d0e355d');
  context.beginPath();
  context.arc(0, 0, radius, 0, Math.PI * 2);
  context.fillStyle = light;
  context.fill();
  for (let tick = 0; tick < 24; tick++) {
    const angle = -Math.PI / 2 + tick * Math.PI / 12;
    const major = tick % 6 === 0;
    context.beginPath();
    context.arc(Math.cos(angle) * (radius - 24), Math.sin(angle) * (radius - 24),
      tick === 0 ? 13 : major ? 7 : 4, 0, Math.PI * 2);
    context.fillStyle = tick === 0 ? '#ffe2a6' : major ? '#e8cfff' : '#d6b7f680';
    context.fill();
  }
  context.restore();
  canvas.setAttribute('aria-label', people.length
    ? `Participantes da roleta: ${people.map(person => person.name).join(', ')}`
    : 'Roleta sem participantes');
}

function rankingRows(target, rows, preview = false) {
  if (!rows.length) {
    empty(target, 'trophy', 'Nenhuma vitória registrada', 'O ranking começa com o primeiro sorteio.');
    return;
  }
  let place = 0;
  const nodes = rows.slice(0, preview ? 3 : rows.length).map(({ person, count }, index) => {
    if (index === 0 || count !== rows[index - 1].count) place = index + 1;
    const row = element('div', 'result-row');
    row.append(element('span', `place${place === 1 ? ' first' : ''}`, `${place}º`),
      avatar(person), element('strong', 'result-name', person.name),
      element('span', 'result-meta win-count', `${count} ${count === 1 ? 'vitória' : 'vitórias'}`));
    return row;
  });
  target.replaceChildren(...nodes);
}

function renderResults() {
  const byId = new Map(state.people.map(person => [person.id, person]));
  const ranking = state.people.map(person => ({ person, count: state.wins[person.id] ?? 0 }))
    .filter(row => row.count > 0)
    .sort((a, b) => b.count - a.count || a.person.name.localeCompare(b.person.name, 'pt-BR'));
  rankingRows($('ranking-preview'), ranking, true);
  rankingRows($('ranking-full'), ranking);
  $('draw-count').textContent = `${state.total} ${state.total === 1 ? 'sorteio' : 'sorteios'}`;
  if (!state.draws.length) {
    empty($('history'), 'clock', 'Nenhum sorteio realizado', 'Os ganhadores das próximas rodadas vão aparecer aqui.');
    $('throne-portrait').replaceChildren();
    $('throne-portrait').hidden = true;
    $('winner-caption').replaceChildren(element('strong', '', 'O trono está vazio'),
      element('span', '', 'O próximo ganhador vai aparecer aqui.'));
    return;
  }
  const rows = state.draws.map(draw => {
    const person = byId.get(draw.winnerId);
    const row = element('div', 'result-row');
    const time = element('time', 'result-meta', dateFormat.format(new Date(draw.drawnAt)));
    time.dateTime = draw.drawnAt;
    row.append(avatar(person), element('strong', 'result-name', person?.name ?? 'Colaborador'), time);
    return row;
  });
  $('history').replaceChildren(...rows);
  const last = state.draws[0];
  const winner = byId.get(last.winnerId);
  if (winner) {
    $('throne-portrait').replaceChildren(icon('crown'), avatar(winner));
    $('throne-portrait').hidden = false;
    $('winner-caption').replaceChildren(element('strong', '', winner.name),
      element('span', '', dateFormat.format(new Date(last.drawnAt))));
  }
}

function renderRoster() {
  if (!state.people.length) {
    empty($('roster'), 'users', 'Nenhum colaborador cadastrado', 'Adicione o primeiro nome para liberar a roleta.');
    return;
  }
  const rows = state.people.map(person => {
    const row = element('div', 'result-row');
    const edit = element('button', 'text-button', 'Editar');
    edit.type = 'button';
    edit.setAttribute('aria-label', `Editar ${person.name}`);
    edit.addEventListener('click', () => openForm(person));
    row.append(avatar(person), element('span', 'result-name', person.name), edit);
    return row;
  });
  $('roster').replaceChildren(...rows);
}

function renderControls() {
  const count = state.people.length;
  $('participant-count').textContent = `${count} ${count === 1 ? 'participante' : 'participantes'}`;
  $('wheel-status').textContent = busy ? 'Sorteando' : count ? 'Pronta para girar' : loaded ? 'Aguardando equipe' : 'Carregando';
  $('draw').disabled = !count || busy || resetting;
  $('draw').lastElementChild.textContent = busy ? 'Sorteando…' : 'Girar roleta';
  $('open-people').disabled = busy || !loaded;
  $('open-reset').disabled = !state.total || busy || resetting;
  $('wheel-help').hidden = !loaded || count !== 0;
}

function render() {
  renderWheel(state.people);
  renderControls();
  renderResults();
  renderRoster();
}

async function refresh() {
  const revision = historyRevision;
  const snapshot = await api('/api/state');
  if (revision !== historyRevision) return;
  Object.assign(state, snapshot);
  loaded = true;
  render();
}

async function resetHistory() {
  if (busy || resetting) return;
  resetting = true;
  historyRevision++;
  $('reset-error').hidden = true;
  $('confirm-reset').disabled = $('cancel-reset').disabled = true;
  renderControls();
  try {
    Object.assign(state, await api('/api/draws/reset', 'POST', {}));
    requestId = undefined;
    resetDialog.close();
    render();
  } catch (error) {
    $('reset-error').textContent = error.message;
    $('reset-error').hidden = false;
  } finally {
    resetting = false;
    $('confirm-reset').disabled = $('cancel-reset').disabled = false;
    renderControls();
  }
}

function navigate() {
  const pages = ['roleta', 'ranking', 'historico'];
  const hash = location.hash.slice(1);
  const current = pages.includes(hash) ? hash : 'roleta';
  for (const page of pages) {
    $(`page-${page}`).hidden = current !== page;
    const link = document.querySelector(`[data-page="${page}"]`);
    if (current === page) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
}

function openRoster() {
  photoJob++;
  $('person-form').hidden = true;
  $('roster-view').hidden = false;
  renderRoster();
  if (!peopleDialog.open) peopleDialog.showModal();
}

function setFormError(message = '') {
  $('form-error').textContent = message;
  $('form-error').hidden = !message;
}

function renderPhoto() {
  const person = { ...editing, name: $('person-name').value };
  $('photo-preview').replaceChildren(avatar(person, selectedPhoto));
  $('remove-photo').hidden = !(selectedPhoto ?? (selectedPhoto === undefined && editing?.hasPhoto));
}

function openForm(person = null) {
  editing = person;
  selectedPhoto = undefined;
  $('person-form').reset();
  $('person-form-title').textContent = person ? 'Editar colaborador' : 'Novo colaborador';
  $('person-name').value = person?.name ?? '';
  setFormError();
  renderPhoto();
  $('roster-view').hidden = true;
  $('person-form').hidden = false;
  $('save-person').disabled = false;
  $('person-name').focus();
}

async function selectPhoto() {
  const file = $('photo').files[0];
  if (!file) return;
  const job = ++photoJob;
  setFormError();
  $('save-person').disabled = true;
  try {
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || file.size > 20_000_000) {
      throw new Error('Escolha um arquivo JPEG, PNG ou WebP de até 20 MB.');
    }
    const bitmap = await createImageBitmap(file);
    try {
      const squareSize = Math.min(bitmap.width, bitmap.height);
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = Math.min(squareSize, 480);
      const context = canvas.getContext('2d');
      context.fillStyle = '#291c39';
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(bitmap, (bitmap.width - squareSize) / 2, (bitmap.height - squareSize) / 2,
        squareSize, squareSize, 0, 0, canvas.width, canvas.height);
      if (job === photoJob) {
        selectedPhoto = canvas.toDataURL('image/jpeg', 0.88);
        renderPhoto();
      }
    } finally {
      bitmap.close();
    }
  } catch (error) {
    if (job === photoJob) setFormError(error.message || 'Não foi possível abrir a foto.');
  } finally {
    if (job === photoJob) $('save-person').disabled = false;
  }
}

async function savePerson(event) {
  event.preventDefault();
  if ($('save-person').disabled) return;
  setFormError();
  $('save-person').disabled = true;
  const personId = editing?.id;
  const data = { name: $('person-name').value };
  if (selectedPhoto !== undefined) data.photo = selectedPhoto;
  const job = ++photoJob;
  try {
    const saved = await api(personId ? `/api/people/${personId}` : '/api/people', personId ? 'PATCH' : 'POST', data);
    state.people = [...state.people.filter(person => person.id !== saved.id), saved].sort((a, b) => a.id - b.id);
    render();
    if (peopleDialog.open && job === photoJob) openRoster();
  } catch (error) {
    if (job === photoJob) setFormError(error.message);
  } finally {
    if (job === photoJob) $('save-person').disabled = false;
  }
}

function playConfetti() {
  if (reduceMotion.matches) return;
  const canvas = $('confetti');
  const context = canvas.getContext('2d');
  canvas.width = innerWidth;
  canvas.height = innerHeight;
  const colors = ['#ffc977', '#d5b7ff', '#945af3', '#ff8bbb', '#fff1c7'];
  const pieces = Array.from({ length: 145 }, (_, index) => ({
    x: canvas.width * (.2 + Math.random() * .6),
    y: canvas.height * (.25 + Math.random() * .19),
    dx: (Math.random() - .5) * 850,
    dy: -(100 + Math.random() * 425),
    angle: Math.random() * 6,
    color: colors[index % colors.length],
  }));
  canvas.showPopover();
  const start = performance.now();
  function frame(now) {
    const age = (now - start) / 1000;
    context.clearRect(0, 0, canvas.width, canvas.height);
    context.globalAlpha = Math.min(1, Math.max(0, (2.7 - age) * 2));
    for (const piece of pieces) {
      context.save();
      context.translate(piece.x + piece.dx * age, piece.y + piece.dy * age + 280 * age * age);
      context.rotate(piece.angle + 4 * age);
      context.fillStyle = piece.color;
      context.fillRect(-3, -4, 6, 8);
      context.restore();
    }
    if (age < 2.7 && resultDialog.open) confettiFrame = requestAnimationFrame(frame);
    else canvas.hidePopover();
  }
  confettiFrame = requestAnimationFrame(frame);
}

function startWheelAudio() {
  if ($('wheel-sound').getAttribute('aria-pressed') !== 'true' || !window.AudioContext) return;
  wheelAudio ??= new AudioContext();
  wheelAudio.resume().catch(() => {});
}

function playWheelTick() {
  if (wheelAudio?.state !== 'running' || $('wheel-sound').getAttribute('aria-pressed') !== 'true') return;
  const now = wheelAudio.currentTime;
  const tone = wheelAudio.createOscillator();
  const volume = wheelAudio.createGain();
  tone.frequency.setValueAtTime(820, now);
  tone.frequency.exponentialRampToValueAtTime(390, now + .026);
  volume.gain.setValueAtTime(.065, now);
  volume.gain.exponentialRampToValueAtTime(.001, now + .03);
  tone.connect(volume).connect(wheelAudio.destination);
  tone.start(now);
  tone.stop(now + .032);
}

async function animateWheel(target, participantCount) {
  const disc = $('wheel-disc');
  const pointer = $('wheel-pointer');
  const startAngle = rotation;
  const distance = 360 * wheelTurns + (target - startAngle + 360) % 360;
  const sectorAngle = 360 / (participantCount === 1 ? 12 : participantCount);
  const sectorAt = angle => Math.floor(angle / sectorAngle + .5);
  const brakeStart = wheelAcceleration + wheelCruise;
  const duration = brakeStart + wheelBraking;
  // Acceleration and braking each average half the cruising speed.
  const speed = distance / (wheelCruise + (wheelAcceleration + wheelBraking) / 2);
  const accelerationDistance = speed * wheelAcceleration / 2;
  const brakeDistance = distance - speed * wheelBraking / 2;
  const animation = disc.animate([
    { transform: `rotate(${startAngle}deg)`, offset: 0, easing: 'cubic-bezier(.333333, 0, .666667, .333333)' },
    { transform: `rotate(${startAngle + accelerationDistance}deg)`, offset: wheelAcceleration / duration },
    { transform: `rotate(${startAngle + brakeDistance}deg)`, offset: brakeStart / duration,
      easing: 'cubic-bezier(.333333, .666667, .666667, 1)' },
    { transform: `rotate(${startAngle + distance}deg)`, offset: 1 },
  ], { duration, fill: 'forwards' });

  let sector = sectorAt(startAngle);
  let lastTick = -Infinity;
  function tickPointer(now) {
    const elapsed = animation.currentTime ?? 0;
    let traveled;
    if (elapsed < wheelAcceleration) {
      traveled = accelerationDistance * (elapsed / wheelAcceleration) ** 2;
    } else if (elapsed < brakeStart) {
      traveled = accelerationDistance + speed * (elapsed - wheelAcceleration);
    } else {
      traveled = distance - (distance - brakeDistance) * ((duration - elapsed) / wheelBraking) ** 2;
    }
    const nextSector = sectorAt(startAngle + traveled);
    if (nextSector !== sector && now - lastTick >= 42) {
      lastTick = now;
      playWheelTick();
    }
    sector = nextSector;
    const rebound = Math.min((now - lastTick) / 110, 1);
    pointer.style.rotate = `${-11 * Math.sin(Math.PI * rebound) * (1 - rebound)}deg`;
    frame = requestAnimationFrame(tickPointer);
  }
  let frame = requestAnimationFrame(tickPointer);
  try {
    await animation.finished;
    disc.style.transform = `rotate(${target}deg)`;
  } finally {
    cancelAnimationFrame(frame);
    pointer.style.rotate = '';
    animation.cancel();
  }
}

async function spin() {
  if (busy || resetting || !state.people.length) return;
  busy = true;
  announce();
  renderControls();
  try {
    startWheelAudio();
    requestId ??= crypto.randomUUID();
    const { draw, people } = await api('/api/draws', 'POST', { requestId });
    requestId = undefined;
    const winnerIndex = people.findIndex(person => person.id === draw.winnerId);
    const winner = people[winnerIndex];
    renderWheel(people);
    const target = (360 - 360 * winnerIndex / people.length) % 360;
    await animateWheel(target, people.length);
    rotation = target;
    state.people = people;
    if (!state.draws.some(previous => previous.id === draw.id)) {
      state.draws = [draw, ...state.draws].sort((a, b) => b.id - a.id).slice(0, 50);
      state.wins[winner.id] = (state.wins[winner.id] ?? 0) + 1;
      state.total++;
    }
    render();
    $('celebrate-name').textContent = winner.name;
    $('celebrate-avatar').replaceChildren(avatar(winner));
    resultDialog.showModal();
    playConfetti();
  } catch (error) {
    announce(error.message || 'Não foi possível sortear. Tente novamente.');
  } finally {
    busy = false;
    renderControls();
  }
}

for (const button of document.querySelectorAll('[data-close]')) {
  button.addEventListener('click', () => $(button.dataset.close).close());
}
peopleDialog.addEventListener('close', () => { photoJob++; });
resultDialog.addEventListener('close', () => {
  cancelAnimationFrame(confettiFrame);
  $('confetti').hidePopover();
  refresh().catch(error => announce(error.message));
});
$('open-people').addEventListener('click', openRoster);
$('wheel-help').addEventListener('click', () => {
  openRoster();
  openForm();
});
$('add-person').addEventListener('click', () => openForm());
$('cancel-person').addEventListener('click', openRoster);
$('photo').addEventListener('change', selectPhoto);
$('person-name').addEventListener('input', renderPhoto);
$('remove-photo').addEventListener('click', () => {
  photoJob++;
  selectedPhoto = null;
  $('photo').value = '';
  $('save-person').disabled = false;
  setFormError();
  renderPhoto();
});
$('person-form').addEventListener('submit', savePerson);
$('draw').addEventListener('click', spin);
$('wheel-sound').addEventListener('click', event => {
  const button = event.currentTarget;
  button.setAttribute('aria-pressed', button.getAttribute('aria-pressed') === 'true' ? 'false' : 'true');
});
$('open-reset').addEventListener('click', () => {
  $('reset-error').hidden = true;
  resetDialog.showModal();
});
$('confirm-reset').addEventListener('click', resetHistory);
resetDialog.addEventListener('cancel', event => {
  if (resetting) event.preventDefault();
});
window.addEventListener('hashchange', navigate);
navigate();
render();
refresh().catch(error => {
  $('wheel-status').textContent = 'Falha na conexão';
  announce(`Não foi possível carregar os dados. ${error.message}`);
});
