/* 验证封面 + 账号卡 */
(async () => {
  const out = {};
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  try {
    await MU.sources.init(true);
    const acc = await MU.sources.account();
    out.account = acc ? { nickname: acc.nickname, avatar: String(acc.avatar||'').slice(0,60), isVip: acc.isVip, lvl: acc.vipLevel, end: acc.vipEndTime } : null;

    MU.bus.emit('ui:navigate', 'online');
    for (let i = 0; i < 30; i++) {
      if (document.querySelectorAll('.pl-card').length) break;
      await wait(300);
    }
    await wait(1200);

    const card = document.querySelector('#rail-account');
    out.accountCardHidden = card ? card.hidden : 'no-el';
    out.accountCardText = card ? card.textContent.replace(/\s+/g, ' ').trim() : null;
    out.accountAvatarImg = card ? Boolean(card.querySelector('img')) : false;

    const arts = Array.from(document.querySelectorAll('.pl-card__art'));
    out.cards = arts.length;
    out.cardsWithImg = arts.filter((a) => a.querySelector('img')).length;
    out.coverSrcs = arts.map((a) => { const i = a.querySelector('img'); return i ? i.src.slice(0, 70) : null; }).filter(Boolean);
  } catch (e) {
    out.fail = (e && e.message) || String(e);
  }
  return out;
})()
