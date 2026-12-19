// Decides when a run of recognised English is ready to translate.
// Translating whole sentences gives far better results than word-by-word,
// but waiting too long makes subtitles lag. This splits at sentence ends,
// at pauses (speech_final / UtteranceEnd), or at a clause break once a run gets long.
(function (root) {
  'use strict';
  const MAX_WORDS = 9;     // force a break after this many words
  const MIN_SENTENCE = 3;   // don't send a lone "So." on its own unless there is a pause

  function words(s) { return s.trim() ? s.trim().split(/\s+/).length : 0; }

  class SubtitleChunker {
    constructor(opts) {
      opts = opts || {};
      this.maxWords = opts.maxWords || MAX_WORDS;
      this.minSentence = opts.minSentence || MIN_SENTENCE;
      this.buffer = '';
    }
    peek(interim) { return (this.buffer + ' ' + (interim || '')).trim(); }
    flush() {
      const out = this.buffer.trim();
      this.buffer = '';
      return out ? [out] : [];
    }
    addFinal(text, speechFinal) {
      text = (text || '').trim();
      if (text) this.buffer = (this.buffer + ' ' + text).trim();
      if (speechFinal) return this.flush();
      const out = [];
      // Speed first: once a run has a few words and ends at any punctuation, send it.
      if (words(this.buffer) >= 6 && /[,;:.!?…]["')\]]*$/.test(this.buffer)) return this.flush();
      // Emit complete sentences.
      const re = /[.!?…](["')\]]*)\s+/g;
      let lastEnd = -1, m;
      while ((m = re.exec(this.buffer + ' ')) !== null) {
        const end = m.index + m[0].length;
        if (end > this.buffer.length + 1) break;
        if (words(this.buffer.slice(0, end)) >= this.minSentence) lastEnd = end;
      }
      if (lastEnd > 0) {
        out.push(this.buffer.slice(0, lastEnd).trim());
        this.buffer = this.buffer.slice(lastEnd).trim();
      }
      // Long run with no sentence end: break at the last clause boundary, else hard break.
      while (words(this.buffer) >= this.maxWords) {
        const ws = this.buffer.split(/\s+/);
        let cut = -1;
        for (let i = ws.length - 2; i >= 4; i--) { if (/[,;:–-]$/.test(ws[i])) { cut = i + 1; break; } }
        if (cut < 0) cut = this.maxWords;
        out.push(ws.slice(0, cut).join(' '));
        this.buffer = ws.slice(cut).join(' ');
      }
      return out;
    }
  }
  root.SubtitleChunker = SubtitleChunker;
  if (typeof module !== 'undefined') module.exports = SubtitleChunker;
})(typeof window !== 'undefined' ? window : globalThis);
