'use strict';

const { MsEdgeTTS, OUTPUT_FORMAT } = require('msedge-tts');
const { GoogleGenerativeAI } = require('@google/generative-ai');
const keyManager = require('./keyManager');
const https = require('https');

const audioCache = new Map();
const MAX_CACHE_ENTRIES = 200;
const EDGE_TTS_TIMEOUT_MS = 7000;
const GOOGLE_TTS_TIMEOUT_MS = 4500;
const GEMINI_TTS_TIMEOUT_MS = 9000;
const EDGE_COOLDOWN_MS = 15000;
const GEMINI_TTS_COOLDOWN_MS = 60000;
let edgeCooldownUntil = 0;
let geminiTtsCooldownUntil = 0;

function pcmToWavBuffer(pcmBuf, sampleRate = 24000, channels = 1, bitDepth = 16) {
  const header = Buffer.alloc(44);
  const byteRate = sampleRate * channels * (bitDepth / 8);
  const blockAlign = channels * (bitDepth / 8);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + pcmBuf.length, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(bitDepth, 34);
  header.write('data', 36);
  header.writeUInt32LE(pcmBuf.length, 40);
  return Buffer.concat([header, pcmBuf]);
}

async function generateGeminiTTS(cleanedText, voiceName = 'vi-VN-HoaiMyNeural') {
  if (Date.now() < geminiTtsCooldownUntil) throw new Error('Gemini TTS cooling down');
  if (process.env.NODE_TEST_CONTEXT) throw new Error('Skip Gemini TTS in unit tests');
  let activeKey = null;
  try {
    activeKey = keyManager.getActiveKey()?.apiKey;
  } catch {
    activeKey = null;
  }
  if (!activeKey) throw new Error('No active Gemini key');

  const geminiVoice = /HoaiMy/i.test(voiceName) ? 'Aoede' : 'Charon';
  const client = new GoogleGenerativeAI(activeKey);
  const model = client.getGenerativeModel({ model: 'gemini-2.5-flash-preview-tts' });

  let timer;
  try {
    const res = await Promise.race([
      model.generateContent({
        contents: [{
          role: 'user',
          parts: [{
            text: `Đọc tự nhiên bằng tiếng Việt, tốc độ nhanh nhẹn vừa phải như chuyên viên nhân sự đang trao đổi trực tiếp (không đọc chậm rề rà, giữ nguyên thuật ngữ tiếng Anh): ${cleanedText}`
          }]
        }],
        generationConfig: {
          responseModalities: ['AUDIO'],
          speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: geminiVoice } } }
        }
      }),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('Gemini TTS timeout')), GEMINI_TTS_TIMEOUT_MS);
      })
    ]);

    const part = res?.response?.candidates?.[0]?.content?.parts?.[0];
    const b64 = part?.inlineData?.data;
    const mime = String(part?.inlineData?.mimeType || '');
    if (!b64 || b64.length < 400) throw new Error('Empty Gemini TTS audio');
    const rawBuf = Buffer.from(b64, 'base64');
    if (mime.includes('wav') || mime.includes('mpeg') || mime.includes('mp3')) {
      return { buffer: rawBuf, contentType: mime.split(';')[0] || 'audio/wav', provider: 'gemini-tts' };
    }
    const rateMatch = mime.match(/rate=(\d+)/i);
    const sampleRate = rateMatch ? parseInt(rateMatch[1], 10) : 24000;
    return {
      buffer: pcmToWavBuffer(rawBuf, sampleRate, 1, 16),
      contentType: 'audio/wav',
      provider: 'gemini-tts'
    };
  } catch (err) {
    if (keyManager.isRateLimitError?.(err)) {
      geminiTtsCooldownUntil = Date.now() + GEMINI_TTS_COOLDOWN_MS;
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

function cleanTextForSpeech(text) {
  if (!text || typeof text !== 'string') return '';
  let out = text
    // Strip HTML/XML/SSML comments & tags completely so SSML injection (<speak>, <prosody>, <voice>) is neutralized
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<\s*\/?\s*[a-zA-Z][a-zA-Z0-9:-]*(?:\s+[^<>]*)?\/?\s*>/g, ' ')
    .replace(/[<>]/g, ' ')
    .replace(/[*_~`#]/g, '')
    .replace(/\[(?:S|T|A|R)\]|\((?:S|T|A|R)\)/g, ' ')
    .replace(/[\[\]()]/g, ' ')
    .replace(/https?:\/\/\S+/g, '')
    .replace(/[\u{1F600}-\u{1F64F}\u{1F300}-\u{1F5FF}\u{1F680}-\u{1F6FF}\u{2600}-\u{26FF}\u{2700}-\u{27BF}]/gu, '')
    // Cap pathological single-character repetition (e.g. "A" x 3000) and break ultra-long unbroken tokens (>80 chars)
    .replace(/(.)\1{49,}/gu, (_, ch) => Array(10).fill(ch.repeat(5)).join(' '))
    .replace(/\S{81,}/g, token => (token.match(/.{1,60}/g) || [token]).join(' '))
    .replace(/\s+/g, ' ')
    .trim();
  return out;
}

function splitIntoSafeTtsChunks(text, maxLen = 150) {
  const rawUnits = text.match(/[^.!?;,\n]+[.!?;,]?|\S+/g) || [text];
  const parts = [];
  let current = '';

  const flushCurrent = () => {
    if (current.trim()) parts.push(current.trim());
    current = '';
  };

  for (const unit of rawUnits) {
    const trimmedUnit = unit.trim();
    if (!trimmedUnit) continue;

    if (trimmedUnit.length > maxLen) {
      flushCurrent();
      const words = trimmedUnit.split(/\s+/);
      let sub = '';
      for (const w of words) {
        if (w.length > maxLen) {
          if (sub) { parts.push(sub.trim()); sub = ''; }
          const slices = w.match(new RegExp(`.{1,${maxLen}}`, 'g')) || [w];
          slices.forEach(sl => parts.push(sl));
        } else if ((sub ? sub.length + 1 + w.length : w.length) > maxLen) {
          parts.push(sub.trim());
          sub = w;
        } else {
          sub = sub ? `${sub} ${w}` : w;
        }
      }
      if (sub.trim()) parts.push(sub.trim());
      continue;
    }

    if ((current ? current.length + 1 + trimmedUnit.length : trimmedUnit.length) > maxLen) {
      flushCurrent();
      current = trimmedUnit;
    } else {
      current = current ? `${current} ${trimmedUnit}` : trimmedUnit;
    }
  }
  flushCurrent();
  return parts;
}

function getGoogleTTSChunk(text) {
  return new Promise((resolve, reject) => {
    const url = 'https://translate.google.com/translate_tts?ie=UTF-8&q=' + encodeURIComponent(text) + '&tl=vi&client=tw-ob';
    const req = https.get(url, { headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' } }, (res) => {
      if (res.statusCode !== 200) {
        res.resume();
        return reject(new Error('Google TTS status: ' + res.statusCode));
      }
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve(Buffer.concat(chunks)));
      res.on('error', reject);
    });
    req.on('error', reject);
    req.setTimeout(GOOGLE_TTS_TIMEOUT_MS, () => {
      req.destroy();
      reject(new Error('Google TTS timeout'));
    });
  });
}

async function generateGoogleTTSFallback(text) {
  const parts = splitIntoSafeTtsChunks(text, 145);
  const audioBuffers = new Array(parts.length);
  const concurrency = 4;
  let cursor = 0;

  async function worker() {
    while (cursor < parts.length) {
      const idx = cursor++;
      audioBuffers[idx] = await getGoogleTTSChunk(parts[idx]);
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, parts.length) }, () => worker()));
  return Buffer.concat(audioBuffers.filter(Boolean));
}

function fetchEdgeTTS(cleaned, voiceName, timeoutMs = EDGE_TTS_TIMEOUT_MS) {
  return new Promise(async (resolve, reject) => {
    let settled = false;
    let streamRef = null;
    let ttsRef = null;
    const chunks = [];

    const finish = (err, buffer) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (streamRef) {
        try { streamRef.destroy(); } catch {}
      }
      if (ttsRef && typeof ttsRef.close === 'function') {
        try { ttsRef.close(); } catch {}
      }
      if (err) return reject(err);
      resolve(buffer);
    };

    const timer = setTimeout(() => {
      const partial = chunks.length > 0 ? Buffer.concat(chunks) : null;
      if (partial && partial.length > 1000) {
        return finish(null, partial);
      }
      finish(new Error('Edge TTS timeout'));
    }, timeoutMs);

    try {
      const tts = new MsEdgeTTS();
      ttsRef = tts;
      await tts.setMetadata(voiceName, OUTPUT_FORMAT.AUDIO_24KHZ_96KBITRATE_MONO_MP3);
      if (settled) return;
      const { audioStream } = tts.toStream(cleaned, { rate: '+18%' });
      streamRef = audioStream;

      audioStream.on('data', (chunk) => {
        if (!settled) chunks.push(chunk);
      });

      audioStream.on('end', () => {
        finish(null, Buffer.concat(chunks));
      });

      audioStream.on('error', (err) => {
        const partial = chunks.length > 0 ? Buffer.concat(chunks) : null;
        if (partial && partial.length > 1000) {
          return finish(null, partial);
        }
        finish(err);
      });
    } catch (err) {
      finish(err);
    }
  });
}

async function generateSpeechWithMeta(text, voiceName = 'vi-VN-NamMinhNeural') {
  const cleaned = cleanTextForSpeech(text);
  if (!cleaned) {
    throw new Error('Văn bản rỗng sau khi làm sạch');
  }

  const cacheKey = `${voiceName}:${cleaned}`;
  if (audioCache.has(cacheKey)) {
    const cached = audioCache.get(cacheKey);
    if (cached && Buffer.isBuffer(cached.buffer)) return cached;
    if (Buffer.isBuffer(cached)) return { buffer: cached, contentType: 'audio/mpeg', provider: 'cache' };
  }

  let result = null;

  // 1. Ưu tiên giọng AI tự nhiên Gemini Native TTS (tốc độ tự nhiên, phát âm song ngữ Anh-Việt chuẩn)
  if (cleaned.length <= 2200) {
    try {
      result = await generateGeminiTTS(cleaned, voiceName);
    } catch {
      result = null;
    }
  }

  // 2. Microsoft Edge Neural TTS với tốc độ +18% (tối đa 2 lần thử, tránh ban 5 phút gây rơi về giọng Google chậm)
  if ((!result || result.buffer.length < 500) && Date.now() >= edgeCooldownUntil && cleaned.length <= 2200) {
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        const edgeBuf = await fetchEdgeTTS(cleaned, voiceName, cleaned.length > 900 ? 8500 : EDGE_TTS_TIMEOUT_MS);
        if (edgeBuf && edgeBuf.length >= 500) {
          result = { buffer: edgeBuf, contentType: 'audio/mpeg', provider: 'edge-tts' };
          break;
        }
      } catch {
        if (attempt === 2) {
          edgeCooldownUntil = Date.now() + EDGE_COOLDOWN_MS;
        }
      }
    }
  }

  // 3. Google TTS fallback cuối cùng khi mất kết nối hoàn toàn (Frontend sẽ tự tăng playbackRate lên 1.25x)
  if (!result || !result.buffer || result.buffer.length < 500) {
    try {
      const gBuf = await generateGoogleTTSFallback(cleaned);
      if (gBuf && gBuf.length > 0) {
        result = { buffer: gBuf, contentType: 'audio/mpeg', provider: 'google-tts' };
      }
    } catch {
      console.error('[TTS] fallback_unavailable');
      throw new Error('Không thể tạo âm thanh giọng đọc từ tất cả nguồn TTS.');
    }
  }

  if (result && result.buffer && result.buffer.length > 0) {
    if (audioCache.size >= MAX_CACHE_ENTRIES) {
      const firstKey = audioCache.keys().next().value;
      audioCache.delete(firstKey);
    }
    audioCache.set(cacheKey, result);
    return result;
  }

  throw new Error('Không thể tạo file âm thanh');
}

async function generateSpeechMP3(text, voiceName = 'vi-VN-NamMinhNeural') {
  const res = await generateSpeechWithMeta(text, voiceName);
  return res.buffer;
}

module.exports = {
  generateSpeechWithMeta,
  generateSpeechMP3,
  cleanTextForSpeech,
  splitIntoSafeTtsChunks,
  fetchEdgeTTS
};
