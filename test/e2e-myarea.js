/* E2E：账号卡在「我的」区最顶层 + 最近播放/我喜欢的能收在线曲目 */
(async () => {
  const out = {};
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const backup = {
    recent: (MU.state.recent || []).slice(),
    liked: (MU.state.liked || []).slice(),
    remoteTracks: Object.assign({}, MU.state.remoteTracks || {}),
  };
  try {
    /* ---------- 1. 账号卡的位置 ---------- */
    const box = document.querySelector('#rail-account');
    const nav = box && box.parentElement;
    const label = nav && nav.querySelector('.rail__label');
    const recentBtn = nav && nav.querySelector('[data-view="recent"]');
    out.accountInMyNav = !!(nav && nav.classList.contains('rail__nav') && label && /我的/.test(label.textContent));
    out.accountRightAfterLabel = !!(box && box.previousElementSibling === label);
    out.accountAboveRecent = !!(
      box &&
      recentBtn &&
      box.compareDocumentPosition(recentBtn) & Node.DOCUMENT_POSITION_FOLLOWING
    );
    out.accountVisible = !!(box && !box.hidden);
    out.accountText = box ? box.textContent.replace(/\s+/g, ' ').trim().slice(0, 60) : '';

    /* ---------- 2. 在线曲目进两个列表 ---------- */
    const fake = {
      id: 'src:kugou:e2e-remote-1',
      path: 'src:kugou:e2e-remote-1',
      name: 'E2E 在线曲目',
      title: 'E2E 在线曲目',
      artist: 'E2E 歌手',
      album: 'E2E 专辑',
      duration: 201,
      coverUrl: '',
      isRemote: true,
      sourceId: 'kugou',
      raw: { hash: 'ABCDEF', album_id: 1, audio_id: 2, big: 'x'.repeat(5000) },
      url: '',
    };
    MU.library.rememberRemote(fake);
    MU.player.pushRecent(fake);
    MU.library.toggleLike(fake);

    out.recentHasRemote = MU.library.recentTracks().some((t) => t.id === fake.id);
    out.likedHasRemote = MU.library.likedTracks().some((t) => t.id === fake.id);
    out.findTrackRevives = !!(MU.library.findTrack(fake.id) || {}).isRemote;
    out.snapshotSaved = !!(MU.state.remoteTracks || {})[fake.id];
    out.rawBigDropped = !((MU.state.remoteTracks[fake.id] || {}).raw || {}).big;
    out.rawHashKept = ((MU.state.remoteTracks[fake.id] || {}).raw || {}).hash === 'ABCDEF';

    /* ---------- 3. 两个页面都画得出来 ---------- */
    MU.bus.emit('ui:navigate', 'liked');
    await wait(450);
    out.likedPageHasIt = /E2E 在线曲目/.test((document.querySelector('#stage') || {}).textContent || '');
    out.likedSub = (document.querySelector('.view__sub') || {}).textContent || '';

    MU.bus.emit('ui:navigate', 'home');
    await wait(450);
    out.homeHasIt = /E2E 在线曲目/.test((document.querySelector('#stage') || {}).textContent || '');

    /* ---------- 4. 首页歌单卡片的排版 ---------- */
    for (let i = 0; i < 14; i++) {
      if (document.querySelector('.pl-card')) break;
      await wait(300);
    }
    const card = document.querySelector('.pl-card');
    if (card) {
      const art = card.querySelector('.pl-card__art').getBoundingClientRect();
      const name = card.querySelector('.pl-card__name').getBoundingClientRect();
      out.plCards = document.querySelectorAll('.pl-card').length;
      out.plNameBelowArt = name.top >= art.bottom - 1;
      out.plArtRatio = +(art.height / Math.max(1, art.width)).toFixed(2);
      out.plGap = +(name.top - art.bottom).toFixed(1);
    }
    out.homeSub = (document.querySelector('.view__sub') || {}).textContent || '';
  } catch (e) {
    out.fail = (e && e.message) || String(e);
  } finally {
    // 探针不留痕：把状态还原成跑之前的样子
    MU.state.recent = backup.recent;
    MU.state.liked = backup.liked;
    MU.state.remoteTracks = backup.remoteTracks;
    MU.store.saveNow();
    MU.bus.emit('ui:navigate', 'home');
  }
  return out;
})()
