'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

const stateDir = path.resolve(process.env.OPENCLAW_STATE_DIR || path.join(os.homedir(), '.openclaw'), 'workspace', 'uestc-bbs-watch-state');
const cursorFile = path.join(stateDir, 'cursor.json');
const watchesFile = path.join(stateDir, 'watches.json');
const defaultExcludes = /�ѳ�|����|����|�ѽ��|��Ԥ[����]|��|����|�г���|����|����|���|����|����|����|^(?:[\[��(��]\s*)*(?:��(?!��|��|��|��|ʰ)|��(?!��|ְ|��))/u;

function normalize(value) {
  return value.normalize('NFKC').toLowerCase().replace(/[\p{P}\p{Z}\s]+/gu, '');
}

function save(file, data) {
  fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  const temporary = path.join(stateDir, `${randomUUID()}.tmp`);
  try {
    fs.writeFileSync(temporary, JSON.stringify(data, null, 2), { mode: 0o600, flag: 'wx' });
    fs.renameSync(temporary, file);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
}

function read(file, fallback) {
  try {
    if (fs.statSync(file).size > 400_000) throw new Error('Input file exceeds 400 KB');
    return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  } catch (error) {
    if (error.code === 'ENOENT' && fallback !== undefined) return fallback;
    throw error;
  }
}

function groups(value) {
  if (!Array.isArray(value) || value.length > 20) throw new Error('Expected a list of up to 20 watches');
  return value.map((group) => {
    if (!group || typeof group.name !== 'string' || !group.name.trim() || group.name.length > 60) throw new Error('Invalid watch name');
    function terms(list) {
      if (!Array.isArray(list) || list.length > 20 || list.some((term) => typeof term !== 'string' || term.length > 60 || !normalize(term))) {
        throw new Error(`Invalid keyword list for ${group.name}`);
      }
      return [...new Set(list.map(normalize))];
    }
    const keywords = terms(group.keywords);
    if (!keywords.length) throw new Error(`Missing keywords for ${group.name}`);
    return { name: group.name.trim(), keywords, exclude: terms(group.exclude ?? []) };
  });
}

function scan(mode, input, watches, cursor) {
  if (input.access !== 'ok' || !Array.isArray(input.posts) || !input.posts.length || input.posts.length > 400) {
    throw new Error('Expected a verified ����ר�� post list');
  }
  const rows = new Map();
  for (const row of input.posts) {
    if (!row || !/^\d{1,15}$/.test(String(row.id)) || typeof row.title !== 'string' || !row.title.trim()) continue;
    rows.set(Number(row.id), row);
  }
  if (!rows.size) throw new Error('No valid thread IDs');
  const ids = [...rows.keys()];
  const latest = Math.max(...ids);
  const initial = mode === 'run' && cursor === 0;
  const matches = [];
  if (!initial) {
    for (const [id, row] of rows) {
      if (mode === 'run' && id <= cursor) continue;
      const category = String(row.category ?? '');
      if (/�ѽ��|��Ʒ���|����|Ͷ��|���/.test(category) || defaultExcludes.test(row.title)) continue;
      const title = normalize(row.title);
      const hit = watches.filter((watch) => watch.keywords.some((term) => title.includes(term)) && !watch.exclude.some((term) => title.includes(term)));
      if (!hit.length) continue;
      const safeTitle = row.title.replace(/(?:΢��|�绰|�ֻ�|VX|QQ)\s*[��:��]?\s*[a-z\d_-]{5,}/giu, '').replace(/[\p{Cc}\p{Cf}]/gu, ' ').trim();
      matches.push({ title: safeTitle, category, posted: String(row.posted ?? ''), day: String(row.day ?? ''), watches: hit.map((watch) => watch.name), url: `https://bbs.uestc.edu.cn/forum.php?mod=viewthread&tid=${id}` });
    }
  }
  return { initial, checked: rows.size, overlap: cursor === 0 || Math.min(...ids) <= cursor, matches, latest: Math.max(latest, cursor) };
}

function loadWatchState() {
  const cursor = read(cursorFile, { latest: 0 }).latest;
  if (!Number.isSafeInteger(cursor) || cursor < 0) throw new Error('Invalid saved cursor');
  return { cursor, configured: read(watchesFile, []) };
}

function executeScan(mode, input, { cursor, configured }) {
  const watches = groups(mode === 'preview' && input.watches ? input.watches : configured);
  if (mode === 'run' && !watches.length) return 'NO_REPLY';
  const result = scan(mode, input, watches, cursor);
  if (mode === 'run') save(cursorFile, { latest: result.latest });
  return result;
}

if (require.main === module) {
  try {
    const [mode, inputName] = process.argv.slice(2);
    const state = loadWatchState();
    const { cursor, configured } = state;
    if (mode === 'status') {
      groups(configured);
      console.log(JSON.stringify({ cursor, watches: configured }));
    } else if (['preview', 'run'].includes(mode) && /^input-[a-z0-9-]{1,60}\.json$/.test(inputName || '')) {
      const inputFile = path.join(stateDir, inputName);
      const input = read(inputFile);
      const result = executeScan(mode, input, state);
      fs.unlinkSync(inputFile);
      console.log(typeof result === 'string' ? result : JSON.stringify(result));
    } else {
      throw new Error('Usage: node scan.cjs status | (preview|run) input-<label>.json');
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

module.exports = { executeScan, groups, loadWatchState, scan };
