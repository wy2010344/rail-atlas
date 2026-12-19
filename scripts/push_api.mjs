// One-off: push local commit to GitHub via REST Git Data API (proxy blocks git push)
import { execSync } from 'node:child_process';
import fs from 'node:fs';

const REPO = 'wy2010344/rail-atlas';
const token = process.argv[2];
if (!token) { console.error('usage: node scripts/push_api.mjs <token>'); process.exit(1); }
const api = (path, body, method) => fetch(`https://api.github.com/repos/${REPO}/${path}`, {
  method: method || (body === undefined ? 'GET' : 'POST'),
  headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'user-agent': 'railmap-push' },
  body: body === undefined ? undefined : JSON.stringify(body),
}).then(async (r) => { if (!r.ok) throw new Error(`${path}: HTTP ${r.status} ${await r.text()}`); return r.json(); });

const git = (c) => execSync(c, { encoding: 'utf-8' }).trim();
const localSha = git('git rev-parse HEAD');
const msg = git('git log -1 --format=%s');
const [an, ae, ad, cn, ce, cd] = ['%an', '%ae', '%aI', '%cn', '%ce', '%cI'].map((f) => git(`git log -1 --format=${f}`));

const remoteRef = await api('git/ref/heads/main');
const remoteSha = remoteRef.object.sha;
if (remoteSha === localSha) { console.log('already up to date'); process.exit(0); }
const baseTree = (await api(`git/commits/${remoteSha}`)).tree.sha;

const files = git(`git diff --name-status ${remoteSha} HEAD`).split('\n').filter(Boolean);
console.log('changed files:', files.length);
const treeEntries = [];
for (const line of files) {
  const [st, ...p] = line.split('\t');
  const f = p.join('\t');
  if (st === 'D') { treeEntries.push({ path: f, sha: null, mode: '100644', type: 'blob' }); continue; }
  // Read the blob from the commit, not the working tree: the working tree is
  // CRLF on Windows (core.autocrlf=true), which would push CRLF content and
  // diverge from the local commit's LF blobs.
  const content = execSync(`git show HEAD:${JSON.stringify(f)}`);
  const b64 = content.toString('base64');
  const blob = await api('git/blobs', { content: b64, encoding: 'base64' });
  treeEntries.push({ path: f, sha: blob.sha, mode: '100644', type: 'blob' });
  console.log('  blob', f, `${(content.length / 1048576).toFixed(1)}MB`);
}
const tree = await api('git/trees', { base_tree: baseTree, tree: treeEntries });
const commit = await api('git/commits', {
  message: msg, tree: tree.sha, parents: [remoteSha],
  author: { name: an, email: ae, date: ad },
  committer: { name: cn, email: ce, date: cd },
});
await api('git/refs/heads/main', { sha: commit.sha, force: false }, 'PATCH'); // update ref
console.log('pushed:', commit.sha);
