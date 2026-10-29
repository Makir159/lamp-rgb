'use strict';

/*---------------------------------------------------------------------------*\
| Шнур, подвешенный к верхней границе экрана: физика верёвки, отрисовка       |
| крепления и ручки, смена RGB-режима по дёрганью.                            |
\*---------------------------------------------------------------------------*/

const canvas = document.getElementById('stage');
const ctx = canvas.getContext('2d');
const toast = document.getElementById('toast');

const ANCHOR = { x: 100, y: 10 };
const SEGMENT = 15;
const SEGMENTS = 20;
const NATURAL = SEGMENT * SEGMENTS;
const MAX_REACH = NATURAL + 130;
const TRIGGER_DISTANCE = 42;
const GRAVITY = 0.62;
const DAMPING = 0.985;

let W = 200;
let H = 470;
let dpr = 1;

/*-- состояние --------------------------------------------------------------*/
let points = [];
let dragging = false;
let dragPos = { x: ANCHOR.x, y: ANCHOR.y + NATURAL };
let dragOffset = { x: 0, y: 0 };
let windowDragging = false;
let stretch = 0;
let cooldownUntil = 0;
let interactive = null;

let glow = [255, 178, 107];
let targetGlow = [255, 178, 107];
let pulse = 0;
let flash = 0;
let particles = [];
let autoPull = null;

let connected = false;
let soundEnabled = true;
let lastResultAt = 0;
let toastTimer = null;

const audio = new Audio('../../assets/pull.mp3');
audio.volume = 0.75;
audio.preload = 'auto';

/*-- утилиты ----------------------------------------------------------------*/
function clamp(v, lo, hi) {
  return Math.min(hi, Math.max(lo, v));
}

function hexToRgb(hex) {
  if (!hex) return [255, 178, 107];
  const clean = hex.replace('#', '');
  return [
    parseInt(clean.slice(0, 2), 16) || 0,
    parseInt(clean.slice(2, 4), 16) || 0,
    parseInt(clean.slice(4, 6), 16) || 0,
  ];
}

function rgba(rgb, alpha) {
  return `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${alpha})`;
}

function mixRgb(a, b, t) {
  return [
    Math.round(a[0] + (b[0] - a[0]) * t),
    Math.round(a[1] + (b[1] - a[1]) * t),
    Math.round(a[2] + (b[2] - a[2]) * t),
  ];
}

function dist(x1, y1, x2, y2) {
  return Math.hypot(x2 - x1, y2 - y1);
}

/*-- попадания --------------------------------------------------------------*/
function inMount(x, y) {
  return Math.abs(x - ANCHOR.x) <= 28 && y <= 26;
}

function inCord(x, y) {
  if (!points.length) return false;
  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i];
    const b = points[i + 1];
    const vx = b.x - a.x;
    const vy = b.y - a.y;
    const len2 = vx * vx + vy * vy || 1;
    let t = ((x - a.x) * vx + (y - a.y) * vy) / len2;
    t = clamp(t, 0, 1);
    if (dist(x, y, a.x + vx * t, a.y + vy * t) < 13) return true;
  }
  return false;
}

/*-- физика -----------------------------------------------------------------*/
function resetCord() {
  points = [];
  for (let i = 0; i <= SEGMENTS; i++) {
    const y = ANCHOR.y + i * SEGMENT;
    points.push({ x: ANCHOR.x, y, px: ANCHOR.x, py: y });
  }
  stretch = 0;
}

