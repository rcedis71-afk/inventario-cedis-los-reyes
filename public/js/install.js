// Botón "Instalar app": usa el aviso nativo de Chrome/Edge cuando existe;
// si no, muestra los pasos para instalar en computadora, Android o iPhone/iPad.

let deferredPrompt = null;
const listeners = new Set();

function isStandalone() {
  try {
    return window.matchMedia('(display-mode: standalone)').matches
      || window.matchMedia('(display-mode: fullscreen)').matches
      || window.matchMedia('(display-mode: minimal-ui)').matches
      || window.navigator.standalone === true;
  } catch {
    return false;
  }
}

window.addEventListener('beforeinstallprompt', (event) => {
  event.preventDefault();
  deferredPrompt = event;
  for (const fn of listeners) fn();
});

window.addEventListener('appinstalled', () => {
  deferredPrompt = null;
  for (const fn of listeners) fn();
});

function platform() {
  const ua = navigator.userAgent || '';
  const iPadOs = navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1;
  if (/iPhone|iPad|iPod/i.test(ua) || iPadOs) return 'ios';
  if (/Android/i.test(ua)) return 'android';
  return 'desktop';
}

function isIosInAppBrowser() {
  const ua = navigator.userAgent || '';
  return /FBAN|FBAV|Instagram|WhatsApp|Line\/|Twitter|GSA\/|MicroMessenger/i.test(ua)
    || (/iPhone|iPad|iPod/i.test(ua) && !/Safari/i.test(ua));
}

function stepsHtml() {
  const kind = platform();
  if (kind === 'ios') {
    return `<h2>Instalar en iPhone o iPad</h2>
      ${isIosInAppBrowser() ? '<p class="error">Parece que abriste el enlace dentro de otra app (por ejemplo WhatsApp). Primero ábrelo en <b>Safari</b>: toca el menú o los tres puntos y elige “Abrir en Safari”.</p>' : '<p class="muted">Hazlo desde <b>Safari</b>. Si lo abriste dentro de WhatsApp u otra app, primero ábrelo en Safari.</p>'}
      <ol class="steps">
        <li>Toca el botón <b>Compartir</b> (el cuadro con flecha hacia arriba) en Safari.</li>
        <li>Elige <b>“Agregar a pantalla de inicio”</b> y toca <b>“Agregar”</b>.</li>
      </ol>
      <p class="muted">El icono de Inventario quedará en tu pantalla de inicio.</p>`;
  }
  if (kind === 'android') {
    return `<h2>Instalar en Android</h2>
      <ol class="steps">
        <li>Abre esta página en <b>Chrome</b>.</li>
        <li>Toca el menú <b>⋮</b> (tres puntos, arriba a la derecha).</li>
        <li>Elige <b>“Instalar aplicación”</b> o <b>“Agregar a pantalla principal”</b> y confirma.</li>
      </ol>`;
  }
  const mac = /Mac/i.test(navigator.platform || navigator.userAgent || '');
  return `<h2>Instalar en la computadora</h2>
    <p>Usa <b>Chrome</b> o <b>Microsoft Edge</b>.</p>
    <ol class="steps">
      <li>Busca el icono de <b>instalar</b> (una pantalla con flecha hacia abajo) a la derecha de la barra de direcciones.</li>
      <li>Si no aparece: en Chrome abre el menú <b>⋮</b> → <b>“Transmitir, guardar y compartir”</b> → <b>“Instalar página como aplicación…”</b>. En Edge abre el menú <b>…</b> → <b>“Aplicaciones”</b> → <b>“Instalar este sitio como una aplicación”</b>.</li>
      <li>Confirma con <b>“Instalar”</b>.</li>
    </ol>
    ${mac ? '<p class="muted">En Mac también puedes usar Safari: menú <b>Archivo</b> → <b>“Agregar al Dock”</b>.</p>' : ''}`;
}

function showInstallHelp() {
  let box = document.getElementById('dlgInstall');
  if (!box) {
    box = document.createElement('div');
    box.id = 'dlgInstall';
    box.className = 'modal';
    document.body.appendChild(box);
    box.addEventListener('click', (event) => {
      if (event.target === box || event.target.closest('[data-install-close]')) box.hidden = true;
    });
  }
  box.innerHTML = `<div class="sheet">
      ${stepsHtml()}
      <button class="btn primary block" type="button" data-install-close>Entendido</button>
    </div>`;
  box.hidden = false;
}

async function onInstallClick() {
  if (deferredPrompt) {
    const prompt = deferredPrompt;
    deferredPrompt = null;
    try {
      await prompt.prompt();
      await prompt.userChoice;
    } catch { /* el navegador no mostró el aviso */ }
    for (const fn of listeners) fn();
    return;
  }
  showInstallHelp();
}

function refreshButtons() {
  const installed = isStandalone();
  for (const button of document.querySelectorAll('[data-install-app]')) {
    button.hidden = installed;
  }
}

/** Agrega el botón a un contenedor de la barra superior. */
export function mountInstallButton(container) {
  if (!container || container.querySelector('[data-install-app]')) {
    refreshButtons();
    return;
  }
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'install-btn';
  button.setAttribute('data-install-app', '');
  button.textContent = 'Instalar app';
  button.addEventListener('click', onInstallClick);
  container.appendChild(button);
  refreshButtons();
}

listeners.add(refreshButtons);
try {
  window.matchMedia('(display-mode: standalone)').addEventListener?.('change', refreshButtons);
} catch { /* sin soporte */ }

// Pantallas que se vuelven a dibujar (administrador): vuelve a poner el botón.
const observer = new MutationObserver(() => {
  for (const slot of document.querySelectorAll('[data-install-slot]')) mountInstallButton(slot);
  refreshButtons();
});
observer.observe(document.documentElement, { childList: true, subtree: true });

document.addEventListener('DOMContentLoaded', () => {
  for (const slot of document.querySelectorAll('[data-install-slot]')) mountInstallButton(slot);
});
