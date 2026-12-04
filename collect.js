() => {
  const url = new URL(location.href);
  if (url.origin !== 'https://bbs.uestc.edu.cn' || url.searchParams.get('fid') !== '61' || url.searchParams.get('orderby') !== 'dateline') {
    return { access: 'wrong-page' };
  }
  const rows = [...document.querySelectorAll('#threadlisttableid tbody[id^="normalthread_"]')];
  if (!rows.length) return { access: 'no-list', reason: document.querySelector('#messagetext p')?.textContent.trim() };

  const posts = [];
  for (const row of rows) {
    const title = row.querySelector('a.s.xst')?.textContent.trim();
    const id = row.id.replace(/^normalthread_/, '');
    if (!title || !/^\d+$/.test(id)) continue;
    const time = row.querySelector('td.by em');
    const category = row.querySelector('th em a')?.textContent.trim() ?? '';
    const posted = time?.textContent.trim().replace(/\s+/g, ' ') ?? '';
    const day = time?.querySelector('span[title]')?.getAttribute('title') ?? '';
    posts.push({ id, title, posted, day, category });
  }
  const next = document.querySelector('#pgt .pg a.nxt')?.getAttribute('href') ?? '';
  return { access: 'ok', posts, next };
}