function updatePhysics(now) {
  if (autoPull) {
    const t = Math.min(1, (now - autoPull.start) / 260);
    const eased = t * t * (3 - 2 * t);
    stateDragging(true, ANCHOR.x + 2, ANCHOR.y + NATURAL + (MAX_REACH - NATURAL) * 0.8 * eased);
    if (t >= 1) {
      autoPull = null;
      stateDragging(false);
      releaseCord(now);
    }
  }

  points[0].x = ANCHOR.x;
  points[0].y = ANCHOR.y;

  for (let i = 1; i < points.length; i++) {
    const p = points[i];
    const vx = (p.x - p.px) * DAMPING;
    const vy = (p.y - p.py) * DAMPING;
    p.px = p.x;
    p.py = p.y;
    p.x += vx;
    p.y += vy + GRAVITY;
  }

  // Лёгкое покачивание, пока шнур свободен.
  if (!dragging) {
    for (let i = 1; i < points.length; i++) {
      points[i].x += Math.sin(now * 0.0016 + i * 0.55) * 0.035;
    }
  }

  const handle = points[points.length - 1];
  if (dragging) {
    handle.x = dragPos.x;
    handle.y = dragPos.y;
  }

  for (let iter = 0; iter < 8; iter++) {
    points[0].x = ANCHOR.x;
    points[0].y = ANCHOR.y;

    for (let i = 0; i < points.length - 1; i++) {
      const a = points[i];
      const b = points[i + 1];
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const d = Math.hypot(dx, dy) || 0.0001;
      const diff = (d - SEGMENT) / d;

      if (i === 0) {
        b.x -= dx * diff;
        b.y -= dy * diff;
      } else {
        const ox = dx * diff * 0.5;
        const oy = dy * diff * 0.5;
        a.x += ox;
        a.y += oy;
        b.x -= ox;
        b.y -= oy;
      }
    }

    if (dragging) {
      handle.x = dragPos.x;
      handle.y = dragPos.y;
    }
  }

  stretch = Math.max(0, dist(handle.x, handle.y, ANCHOR.x, ANCHOR.y) - NATURAL);
}

function stateDragging(value, x, y) {
  if (value) {
    dragging = true;
    if (Number.isFinite(x) && Number.isFinite(y)) dragPos = { x, y };
  } else {
    dragging = false;
  }
}

function beginCordDrag(mouseX, mouseY, now) {
  if (now < cooldownUntil) return false;
  const handle = points[points.length - 1];
  dragOffset = { x: handle.x - mouseX, y: handle.y - mouseY };
  dragPos = { x: handle.x, y: handle.y };
  stateDragging(true);
  return true;
}

function updateDrag(mouseX, mouseY) {
  const x = clamp(mouseX + dragOffset.x, 16, W - 16);
  const y = clamp(mouseY + dragOffset.y, ANCHOR.y + SEGMENT * 2, ANCHOR.y + MAX_REACH);
  const dx = x - ANCHOR.x;
  const dy = y - ANCHOR.y;
  const d = Math.hypot(dx, dy);
  if (d > MAX_REACH) {
    dragPos = {
      x: ANCHOR.x + (dx / d) * MAX_REACH,
      y: ANCHOR.y + (dy / d) * MAX_REACH,
    };
  } else {
    dragPos = { x, y };
  }
}

function releaseCord(now) {
  const pulled = stretch;
  stateDragging(false);
  if (pulled > TRIGGER_DISTANCE && now >= cooldownUntil) {
    cooldownUntil = now + 650;
    triggerPull();
  }
}

/*-- смена режима -----------------------------------------------------------*/
function triggerPull() {
  flash = 1;
  spawnParticles();
  playSound();

  window.lamp
    .pull()
    .then((response) => {
      if (!response.ok) {
        showToast(response.error || 'Не удалось сменить режим', true, 4200);
        return;
      }
      applyResult(response.result);
    })
    .catch((err) => showToast(err.message || 'Ошибка', true, 4200));
}

function applyResult(result) {
  if (!result) return;
  lastResultAt = result.at || Date.now();
  targetGlow = hexToRgb(result.glow);

  const devices = result.devices || [];
  const main = devices.find((d) => /ASRock|Motherboard|B760|X670|Z790/i.test(d.device)) || devices[0];
  const mode = main ? main.mode : 'Режим';
  showToast(`${mode} · ${result.palette}`);
}

function spawnParticles() {
  const handle = points[points.length - 1];
  const color = targetGlow;
  for (let i = 0; i < 22; i++) {
    const angle = Math.random() * Math.PI * 2;
    const speed = 0.5 + Math.random() * 2.8;
    particles.push({
      x: handle.x,
      y: handle.y,
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed - 0.8,
      life: 1,
      decay: 0.014 + Math.random() * 0.02,
      size: 1 + Math.random() * 2,
      color,
    });
  }
}

function playSound() {
  if (!soundEnabled) return;
  try {
    audio.currentTime = 0;
    const promise = audio.play();
    if (promise && promise.catch) promise.catch(() => {});
  } catch {
    /* звук не критичен */
  }
}

