/* 歌词背景：壁纸引擎探测、选择器结构、视频背景能否真的解码播放 */
(async function () {
  const api = window.muonium;
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const out = {};

  const VIDEO = 'C:\\Program Files (x86)\\Steam\\steamapps\\workshop\\content\\431960\\2706541977\\Paradise_by_visualdon_loop.mp4';

  // 0) 先让歌词页有歌可显示
  const lists = await api.sources.playlists('kugou');
  const arr = Array.isArray(lists) ? lists : (lists && lists.list) || [];
  const fav = arr.find((p) => p.name && p.name.indexOf('我喜欢') >= 0);
  const page = await api.sources.playlistTracks('kugou', fav.id, 1);
  const items = Array.isArray(page) ? page : (page && page.list) || [];
  const item = items.find((s) => String(s.title).indexOf('Gotta Have You') >= 0) || items[1];
  const track = MU.sources.toTrack(Object.assign({}, item, { sourceId: 'kugou' }));
  await MU.sources.resolve(track);
  for (let i = 0; i < 20 && !track.lyricsRaw; i++) await wait(400);
  MU.player.current = track;
  MU.bus.emit('player:track', track);
  await wait(400);

  // 1) 壁纸引擎探测：当前是 scene.pkg，应明确说读不了
  out.we = await api.lyricsWeWallpaper();

  // 2) 选择器结构
  const pick = document.querySelector('#lyr-bgpick');
  out.picker = {
    exists: !!pick,
    items: pick ? [...pick.querySelectorAll('.lyr__bgpick-item')].map((b) => b.dataset.mode) : [],
    menuShown: pick ? getComputedStyle(pick.querySelector('.lyr__bgpick-menu')).display : null,
  };
  pick.querySelector('button').click();
  await wait(200);
  out.picker.afterOpen = getComputedStyle(pick.querySelector('.lyr__bgpick-menu')).display;
  out.picker.expanded = pick.querySelector('button').getAttribute('aria-expanded');

  // 点一次「壁纸引擎」，看提示文案是否落到面板里
  pick.querySelector('.lyr__bgpick-item[data-mode="we"]').click();
  const noteEl = pick.querySelector('.lyr__bgpick-note');
  for (let i = 0; i < 25 && /正在读/.test(noteEl.textContent); i++) await wait(160);
  out.weNote = noteEl.textContent;
  pick.querySelector('button').click();
  await wait(150);

  // 3) 本地 video 当背景
  MU.lyricsView.setBg({ mode: 'file', path: VIDEO });
  MU.lyricsView.openStage();
  await wait(600);
  for (let i = 0; i < 40; i++) {
    const v = document.querySelector('#lyr-media video');
    if (v && v.readyState >= 2) break;
    await wait(300);
  }
  const v = document.querySelector('#lyr-media video');
  out.video = v
    ? {
        readyState: v.readyState,
        paused: v.paused,
        w: v.videoWidth,
        h: v.videoHeight,
        muted: v.muted,
        loop: v.loop,
        src: v.getAttribute('src').slice(0, 46),
        hidden: getComputedStyle(document.querySelector('#lyr-media')).display,
      }
    : null;
  out.rootCls = document.querySelector('#lyr').className;
  out.bgDisplay = getComputedStyle(document.querySelector('#lyr-bg')).display;

  // 4) 图片也能当背景，且模式互斥（video 要停下来）
  MU.lyricsView.setBg({ mode: 'file', path: 'C:/Users/卡马浩天/WorkBuddy/2026-12-07-15-15-42/muonium-desktop/test/shot-style-cloud.png' });
  await wait(500);
  out.image = {
    tag: (document.querySelector('#lyr-media .bg-el') || {}).tagName || null,
    videos: document.querySelectorAll('#lyr-media video').length,
    hasMedia: document.querySelector('#lyr').classList.contains('has-media'),
  };

  // 收尾：切回跟随封面，别把测试路径留在设置里
  MU.lyricsView.setBg({ mode: 'cover', path: null });
  await wait(300);
  out.afterReset = {
    hasMedia: document.querySelector('#lyr').classList.contains('has-media'),
    mediaChildren: document.querySelector('#lyr-media').children.length,
    bgDisplay: getComputedStyle(document.querySelector('#lyr-bg')).display,
  };
  // 截图时再挂回视频背景，便于看效果
  MU.lyricsView.setBg({ mode: 'file', path: VIDEO });
  await wait(1200);
  MU.lyricsView.closeBgPicker();

  return out;
})();
