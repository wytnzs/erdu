// 耳读音色代理：把句子交给 Edge 的神经音色，返回 mp3
// 只用到一个依赖 msedge-tts（部署时由 Netlify 打包进函数）
const { MsEdgeTTS, OUTPUT_FORMAT } = require('msedge-tts');

const MAX_CHARS = 900;

const VOICES = {
  'zh-CN-YunxiNeural': '云希',
  'zh-CN-YunyangNeural': '云扬',
  'zh-CN-YunjianNeural': '云健',
  'zh-CN-YunxiaNeural': '云夏',
  'zh-CN-XiaoxiaoNeural': '晓晓',
  'zh-CN-XiaoyiNeural': '晓伊',
};

// 简单缓存：同一句话反复听（重播、回退）就不必再请求
const cache = new Map();
const CACHE_MAX = 60;

function cacheKey(text, voice, rate) {
  return `${voice}|${rate}|${text}`;
}

exports.handler = async (event) => {
  const q = event.queryStringParameters || {};
  const voice = VOICES[q.voice] ? q.voice : 'zh-CN-YunxiNeural';
  const text = String(q.text || '').trim();
  const rate = /^[+-]?\d{1,3}(?:\.\d{1,2})?%$/.test(q.rate || '') ? q.rate : '+0%';

  if (!text) {
    return json(400, { error: '缺少 text' });
  }
  if (text.length > MAX_CHARS) {
    return json(413, { error: '这一段太长了' });
  }

  const key = cacheKey(text, voice, rate);
  const hit = cache.get(key);
  if (hit) {
    return {
      statusCode: 200,
      headers: {
        'content-type': 'audio/mpeg',
        'cache-control': 'public, max-age=86400',
        'x-cache': 'hit',
      },
      body: hit.toString('base64'),
      isBase64Encoded: true,
    };
  }

  const tts = new MsEdgeTTS();
  try {
    await tts.setMetadata(voice, OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3);
    const { audioStream } = tts.toStream(text, { rate });
    const chunks = [];
    let total = 0;
    for await (const chunk of audioStream) {
      const buf = Buffer.from(chunk);
      chunks.push(buf);
      total += buf.length;
      if (total > 4 * 1024 * 1024) break;
    }
    const audio = Buffer.concat(chunks);
    if (!audio.length) throw new Error('没有拿到音频');

    if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value);
    cache.set(key, audio);

    return {
      statusCode: 200,
      headers: {
        'content-type': 'audio/mpeg',
        'cache-control': 'public, max-age=86400',
        'x-cache': 'miss',
      },
      body: audio.toString('base64'),
      isBase64Encoded: true,
    };
  } catch (err) {
    return json(502, { error: String((err && err.message) || err) });
  } finally {
    try {
      tts.close();
    } catch {}
  }
};

function json(status, body) {
  return {
    statusCode: status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
    body: JSON.stringify(body),
  };
}
