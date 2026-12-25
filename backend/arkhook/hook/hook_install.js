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

  let uninstalled = false
  let seq = 0
  let mockConfig = { enabled: false, rules: [] }

  function encodeUtf8ToArrayBuffer(str) {
    try {
      if (typeof TextEncoder === 'function') {
        return new TextEncoder().encode(str).buffer
      }
    } catch (e) {}
    const bytes = []
    for (let i = 0; i < str.length; i++) {
      let code = str.charCodeAt(i)
      if (code < 0x80) {
        bytes.push(code)
      } else if (code < 0x800) {
        bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f))
      } else if (code < 0xd800 || code >= 0xe000) {
        bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f))
      } else {
        i++
        code = 0x10000 + (((code & 0x3ff) << 10) | (str.charCodeAt(i) & 0x3ff))
        bytes.push(
          0xf0 | (code >> 18),
          0x80 | ((code >> 12) & 0x3f),
          0x80 | ((code >> 6) & 0x3f),
          0x80 | (code & 0x3f)
        )
      }
    }
    return new Uint8Array(bytes).buffer
  }

  function findMatchingMockRule(url, method, headers, bodyOrGetter) {
    try {
      if (!mockConfig || !mockConfig.enabled || !Array.isArray(mockConfig.rules)) return null
      let cachedBody = null
      const resolveBody = () => {
        if (cachedBody !== null) return cachedBody
        cachedBody = typeof bodyOrGetter === 'function' ? String(bodyOrGetter() || '') : String(bodyOrGetter || '')
        return cachedBody
      }
      for (let i = 0; i < mockConfig.rules.length; i++) {
        const rule = mockConfig.rules[i]
        if (!rule || !rule.enabled || !rule.matchCondition) continue
        const cond = rule.matchCondition
        const pattern = typeof cond.urlPattern === 'string' ? cond.urlPattern.trim() : ''
        if (!pattern) continue

        let urlMatched = false
        if (cond.urlRegex === false) {
          urlMatched = url.toLowerCase().indexOf(pattern.toLowerCase()) !== -1
        } else {
          try {
            urlMatched = new RegExp(pattern, 'i').test(url)
          } catch (e) {
            urlMatched = url.toLowerCase().indexOf(pattern.toLowerCase()) !== -1
          }
        }
        if (!urlMatched) continue

        if (cond.method && String(cond.method).toUpperCase() !== method) continue

        if (cond.bodyPattern) {
          const bp = String(cond.bodyPattern).trim()
          if (bp) {
            const body = resolveBody()
            let bodyMatched = false
            if (cond.bodyRegex === false) {
              bodyMatched = body.toLowerCase().indexOf(bp.toLowerCase()) !== -1
            } else {
              try {
                bodyMatched = new RegExp(bp, 'i').test(body)
              } catch (e) {
                bodyMatched = body.toLowerCase().indexOf(bp.toLowerCase()) !== -1
              }
            }
            if (!bodyMatched) continue
          }
        }

        return rule
      }
    } catch (e) {}
    return null
  }

  function applyOverrideRules(rawText, replaceRules) {
    if (!Array.isArray(replaceRules) || replaceRules.length === 0) {
      return { text: rawText, changed: false }
    }
    let next = rawText
    let changed = false
    for (let i = 0; i < replaceRules.length; i++) {
      const r = replaceRules[i]
      if (!r || !r.pattern) continue
      try {
        const re = new RegExp(r.pattern, 'g')
        const replaced = next.replace(re, r.replacement != null ? String(r.replacement) : '')
        if (replaced !== next) {
          next = replaced
          changed = true
        }
      } catch (e) {}
    }
    return { text: next, changed }
  }

  function decodeUtf8Bytes(uint8) {
    if (!uint8 || uint8.byteLength === 0) return '';
    try {
      if (typeof TextDecoder === 'function') {
        return new TextDecoder('utf-8').decode(uint8);
      }
    } catch (e) {}
    const len = uint8.byteLength;
    const chunks = [];
    let str = '';
    let i = 0;
    while (i < len) {
      const b0 = uint8[i++];
      if (b0 < 0x80) {
        str += String.fromCharCode(b0);
      } else if ((b0 & 0xe0) === 0xc0 && i < len) {
        const b1 = uint8[i++];
        str += String.fromCharCode(((b0 & 0x1f) << 6) | (b1 & 0x3f));
      } else if ((b0 & 0xf0) === 0xe0 && i + 1 < len) {
        const b1 = uint8[i++];
        const b2 = uint8[i++];
        str += String.fromCharCode(((b0 & 0x0f) << 12) | ((b1 & 0x3f) << 6) | (b2 & 0x3f));
      } else if ((b0 & 0xf8) === 0xf0 && i + 2 < len) {
        const b1 = uint8[i++];
        const b2 = uint8[i++];
        const b3 = uint8[i++];
        let cp = ((b0 & 0x07) << 18) | ((b1 & 0x3f) << 12) | ((b2 & 0x3f) << 6) | (b3 & 0x3f);
        cp -= 0x10000;
        str += String.fromCharCode(0xd800 + (cp >> 10), 0xdc00 + (cp & 0x3ff));
      } else {
        str += '\ufffd';
      }
      if (str.length >= 4096) {
        chunks.push(str);
        str = '';
      }
    }
    if (str.length > 0) chunks.push(str);
    return chunks.length === 1 ? chunks[0] : chunks.join('');
  }

  function decodeBytes(uint8) {
    try {
      const len = Math.min(uint8.byteLength, 256);
      for (let i = 0; i < len; i++) {
        if (uint8[i] === 0) return `[Binary ${uint8.byteLength} bytes]`;
      }
      if (uint8.byteLength > MAX_BODY_CHARS) {
        return decodeUtf8Bytes(uint8.subarray(0, MAX_BODY_CHARS)) + `...(+${uint8.byteLength - MAX_BODY_CHARS} bytes)`;
      }
      return decodeUtf8Bytes(uint8);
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

  // TCP over hdc rport 双向通信通道（上报抓包事件 + 接收 Mock 配置）
  const sockMod = typeof globalThis.requireNapi === 'function' ? globalThis.requireNapi('net.socket') : null;
  let tcp = null;
  let connected = false;
  let connecting = false;
  let sending = false;
  let lastConnectAttempt = 0;
  let recvBytes = new Uint8Array(0);
  const queue = [];

  function handleIncomingLine(line) {
    if (!line) return;
    try {
      const msg = JSON.parse(line);
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'mock_config_update') {
        const cfg = msg.data;
        if (cfg && typeof cfg === 'object') {
          mockConfig = {
            enabled: cfg.enabled === true,
            rules: Array.isArray(cfg.rules) ? cfg.rules : [],
          };
        } else {
          mockConfig = { enabled: false, rules: [] };
        }
        emitRecord({
          type: 'mock_config_ack',
          enabled: mockConfig.enabled,
          rulesCount: mockConfig.rules.length,
          timestamp: Date.now(),
        });
      }
    } catch (e) {}
  }

  function onSocketMessage(value) {
    try {
      if (!value || !value.message) return;
      const incoming = new Uint8Array(value.message);
      if (incoming.byteLength === 0) return;

      const merged = new Uint8Array(recvBytes.byteLength + incoming.byteLength);
      merged.set(recvBytes, 0);
      merged.set(incoming, recvBytes.byteLength);

      let start = 0;
      for (let i = 0; i < merged.byteLength; i++) {
        if (merged[i] === 0x0a) {
          const lineBytes = merged.subarray(start, i);
          start = i + 1;
          const line = decodeUtf8Bytes(lineBytes).trim();
          handleIncomingLine(line);
        }
      }

      const remainingLen = merged.byteLength - start;
      if (remainingLen === 0 || remainingLen > 8 * 1024 * 1024) {
        recvBytes = new Uint8Array(0);
      } else {
        recvBytes = merged.slice(start);
      }
    } catch (e) {}
  }

  function scheduleReconnect() {
    if (uninstalled) return;
    setTimeout(() => {
      if (!uninstalled && !connected && !connecting) {
        ensureConnected();
      }
    }, 1500);
  }

  function resetSocket() {
    connected = false;
    connecting = false;
    sending = false;
    recvBytes = new Uint8Array(0);
    if (tcp) {
      try { tcp.close(); } catch (e) {}
      tcp = null;
    }
    scheduleReconnect();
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
          sock.on('message', (value) => {
            if (tcp === sock) {
              onSocketMessage(value);
            }
          });
          sock.on('close', () => {
            if (tcp === sock) {
              connected = false;
              connecting = false;
              sending = false;
              recvBytes = new Uint8Array(0);
              tcp = null;
              scheduleReconnect();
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

  function deferReport(fn) {
    if (uninstalled) return;
    try {
      setTimeout(() => {
        if (!uninstalled) {
          try { fn(); } catch (e) {}
        }
      }, 0);
    } catch (e) {
      try { fn(); } catch (err) {}
    }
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
        const dataTypeEnum = httpMod.HttpDataType || { STRING: 0, OBJECT: 1, ARRAY_BUFFER: 2 };

        function convertResultByType(bodyStr, expectType) {
          if (expectType === dataTypeEnum.OBJECT) {
            try { return JSON.parse(bodyStr); } catch (e) { return bodyStr; }
          }
          if (expectType === dataTypeEnum.ARRAY_BUFFER) {
            return encodeUtf8ToArrayBuffer(bodyStr);
          }
          return bodyStr;
        }

        function buildMockHttpResponse(rule, options) {
          const cfg = rule.responseConfig || {};
          const bodyStr = cfg.body != null ? String(cfg.body) : '';
          const expectType = options && options.expectDataType !== undefined
            ? options.expectDataType
            : dataTypeEnum.STRING;
          const headers = Object.assign(
            {
              'content-type': 'application/json; charset=utf-8',
              'Hadice-Mock': 'true',
              'x-hadice-mock': rule.name || 'mock',
            },
            cfg.headers || {}
          );
          return {
            result: convertResultByType(bodyStr, expectType),
            responseCode: typeof cfg.statusCode === 'number' && cfg.statusCode > 0 ? cfg.statusCode : 200,
            header: headers,
            resultType: expectType,
            cookies: '',
            performanceTiming: {
              dnsTiming: 0,
              tcpTiming: 0,
              tlsTiming: 0,
              firstSendTiming: 0,
              firstReceiveTiming: 0,
              totalFinishTiming: 0,
              redirectTiming: 0,
            },
          };
        }

        function applyHttpOverride(data, rule, options) {
          if (!data || !rule || rule.responseMode !== 'override') return { data, mocked: false };
          const replaceRules = rule.responseConfig && rule.responseConfig.replaceRules;
          if (!Array.isArray(replaceRules) || replaceRules.length === 0) return { data, mocked: false };
          const origStr = serializeBody(data.result);
          const { text, changed } = applyOverrideRules(origStr, replaceRules);
          if (!changed) return { data, mocked: false };
          const expectType = data.resultType !== undefined
            ? data.resultType
            : (options && options.expectDataType !== undefined ? options.expectDataType : dataTypeEnum.STRING);
          const nextResult = convertResultByType(text, expectType);
          try {
            data.result = nextResult;
            return { data, mocked: true };
          } catch (e) {
            return { data: Object.assign({}, data, { result: nextResult }), mocked: true };
          }
        }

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
          const rawReqHeader = options ? options.header : null;
          const rawReqExtraData = options ? options.extraData : undefined;
          let serializedReqBody = null;
          const getReqBody = () => {
            if (serializedReqBody === null) {
              serializedReqBody = rawReqExtraData !== undefined ? serializeBody(rawReqExtraData) : '';
            }
            return serializedReqBody;
          };
          const matchedRule = findMatchingMockRule(reqUrl, method, null, getReqBody);

          const report = (err, data, isMocked, rule) => {
            const duration = Math.max(0, Date.now() - startTime);
            const rawRespHeader = data ? (data.header || data.headerWithCookies) : null;
            const rawRespResult = data ? data.result : undefined;
            const statusCode = (data && typeof data.responseCode === 'number') ? data.responseCode : 0;
            deferReport(() => {
              const reqHeaders = normalizeHeaders(rawReqHeader);
              const reqBody = getReqBody();
              const respHeaders = rawRespHeader ? normalizeHeaders(rawRespHeader) : null;
              const respBody = rawRespResult !== undefined ? serializeBody(rawRespResult) : '';
              emitRecord({
                type: 'http_event',
                source: 'net.http',
                id: nextId(),
                timestamp: startTime,
                duration,
                method,
                url: reqUrl,
                statusCode,
                requestHeaders: reqHeaders,
                responseHeaders: respHeaders,
                requestBody: reqBody,
                responseBody: respBody,
                error: extractErrorMessage(err),
                mocked: isMocked === true,
                mockRuleId: isMocked && rule ? String(rule.id || '') : '',
                mockRuleName: isMocked && rule ? String(rule.name || '') : '',
              });
            });
          };

          // Replace 模式：短路不发真实请求，直接返回 Mock 响应
          if (matchedRule && matchedRule.responseMode === 'replace') {
            const mockResp = buildMockHttpResponse(matchedRule, options);
            if (cb) {
              setTimeout(() => {
                report(null, mockResp, true, matchedRule);
                try { cb.call(this, null, mockResp); } catch (e) {}
              }, 0);
              return;
            }
            report(null, mockResp, true, matchedRule);
            return Promise.resolve(mockResp);
          }

          if (cb) {
            const wrappedCb = function (err, data) {
              const overrideRes = !err && matchedRule ? applyHttpOverride(data, matchedRule, options) : { data, mocked: false };
              report(err, overrideRes.data, overrideRes.mocked, matchedRule);
              return cb.call(this, err, overrideRes.data);
            };
            if (typeof optionsOrCb === 'function') {
              return origRequest.call(this, url, wrappedCb);
            }
            return origRequest.call(this, url, options, wrappedCb);
          }

          const ret = origRequest.apply(this, arguments);
          if (ret && typeof ret.then === 'function') {
            if (matchedRule && matchedRule.responseMode === 'override') {
              return ret.then(
                (data) => {
                  const overrideRes = applyHttpOverride(data, matchedRule, options);
                  report(null, overrideRes.data, overrideRes.mocked, matchedRule);
                  return overrideRes.data;
                },
                (err) => {
                  report(err, null, false, null);
                  throw err;
                }
              );
            }
            ret.then(
              (data) => report(null, data, false, null),
              (err) => report(err, null, false, null)
            );
          }
          return ret;
        };
        restoreFns.push(() => { proto.request = origRequest; });
      }

      if (proto && typeof proto.requestInStream === 'function') {
        const origStream = proto.requestInStream;
        const streamStateMap = typeof WeakMap === 'function' ? new WeakMap() : null;
        const getStreamState = (inst) => {
          if (!streamStateMap || !inst || typeof inst !== 'object') return null;
          let st = streamStateMap.get(inst);
          if (!st) {
            st = { active: null, wrapped: new Map() };
            streamStateMap.set(inst, st);
          }
          return st;
        };

        // 鸿蒙 @ohos.net.http 的 on('headersReceive' / 'dataReceive') 为单回调槽位，
        // 若在 requestInStream 内直接 this.on(...) 会覆盖宿主已注册的回调，导致流式下载（如地图瓦片）收不到数据。
        // 因此通过包装 proto.on / proto.off 以旁路（tee）方式采集，绝不覆盖宿主监听器。
        if (streamStateMap && typeof proto.on === 'function') {
          const origOn = proto.on;
          proto.on = function (event, listener) {
            if (
              (event === 'headersReceive' || event === 'dataReceive') &&
              typeof listener === 'function'
            ) {
              const st = getStreamState(this);
              if (st) {
                const eventKey = `${event}:`;
                const proxyListener = function () {
                  try {
                    const cur = streamStateMap.get(this);
                    if (cur && cur.active) {
                      if (event === 'headersReceive') {
                        cur.active.onHeaders(arguments[0]);
                      } else {
                        cur.active.onData(arguments[0]);
                      }
                    }
                  } catch (e) {}
                  return listener.apply(this, arguments);
                };
                st.wrapped.set(listener, proxyListener);
                st.wrapped.set(eventKey, proxyListener);
                const nextArgs = Array.prototype.slice.call(arguments);
                nextArgs[1] = proxyListener;
                return origOn.apply(this, nextArgs);
              }
            }
            return origOn.apply(this, arguments);
          };
          restoreFns.push(() => { proto.on = origOn; });
        }

        if (streamStateMap && typeof proto.off === 'function') {
          const origOff = proto.off;
          proto.off = function (event, listener) {
            if (event === 'headersReceive' || event === 'dataReceive') {
              const st = streamStateMap.get(this);
              if (st) {
                if (typeof listener === 'function') {
                  const proxy = st.wrapped.get(listener);
                  if (proxy) {
                    st.wrapped.delete(listener);
                    const nextArgs = Array.prototype.slice.call(arguments);
                    nextArgs[1] = proxy;
                    return origOff.apply(this, nextArgs);
                  }
                } else {
                  st.wrapped.delete(`${event}:`);
                }
              }
            }
            return origOff.apply(this, arguments);
          };
          restoreFns.push(() => { proto.off = origOff; });
        }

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
          const rawReqHeader = options ? options.header : null;
          const rawReqExtraData = options ? options.extraData : undefined;
          let rawRespHeaders = null;
          let streamBody = '';
          let streamOverflow = false;
          let binaryBytes = 0;
          let isBinaryStream = false;

          const collector = {
            onHeaders: (hdr) => {
              rawRespHeaders = hdr;
            },
            onData: (chunk) => {
              if (chunk instanceof ArrayBuffer) {
                if (isBinaryStream) {
                  binaryBytes += chunk.byteLength;
                  return;
                }
                const u8 = new Uint8Array(chunk);
                const checkLen = Math.min(u8.byteLength, 256);
                for (let i = 0; i < checkLen; i++) {
                  if (u8[i] === 0) {
                    isBinaryStream = true;
                    binaryBytes += u8.byteLength;
                    streamBody = '';
                    return;
                  }
                }
              }
              if (isBinaryStream || streamOverflow) return;
              const text = serializeBody(chunk);
              if (streamBody.length + text.length > MAX_BODY_CHARS) {
                streamBody += text.slice(0, Math.max(0, MAX_BODY_CHARS - streamBody.length));
                streamOverflow = true;
              } else {
                streamBody += text;
              }
            },
          };

          const st = getStreamState(this);
          if (st) {
            st.active = collector;
          }

          const cleanupCollector = () => {
            if (st && st.active === collector) {
              st.active = null;
            }
          };

          const report = (err, statusCode) => {
            cleanupCollector();
            const duration = Math.max(0, Date.now() - startTime);
            const finalBody = isBinaryStream
              ? `[Binary ${binaryBytes} bytes]`
              : (streamOverflow ? (streamBody + '...(truncated)') : streamBody);
            const respHdrSnap = rawRespHeaders;
            deferReport(() => {
              emitRecord({
                type: 'http_event',
                source: 'net.http.stream',
                id: nextId(),
                timestamp: startTime,
                duration,
                method,
                url: reqUrl,
                statusCode: typeof statusCode === 'number' ? statusCode : 0,
                requestHeaders: normalizeHeaders(rawReqHeader),
                responseHeaders: respHdrSnap ? normalizeHeaders(respHdrSnap) : null,
                requestBody: rawReqExtraData !== undefined ? serializeBody(rawReqExtraData) : '',
                responseBody: finalBody,
                error: extractErrorMessage(err),
              });
            });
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
        let rawReqHeaders = null;
        let rawReqContent = undefined;
        try {
          if (typeof request === 'string') {
            reqUrl = request;
          } else if (request && typeof request === 'object') {
            method = String(request.method || 'GET').toUpperCase();
            reqUrl = request.url ? String(request.url.href || request.url) : '';
            rawReqHeaders = request.headers;
            rawReqContent = request.content;
          }
        } catch (e) {}

        let serializedReqBody = null;
        const getReqBody = () => {
          if (serializedReqBody === null) {
            serializedReqBody = rawReqContent !== undefined ? serializeBody(rawReqContent) : '';
          }
          return serializedReqBody;
        };

        const matchedRule = findMatchingMockRule(reqUrl, method, null, getReqBody);
        if (matchedRule && matchedRule.responseMode === 'replace') {
          const cfg = matchedRule.responseConfig || {};
          const bodyStr = cfg.body != null ? String(cfg.body) : '';
          const headers = Object.assign(
            {
              'content-type': 'application/json; charset=utf-8',
              'Hadice-Mock': 'true',
              'x-hadice-mock': matchedRule.name || 'mock',
            },
            cfg.headers || {}
          );
          const mockResp = {
            request,
            statusCode: typeof cfg.statusCode === 'number' && cfg.statusCode > 0 ? cfg.statusCode : 200,
            headers,
            body: encodeUtf8ToArrayBuffer(bodyStr),
            toString() { return bodyStr; },
            toJSON() { try { return JSON.parse(bodyStr); } catch (e) { return null; } },
          };
          const duration = Math.max(0, Date.now() - startTime);
          deferReport(() => {
            emitRecord({
              type: 'http_event',
              source: 'net.rcp',
              id: nextId(),
              timestamp: startTime,
              duration,
              method,
              url: reqUrl,
              statusCode: mockResp.statusCode,
              requestHeaders: normalizeHeaders(rawReqHeaders),
              responseHeaders: normalizeHeaders(headers),
              requestBody: getReqBody(),
              responseBody: bodyStr,
              error: '',
              mocked: true,
              mockRuleId: String(matchedRule.id || ''),
              mockRuleName: String(matchedRule.name || ''),
            });
          });
          return Promise.resolve(mockResp);
        }

        const ret = origFetch.apply(this, arguments);
        if (ret && typeof ret.then === 'function') {
          return ret.then(
            (resp) => {
              const duration = Math.max(0, Date.now() - startTime);
              let finalResp = resp;
              let isMocked = false;
              let overrideBody = null;
              if (matchedRule && matchedRule.responseMode === 'override' && resp) {
                try {
                  let respBody = '';
                  if (typeof resp.toString === 'function') {
                    try { respBody = truncateStr(resp.toString()); } catch (e) {}
                  }
                  if (!respBody && resp.body !== undefined) {
                    respBody = serializeBody(resp.body);
                  }
                  if (respBody) {
                    const { text, changed } = applyOverrideRules(
                      respBody,
                      matchedRule.responseConfig && matchedRule.responseConfig.replaceRules
                    );
                    if (changed) {
                      isMocked = true;
                      overrideBody = text;
                      finalResp = Object.assign(Object.create(Object.getPrototypeOf(resp) || Object.prototype), resp, {
                        body: encodeUtf8ToArrayBuffer(text),
                        toString() { return text; },
                        toJSON() { try { return JSON.parse(text); } catch (e) { return null; } },
                      });
                    }
                  }
                } catch (e) {}
              }
              const reportedResp = finalResp;
              deferReport(() => {
                let respBody = overrideBody !== null ? overrideBody : '';
                if (overrideBody === null && reportedResp) {
                  if (typeof reportedResp.toString === 'function') {
                    try { respBody = truncateStr(reportedResp.toString()); } catch (e) {}
                  }
                  if (!respBody && reportedResp.body !== undefined) {
                    respBody = serializeBody(reportedResp.body);
                  }
                }
                emitRecord({
                  type: 'http_event',
                  source: 'net.rcp',
                  id: nextId(),
                  timestamp: startTime,
                  duration,
                  method,
                  url: reqUrl,
                  statusCode: (reportedResp && typeof reportedResp.statusCode === 'number') ? reportedResp.statusCode : 0,
                  requestHeaders: normalizeHeaders(rawReqHeaders),
                  responseHeaders: reportedResp ? normalizeHeaders(reportedResp.headers) : null,
                  requestBody: getReqBody(),
                  responseBody: respBody,
                  error: '',
                  mocked: isMocked,
                  mockRuleId: isMocked && matchedRule ? String(matchedRule.id || '') : '',
                  mockRuleName: isMocked && matchedRule ? String(matchedRule.name || '') : '',
                });
              });
              return finalResp;
            },
            (err) => {
              const duration = Math.max(0, Date.now() - startTime);
              deferReport(() => {
                emitRecord({
                  type: 'http_event',
                  source: 'net.rcp',
                  id: nextId(),
                  timestamp: startTime,
                  duration,
                  method,
                  url: reqUrl,
                  statusCode: 0,
                  requestHeaders: normalizeHeaders(rawReqHeaders),
                  responseHeaders: null,
                  requestBody: getReqBody(),
                  responseBody: '',
                  error: extractErrorMessage(err),
                });
              });
              throw err;
            }
          );
        }
        return ret;
      };
      restoreFns.push(() => { rcpProto.fetch = origFetch; });
    }
  } catch (e) {}

  globalThis[HOOK_KEY] = {
    version: 2,
    uninstall() {
      uninstalled = true;
      mockConfig = { enabled: false, rules: [] };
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
