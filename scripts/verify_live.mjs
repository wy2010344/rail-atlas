// Headless verify: load site, collect console errors, probe rendered rail features
import { spawn } from 'node:child_process';
import fs from 'node:fs';

const URL_TO_TEST = process.argv[2] || 'https://wy2010344.github.io/rail-atlas/';
const chrome = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const port = 9333;
const proc = spawn(chrome, [
  '--headless=new', `--remote-debugging-port=${port}`, '--no-first-run', '--no-default-browser-check',
  '--user-data-dir=' + process.env.TEMP + '/railmap-verify', '--disable-gpu', 'about:blank',
], { stdio: 'ignore' });
process.on('exit', () => proc.kill());

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let target;
for (let i = 0; i < 20; i++) {
  try { target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === 'page'); break; }
  catch { await sleep(500); }
}
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((r) => (ws.onopen = r));
let id = 0;
const pending = new Map();
const errors = [];
ws.onmessage = (ev) => {
  const m = JSON.parse(ev.data);
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); return; }
  if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails?.exception?.description || m.params.exceptionDetails?.text);
  if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error') errors.push(m.params.entry.text);
};
const send = (method, params = {}) => new Promise((res) => { const i = ++id; pending.set(i, res); ws.send(JSON.stringify({ id: i, method, params })); });
const evl = async (expr) => {
  const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
  return r.result?.result?.value ?? r.result?.result?.description ?? JSON.stringify(r.result);
};

await send('Runtime.enable'); await send('Log.enable'); await send('Page.enable');
await send('Page.navigate', { url: URL_TO_TEST });
await sleep(9000);
console.log('title:', await evl('document.title'));
console.log('map canvas:', await evl("!!document.querySelector('.maplibregl-canvas')"));
console.log('rail-P rendered:', await evl("(async()=>{const c=document.querySelector('.maplibregl-canvas');return c&&c.width>0?'canvas '+c.width+'x'+c.height:'no canvas'})()"));
const shot = await send('Page.captureScreenshot', { format: 'png' });
if (shot.result?.data) fs.writeFileSync(process.env.TEMP + '/railmap-live.png', Buffer.from(shot.result.data, 'base64'));
console.log('screenshot saved:', process.env.TEMP + '/railmap-live.png');
console.log('n1162 in trips:', await evl("fetch(new URL('data/trips.json',document.baseURI)).then(r=>r.json()).then(t=>{const arr=t.trips||t;const f=arr.find?arr.find(x=>x.no==='N1162'):null;return f?JSON.stringify({sid:f.s,cls:f.cls}).slice(0,120):'NOT FOUND'})"));
await sleep(1000);
console.log('console/page errors:', errors.length ? errors.slice(0, 5) : 'none');
ws.close(); proc.kill();
