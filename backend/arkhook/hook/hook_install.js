(() => {
  const HOOK_KEY = '__hadiceArkHook';
  const DEVICE_PORT = 35202;
  const MAX_BODY_CHARS = 2 * 1024 * 1024; // 2 MiB
  const MAX_QUEUE_SIZE = 200;

  try {
    if (globalThis[HOOK_KEY] && typeof globalThis[HOOK_KEY].uninstall === 'function') {
      globalThis[HOOK_KEY].uninstall();
    }
  } catch (e) {}

  let uninstalled = false;
  let seq = 0;

  function decodeBytes(uint8) {
    try {
      if (typeof TextDecoder === 'function') {
        return new TextDecoder('utf-8').decode(uint8);
      }
    } catch (e) {}
    try {
      const len = Math.min(uint8.byteLength, 65536);
      let s = '';
      for (let i = 0; i < len; i++) {
        const c = uint8[i];
        if (c === 0) return `[Binary ${uint8.byteLength} bytes]`;
        s += String.fromCharCode(c);
      }
      if (uint8.byteLength > len) {
        s += `...(+${uint8.byteLength - len} bytes)`;
      }
      return s;
    } catch (e) {
      return `[Binary ${uint8.byteLength} bytes]`;
    }
  }

  function truncateStr(s) {
    if (typeof s !== 'string') return '';
    if (s.length <= MAX_BODY_CHARS) return s;
    return s.slice(0, MAX_BODY_CHARS) + `...(+${s.length - MAX_BODY_CHARS} chars truncated)`;
  }

  function serializeBody(data) {
    if (data === undefined || data === null) return '';
    if (typeof data === 'string') return truncateStr(data);
    if (data instanceof ArrayBuffer) {
      return truncateStr(decodeBytes(new Uint8Array(data)));
    }
    if (typeof ArrayBuffer !== 'undefined' && ArrayBuffer.isView && ArrayBuffer.isView(data)) {
      return truncateStr(decodeBytes(new Uint8Array(data.buffer, data.byteOffset, data.byteLength)));
    }
    if (typeof data === 'object') {
      try {
        return truncateStr(JSON.stringify(data));
      } catch (e) {
        return truncateStr(String(data));
      }
    }
    return truncateStr(String(data));
  }

  function normalizeHeaders(raw) {
    if (!raw) return null;
    const out = {};
    let count = 0;
    try {
      if (typeof raw === 'string') {
        const lines = raw.split(/\r?\n/);
        for (let i = 0; i < lines.length; i++) {
          const line = lines[i].trim();
          const idx = line.indexOf(':');
          if (idx > 0) {
            const k = line.slice(0, idx).trim();
            const v = line.slice(idx + 1).trim();
            if (k) {
              out[k] = v;
              count++;
            }
          }
        }
      } else if (typeof raw === 'object') {
        const keys = Object.keys(raw);
        for (let i = 0; i < keys.length; i++) {
          const k = keys[i];
          const v = raw[k];
          if (v === undefined || v === null) continue;
          if (Array.isArray(v)) {
            out[k] = v.join(', ');
          } else {
            out[k] = typeof v === 'string' ? v : String(v);
          }
          count++;
        }
      }
    } catch (e) {}
    return count > 0 ? out : null;
  }

  function extractErrorMessage(err) {
    if (!err) return '';
    if (typeof err === 'string') return err;
    if (err instanceof Error) return err.message || String(err);
    try {
      if (err.message) return err.code !== undefined ? `[${err.code}] ${err.message}` : String(err.message);
      return JSON.stringify(err);
    } catch (e) {
      return String(err);
    }
  }

  // TCP over hdc rport 异步上报通道
  const sockMod = typeof globalThis.requireNapi === 'function' ? globalThis.requireNapi('net.socket') : null;
  let tcp = null;
  let connected = false;
  let connecting = false;
  let sending = false;
  let lastConnectAttempt = 0;
  const queue = [];

  function resetSocket() {
    connected = false;
    connecting = false;
    sending = false;
    if (tcp) {
      try { tcp.close(); } catch (e) {}
      tcp = null;
    }
  }

  function ensureConnected() {
    if (uninstalled || connected || connecting || !sockMod || typeof sockMod.constructTCPSocketInstance !== 'function') {
      return;
    }
    const now = Date.now();
    if (now - lastConnectAttempt < 800) {
      return;
    }
    lastConnectAttempt = now;
    connecting = true;
    try {
      const sock = sockMod.constructTCPSocketInstance();
      tcp = sock;
      if (typeof sock.on === 'function') {
        try {
          sock.on('close', () => {
            if (tcp === sock) {
              connected = false;
              connecting = false;
              sending = false;
              tcp = null;
            }
          });
          sock.on('error', () => {
            if (tcp === sock) {
              resetSocket();
            }
          });
        } catch (e) {}
      }
      sock.connect({ address: { address: '127.0.0.1', port: DEVICE_PORT, family: 1 }, timeout: 3000 })
        .then(() => {
          if (uninstalled || tcp !== sock) {
            try { sock.close(); } catch (e) {}
            return;
          }
          connecting = false;
          connected = true;
          flushQueue();
        })
        .catch(() => {
          if (tcp === sock) {
            resetSocket();
          }
        });
    } catch (e) {
      resetSocket();
    }
  }

  function flushQueue() {
    if (uninstalled || !connected || !tcp || sending || queue.length === 0) {
      return;
    }
    sending = true;
    const line = queue.shift();
    try {
      tcp.send({ data: line })
        .then(() => {
          sending = false;
          if (queue.length > 0) {
            flushQueue();
          }
        })
        .catch(() => {
          // 发送失败，将消息放回队头（若未超上限）并重置连接
          if (queue.length < MAX_QUEUE_SIZE) {
            queue.unshift(line);
          }
          resetSocket();
        });
    } catch (e) {
      resetSocket();
    }
  }

  function emitRecord(rec) {
    if (uninstalled) return;
    try {
      const line = JSON.stringify(rec) + '\n';
      if (queue.length >= MAX_QUEUE_SIZE) {
        queue.shift();
      }
      queue.push(line);
      if (connected) {
        flushQueue();
      } else {
        ensureConnected();
      }
    } catch (e) {}
  }

  function nextId() {
    seq += 1;
    return `arkhook-${Date.now()}-${seq}`;
  }

  const restoreFns = [];

  // 1. Hook @ohos.net.http
  try {
    const httpMod = typeof globalThis.requireNapi === 'function' ? globalThis.requireNapi('net.http') : null;
    if (httpMod && typeof httpMod.createHttp === 'function') {
      const sample = httpMod.createHttp();
      const proto = Object.getPrototypeOf(sample);
      try { if (typeof sample.destroy === 'function') sample.destroy(); } catch (e) {}

      if (proto && typeof proto.request === 'function') {
        const origRequest = proto.request;
        proto.request = function (url, optionsOrCb, maybeCb) {
          let options = null;
          let cb = null;
          if (typeof optionsOrCb === 'function') {
            cb = optionsOrCb;
          } else {
            options = optionsOrCb || null;
            if (typeof maybeCb === 'function') {
              cb = maybeCb;
            }
          }

          const startTime = Date.now();
          const method = String((options && options.method) || 'GET').toUpperCase();
          const reqUrl = String(url || '');
          const reqHeaders = normalizeHeaders(options && options.header);
          const reqBody = options ? serializeBody(options.extraData) : '';

          const report = (err, data) => {
            try {
              const respHeaders = data ? normalizeHeaders(data.header || data.headerWithCookies) : null;
              const respBody = data ? serializeBody(data.result) : '';
              emitRecord({
                type: 'http_event',
                source: 'net.http',
                id: nextId(),
                timestamp: startTime,
                duration: Math.max(0, Date.now() - startTime),
                method,
                url: reqUrl,
                statusCode: (data && typeof data.responseCode === 'number') ? data.responseCode : 0,
                requestHeaders: reqHeaders,
                responseHeaders: respHeaders,
                requestBody: reqBody,
                responseBody: respBody,
                error: extractErrorMessage(err),
              });
            } catch (e) {}
          };

          if (cb) {
            const wrappedCb = function (err, data) {
              report(err, data);
              return cb.apply(this, arguments);
            };
            if (typeof optionsOrCb === 'function') {
              return origRequest.call(this, url, wrappedCb);
            }
            return origRequest.call(this, url, options, wrappedCb);
          }

          const ret = origRequest.apply(this, arguments);
          if (ret && typeof ret.then === 'function') {
            ret.then(
              (data) => report(null, data),
              (err) => report(err, null)
            );
          }
          return ret;
        };
        restoreFns.push(() => { proto.request = origRequest; });
      }

      if (proto && typeof proto.requestInStream === 'function') {
        const origStream = proto.requestInStream;
        proto.requestInStream = function (url, optionsOrCb, maybeCb) {
          let options = null;
          let cb = null;
          if (typeof optionsOrCb === 'function') {
            cb = optionsOrCb;
          } else {
            options = optionsOrCb || null;
            if (typeof maybeCb === 'function') {
              cb = maybeCb;
            }
          }

          const startTime = Date.now();
          const method = String((options && options.method) || 'GET').toUpperCase();
          const reqUrl = String(url || '');
          const reqHeaders = normalizeHeaders(options && options.header);
          const reqBody = options ? serializeBody(options.extraData) : '';
          let respHeaders = null;
          let streamBody = '';
          let streamOverflow = false;

          const onHeaders = (hdr) => {
            respHeaders = normalizeHeaders(hdr);
          };
          const onData = (chunk) => {
            if (streamOverflow) return;
            const text = serializeBody(chunk);
            if (streamBody.length + text.length > MAX_BODY_CHARS) {
              streamBody += text.slice(0, Math.max(0, MAX_BODY_CHARS - streamBody.length));
              streamOverflow = true;
            } else {
              streamBody += text;
            }
          };

          try {
            if (typeof this.on === 'function') {
              this.on('headersReceive', onHeaders);
              this.on('dataReceive', onData);
            }
          } catch (e) {}

          const cleanupListeners = () => {
            try {
              if (typeof this.off === 'function') {
                this.off('headersReceive', onHeaders);
                this.off('dataReceive', onData);
              }
            } catch (e) {}
          };

          const report = (err, statusCode) => {
            cleanupListeners();
            try {
              emitRecord({
                type: 'http_event',
                source: 'net.http.stream',
                id: nextId(),
                timestamp: startTime,
                duration: Math.max(0, Date.now() - startTime),
                method,
                url: reqUrl,
                statusCode: typeof statusCode === 'number' ? statusCode : 0,
                requestHeaders: reqHeaders,
                responseHeaders: respHeaders,
                requestBody: reqBody,
                responseBody: streamOverflow ? (streamBody + '...(truncated)') : streamBody,
                error: extractErrorMessage(err),
              });
            } catch (e) {}
          };

          if (cb) {
            const wrappedCb = function (err, statusCode) {
              report(err, statusCode);
              return cb.apply(this, arguments);
            };
            if (typeof optionsOrCb === 'function') {
              return origStream.call(this, url, wrappedCb);
            }
            return origStream.call(this, url, options, wrappedCb);
          }

          const ret = origStream.apply(this, arguments);
          if (ret && typeof ret.then === 'function') {
            ret.then(
              (statusCode) => report(null, statusCode),
              (err) => report(err, 0)
            );
          }
          return ret;
        };
        restoreFns.push(() => { proto.requestInStream = origStream; });
      }
    }
  } catch (e) {}

  // 2. Hook @ohos.net.rcp (Remote Communication Kit)
  try {
    const rcpClass = globalThis.RCP_CLASS_HttpSession;
    if (rcpClass && rcpClass.prototype && typeof rcpClass.prototype.fetch === 'function') {
      const rcpProto = rcpClass.prototype;
      const origFetch = rcpProto.fetch;
      rcpProto.fetch = function (request) {
        const startTime = Date.now();
        let method = 'GET';
        let reqUrl = '';
        let reqHeaders = null;
        let reqBody = '';
        try {
          if (typeof request === 'string') {
            reqUrl = request;
          } else if (request && typeof request === 'object') {
            method = String(request.method || 'GET').toUpperCase();
            reqUrl = request.url ? String(request.url.href || request.url) : '';
            reqHeaders = normalizeHeaders(request.headers);
            reqBody = serializeBody(request.content);
          }
        } catch (e) {}

        const ret = origFetch.apply(this, arguments);
        if (ret && typeof ret.then === 'function') {
          ret.then(
            (resp) => {
              try {
                let respBody = '';
                if (resp) {
                  if (typeof resp.toString === 'function') {
                    try { respBody = truncateStr(resp.toString()); } catch (e) {}
                  }
                  if (!respBody && resp.body !== undefined) {
                    respBody = serializeBody(resp.body);
                  }
                }
                emitRecord({
                  type: 'http_event',
                  source: 'net.rcp',
                  id: nextId(),
                  timestamp: startTime,
                  duration: Math.max(0, Date.now() - startTime),
                  method,
                  url: reqUrl,
                  statusCode: (resp && typeof resp.statusCode === 'number') ? resp.statusCode : 0,
                  requestHeaders: reqHeaders,
                  responseHeaders: resp ? normalizeHeaders(resp.headers) : null,
                  requestBody: reqBody,
                  responseBody: respBody,
                  error: '',
                });
              } catch (e) {}
            },
            (err) => {
              try {
                emitRecord({
                  type: 'http_event',
                  source: 'net.rcp',
                  id: nextId(),
                  timestamp: startTime,
                  duration: Math.max(0, Date.now() - startTime),
                  method,
                  url: reqUrl,
                  statusCode: 0,
                  requestHeaders: reqHeaders,
                  responseHeaders: null,
                  requestBody: reqBody,
                  responseBody: '',
                  error: extractErrorMessage(err),
                });
              } catch (e) {}
            }
          );
        }
        return ret;
      };
      restoreFns.push(() => { rcpProto.fetch = origFetch; });
    }
  } catch (e) {}

  globalThis[HOOK_KEY] = {
    version: 1,
    uninstall() {
      uninstalled = true;
      for (let i = restoreFns.length - 1; i >= 0; i--) {
        try { restoreFns[i](); } catch (e) {}
      }
      queue.length = 0;
      resetSocket();
      try { delete globalThis[HOOK_KEY]; } catch (e) {}
    },
  };

  // 发送就绪握手事件，便于 PC 端确认 Hook 已激活并连通
  emitRecord({
    type: 'hook_ready',
    version: 1,
    timestamp: Date.now(),
    hooks: restoreFns.length,
  });
})();
