/* 清掉测试期间导入的背景，恢复空库 */
(async function () {
  const api = window.muonium;
  const list = await api.bgLibrary();
  const ids = (list.items || []).map((i) => i.id);
  for (const id of ids) await api.bgRemove(id);
  const after = await api.bgLibrary();
  return { removed: ids.length, left: (after.items || []).length, dir: after.dir };
})();
