// Pigeonhole - native menus: the application menu (accelerators forward actions
// to the chrome renderer) and the right-click menu inside web pages.
const { Menu, MenuItem, clipboard, app } = require('electron');
const { store } = require('./store');
const { extEnabled, effectiveLevelFor, setSiteLevel } = require('./extensions');

const SEARCH_URLS = {
  google: 'https://www.google.com/search?q=',
  duckduckgo: 'https://duckduckgo.com/?q=',
  bing: 'https://www.bing.com/search?q='
};

function send(getWindow, payload) {
  const w = getWindow();
  if (w && !w.isDestroyed()) w.webContents.send('ph-event', { type: 'shortcut', payload });
}

// Workspaces offered by "Open link in workspace": every workspace except the
// one the right-clicked page lives in (that one is "Open link in new tab"),
// sorted by num, labeled like the quick switcher (num + name). Exported for
// the suite tripwire (test-wsswitch W18).
function wsChoices(excludeWsId) {
  const list = (store.state.workspaces || []).filter(w => w && typeof w.id === 'string');
  list.sort((a, b) => (a.num || 0) - (b.num || 0));
  return list
    .filter(w => w.id !== excludeWsId)
    .map(w => ({ id: w.id, label: `${w.num}. ${(w.name || '').slice(0, 40)}` }));
}