function showToast(text, isError = false, duration = 2600) {
  toast.textContent = text;
  toast.classList.toggle('is-error', Boolean(isError));
  toast.classList.add('is-visible');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove('is-visible'), duration);
}

/*-- отрисовка --------------------------------------------------------------*/
function draw(now) {
  ctx.clearRect(0, 0, W, H);

  pulse = 0.5 + 0.5 * Math.sin(now * 0.0018);
  glow = mixRgb(glow, targetGlow, 0.08);

  drawSpill();
  drawCord();
  drawMount(now);
  drawHandle();
  drawParticles();
  drawFlash();

  if (flash > 0) flash = Math.max(0, flash - 0.035);
}

/* Мягкий свет, будто шнур освещён сверху. Радиус меньше половины ширины окна,
   чтобы свечение не обрезалось краями прозрачного окна. */
function drawSpill() {
  const intensity = connected ? 0.14 + pulse * 0.05 : 0.08;
  const aura = ctx.createRadialGradient(ANCHOR.x, ANCHOR.y, 4, ANCHOR.x, ANCHOR.y, 84);
  aura.addColorStop(0, rgba(glow, intensity));
  aura.addColorStop(0.5, rgba(glow, intensity * 0.28));
  aura.addColorStop(1, rgba(glow, 0));
  ctx.fillStyle = aura;
  ctx.fillRect(0, 0, W, H);
}

function drawCord() {
  if (points.length < 2) return;

  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  ctx.beginPath();
  ctx.moveTo(points[0].x, points[0].y);
  for (let i = 1; i < points.length - 1; i++) {
    const midX = (points[i].x + points[i + 1].x) / 2;
    const midY = (points[i].y + points[i + 1].y) / 2;
    ctx.quadraticCurveTo(points[i].x, points[i].y, midX, midY);
  }
  const last = points[points.length - 1];
  ctx.lineTo(last.x, last.y);

  ctx.strokeStyle = 'rgba(0, 0, 0, 0.55)';
  ctx.lineWidth = 6;
  ctx.stroke();

  ctx.strokeStyle = '#3a3a45';
  ctx.lineWidth = 3.6;
  ctx.stroke();

  ctx.strokeStyle = 'rgba(255, 255, 255, 0.2)';
  ctx.lineWidth = 1.1;
  ctx.stroke();

  // Натяжение подсвечивает шнур цветом текущей палитры.
  if (stretch > 14) {
    const t = clamp((stretch - 14) / (TRIGGER_DISTANCE * 1.8), 0, 1);
    ctx.strokeStyle = rgba(glow, 0.1 + t * 0.32);
    ctx.lineWidth = 5.5;
    ctx.stroke();
  }

  ctx.restore();
}

/* Потолочное крепление у верхней границы экрана. */
function drawMount(now) {
  const cx = ANCHOR.x;
  const statusColor = connected ? [72, 229, 139] : [255, 95, 109];

  ctx.save();

  // Тень под креплением.
  const shade = ctx.createLinearGradient(cx - 20, 0, cx + 20, 20);
  shade.addColorStop(0, 'rgba(0, 0, 0, 0)');
  shade.addColorStop(1, 'rgba(0, 0, 0, 0.35)');
  ctx.fillStyle = shade;
  ctx.beginPath();
  ctx.roundRect(cx - 18, 2, 36, 16, 6);
  ctx.fill();

  // Пластина.
  const plate = ctx.createLinearGradient(cx - 18, 0, cx + 18, 0);
  plate.addColorStop(0, '#4a4a55');
  plate.addColorStop(0.22, '#22222a');
  plate.addColorStop(0.5, '#3c3c46');
  plate.addColorStop(0.78, '#1b1b21');
  plate.addColorStop(1, '#3a3a45');

  ctx.fillStyle = plate;
  ctx.beginPath();
  ctx.roundRect(cx - 18, 0, 36, 14, 5);
  ctx.fill();

  ctx.strokeStyle = 'rgba(255, 255, 255, 0.12)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(cx - 15, 12.5);
  ctx.lineTo(cx + 15, 12.5);
  ctx.stroke();

  // Кольцо-индикатор связи.
  ctx.beginPath();
  ctx.ellipse(cx, 13.5, 9, 3.4, 0, 0, Math.PI * 2);
  ctx.strokeStyle = rgba(statusColor, 0.55 + pulse * 0.25);
  ctx.lineWidth = 1.6;
  ctx.shadowColor = rgba(statusColor, 0.7);
  ctx.shadowBlur = connected ? 9 : 5;
  ctx.stroke();
  ctx.shadowBlur = 0;

  // Отверстие, из которого выходит шнур.
  ctx.beginPath();
  ctx.ellipse(cx, 13.5, 4.2, 1.8, 0, 0, Math.PI * 2);
  ctx.fillStyle = '#0b0b10';
  ctx.fill();

  ctx.restore();
}

