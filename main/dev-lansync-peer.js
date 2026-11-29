// Dev/test harness: a HEADLESS second Pigeonhole instance for the LAN sync
// E2E suite. No window, no renderer - just the main-process stack (store,
// lansync, netwatch) driven by a timed script passed as --peer-script JSON:
//   [{"at": 1500, "do": "create", "name": "From-B"},
//    {"at": 9000, "do": "rename", "ws": "ws-...", "name": "renamed"}]
// Actions: create(name), rename(ws, name), delete(ws), tabs(ws, url),
// setup(pass, name, port). Store changes are observable from the test via
// the state file on disk + stdout events.
const { app, session } = require('electron');
app.name = 'Pigeonhole';   // same userData layout as the real app

const SCRIPT_FLAG = '--peer-script=';
const script = (() => {
  const a = process.argv.find(x => x.startsWith(SCRIPT_FLAG));
  try { return a ? JSON.parse(a.slice(SCRIPT_FLAG.length)) : []; } catch { return []; }
})();

app.whenReady().then(async () => {
  const { store } = require('./store');
  const lansync = require('./lansync');
  const netwatch = require('./netwatch');
  store.load();
  netwatch.start();
  const send = (type, payload) => console.log('[peer-event]', type, JSON.stringify(payload));
  const sfp = (part) => session.fromPartition(part);
  lansync.init(store, send, sfp);
  console.log('[peer] ready', JSON.stringify({ device: store.state.sync.deviceId, port: lansync.status().port }));

  const resolveWs = (key) => {
    if (!key) return null;
    if (String(key).startsWith('name:')) return store.state.workspaces.find(w => w.name === String(key).slice(5)) || null;
    return store.state.workspaces.find(w => w.id === key) || null;
  };
  const run = async (act) => {
    try {
      if (act.do === 'setup') {
        await lansync.setup({ passphrase: act.pass, deviceName: act.name });
        if (act.port) await lansync.setPort(act.port);
        console.log('[peer] setup done, port', lansync.status().port);
      } else if (act.do === 'add') {
        await lansync.addPeer(act.addr);
        console.log('[peer] added', act.addr);
      } else if (act.do === 'create') {
        const ws = store.createWorkspace({ name: act.name });
        store.save();
        console.log('[peer] created', ws.id);
      } else if (act.do === 'rename') {
        const w = resolveWs(act.ws);
        if (!w) return console.log('[peer] rename: no such ws', act.ws);
        w.name = act.name;
        store.touchWs(w.id);
        store.save();
        console.log('[peer] renamed', w.id);
      } else if (act.do === 'delete') {
        const w = resolveWs(act.ws);
        if (!w) return console.log('[peer] delete: no such ws', act.ws);
        store.deleteWorkspace(w.id);
        store.save();
        console.log('[peer] deleted', w.id);
      } else if (act.do === 'tabs') {
        const w = resolveWs(act.ws);
        if (!w) return console.log('[peer] tabs: no such ws', act.ws);
        store.saveTabs(w.id, [{ id: 'pt1', url: act.url, title: act.title || 'peer tab', active: true, pinned: !!act.pinned }]);
        console.log('[peer] tabs set', w.id);
      } else if (act.do === 'dump') {
        console.log('[peer-dump]', JSON.stringify({
          workspaces: store.state.workspaces.map(w => ({ id: w.id, name: w.name, updatedAt: w.updatedAt, group: w.group, tabs: (store.state.tabs[w.id] || []).map(t => t.url) }))
        }));
      }
    } catch (e) { console.error('[peer] action failed:', act.do, e.message); }
  };

  const t0 = Date.now();
  for (const act of script) {
    const wait = Math.max(0, (act.at || 0) - (Date.now() - t0));
    setTimeout(() => run(act), wait);
  }
  // periodic dump + keepalive
  setInterval(() => { console.log('[peer-alive]'); }, 15000);
  process.on('SIGTERM', () => { try { store.flushNow(); } catch { } process.exit(0); });
});
