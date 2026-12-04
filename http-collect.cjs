'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { executeScan, loadWatchState } = require('./scan.cjs');

const board = 'https://bbs.uestc.edu.cn/forum.php?mod=forumdisplay&fid=61&filter=author&orderby=dateline';
const privateDir = path.resolve(process.env.OPENCLAW_STATE_DIR || path.join(os.homedir(), '.openclaw'), 'uestc-bbs-watch-private');
const cookieFile = path.join(privateDir, 'request-cookie');
const cookieNames = ['v3hW_2132_auth', 'v3hW_2132_saltkey', 'v3hW_2132_sid'];
const entities = { amp: '&', quot: '"', apos: "'", lt: '<', gt: '>', nbsp: ' ' };

function filterCookie(value) {
  const line = value.trim().replace(/^Cookie:\s*/i, '');
  if (line.length > 16384 || !/^[\x20-\x7e]+$/.test(line)) throw new Error('Expected a single Cookie request-header value');
  const parts = new Map();
  for (const part of line.split(';')) {
    const boundary = part.indexOf('=');
    if (boundary < 1) continue;
    const name = part.slice(0, boundary).trim();
    if (!cookieNames.includes(name)) continue;
    const token = part.slice(boundary + 1).trim();
    if (!/^[\x21-\x7e]{1,4096}$/.test(token) || parts.has(name)) throw new Error('Invalid or duplicate forum cookie field');
    parts.set(name, token);
  }
  if (!parts.has(cookieNames[0]) || !parts.has(cookieNames[1])) throw new Error('Forum session is missing its auth or saltkey field');
  return cookieNames.filter((name) => parts.has(name)).map((name) => `${name}=${parts.get(name)}`).join('; ');
}

function saveCookie(cookie) {
  fs.mkdirSync(privateDir, { recursive: true, mode: 0o700 });
  fs.chmodSync(privateDir, 0o700);
  const temporary = path.join(privateDir, randomUUID());
  try {
    fs.writeFileSync(temporary, cookie, { mode: 0o600, flag: 'wx' });
    fs.renameSync(temporary, cookieFile);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
}

function text(fragment) {
  return fragment.replace(/<[^>]*>/g, '').replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, (entity, key) => {
    if (key[0] !== '#') return Object.hasOwn(entities, key.toLowerCase()) ? entities[key.toLowerCase()] : entity;
    const isHex = key[1].toLowerCase() === 'x';
    const value = Number.parseInt(key.slice(isHex ? 2 : 1), isHex ? 16 : 10);
    return value > 0 && value <= 0x10ffff ? String.fromCodePoint(value) : entity;
  }).replace(/\s+/gu, ' ').trim();
}

