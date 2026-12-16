#!/usr/bin/env node
/**
 * 下载最新版「中国铁路时刻表 GTFS」（wensimehrp/chinese-railway-gtfs）。
 * 用法：
 *   npm run data:fetch            # 默认经 gh-proxy.com 加速
 *   GH_PROXY= npm run data:fetch  # 直连 GitHub
 * 完成后运行 `npm run data` 重新生成 public/data/*。
 */
import fs from 'node:fs';
import path from 'node:path';

const RAW = path.resolve('data/raw');
fs.mkdirSync(RAW, { recursive: true });

const REPO = 'wensimehrp/chinese-railway-gtfs';
const PROXY = process.env.GH_PROXY ?? 'https://gh-proxy.com/';
const FILES = ['output_gtfs.zip', 'lines.json'];

const relRes = await fetch(`https://api.github.com/repos/${REPO}/releases/latest`, {
  headers: { 'user-agent': 'railmap-fetch', accept: 'application/vnd.github+json' },
});
if (!relRes.ok) throw new Error(`GitHub API ${relRes.status}: ${await relRes.text()}`);
const rel = await relRes.json();
console.log(`latest release: ${rel.tag_name} (${rel.published_at})`);

for (const name of FILES) {
  const asset = (rel.assets || []).find((a) => a.name === name);
  if (!asset) throw new Error(`release 中找不到 ${name}`);
  const direct = asset.browser_download_url;
  const candidates = [PROXY ? PROXY + direct : direct, direct].filter((v, i, a) => v && a.indexOf(v) === i);
  let done = false;
  let lastErr;
  for (const url of candidates) {
    try {
      console.log(`↓ ${name}  ${(asset.size / 1048576).toFixed(1)} MB  via ${new URL(url).host}`);
      const t0 = Date.now();
      const r = await fetch(url, { redirect: 'follow' });
      if (!r.ok || !r.body) throw new Error(`HTTP ${r.status}`);
      const tmp = path.join(RAW, name + '.part');
      const ws = fs.createWriteStream(tmp);
      let n = 0;
      let mark = 0;
      for await (const chunk of r.body) {
        ws.write(chunk);
        n += chunk.length;
        if (n - mark > 15 * 1048576) {
          mark = n;
          const pct = ((n / asset.size) * 100).toFixed(0);
          console.log(`   ${pct}%  ${(n / 1048576).toFixed(1)} MB  ${((Date.now() - t0) / 1000).toFixed(0)}s`);
        }
      }
      await new Promise((res, rej) => ws.end((e) => (e ? rej(e) : res())));
      if (n < asset.size * 0.99) throw new Error(`文件不完整：${n} / ${asset.size} 字节`);
      fs.renameSync(tmp, path.join(RAW, name));
      console.log(`✓ ${name}  ${(n / 1048576).toFixed(1)} MB`);
      done = true;
      break;
    } catch (e) {
      lastErr = e;
      console.warn(`  失败：${e.message}，尝试下一个源…`);
      try {
        fs.rmSync(path.join(RAW, name + '.part'), { force: true });
      } catch {}
    }
  }
  if (!done) throw lastErr;
}
console.log('\n下载完成，接下来执行：npm run data   # 重新生成 public/data');
