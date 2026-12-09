/* 背景库：扫工坊、导入一个最小视频、面板渲染、删除清理 */
(async function () {
  const api = window.muonium;
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const out = {};

  const we = await api.bgWeLibrary();
  out.weOk = !!(we && we.ok);
  out.weReason = (we && we.reason) || '';
  out.weTotal = we && we.items ? we.items.length : 0;
  out.weVideo = we && we.items ? we.items.filter((i) => i.kind === 'video').length : 0;
  out.weImage = we && we.items ? we.items.filter((i) => i.kind === 'image').length : 0;
  out.weBlocked = we && we.items ? we.items.filter((i) => !i.kind).length : 0;
  const blocked = (we && we.items ? we.items : []).find((i) => !i.kind);
  out.blockedWhy = blocked ? blocked.why : '';

  const vids = ((we && we.items) || []).filter((i) => i.kind === 'video').sort((a, b) => a.size - b.size);
  if (vids.length) {
    const pick = vids[0];
    out.pickTitle = pick.title;
    out.pickMB = Math.round(pick.size / 1048576);
    const imp = await api.bgImportWe([pick.id]);
    out.imported = imp && imp.added ? imp.added.length : 0;
    const row = imp && imp.added && imp.added[0];
    if (row) {
      out.importedType = row.type;
      out.importedBytes = row.bytes;

      const host = document.createElement('div');
      host.style.cssText = 'position:fixed;left:0;top:0;width:700px;height:520px;z-index:9999;';
      document.body.appendChild(host);
      MU.BgLibUI.mount(host, { current: () => ({ mode: 'lib', id: row.id, path: row.file }) });
      await wait(700);
      out.cards = host.querySelectorAll('.bgcard').length;
      out.activeCards = host.querySelectorAll('.bgcard.is-active').length;
      out.acts = [...host.querySelectorAll('.bglib__act')].map((b) => b.textContent);
      out.thumbKinds = [...host.querySelectorAll('.bgcard__thumb')].map((t) =>
        t.querySelector('video') ? 'video' : t.querySelector('img') ? 'img' : 'ph'
      );
      out.hasEmpty = !!host.querySelector('.bglib__empty');
      host.remove();

      const list = await api.bgLibrary();
      const hit = (list.items || []).find((r) => r.file === row.file);
      out.listed = !!hit;
      if (hit) await api.bgRemove(hit.id);
      const after = await api.bgLibrary();
      out.stillThere = (after.items || []).some((r) => r.file === row.file);
      out.dir = after.dir || '';
    }
  }

  // 二次导入同一张应被跳过（此时已删除，重新导入检查 skipped 文案）
  if (vids.length) {
    const pick = vids[0];
    await api.bgImportWe([pick.id]);
    const dup = await api.bgImportWe([pick.id]);
    out.dupSkipped = dup && dup.skipped ? dup.skipped.length : 0;
    out.dupWhy = dup && dup.skipped && dup.skipped[0] ? dup.skipped[0].why : '';
    const list = await api.bgLibrary();
    for (const r of list.items || []) await api.bgRemove(r.id);
  }
  return out;
})();
