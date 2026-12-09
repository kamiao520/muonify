/* 五种歌词版式 + 波形进度条的结构检查 */
(async function () {
  const api = window.muonium;
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const out = {};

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
  MU.lyricsView.setStyle('classic');
  MU.lyricsView.openStage();
  for (let i = 0; i < 30 && !MU.lyricsView.scroller; i++) await wait(200);
  await wait(600);

  // 冻住播放器，固定在 78 秒
  const orig = MU.lyricsView.onTime.bind(MU.lyricsView);
  MU.lyricsView.onTime = () => {};
  orig(78, 214);
  await wait(1400);

  // 等真波形解码完（8MB 大约 1.6 秒，给足余量）
  for (let i = 0; i < 25 && MU.lyricsView.wave.source !== 'decoded'; i++) await wait(400);

  const V = MU.lyricsView;
  const canvas = document.querySelector('#lyr-wave');
  out.wave = {
    source: V.wave.source,
    peaks: V.wave.peaks.length,
    bars: Number(canvas.dataset.bars),
    ratio: canvas.dataset.ratio,
    cssW: Math.round(canvas.getBoundingClientRect().width),
    cssH: Math.round(canvas.getBoundingClientRect().height),
    bitmapW: canvas.width,
    aria: canvas.getAttribute('aria-valuetext'),
  };

  // 样式选择器：收起时只有一个按钮，点开才是列表
  const bar = document.querySelector('#lyr-styles');
  const trigger = bar.querySelector('.lyr__style-cur');
  out.menu = {
    label: trigger.querySelector('.lyr__style-label').textContent,
    items: bar.querySelectorAll('.lyr__style-item').length,
    closedItemsVisible: getComputedStyle(bar.querySelector('.lyr__style-menu')).display,
  };
  trigger.click();
  await wait(220);
  out.menu.openedItemsVisible = getComputedStyle(bar.querySelector('.lyr__style-menu')).display;
  out.menu.expanded = trigger.getAttribute('aria-expanded');
  bar.querySelector('.lyr__style-item[data-style="cascade"]').click();
  await wait(500);
  out.menu.afterPick = {
    label: trigger.querySelector('.lyr__style-label').textContent,
    style: V.style,
    menuDisplay: getComputedStyle(bar.querySelector('.lyr__style-menu')).display,
  };
  V.setStyle('classic');
  await wait(400);

  // 拖动：在 40% 处按下再松开，看有没有把 seek 发出去
  const seen = [];
  const origSeek = MU.player.seekRatio.bind(MU.player);
  MU.player.seekRatio = (r) => { seen.push(+r.toFixed(3)); };
  const rect = canvas.getBoundingClientRect();
  const fire = (type, x) => canvas.parentElement.dispatchEvent(new PointerEvent(type, {
    bubbles: true, clientX: rect.left + rect.width * x, clientY: rect.top + 20, button: 0, pointerId: 1,
  }));
  fire('pointerdown', 0.4);
  await wait(40);
  fire('pointerup', 0.4);
  await wait(60);
  MU.player.seekRatio = origSeek;
  out.drag = { emitted: seen, ratioOnCanvas: canvas.dataset.ratio };

  // 逐个版式量一遍
  const styles = ['classic', 'cinema', 'tele', 'cascade', 'cloud'];
  out.styles = {};
  for (const id of styles) {
    V.setStyle(id);
    await wait(1100);
    const stage = document.querySelector('#lyr-stage');
    const rows = [...document.querySelectorAll('.lyr-line')];
    const cur = rows.findIndex((r) => r.dataset.state === 'current');
    const sb = stage.getBoundingClientRect();
    const anchorVar = parseFloat(getComputedStyle(stage).getPropertyValue('--lyr-anchor')) || 0.38;
    const anchor = sb.top + sb.height * anchorVar;
    const rb = rows[cur].getBoundingClientRect();
    const vis = rows.filter((r) => getComputedStyle(r).display !== 'none').length;
    const nextRow = rows[cur + 1];
    const side = document.querySelector('.lyr__side');
    const rail = document.querySelector('#lyr-rail');
    const tp = document.querySelector('#lyr-transport');
    const waveHost = document.querySelector('#lyr-wave-host');
    out.styles[id] = {
      dataset: stage.dataset.style,
      rootDataset: document.querySelector('#lyr').dataset.style,
      cur,
      visibleRows: vis,
      totalRows: rows.length,
      curMid: Math.round((rb.top + rb.bottom) / 2),
      anchor: Math.round(anchor),
      anchorVar,
      intro: stage.classList.contains('is-intro'),
      delta: Math.round((rb.top + rb.bottom) / 2 - anchor),
      font: getComputedStyle(rows[cur].querySelector('.lyr-line__main')).fontSize,
      family: getComputedStyle(rows[cur].querySelector('.lyr-line__main')).fontFamily.split(',')[0],
      transform: getComputedStyle(rows[cur].querySelector('.lyr-line__main')).textTransform,
      timeLabel: rows[cur].dataset.time,
      nextIsNext: nextRow ? nextRow.classList.contains('is-next') : null,
      nonCurDisplay: getComputedStyle(rows[cur + 2] || rows[rows.length - 1]).display,
      pill: [...document.querySelectorAll('.lyr__style-btn')].map((b) => b.textContent).join('/'),
      chrome: {
        side: getComputedStyle(side).display,
        rail: getComputedStyle(rail).display,
        railFill: rail.querySelector('i').style.width,
        transport: getComputedStyle(tp).display,
        transportOpacity: getComputedStyle(tp).opacity,
        waveVisible: waveHost.getBoundingClientRect().width > 0,
      },
    };
  }

  V.setStyle('cinema');
  await wait(400);

  // 开头（还没有已唱句）时整块要往下压一点
  V.setStyle('classic');
  await wait(300);
  orig(1, 214);
  await wait(700);
  const stageEl = document.querySelector('#lyr-stage');
  out.intro = {
    cls: stageEl.classList.contains('is-intro'),
    anchor: getComputedStyle(stageEl).getPropertyValue('--lyr-anchor').trim(),
  };

  // 影院：控件平时藏起来，鼠标压到下缘才浮出
  const root = document.querySelector('#lyr');
  root.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 500, clientY: window.innerHeight - 30 }));
  await wait(700);
  out.cinemaHover = {
    cls: root.classList.contains('is-hover-foot'),
    opacity: getComputedStyle(document.querySelector('#lyr-transport')).opacity,
  };
  root.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 500, clientY: 120 }));
  await wait(600);
  out.cinemaLeave = {
    cls: root.classList.contains('is-hover-foot'),
    opacity: getComputedStyle(document.querySelector('#lyr-transport')).opacity,
  };

  // 底部细进度点击跳转（要先切到有进度线的版式）
  V.setStyle('cascade');
  await wait(400);
  const railSeen = [];
  const bakSeek = MU.player.seekRatio.bind(MU.player);
  MU.player.seekRatio = (r) => railSeen.push(+r.toFixed(3));
  const rail = document.querySelector('#lyr-rail');
  const rb = rail.getBoundingClientRect();
  rail.dispatchEvent(new PointerEvent('pointerdown', {
    bubbles: true, pointerId: 3, button: 0, clientX: rb.left + rb.width * 0.3, clientY: rb.top + 4,
  }));
  rail.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 3 }));
  await wait(80);
  MU.player.seekRatio = bakSeek;
  out.railSeek = railSeen;

  return out;
})();