function drawHandle() {
  if (!points.length) return;
  const last = points[points.length - 1];
  const prev = points[points.length - 2];
  const angle = Math.atan2(last.y - prev.y, last.x - prev.x) - Math.PI / 2;

  ctx.save();
  ctx.translate(last.x, last.y);
  ctx.rotate(angle);

  // Тень.
  ctx.fillStyle = 'rgba(0, 0, 0, 0.35)';
  ctx.beginPath();
  ctx.ellipse(1, 4, 9, 16, 0, 0, Math.PI * 2);
  ctx.fill();

  const brass = ctx.createLinearGradient(-10, 0, 10, 0);
  brass.addColorStop(0, '#8a6a24');
  brass.addColorStop(0.3, '#e8c46a');
  brass.addColorStop(0.55, '#b8912f');
  brass.addColorStop(0.8, '#f0d78f');
  brass.addColorStop(1, '#7a5c1e');

  ctx.fillStyle = brass;
  ctx.beginPath();
  ctx.roundRect(-8, -15, 16, 30, 8);
  ctx.fill();

  ctx.strokeStyle = 'rgba(60, 40, 0, 0.55)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(-6, -5);
  ctx.lineTo(6, -5);
  ctx.moveTo(-6, 5);
  ctx.lineTo(6, 5);
  ctx.stroke();

  // Блик.
  ctx.fillStyle = 'rgba(255, 255, 255, 0.35)';
  ctx.beginPath();
  ctx.roundRect(-4.5, -12, 2, 24, 1);
  ctx.fill();

  ctx.restore();

  // Пятно света от пальцев при натяжении.
  if (stretch > 8) {
    const t = clamp(stretch / 120, 0, 1);
    const handGlow = ctx.createRadialGradient(last.x, last.y, 2, last.x, last.y, 38);
    handGlow.addColorStop(0, rgba(glow, 0.22 * t));
    handGlow.addColorStop(1, rgba(glow, 0));
    ctx.fillStyle = handGlow;
    ctx.beginPath();
    ctx.arc(last.x, last.y, 38, 0, Math.PI * 2);
    ctx.fill();
  }
}

function drawParticles() {
  for (let i = particles.length - 1; i >= 0; i--) {
    const p = particles[i];
    p.x += p.vx;
    p.y += p.vy;
    p.vy += 0.06;
    p.vx *= 0.99;
    p.life -= p.decay;
    if (p.life <= 0) {
      particles.splice(i, 1);
      continue;
    }
    ctx.beginPath();
    ctx.arc(p.x, p.y, p.size * p.life, 0, Math.PI * 2);
    ctx.fillStyle = rgba(p.color, p.life * 0.8);
    ctx.shadowColor = rgba(p.color, p.life);
    ctx.shadowBlur = 8;
    ctx.fill();
  }
  ctx.shadowBlur = 0;
}

function drawFlash() {
  if (flash <= 0 || !points.length) return;
  const handle = points[points.length - 1];
  const radius = 18 + (1 - flash) * 52;
  ctx.beginPath();
  ctx.arc(handle.x, handle.y, radius, 0, Math.PI * 2);
  ctx.strokeStyle = rgba(targetGlow, flash * 0.45);
  ctx.lineWidth = 1.5 + flash * 3;
  ctx.shadowColor = rgba(targetGlow, flash * 0.8);
  ctx.shadowBlur = 18;
  ctx.stroke();
  ctx.shadowBlur = 0;
}