function buildAppMenu(getWindow) {
  const S = (label, action, accelerator, enabled = true) => ({
    label, accelerator, enabled,
    click: () => send(getWindow, { action })
  });

  const template = [
    ...(process.platform === 'darwin' ? [{
      label: 'Pigeonhole',
      submenu: [
        { label: 'About Pigeonhole', click: () => send(getWindow, { action: 'about' }) },
        { type: 'separator' },
        { label: 'Settings', accelerator: 'CmdOrCtrl+,', click: () => send(getWindow, { action: 'settings' }) },
        { type: 'separator' },
        { role: 'quit' }
      ]
    }] : []),
    {
      label: '&File',
      submenu: [
        S('&New Tab', 'new-tab', 'CmdOrCtrl+T'),
        S('New &Workspace', 'new-workspace', 'CmdOrCtrl+Shift+N'),
        S('&Close Tab', 'close-tab', 'CmdOrCtrl+W'),
        { type: 'separator' },
        S('Search tabs across work&spaces…', 'tab-switcher', 'CmdOrCtrl+K'),
        S('&Undo Close Tab', 'undo-close', 'CmdOrCtrl+Shift+T'),
        { type: 'separator' },
        S('&Settings', 'settings', 'CmdOrCtrl+,'),
        ...(process.platform !== 'darwin' ? [{ role: 'quit' }] : [])
      ]
    },
    {
      label: '&Edit',
      submenu: [
        { role: 'cut' }, { role: 'copy' }, { role: 'paste' },
        { role: 'selectAll' },
        { type: 'separator' },
        S('&Find…', 'find', 'CmdOrCtrl+F')
      ]
    },
    {
      label: '&View',
      submenu: [
        S('&Back', 'back', 'Alt+Left'),
        S('&Forward', 'forward', 'Alt+Right'),
        S('&Reload', 'reload', 'CmdOrCtrl+R'),
        S('Re&load (ignore cache)', 'hard-reload', 'CmdOrCtrl+Shift+R'),
        { type: 'separator' },
        S('Zoom &In', 'zoom-in', 'CmdOrCtrl+Plus'),
        S('Zoom &Out', 'zoom-out', 'CmdOrCtrl+-'),
        S('Zoom &Reset', 'zoom-reset', 'CmdOrCtrl+0'),
        { type: 'separator' },
        S('Toggle &Sidebar', 'toggle-sidebar', 'CmdOrCtrl+B'),
        S('&Extensions panel', 'ext-panel', 'CmdOrCtrl+Shift+E'),
        S('&Reader view', 'reader', 'CmdOrCtrl+Alt+R'),
        S('&Pop video into picture-in-picture', 'pip', 'CmdOrCtrl+Alt+P'),
        S('&Fullscreen', 'fullscreen', 'F11'),
        { type: 'separator' },
        { role: 'toggleDevTools' }
      ]
    },
    {
      label: '&Workspaces',
      submenu: [
        S('Quick &switcher…', 'ws-switcher', 'CmdOrCtrl+P'),
        S('Next workspace (MR&U)', 'cycle-ws', 'CmdOrCtrl+Tab'),
        S('Previous workspace (MRU)', 'cycle-ws-back', 'CmdOrCtrl+Shift+Tab'),
        { type: 'separator' },
        ...[1, 2, 3, 4, 5, 6, 7, 8, 9].map(n => ({
          label: `Workspace &${n}`, accelerator: `CmdOrCtrl+${n}`,
          click: () => send(getWindow, { action: 'ws-switch', n })
        })),
        { type: 'separator' },
        S('&Lock now (app lock)', 'lock', 'CmdOrCtrl+Shift+L')
      ]
    },
    {
      label: '&Help',
      submenu: [
        { label: 'Check for updates…', click: () => send(getWindow, { action: 'check-updates' }) },
        { type: 'separator' },
        { label: 'Documentation', click: () => send(getWindow, { action: 'docs' }) },
        { label: 'Email provider notes', click: () => send(getWindow, { action: 'docs-providers' }) },
        { label: 'Report an issue', click: () => send(getWindow, { action: 'issues' }) },
        { type: 'separator' },
        { label: 'About Pigeonhole', click: () => send(getWindow, { action: 'about' }) }
      ]
    }
  ];

  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function buildGuestMenu(win, wc, params) {
  const go = (action, extra = {}) => {
    win.webContents.send('ph-event', { type: 'shortcut', payload: { action, ...extra } });
  };
  const openTab = (url) => {
    // "Open link/image in new tab" and the selection search are BACKGROUND
    // opens (Chrome parity): the page the user is reading stays in front and
    // the new tab just appears loading in the strip. Identity send below
    // stays focused - switching workspaces is the whole point there.
    // session.partition does not exist in Electron; find the owning
    // workspace by session identity instead
    const wsId = (() => { try { return require('./proxy').wsIdOfWebContents(wc); } catch { return null; } })();
    win.webContents.send('ph-event', { type: 'open-tab', payload: { wsId, url, background: true } });
  };
  const openInWs = (wsId, url) => {
    // identity send: the renderer validates the wsId, switches there and
    // creates the tab - the link opens under THAT identity (its cookies,
    // storage and proxy route)
    win.webContents.send('ph-event', { type: 'open-tab', payload: { wsId, url } });
  };

  const menu = new Menu();

  const nav = (label, fn, enabled) => menu.append(new MenuItem({ label, enabled, click: fn }));
  let canBack = false, canFwd = false;
  try {
    if (wc.navigationHistory) { canBack = wc.navigationHistory.canGoBack?.() ?? wc.canGoBack(); canFwd = wc.navigationHistory.canGoForward?.() ?? wc.canGoForward(); }
    else { canBack = wc.canGoBack?.(); canFwd = wc.canGoForward?.(); }
  } catch { }
  nav('Back', () => wc.navigationHistory?.goBack?.() ?? wc.goBack?.(), !!canBack);
  nav('Forward', () => wc.navigationHistory?.goForward?.() ?? wc.goForward?.(), !!canFwd);
  nav('Reload', () => wc.reload(), true);
  menu.append(new MenuItem({ type: 'separator' }));

  // Spell Check extension: corrections for the misspelled word under the cursor.
  // (The chrome's own inputs get the same treatment through this menu.)
  if (params.misspelledWord && extEnabled('spellcheck')) {
    const word = String(params.misspelledWord);
    const sugg = (params.dictionarySuggestions || []).slice(0, 5);
    for (const s of sugg) {
      menu.append(new MenuItem({ label: s, click: () => { try { wc.replaceMisspelling(s); } catch { } } }));
    }
    if (!sugg.length) menu.append(new MenuItem({ label: `No suggestions for “${word.slice(0, 24)}”`, enabled: false }));
    menu.append(new MenuItem({
      label: `Add “${word.slice(0, 24)}” to dictionary`,
      click: () => { try { wc.session.addWordToSpellCheckerDictionary(word); } catch { } }
    }));
    menu.append(new MenuItem({ type: 'separator' }));
  }

  if (params.linkURL && /^https?:/i.test(params.linkURL)) {
    menu.append(new MenuItem({ label: 'Open link in new tab', click: () => openTab(params.linkURL) }));
    // multi-identity send: hand the link to another workspace so it opens
    // under that identity instead (cookies, storage, proxy route)
    const ownerWsId = (() => { try { return require('./proxy').wsIdOfWebContents(wc); } catch { return null; } })();
    const choices = wsChoices(ownerWsId);
    if (choices.length) {
      menu.append(new MenuItem({
        label: 'Open link in workspace',
        submenu: choices.map(c => new MenuItem({ label: c.label, click: () => openInWs(c.id, params.linkURL) }))
      }));
    }
    menu.append(new MenuItem({ label: 'Copy link address', click: () => clipboard.writeText(params.linkURL) }));
    menu.append(new MenuItem({ type: 'separator' }));
  }

  if (params.mediaType === 'image' && params.srcURL) {
    menu.append(new MenuItem({ label: 'Open image in new tab', click: () => openTab(params.srcURL) }));
    menu.append(new MenuItem({ label: 'Save image as…', click: () => wc.downloadURL(params.srcURL) }));
    menu.append(new MenuItem({ label: 'Copy image', click: () => wc.copyImageAt(params.x, params.y) }));
    menu.append(new MenuItem({ label: 'Copy image address', click: () => clipboard.writeText(params.srcURL) }));
    menu.append(new MenuItem({ type: 'separator' }));
  }

  if (params.isEditable && params.editFlags) {
    const ef = params.editFlags;
    if (ef.canCut) menu.append(new MenuItem({ label: 'Cut', role: 'cut' }));
    if (ef.canCopy) menu.append(new MenuItem({ label: 'Copy', role: 'copy' }));
    if (ef.canPaste) menu.append(new MenuItem({ label: 'Paste', role: 'paste' }));
    if (ef.canSelectAll) menu.append(new MenuItem({ label: 'Select all', role: 'selectAll' }));
  } else if (params.selectionText && params.selectionText.trim()) {
    const text = params.selectionText.trim();
    menu.append(new MenuItem({ label: 'Copy', click: () => clipboard.writeText(text) }));
    const engine = SEARCH_URLS[store.state.settings.searchEngine] || SEARCH_URLS.google;
    const q = text.slice(0, 80);
    menu.append(new MenuItem({ label: `Search ${store.state.settings.searchEngine === 'duckduckgo' ? 'DuckDuckGo' : store.state.settings.searchEngine === 'bing' ? 'Bing' : 'Google'} for “${q.length > 24 ? q.slice(0, 24) + '…' : q}”`, click: () => openTab(engine + encodeURIComponent(text)) }));
  }

  if (params.isEditable || (params.selectionText && params.selectionText.trim())) {
    menu.append(new MenuItem({ type: 'separator' }));
  }

  // Ad Shield per-site control: right on the page being looked at.
  let pageOrigin = null;
  try { const u = new URL(wc.getURL()); if (/^https?:$/.test(u.protocol)) pageOrigin = u.origin; } catch { }
  if (pageOrigin && extEnabled('adshield')) {
    const lvl = effectiveLevelFor(pageOrigin);
    const on = lvl !== 'off';
    menu.append(new MenuItem({
      type: 'checkbox',
      label: 'Block ads on this site',
      checked: on,
      click: () => setSiteLevel(pageOrigin, on ? 'off' : null)
    }));
    menu.append(new MenuItem({ type: 'separator' }));
  }

  menu.append(new MenuItem({ type: 'separator' }));

  // beta.7 page tools: reader view and picture-in-picture, executed in the
  // page being right-clicked (the chrome action handler targets the active
  // tab, which is the one this menu belongs to)
  menu.append(new MenuItem({
    label: 'Reader view', accelerator: 'CmdOrCtrl+Alt+R',
    click: () => go('reader')
  }));
  menu.append(new MenuItem({
    label: 'Pop video out (picture-in-picture)', accelerator: 'CmdOrCtrl+Alt+P',
    click: () => go('pip')
  }));
  menu.append(new MenuItem({ type: 'separator' }));

  menu.append(new MenuItem({
    label: 'Inspect element',
    click: () => { try { wc.inspectElement(params.x, params.y); } catch { } }
  }));

  menu.popup({ window: win });
}

module.exports = { buildAppMenu, buildGuestMenu, wsChoices };