function attr(tag, name) {
  const match = tag.match(new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i'));
  return match ? (match[1] ?? match[2] ?? match[3]) : '';
}

function hasClass(tag, name) {
  return attr(tag, 'class').split(/\s+/).includes(name);
}

function parseBoard(html) {
  const uid = /\bdiscuz_uid\s*=\s*['"]?(\d+)\b/i.exec(html)?.[1];
  if (uid === '0') throw new Error('Forum sees a guest. Refresh the forum Cookie and try again');
  const posts = [];
  for (const [, tag, body] of html.matchAll(/(<tbody\b[^>]*\sid\s*=\s*['"]?normalthread_\d+[^>]*>)([\s\S]*?)<\/tbody\s*>/gi)) {
    const id = /^normalthread_(\d{1,15})$/.exec(attr(tag, 'id'))?.[1];
    if (!id) continue;
    const heading = /<th\b[^>]*>([\s\S]*?)<\/th\s*>/i.exec(body)?.[1] ?? '';
    const titleLink = [...heading.matchAll(/(<a\b[^>]*>)([\s\S]*?)<\/a\s*>/gi)].find(([, link]) => hasClass(link, 's') && hasClass(link, 'xst'));
    if (!titleLink) continue;
    const title = text(titleLink[2]).slice(0, 300);
    if (!title) continue;
    const category = text(/<em\b[^>]*>\s*<a\b[^>]*>([\s\S]*?)<\/a\s*>/i.exec(heading)?.[1] ?? '');
    const authorCell = [...body.matchAll(/(<td\b[^>]*>)([\s\S]*?)<\/td\s*>/gi)].find(([, cell]) => hasClass(cell, 'by'));
    const time = /<em\b[^>]*>([\s\S]*?)<\/em\s*>/i.exec(authorCell?.[2] ?? '')?.[1] ?? '';
    const day = [...time.matchAll(/<span\b[^>]*>/gi)].map(([span]) => attr(span, 'title')).find((value) => /^\d{4}-\d{1,2}-\d{1,2}(?:\s+\d{1,2}:\d{2}(?::\d{2})?)?$/.test(value)) ?? '';
    posts.push({ id, title, category, posted: text(time), day });
  }
  if (posts.length) return posts;
  if (/ˮ�β���|Ȩ�޲���|��Ȩ����|û��Ȩ��/.test(html)) throw new Error('Forum denied access to the secondhand board');
  throw new Error('No recognized listing rows. Check forum login or page layout');
}

async function fetchPage(cookie, page, request = fetch) {
  const response = await request(page === 1 ? board : `${board}&page=${page}`, {
    headers: { Cookie: cookie, Accept: 'text/html' },
    redirect: 'manual',
    signal: AbortSignal.timeout(15000),
  }).catch(() => { throw new Error('Forum request failed or timed out'); });
  if (response.status >= 300 && response.status < 400) throw new Error('Forum returned a redirect. Check the login in your browser');
  if (!response.ok) throw new Error(`Forum request failed with HTTP ${response.status}`);
  if (!response.headers.get('content-type')?.toLowerCase().includes('text/html')) throw new Error('Forum returned an unexpected response type');
  const reader = response.body.getReader();
  const chunks = [];
  let bytes = 0;
  for (;;) {
    const { done, value } = await reader.read().catch(() => { throw new Error('Forum response was interrupted'); });
    if (done) break;
    bytes += value.byteLength;
    if (bytes > 5 * 1024 * 1024) {
      await reader.cancel();
      throw new Error('Forum page exceeds the expected size');
    }
    chunks.push(value);
  }
  return parseBoard(Buffer.concat(chunks).toString('utf8'));
}

function readCookie() {
  try {
    return filterCookie(fs.readFileSync(cookieFile, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') throw new Error('No forum Cookie configured. Use set-cookie with private input');
    throw error;
  }
}

async function main() {
  const [mode, ...rest] = process.argv.slice(2);
  if (rest.length || !['set-cookie', 'probe', 'preview', 'run'].includes(mode)) throw new Error('Usage: node http-collect.cjs set-cookie|probe|preview|run');
  if (mode === 'set-cookie') {
    const cookie = filterCookie(fs.readFileSync(0, 'utf8'));
    const posts = await fetchPage(cookie, 1);
    saveCookie(cookie);
    console.log(JSON.stringify({ status: 'cookie-saved', checked: posts.length }));
    return;
  }

  const state = loadWatchState();
  if (mode === 'run' && !state.configured.length) {
    console.log('NO_REPLY');
    return;
  }
  const cookie = readCookie();
  const posts = await fetchPage(cookie, 1);
  if (mode === 'probe') {
    console.log(JSON.stringify({ status: 'ok', checked: posts.length }));
    return;
  }
  if (mode === 'run' && state.cursor > 0) {
    for (let page = 2; page <= 3 && posts.every((post) => Number(post.id) > state.cursor); page++) {
      posts.push(...await fetchPage(cookie, page));
    }
  }
  const result = executeScan(mode, { access: 'ok', posts }, state);
  console.log(typeof result === 'string' ? result : JSON.stringify(result));
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

module.exports = { fetchPage, filterCookie, parseBoard };