/*-- ввод -------------------------------------------------------------------*/
function toLocal(event) {
  const rect = canvas.getBoundingClientRect();
  return { x: event.clientX - rect.left, y: event.clientY - rect.top };
}

function setInteractive(value) {
  if (value === interactive) return;
  interactive = value;
  window.lamp.setInteractive(value);
}

canvas.addEventListener('pointermove', (event) => {
  const { x, y } = toLocal(event);

  if (dragging) {
    updateDrag(x, y);
    setInteractive(true);
    return;
  }

  if (windowDragging) {
    setInteractive(true);
    return;
  }

  const overCord = inCord(x, y);
  const overMount = inMount(x, y);
  setInteractive(overCord || overMount);
  canvas.style.cursor = overMount ? 'move' : overCord ? 'grab' : 'default';
});

canvas.addEventListener('pointerup', (event) => {
  if (windowDragging) {
    windowDragging = false;
    window.lamp.dragEnd();
    return;
  }
  if (!dragging) return;
  if (canvas.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId);
  stateDragging(false);
  releaseCord(performance.now());
  canvas.style.cursor = 'grab';
});

canvas.addEventListener('pointercancel', (event) => {
  if (dragging) {
    if (canvas.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId);
    stateDragging(false);
    releaseCord(performance.now());
  }
  if (windowDragging) {
    windowDragging = false;
    window.lamp.dragEnd();
  }
});

canvas.addEventListener('pointerdown', (event) => {
  if (event.button !== 0) return;
  const { x, y } = toLocal(event);
  const now = performance.now();

  if (inCord(x, y)) {
    event.preventDefault();
    // Захватываем указатель, чтобы отпускание за пределами окна тоже сработало.
    try {
      canvas.setPointerCapture(event.pointerId);
    } catch {
      /* не критично */
    }
    if (beginCordDrag(x, y, now)) {
      canvas.style.cursor = 'grabbing';
      setInteractive(true);
    }
    return;
  }

  if (inMount(x, y)) {
    event.preventDefault();
    windowDragging = true;
    window.lamp.dragStart();
  }
});

canvas.addEventListener('contextmenu', (event) => {
  event.preventDefault();
  window.lamp.showMenu();
});

window.addEventListener('blur', () => {
  if (dragging) {
    stateDragging(false);
    releaseCord(performance.now());
  }
  if (windowDragging) {
    windowDragging = false;
    window.lamp.dragEnd();
  }
});

window.addEventListener('mouseleave', () => {
  if (!dragging && !windowDragging) setInteractive(false);
});

/*-- состояние бэкенда ------------------------------------------------------*/
function updateStatus(state) {
  connected = Boolean(state.connected);
  if (state.settings) soundEnabled = Boolean(state.settings.sound);
  if (state.lastResult && state.lastResult.at !== lastResultAt) applyResult(state.lastResult);
  if (!connected && state.error) {
    canvas.title = `OpenRGB: ${state.error}`;
  } else {
    canvas.title = connected ? 'OpenRGB подключён — дёрни за верёвочку' : 'OpenRGB: нет связи';
  }
}

window.lamp.onState(updateStatus);
window.lamp.onSettings((settings) => {
  if (typeof settings.sound === 'boolean') soundEnabled = settings.sound;
});

window.lamp.onExternalTrigger((result) => {
  // Дёрганье из трея: анимируем верёвку и меняем режим.
  if (autoPull) return;
  autoPull = { start: performance.now() };
  flash = 0.8;
  spawnParticles();
  playSound();
  applyResult(result);
});

window.lamp.getState().then(updateStatus);
window.lamp.setInteractive(false);

/*-- запуск -----------------------------------------------------------------*/
function resize() {
  dpr = window.devicePixelRatio || 1;
  W = window.innerWidth;
  H = window.innerHeight;
  canvas.width = Math.round(W * dpr);
  canvas.height = Math.round(H * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  ANCHOR.x = W / 2;
  if (points.length) points[0].x = ANCHOR.x;
}

window.addEventListener('resize', resize);
resize();
resetCord();

function loop(now) {
  updatePhysics(now);
  draw(now);
  requestAnimationFrame(loop);
}

requestAnimationFrame(loop);
