/**
 * Muonium 音源插件模板
 *
 * 用法：
 *   1. 把这个文件复制到音源脚本目录
 *      （启动 Muonium → 左下角「音源插件」→ 会自动打开目录）
 *   2. 改掉下面的接口地址，保存即可（无需重启，重新搜索会自动重载）
 *   3. 在搜索框里搜歌，结果会出现在「在线音源」分区
 *
 * 约定：
 *   - search(keyword, page)  返回 { list: Song[] }
 *   - getUrl(song)           返回可直接播放的 http(s) 音频直链
 *   - getLyric(song)         可选，返回 LRC 文本（支持逐字 LRC）
 *
 * Song 至少包含 title；id/artist/album/duration/cover 会用于展示。
 *
 * 可用的宿主 API（沙箱内）：
 *   request(url, options?)  -> { status, headers, body, json() }
 *   fetchJson(url, options?) -> 已解析的 JSON
 *
 * 注意：脚本以你的身份访问网络，请只运行你信任的脚本。
 */

module.exports = {
  name: '我的音源',
  version: '1.0.0',

  /**
   * @param {string} keyword
   * @param {number} page
   * @returns {Promise<{list: Array<{id,title,artist,album,duration,cover}>}>}
   */
  async search(keyword, page = 1) {
    // 换成你自己的搜索接口
    const data = await fetchJson(
      'https://your-api.example.com/search?q=' + encodeURIComponent(keyword) + '&page=' + page
    );
    if (!data || !Array.isArray(data.songs)) return { list: [] };

    return {
      list: data.songs.map((s) => ({
        id: String(s.id),
        title: s.name || s.title,
        artist: s.artist || s.singer || '',
        album: s.album || '',
        duration: Number(s.duration) || 0,
        cover: s.cover || '',
      })),
    };
  },

  /**
   * @param {{id:string,title:string,raw:object}} song
   * @returns {Promise<string>} 音频直链
   */
  async getUrl(song) {
    const data = await fetchJson('https://your-api.example.com/url?id=' + encodeURIComponent(song.id));
    if (!data || !data.url) throw new Error('接口没有返回播放地址');
    return data.url;
  },

  /**
   * 可选：返回 LRC 歌词，支持 <mm:ss.xx> 逐字标签
   * @returns {Promise<string|null>}
   */
  async getLyric(song) {
    try {
      const res = await request('https://your-api.example.com/lyric?id=' + encodeURIComponent(song.id));
      return res.status === 200 ? res.body : null;
    } catch {
      return null;
    }
  },
};
