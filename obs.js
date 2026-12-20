// Minimal OBS WebSocket (v5, built into OBS 28 and later) client. Reconnects by itself.
'use strict';
(function (root) {
  async function sha256b64(s) {
    const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
    return btoa(String.fromCharCode(...new Uint8Array(buf)));
  }

  class OBSClient {
    constructor(opts) {
      this.url = opts.url || 'ws://127.0.0.1:4455';
      this.getPassword = opts.getPassword || (() => '');
      this.onStatus = opts.onStatus || (() => {});
      this.onEvent = opts.onEvent || (() => {});
      this.onReady = opts.onReady || (() => {});
      this.ws = null; this.ready = false; this.pending = new Map(); this.nextId = 1; this.stopped = false; this.retry = null;
    }
    start() { this.stopped = false; this._open(); }
    _schedule() { clearTimeout(this.retry); if (!this.stopped) this.retry = setTimeout(() => this._open(), 3000); }
    _open() {
      if (this.ws && this.ws.readyState <= 1) return;
      let ws;
      try { ws = new WebSocket(this.url); } catch (e) { this.onStatus('down', 'OBS not reachable'); this._schedule(); return; }
      this.ws = ws; this.ready = false;
      let authFailed = false;
      ws.onmessage = async ev => {
        let m; try { m = JSON.parse(ev.data); } catch (_) { return; }
        if (m.op === 0) {                       // Hello
          const ident = { rpcVersion: 1, eventSubscriptions: 4 | 8 | 128 };   // Scenes, Inputs, SceneItems
          if (m.d.authentication) {
            const pw = this.getPassword();
            if (!pw) { authFailed = true; this.onStatus('auth', 'OBS wants a password'); ws.close(); return; }
            const secret = await sha256b64(pw + m.d.authentication.salt);
            ident.authentication = await sha256b64(secret + m.d.authentication.challenge);
          }
          ws.send(JSON.stringify({ op: 1, d: ident }));
        } else if (m.op === 2) {                // Identified
          this.ready = true; this.onStatus('up', 'Connected to OBS'); this.onReady();
        } else if (m.op === 5) {                // Event
          this.onEvent(m.d.eventType, m.d.eventData || {});
        } else if (m.op === 7) {                // RequestResponse
          const p = this.pending.get(m.d.requestId); if (!p) return;
          this.pending.delete(m.d.requestId);
          if (m.d.requestStatus.result) p.resolve(m.d.responseData || {});
          else p.reject(new Error(m.d.requestStatus.comment || ('OBS error ' + m.d.requestStatus.code)));
        }
      };
      ws.onclose = ev => {
        const wasReady = this.ready; this.ready = false;
        for (const p of this.pending.values()) p.reject(new Error('OBS disconnected'));
        this.pending.clear();
        if (ev.code === 4009 || authFailed) this.onStatus('auth', ev.code === 4009 ? 'OBS password is wrong' : 'OBS wants a password');
        else this.onStatus('down', wasReady ? 'Lost connection to OBS' : 'OBS not reachable');
        this._schedule();
      };
      ws.onerror = () => {};
    }
    reconnect() { try { this.ws && this.ws.close(); } catch (_) {} this.ws = null; clearTimeout(this.retry); this._open(); }
    request(requestType, requestData) {
      if (!this.ready) return Promise.reject(new Error('OBS not connected'));
      const requestId = String(this.nextId++);
      return new Promise((resolve, reject) => {
        this.pending.set(requestId, { resolve, reject });
        this.ws.send(JSON.stringify({ op: 6, d: { requestType, requestId, requestData: requestData || {} } }));
        setTimeout(() => { if (this.pending.has(requestId)) { this.pending.delete(requestId); reject(new Error('OBS did not answer')); } }, 5000);
      });
    }
    // Fire-and-forget event to every browser source in OBS (handled by OBS's own browser plugin).
    emit(eventName, data) {
      if (!this.ready) return;
      this.request('CallVendorRequest', { vendorName: 'obs-browser', requestType: 'emit_event', requestData: { event_name: eventName, event_data: data } }).catch(() => {});
    }
  }
  root.OBSClient = OBSClient;
})(window);
